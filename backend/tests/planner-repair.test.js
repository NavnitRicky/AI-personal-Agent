// Planner repair tests — the Mac bug: with a Groq key, the model
// returned a web_search step with no query. validatePlan only checked
// that the tool was known and args was an object, so the plan passed
// validation and the task failed at step 1 with
// 'web_search needs a "query".' (Without a key the rules planner
// always filled the query, so the same task worked in the VM.)
//
// These tests stub groqChat (and the browser search) so the Groq
// path can be exercised without a key or network. Each test file
// runs in its own process under node --test, so the stubs and the
// env var set here cannot leak into other suites.
const test = require('node:test');
const assert = require('node:assert/strict');

// A key must be set BEFORE agentPlanner is required: config/groq.js
// reads it at load time, and planTask takes the rules path when it
// is absent.
process.env.GROQ_API_KEY = 'gsk-test-stub-key';

// --- Stubs (seeded before any src/ module is required) ---
// The canned Groq plan JSON returned to the planner; set per test.
let groqPlanJson = null;
// Captures the query the executor actually handed to web_search.
let capturedSearchQuery = null;

const groqClientPath = require.resolve('../src/services/groqClient');
require.cache[groqClientPath] = {
  id: groqClientPath,
  filename: groqClientPath,
  loaded: true,
  exports: {
    groqChat: async ({ messages }) => {
      const sys = (messages && messages[0] && messages[0].content) || '';
      if (sys.includes('You are the planner for MyPersonalAI')) {
        return { choices: [{ message: { content: groqPlanJson } }] };
      }
      if (sys.includes('Write a clean, professional summary')) {
        return { choices: [{ message: { content: '## Stub summary\n\n- a finding\n\n## Sources\n- [Example](https://example.com/react)' } }] };
      }
      return { choices: [{ message: { content: 'Stub draft.' } }] };
    },
    fetchWithTimeout: async () => { throw new Error('stub: fetchWithTimeout not available'); },
    isTransientStatus: () => false,
    isTransientError: () => false,
    DEFAULT_TIMEOUT_MS: 30000,
  },
};

const browserServicePath = require.resolve('../src/services/browserService');
require.cache[browserServicePath] = {
  id: browserServicePath,
  filename: browserServicePath,
  loaded: true,
  exports: {
    searchWeb: async (query) => {
      capturedSearchQuery = query;
      return {
        provider: 'stub',
        query,
        results: [{ title: 'React Interview Questions', url: 'https://example.com/react', snippet: 'Top React questions.' }],
      };
    },
    searchAndCollect: async (query) => ({
      provider: 'stub',
      query,
      sources: [{ title: 'React Interview Questions', url: 'https://example.com/react', snippet: 'Top React questions.', text: 'Q1 What is JSX?' }],
    }),
    openPage: async (url) => ({ url, title: 'Stub page', text: 'Stub page text.' }),
    closeBrowser: async () => {},
    getProxyConfig: () => ({}),
    rankResults: (q, items) => items,
    getLaunchArgs: () => [],
  },
};

const { planTask, repairPlan, deriveSearchQuery } = require('../src/services/agentPlanner');
const { executeTask } = require('../src/services/agentExecutor');
const tasks = require('../src/services/agentTasks');

const TEST6 = 'Search the latest React interview questions, find the best resources, and give me a summary';

// The exact plan shape the model returned on the Mac: a web_search
// step with no query at all.
const MAC_PLAN = {
  kind: 'web_research',
  steps: [
    { tool: 'web_search', args: {}, purpose: 'Find recent React interview question resources' },
    { tool: 'summarize_results', args: {}, purpose: 'Summarize the best resources and key questions' },
  ],
  needsApproval: false,
  approvalDescription: '',
};

// --- deriveSearchQuery ---

test('deriveSearchQuery: test-6 instruction becomes the topic', () => {
  assert.equal(deriveSearchQuery(TEST6), 'React interview questions');
});

test('deriveSearchQuery: news keeps "latest"', () => {
  assert.equal(deriveSearchQuery('Search the latest news about React'), 'the latest news about React');
});

// --- repairPlan (unit) ---

test('repair: web_search missing query is filled from the instruction', () => {
  const repaired = repairPlan(MAC_PLAN, TEST6);
  assert.ok(repaired);
  assert.equal(repaired.steps[0].tool, 'web_search');
  assert.equal(repaired.steps[0].args.query, 'React interview questions');
  assert.equal(repaired.steps[1].tool, 'summarize_results');
});

test('repair: blank and null query args are treated as missing', () => {
  const blank = repairPlan({ kind: 'web_research', steps: [{ tool: 'web_search', args: { query: '   ' }, purpose: 'x' }] }, TEST6);
  assert.equal(blank.steps[0].args.query, 'React interview questions');
  const nulled = repairPlan({ kind: 'web_research', steps: [{ tool: 'web_search', args: null, purpose: 'x' }] }, TEST6);
  assert.equal(nulled.steps[0].args.query, 'React interview questions');
});

test('repair: browser_search missing query is filled the same way', () => {
  const repaired = repairPlan(
    { kind: 'web_research', steps: [{ tool: 'browser_search', args: {}, purpose: 'x' }] },
    'Find the best React hooks tutorials',
  );
  assert.ok(repaired);
  assert.equal(repaired.steps[0].args.query, 'the best React hooks tutorials');
});

test('repair: browser_open missing url is filled from the instruction', () => {
  const repaired = repairPlan(
    { kind: 'open_page', steps: [{ tool: 'browser_open', args: {}, purpose: 'x' }] },
    'Open https://example.com and summarize it',
  );
  assert.ok(repaired);
  assert.equal(repaired.steps[0].args.url, 'https://example.com');
});

test('repair: browser_extract reuses a url opened by an earlier step', () => {
  const repaired = repairPlan(
    {
      kind: 'open_page',
      steps: [
        { tool: 'browser_open', args: { url: 'https://example.com' }, purpose: 'open' },
        { tool: 'browser_extract', args: {}, purpose: 'extract' },
      ],
    },
    'Open https://example.com and extract it',
  );
  assert.ok(repaired);
  assert.equal(repaired.steps[1].args.url, 'https://example.com');
});

test('repair: browser_open with no url anywhere is unrepairable', () => {
  const repaired = repairPlan(
    { kind: 'open_page', steps: [{ tool: 'browser_open', args: {}, purpose: 'x' }] },
    'Open the React docs and summarize them',
  );
  assert.equal(repaired, null);
});

test('repair: summarize_results with no source step is unrepairable', () => {
  const repaired = repairPlan(
    { kind: 'web_research', steps: [{ tool: 'summarize_results', args: {}, purpose: 'x' }] },
    TEST6,
  );
  assert.equal(repaired, null);
});

test('repair: a valid plan passes through unchanged', () => {
  const plan = {
    kind: 'web_research',
    steps: [
      { tool: 'web_search', args: { query: 'React hooks' }, purpose: 'search' },
      { tool: 'summarize_results', args: {}, purpose: 'summarize' },
    ],
    needsApproval: false,
    approvalDescription: '',
  };
  assert.deepEqual(repairPlan(plan, TEST6), plan);
});

test('repair: prepare_message needs no args and passes through', () => {
  // A genuine draft-only request ("Prepare a note", no send verb)
  // is not a WhatsApp send intent, so a prepare-only plan for it
  // passes through. A prepare-only plan for a SEND ("Prepare a
  // message for Raushan" — a named recipient + "message" is a send
  // intent) is rejected instead; see the email.test.js guard test.
  const repaired = repairPlan(
    { kind: 'prepare_message', steps: [{ tool: 'prepare_message', args: {}, purpose: 'draft' }] },
    'Prepare a note for Raushan',
  );
  assert.ok(repaired);
  assert.equal(repaired.steps[0].tool, 'prepare_message');
});

// --- planTask with a stubbed Groq planner ---

test('planTask: the Mac plan (missing query) is repaired, stays Groq', async () => {
  groqPlanJson = JSON.stringify(MAC_PLAN);
  const plan = await planTask(TEST6);
  assert.equal(plan.planner, 'groq');
  assert.equal(plan.steps[0].tool, 'web_search');
  assert.equal(plan.steps[0].args.query, 'React interview questions');
});

test('planTask: an unrepairable Groq plan falls back to the rules plan', async () => {
  groqPlanJson = JSON.stringify({
    kind: 'open_page',
    steps: [{ tool: 'browser_open', args: {}, purpose: 'open' }],
    needsApproval: false,
    approvalDescription: '',
  });
  const plan = await planTask('Open the React docs and summarize them');
  assert.equal(plan.planner, 'rules');
});

test('planTask: a valid Groq plan is used as-is', async () => {
  groqPlanJson = JSON.stringify({
    kind: 'web_research',
    steps: [
      { tool: 'web_search', args: { query: 'React hooks' }, purpose: 'search' },
      { tool: 'summarize_results', args: {}, purpose: 'summarize' },
    ],
    needsApproval: false,
    approvalDescription: '',
  });
  const plan = await planTask('Search React hooks and summarize');
  assert.equal(plan.planner, 'groq');
  assert.equal(plan.steps[0].args.query, 'React hooks');
});

// --- Executor: a repaired plan never fails with a missing-arg error ---

test('executor: the Mac plan runs to completion, no "needs a query" error', async () => {
  groqPlanJson = JSON.stringify(MAC_PLAN);
  capturedSearchQuery = null;
  const task = tasks.createTask(TEST6);
  const done = await executeTask(task.id);
  assert.equal(done.status, 'completed');
  assert.equal(capturedSearchQuery, 'React interview questions');
  assert.ok(done.summary && done.summary.includes('Stub summary'));
  assert.ok(!/needs a "?query"?/.test(done.errorMessage || ''));
});
