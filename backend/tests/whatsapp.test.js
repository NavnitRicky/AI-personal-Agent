// WhatsApp messaging tests — run with:
//   node --test tests/whatsapp.test.js
// (from backend/). No browser, no Groq, no Supabase, no real
// WhatsApp account: the provider is replaced with a mock through
// the whatsappService test seam (__setClientOverride), and the
// planner runs its rules path (no key in this VM). Phone numbers
// below are fictional 555 numbers, never a real person's number.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const whatsapp = require('../src/services/whatsappService');
const { matchContacts, normalizePhone, isPhoneLike, scoreName } = whatsapp;
const { ruleBasedPlan, isWhatsAppSendIntent, extractRecipient, extractMessageText, repairPlan } = require('../src/services/agentPlanner');
const { runTool, getTool } = require('../src/services/agentTools');
const tasks = require('../src/services/agentTasks');
const { executeTask, finishApprovedTask } = require('../src/services/agentExecutor');

// --- Mock WhatsApp provider ------------------------------------------
// Records every send so the tests can prove a task sent exactly
// once (or never). Raushan resolves to one fictional number; Rahul
// matches two contacts (ambiguous); anyone else is not found.
let sends = [];
function makeMockClient({ connected = true } = {}) {
  return {
    async getStatus() {
      return connected ? { status: 'connected' } : { status: 'disconnected' };
    },
    async resolveContact(query) {
      const q = (query || '').trim();
      if (q === 'Raushan') {
        return { status: 'resolved', name: 'Raushan Kumar', phone: '+15551234567', candidates: [] };
      }
      if (q === 'Rahul') {
        return {
          status: 'ambiguous',
          candidates: [
            { name: 'Rahul Sharma', detail: '+15550001111' },
            { name: 'Rahul Verma', detail: '+15550002222' },
          ],
        };
      }
      return { status: 'not_found', candidates: [] };
    },
    async sendMessage({ name, phone, message }) {
      sends.push({ name, phone, message });
      return { status: 'sent', to: name, phone, sentAt: new Date().toISOString(), detail: 'Mock sent.' };
    },
  };
}

test.afterEach(() => {
  whatsapp.__clearClientOverride();
  sends = [];
});

// --- Phone helpers -----------------------------------------------------

test('browserService exports getBrowser — regression: Connect threw "getBrowser is not a function"', () => {
  // whatsappService.js destructures { getBrowser } from browserService.
  // The function existed but was missing from module.exports, so every
  // real Connect click failed. The mock-client tests never called the
  // real ensurePage(), so they could not catch it — this test does.
  const { getBrowser } = require('../src/services/browserService');
  assert.equal(typeof getBrowser, 'function');
});

test('getStatus persists the session when it observes a login — regression: connect, then auto-disconnect on the next task', async () => {
  // Real bug: after a QR scan the page was already on WhatsApp Web,
  // so the status poll took the "already here" branch, saw
  // "connected", and never wrote the state file. The session lived
  // only in memory, so the next backend restart silently logged the
  // user out. A second, related bug: STATE_FILE pointed at
  // backend/src/data/ instead of backend/data/ (one ".." short), so
  // the file would not even have been gitignored.
  const stateFile = path.join(__dirname, '..', 'data', 'whatsapp-state.json');
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ dummy: 'pre-existing file' }));
  const fakePage = {
    url: () => 'https://web.whatsapp.com/',
    isClosed: () => false,
    // detectState() calls page.evaluate(fn); the fake answers as a
    // logged-in page would, whatever the function asks.
    evaluate: async () => ({ qr: false, loggedIn: true }),
    close: async () => {},
  };
  const fakeContext = {
    newPage: async () => fakePage,
    // persistSession() calls this — the marker proves the write ran.
    // Phase 2: session is saved encrypted via storageState() object.
    storageState: async () => ({ marker: 'fake-session' }),
    close: async () => {},
  };
  const fakeBrowser = { newContext: async () => fakeContext };
  whatsapp.__setBrowserOverride(fakeBrowser);
  try {
    const status = await whatsapp.getStatus();
    assert.equal(status.status, 'connected');
    // Phase 2: state is encrypted at rest; plaintext marker must not
    // appear in the file, and decrypting restores the session object.
    const encFile = path.join(__dirname, '..', 'data', 'whatsapp-state.enc');
    const raw = fs.readFileSync(encFile, 'utf8');
    assert.equal(raw.includes('fake-session'), false);
    const secretStore = require('../src/services/secretStore');
    assert.equal(JSON.parse(secretStore.decrypt(raw.trim())).marker, 'fake-session');
    // Legacy plaintext retired to backup, not silently deleted.
    assert.equal(fs.existsSync(stateFile), false);
    assert.equal(fs.existsSync(`${stateFile}.pre-encryption.bak`), true);
  } finally {
    // disconnect() closes the fakes and deletes the state file, then
    // the browser override is cleared so later tests are unaffected.
    await whatsapp.disconnect();
    whatsapp.__clearBrowserOverride();
  }
  assert.equal(fs.existsSync(stateFile), false);
});

test('nodemon ignores backend/data — regression: connect, then auto-disconnect after a few seconds', () => {
  // Root cause, proven in the VM: the backend runs under nodemon
  // (`npm run dev`), which by default watches *.json under backend/
  // — and the app rewrites backend/data/whatsapp-state.json on every
  // connected status poll (every 3s while the panel is open) plus
  // backend/data/history.json on every chat message. Each write
  // restarted the backend and destroyed the in-memory browser
  // session, so the connection dropped seconds after the QR scan.
  // Writing a probe .json into backend/data/ reproduced the restart;
  // with this config the same write must not restart it.
  const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'nodemon.json'), 'utf8'));
  const watchesData = (cfg.watch || []).some((w) => /data/.test(w));
  const ignoresData = (cfg.ignore || []).some((w) => /data/.test(w));
  assert.equal(watchesData, false);
  assert.equal(ignoresData, true);
});

test('persistSession throttles repeat writes — regression: every 3s poll rewrote the state file', async () => {
  // The status poll runs every 3s while the panel is open; rewriting
  // the session file on every poll was the write churn that tripped
  // the file watcher and restarted the backend. The first connected
  // observation still saves immediately; a second one a moment later
  // must not rewrite.
  const stateFile = path.join(__dirname, '..', 'data', 'whatsapp-state.json');
  // A state file must exist first: with no page and no saved session,
  // getStatus() answers 'disconnected' without launching a browser.
  // (In the real flow the page already exists — Connect created it.)
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify({ dummy: 'pre-existing file' }));
  let writes = 0;
  const fakePage = {
    url: () => 'https://web.whatsapp.com/',
    isClosed: () => false,
    evaluate: async () => ({ qr: false, loggedIn: true }),
    close: async () => {},
  };
  const fakeContext = {
    newPage: async () => fakePage,
    storageState: async () => {
      writes += 1;
      return { marker: 'fake-session' };
    },
    close: async () => {},
  };
  whatsapp.__setBrowserOverride({ newContext: async () => fakeContext });
  try {
    assert.equal((await whatsapp.getStatus()).status, 'connected');
    assert.equal((await whatsapp.getStatus()).status, 'connected');
    assert.equal(writes, 1);
  } finally {
    await whatsapp.disconnect();
    whatsapp.__clearBrowserOverride();
  }
  assert.equal(fs.existsSync(stateFile), false);
});

test('resolveContact finds a contact whose search box appears late — regression: "contact is there but lookup failed"', async () => {
  // Live failure reported 2026-12-09: the task got past the
  // connection check (WhatsApp WAS connected) and failed with
  // 'Could not look up "Nav" on WhatsApp: Could not find the
  // WhatsApp search box.' The chat list was visible, but the search
  // box had not rendered at the exact moment the lookup ran — and
  // findInPage checked once with locator.count(), which does not
  // wait. The fake page below renders the search box only after the
  // first pause, the way a slow WhatsApp Web load does; the lookup
  // must wait and find it instead of failing.
  const stateFile = path.join(__dirname, '..', 'data', 'whatsapp-state.json');
  let searchReady = false;
  let sawEmptyFirstPass = false;
  const fakePage = {
    url: () => 'https://web.whatsapp.com/',
    isClosed: () => false,
    // evaluate() answers in call order: detectState, search results,
    // row click, open-chat header name (verifyOpenChat), contact-info
    // panel text.
    evaluate: (() => {
      let calls = 0;
      return async () => {
        calls += 1;
        if (calls === 1) return { qr: false, loggedIn: true };
        if (calls === 2) return [{ name: 'Raushan Kumar', detail: '+15551234567' }];
        if (calls === 3) return true;
        if (calls === 4) return { titles: ['Raushan Kumar'], fallbackText: 'Raushan Kumar' };
        return 'Raushan Kumar\n+15551234567\n';
      };
    })(),
    locator: () => ({
      first: () => ({
        count: async () => {
          if (!searchReady) {
            sawEmptyFirstPass = true;
            return 0;
          }
          return 1;
        },
        click: async () => {},
      }),
    }),
    keyboard: { type: async () => {}, press: async () => {} },
    // The render finishes during the first pause findInPage takes.
    waitForTimeout: async () => {
      searchReady = true;
    },
    close: async () => {},
  };
  const fakeContext = {
    newPage: async () => fakePage,
    // Phase 2: session is saved encrypted via storageState() object.
    storageState: async () => ({ marker: 'fake-session' }),
    close: async () => {},
  };
  whatsapp.__setBrowserOverride({ newContext: async () => fakeContext });
  try {
    const resolution = await whatsapp.resolveContact('Raushan');
    assert.equal(sawEmptyFirstPass, true); // the retry path was exercised
    assert.equal(resolution.status, 'resolved');
    assert.equal(resolution.name, 'Raushan Kumar');
    assert.equal(resolution.phone, '+15551234567');
  } finally {
    await whatsapp.disconnect();
    whatsapp.__clearBrowserOverride();
  }
  assert.equal(fs.existsSync(stateFile), false);
});

test('normalizePhone strips formatting and requires 8-15 digits', () => {
  assert.equal(normalizePhone('+1 (555) 123-4567'), '+15551234567');
  assert.equal(normalizePhone('15551234567'), '+15551234567');
  assert.equal(normalizePhone('+44 20 7946 0958'), '+442079460958');
  assert.equal(normalizePhone('not a number'), '');
  assert.equal(normalizePhone('123'), ''); // too short
  assert.equal(normalizePhone(''), '');
  assert.equal(normalizePhone(null), '');
});

test('isPhoneLike accepts digit strings, rejects names', () => {
  assert.equal(isPhoneLike('+15551234567'), true);
  assert.equal(isPhoneLike('Raushan'), false);
  assert.equal(isPhoneLike(''), false);
});

test('scoreName ranks exact > first-name > startsWith > includes', () => {
  assert.equal(scoreName('Raushan Kumar', 'Raushan Kumar'), 100);
  assert.equal(scoreName('Raushan', 'Raushan Kumar'), 90);
  assert.equal(scoreName('Rau', 'Raushan Kumar'), 80);
  assert.equal(scoreName('shan', 'Raushan Kumar'), 50);
  assert.equal(scoreName('Rahul', 'Raushan Kumar'), 0);
  assert.equal(scoreName('raushan', 'Raushan Kumar'), 90); // case-insensitive
  assert.equal(scoreName('', 'Raushan Kumar'), 0);
});

// --- Contact matching --------------------------------------------------

test('matchContacts resolves a single clear match', () => {
  const r = matchContacts('Raushan', [
    { name: 'Raushan Kumar', detail: '+15551234567' },
    { name: 'Priyanka Kumari', detail: '+15550003333' },
  ]);
  assert.equal(r.status, 'resolved');
  assert.equal(r.name, 'Raushan Kumar');
});

test('matchContacts stays ambiguous on a first-name tie — never guesses', () => {
  const r = matchContacts('Rahul', [
    { name: 'Rahul Sharma', detail: '+15550001111' },
    { name: 'Rahul Verma', detail: '+15550002222' },
  ]);
  assert.equal(r.status, 'ambiguous');
  assert.equal(r.candidates.length, 2);
});

test('matchContacts resolves when one candidate clearly outscores the other', () => {
  const r = matchContacts('Rahul Sharma', [
    { name: 'Rahul Sharma', detail: '+15550001111' },
    { name: 'Rahul Verma', detail: '+15550002222' },
  ]);
  assert.equal(r.status, 'resolved');
  assert.equal(r.name, 'Rahul Sharma');
});

test('matchContacts reports not_found when nothing matches', () => {
  const r = matchContacts('Nobody', [{ name: 'Raushan Kumar', detail: '+15551234567' }]);
  assert.equal(r.status, 'not_found');
  assert.deepEqual(r.candidates, []);
});

// --- Planner routing ---------------------------------------------------

test('planner routes the three brief examples to a send_whatsapp plan', () => {
  for (const instruction of [
    'Send Raushan a WhatsApp message saying Hi',
    'Tell Rahul I will call him tomorrow',
    'Message Piyush that I have completed the project',
  ]) {
    const plan = ruleBasedPlan(instruction);
    assert.equal(plan.kind, 'send_whatsapp', instruction);
    assert.equal(plan.needsApproval, true, instruction);
    assert.deepEqual(
      plan.steps.map((s) => s.tool),
      ['prepare_message', 'send_whatsapp'],
      instruction
    );
  }
});

test('planner extracts recipient and message text from the instruction', () => {
  assert.equal(extractRecipient('Send Raushan a WhatsApp message saying Hi'), 'Raushan');
  assert.equal(extractRecipient('Tell Rahul I will call him tomorrow'), 'Rahul');
  assert.equal(extractMessageText('Send Raushan a WhatsApp message saying Hi'), 'Hi');
  assert.equal(extractMessageText('Tell Rahul I will call him tomorrow'), 'I will call him tomorrow');
  assert.equal(extractMessageText('Message Piyush that I have completed the project'), 'I have completed the project');
});

test('extractors never treat the word WhatsApp as the recipient or the message', () => {
  // "Send a WhatsApp message" names nobody: the planner must ask
  // who it is for instead of planning a send to "Whats".
  assert.equal(extractRecipient('Send a WhatsApp message'), '');
  assert.equal(extractMessageText('Send a WhatsApp message'), '');
  assert.equal(extractRecipient('Send a WhatsApp message to Raushan saying Hi'), 'Raushan');
  assert.equal(ruleBasedPlan('Send a WhatsApp message').kind, 'answer');
});

test('extractors handle "Send <message> to <Name>" word order (audit 2026-12-09)', () => {
  // The acceptance phrasing used to plan a send to "Hi" with an
  // empty message: the first capitalised word after "Send" was taken
  // as the name. The recipient is the name after "to"/"for", and the
  // message is the text before it.
  assert.equal(extractRecipient('Send Hi, how are you? to Nav on WhatsApp.'), 'Nav');
  assert.equal(extractMessageText('Send Hi, how are you? to Nav on WhatsApp.'), 'Hi, how are you?');
  assert.equal(extractRecipient('Send Hi to Sudh Bhoj on WhatsApp.'), 'Sudh Bhoj');
  assert.equal(extractMessageText('Send Hi to Sudh Bhoj on WhatsApp.'), 'Hi');
  // "The message is: X" is explicit: the message is X, not the tail
  // of the instruction. Before the fix the plan carried the garbled
  // "Nav through WhatsApp. The message is: Hi, how are you".
  assert.equal(extractRecipient('Send a message to Nav through WhatsApp. The message is: Hi, how are you?'), 'Nav');
  assert.equal(extractMessageText('Send a message to Nav through WhatsApp. The message is: Hi, how are you?'), 'Hi, how are you?');
  // A greeting with nobody named is not a recipient: the planner
  // asks who it is for instead of planning a send to "Hi".
  assert.equal(extractRecipient('Send Hi, how are you? to my test contact on WhatsApp.'), '');
  assert.equal(ruleBasedPlan('Send Hi, how are you? to my test contact on WhatsApp.').kind, 'answer');
  // The full acceptance command plans with the right recipient and
  // the exact message.
  const plan = ruleBasedPlan('Send Hi, how are you? to Nav on WhatsApp.');
  assert.equal(plan.kind, 'send_whatsapp');
  assert.equal(plan.steps[1].tool, 'send_whatsapp');
  assert.equal(plan.steps[1].args.recipient, 'Nav');
  assert.equal(plan.steps[1].args.message, 'Hi, how are you?');
});

test('isWhatsAppSendIntent is false for email — email keeps its old behaviour', () => {
  assert.equal(isWhatsAppSendIntent('Send an email to the team saying the meeting moved to 3 PM'), false);
  assert.equal(isWhatsAppSendIntent('Send Raushan a WhatsApp message saying Hi'), true);
  assert.equal(isWhatsAppSendIntent('Tell Rahul I will call him tomorrow'), true);
  assert.equal(isWhatsAppSendIntent('Send my friend a message saying I am busy right now'), true);
  assert.equal(isWhatsAppSendIntent('What is the capital of France?'), false);
});

test('repairPlan fills a missing send recipient/message from the instruction', () => {
  // A blank message is allowed when a prepare step precedes the send
  // — the executor fills it from the draft at send time.
  const withPrepare = repairPlan(
    {
      kind: 'send_whatsapp',
      needsApproval: true,
      steps: [
        { tool: 'prepare_message', args: { recipient: 'Raushan', purpose: 'say hi' }, purpose: 'Draft' },
        { tool: 'send_whatsapp', args: { recipient: 'Raushan', message: '' }, purpose: 'Send' },
      ],
    },
    'Send Raushan a WhatsApp message saying Hi'
  );
  assert.ok(withPrepare);
  assert.equal(withPrepare.steps[1].args.recipient, 'Raushan');
  assert.equal(withPrepare.steps[1].args.message, '');
  // Without a prepare step the message must come from the instruction.
  const repaired = repairPlan(
    {
      kind: 'send_whatsapp',
      needsApproval: true,
      steps: [{ tool: 'send_whatsapp', args: { recipient: '', message: '' }, purpose: 'Send' }],
    },
    'Send Raushan a WhatsApp message saying Hi'
  );
  assert.ok(repaired);
  assert.equal(repaired.steps[0].args.recipient, 'Raushan');
  assert.equal(repaired.steps[0].args.message, 'Hi');
  // Nothing derivable at all → null → rules fallback.
  assert.equal(
    repairPlan(
      { kind: 'send_whatsapp', needsApproval: true, steps: [{ tool: 'send_whatsapp', args: {}, purpose: 'Send' }] },
      'Send a WhatsApp message'
    ),
    null
  );
});

// --- send_whatsapp tool guards ------------------------------------------

test('send_whatsapp tool refuses to run without approval', async () => {
  whatsapp.__setClientOverride(makeMockClient());
  await assert.rejects(
    () => runTool('send_whatsapp', { recipient: 'Raushan', message: 'Hi' }),
    /requires approval/
  );
  assert.equal(sends.length, 0);
});

test('send_whatsapp tool validates its inputs even when approved', async () => {
  whatsapp.__setClientOverride(makeMockClient());
  await assert.rejects(() => runTool('send_whatsapp', { recipient: 'Raushan', message: '   ', approved: true }), /needs a message/);
  await assert.rejects(() => runTool('send_whatsapp', { recipient: '', message: 'Hi', approved: true }), /needs a recipient/);
  assert.equal(sends.length, 0);
});

test('send_whatsapp tool sends once with approval and the mock client', async () => {
  whatsapp.__setClientOverride(makeMockClient());
  const result = await runTool('send_whatsapp', { recipient: 'Raushan', message: 'Hi', phone: '+15551234567', approved: true });
  assert.equal(result.status, 'sent');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].message, 'Hi');
  assert.equal(sends[0].phone, '+15551234567');
});

test('send_whatsapp is the only non-readOnly tool; resolve_whatsapp_contact is read-only', () => {
  assert.equal(getTool('send_whatsapp').readOnly, false);
  assert.equal(getTool('send_whatsapp').needsApproval, true);
  assert.equal(getTool('resolve_whatsapp_contact').readOnly, true);
  assert.equal(getTool('prepare_message').readOnly, true);
});

test('resolve_whatsapp_contact returns the mock resolution without sending', async () => {
  whatsapp.__setClientOverride(makeMockClient());
  const resolved = await runTool('resolve_whatsapp_contact', { name: 'Raushan' });
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.phone, '+15551234567');
  const ambiguous = await runTool('resolve_whatsapp_contact', { name: 'Rahul' });
  assert.equal(ambiguous.status, 'ambiguous');
  assert.equal(sends.length, 0);
});

// --- Draft edit transitions ---------------------------------------------

test('updateTaskDraft edits the draft and send step, clears the contact', () => {
  const task = tasks.createTask('Send Raushan a WhatsApp message saying Hi');
  tasks.updateTask(task.id, {
    status: 'awaiting_approval',
    plan: {
      kind: 'send_whatsapp',
      steps: [
        { tool: 'prepare_message', args: { recipient: 'Raushan', purpose: 'say hi' } },
        { tool: 'send_whatsapp', args: { recipient: 'Raushan', message: 'Hi' } },
      ],
    },
    steps: [
      { tool: 'prepare_message', args: { recipient: 'Raushan', purpose: 'say hi' }, status: 'completed' },
      { tool: 'send_whatsapp', args: { recipient: 'Raushan', message: 'Hi' }, status: 'pending' },
    ],
    toolResults: {
      prepare_message: { draft: 'Hi', recipient: 'Raushan', purpose: 'say hi' },
      whatsapp_contact: { status: 'resolved', name: 'Raushan Kumar', phone: '+15551234567' },
    },
  });
  const updated = tasks.updateTaskDraft(task.id, { recipient: 'Rahul Sharma', message: 'Hello there' });
  assert.ok(updated);
  assert.equal(updated.toolResults.prepare_message.draft, 'Hello there');
  assert.equal(updated.toolResults.prepare_message.recipient, 'Rahul Sharma');
  assert.equal(updated.toolResults.whatsapp_contact, undefined); // re-resolved before approval
  assert.equal(updated.plan.steps[1].args.recipient, 'Rahul Sharma');
  assert.equal(updated.plan.steps[1].args.message, 'Hello there');
  assert.equal(updated.steps[1].args.recipient, 'Rahul Sharma');
});

test('updateTaskDraft refuses when the task is not awaiting approval', () => {
  const task = tasks.createTask('Search the web');
  assert.equal(tasks.updateTaskDraft(task.id, { recipient: 'Raushan', message: 'Hi' }), null);
});

test('updateTaskDraft refuses empty recipient or message', () => {
  const task = tasks.createTask('Send Raushan a WhatsApp message saying Hi');
  tasks.updateTask(task.id, { status: 'awaiting_approval' });
  assert.equal(tasks.updateTaskDraft(task.id, { recipient: '', message: 'Hi' }), 'invalid');
  assert.equal(tasks.updateTaskDraft(task.id, { recipient: 'Raushan', message: '   ' }), 'invalid');
});

// --- Full approval → send flow (mock client) -----------------------------

test('approval→send flow: pauses with the number, sends once on approval', async () => {
  whatsapp.__setClientOverride(makeMockClient());
  const task = tasks.createTask('Send Raushan a WhatsApp message saying Hi');
  const paused = await executeTask(task.id);
  assert.equal(paused.status, 'awaiting_approval');
  // The card shows the resolved number before any decision.
  assert.equal(paused.toolResults.whatsapp_contact.status, 'resolved');
  assert.equal(paused.toolResults.whatsapp_contact.phone, '+15551234567');
  assert.equal(sends.length, 0); // nothing sent before approval

  const approved = tasks.approveTask(task.id);
  assert.ok(approved);
  const done = await finishApprovedTask(task.id);
  assert.equal(done.status, 'completed');
  assert.equal(done.toolResults.send_whatsapp.status, 'sent');
  assert.equal(done.toolResults.send_whatsapp.phone, '+15551234567');
  assert.equal(done.toolResults.send_log.length, 1);
  assert.equal(sends.length, 1);
  assert.equal(sends[0].message, 'Hi');
  assert.match(done.summary, /Raushan/);
});

test('duplicate-send prevention: approving twice or finishing twice never resends', async () => {
  whatsapp.__setClientOverride(makeMockClient());
  const task = tasks.createTask('Send Raushan a WhatsApp message saying Hi');
  await executeTask(task.id);
  tasks.approveTask(task.id);
  const done = await finishApprovedTask(task.id);
  assert.equal(done.status, 'completed');
  assert.equal(sends.length, 1);

  // The task is completed, so it can no longer be approved at all.
  assert.equal(tasks.approveTask(task.id), null);
  // And finishing it again returns the recorded result, not a resend.
  const again = await finishApprovedTask(task.id);
  assert.equal(again.status, 'completed');
  assert.equal(sends.length, 1);
  assert.equal(again.toolResults.send_log.length, 1);
});

test('fail fast when WhatsApp is disconnected: no approval card, nothing sent', async () => {
  whatsapp.__setClientOverride(makeMockClient({ connected: false }));
  const task = tasks.createTask('Send Raushan a WhatsApp message saying Hi');
  const result = await executeTask(task.id);
  assert.equal(result.status, 'failed');
  assert.match(result.errorMessage, /not connected/);
  assert.equal(sends.length, 0);
});

test('transient unknown status is re-checked once instead of failing — regression: panel showed Connected, task said not connected', async () => {
  // The status check can briefly read "unknown" (page reloading, slow
  // render) right after the panel showed Connected. The task must
  // look once more instead of failing on the first unclear reading.
  const mock = makeMockClient();
  let calls = 0;
  mock.getStatus = async () => (++calls === 1 ? { status: 'unknown' } : { status: 'connected' });
  whatsapp.__setClientOverride(mock);
  const task = tasks.createTask('Send Raushan a WhatsApp message saying Hi');
  const paused = await executeTask(task.id);
  assert.equal(paused.status, 'awaiting_approval');
  assert.equal(calls, 2);
  assert.equal(sends.length, 0);
});

test('persistent unknown status fails with a distinct message, not "not connected"', async () => {
  const mock = makeMockClient();
  mock.getStatus = async () => ({ status: 'unknown' });
  whatsapp.__setClientOverride(mock);
  const task = tasks.createTask('Send Raushan a WhatsApp message saying Hi');
  const result = await executeTask(task.id);
  assert.equal(result.status, 'failed');
  assert.match(result.errorMessage, /Could not confirm the WhatsApp connection/);
  assert.equal(sends.length, 0);
});

test('ambiguous contact pauses for clarification and bounces back on approve', async () => {
  whatsapp.__setClientOverride(makeMockClient());
  const task = tasks.createTask('Tell Rahul I will call him tomorrow');
  const paused = await executeTask(task.id);
  assert.equal(paused.status, 'awaiting_approval');
  assert.equal(paused.toolResults.whatsapp_contact.status, 'ambiguous');
  assert.equal(paused.toolResults.whatsapp_contact.candidates.length, 2);
  assert.equal(sends.length, 0);

  // Approving an ambiguous recipient must not send: the task goes
  // back to awaiting approval with the problem attached.
  tasks.approveTask(task.id);
  const bounced = await finishApprovedTask(task.id);
  assert.equal(bounced.status, 'awaiting_approval');
  assert.match(bounced.errorMessage, /More than one contact/);
  assert.equal(sends.length, 0);
});

test('resolveContact finds NAV by role, waiting for load and results — the reported NAV failure', async () => {
  // The reported failure: 'Could not look up "NAV" on WhatsApp:
  // Could not find the WhatsApp search box.' The contact exists.
  // This test proves the fixed lookup: the page is still loading on
  // the first check (unknown), the search box is found only through
  // its accessibility role (every CSS selector misses), and the
  // results arrive after a delay — all three waits must succeed.
  const stateFile = path.join(__dirname, '..', 'data', 'whatsapp-state.json');
  let detectCalls = 0;
  let resultsCalls = 0;
  let roleUsed = false;
  let realClicked = false;
  const fakePage = {
    url: () => 'https://web.whatsapp.com/',
    isClosed: () => false,
    // Branch on the evaluated function's source: detectState,
    // search results, row click, open-chat header, phone panel.
    evaluate: async (fn) => {
      const src = typeof fn === 'function' ? fn.toString() : '';
      if (src.includes('dispatchEvent')) return true;
      if (src.includes('loggedIn')) {
        detectCalls += 1;
        return detectCalls === 1 ? { qr: false, loggedIn: false } : { qr: false, loggedIn: true };
      }
      if (src.includes('cell-frame-container')) {
        resultsCalls += 1;
        return resultsCalls === 1 ? [] : [{ name: 'NAV', detail: '+919876543210' }];
      }
      if (src.includes('conversation-header')) {
        // The header's first titled element is the "Contact info"
        // control, not the name — the live NAV failure. The reader
        // must skip it and return the actual name.
        return { titles: ['Contact info', 'NAV'], fallbackText: 'NAV' };
      }
      if (src.includes('contact-info')) return 'NAV\n+919876543210\n';
      return null;
    },
    locator: (sel) => ({
      first: () => ({
        // Only the conversation header matches by CSS; every CSS
        // search-box selector misses, so the role path must find it.
        count: async () => (sel.includes('header') ? 1 : 0),
        click: async () => {},
      }),
    }),
    getByRole: () => ({
      first: () => ({
        count: async () => {
          roleUsed = true;
          return 1;
        },
        click: async () => {},
      }),
    }),
    getByLabel: () => ({
      first: () => ({
        count: async () => 0,
        click: async () => {},
      }),
    }),
    keyboard: { type: async () => {}, press: async () => {} },
    waitForTimeout: async () => {},
    screenshot: async () => {},
    title: async () => 'WhatsApp',
    close: async () => {},
    // The row click uses a real click on the matched row element.
    evaluateHandle: async () => ({
      asElement: () => ({
        click: async () => {
          realClicked = true;
        },
      }),
      dispose: async () => {},
    }),
  };
  const fakeContext = {
    newPage: async () => fakePage,
    // Phase 2: session is saved encrypted via storageState() object.
    storageState: async () => ({ marker: 'fake-session' }),
    close: async () => {},
  };
  whatsapp.__setBrowserOverride({ newContext: async () => fakeContext });
  try {
    const resolution = await whatsapp.resolveContact('NAV');
    assert.equal(roleUsed, true); // found by accessibility role, not CSS
    assert.equal(realClicked, true); // real click on the row, not a synthetic event
    assert.ok(detectCalls >= 2); // waited for WhatsApp to finish loading
    assert.ok(resultsCalls >= 2); // waited for search results to appear
    assert.equal(resolution.status, 'resolved');
    assert.equal(resolution.name, 'NAV');
    assert.equal(resolution.phone, '+919876543210');
  } finally {
    await whatsapp.disconnect();
    whatsapp.__clearBrowserOverride();
  }
  assert.equal(fs.existsSync(stateFile), false);
});

test('missing search box saves diagnostics and names the real reason — never "contact not found"', async () => {
  // If the box truly cannot be found, the failure must carry
  // evidence (screenshot + page summary) and the actual reason:
  // the search never ran, so the contact's existence is unknown.
  const diagDir = path.join(__dirname, '..', 'data', 'whatsapp-diagnostics');
  const fakePage = {
    url: () => 'https://web.whatsapp.com/',
    isClosed: () => false,
    evaluate: async (fn) => {
      const src = typeof fn === 'function' ? fn.toString() : '';
      if (src.includes('loggedIn')) return { qr: false, loggedIn: true };
      if (src.includes('contenteditable')) {
        return {
          url: 'https://web.whatsapp.com/',
          title: 'WhatsApp',
          hasChatList: true,
          editables: [{ dataTab: '10', ariaLabel: 'Type a message', role: 'textbox', testId: null }],
          bodyText: 'NAV',
        };
      }
      return null;
    },
    locator: () => ({ first: () => ({ count: async () => 0, click: async () => {} }) }),
    getByRole: () => ({ first: () => ({ count: async () => 0, click: async () => {} }) }),
    getByLabel: () => ({ first: () => ({ count: async () => 0, click: async () => {} }) }),
    keyboard: { type: async () => {}, press: async () => {} },
    waitForTimeout: async () => {},
    screenshot: async ({ path: outPath }) => {
      fs.writeFileSync(outPath, Buffer.from('fake-png'));
    },
    title: async () => 'WhatsApp',
    close: async () => {},
  };
  const fakeContext = {
    newPage: async () => fakePage,
    // Phase 2: session is saved encrypted via storageState() object.
    storageState: async () => ({ marker: 'fake-session' }),
    close: async () => {},
  };
  whatsapp.__setBrowserOverride({ newContext: async () => fakeContext });
  try {
    await assert.rejects(whatsapp.resolveContact('NAV'), (err) => {
      assert.match(err.message, /Could not find the WhatsApp search box/);
      assert.match(err.message, /WhatsApp state: connected/);
      assert.match(err.message, /does not mean the contact is missing/);
      assert.match(err.message, /Diagnostics saved to .*whatsapp-diagnostics/);
      return true;
    });
    const files = fs.readdirSync(diagDir).filter((f) => f.startsWith('search-box-'));
    assert.ok(files.some((f) => f.endsWith('.png')));
    const jsonFile = files.find((f) => f.endsWith('.json'));
    assert.ok(jsonFile);
    const summary = JSON.parse(fs.readFileSync(path.join(diagDir, jsonFile), 'utf8'));
    assert.equal(summary.state, 'connected');
    assert.equal(summary.hasChatList, true);
    assert.equal(summary.editables.length, 1);
  } finally {
    await whatsapp.disconnect();
    whatsapp.__clearBrowserOverride();
    try {
      for (const f of fs.readdirSync(diagDir)) fs.unlinkSync(path.join(diagDir, f));
      fs.rmdirSync(diagDir);
    } catch {
      /* diagnostics are best-effort */
    }
  }
});

test('verifyOpenChat fails only on a definite wrong conversation', async () => {
  const pageFor = (titles, fallbackText = '') => ({
    evaluate: async () => ({ titles, fallbackText }),
  });
  // Exact match passes and returns the open name.
  assert.equal(await whatsapp.verifyOpenChat(pageFor(['NAV'], 'NAV'), { name: 'NAV' }), 'NAV');
  // A different conversation fails instead of sending to the wrong person.
  await assert.rejects(whatsapp.verifyOpenChat(pageFor(['Rahul'], 'Rahul'), { name: 'NAV' }), /wrong conversation/);
  // An unreadable header passes — markup drift must not block a send.
  assert.equal(await whatsapp.verifyOpenChat({ evaluate: async () => null }, { name: 'NAV' }), null);
  // Phone path: matching digits pass, different digits fail.
  assert.equal(
    await whatsapp.verifyOpenChat(pageFor(['+919876543210']), { phone: '+919876543210' }),
    '+919876543210'
  );
  await assert.rejects(
    whatsapp.verifyOpenChat(pageFor(['+911111111111']), { phone: '+919876543210' }),
    /wrong conversation/
  );
});

test('pickHeaderName skips the "Contact info" control — the live NAV failure', () => {
  // The conversation header's first titled element is the control
  // that opens the contact-info drawer; the name comes after it.
  assert.equal(
    whatsapp.pickHeaderName(['Contact info', 'Abhinav Bhaiya Prayagraj 4th Year'], ''),
    'Abhinav Bhaiya Prayagraj 4th Year'
  );
  assert.equal(whatsapp.pickHeaderName(['Contact info'], 'NAV'), 'NAV');
  assert.equal(whatsapp.pickHeaderName([], ''), null);
  assert.equal(whatsapp.pickHeaderName(['Group info', 'Family'], ''), 'Family');
});

test('matchContacts treats a substring as a possible match, never an auto-send — the live NAV failure', () => {
  // "Nav" inside "Abhinav Bhaiya Prayagraj 4th Year" scored 55
  // (includes) and auto-resolved because it was the only candidate.
  // That sent the task toward the wrong person. A substring match
  // must pause as ambiguous with the full name shown, so the user
  // confirms it instead.
  const r = matchContacts('Nav', [{ name: 'Abhinav Bhaiya Prayagraj 4th Year', detail: '+919876543210' }]);
  assert.equal(r.status, 'ambiguous');
  assert.deepEqual(r.candidates, ['Abhinav Bhaiya Prayagraj 4th Year']);
  assert.match(r.detail, /only partly matches "Abhinav Bhaiya Prayagraj 4th Year"/);
  // The same substring rule applies to a last-name-only query.
  const last = matchContacts('Bhoj', [{ name: 'Sudh Bhoj', detail: '+919876543210' }]);
  assert.equal(last.status, 'ambiguous');
  // Strong matches still resolve: exact name, first name, starts-with.
  assert.equal(matchContacts('NAV', [{ name: 'NAV', detail: '' }]).status, 'resolved');
  assert.equal(matchContacts('Raushan', [{ name: 'Raushan Kumar', detail: '' }]).status, 'resolved');
  assert.equal(matchContacts('Rah', [{ name: 'Rahul Sharma', detail: '' }]).status, 'resolved');
});

test('the reported Nav task pauses on the partial match, then sends after the full name is confirmed', async () => {
  // The exact live scenario: "Send a message to Nav through
  // WhatsApp. The message is: Hi, how are you?" — "Nav" only partly
  // matches "Abhinav Bhaiya Prayagraj 4th Year". Nothing may be
  // sent until the user confirms the full name.
  const mock = {
    async getStatus() {
      return { status: 'connected' };
    },
    async resolveContact(query) {
      const q = (query || '').trim();
      if (q === 'Nav') {
        return {
          status: 'ambiguous',
          candidates: ['Abhinav Bhaiya Prayagraj 4th Year'],
          detail:
            '"Nav" only partly matches "Abhinav Bhaiya Prayagraj 4th Year". If that is the right person, edit the recipient to the full name "Abhinav Bhaiya Prayagraj 4th Year" and approve again.',
        };
      }
      if (q === 'Abhinav Bhaiya Prayagraj 4th Year') {
        return { status: 'resolved', name: 'Abhinav Bhaiya Prayagraj 4th Year', phone: '+919876543210', candidates: [] };
      }
      return { status: 'not_found', candidates: [] };
    },
    async sendMessage({ name, phone, message }) {
      sends.push({ name, phone, message });
      return { status: 'sent', to: name, phone, sentAt: new Date().toISOString(), detail: 'Mock sent.' };
    },
  };
  whatsapp.__setClientOverride(mock);
  const task = tasks.createTask('Send a message to Nav through WhatsApp. The message is: Hi, how are you?');
  const paused = await executeTask(task.id);
  assert.equal(paused.status, 'awaiting_approval');
  assert.equal(paused.toolResults.whatsapp_contact.status, 'ambiguous');
  assert.deepEqual(paused.toolResults.whatsapp_contact.candidates, ['Abhinav Bhaiya Prayagraj 4th Year']);
  assert.equal(sends.length, 0);

  // Approving the partial match must not send: it bounces back
  // with the partial-match explanation attached.
  tasks.approveTask(task.id);
  const bounced = await finishApprovedTask(task.id);
  assert.equal(bounced.status, 'awaiting_approval');
  assert.match(bounced.errorMessage, /only partly matches "Abhinav Bhaiya Prayagraj 4th Year"/);
  assert.equal(sends.length, 0);

  // Confirming the full name resolves exactly and the send goes
  // through with the exact message. (The draft edit sends both
  // fields, as the approval card's edit form does.)
  tasks.updateTaskDraft(task.id, { recipient: 'Abhinav Bhaiya Prayagraj 4th Year', message: 'Hi, how are you?' });
  tasks.approveTask(task.id);
  const done = await finishApprovedTask(task.id);
  assert.equal(done.status, 'completed');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].name, 'Abhinav Bhaiya Prayagraj 4th Year');
  assert.equal(sends[0].message, 'Hi, how are you?');
});
