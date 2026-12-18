// Agent API controller (Stage 4).
//
// POST   /api/agent/execute            — start a task from an instruction
// GET    /api/agent/tasks              — recent task history
// GET    /api/agent/tasks/:id          — one task (poll this for progress)
// POST   /api/agent/tasks/:id/cancel  — cancel an active task
// POST   /api/agent/tasks/:id/approve — approve a task awaiting approval
// POST   /api/agent/tasks/:id/reject  — reject a task awaiting approval
// PATCH  /api/agent/tasks/:id/draft   — edit the recipient/message of a task awaiting approval
//                                       (re-resolves the contact; the edited version is what gets approved)
//
// Tasks run asynchronously: execute returns immediately (202) with
// the created task, and the frontend polls GET /tasks/:id until the
// task reaches completed / failed / cancelled. Phase 3: every task
// belongs to the signed-in account; another account's task id is a
// 404 here, exactly like a task that does not exist.
const tasks = require('../services/agentTasks');
const { executeTask, finishApprovedTask, refreshContactResolution } = require('../services/agentExecutor');

const MAX_INSTRUCTION_CHARS = 2000;

// Tiny rate limit for task creation: at most 10 tasks per rolling
// minute, and at most 5 tasks active (pending/planning/running/
// awaiting_approval) at once. The browser is a shared, heavy
// resource — this keeps one user from queueing up dozens of searches.
//
// Reviewed 2026-12-08: these limits are deliberately NOT tightened.
// This is a single-user app on one machine (and the backend now binds
// to loopback only), so 10/min + 5 active is ample headroom for
// legitimate use — a user re-running a research task a few times
// never hits them — while still bounding a runaway loop or a stuck
// UI that retries. The timestamps array is pruned on every call, so
// it cannot grow without bound. Other endpoints (chat, memory) have
// no rate limit: the loopback bind is the protection there, and the
// Groq provider's own free-tier limits apply upstream.
const EXECUTE_WINDOW_MS = 60000;
const EXECUTE_MAX_PER_WINDOW = 10;
const MAX_ACTIVE_TASKS = 5;
const executeTimestampsByUser = new Map();

function rateLimited(userId) {
  const now = Date.now();
  const stamps = (executeTimestampsByUser.get(userId) || []).filter((t) => t > now - EXECUTE_WINDOW_MS);
  if (stamps.length >= EXECUTE_MAX_PER_WINDOW) {
    executeTimestampsByUser.set(userId, stamps);
    return true;
  }
  stamps.push(now);
  executeTimestampsByUser.set(userId, stamps);
  return false;
}

function activeCount(userId) {
  return tasks.listTasks(100, userId).filter((t) => ['pending', 'planning', 'awaiting_approval', 'running'].includes(t.status)).length;
}

async function execute(req, res, next) {
  try {
    const { instruction } = req.body || {};
    if (!instruction || typeof instruction !== 'string' || !instruction.trim()) {
      return res.status(400).json({ success: false, message: 'An instruction is required.' });
    }
    if (instruction.length > MAX_INSTRUCTION_CHARS) {
      return res.status(400).json({ success: false, message: `Instruction is too long (max ${MAX_INSTRUCTION_CHARS} characters).` });
    }
    if (rateLimited(req.user.id)) {
      return res.status(429).json({ success: false, message: 'Too many agent tasks right now — wait a minute and try again.' });
    }
    if (activeCount(req.user.id) >= MAX_ACTIVE_TASKS) {
      return res.status(429).json({ success: false, message: 'Too many agent tasks are already running — wait for one to finish.' });
    }
    const task = tasks.createTask(instruction.trim(), { userId: req.user.id, supabaseOwnerId: req.user.supabaseOwnerId });
    // Fire and forget: the task runs on the serial queue and the
    // frontend polls for its status. Errors are recorded on the task.
    executeTask(task.id).catch(() => {});
    res.status(202).json({ success: true, task });
  } catch (err) {
    next(err);
  }
}

function list(req, res) {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
  res.json({ success: true, tasks: tasks.listTasks(limit, req.user.id) });
}

function getOne(req, res) {
  const task = tasks.getTask(req.params.id, req.user.id);
  if (!task) return res.status(404).json({ success: false, message: 'Task not found.' });
  res.json({ success: true, task });
}

function cancel(req, res) {
  const task = tasks.cancelTask(req.params.id, req.user.id);
  if (!task) return res.status(404).json({ success: false, message: 'Task not found.' });
  res.json({ success: true, task });
}

async function approve(req, res, next) {
  try {
    if (!tasks.getTask(req.params.id, req.user.id)) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }
    const task = tasks.approveTask(req.params.id, req.user.id);
    if (!task) {
      return res.status(409).json({ success: false, message: 'This task is not waiting for approval.' });
    }
    const finished = await finishApprovedTask(req.params.id);
    res.json({ success: true, task: finished || task });
  } catch (err) {
    next(err);
  }
}

function reject(req, res) {
  if (!tasks.getTask(req.params.id, req.user.id)) {
    return res.status(404).json({ success: false, message: 'Task not found.' });
  }
  const task = tasks.rejectTask(req.params.id, req.user.id);
  if (!task) {
    return res.status(409).json({ success: false, message: 'This task is not waiting for approval.' });
  }
  res.json({ success: true, task });
}

async function updateDraft(req, res, next) {
  try {
    const { recipient, message, subject, cc, bcc } = req.body || {};
    if (!tasks.getTask(req.params.id, req.user.id)) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }
    const updated = tasks.updateTaskDraft(req.params.id, { recipient, message, subject, cc, bcc }, req.user.id);
    if (updated === 'invalid') {
      return res.status(400).json({ success: false, message: 'A recipient and a message are required (and a subject for email).' });
    }
    if (!updated) {
      return res.status(409).json({ success: false, message: 'This task is not waiting for approval, so its draft cannot be edited.' });
    }
    // Re-resolve the edited recipient now, so the card shows the
    // fresh number (or the problem) before the user approves the
    // edited version. A resolution failure leaves the edited draft
    // in place with an 'uncertain' contact — approval re-checks it.
    const fresh = await refreshContactResolution(req.params.id);
    res.json({ success: true, task: fresh || updated });
  } catch (err) {
    next(err);
  }
}

// Phase 8 error recovery: retry a failed/cancelled task as a NEW
// task with the same instruction. A fresh task means fresh
// planning, fresh binding and a fresh approval for any
// consequential step — an old approval is never reused. A send
// whose outcome was uncertain is refused: retrying could duplicate
// a message that was actually delivered.
async function retry(req, res, next) {
  try {
    const original = tasks.getTask(req.params.id, req.user.id);
    if (!original) return res.status(404).json({ success: false, message: 'Task not found.' });
    if (!['failed', 'cancelled'].includes(original.status)) {
      return res.status(409).json({ success: false, message: 'Only a failed or cancelled task can be retried.' });
    }
    if (original.recovery?.uncertain) {
      return res.status(409).json({
        success: false,
        message: 'This send may already have been delivered, so it cannot be retried automatically. Check delivery first, then send a new request if needed.',
      });
    }
    if (rateLimited(req.user.id)) {
      return res.status(429).json({ success: false, message: 'Too many agent tasks right now — wait a minute and try again.' });
    }
    if (activeCount(req.user.id) >= MAX_ACTIVE_TASKS) {
      return res.status(429).json({ success: false, message: 'Too many agent tasks are already running — wait for one to finish.' });
    }
    const task = tasks.createTask(original.instruction, { userId: req.user.id, supabaseOwnerId: req.user.supabaseOwnerId });
    tasks.updateTask(task.id, { retryOf: original.id });
    executeTask(task.id).catch(() => {});
    res.status(202).json({ success: true, task: tasks.getTask(task.id, req.user.id) });
  } catch (err) {
    next(err);
  }
}

module.exports = { execute, list, getOne, cancel, approve, reject, updateDraft, retry };
