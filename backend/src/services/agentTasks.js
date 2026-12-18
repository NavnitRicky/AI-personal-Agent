// Agent task store (Stage 4).
//
// Source of truth for live status: an in-memory registry, so tasks
// keep working even when Supabase is down. Every transition is also
// persisted to the Supabase `agent_tasks` table (best-effort — a
// database failure never breaks a running task; it is recorded on
// the task instead).
//
// Phase 3 account isolation: every task carries userId (the account)
// and supabaseOwnerId (the owner id its row is stored under — the
// first account inherited the legacy owner id). Controller-facing
// lookups take userId and return null for another account's task
// (404, no existence leak). Internal executor lookups stay unscoped
// because the executor only ever runs a task the controller already
// authorised. Tasks created without a user (legacy/internal/tests)
// keep the legacy owner.
//
// Statuses: pending → planning → running → completed | failed |
// cancelled, with awaiting_approval as a pause before any
// consequential step. Tasks run one at a time (serial queue) so the
// browser — and the machine — is never overloaded.
//
// Approval: approveTask / rejectTask only act on a task that is
// actually awaiting_approval. The executor checks the approval
// before running a gated step, never after.
const crypto = require('crypto');
const { getSupabase, isSupabaseConfigured, OWNER_ID } = require('../config/supabase');

const STATUSES = ['pending', 'planning', 'awaiting_approval', 'running', 'completed', 'failed', 'cancelled'];

const tasks = new Map();

// Serial queue: agent tasks execute one at a time.
let queue = Promise.resolve();
function enqueue(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

function newId() {
  return typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso() {
  return new Date().toISOString();
}

function publicTask(task) {
  if (!task) return null;
  const { supabaseOwnerId, ...copy } = task;
  return copy;
}

function ownedBy(task, userId) {
  if (!task) return false;
  if (!userId) return true; // internal/legacy caller
  return task.userId === userId;
}

// --- Supabase persistence (best-effort) ---
async function persist(task) {
  if (!isSupabaseConfigured()) return;
  try {
    const db = getSupabase();
    const row = {
      id: task.id,
      user_id: task.supabaseOwnerId || OWNER_ID,
      instruction: task.instruction,
      execution_plan: task.plan || null,
      status: task.status,
      current_step: task.currentStep || null,
      tool_name: task.currentTool || null,
      // The readable result lives here too, not only on the live
      // task object: summary/sources used to be separate fields that
      // were never written to the row, so a backend restart lost
      // them even though the history row survived (audit issue 4).
      // loadFromSupabase already reads them back from here. Rows
      // written the old way simply have no summary/sources keys and
      // still load fine (summary null, sources []).
      tool_results: {
        ...(task.toolResults || {}),
        ...(task.summary ? { summary: task.summary } : {}),
        ...(task.sources && task.sources.length ? { sources: task.sources } : {}),
      },
      approval_required: Boolean(task.approvalRequired),
      approved_at: task.approvedAt || null,
      error_message: task.errorMessage || null,
      created_at: task.createdAt,
      updated_at: task.updatedAt,
      completed_at: task.completedAt || null,
    };
    const { error } = await db.from('agent_tasks').upsert(row, { onConflict: 'id' });
    if (error) throw new Error(error.message);
  } catch (err) {
    // Persistence must never break a task. Record it on the task so
    // the user can see history is local-only right now.
    task.persistError = `Could not save to Supabase: ${err.message}`;
  }
}

function createTask(instruction, { userId = null, supabaseOwnerId = null } = {}) {
  const task = {
    id: newId(),
    userId,
    supabaseOwnerId: supabaseOwnerId || OWNER_ID,
    instruction: (instruction || '').trim(),
    plan: null,
    status: 'pending',
    currentStep: null,
    currentTool: null,
    stepIndex: 0,
    totalSteps: 0,
    steps: [],
    toolResults: null,
    summary: null,
    sources: [],
    approvalRequired: false,
    approvalDescription: '',
    approvedAt: null,
    errorMessage: null,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    completedAt: null,
  };
  tasks.set(task.id, task);
  persist(task);
  return publicTask(task);
}

function getTask(id, userId) {
  const task = tasks.get(id) || null;
  return ownedBy(task, userId) ? publicTask(task) : null;
}

function listTasks(limit = 20, userId) {
  return [...tasks.values()]
    .filter((t) => ownedBy(t, userId))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, limit)
    .map(publicTask);
}

// Load recent tasks from Supabase into memory (used at startup so
// history survives a backend restart). Best-effort.
async function loadFromSupabase(limit = 20) {
  if (!isSupabaseConfigured()) return 0;
  try {
    const db = getSupabase();
    // Load every account's tasks (plus the legacy owner rows, which
    // belong to the first account). Each row is mapped back to its
    // account so listings stay isolated after a restart.
    let ownerIds = [OWNER_ID];
    try {
      const store = require('./authStore');
      ownerIds = [...new Set([OWNER_ID, ...store.listUserOwners().map((u) => u.supabaseOwnerId).filter(Boolean)])];
    } catch { /* legacy owner only */ }
    const rows = [];
    for (const ownerId of ownerIds) {
      const { data, error } = await db
        .from('agent_tasks')
        .select('*')
        .eq('user_id', ownerId)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (error) throw new Error(error.message);
      rows.push(...(data || []));
    }
    let loaded = 0;
    for (const row of rows) {
      if (tasks.has(row.id)) continue;
      // A task that was running or planning when the backend stopped
      // can never finish — mark it failed so history is honest. But
      // a task waiting for approval was PAUSED, not running: its plan
      // and draft are persisted, and approving re-validates and
      // re-resolves before sending, so it survives the restart and
      // the user can still approve or reject it.
      const status = row.status === 'running' || row.status === 'planning'
        ? 'failed'
        : row.status;
      let rowUserId = null;
      try {
        const store = require('./authStore');
        const owner = store.findUserBySupabaseOwnerId(row.user_id)
          || (row.user_id === OWNER_ID ? store.firstUser() : null);
        rowUserId = owner ? owner.id : null;
      } catch { /* unassigned legacy task */ }
      tasks.set(row.id, {
        id: row.id,
        userId: rowUserId,
        supabaseOwnerId: row.user_id,
        instruction: row.instruction,
        plan: row.execution_plan,
        status,
        currentStep: row.current_step,
        currentTool: row.tool_name,
        stepIndex: 0,
        totalSteps: Array.isArray(row.execution_plan?.steps) ? row.execution_plan.steps.length : 0,
        steps: [],
        toolResults: row.tool_results,
        summary: row.tool_results?.summary || null,
        sources: row.tool_results?.sources || [],
        approvalRequired: Boolean(row.approval_required),
        approvalDescription: row.execution_plan?.approvalDescription || '',
        approvedAt: row.approved_at,
        errorMessage: status === 'failed' && !row.error_message ? 'Backend restarted while this task was running.' : row.error_message,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        completedAt: row.completed_at,
      });
      loaded += 1;
    }
    return loaded;
  } catch {
    return 0;
  }
}

function updateTask(id, patch) {
  const task = tasks.get(id);
  if (!task) return null;
  Object.assign(task, patch, { updatedAt: nowIso() });
  if (['completed', 'failed', 'cancelled'].includes(task.status) && !task.completedAt) {
    task.completedAt = nowIso();
  }
  persist(task);
  return publicTask(task);
}

// A task may only be cancelled while it is still active. Returns the
// updated task, or null when it cannot be cancelled.
function cancelTask(id, userId) {
  const task = tasks.get(id);
  if (!ownedBy(task, userId)) return null;
  if (!['pending', 'planning', 'awaiting_approval', 'running'].includes(task.status)) return publicTask(task);
  task.cancelRequested = true;
  return updateTask(id, { status: 'cancelled', errorMessage: 'Cancelled by the user.' });
}

function approveTask(id, userId) {
  const task = tasks.get(id);
  if (!ownedBy(task, userId) || task.status !== 'awaiting_approval') return null;
  return updateTask(id, { status: 'running', approvedAt: nowIso(), approvalRequired: false });
}

// Edit the draft of a task that is waiting for approval (the
// approval card's Edit action). The recipient/message on the card,
// the draft, and the send step's args are updated together — they
// must never disagree about what would be sent. The previous
// contact resolution is cleared: the edited recipient has to be
// re-resolved before approval, so the user always approves the
// edited version, never the pre-edit one. Returns the updated task,
// or null when the task is not awaiting approval.
function updateTaskDraft(id, { recipient, message, subject, cc, bcc }, userId) {
  const task = tasks.get(id);
  if (!ownedBy(task, userId) || task.status !== 'awaiting_approval') return null;
  const cleanRecipient = typeof recipient === 'string' ? recipient.trim() : '';
  const cleanMessage = typeof message === 'string' ? message.trim() : '';
  if (!cleanRecipient || !cleanMessage) return 'invalid';
  const hasEmailStep = (task.plan?.steps || []).some((s) => s.tool === 'send_email');
  // A subject is only meaningful for email tasks. When the caller
  // supplies one it must be non-empty; when omitted, the existing
  // subject is kept.
  const subjectSupplied = subject !== undefined;
  const cleanSubject = typeof subject === 'string' ? subject.trim() : '';
  if (hasEmailStep && subjectSupplied && !cleanSubject) return 'invalid';
  const toolResults = { ...(task.toolResults || {}) };
  toolResults.prepare_message = {
    ...(toolResults.prepare_message || {}),
    draft: cleanMessage,
    recipient: cleanRecipient,
    ...(cleanSubject ? { subject: cleanSubject } : {}),
    ...(cc !== undefined ? { cc: typeof cc === 'string' ? cc.trim() : '' } : {}),
    ...(bcc !== undefined ? { bcc: typeof bcc === 'string' ? bcc.trim() : '' } : {}),
  };
  delete toolResults.whatsapp_contact;
  delete toolResults.email_contact;
  const syncSteps = (list) =>
    (list || []).map((s) => {
      if (s.tool === 'send_whatsapp') {
        return { ...s, args: { ...(s.args || {}), recipient: cleanRecipient, message: cleanMessage } };
      }
      if (s.tool === 'send_email') {
        return {
          ...s,
          args: { ...(s.args || {}), recipient: cleanRecipient, message: cleanMessage, ...(cleanSubject ? { subject: cleanSubject } : {}), ...(cc !== undefined ? { cc: typeof cc === 'string' ? cc.trim() : '' } : {}), ...(bcc !== undefined ? { bcc: typeof bcc === 'string' ? bcc.trim() : '' } : {}) },
        };
      }
      return s;
    });
  const plan = task.plan ? { ...task.plan, steps: syncSteps(task.plan.steps) } : task.plan;
  return updateTask(id, { toolResults, steps: syncSteps(task.steps), plan });
}

function rejectTask(id, userId) {
  const task = tasks.get(id);
  if (!ownedBy(task, userId) || task.status !== 'awaiting_approval') return null;
  return updateTask(id, { status: 'cancelled', errorMessage: 'Rejected by the user — the action was not performed.' });
}

// First-account claim: in-memory tasks with no account (restored
// from the legacy owner before registration, or created pre-auth)
// become the first account's. Returns how many were claimed.
function claimLegacyTasks(user) {
  let claimed = 0;
  for (const task of tasks.values()) {
    if (!task.userId) {
      task.userId = user.id;
      task.supabaseOwnerId = user.supabaseOwnerId || task.supabaseOwnerId;
      claimed += 1;
    }
  }
  return claimed;
}

module.exports = {
  STATUSES,
  claimLegacyTasks,
  createTask,
  getTask,
  listTasks,
  loadFromSupabase,
  updateTask,
  cancelTask,
  approveTask,
  rejectTask,
  updateTaskDraft,
  enqueue,
};
