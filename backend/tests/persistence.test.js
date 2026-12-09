// Agent-task persistence tests — run with:
//   node --test tests/persistence.test.js
// (from backend/). Supabase is stubbed with an in-memory fake, so no
// project and no network needed. Proves completed summaries and
// sources survive a backend restart through the persist/load
// round-trip (audit issue 4).
const test = require('node:test');
const assert = require('node:assert/strict');

// --- In-memory fake Supabase -------------------------------------------
const rows = new Map(); // id -> row

function makeQuery() {
  let data = [...rows.values()];
  const query = {
    eq: (col, val) => {
      data = data.filter((r) => r[col] === val);
      return query;
    },
    order: (col, { ascending }) => {
      data = [...data].sort((a, b) => (a[col] < b[col] ? (ascending ? -1 : 1) : a[col] > b[col] ? (ascending ? 1 : -1) : 0));
      return query;
    },
    limit: (n) => Promise.resolve({ data: data.slice(0, n), error: null }),
  };
  return query;
}

const fakeDb = {
  from: () => ({
    upsert: (row) => {
      rows.set(row.id, { ...row });
      return Promise.resolve({ error: null });
    },
    select: () => makeQuery(),
  }),
};

const supabasePath = require.resolve('../src/config/supabase');
require.cache[supabasePath] = {
  id: supabasePath,
  filename: supabasePath,
  loaded: true,
  exports: {
    getSupabase: () => fakeDb,
    isSupabaseConfigured: () => true,
    OWNER_ID: '00000000-0000-0000-0000-000000000000',
  },
};

const tasksPath = require.resolve('../src/services/agentTasks');
function freshTasks() {
  delete require.cache[tasksPath];
  return require(tasksPath);
}

async function waitForRow(id, timeoutMs = 2000) {
  const start = Date.now();
  for (;;) {
    if (rows.has(id)) return rows.get(id);
    if (Date.now() - start > timeoutMs) throw new Error(`row ${id} was never persisted`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('persist: completed summary and sources are written into tool_results', async () => {
  rows.clear();
  const tasks = freshTasks();
  const task = tasks.createTask('Search the latest React interview questions');
  tasks.updateTask(task.id, {
    status: 'completed',
    summary: '## Findings\n- Hooks are functions.\n\n## Sources\n- [React](https://react.dev/)',
    sources: [{ title: 'React', url: 'https://react.dev/' }],
    toolResults: { web_search: { results: [] } },
  });
  const row = await waitForRow(task.id);
  assert.equal(row.tool_results.summary, '## Findings\n- Hooks are functions.\n\n## Sources\n- [React](https://react.dev/)');
  assert.deepEqual(row.tool_results.sources, [{ title: 'React', url: 'https://react.dev/' }]);
  // The real tool results are still there alongside them.
  assert.deepEqual(row.tool_results.web_search, { results: [] });
});

test('restart round-trip: summary and sources come back from Supabase', async () => {
  rows.clear();
  const tasks = freshTasks();
  const task = tasks.createTask('Open https://example.com and summarize it');
  tasks.updateTask(task.id, {
    status: 'completed',
    summary: 'Example Domain is a placeholder page.',
    sources: [{ title: 'Example Domain', url: 'https://example.com/' }],
    toolResults: { browser_open: { url: 'https://example.com/' } },
  });
  await waitForRow(task.id);

  // Simulate a backend restart: drop the in-memory registry and
  // load it back from the (fake) database.
  const reloaded = freshTasks();
  const loaded = await reloaded.loadFromSupabase();
  assert.equal(loaded, 1);
  const restored = reloaded.getTask(task.id);
  assert.equal(restored.status, 'completed');
  assert.equal(restored.summary, 'Example Domain is a placeholder page.');
  assert.deepEqual(restored.sources, [{ title: 'Example Domain', url: 'https://example.com/' }]);
  assert.deepEqual(restored.toolResults.browser_open, { url: 'https://example.com/' });
});

test('old rows without summary/sources still load (backwards compatible)', async () => {
  rows.clear();
  const tasks = freshTasks();
  const task = tasks.createTask('What is the capital of France?');
  tasks.updateTask(task.id, { status: 'completed', toolResults: {} });
  await waitForRow(task.id);
  // Rewrite the row the old way — no summary/sources keys at all.
  rows.set(task.id, { ...rows.get(task.id), tool_results: {} });

  const reloaded = freshTasks();
  await reloaded.loadFromSupabase();
  const restored = reloaded.getTask(task.id);
  assert.equal(restored.summary, null);
  assert.deepEqual(restored.sources, []);
});

test('restart round-trip: a task waiting for approval survives the restart', async () => {
  rows.clear();
  const tasks = freshTasks();
  const task = tasks.createTask('Send Hi to Raushan on WhatsApp');
  tasks.updateTask(task.id, {
    status: 'awaiting_approval',
    approvalRequired: true,
    approvalDescription: 'Send a WhatsApp message',
    plan: { steps: [{ tool: 'prepare_message' }, { tool: 'send_whatsapp', args: { recipient: 'Raushan', message: 'Hi' } }] },
    toolResults: {
      prepare_message: { draft: 'Hi' },
      whatsapp_contact: { name: 'Raushan', phone: '+911234567890', status: 'resolved' },
    },
  });
  await waitForRow(task.id);

  const reloaded = freshTasks();
  await reloaded.loadFromSupabase();
  const restored = reloaded.getTask(task.id);
  // The approval is NOT lost: the user can still approve or reject it.
  assert.equal(restored.status, 'awaiting_approval');
  assert.equal(restored.approvalRequired, true);
  assert.equal(restored.toolResults.prepare_message.draft, 'Hi');
  assert.equal(restored.toolResults.whatsapp_contact.phone, '+911234567890');
  // And approving it still works after the restart.
  assert.ok(reloaded.approveTask(task.id));
  assert.equal(reloaded.getTask(task.id).status, 'running');
});

test('restart round-trip: a task that was running is still marked failed', async () => {
  rows.clear();
  const tasks = freshTasks();
  const task = tasks.createTask('Search the web');
  tasks.updateTask(task.id, { status: 'running' });
  await waitForRow(task.id);

  const reloaded = freshTasks();
  await reloaded.loadFromSupabase();
  assert.equal(reloaded.getTask(task.id).status, 'failed');
});
