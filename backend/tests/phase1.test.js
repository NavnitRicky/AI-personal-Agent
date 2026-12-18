// Phase 1 core-reliability tests (2026-12-18) — unit/mocked only:
// temp files for history/journal, a local stub HTTP server for the
// streaming provider path. No Groq key, no Supabase, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mpa-phase1-'));
process.env.HISTORY_FILE = path.join(tmp, 'history.json');
process.env.SEND_JOURNAL_FILE = path.join(tmp, 'send-journal.json');
delete process.env.GROQ_API_KEY;

const history = require('../src/services/historyService');
const { classifyCandidate } = require('../src/services/memoryConflicts');
const { rankMemories, rankMemoriesWithScores, scoreMemory, tokenize } = require('../src/services/memoryRetrieval');
const { buildFallbackReport, compareSources, dedupeSources } = require('../src/services/reportBuilder');
const journal = require('../src/services/sendJournal');
const { parseSseLine, groqChatStream } = require('../src/services/groqClient');
const { providerStatus, getProvider } = require('../src/providers');
const { classifyError, describeError } = require('../src/providers/groqProvider');
const { buildMessages } = require('../src/services/aiService');
const { planTask } = require('../src/services/agentPlanner');
const { isTransientNavError } = require('../src/services/browserService');

// --- Chat sessions: timestamps, rename, search, delete ---

test('history: per-message timestamps persist; old files without them load', async () => {
  await history.saveConversation({
    id: 'c1',
    messages: [
      { role: 'user', content: 'Remember the zebra meeting', createdAt: '2026-12-18T10:00:00.000Z' },
      { role: 'assistant', content: 'Noted.', createdAt: 'not-a-date' },
    ],
  });
  const conv = await history.getConversation('c1');
  assert.equal(conv.messages[0].createdAt, '2026-12-18T10:00:00.000Z');
  assert.equal(conv.messages[1].createdAt, undefined); // bogus dropped
  // Simulate a pre-Phase-1 file (role+content only).
  fs.writeFileSync(process.env.HISTORY_FILE, JSON.stringify({
    conversations: [{ id: 'old', title: 'Old chat', createdAt: '2026-01-01', updatedAt: '2026-01-01', messages: [{ role: 'user', content: 'hi' }] }],
  }));
  const old = await history.getConversation('old');
  assert.equal(old.messages[0].content, 'hi');
});

test('history: rename locks the title against auto-save overwrite', async () => {
  await history.saveConversation({ id: 'c2', messages: [{ role: 'user', content: 'first message title' }] });
  const renamed = await history.renameConversation('c2', 'My Renamed Chat');
  assert.equal(renamed.title, 'My Renamed Chat');
  assert.equal(renamed.titleLocked, true);
  const saved = await history.saveConversation({
    id: 'c2', title: 'first message title',
    messages: [{ role: 'user', content: 'first message title' }, { role: 'assistant', content: 'reply' }],
  });
  assert.equal(saved.title, 'My Renamed Chat');
  await assert.rejects(history.renameConversation('c2', '  '), (e) => e.status === 400);
  assert.equal(await history.renameConversation('missing', 'x'), null);
});

test('history: search matches full content with a matched preview; delete works', async () => {
  await history.saveConversation({
    id: 'c3',
    messages: [
      { role: 'user', content: 'Tell me about quantum bananas' },
      { role: 'assistant', content: 'A long reply about other things entirely.' },
    ],
  });
  const hits = await history.listConversations({ query: 'quantum bananas' });
  assert.equal(hits.length, 1);
  assert.match(hits[0].matchedPreview, /quantum bananas/);
  assert.equal((await history.listConversations({ query: 'nonexistent-xyz' })).length, 0);
  assert.equal(await history.deleteConversation('c3'), true);
  assert.equal(await history.deleteConversation('c3'), false);
});

// --- Memory: dedupe, contradiction, relevance ---

const approved = (key, value) => ({
  id: key, category: 'preference', memory_key: key, memory_value: value,
  status: 'approved', importance: 'medium', updated_at: new Date().toISOString(),
});

test('memory: duplicate candidate is detected', () => {
  const existing = [approved('Preferred meeting time', 'Meetings at 10 AM')];
  const verdict = classifyCandidate(
    { memory_key: 'Preferred meeting time', memory_value: 'Meetings at 10 AM' }, existing);
  assert.equal(verdict.type, 'duplicate');
});

test('memory: changed value for same subject is a contradiction, not a duplicate', () => {
  const existing = [approved('Preferred meeting time', 'Meetings at 10 AM')];
  const verdict = classifyCandidate(
    { memory_key: 'Preferred meeting time', memory_value: 'Meetings at 11 AM' }, existing);
  assert.equal(verdict.type, 'contradiction');
  assert.equal(verdict.existing.memory_value, 'Meetings at 10 AM');
});

test('memory: unrelated candidate is new; rejected memories are ignored', () => {
  const existing = [{ ...approved('Favourite editor', 'VS Code'), status: 'rejected' }];
  assert.equal(classifyCandidate({ memory_key: 'Favourite editor', memory_value: 'VS Code' }, existing).type, 'new');
  assert.equal(classifyCandidate({ memory_key: 'Gym days', memory_value: 'Monday and Thursday' }, [approved('Favourite editor', 'VS Code')]).type, 'new');
});

test('memory retrieval: key/phrase relevance outranks incidental value match', () => {
  const memories = [
    approved('Meeting time', 'Preferred meeting time is 10 AM'),
    approved('Coffee', 'Likes coffee before a meeting sometimes'),
    { ...approved('Pending thing', 'meeting time secret'), status: 'pending' },
  ];
  const ranked = rankMemoriesWithScores(memories, 'What is my preferred meeting time?');
  assert.equal(ranked[0].memory.memory_key, 'Meeting time');
  assert.ok(ranked.every((r) => r.memory.status === 'approved'));
  assert.ok(scoreMemory(memories[0], tokenize('meeting time'), 'meeting time') > 0);
  assert.equal(rankMemories(memories, 'unrelated zebra topic').length, 0);
});

// --- Provider abstraction ---

test('provider: status is honest without a key and leaks no key material', () => {
  const status = providerStatus();
  assert.equal(status.id, 'groq');
  assert.equal(status.configured, false);
  assert.equal(status.degraded, false);
  assert.ok(status.chatModel && status.transcriptionModel);
  assert.equal(JSON.stringify(status).includes('gsk_'), false);
  assert.equal(getProvider().isConfigured(), false);
});

test('provider: error classification distinguishes auth from rate limit', () => {
  assert.equal(classifyError(Object.assign(new Error('AI request failed: 401'), { providerKind: 'auth' })), 'auth');
  assert.equal(describeError(new Error('AI request failed: 429')).kind, 'rate_limit');
  assert.match(describeError(new Error('x')).message, /Groq/);
});

test('planner: no key surfaces providerError instead of silent rules fallback', async () => {
  const plan = await planTask('Search React hooks and summarize');
  assert.equal(plan.planner, 'rules');
  assert.equal(plan.providerError.kind, 'not_configured');
});

// --- Streaming parser + stubbed stream ---

test('streaming: parseSseLine handles deltas, DONE and garbage', () => {
  assert.deepEqual(parseSseLine('data: {"choices":[{"delta":{"content":"Hel"}}]}'), { done: false, delta: 'Hel' });
  assert.deepEqual(parseSseLine('data: [DONE]'), { done: true, delta: '' });
  assert.equal(parseSseLine('data: {broken'), null);
  assert.equal(parseSseLine(': comment'), null);
});

test('streaming: groqChatStream assembles tokens from a stub server', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
    res.write('data: {"choices":[{"delta":{"content":"world"}}]}\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const tokens = [];
    const full = await groqChatStream({
      messages: [{ role: 'user', content: 'hi' }],
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      onToken: (d) => tokens.push(d),
    });
    assert.equal(full, 'Hello world');
    assert.deepEqual(tokens, ['Hello ', 'world']);
  } finally {
    server.close();
  }
});

test('chat prompt: duplicate tail user message is not sent twice', () => {
  const msgs = buildMessages('hello', [{ role: 'user', content: 'hello' }], [], []);
  assert.equal(msgs.filter((m) => m.role === 'user').length, 1);
});

// --- Browser agent: report, dedupe, nav recovery, journal ---

test('report: fallback report compares sources and lists failures + sources', () => {
  const sources = [
    { title: 'A', url: 'https://example.com/a', snippet: 'snip', text: 'body text' },
    { title: 'A again', url: 'https://example.com/a', snippet: 'dup' },
    { title: 'B', url: 'https://other.dev/b', snippet: '', error: 'timeout' },
  ];
  assert.equal(dedupeSources(sources).length, 2);
  const cmp = compareSources(sources);
  assert.equal(cmp.total, 2);
  assert.deepEqual(cmp.domains.sort(), ['example.com', 'other.dev']);
  const report = buildFallbackReport('test topic', sources, 'provider down');
  assert.match(report, /## Research report: test topic/);
  assert.match(report, /Could not open this page: timeout/);
  assert.match(report, /## Sources/);
  assert.match(report, /provider down/);
});

test('browser: transient navigation errors are recognised for retry', () => {
  assert.equal(isTransientNavError(new Error('page.goto: Timeout 30000ms exceeded')), true);
  assert.equal(isTransientNavError(new Error('net::ERR_CONNECTION_RESET')), true);
  assert.equal(isTransientNavError(new Error('Invalid URL')), false);
});

test('send journal: attempt then outcome is durable and hash-only', () => {
  journal.recordAttempt({ taskId: 't1', channel: 'email', recipient: 'a@example.com', message: 'secret body' });
  assert.equal(journal.lookup('t1', 'email').status, 'attempting');
  journal.recordOutcome({ taskId: 't1', channel: 'email', status: 'sent' });
  assert.equal(journal.lookup('t1', 'email').status, 'sent');
  const raw = fs.readFileSync(process.env.SEND_JOURNAL_FILE, 'utf8');
  assert.equal(raw.includes('secret body'), false);
  assert.equal(journal.lookup('nope', 'email'), null);
});
