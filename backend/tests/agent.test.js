// Stage 4 agent unit tests — run with: node --test tests/agent.test.js
// (from backend/). No browser, no Groq, no Supabase needed: these
// cover URL safety, planning, the tool registry and the task
// lifecycle. Live browser tests are in agent-live-test.js.
const test = require('node:test');
const assert = require('node:assert/strict');

const { validateUrl, isBlockedIp } = require('../src/services/urlSafety');
const { rankResults } = require('../src/services/browserService');
const { ruleBasedPlan, classifySensitivity, extractUrls } = require('../src/services/agentPlanner');
const { listTools, getTool, runTool } = require('../src/services/agentTools');
const tasks = require('../src/services/agentTasks');

// --- URL safety ---
test('urlSafety blocks private and local addresses', () => {
  assert.equal(isBlockedIp('127.0.0.1'), true);
  assert.equal(isBlockedIp('192.168.1.1'), true);
  assert.equal(isBlockedIp('10.0.0.5'), true);
  assert.equal(isBlockedIp('169.254.169.254'), true); // cloud metadata
  assert.equal(isBlockedIp('::1'), true);
  assert.equal(isBlockedIp('8.8.8.8'), false);
  assert.equal(isBlockedIp('93.184.216.34'), false);
});

test('urlSafety blocks IPv4-mapped IPv6 addresses', () => {
  // Dotted-quad form.
  assert.equal(isBlockedIp('::ffff:192.168.0.1'), true);
  assert.equal(isBlockedIp('::ffff:127.0.0.1'), true);
  assert.equal(isBlockedIp('::ffff:10.0.0.5'), true);
  assert.equal(isBlockedIp('::ffff:169.254.169.254'), true); // cloud metadata
  assert.equal(isBlockedIp('::ffff:8.8.8.8'), false);
  // Hex form (same addresses, different spelling).
  assert.equal(isBlockedIp('::ffff:c0a8:101'), true); // 192.168.1.1
  assert.equal(isBlockedIp('::ffff:7f00:1'), true); // 127.0.0.1
  assert.equal(isBlockedIp('::ffff:808:808'), false); // 8.8.8.8
  // IPv4-compatible form.
  assert.equal(isBlockedIp('::192.168.0.1'), true);
  assert.equal(isBlockedIp('::8.8.8.8'), false);
});

test('urlSafety rejects mapped-address URL literals', async () => {
  await assert.rejects(() => validateUrl('http://[::ffff:192.168.0.1]/admin'), /not public/);
  await assert.rejects(() => validateUrl('http://[::ffff:7f00:1]/'), /not public/);
  const url = await validateUrl('http://[::ffff:808:808]/');
  assert.ok(url.includes('::ffff:808:808'));
});

test('embeddedIPv4 extracts the IPv4 from mapped forms', () => {
  const { embeddedIPv4 } = require('../src/services/urlSafety');
  assert.equal(embeddedIPv4('::ffff:192.168.0.1'), '192.168.0.1');
  assert.equal(embeddedIPv4('::ffff:c0a8:101'), '192.168.1.1');
  assert.equal(embeddedIPv4('0:0:0:0:0:ffff:c0a8:101'), '192.168.1.1');
  assert.equal(embeddedIPv4('::8.8.8.8'), '8.8.8.8');
  assert.equal(embeddedIPv4('2001:db8::1'), null);
  assert.equal(embeddedIPv4('::1'), null);
});

test('browser launch args: sandbox stays on except as root on Linux', () => {
  const { getLaunchArgs } = require('../src/services/browserService');
  const args = getLaunchArgs();
  assert.ok(Array.isArray(args));
  // This VM runs as root on Linux, so --no-sandbox is still needed
  // here. On the user's Mac (darwin, non-root) the result is [] and
  // the sandbox stays on.
  if (process.platform === 'linux' && typeof process.getuid === 'function' && process.getuid() === 0) {
    assert.deepEqual(args, ['--no-sandbox']);
  } else {
    assert.deepEqual(args, []);
  }
});

test('urlSafety rejects non-http(s) schemes and embedded credentials', async () => {
  await assert.rejects(() => validateUrl('file:///etc/passwd'), /Only http and https/);
  await assert.rejects(() => validateUrl('javascript:alert(1)'), /Only http and https/);
  await assert.rejects(() => validateUrl('https://user:pass@example.com/'), /embedded credentials/);
  await assert.rejects(() => validateUrl('http://localhost:5001/api/health'), /not allowed|not public/);
  await assert.rejects(() => validateUrl('https://169.254.169.254/latest/meta-data/'), /not allowed|not public/);
  await assert.rejects(() => validateUrl('not a url'), /Not a valid URL/);
});

test('urlSafety allows a public https URL', async () => {
  const url = await validateUrl('https://example.com/some/page');
  assert.equal(url, 'https://example.com/some/page');
});

test('rankResults puts the most topical results first', () => {
  const ranked = rankResults('React interview questions', [
    { title: 'React', url: 'https://react.dev/', snippet: 'The library for web and native user interfaces.' },
    { title: 'React Interview Questions and Answers - GeeksforGeeks', url: 'https://example.com/gfg', snippet: 'Top React interview questions with answers.' },
    { title: 'Fox News - Breaking News Updates', url: 'https://example.com/fox', snippet: 'Latest current news.' },
    { title: '70+ React Interview Questions (2026) - InterviewBit', url: 'https://example.com/ib', snippet: 'React interview questions and answers.' },
  ]);
  assert.equal(ranked[0].url, 'https://example.com/gfg');
  assert.equal(ranked[1].url, 'https://example.com/ib');
  assert.equal(ranked[ranked.length - 1].url, 'https://example.com/fox');
});

// --- Planner (rule-based fallback) ---
test('planner: web research produces search + summary steps', () => {
  const plan = ruleBasedPlan('Search the latest React interview questions and give me a summary');
  assert.equal(plan.kind, 'web_research');
  assert.ok(plan.steps.some((s) => s.tool === 'web_search' || s.tool === 'browser_search'));
  assert.ok(plan.steps.some((s) => s.tool === 'summarize_results'));
  assert.equal(plan.needsApproval, false);
});

test('planner: a URL produces an open step', () => {
  const plan = ruleBasedPlan('Open https://example.com and summarize it');
  assert.equal(plan.kind, 'open_page');
  assert.equal(plan.steps[0].tool, 'browser_open');
  assert.equal(plan.steps[0].args.url, 'https://example.com');
});

test('planner: preparing a message for a named person produces a draft-then-send plan', () => {
  // "Message + named recipient" is a WhatsApp send: the plan drafts
  // first, then sends only after approval.
  const plan = ruleBasedPlan('Prepare a message for Raushan');
  assert.equal(plan.kind, 'send_whatsapp');
  assert.deepEqual(
    plan.steps.map((s) => s.tool),
    ['prepare_message', 'send_whatsapp']
  );
  assert.equal(plan.needsApproval, true);
});

test('planner: preparing a note (no send verb) still produces a draft-only step', () => {
  const plan = ruleBasedPlan('Prepare a note for Raushan');
  assert.equal(plan.kind, 'prepare_message');
  assert.equal(plan.steps[0].tool, 'prepare_message');
});

test('planner: a plain question produces no tool steps', () => {
  const plan = ruleBasedPlan('What is the capital of France?');
  assert.equal(plan.kind, 'answer');
  assert.deepEqual(plan.steps, []);
});

test('planner: a vague "check this" is not treated as web research', () => {
  const plan = ruleBasedPlan('Check this code for me');
  assert.equal(plan.kind, 'answer');
  assert.deepEqual(plan.steps, []);
});

test('planner: sending a message needs approval', () => {
  const plan = ruleBasedPlan('Send a WhatsApp message to Raushan');
  assert.equal(plan.needsApproval, true);
  assert.match(plan.approvalDescription, /Send/);
});

test('classifySensitivity flags consequential actions only', () => {
  assert.equal(classifySensitivity('Send an email to the team').sensitive, true);
  assert.equal(classifySensitivity('Buy the course now').sensitive, true);
  assert.equal(classifySensitivity('Delete my account').sensitive, true);
  assert.equal(classifySensitivity('Search for React jobs').sensitive, false);
  assert.equal(classifySensitivity('What is the weather today?').sensitive, false);
});

test('extractUrls finds http(s) links', () => {
  assert.deepEqual(extractUrls('see https://example.com/a and www.test.org/b'), [
    'https://example.com/a',
    'https://www.test.org/b',
  ]);
});

// --- Tool registry ---
test('tool registry lists the tools, all read-only except the gated send/manage tools (Phase 2 email tools added)', () => {
  const names = listTools().map((t) => t.name).sort();
  // Legitimate update in Phase 5: the registry grows by exactly
  // the 18 Instagram/YouTube tools (13 read-only + 5 gated).
  // Legitimate update in Phase 6: +13 developer tools (7 read-only
  // + 6 gated edits/commands/git writes).
  // Legitimate update in Phase 7: +11 document tools (7 read-only
  // list/search/read/summarise/ask/compare/extract + 4 gated
  // delete/move/rename/create).
  assert.deepEqual(names, [
    'ask_documents',
    'browser_extract',
    'browser_open',
    'browser_search',
    'cancel_calendar_event',
    'compare_documents',
    'complete_reminder',
    'complete_task',
    'create_calendar_event',
    'create_document',
    'create_reminder',
    'create_task',
    'delete_document',
    'delete_reminder',
    'delete_task',
    'dev_analyse_project',
    'dev_apply_edit',
    'dev_code_assist',
    'dev_create_file',
    'dev_git_branch',
    'dev_git_commit',
    'dev_git_diff',
    'dev_git_log',
    'dev_git_push',
    'dev_git_status',
    'dev_read_file',
    'dev_run_command',
    'dev_search_code',
    'draft_comment',
    'extract_document_info',
    'generate_caption',
    'generate_content_ideas',
    'generate_hashtags',
    'generate_youtube_metadata',
    'instagram_account',
    'instagram_insights',
    'instagram_media',
    'instagram_performance',
    'list_calendar_events',
    'list_documents',
    'list_memories',
    'list_reminders',
    'list_tasks',
    'manage_email',
    'move_document',
    'post_instagram_comment',
    'prepare_message',
    'publish_instagram',
    'read_document',
    'read_email',
    'rename_document',
    'resolve_whatsapp_contact',
    'search_calendar_events',
    'search_documents',
    'search_email',
    'send_email',
    'send_whatsapp',
    'set_youtube_thumbnail',
    'summarise_document',
    'summarize_email',
    'summarize_results',
    'today_agenda',
    'update_calendar_event',
    'update_reminder',
    'update_task',
    'update_youtube_metadata',
    'upload_youtube_video',
    'web_search',
    'youtube_analytics',
    'youtube_channel',
    'youtube_performance',
    'youtube_videos',
  ]);
  // Every tool is read-only except the gated actions that change
  // the world (Phase 2 added manage_email; Phase 4 added the
  // calendar/reminder/task mutations; Phase 5 added Instagram
  // publish/comment + YouTube upload/metadata/thumbnail) — they
  // only ever run after explicit approval.
  const gated = ['cancel_calendar_event', 'complete_reminder', 'complete_task', 'create_calendar_event', 'create_reminder', 'create_task', 'create_document', 'delete_document', 'delete_reminder', 'delete_task', 'dev_apply_edit', 'dev_create_file', 'dev_git_branch', 'dev_git_commit', 'dev_git_push', 'dev_run_command', 'manage_email', 'move_document', 'post_instagram_comment', 'publish_instagram', 'rename_document', 'send_email', 'send_whatsapp', 'set_youtube_thumbnail', 'update_calendar_event', 'update_reminder', 'update_task', 'update_youtube_metadata', 'upload_youtube_video'];
  assert.ok(listTools().filter((t) => !gated.includes(t.name)).every((t) => t.readOnly === true));
  for (const name of gated) {
    assert.equal(listTools().find((t) => t.name === name).readOnly, false);
  }
});

test('runTool refuses unknown tools', async () => {
  await assert.rejects(() => runTool('delete_everything', {}), /Unknown tool/);
  assert.equal(getTool('web_search').description.length > 0, true);
});

// --- Task lifecycle + approval gates ---
test('tasks: create, approve/reject only work from awaiting_approval', () => {
  const t = tasks.createTask('test instruction');
  assert.equal(t.status, 'pending');
  assert.equal(tasks.approveTask(t.id), null); // not awaiting approval
  assert.equal(tasks.rejectTask(t.id), null);
  tasks.updateTask(t.id, { status: 'awaiting_approval', approvalRequired: true });
  const approved = tasks.approveTask(t.id);
  assert.equal(approved.status, 'running');
  assert.ok(approved.approvedAt);
  // Second approval no longer applies (not awaiting anymore).
  assert.equal(tasks.approveTask(t.id), null);
});

test('tasks: reject cancels, cancel is a no-op once finished', () => {
  const t = tasks.createTask('another test');
  tasks.updateTask(t.id, { status: 'awaiting_approval', approvalRequired: true });
  const rejected = tasks.rejectTask(t.id);
  assert.equal(rejected.status, 'cancelled');
  const again = tasks.cancelTask(t.id);
  assert.equal(again.status, 'cancelled'); // stays cancelled
});

test('tasks: list returns newest first', () => {
  const list = tasks.listTasks(5);
  assert.ok(list.length >= 2);
  assert.ok(list[0].createdAt >= list[1].createdAt);
});

test('ensureSources: appends a Sources section with every missing link', () => {
  const { ensureSources } = require('../src/services/agentExecutor');
  const sources = [
    { title: 'GeeksforGeeks', url: 'https://www.geeksforgeeks.org/reactjs/react-interview-questions/' },
    { title: 'InterviewBit', url: 'https://www.interviewbit.com/react-interview-questions/' },
  ];
  const out = ensureSources('## Fundamentals\n- What is the virtual DOM?', sources);
  assert.ok(out.includes('## Sources'));
  assert.ok(out.includes('[GeeksforGeeks](https://www.geeksforgeeks.org/reactjs/react-interview-questions/)'));
  assert.ok(out.includes('[InterviewBit](https://www.interviewbit.com/react-interview-questions/)'));
});

test('ensureSources: does not duplicate links already in the summary', () => {
  const { ensureSources } = require('../src/services/agentExecutor');
  const sources = [{ title: 'GFG', url: 'https://example.com/a' }];
  const summary = '## Findings\n- See [GFG](https://example.com/a)\n\n## Sources\n- [GFG](https://example.com/a)';
  const out = ensureSources(summary, sources);
  assert.equal(out, summary);
  assert.equal((out.match(/https:\/\/example\.com\/a/g) || []).length, 2);
});

test('ensureSources: adds only the missing link under an existing Sources heading', () => {
  const { ensureSources } = require('../src/services/agentExecutor');
  const sources = [
    { title: 'A', url: 'https://example.com/a' },
    { title: 'B', url: 'https://example.com/b' },
  ];
  const summary = '## Findings\n- x\n\n## Sources\n- [A](https://example.com/a)';
  const out = ensureSources(summary, sources);
  assert.equal((out.match(/## Sources/g) || []).length, 1);
  assert.ok(out.includes('[B](https://example.com/b)'));
});

test('ensureSources: empty sources leave the summary untouched', () => {
  const { ensureSources } = require('../src/services/agentExecutor');
  assert.equal(ensureSources('hello', []), 'hello');
  assert.equal(ensureSources('', []), '');
});
