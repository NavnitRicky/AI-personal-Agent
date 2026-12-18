// Email execution tests — run with:
//   node --test tests/email.test.js
// (from backend/). No browser, no Groq, no Supabase, no real email
// account: the email provider is replaced with a fake transport
// through the emailService test seam (__setTransportOverride), and
// the planner runs its rules path (no key in this VM). Email
// addresses below are fictional example.com addresses, never a real
// person's address.
const test = require('node:test');
const assert = require('node:assert/strict');

// The VM has no email credentials; make that explicit so the
// not-configured tests cannot pass by accident from the environment.
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;
delete process.env.EMAIL_TRANSPORT;
delete process.env.EMAIL_TEST_ADDRESS;

const email = require('../src/services/emailService');
const { getTool, runTool } = require('../src/services/agentTools');
const { ruleBasedPlan, repairPlan, classifySensitivity, isEmailSendIntent, extractEmailAddress, extractEmailSubject } = require('../src/services/agentPlanner');
const tasks = require('../src/services/agentTasks');
const { executeTask, finishApprovedTask } = require('../src/services/agentExecutor');

test.afterEach(() => {
  email.__clearTransportOverride();
  delete process.env.EMAIL_TRANSPORT;
  delete process.env.EMAIL_TEST_ADDRESS;
});

// --- emailService ------------------------------------------------------

test('isValidEmailAddress accepts addresses and rejects names and junk', () => {
  assert.equal(email.isValidEmailAddress('nav@example.com'), true);
  assert.equal(email.isValidEmailAddress('first.last+tag@sub.example.co.uk'), true);
  assert.equal(email.isValidEmailAddress('Nav'), false);
  assert.equal(email.isValidEmailAddress('not-an-email'), false);
  assert.equal(email.isValidEmailAddress('a@b'), false);
  assert.equal(email.isValidEmailAddress(''), false);
});

test('getStatus honestly reports email as not connected without credentials', () => {
  const status = email.getStatus();
  assert.equal(status.configured, false);
  assert.equal(status.verified, false);
  assert.equal(status.account, null);
  assert.match(status.detail, /Email is not connected/);
});

test('getStatus reports verified: true for the test transport', () => {
  email.__setTransportOverride({
    sendMail: async () => ({ messageId: '<fake-verify@example.com>' }),
  });
  const status = email.getStatus();
  assert.equal(status.configured, true);
  assert.equal(status.verified, true);
});

test('a send failure marks the account unverified in getStatus', async () => {
  email.__setTransportOverride({
    sendMail: async () => {
      throw new Error('Invalid login: 535-5.7.8 Username and Password not accepted');
    },
  });
  await assert.rejects(email.sendEmail({ to: 'test@example.com', subject: 'Hi', text: 'Hello' }));
  const status = email.getStatus();
  assert.equal(status.configured, true);
  assert.equal(status.verified, false);
  assert.match(status.detail, /could not be verified/);
});

test('sendEmail refuses without configuration — never pretends to send', async () => {
  await assert.rejects(email.sendEmail({ to: 'test@example.com', subject: 'Hi', text: 'Hello' }), /Email is not connected/);
});

test('sendEmail sends through the transport and returns a message ID', async () => {
  const sent = [];
  email.__setTransportOverride({
    sendMail: async (mail) => {
      sent.push(mail);
      return { messageId: '<fake-123@example.com>' };
    },
  });
  const result = await email.sendEmail({ to: 'test@example.com', subject: 'Hello', text: 'Hi there' });
  assert.equal(result.status, 'sent');
  assert.equal(result.to, 'test@example.com');
  assert.equal(result.subject, 'Hello');
  assert.equal(result.messageId, '<fake-123@example.com>');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'test@example.com');
  assert.equal(sent[0].text, 'Hi there');
});

test('sendEmail uses the default subject when none is given and rejects a bad address', async () => {
  email.__setTransportOverride({
    sendMail: async () => ({ messageId: '<fake-456@example.com>' }),
  });
  const result = await email.sendEmail({ to: 'test@example.com', subject: '', text: 'Hi' });
  assert.equal(result.subject, email.DEFAULT_SUBJECT);
  await assert.rejects(email.sendEmail({ to: 'not-an-email', subject: 'Hi', text: 'Hi' }), /does not look like a valid email address/);
  await assert.rejects(email.sendEmail({ to: 'test@example.com', subject: 'Hi', text: '   ' }), /empty email/);
});

test('sendEmail surfaces a transport failure instead of claiming success', async () => {
  email.__setTransportOverride({
    sendMail: async () => {
      throw new Error('Invalid login: 535-5.7.8 Username and Password not accepted');
    },
  });
  await assert.rejects(email.sendEmail({ to: 'test@example.com', subject: 'Hi', text: 'Hello' }), /Username and Password not accepted/);
});

test('stream test transport composes without delivering anything', async () => {
  process.env.EMAIL_TRANSPORT = 'stream';
  assert.equal(email.isConfigured(), true);
  const result = await email.sendEmail({ to: 'test@example.com', subject: 'Stream', text: 'Hello' });
  assert.equal(result.status, 'sent');
  assert.ok(result.messageId);
});

// --- send_email tool -----------------------------------------------------

test('send_email is registered as a gated, non-readOnly tool', () => {
  const tool = getTool('send_email');
  assert.ok(tool);
  assert.equal(tool.readOnly, false);
  assert.equal(tool.needsApproval, true);
  // The only non-readOnly tools are the gated send/manage tools
  // (Phase 2 added manage_email; Phase 4 added calendar/reminder/
  // task mutations; Phase 5 added Instagram publish/comment and
  // YouTube upload/metadata/thumbnail; all reading stays read-only).
  // Legitimate update in Phase 5: the expected gated list grows by
  // exactly the five new consequential social tools.
  // Legitimate update in Phase 6: +6 gated developer tools
  // (edit/create file, run command, git commit/push/branch).
  // Legitimate update in Phase 7: +4 gated document tools
  // (delete/move/rename/create document).
  const { TOOLS } = require('../src/services/agentTools');
  const gated = Object.entries(TOOLS)
    .filter(([, t]) => !t.readOnly)
    .map(([name]) => name)
    .sort();
  assert.deepEqual(gated, ['cancel_calendar_event', 'complete_reminder', 'complete_task', 'create_calendar_event', 'create_document', 'create_reminder', 'create_task', 'delete_document', 'delete_reminder', 'delete_task', 'dev_apply_edit', 'dev_create_file', 'dev_git_branch', 'dev_git_commit', 'dev_git_push', 'dev_run_command', 'manage_email', 'move_document', 'post_instagram_comment', 'publish_instagram', 'rename_document', 'send_email', 'send_whatsapp', 'set_youtube_thumbnail', 'update_calendar_event', 'update_reminder', 'update_task', 'update_youtube_metadata', 'upload_youtube_video']);
});

test('send_email refuses to run without approval', async () => {
  await assert.rejects(
    runTool('send_email', { recipient: 'test@example.com', subject: 'Hi', message: 'Hello' }),
    /requires approval/
  );
  await assert.rejects(
    runTool('send_email', { recipient: 'not-an-email', subject: 'Hi', message: 'Hello', approved: true }),
    /valid email address/
  );
});

// --- Planner ---------------------------------------------------------------

test('planner routes an email send to a draft-then-send plan', () => {
  const plan = ruleBasedPlan('Send an email to test@example.com saying Hello from MyPersonalAI');
  assert.equal(plan.kind, 'send_email');
  assert.equal(plan.needsApproval, true);
  assert.deepEqual(
    plan.steps.map((s) => s.tool),
    ['prepare_message', 'send_email']
  );
  const send = plan.steps[1];
  assert.equal(send.args.recipient, 'test@example.com');
  assert.equal(send.args.subject, email.DEFAULT_SUBJECT);
  assert.equal(send.args.message, 'Hello from MyPersonalAI');
});

test('planner extracts an explicit subject and the test-address fallback', () => {
  const plan = ruleBasedPlan('Send an email to test@example.com subject: Hello there saying Hi');
  assert.equal(plan.steps[1].args.subject, 'Hello there');
  assert.equal(extractEmailSubject('Send an email subject: Weekly update to test@example.com'), 'Weekly update');
  assert.equal(extractEmailAddress('Send an email to test@example.com'), 'test@example.com');
  assert.equal(extractEmailAddress('Send an email to Nav'), '');

  process.env.EMAIL_TEST_ADDRESS = 'test@example.com';
  const testPlan = ruleBasedPlan('Send a test email to my configured test address');
  assert.equal(testPlan.kind, 'send_email');
  assert.equal(testPlan.steps[1].args.recipient, 'test@example.com');

  delete process.env.EMAIL_TEST_ADDRESS;
  const noAddress = ruleBasedPlan('Send a test email to my configured test address');
  assert.equal(noAddress.kind, 'answer');
  assert.equal(noAddress.steps.length, 0);
});

test('isEmailSendIntent is true only for send requests, not drafts or WhatsApp', () => {
  assert.equal(isEmailSendIntent('Send an email to test@example.com'), true);
  assert.equal(isEmailSendIntent('Send a test email to my configured test address'), true);
  assert.equal(isEmailSendIntent('Write an email to test@example.com'), false);
  assert.equal(isEmailSendIntent('Prepare a note for Raushan and send it by email'), false);
  assert.equal(isEmailSendIntent('Send Hi to Nav on WhatsApp'), false);
  assert.equal(classifySensitivity('Send an email to test@example.com').action, 'Send an email');
});

test('repairPlan rejects a messaging plan that lost its send step — the "not connected" gap', () => {
  // The Groq planner once returned a draft-only plan for a WhatsApp
  // send; the task then approved into "not connected in Stage 4
  // yet" even though the tool exists. Repair must send it back to
  // the rules fallback (null) instead of accepting it.
  const whatsappDraftOnly = repairPlan(
    {
      kind: 'prepare_message',
      steps: [{ tool: 'prepare_message', args: { recipient: 'Raushan', purpose: 'Say Hi' }, purpose: 'Draft' }],
      needsApproval: true,
      approvalDescription: 'Send a WhatsApp message',
    },
    'Send Raushan a WhatsApp message saying Hi'
  );
  assert.equal(whatsappDraftOnly, null);
  const emailDraftOnly = repairPlan(
    {
      kind: 'prepare_message',
      steps: [{ tool: 'prepare_message', args: { recipient: 'test@example.com', purpose: 'Say Hi' }, purpose: 'Draft' }],
      needsApproval: true,
      approvalDescription: 'Send an email',
    },
    'Send an email to test@example.com saying Hi'
  );
  assert.equal(emailDraftOnly, null);
  // A complete send_email plan survives repair, with the subject
  // defaulted when the model forgot it. The message stays blank
  // when a prepare step precedes it — the executor fills it from
  // the draft at send time.
  const complete = repairPlan(
    {
      kind: 'send_email',
      steps: [
        { tool: 'prepare_message', args: { recipient: 'test@example.com', purpose: 'Say Hi' }, purpose: 'Draft' },
        { tool: 'send_email', args: { recipient: 'test@example.com', subject: '', message: '' }, purpose: 'Send' },
      ],
      needsApproval: true,
      approvalDescription: 'Send an email',
    },
    'Send an email to test@example.com saying Hi'
  );
  assert.ok(complete);
  assert.equal(complete.steps[1].args.subject, email.DEFAULT_SUBJECT);
  assert.equal(complete.steps[1].args.message, '');
  // Without a prepare step, the message is derived from the
  // instruction instead.
  const noPrepare = repairPlan(
    {
      kind: 'send_email',
      steps: [{ tool: 'send_email', args: { recipient: 'test@example.com', subject: 'Hi', message: '' }, purpose: 'Send' }],
      needsApproval: true,
      approvalDescription: 'Send an email',
    },
    'Send an email to test@example.com saying Hi'
  );
  assert.ok(noPrepare);
  assert.equal(noPrepare.steps[0].args.message, 'Hi');
  // An invented or missing address is unusable, not repairable.
  const badAddress = repairPlan(
    {
      kind: 'send_email',
      steps: [{ tool: 'send_email', args: { recipient: 'not-an-email', subject: 'Hi', message: 'Hi' }, purpose: 'Send' }],
      needsApproval: true,
      approvalDescription: 'Send an email',
    },
    'Send an email to not-an-email saying Hi'
  );
  assert.equal(badAddress, null);
});

// --- Executor: full email workflow ----------------------------------------

test('email task pauses for approval, then sends once with the exact approved content', async () => {
  const sent = [];
  email.__setTransportOverride({
    sendMail: async (mail) => {
      sent.push(mail);
      return { messageId: '<fake-789@example.com>' };
    },
  });
  const task = tasks.createTask('Send an email to test@example.com saying Hello from MyPersonalAI');
  const paused = await executeTask(task.id);
  assert.equal(paused.status, 'awaiting_approval');
  assert.equal(paused.toolResults.email_contact.status, 'resolved');
  assert.equal(paused.toolResults.email_contact.name, 'test@example.com');
  assert.equal(sent.length, 0);

  tasks.approveTask(task.id);
  const done = await finishApprovedTask(task.id);
  assert.equal(done.status, 'completed');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'test@example.com');
  assert.equal(sent[0].subject, email.DEFAULT_SUBJECT);
  assert.equal(sent[0].text, 'Hello from MyPersonalAI');
  assert.match(done.summary, /Sent an email to test@example.com/);

  // Approving again never re-sends.
  const again = await finishApprovedTask(task.id);
  assert.equal(again.status, 'completed');
  assert.equal(sent.length, 1);
});

test('email task fails fast with setup steps when no account is configured', async () => {
  const task = tasks.createTask('Send an email to test@example.com saying Hello');
  const result = await executeTask(task.id);
  assert.equal(result.status, 'failed');
  assert.match(result.errorMessage, /Email is not connected/);
});

test('email task bounces back when the edited address is invalid', async () => {
  email.__setTransportOverride({
    sendMail: async () => ({ messageId: '<fake-000@example.com>' }),
  });
  const task = tasks.createTask('Send an email to test@example.com saying Hello');
  const paused = await executeTask(task.id);
  assert.equal(paused.status, 'awaiting_approval');
  tasks.updateTaskDraft(task.id, { recipient: 'not-an-email', message: 'Hello', subject: 'Hi' });
  tasks.approveTask(task.id);
  const bounced = await finishApprovedTask(task.id);
  assert.equal(bounced.status, 'awaiting_approval');
  assert.match(bounced.errorMessage, /does not look like a valid email address/);
});
