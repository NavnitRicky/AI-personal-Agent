// Phase 2 tests — WhatsApp hardening + complete Email.
// Mocked IMAP (imapflow client factory seam), mocked SMTP transport,
// mocked WhatsApp provider, mocked Google OAuth fetch. No real
// Gmail/WhatsApp/network. Fictional example.com addresses only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.APP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mypersonalai-phase2-'));
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;
delete process.env.EMAIL_TRANSPORT;
delete process.env.GROQ_API_KEY;
delete process.env.GOOGLE_OAUTH_CLIENT_ID;
delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;

const email = require('../src/services/emailService');
const mailbox = require('../src/services/emailMailbox');
const drafts = require('../src/services/emailDrafts');
const assistant = require('../src/services/emailAssistant');
const gmailOAuth = require('../src/services/gmailOAuth');
const approvalGate = require('../src/services/approvalGate');
const sendHistory = require('../src/services/sendHistory');
const { createConnectionMachine, MAX_ATTEMPTS, STALE_MS } = require('../src/services/whatsappConnection');
const permissions = require('../src/services/permissions');
const { ruleBasedPlan, isEmailReadIntent, isEmailManageIntent } = require('../src/services/agentPlanner');
const { runTool, getTool } = require('../src/services/agentTools');
const authService = require('../src/services/authService');
const tasks = require('../src/services/agentTasks');
const { executeTask, finishApprovedTask } = require('../src/services/agentExecutor');
const whatsapp = require('../src/services/whatsappService');

const primary = authService.register({ email: 'primary@example.com', password: 'password-123', name: 'Primary' }).user;
const second = authService.register({ email: 'second@example.com', password: 'password-123', name: 'Second' }).user;

// --- Mock IMAP -------------------------------------------------------
function rawMessage({ from, to = 'me@example.com', subject, date, body, attachment }) {
  const lines = [
    `From: ${from}`, `To: ${to}`, `Subject: ${subject}`, `Date: ${date}`,
    'MIME-Version: 1.0',
  ];
  if (attachment) {
    lines.push('Content-Type: multipart/mixed; boundary="B"', '', '--B',
      'Content-Type: text/plain; charset=utf-8', '', body, '--B',
      `Content-Type: text/plain; name="${attachment.filename}"`,
      `Content-Disposition: attachment; filename="${attachment.filename}"`,
      'Content-Transfer-Encoding: base64', '',
      Buffer.from(attachment.content).toString('base64'), '--B--', '');
  } else {
    lines.push('Content-Type: text/plain; charset=utf-8', '', body, '');
  }
  return Buffer.from(lines.join('\r\n'));
}

let mailboxState;
// Fixture dates are relative to today: the "summarise today" agent
// flow filters by the current date, so fixed calendar dates made
// this suite time-bombed (it broke 8 days after it was written).
function daysAgo(n) {
  const d = new Date();
  d.setHours(9, 0, 0, 0);
  d.setDate(d.getDate() - n);
  return d;
}
function resetMailbox() {
  mailboxState = {
    moves: [], flagOps: [],
    messages: [
      { uid: 3, folder: 'INBOX', threadId: 't-1', flags: new Set(), envelope: { from: [{ name: 'Priya', address: 'priya@example.com' }], to: [{ address: 'me@example.com' }], subject: 'Project update', date: daysAgo(0), messageId: '<m3@example.com>' },
        bodyStructure: { childNodes: [{ disposition: 'attachment' }] },
        source: rawMessage({ from: 'Priya <priya@example.com>', subject: 'Project update', date: daysAgo(0).toUTCString(), body: 'The project is on track. Please review the attached notes.', attachment: { filename: 'notes.txt', content: 'hello attachment' } }) },
      { uid: 2, folder: 'INBOX', threadId: 't-1', flags: new Set(['\\Seen']), envelope: { from: [{ name: 'Priya', address: 'priya@example.com' }], to: [{ address: 'me@example.com' }], subject: 'Re: Project update', date: daysAgo(1), messageId: '<m2@example.com>' },
        bodyStructure: {}, source: rawMessage({ from: 'Priya <priya@example.com>', subject: 'Re: Project update', date: daysAgo(1).toUTCString(), body: 'Earlier update.' }) },
      { uid: 1, folder: 'INBOX', threadId: 't-2', flags: new Set(), envelope: { from: [{ name: 'Spammy', address: 'spam@example.com' }], to: [{ address: 'me@example.com' }], subject: 'Win money', date: daysAgo(2), messageId: '<m1@example.com>' },
        bodyStructure: {}, source: rawMessage({ from: 'Spammy <spam@example.com>', subject: 'Win money', date: daysAgo(2).toUTCString(), body: 'Buy now.' }) },
    ],
  };
}
resetMailbox();

function matchesCriteria(m, criteria) {
  if (criteria.all) return true;
  if (criteria.seen === false && m.flags.has('\\Seen')) return false;
  if (criteria.from && !JSON.stringify(m.envelope.from).toLowerCase().includes(String(criteria.from).toLowerCase())) return false;
  if (criteria.subject && !m.envelope.subject.toLowerCase().includes(String(criteria.subject).toLowerCase())) return false;
  if (criteria.since && m.envelope.date < criteria.since) return false;
  if (criteria.before && m.envelope.date >= criteria.before) return false;
  if (criteria.or) {
    const hit = criteria.or.some((c) =>
      (c.subject && m.envelope.subject.toLowerCase().includes(String(c.subject).toLowerCase())) ||
      (c.from && JSON.stringify(m.envelope.from).toLowerCase().includes(String(c.from).toLowerCase())) ||
      (c.body && m.source.toString().toLowerCase().includes(String(c.body).toLowerCase())));
    if (!hit) return false;
  }
  return true;
}

function mockImapClient() {
  return {
    async connect() {},
    async logout() {},
    close() {},
    async list() {
      return [
        { path: 'INBOX', name: 'Inbox', specialUse: '\\Inbox', flags: new Set() },
        { path: '[Gmail]/All Mail', name: 'All Mail', specialUse: '\\Archive', flags: new Set() },
        { path: '[Gmail]/Trash', name: 'Trash', specialUse: '\\Trash', flags: new Set() },
        { path: 'Work', name: 'Work', flags: new Set() },
      ];
    },
    async getMailboxLock() { return { release() {} }; },
    async search(criteria) {
      return mailboxState.messages.filter((m) => matchesCriteria(m, criteria)).map((m) => m.uid);
    },
    async *fetch(range) {
      const uids = String(range).split(',').map(Number);
      for (const m of mailboxState.messages.filter((x) => uids.includes(x.uid))) yield m;
    },
    async fetchOne(uid) {
      return mailboxState.messages.find((m) => m.uid === Number(uid)) || false;
    },
    async messageFlagsAdd(range, flags) { mailboxState.flagOps.push({ op: 'add', range, flags }); },
    async messageFlagsRemove(range, flags) { mailboxState.flagOps.push({ op: 'remove', range, flags }); },
    async messageMove(range, destination) {
      mailboxState.moves.push({ range, destination });
      const uids = String(range).split(',').map(Number);
      mailboxState.messages = mailboxState.messages.filter((m) => !uids.includes(m.uid));
    },
  };
}

test.beforeEach(() => {
  resetMailbox();
  process.env.EMAIL_USER = 'me@example.com';
  process.env.EMAIL_PASS = 'fake-app-password';
  mailbox.__setClientFactory(() => mockImapClient());
  email.__clearTransportOverride();
});
test.afterEach(() => {
  mailbox.__setClientFactory(null);
  email.__clearTransportOverride();
  gmailOAuth.__setFetchOverride(null);
  whatsapp.__clearClientOverride();
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
});

// --- Compose validation + sending ------------------------------------

test('validateCompose parses To/Cc/Bcc lists, dedupes, rejects junk and header injection', () => {
  const compose = email.validateCompose({
    to: 'a@example.com, b@example.com, A@example.com', cc: 'c@example.com', bcc: ['d@example.com'],
    subject: 'Hi', text: 'Body',
  });
  assert.deepEqual(compose.to, ['a@example.com', 'b@example.com']);
  assert.deepEqual(compose.cc, ['c@example.com']);
  assert.deepEqual(compose.bcc, ['d@example.com']);
  assert.throws(() => email.validateCompose({ to: 'a@example.com', cc: 'not-an-email', text: 'x' }), /valid email address/);
  assert.throws(() => email.validateCompose({ to: 'a@example.com', subject: 'Hi\r\nBcc: evil@example.com', text: 'x' }), /line breaks/);
  assert.throws(() => email.validateCompose({ to: '', text: 'x' }), /at least one recipient/);
});

test('validateCompose validates attachments: type, name, base64, size', () => {
  const ok = email.validateCompose({
    to: 'a@example.com', text: 'x',
    attachments: [{ filename: 'notes.txt', contentType: 'text/plain', contentBase64: Buffer.from('hi').toString('base64') }],
  });
  assert.equal(ok.attachments[0].size, 2);
  assert.throws(() => email.validateCompose({ to: 'a@example.com', text: 'x', attachments: [{ filename: 'evil.exe', contentBase64: 'aGk=' }] }), /cannot be attached/);
  assert.throws(() => email.validateCompose({ to: 'a@example.com', text: 'x', attachments: [{ filename: '../secret.txt', contentBase64: 'aGk=' }] }), /plain file name/);
  assert.throws(() => email.validateCompose({ to: 'a@example.com', text: 'x', attachments: [{ filename: 'a.txt', contentBase64: '!!!' }] }), /base64/);
  assert.throws(() => email.validateCompose({
    to: 'a@example.com', text: 'x',
    attachments: [{ filename: 'big.bin', content: Buffer.alloc(20 * 1024 * 1024 + 1) }],
  }), /larger than 20 MB/);
});

test('sendEmail sends Cc/Bcc/attachments and reports accepted/rejected honestly', async () => {
  const sent = [];
  email.__setTransportOverride({
    sendMail: async (mail) => {
      sent.push(mail);
      return { messageId: '<id@example.com>', accepted: ['a@example.com', 'c@example.com'], rejected: ['b@example.com'] };
    },
  });
  const result = await email.sendEmail({
    to: 'a@example.com,b@example.com', cc: 'c@example.com', subject: 'Hi', text: 'Body',
    attachments: [{ filename: 'notes.txt', contentBase64: Buffer.from('hi').toString('base64') }],
  });
  assert.equal(sent[0].cc, 'c@example.com');
  assert.equal(sent[0].attachments[0].filename, 'notes.txt');
  assert.deepEqual(result.rejected, ['b@example.com']);
  assert.match(result.detail, /rejected/);

  email.__setTransportOverride({ sendMail: async () => ({ accepted: [], rejected: ['a@example.com'] }) });
  await assert.rejects(email.sendEmail({ to: 'a@example.com', text: 'x' }), /rejected every recipient/);
});

// --- Approval gate -----------------------------------------------------

test('approvalGate binds exact payload + account + action, single-use', () => {
  const payload = { to: 'a@example.com', text: 'Hello' };
  const { approvalToken } = approvalGate.issue(primary.id, 'email_send', payload);
  assert.throws(() => approvalGate.consume(second.id, 'email_send', payload, approvalToken), /changed after it was approved/);
  const second2 = approvalGate.issue(primary.id, 'email_send', payload);
  assert.throws(() => approvalGate.consume(primary.id, 'email_send', { ...payload, text: 'Changed' }, second2.approvalToken), /changed/);
  const third = approvalGate.issue(primary.id, 'email_send', payload);
  assert.equal(approvalGate.consume(primary.id, 'email_send', payload, third.approvalToken), true);
  assert.throws(() => approvalGate.consume(primary.id, 'email_send', payload, third.approvalToken), /Approval required/);
});

// --- Drafts ------------------------------------------------------------

test('draft lifecycle with per-account isolation and attachment metadata hiding', () => {
  const draft = drafts.createDraft(primary.id, {
    to: 'a@example.com', cc: 'c@example.com', subject: 'Draft subject', text: 'Draft body',
    attachments: [{ filename: 'notes.txt', contentBase64: Buffer.from('hi').toString('base64') }],
  });
  assert.equal(drafts.listDrafts(primary.id).length, 1);
  assert.equal(drafts.listDrafts(primary.id)[0].attachments[0].contentBase64, undefined);
  assert.equal(drafts.listDrafts(second.id).length, 0);
  assert.throws(() => drafts.getDraft(second.id, draft.id), /could not be found/);
  const updated = drafts.updateDraft(primary.id, draft.id, { to: 'b@example.com', subject: 'New', text: 'Edited' });
  assert.equal(updated.subject, 'New');
  assert.deepEqual(drafts.deleteDraft(primary.id, draft.id), { deleted: true, id: draft.id });
  assert.equal(drafts.listDrafts(primary.id).length, 0);
});

// --- Mailbox reading ---------------------------------------------------

test('mailbox list parses unread/attachments/thread and sorts newest first', async () => {
  const { messages, total, unreadInResult } = await mailbox.listMessages(primary.id, { folder: 'INBOX' });
  assert.equal(total, 3);
  assert.deepEqual(messages.map((m) => m.uid), [3, 2, 1]);
  assert.equal(messages[0].unread, true);
  assert.equal(messages[0].hasAttachments, true);
  assert.equal(messages[0].threadId, 't-1');
  assert.equal(unreadInResult, 2);
});

test('mailbox search/filter: from, query, unread, since, hasAttachment', async () => {
  assert.deepEqual((await mailbox.listMessages(primary.id, { from: 'priya@example.com' })).messages.map((m) => m.uid), [3, 2]);
  assert.deepEqual((await mailbox.listMessages(primary.id, { query: 'win money' })).messages.map((m) => m.uid), [1]);
  assert.deepEqual((await mailbox.listMessages(primary.id, { unreadOnly: true })).messages.map((m) => m.uid), [3, 1]);
  assert.deepEqual((await mailbox.listMessages(primary.id, { since: (() => { const d = daysAgo(1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; })() })).messages.map((m) => m.uid), [3, 2]);
  const withAtt = await mailbox.listMessages(primary.id, { hasAttachment: true });
  assert.deepEqual(withAtt.messages.map((m) => m.uid), [3]);
  assert.equal(withAtt.filteredAfterFetch, true);
  assert.throws(() => mailbox.buildSearchCriteria({ since: 'not-a-date' }), /valid date/);
});

test('getMessage parses body + attachment metadata; getAttachment returns content', async () => {
  const message = await mailbox.getMessage(primary.id, 'INBOX', 3);
  assert.match(message.text, /project is on track/);
  assert.equal(message.attachments[0].filename, 'notes.txt');
  assert.equal(message.from[0].address, 'priya@example.com');
  const attachment = await mailbox.getAttachment(primary.id, 'INBOX', 3, 0);
  assert.equal(attachment.content.toString(), 'hello attachment');
  await assert.rejects(mailbox.getMessage(primary.id, 'INBOX', 999), /could not be found/);
});

test('thread view groups by Gmail thread id', async () => {
  const thread = await mailbox.getThread(primary.id, 'INBOX', { threadId: 't-1', subject: 'Project update' });
  assert.equal(thread.basis, 'gmail-thread-id');
  assert.deepEqual(thread.messages.map((m) => m.uid), [2, 3]); // reading order
});

test('mailbox management: mark read/unread, archive, delete-to-trash, move/label', async () => {
  await mailbox.applyAction(primary.id, { action: 'markRead', items: [{ folder: 'INBOX', uid: 3 }] });
  await mailbox.applyAction(primary.id, { action: 'markUnread', items: [{ folder: 'INBOX', uid: 2 }] });
  assert.deepEqual(mailboxState.flagOps.map((f) => f.op), ['add', 'remove']);
  const archived = await mailbox.applyAction(primary.id, { action: 'archive', items: [{ folder: 'INBOX', uid: 1 }] });
  assert.equal(archived.destination, '[Gmail]/All Mail');
  const deleted = await mailbox.applyAction(primary.id, { action: 'delete', items: [{ folder: 'INBOX', uid: 2 }] });
  assert.equal(deleted.destination, '[Gmail]/Trash');
  const moved = await mailbox.applyAction(primary.id, { action: 'move', items: [{ folder: 'INBOX', uid: 3 }], targetFolder: 'Work' });
  assert.equal(moved.destination, 'Work');
  await assert.rejects(mailbox.applyAction(primary.id, { action: 'move', items: [{ folder: 'INBOX', uid: 3 }] }), /Choose a folder/);
  await assert.rejects(mailbox.applyAction(primary.id, { action: 'expunge', items: [{ folder: 'INBOX', uid: 3 }] }), /Unknown email action/);
});

test('mailbox without credentials fails honestly with setup guidance', async () => {
  delete process.env.EMAIL_USER;
  delete process.env.EMAIL_PASS;
  await assert.rejects(mailbox.listMessages(primary.id, {}), /Email reading is not connected/);
});

// --- OAuth -------------------------------------------------------------

test('Gmail OAuth: honest not-configured, then full flow with encrypted tokens', async () => {
  assert.equal(gmailOAuth.getStatus(primary.id).configured, false);
  assert.throws(() => gmailOAuth.buildAuthUrl(primary.id), /not configured/);

  process.env.GOOGLE_OAUTH_CLIENT_ID = 'fake-client-id';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'fake-client-secret';
  const url = gmailOAuth.buildAuthUrl(primary.id);
  const state = new URL(url).searchParams.get('state');
  assert.ok(state);
  assert.match(url, /mail\.google\.com/);

  // Wrong account cannot complete someone else's flow.
  await assert.rejects(gmailOAuth.handleCallback(second.id, { code: 'x', state }), /invalid or has expired/);

  const state2 = new URL(gmailOAuth.buildAuthUrl(primary.id)).searchParams.get('state');
  gmailOAuth.__setFetchOverride(async (fetchUrl) => {
    if (String(fetchUrl).includes('oauth2.googleapis.com/token')) {
      return { ok: true, status: 200, json: async () => ({ access_token: 'access-1', refresh_token: 'refresh-secret', expires_in: 3600 }) };
    }
    return { ok: true, status: 200, json: async () => ({ email: 'oauth@example.com' }) };
  });
  const done = await gmailOAuth.handleCallback(primary.id, { code: 'auth-code', state: state2 });
  assert.equal(done.account, 'oauth@example.com');
  assert.equal(gmailOAuth.isConnected(primary.id), true);
  // Token file is encrypted: refresh token never in plaintext.
  const tokenFile = path.join(process.env.APP_DATA_DIR, 'users', primary.id, 'email-oauth.enc');
  assert.equal(fs.readFileSync(tokenFile, 'utf8').includes('refresh-secret'), false);
  const token = await gmailOAuth.getAccessToken(primary.id);
  assert.equal(token.accessToken, 'access-1');
  gmailOAuth.disconnect(primary.id);
  assert.equal(gmailOAuth.isConnected(primary.id), false);
});

// --- WhatsApp connection machine + history -----------------------------

test('connection machine: stale connected degrades, session expiry is honest', () => {
  let now = 1000000;
  const machine = createConnectionMachine({ now: () => now, schedule: () => 1, cancel: () => {} });
  assert.equal(machine.observe('connected').status, 'connected');
  now += STALE_MS + 1;
  assert.equal(machine.snapshot().status, 'unknown'); // no stale Connected
  machine.observe('connected');
  const expired = machine.observe('awaiting_qr');
  assert.equal(expired.status, 'session_expired');
  assert.equal(expired.sessionExpired, true);
  assert.match(expired.detail, /expired/);
});

test('connection machine: bounded auto-reconnect with backoff, manual reset', () => {
  const scheduled = [];
  const machine = createConnectionMachine({
    schedule: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
    cancel: () => {},
    onReconnectAttempt: async () => {},
  });
  machine.observe('connected');
  let snap = machine.observe('disconnected');
  assert.equal(snap.status, 'reconnecting');
  assert.equal(snap.reconnectAttempts, 1);
  assert.equal(scheduled[0].ms, 1000);
  for (let i = 0; i < MAX_ATTEMPTS; i++) snap = machine.observe('disconnected');
  assert.equal(snap.status, 'disconnected'); // budget exhausted, stops
  assert.match(snap.detail, /automatic reconnect attempts/);
  machine.manualReconnect();
  snap = machine.observe('disconnected');
  assert.equal(snap.status, 'reconnecting'); // fresh budget
  assert.equal(machine.reset().status, 'disconnected');
  assert.equal(machine.observe('awaiting_qr').status, 'awaiting_qr'); // first link, not expiry
});

test('sendHistory records per account and channel, isolated', () => {
  sendHistory.record(primary.id, { channel: 'whatsapp', recipient: 'Raushan', phone: '+15551234567', message: 'Hi', status: 'sent' });
  sendHistory.record(primary.id, { channel: 'email', recipient: 'a@example.com', subject: 'Hi', message: 'Body', status: 'failed', detail: 'nope' });
  assert.equal(sendHistory.list(primary.id, { channel: 'whatsapp' }).length, 1);
  assert.equal(sendHistory.list(primary.id, { channel: 'email' })[0].status, 'failed');
  assert.equal(sendHistory.list(second.id).length, 0);
});

// --- Planner + permissions + tools -------------------------------------

test('planner routes email read/manage; classifier keeps reading non-sensitive', () => {
  assert.equal(isEmailReadIntent('check my email and summarise today important messages'), true);
  assert.equal(isEmailManageIntent('archive all emails from spam@example.com'), true);
  assert.equal(permissions.classifySensitivity('check my email and summarise today important messages').sensitive, false);
  assert.equal(permissions.classifySensitivity('archive all emails from spam@example.com').sensitive, true);
  const read = ruleBasedPlan('check my email and summarise today important messages');
  assert.equal(read.steps[0].tool, 'summarize_email');
  assert.equal(read.needsApproval, false);
  const manage = ruleBasedPlan('archive all emails from spam@example.com');
  assert.deepEqual(manage.steps.map((s) => s.tool), ['search_email', 'manage_email']);
  assert.equal(manage.needsApproval, true);
});

test('email tools registered with correct permission classes; manage gated', async () => {
  assert.equal(getTool('read_email').readOnly, true);
  assert.equal(getTool('search_email').readOnly, true);
  assert.equal(getTool('summarize_email').readOnly, true);
  assert.equal(getTool('manage_email').readOnly, false);
  assert.equal(getTool('manage_email').needsApproval, true);
  await assert.rejects(
    runTool('manage_email', { action: 'archive', items: [{ folder: 'INBOX', uid: 1 }], userId: primary.id }),
    /requires approval/
  );
  const result = await runTool('manage_email', {
    action: 'archive', items: [{ folder: 'INBOX', uid: 1 }], approved: true, userId: primary.id,
  });
  assert.equal(result.affected, 1);
  // Non-primary account cannot read the primary mailbox.
  await assert.rejects(runTool('read_email', { userId: second.id }), /primary account/);
});

test('emailAssistant fallback summary + compose template are honest when AI is down', async () => {
  const summary = await assistant.summarizeEmails([
    { from: [{ name: 'Priya', address: 'priya@example.com' }], subject: 'Update', text: 'All good.', unread: true },
  ]);
  assert.equal(summary.degraded, true);
  assert.match(summary.summary, /Priya/);
  const draft = await assistant.composeAssist({ purpose: 'Ask for the report', recipient: 'Priya' });
  assert.equal(draft.degraded, true);
  assert.match(draft.body, /Ask for the report/);
});

// --- Agent flows ---------------------------------------------------------

test('agent email summary task runs read-only without approval', async () => {
  const task = tasks.createTask('check my email and summarise today important messages', { userId: primary.id });
  const done = await executeTask(task.id);
  assert.equal(done.status, 'completed');
  assert.match(done.summary, /Priya|Project update/);
});

test('agent archive task pauses with exact list, approving applies it once', async () => {
  const task = tasks.createTask('archive all emails from spam@example.com', { userId: primary.id });
  const paused = await executeTask(task.id);
  assert.equal(paused.status, 'awaiting_approval');
  assert.equal(paused.toolResults.email_manage_preview.count, 1);
  assert.equal(mailboxState.moves.length, 0); // nothing moved before approval
  tasks.approveTask(task.id, primary.id);
  const done = await finishApprovedTask(task.id);
  assert.equal(done.status, 'completed');
  assert.equal(mailboxState.moves.length, 1);
  assert.equal(mailboxState.moves[0].destination, '[Gmail]/All Mail');
});

test('agent WhatsApp send records send history for the account', async () => {
  whatsapp.__setClientOverride({
    async getStatus() { return { status: 'connected' }; },
    async resolveContact() { return { status: 'resolved', name: 'Raushan Kumar', phone: '+15551234567', candidates: [] }; },
    async sendMessage() { return { status: 'sent', to: 'Raushan Kumar', phone: '+15551234567', sentAt: new Date().toISOString() }; },
  });
  const before = sendHistory.list(primary.id, { channel: 'whatsapp' }).length;
  const task = tasks.createTask('Send Raushan a WhatsApp message saying Hi from phase2', { userId: primary.id });
  const paused = await executeTask(task.id);
  assert.equal(paused.status, 'awaiting_approval');
  tasks.approveTask(task.id, primary.id);
  const done = await finishApprovedTask(task.id);
  assert.equal(done.status, 'completed');
  const history = sendHistory.list(primary.id, { channel: 'whatsapp' });
  assert.equal(history.length, before + 1);
  assert.equal(history[0].status, 'sent');
});

// --- HTTP surface --------------------------------------------------------

test('HTTP: 401 unauthenticated, owner flows, bound approvals, isolation', async () => {
  const { createApp } = require('../src/app');
  const server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const pathName of ['/api/email/status', '/api/email/messages', '/api/whatsapp/history', '/api/email/drafts']) {
      const res = await fetch(`${base}${pathName}`);
      assert.equal(res.status, 401, pathName);
    }
    async function login(emailAddress) {
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailAddress, password: 'password-123' }),
      });
      const data = await res.json();
      return { cookie: res.headers.get('set-cookie').split(';')[0], token: data.token };
    }
    const owner = await login('primary@example.com');
    const other = await login('second@example.com');
    const headers = (auth) => ({ Cookie: auth.cookie, 'X-MyPersonalAI-Client': 'web', 'Content-Type': 'application/json' });

    // Owner status honest + reading configured with fake env creds.
    let res = await fetch(`${base}/api/email/status`, { headers: headers(owner) });
    let data = await res.json();
    assert.equal(data.readingConfigured, true);
    assert.equal(data.oauth.configured, false);

    // Non-owner: status honest, mailbox 403, own drafts fine.
    res = await fetch(`${base}/api/email/status`, { headers: headers(other) });
    data = await res.json();
    assert.equal(data.configured, false);
    assert.match(data.detail, /primary account/);
    res = await fetch(`${base}/api/email/messages`, { headers: headers(other) });
    assert.equal(res.status, 403);
    res = await fetch(`${base}/api/email/drafts`, { headers: headers(other) });
    assert.equal(res.status, 200);

    // Owner inbox via mocked IMAP.
    res = await fetch(`${base}/api/email/messages?unread=1`, { headers: headers(owner) });
    data = await res.json();
    assert.deepEqual(data.messages.map((m) => m.uid), [3, 1]);

    // Bulk delete without approval token -> 403, nothing moved.
    res = await fetch(`${base}/api/email/messages/action`, {
      method: 'POST', headers: headers(owner),
      body: JSON.stringify({ action: 'delete', items: [{ folder: 'INBOX', uid: 1 }, { folder: 'INBOX', uid: 2 }] }),
    });
    assert.equal(res.status, 403);
    assert.equal(mailboxState.moves.length, 0);
    // Preview -> approve exact payload -> applied.
    res = await fetch(`${base}/api/email/messages/action/preview`, {
      method: 'POST', headers: headers(owner),
      body: JSON.stringify({ action: 'delete', items: [{ folder: 'INBOX', uid: 1 }, { folder: 'INBOX', uid: 2 }] }),
    });
    data = await res.json();
    res = await fetch(`${base}/api/email/messages/action`, {
      method: 'POST', headers: headers(owner),
      body: JSON.stringify({ action: 'delete', items: [{ folder: 'INBOX', uid: 1 }, { folder: 'INBOX', uid: 2 }], approvalToken: data.approvalToken }),
    });
    assert.equal(res.status, 200);
    assert.equal(mailboxState.moves[0].destination, '[Gmail]/Trash');

    // Send preview -> changed payload refused; exact payload sends.
    const sentMail = [];
    email.__setTransportOverride({ sendMail: async (mail) => { sentMail.push(mail); return { messageId: '<x@example.com>', accepted: ['a@example.com'] }; } });
    const compose = { to: 'a@example.com', cc: 'c@example.com', subject: 'Hello', text: 'Body text', attachments: [] };
    res = await fetch(`${base}/api/email/send/preview`, { method: 'POST', headers: headers(owner), body: JSON.stringify(compose) });
    data = await res.json();
    assert.deepEqual(data.preview.cc, ['c@example.com']);
    res = await fetch(`${base}/api/email/send`, {
      method: 'POST', headers: headers(owner),
      body: JSON.stringify({ ...compose, text: 'Tampered', approvalToken: data.approvalToken }),
    });
    assert.equal(res.status, 403);
    assert.equal(sentMail.length, 0);
    res = await fetch(`${base}/api/email/send/preview`, { method: 'POST', headers: headers(owner), body: JSON.stringify(compose) });
    data = await res.json();
    res = await fetch(`${base}/api/email/send`, {
      method: 'POST', headers: headers(owner),
      body: JSON.stringify({ ...compose, approvalToken: data.approvalToken }),
    });
    assert.equal(res.status, 200);
    assert.equal(sentMail.length, 1);
    assert.equal(sentMail[0].cc, 'c@example.com');
    // History recorded for owner, not for other account.
    res = await fetch(`${base}/api/email/history`, { headers: headers(owner) });
    data = await res.json();
    assert.ok(data.history.some((h) => h.subject === 'Hello' && h.status === 'sent'));
    res = await fetch(`${base}/api/email/history`, { headers: headers(other) });
    data = await res.json();
    assert.equal(data.history.length, 0);
  } finally {
    server.close();
  }
});
