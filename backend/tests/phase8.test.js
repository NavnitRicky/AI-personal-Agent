// Phase 8 tests — Central AI Orchestration.
// MOCKED integrations, labelled as such: WhatsApp client override,
// IMAP client factory, Google Calendar/YouTube fetch overrides,
// browser search stub (require.cache, same pattern as
// planner-repair.test.js), and a fake model provider passed to the
// router. No real accounts, network, or AI key. The AI provider is
// deliberately unconfigured except where a fake provider is
// injected, so degraded deterministic paths are exercised honestly.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.APP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mypersonalai-phase8-'));
delete process.env.GROQ_API_KEY;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.GOOGLE_OAUTH_CLIENT_ID;
delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;

// Browser stub seeded before any src module loads (web research).
let webSearchBehaviour = async (query) => ({
  provider: 'stub', query,
  results: [{ title: 'Solar in India', url: 'https://example.com/solar', snippet: 'Solar capacity is growing.' }],
});
const browserServicePath = require.resolve('../src/services/browserService');
require.cache[browserServicePath] = {
  id: browserServicePath, filename: browserServicePath, loaded: true,
  exports: {
    searchWeb: (q, o) => webSearchBehaviour(q, o),
    searchAndCollect: async (query) => ({ provider: 'stub', query, sources: [] }),
    openPage: async (url) => ({ url, title: 'Stub', text: 'Stub text.' }),
    closeBrowser: async () => {},
    getProxyConfig: () => ({}),
    rankResults: (q, items) => items,
    getLaunchArgs: () => [],
    getBrowser: async () => { throw new Error('stub browser'); },
  },
};

const orchestration = require('../src/services/orchestration');
const { orchestratePlan, validateModelIntent, verificationFor, classifyError, planShapeError } = orchestration;
const permissions = require('../src/services/permissions');
const { repairPlan } = require('../src/services/agentPlanner');
const { getTool } = require('../src/services/agentTools');
const authService = require('../src/services/authService');
const tasks = require('../src/services/agentTasks');
const { executeTask, finishApprovedTask } = require('../src/services/agentExecutor');
const whatsapp = require('../src/services/whatsappService');
const mailbox = require('../src/services/emailMailbox');
const calendar = require('../src/services/googleCalendar');
const calendarOAuth = require('../src/services/googleCalendarOAuth');
const youtube = require('../src/services/youtube');
const youtubeOAuth = require('../src/services/youtubeOAuth');
const activity = require('../src/services/activityLog');
const documents = require('../src/services/documents');

const primary = authService.register({ email: 'orch-primary@example.com', password: 'password-123', name: 'Primary' });
const A = primary.user.id;
const TZ = 'Asia/Kolkata';

async function runTask(instruction, userId = A) {
  const task = tasks.createTask(instruction, { userId, supabaseOwnerId: primary.user.supabaseOwnerId });
  return executeTask(task.id);
}
async function approve(task) {
  tasks.approveTask(task.id, A);
  return finishApprovedTask(task.id);
}

// --- Mock WhatsApp (Rahul resolves to one fictional number) ---
let sends = [];
function mockWhatsApp({ connected = true } = {}) {
  whatsapp.__setClientOverride({
    async getStatus() { return connected ? { status: 'connected' } : { status: 'disconnected' }; },
    async resolveContact(q) {
      if ((q || '').trim() === 'Rahul') {
        return { status: 'resolved', name: 'Rahul Sharma', phone: '+15550001111', candidates: [] };
      }
      return { status: 'not_found', candidates: [] };
    },
    async sendMessage({ name, phone, message }) {
      sends.push({ name, phone, message });
      return { status: 'sent', to: name, phone, sentAt: new Date().toISOString(), detail: 'Mock sent.' };
    },
  });
}

// --- Mock IMAP mailbox ---
let mailMessages = [];
function mockMailbox() {
  process.env.EMAIL_USER = 'me@example.com';
  process.env.EMAIL_PASS = 'fake-app-password';
  mailbox.__setClientFactory(() => ({
    async connect() {}, async logout() {}, close() {},
    async list() { return [{ path: 'INBOX', name: 'Inbox', specialUse: '\\Inbox', flags: new Set() }]; },
    async getMailboxLock() { return { release() {} }; },
    async search() { return mailMessages.map((m) => m.uid); },
    async *fetch(range) {
      const uids = String(range).split(',').map(Number);
      for (const m of mailMessages.filter((x) => uids.includes(x.uid))) yield m;
    },
    async fetchOne(uid) { return mailMessages.find((m) => m.uid === Number(uid)) || false; },
  }));
}
function mail(uid, subject, body = 'Body text.') {
  return {
    uid, folder: 'INBOX', threadId: `t-${uid}`, flags: new Set(),
    envelope: {
      from: [{ name: 'Priya', address: 'priya@example.com' }],
      to: [{ address: 'me@example.com' }], subject,
      date: new Date(), messageId: `<m${uid}@example.com>`,
    },
    bodyStructure: {},
    source: Buffer.from(`From: Priya <priya@example.com>\r\nTo: me@example.com\r\nSubject: ${subject}\r\nDate: ${new Date().toUTCString()}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}`),
  };
}

// --- Mock Google Calendar ---
let googleEvents = [];
function mockCalendar() {
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-client';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-secret';
  calendarOAuth.__writeTokensForTest(A, {
    refreshToken: 'fake-refresh', accessToken: 'fake-access',
    expiresAt: Date.now() + 3600000, account: 'me@example.com',
    connectedAt: new Date().toISOString(),
  });
  calendar.__setFetchOverride((url, options = {}) => {
    const method = options.method || 'GET';
    const json = (status, data) => Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(data) });
    const u = String(url);
    if (u.includes('/users/me/calendarList')) {
      return json(200, { items: [{ id: 'primary', summary: 'me@example.com', primary: true, accessRole: 'owner', timeZone: TZ }] });
    }
    if (method === 'GET' && u.includes('/events?')) return json(200, { items: googleEvents });
    if (method === 'POST' && u.endsWith('/events')) {
      const created = { id: `evt-${googleEvents.length + 1}`, status: 'confirmed', ...JSON.parse(options.body) };
      googleEvents.push(created);
      return json(200, created);
    }
    return json(404, { error: { message: `unmocked ${method} ${u}` } });
  });
}

// --- Mock YouTube ---
function mockYouTube() {
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-client';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-secret';
  youtubeOAuth.__writeTokensForTest(A, {
    refreshToken: 'yt-refresh', accessToken: 'yt-access',
    expiresAt: Date.now() + 3600000, account: 'me@example.com',
  });
  const fetchMock = (url) => {
    const u = String(url);
    const json = (data) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(data) });
    if (u.includes('/channels?')) {
      return json({ items: [{ id: 'chan-1', snippet: { title: 'My Channel' }, statistics: { subscriberCount: '10', viewCount: '100', videoCount: '1' }, contentDetails: { relatedPlaylists: { uploads: 'UU-1' } } }] });
    }
    if (u.includes('/playlistItems?')) return json({ items: [{ contentDetails: { videoId: 'vidLatest1' } }] });
    if (u.includes('/videos?')) {
      return json({ items: [{ id: 'vidLatest1', snippet: { title: 'React Hooks Tutorial', description: 'Hooks explained', channelId: 'chan-1', thumbnails: {} }, statistics: { viewCount: '50', likeCount: '5' }, status: { privacyStatus: 'public' }, contentDetails: {} }] });
    }
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({ error: { message: `unmocked ${u}` } }) });
  };
  youtube.__setFetchOverride(fetchMock);
  youtubeOAuth.__setFetchOverride(fetchMock);
}

test.afterEach(() => {
  whatsapp.__clearClientOverride();
  mailbox.__setClientFactory(null);
  calendar.__setFetchOverride(null);
  youtube.__setFetchOverride(null);
  youtubeOAuth.__setFetchOverride(null);
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  sends = []; mailMessages = []; googleEvents = [];
  webSearchBehaviour = async (query) => ({
    provider: 'stub', query,
    results: [{ title: 'Solar in India', url: 'https://example.com/solar', snippet: 'Solar capacity is growing.' }],
  });
});

// --- Intent classification matrix (deterministic, no provider) ---
test('intent matrix: every domain routes deterministically with correct approval need', async () => {
  const cases = [
    ['Send Rahul a WhatsApp message saying I will arrive at 5 PM', 'whatsapp', true],
    ['Send an email to priya@example.com saying Hello', 'email', true],
    ["Check my email and summarize today's important messages", 'email', false],
    ['Schedule a meeting tomorrow at 2 PM', 'calendar', true],
    ['What is on my calendar tomorrow?', 'calendar', false],
    ['Remind me to call Rahul tomorrow at 9 AM', 'reminders', true],
    ['Show my pending tasks', 'tasks', false],
    ['Add a task to finish the report', 'tasks', true],
    ['How is my Instagram performing?', 'instagram', false],
    ['Prepare a YouTube title and description for my latest video', 'youtube', false],
    ['Show git status', 'dev', false],
    ['List my documents', 'documents', false],
    ['Search the web for React interview questions', 'web', false],
    ['Show my saved memories', 'memory', false],
    ['What is the capital of France?', 'general', false],
  ];
  for (const [instruction, domain, approval] of cases) {
    const plan = await orchestratePlan(instruction, [], { timezone: TZ });
    assert.ok(plan.orchestration.intent.domains.includes(domain),
      `${instruction} -> ${plan.orchestration.intent.domains} (wanted ${domain})`);
    assert.equal(plan.needsApproval, approval, instruction);
    assert.equal(planShapeError(plan), null, instruction);
    // Permissions identified for every step, from the registry.
    assert.equal(plan.orchestration.permissions.length, plan.steps.length, instruction);
    for (const perm of plan.orchestration.permissions) {
      assert.equal(perm.classification, permissions.classifyTool(perm.tool).classification);
    }
  }
});

test('intent: provider unconfigured is an honest degraded state, not silent', async () => {
  const plan = await orchestratePlan('Search the web for React hooks', [], { timezone: TZ });
  assert.match(plan.orchestration.degraded.provider, /not configured/);
  assert.equal(plan.orchestration.intent.source, 'deterministic');
});

test('ambiguity: missing recipient/channel/platform clarifies and runs nothing', async () => {
  const cases = [
    'Send him a message saying hi',
    'Send a WhatsApp message',
    'Send an email saying hello',
    'Send the report to Rahul',
    'Post this',
    'Remember that I like tea',
    'Schedule a meeting tomorrow',
  ];
  for (const instruction of cases) {
    const plan = await orchestratePlan(instruction, [], { timezone: TZ });
    assert.equal(plan.kind, 'clarify', instruction);
    assert.equal(plan.steps.length, 0, instruction);
    assert.ok(plan.clarification.length > 20, instruction);
  }
  // End-to-end: clarification completes with the question, no tools.
  const task = await runTask('Send him a message saying hi');
  assert.equal(task.status, 'completed');
  assert.match(task.summary, /Who should I send/);
  assert.equal(task.orchestration.pipelineState, 'clarification_needed');
});

test('model-assisted intent: proposal validated deterministically, invented slots rejected', async () => {
  // Verbatim slots -> re-planned deterministically, approval kept.
  const ok = validateModelIntent(
    { domain: 'whatsapp', action: 'send', recipient: 'Rahul', message: 'I will arrive at 5 PM' },
    'Could you let Rahul know on WhatsApp: I will arrive at 5 PM'
  );
  assert.ok(ok);
  assert.equal(ok.plan.kind, 'send_whatsapp');
  assert.equal(ok.plan.needsApproval, true);
  // Invented recipient (not in the user's words) -> rejected.
  assert.equal(validateModelIntent(
    { domain: 'whatsapp', action: 'send', recipient: 'Priya', message: 'hi' },
    'Send a message saying hi'
  ), null);
  // Model claiming a calendar mutation is never re-planned here.
  assert.equal(validateModelIntent(
    { domain: 'calendar', action: 'schedule', recipient: '', message: '' },
    'Schedule something sometime'
  ), null);
  // Through the router with a fake provider: chat-answer request the
  // deterministic planner cannot route, model proposes, validation
  // decides. The classifier still forces approval.
  const fakeProvider = {
    isConfigured: () => true,
    chat: async () => ({
      content: JSON.stringify({ domain: 'whatsapp', action: 'send', recipient: 'Rahul', message: 'meeting moved' }),
    }),
  };
  const plan = await orchestratePlan(
    'Rahul should know on WhatsApp: meeting moved', [],
    { timezone: TZ, provider: fakeProvider }
  );
  // planTask itself may route this via its model planner path only
  // when a real provider is configured; here the fake is only the
  // intent proposer, so either deterministic or model-assisted
  // routing must end in an approval-gated WhatsApp plan or a
  // clarification — never an unapproved send.
  assert.ok(plan.needsApproval || plan.kind === 'clarify' || plan.kind === 'answer');
  if (plan.steps.length) assert.equal(plan.needsApproval, true);
});

test('plan shape: multi-consequential model plans rejected in repair', () => {
  const repaired = repairPlan({
    kind: 'send_whatsapp', needsApproval: true,
    steps: [
      { tool: 'send_whatsapp', args: { recipient: 'Rahul', message: 'hi' } },
      { tool: 'send_email', args: { recipient: 'a@example.com', subject: 'x', message: 'hi' } },
    ],
  }, 'Send Rahul a WhatsApp message saying hi');
  assert.equal(repaired, null);
  assert.equal(getTool('list_memories').readOnly, true);
  assert.equal(permissions.classifyTool('list_memories').classification, 'read-only');
});

// --- Brief examples end-to-end (mocked integrations) ---
test('brief 1 (mocked WhatsApp): resolve -> exact approval card -> send -> verify', async () => {
  mockWhatsApp();
  const paused = await runTask('Send Rahul a WhatsApp message saying I will arrive at 5 PM');
  assert.equal(paused.status, 'awaiting_approval');
  assert.equal(sends.length, 0); // nothing sent before approval
  assert.deepEqual(paused.orchestration.intent.domains, ['whatsapp']);
  assert.equal(paused.orchestration.pipelineState, 'awaiting_approval');
  assert.equal(paused.toolResults.whatsapp_contact.phone, '+15550001111');
  assert.match(paused.toolResults.prepare_message.draft, /I will arrive at 5 PM/);
  const done = await approve(paused);
  assert.equal(done.status, 'completed');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].message, 'I will arrive at 5 PM');
  assert.equal(done.verification.verified, true);
  assert.equal(done.verification.details.phone, '+15550001111');
  assert.match(done.summary, /Verified \(send_whatsapp\)/);
  assert.equal(done.orchestration.pipelineState, 'completed');
  const log = activity.list(A, { limit: 50 });
  assert.ok(log.some((e) => e.action === 'orchestration.approval_requested'));
  assert.ok(log.some((e) => e.action === 'orchestration.executed'));
});

test('brief 2 (mocked IMAP): email summary is read-only, no approval', async () => {
  mailMessages = [mail(2, 'Project update'), mail(1, 'Lunch plans')];
  mockMailbox();
  const done = await runTask("Check my email and summarize today's important messages");
  assert.equal(done.status, 'completed');
  assert.equal(done.approvalRequired, false);
  assert.deepEqual(done.orchestration.intent.domains, ['email']);
  assert.match(done.summary, /Project update|Lunch plans|summary/i);
});

test('brief 3 (mocked Google Calendar): conflict check -> approval -> create -> verify', async () => {
  mockCalendar();
  const paused = await runTask('Schedule a meeting tomorrow at 2 PM');
  assert.equal(paused.status, 'awaiting_approval');
  assert.equal(googleEvents.length, 0);
  assert.equal(paused.toolResults.planner_preview.kind, 'calendar_create');
  assert.deepEqual(paused.toolResults.planner_preview.conflicts, []);
  const done = await approve(paused);
  assert.equal(done.status, 'completed');
  assert.equal(googleEvents.length, 1);
  assert.equal(done.verification.verified, true);
  assert.equal(done.verification.details.eventId, 'evt-1');
  assert.match(done.summary, /Event created/);
});

test('brief 4 (mocked YouTube): title/description draft, no publish, no approval', async () => {
  mockYouTube();
  const done = await runTask('Prepare a YouTube title and description for my latest video');
  assert.equal(done.status, 'completed');
  assert.equal(done.approvalRequired, false);
  assert.deepEqual(done.orchestration.intent.domains, ['youtube']);
  assert.match(done.summary, /draft only — nothing was uploaded or changed/);
  assert.match(done.summary, /React Hooks Tutorial/);
});

// --- Cross-domain ---
test('cross-domain (mocked web + real documents): research -> summarise -> save with approval', async () => {
  const paused = await runTask('Research solar panels in India, summarise it and save it as a document');
  assert.equal(paused.status, 'awaiting_approval');
  assert.deepEqual(paused.orchestration.intent.domains, ['web', 'documents']);
  assert.equal(paused.orchestration.intent.type, 'cross_domain_task');
  // Exact summary text bound on the card before approval.
  assert.ok(paused.toolResults.document_preview.contentPreview.length > 0);
  assert.match(paused.summary, /Solar/); // findings shown at approval
  const before = documents.listDocuments(A, {}).documents.length;
  const done = await approve(paused);
  assert.equal(done.status, 'completed');
  assert.equal(documents.listDocuments(A, {}).documents.length, before + 1);
  assert.equal(done.verification.verified, true);
  assert.ok(done.verification.details.documentId);
});

test('cross-domain (mocked IMAP): urgent email -> proposed reminder -> approval -> verify', async () => {
  mailMessages = [mail(2, 'Urgent: payment deadline tomorrow'), mail(1, 'Newsletter')];
  mockMailbox();
  const paused = await runTask('Check my email and remind me about anything urgent');
  assert.equal(paused.status, 'awaiting_approval');
  assert.deepEqual(paused.orchestration.intent.domains, ['email', 'reminders']);
  assert.match(paused.toolResults.planner_preview.reminder.title, /payment deadline/);
  const done = await approve(paused);
  assert.equal(done.status, 'completed');
  assert.equal(done.verification.verified, true);
  assert.ok(done.verification.details.reminderId);
});

test('cross-domain (mocked IMAP): no urgent email -> gated step skipped honestly', async () => {
  mailMessages = [mail(1, 'Newsletter'), mail(2, 'Lunch plans')];
  mockMailbox();
  const done = await runTask('Check my email and remind me about anything urgent');
  assert.equal(done.status, 'completed');
  assert.match(done.summary, /No urgent items were found, so no reminder was created/);
  const gated = done.steps.find((s) => s.tool === 'create_reminder');
  assert.equal(gated.status, 'skipped');
});

// --- Error recovery ---
test('recovery: transient read-only failure retried once, then succeeds', async () => {
  let calls = 0;
  webSearchBehaviour = async (query) => {
    calls += 1;
    if (calls === 1) throw new Error('network timeout (ECONNRESET)');
    return { provider: 'stub', query, results: [{ title: 'Hooks', url: 'https://example.com/hooks', snippet: 'Hooks.' }] };
  };
  const done = await runTask('Search the web for React hooks');
  assert.equal(done.status, 'completed');
  assert.equal(calls, 2);
  assert.equal(done.steps[0].retried, true);
});

test('recovery: not-connected guidance is exact and inline; partial results kept', async () => {
  mockWhatsApp({ connected: false });
  const failed = await runTask('Send Rahul a WhatsApp message saying I will arrive at 5 PM');
  assert.equal(failed.status, 'failed');
  assert.equal(sends.length, 0);
  assert.match(failed.errorMessage, /WhatsApp is not connected/);
  assert.equal(classifyError(new Error('WhatsApp is not connected'), 'send_whatsapp').kind, 'not_connected');
  assert.match(classifyError(new Error('not connected'), 'send_whatsapp').guidance, /Settings → WhatsApp/);
  assert.match(classifyError(new Error('not connected'), 'create_calendar_event').guidance, /Settings → Calendar/);
  // Consequential steps are never auto-retryable.
  assert.equal(classifyError(new Error('timeout'), 'send_whatsapp').retryable, false);
  assert.equal(classifyError(new Error('timeout'), 'web_search').retryable, true);
});

test('recovery: retry endpoint logic refuses uncertain sends (controller-level via task state)', async () => {
  // An uncertain send failure records recovery.uncertain, which the
  // retry endpoint and UI both honour.
  whatsapp.__setClientOverride({
    async getStatus() { return { status: 'connected' }; },
    async resolveContact() { return { status: 'resolved', name: 'Rahul Sharma', phone: '+15550001111', candidates: [] }; },
    async sendMessage() { return { status: 'uncertain', to: 'Rahul', detail: 'delivery could not be confirmed' }; },
  });
  const paused = await runTask('Send Rahul a WhatsApp message saying hello there');
  const failed = await approve(paused);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.recovery.uncertain, true);
  assert.equal(failed.recovery.retryable, false);
});

test('verification: ids extracted from tool results, absent proof stays unverified', () => {
  assert.equal(verificationFor('send_email', { status: 'sent', to: 'a@example.com', messageId: '<m1>', sentAt: 't' }).details.messageId, '<m1>');
  assert.equal(verificationFor('publish_instagram', { mediaId: 'ig-1' }).verified, true);
  assert.equal(verificationFor('upload_youtube_video', { videoId: 'v1', url: 'https://youtu.be/v1' }).verified, true);
  assert.equal(verificationFor('create_document', { document: { id: 'd1', name: 'x.md', sha256: 'abc' } }).details.sha256, 'abc');
  assert.equal(verificationFor('send_whatsapp', { status: 'uncertain' }).verified, false);
  assert.equal(verificationFor('create_calendar_event', {}).verified, false);
});

test('approval binding preserved: edited draft is what sends, orchestration intact', async () => {
  mockWhatsApp();
  const paused = await runTask('Send Rahul a WhatsApp message saying I will arrive at 5 PM');
  const edited = tasks.updateTaskDraft(paused.id,
    { recipient: 'Rahul', message: 'I will arrive at 6 PM' }, A);
  assert.ok(edited);
  const done = await approve(tasks.getTask(paused.id, A));
  assert.equal(done.status, 'completed');
  assert.equal(sends.length, 1);
  assert.equal(sends[0].message, 'I will arrive at 6 PM');
  assert.deepEqual(done.orchestration.intent.domains, ['whatsapp']);
});

// --- Retry endpoint over HTTP ---
const http = require('node:http');
const { createApp } = require('../src/app');
let server; let base;
function req(method, p, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const r = http.request(`${base}${p}`, {
      method,
      headers: {
        'X-MyPersonalAI-Client': 'web',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* ignore */ }
        resolve({ status: res.statusCode, json });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
test.before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('http retry: failed task retries as new task; uncertain/active refused; isolation', async () => {
  // Failed task (WhatsApp not connected) -> retry creates a new task.
  mockWhatsApp({ connected: false });
  const failed = await runTask('Send Rahul a WhatsApp message saying retry me please');
  assert.equal(failed.status, 'failed');
  mockWhatsApp({ connected: true });
  const retried = await req('POST', `/api/agent/tasks/${failed.id}/retry`, { token: primary.token });
  assert.equal(retried.status, 202);
  assert.notEqual(retried.json.task.id, failed.id);
  assert.equal(retried.json.task.retryOf, failed.id);
  // Wait for the retried task to reach approval, then reject it so
  // the queue is clean; retrying an awaiting task is refused.
  let current = retried.json.task;
  for (let i = 0; i < 50 && !['awaiting_approval', 'failed', 'completed'].includes(current.status); i++) {
    await new Promise((r) => setTimeout(r, 100));
    current = (await req('GET', `/api/agent/tasks/${current.id}`, { token: primary.token })).json.task;
  }
  assert.equal(current.status, 'awaiting_approval');
  assert.equal(current.orchestration.intent.domains[0], 'whatsapp');
  assert.equal((await req('POST', `/api/agent/tasks/${current.id}/retry`, { token: primary.token })).status, 409);
  await req('POST', `/api/agent/tasks/${current.id}/reject`, { token: primary.token });
  // Uncertain send -> 409, never duplicated.
  const uncertain = tasks.createTask('Send Rahul a WhatsApp message saying maybe', { userId: A });
  tasks.updateTask(uncertain.id, { status: 'failed', recovery: { uncertain: true } });
  const refused = await req('POST', `/api/agent/tasks/${uncertain.id}/retry`, { token: primary.token });
  assert.equal(refused.status, 409);
  assert.match(refused.json.message, /may already have been delivered/);
  // Another account / no auth cannot retry it.
  assert.equal((await req('POST', `/api/agent/tasks/${failed.id}/retry`)).status, 401);
});
