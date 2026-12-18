// Stage 4 live test — run with: node tests/agent-live-test.js
// (from backend/, with the backend server running on localhost:5001
// and network access). Exercises the REAL agent end to end: real
// browser search, real page opens, the approval flow, and the plain
// answer path. No mocks. Prints PASS/FAIL per scenario and exits
// non-zero when anything fails.
// NOTE: without GROQ_API_KEY the planner uses its rule fallback and
// summaries use the structured fallback — still real results, marked
// degraded. With a Groq key, the AI planner and AI summaries run.
const API = process.env.AGENT_TEST_API || 'http://localhost:5001';
// Phase 3: the API requires an account. Set AGENT_TEST_EMAIL /
// AGENT_TEST_PASSWORD for an existing account, or the script
// registers a throwaway one (only sensible against a test backend).
let authToken = process.env.AGENT_TEST_TOKEN || '';
async function ensureAuth() {
  if (authToken) return;
  const email = process.env.AGENT_TEST_EMAIL || 'agent-live-test@example.com';
  const password = process.env.AGENT_TEST_PASSWORD || 'agent-live-test-1';
  for (const path of ['/api/auth/login', '/api/auth/register']) {
    const res = await fetch(`${API}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, name: 'Agent Live Test' }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.token) { authToken = data.token; return; }
  }
  throw new Error('Could not sign in for the live test — set AGENT_TEST_EMAIL/AGENT_TEST_PASSWORD.');
}

async function post(path, body) {
  await ensureAuth();
  const res = await fetch(`${API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authToken}` },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${data.message || 'failed'}`);
  return data;
}

async function get(path) {
  await ensureAuth();
  const res = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${authToken}` } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${data.message || 'failed'}`);
  return data;
}

async function waitForTask(id, timeoutMs = 240000) {
  const start = Date.now();
  for (;;) {
    const { task } = await get(`/api/agent/tasks/${id}`);
    if (['completed', 'failed', 'cancelled'].includes(task.status)) return task;
    if (Date.now() - start > timeoutMs) throw new Error(`task ${id} did not finish in ${Math.round(timeoutMs / 1000)}s (last: ${task.status} / ${task.currentStep})`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

(async () => {
  // 1. Acceptance criteria: search React interview questions + summary.
  const { task: t1 } = await post('/api/agent/execute', {
    instruction: 'Search the latest React interview questions, find the best resources, and give me a summary.',
  });
  const done1 = await waitForTask(t1.id);
  check('acceptance: web research task completes', done1.status === 'completed', done1.status);
  check('acceptance: summary present', Boolean(done1.summary && done1.summary.length > 100), `${(done1.summary || '').length} chars`);
  check('acceptance: sources present', Array.isArray(done1.sources) && done1.sources.length > 0, `${(done1.sources || []).length} sources`);
  check('acceptance: plan ran search + summary steps', (done1.steps || []).some((s) => s.tool === 'web_search' || s.tool === 'browser_search'));

  // 2. Open a website and extract it.
  const { task: t2 } = await post('/api/agent/execute', { instruction: 'Open https://example.com and tell me what it says' });
  const done2 = await waitForTask(t2.id);
  check('open website task completes', done2.status === 'completed', done2.status);
  check('open website: result mentions Example Domain', /Example Domain/i.test(done2.summary || ''), (done2.summary || '').slice(0, 80));

  // 3. Plain question still works through the agent (no tools).
  // Without GROQ_API_KEY (this VM) it fails honestly with the key
  // error — exactly like the normal chat path would. With a key it
  // completes. Either is the correct behaviour for the environment.
  const { task: t3 } = await post('/api/agent/execute', { instruction: 'What is the capital of France?' });
  const done3 = await waitForTask(t3.id, 60000);
  const noKey = /GROQ_API_KEY is not set/.test(done3.errorMessage || '');
  check('plain question answered (no tools needed)', done3.status === 'completed' || (done3.status === 'failed' && noKey), `${done3.status}${noKey ? ' (no Groq key here)' : ''}`);

  // 4. Sensitive action requires approval, then completes honestly.
  const { task: t4 } = await post('/api/agent/execute', { instruction: 'Prepare a message for Raushan and send it to him on WhatsApp' });
  // Wait until it pauses for approval (poll the task directly).
  let awaiting = null;
  for (let i = 0; i < 60; i++) {
    const { task } = await get(`/api/agent/tasks/${t4.id}`);
    if (task.status === 'awaiting_approval') { awaiting = task; break; }
    if (['completed', 'failed', 'cancelled'].includes(task.status)) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  check('sensitive action pauses for approval', Boolean(awaiting), awaiting ? awaiting.status : 'never paused');
  if (awaiting) {
    const approved = await post(`/api/agent/tasks/${t4.id}/approve`, {});
    check('approved task finishes', approved.task.status === 'completed', approved.task.status);
    check('approved task is honest (nothing sent)', /not connected|nothing was sent/i.test(approved.task.summary || ''), (approved.task.summary || '').slice(0, 100));
  }

  // 5. Rejecting an approval cancels the task and performs nothing.
  const { task: t5 } = await post('/api/agent/execute', { instruction: 'Send an email to the team saying the meeting moved to 3 PM' });
  let awaiting5 = null;
  for (let i = 0; i < 60; i++) {
    const { task } = await get(`/api/agent/tasks/${t5.id}`);
    if (task.status === 'awaiting_approval') { awaiting5 = task; break; }
    if (['completed', 'failed', 'cancelled'].includes(task.status)) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  check('second sensitive action pauses for approval', Boolean(awaiting5), awaiting5 ? awaiting5.status : 'never paused');
  if (awaiting5) {
    const rejected = await post(`/api/agent/tasks/${t5.id}/reject`, {});
    check('rejected task is cancelled', rejected.task.status === 'cancelled', rejected.task.status);
  }

  // 6. Task history survives (list endpoint).
  const { tasks: history } = await get('/api/agent/tasks?limit=10');
  check('task history lists the runs', Array.isArray(history) && history.length >= 5, `${(history || []).length} tasks`);

  // 7. A bad URL fails honestly instead of pretending to work.
  const { task: t7 } = await post('/api/agent/execute', { instruction: 'Open http://localhost:5001/api/health and summarize it' });
  const done7 = await waitForTask(t7.id, 120000);
  check('blocked local URL fails honestly', done7.status === 'failed', done7.status);

  // 8. Cancelling a running task stops it and reports cancelled.
  const { task: t8 } = await post('/api/agent/execute', {
    instruction: 'Search for the best Node.js testing libraries, open the top pages and give me a summary.',
  });
  await new Promise((r) => setTimeout(r, 5000)); // let it start working
  const cancelled = await post(`/api/agent/tasks/${t8.id}/cancel`, {});
  check('cancel returns the task as cancelled', cancelled.task.status === 'cancelled', cancelled.task.status);
  const done8 = await waitForTask(t8.id, 180000);
  check('cancelled task stays cancelled', done8.status === 'cancelled', done8.status);

  // 9. Approve/reject on a task that is NOT awaiting approval are
  // refused (409) instead of changing anything.
  const approveWrong = await fetch(`${API}/api/agent/tasks/${t8.id}/approve`, { method: 'POST' });
  check('approve on a cancelled task is refused', approveWrong.status === 409, `HTTP ${approveWrong.status}`);
  const rejectWrong = await fetch(`${API}/api/agent/tasks/${done1.id}/reject`, { method: 'POST' });
  check('reject on a completed task is refused', rejectWrong.status === 409, `HTTP ${rejectWrong.status}`);
  const cancelDone = await post(`/api/agent/tasks/${done1.id}/cancel`, {});
  check('cancel on a completed task is a no-op', cancelDone.task.status === 'completed', cancelDone.task.status);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} live checks passed.`);
  if (failed.length) {
    console.log('Failed:', failed.map((f) => f.name).join('; '));
    process.exit(1);
  }
})().catch((err) => {
  console.error('LIVE TEST ERROR:', err.message);
  process.exit(1);
});
