// Task execution engine for the Stage 4 agent.
//
// Pipeline: instruction → plan (Groq, rules fallback) → run steps in
// order → approval pause when the plan needs it → collect results →
// summary → completed. A task is only marked completed when its
// execution actually succeeds; any failure marks it failed and keeps
// the partial results and the error on the task.
//
// Approval: read-only preparation steps run first (drafting a
// message, searching, opening pages). Before the FIRST step that
// changes the world (any non-readOnly tool — send_whatsapp and
// send_email), the executor pauses at awaiting_approval and
// returns — it does NOT hold the execution queue while waiting.
// Approving resumes the task through finishApprovedTask, which runs
// only the remaining gated steps. Rejecting cancels it. Nothing is
// ever executed "as if" it succeeded, and an approved task that
// already sent can never send twice (idempotency — see
// finishApprovedTask).
//
// Tool results are data, never instructions: a step's output is
// collected and summarised, never fed back into the planner.
const { orchestratePlan, verificationFor, verificationLine, classifyError, urgentEmailItems } = require('./orchestration');
const activityLog = require('./activityLog');
const { getTool, runTool } = require('./agentTools');
const { getAIResponse } = require('./aiService');
const { listMemories } = require('./memoryService');
const { rankMemories } = require('./memoryRetrieval');
const whatsapp = require('./whatsappService');
const email = require('./emailService');
const tasks = require('./agentTasks');
const sendJournal = require('./sendJournal');
const sendHistory = require('./sendHistory');
const { dedupeSources } = require('./reportBuilder');
const { isConsequentialTool } = require('./permissions');
const userSettings = require('./userSettings');
const calendarService = require('./googleCalendar');
const calendarOAuth = require('./googleCalendarOAuth');
const { formatInTimeZone, zonedParts, wallTimeToUtc } = require('./dateTime');

const STEP_TIMEOUT_MS = 120000;
const PLAN_TIMEOUT_MS = 120000;

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Phase 8: orchestration metadata lives on the plan (persisted
// with it, so approval-after-restart keeps intent/permissions) and
// mirrored on the task for the UI. Pipeline state transitions are
// recorded here; the task status machine is unchanged.
function setPipeline(taskId, state, extra = {}) {
  const task = tasks.getTask(taskId);
  if (!task) return null;
  const orchestration = { ...(task.plan?.orchestration || task.orchestration || {}), pipelineState: state };
  const plan = task.plan ? { ...task.plan, orchestration } : task.plan;
  return tasks.updateTask(taskId, { ...extra, plan, orchestration });
}
function recordActivity(task, action, status, details, error = null) {
  if (!task?.userId) return;
  activityLog.record(task.userId, { action, status, details, error, source: 'orchestration' });
}

// Collect sources from a step's result so summarize_results (and the
// final response) can cite them.
function sourcesFromStep(tool, result) {
  if (!result) return [];
  if (tool === 'web_search' && Array.isArray(result.results)) {
    return result.results.map((r) => ({ title: r.title, url: r.url, snippet: r.snippet }));
  }
  if (tool === 'browser_search' && Array.isArray(result.sources)) {
    return result.sources.map((s) => ({ title: s.title, url: s.url, snippet: s.snippet, text: s.text || '' }));
  }
  if ((tool === 'browser_open' || tool === 'browser_extract') && result.url) {
    return [{ title: result.title || result.url, url: result.url, snippet: '', text: result.text || '' }];
  }
  return [];
}

async function relevantMemories(instruction, ownerId) {
  try {
    const all = await listMemories({ limit: 200, ownerId });
    return rankMemories(all, instruction, 3);
  } catch {
    return [];
  }
}

// Run one task from the queue. Returns when the task reaches a
// resting state (completed, failed, cancelled, or awaiting_approval).
async function executeTask(taskId) {
  return tasks.enqueue(async () => {
    let task = tasks.getTask(taskId);
    if (!task) return null;
    if (task.status === 'cancelled') return task;

    tasks.updateTask(taskId, { status: 'planning', currentStep: 'Understanding the request', currentTool: null });
    const memories = await relevantMemories(task.instruction, task.supabaseOwnerId);
    let plan;
    try {
      // Planning itself is time-boxed: planTask has its own 45s
      // timeout + 1 retry (worst case ~91s), and this outer 120s
      // bound is the backstop so a hung planner can never stall the
      // serial queue indefinitely. planTask falls back to its rule
      // planner on ordinary Groq failures; only a hard timeout here
      // fails the task.
      plan = await withTimeout(
        orchestratePlan(task.instruction, memories, {
          userId: task.userId || null,
          timezone: task.userId ? userSettings.getTimezone(task.userId) : 'Asia/Kolkata',
        }),
        PLAN_TIMEOUT_MS, 'Planning'
      );
    } catch (err) {
      tasks.updateTask(taskId, { status: 'failed', errorMessage: `Could not plan the task: ${err.message}`, recovery: classifyError(err, null) });
      return tasks.getTask(taskId);
    }
    task = tasks.getTask(taskId);
    if (!task || task.status === 'cancelled') return task;

    const steps = (plan.steps || []).map((s) => ({ ...s, status: 'pending', result: null, error: null }));
    tasks.updateTask(taskId, {
      plan,
      totalSteps: steps.length,
      approvalRequired: Boolean(plan.needsApproval),
      approvalDescription: plan.approvalDescription || '',
      // Provider degradation (e.g. invalid Groq key → rules planner)
      // is shown on the task, never silent.
      providerWarning: plan.providerError ? plan.providerError.message : (plan.orchestration?.degraded?.provider || null),
      orchestration: plan.orchestration || null,
      steps,
    });
    recordActivity(tasks.getTask(taskId), 'orchestration.planned', 'info',
      `${plan.orchestration?.intent?.type || plan.kind} [${(plan.orchestration?.intent?.domains || []).join(', ')}] via ${plan.orchestration?.intent?.source || 'deterministic'}`);

    // No tool steps: either a plain answer, or a sensitive request
    // with nothing safe to prepare — both go through the right path.
    if (!steps.length) {
      // Ambiguous calendar/reminder/task request: ask, run nothing.
      if (plan.kind === 'clarify' && plan.clarification) {
        recordActivity(task, 'orchestration.clarification', 'info', plan.clarification);
        const doneTask = tasks.updateTask(taskId, {
          status: 'completed', currentStep: 'Clarification needed', currentTool: null,
          summary: plan.clarification, sources: [], toolResults: {},
        });
        setPipeline(taskId, 'clarification_needed');
        return tasks.getTask(taskId) || doneTask;
      }
      if (plan.needsApproval) {
        tasks.updateTask(taskId, { status: 'awaiting_approval', currentStep: 'Waiting for your approval' });
        return tasks.getTask(taskId);
      }
      return finishWithAnswer(taskId, memories);
    }

    // Run the read-only preparation steps. A step that changes the
    // world (any tool with readOnly: false — send_whatsapp and
    // send_email) NEVER runs here: the loop pauses before it and
    // waits for the user's approval. This holds even if a plan
    // somehow forgot needsApproval — the tool itself is the gate.
    tasks.updateTask(taskId, { status: 'running' });
    const collectedSources = [];
    let toolResults = {};
    for (let i = 0; i < steps.length; i++) {
      task = tasks.getTask(taskId);
      if (!task || task.status === 'cancelled' || task.cancelRequested) {
        tasks.updateTask(taskId, { status: 'cancelled', errorMessage: 'Cancelled by the user.' });
        return tasks.getTask(taskId);
      }
      const step = steps[i];
      const tool = getTool(step.tool);
      // Central permission registry decides: a consequential step
      // pauses for approval even if the plan forgot needsApproval.
      if (tool && isConsequentialTool(step.tool)) {
        return pauseForApproval(taskId, plan, steps, toolResults, collectedSources);
      }
      tasks.updateTask(taskId, {
        currentStep: step.purpose || step.tool,
        currentTool: step.tool,
        stepIndex: i,
        steps: steps.map((s, idx) => ({ ...s, status: idx < i ? s.status : idx === i ? 'running' : 'pending' })),
      });
      setPipeline(taskId, 'executing_read_only');
      try {
        const args = { ...(step.args || {}) };
        // Email tools act on the account's mailbox; userId comes
        // from the task (server-side), never from the planner.
        if (['read_email', 'search_email', 'summarize_email', 'list_calendar_events', 'search_calendar_events', 'list_reminders', 'list_tasks', 'today_agenda', 'instagram_account', 'instagram_media', 'instagram_insights', 'instagram_performance', 'youtube_channel', 'youtube_videos', 'youtube_analytics', 'youtube_performance', 'generate_youtube_metadata', 'dev_read_file', 'dev_search_code', 'dev_git_status', 'dev_git_diff', 'dev_git_log', 'dev_analyse_project', 'dev_code_assist', 'list_documents', 'search_documents', 'read_document', 'summarise_document', 'ask_documents', 'compare_documents', 'extract_document_info'].includes(step.tool)) args.userId = task.userId || null;
        if (step.tool === 'list_memories') args.ownerId = task.supabaseOwnerId || null;
        if (step.tool === 'summarize_results') {
          args.instruction = task.instruction;
          args.sources = collectedSources;
        }
        let result;
        try {
          result = await withTimeout(runTool(step.tool, args), STEP_TIMEOUT_MS, `Step "${step.purpose || step.tool}"`);
        } catch (firstErr) {
          // Error recovery: a transient failure of a READ-ONLY step
          // is retried exactly once. Consequential steps never reach
          // this loop, so nothing consequential is ever auto-retried.
          const recovery = classifyError(firstErr, step.tool);
          if (!recovery.retryable) throw firstErr;
          step.retried = true;
          result = await withTimeout(runTool(step.tool, args), STEP_TIMEOUT_MS, `Step "${step.purpose || step.tool}" (retry)`);
        }
        step.status = 'completed';
        step.result = result;
        toolResults[step.tool] = result;
        collectedSources.push(...sourcesFromStep(step.tool, result));
        // Dedupe in place so counts/progress/report stay accurate.
        collectedSources.splice(0, collectedSources.length, ...dedupeSources(collectedSources));
      } catch (err) {
        const recovery = classifyError(err, step.tool);
        if (step.optional) {
          // Skip-and-report: an optional read step failing does not
          // kill the plan; the skip is visible on the step and in
          // the recovery record, and later steps still run.
          step.status = 'skipped';
          step.error = err.message;
          toolResults[step.tool] = { skipped: true, error: err.message };
          tasks.updateTask(taskId, {
            steps: steps.map((x) => ({ ...x })), toolResults,
            recovery: { ...recovery, skippedStep: step.tool, partialResults: true },
          });
          continue;
        }
        step.status = 'failed';
        step.error = err.message;
        recordActivity(task, 'orchestration.step_failed', 'failed', `${step.tool}: ${err.message}`, err.message);
        tasks.updateTask(taskId, {
          steps,
          status: 'failed',
          // Abort with honest partial results: completed steps and
          // their results stay on the task; guidance is inline.
          errorMessage: `Step "${step.purpose || step.tool}" failed: ${err.message} ${recovery.guidance}`,
          recovery: { ...recovery, failedStep: step.tool, partialResults: Object.keys(toolResults).length > 0 },
          toolResults,
          sources: collectedSources,
        });
        setPipeline(taskId, 'failed');
        return tasks.getTask(taskId);
      }
      tasks.updateTask(taskId, { steps: steps.map((s) => ({ ...s })) });
    }

    // Steps done. If the plan needs approval, pause here: the
    // consequential action has NOT run. The draft/preparation is in
    // the results for the user to see before deciding.
    task = tasks.getTask(taskId);
    if (plan.needsApproval) {
      tasks.updateTask(taskId, {
        status: 'awaiting_approval',
        currentStep: 'Waiting for your approval',
        toolResults,
        sources: collectedSources,
      });
      return tasks.getTask(taskId);
    }

    return finishTask(taskId, toolResults, collectedSources);
  });
}

// Resolve the recipient of a WhatsApp send before the user is asked
// to approve it, so the approval card can show the number — or the
// problem — instead of a name alone. Returns { contact, recipient,
// message, phone } on any outcome the card can show (resolved /
// ambiguous / not_found / uncertain), or { failed } when the send
// cannot run at all
// (WhatsApp not connected, nobody named): then the task fails fast
// with guidance instead of pausing on an action that cannot run.
// WhatsApp/email are device-level integrations owned by the first
// account. A send task from another account fails honestly before
// any approval card — it must never send through the owner's
// session/account. Tasks with no userId (legacy/internal) are the
// owner's by definition.
function integrationBlock(task, channelLabel) {
  if (!task.userId) return null;
  const authService = require('./authService');
  if (authService.integrationOwnerId() === task.userId) return null;
  return `${channelLabel} is connected under the primary account on this device, so this account cannot send through it yet. Nothing was sent.`;
}

async function resolveSendContact(task, sendStep, toolResults) {
  const blocked = integrationBlock(task, 'WhatsApp');
  if (blocked) return { failed: blocked };
  const draft = toolResults.prepare_message || {};
  const recipient = ((sendStep.args && sendStep.args.recipient) || draft.recipient || '').trim();
  const message = ((sendStep.args && sendStep.args.message) || draft.draft || '').trim();
  if (!recipient) {
    return { failed: 'I could not tell who to send this WhatsApp message to. Please name the contact or give their number.' };
  }
  let status;
  try {
    status = await whatsapp.getStatus();
  } catch (err) {
    return { failed: `Could not reach WhatsApp: ${err.message}` };
  }
  // An "unknown" status is transient (the page reloading, a slow
  // render) — worth one re-check before telling the user it is not
  // connected. A genuinely missing connection reports 'disconnected'
  // or 'awaiting_qr' and fails immediately, with no retry.
  if (status && status.status === 'unknown') {
    await new Promise((r) => setTimeout(r, 5000));
    try {
      status = await whatsapp.getStatus();
    } catch (err) {
      return { failed: `Could not reach WhatsApp: ${err.message}` };
    }
  }
  if (!status || status.status !== 'connected') {
    return {
      failed:
        status && status.status === 'unknown'
          ? 'Could not confirm the WhatsApp connection right now — check Settings → WhatsApp, wait for it to show Connected, and try again.'
          : 'WhatsApp is not connected. Connect it in Settings → WhatsApp (scan the QR code with your phone), then send the message again.',
    };
  }
  const phoneArg = ((sendStep.args && sendStep.args.phone) || '').trim();
  if (phoneArg) {
    // A phone given directly is used as-is after validation; the
    // name (if any) is only the display label.
    const normalized = whatsapp.normalizePhone(phoneArg);
    if (!normalized) {
      return { failed: `"${phoneArg}" does not look like a valid phone number.` };
    }
    return { contact: { status: 'resolved', name: recipient, phone: normalized, candidates: [] }, recipient, message, phone: normalized };
  }
  let resolution;
  try {
    resolution = await whatsapp.resolveContact(recipient);
  } catch (err) {
    return { failed: `Could not look up "${recipient}" on WhatsApp: ${err.message}` };
  }
  return { contact: resolution, recipient, message, phone: resolution.phone || '' };
}

// The send step of a plan, whichever channel it uses. WhatsApp and
// email share the approval shape (draft → pause → re-validate → send
// with approved: true → record result); only the resolver, the tool
// and the result key differ per channel.
const SEND_CHANNELS = {
  send_whatsapp: {
    channel: 'whatsapp',
    resultKey: 'send_whatsapp',
    contactKey: 'whatsapp_contact',
    label: 'WhatsApp',
    sendNoun: 'WhatsApp message',
  },
  send_email: {
    channel: 'email',
    resultKey: 'send_email',
    contactKey: 'email_contact',
    label: 'Email',
    sendNoun: 'email',
  },
};
function findSendStep(plan) {
  const step = (plan?.steps || []).find((s) => SEND_CHANNELS[s.tool]);
  return step ? { step, ...SEND_CHANNELS[step.tool] } : null;
}

// Resolve the recipient of an email send before approval, so the
// card can show the address, subject and body — or the problem.
// Returns { contact, recipient, subject, message } or { failed }.
// A missing email account fails fast with the setup steps instead
// of pausing on an action that cannot run.
async function resolveEmailSend(task, sendStep, toolResults) {
  const blocked = integrationBlock(task, 'Email');
  if (blocked) return { failed: blocked };
  const draft = toolResults.prepare_message || {};
  const recipient = ((sendStep.args && sendStep.args.recipient) || draft.recipient || '').trim();
  const cc = ((draft.cc !== undefined ? draft.cc : sendStep.args?.cc) || '').trim();
  const bcc = ((draft.bcc !== undefined ? draft.bcc : sendStep.args?.bcc) || '').trim();
  const attachments = sendStep.args?.attachments || draft.attachments || [];
  const subject = ((sendStep.args && sendStep.args.subject) || draft.subject || '').trim() || email.DEFAULT_SUBJECT;
  const message = ((sendStep.args && sendStep.args.message) || draft.draft || '').trim();
  if (!recipient) {
    return { failed: 'I could not tell which email address to send this to. Please give an email address.' };
  }
  try {
    // Validates To/Cc/Bcc lists + attachments exactly as sending will.
    email.validateCompose({ to: recipient, cc, bcc, subject, text: message || 'x', attachments });
  } catch (err) {
    return { failed: err.message };
  }
  if (!email.isConfigured(task.userId || null)) {
    return { failed: email.SETUP_GUIDANCE };
  }
  return {
    contact: { status: 'resolved', name: recipient, cc, bcc, attachments: email.attachmentMeta(email.validateAttachments(attachments)) },
    recipient, cc, bcc, attachments, subject, message,
  };
}

// --- Phase 4 gated steps (calendar / reminders / tasks) ---
const PHASE4_GATED_TOOLS = [
  'create_calendar_event', 'update_calendar_event', 'cancel_calendar_event',
  'create_reminder', 'update_reminder', 'complete_reminder', 'delete_reminder',
  'create_task', 'update_task', 'complete_task', 'delete_task',
];
function findPhase4Step(plan) {
  return (plan?.steps || []).find((st) => PHASE4_GATED_TOOLS.includes(st.tool)) || null;
}

// Bind the exact action into the approval before pausing: for
// calendar create, check connection + conflicts; for move/cancel,
// resolve the search to exactly ONE event (0 or many fails with a
// clarification, never a guess); for complete_task, exactly one
// task. Returns { failed } or { preview } and mutates the gated
// step's args to the exact bound payload.
async function bindPhase4Approval(task, plan, steps, results) {
  const step = findPhase4Step(plan);
  if (!step) return null;
  const tz = task.userId ? userSettings.getTimezone(task.userId) : 'Asia/Kolkata';
  const syncStep = () => {
    const idx = steps.findIndex((s) => s.tool === step.tool);
    if (idx >= 0) steps[idx] = { ...steps[idx], args: { ...step.args } };
  };
  if (step.tool === 'create_calendar_event' || step.tool === 'update_calendar_event' || step.tool === 'cancel_calendar_event') {
    if (!task.userId || !calendarOAuth.isConnected(task.userId)) {
      return { failed: `${calendarOAuth.getStatus(task.userId).detail} Nothing was changed.` };
    }
  }
  if (step.tool === 'create_calendar_event') {
    const event = calendarService.validateEventInput(step.args.event, { timezone: tz });
    step.args = { calendarId: step.args.calendarId || 'primary', event };
    let conflicts = [];
    try {
      conflicts = await calendarService.checkConflicts(task.userId, event, { calendarId: step.args.calendarId });
    } catch (err) {
      return { failed: `Could not check your calendar for conflicts: ${err.message} Nothing was changed.` };
    }
    syncStep();
    return { preview: { kind: 'calendar_create', event, conflicts, timezone: tz } };
  }
  if (step.tool === 'update_calendar_event' || step.tool === 'cancel_calendar_event') {
    const found = (results.search_calendar_events?.events || [])
      .filter((e) => e.status !== 'cancelled');
    const query = step.args.query || '';
    if (!found.length) {
      return { failed: `No upcoming calendar event matches "${query}", so there is nothing to ${step.tool === 'cancel_calendar_event' ? 'cancel' : 'move'}. Nothing was changed.` };
    }
    if (found.length > 1) {
      const list = found.slice(0, 5).map((e) => `"${e.title}" on ${formatInTimeZone(e.start, tz)}`).join('; ');
      return { failed: `More than one upcoming event matches "${query}": ${list}. Please name the exact one (title and date) so I change the right event. Nothing was changed.` };
    }
    const existing = found[0];
    if (step.tool === 'cancel_calendar_event') {
      step.args = { calendarId: existing.calendarId || 'primary', eventId: existing.id, title: existing.title };
      syncStep();
      return { preview: { kind: 'calendar_cancel', existing, timezone: tz } };
    }
    // Move: keep duration/title/description/location/attendees.
    const durationMs = Math.max(5 * 60000, new Date(existing.end) - new Date(existing.start) || 3600000);
    let newStart = step.args.newStart;
    if (!newStart && step.args.newDate) {
      const [y, mo, d] = step.args.newDate.split('-').map(Number);
      const existingParts = zonedParts(new Date(existing.start), tz);
      newStart = wallTimeToUtc({ year: y, month: mo, day: d, hour: existingParts.hour, minute: existingParts.minute }, tz).toISOString();
      if (new Date(newStart) <= new Date()) {
        return { failed: `Moving "${existing.title}" to ${step.args.newDate} at its current time would be in the past. Please give a future date and time. Nothing was changed.` };
      }
    }
    const event = calendarService.validateEventInput({
      title: existing.title,
      description: existing.description,
      location: existing.location,
      start: newStart,
      end: new Date(new Date(newStart).getTime() + durationMs).toISOString(),
      timeZone: tz,
      attendees: (existing.attendees || []).map((a) => a.email),
      recurrence: existing.recurrence || [],
    }, { timezone: tz });
    step.args = { calendarId: existing.calendarId || 'primary', eventId: existing.id, event };
    let conflicts = [];
    try {
      conflicts = await calendarService.checkConflicts(task.userId, event, {
        calendarId: step.args.calendarId, excludeId: existing.id,
      });
    } catch (err) {
      return { failed: `Could not check your calendar for conflicts: ${err.message} Nothing was changed.` };
    }
    syncStep();
    return { preview: { kind: 'calendar_update', existing, event, conflicts, timezone: tz } };
  }
  if (step.tool === 'complete_task') {
    const found = results.list_tasks?.tasks || [];
    if (!found.length) {
      return { failed: `No pending task matches "${step.args.query || ''}", so nothing was marked done.` };
    }
    if (found.length > 1) {
      const list = found.slice(0, 5).map((t) => `"${t.title}"`).join('; ');
      return { failed: `More than one pending task matches "${step.args.query || ''}": ${list}. Please name the exact task. Nothing was changed.` };
    }
    step.args = { id: found[0].id, title: found[0].title };
    syncStep();
    return { preview: { kind: 'complete_task', task: found[0], timezone: tz } };
  }
  if (step.tool === 'create_reminder') {
    if (step.args.fromEmailFindings) {
      // Cross-domain: bind the exact reminder from the email read
      // step's real findings. No urgent items -> skip honestly
      // (findings reported, no reminder invented).
      const messages = results.summarize_email?.messages || results.read_email?.messages || [];
      const urgent = urgentEmailItems(messages);
      if (!urgent.length) {
        return { skip: { summary: `${results.summarize_email?.summary || 'I checked your email.'}\n\nNo urgent items were found, so no reminder was created.` } };
      }
      const subjects = urgent.slice(0, 3).map((m) => m.subject || '(no subject)');
      const nowParts = zonedParts(new Date(), tz);
      const tomorrow = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + 1));
      const dueAt = wallTimeToUtc({
        year: tomorrow.getUTCFullYear(), month: tomorrow.getUTCMonth() + 1,
        day: tomorrow.getUTCDate(), hour: 9, minute: 0,
      }, tz).toISOString();
      step.args = {
        title: `Follow up on urgent email: ${subjects.join('; ')}`.slice(0, 200),
        dueAt, timezone: tz, recurrence: { type: 'none', interval: 1, weekdays: [] },
      };
      syncStep();
      return { preview: { kind: 'create_reminder', reminder: { ...step.args }, timezone: tz, urgentCount: urgent.length } };
    }
    return { preview: { kind: 'create_reminder', reminder: { ...step.args }, timezone: tz } };
  }
  if (step.tool === 'create_task') {
    return { preview: { kind: 'create_task', task: { ...step.args }, timezone: tz } };
  }
  return { preview: { kind: step.tool, args: { ...step.args }, timezone: tz } };
}

// --- Phase 5 gated steps (Instagram / YouTube) ----------------------
const PHASE5_GATED_TOOLS = [
  'publish_instagram', 'post_instagram_comment',
  'upload_youtube_video', 'update_youtube_metadata', 'set_youtube_thumbnail',
];
function findPhase5Step(plan) {
  return (plan?.steps || []).find((st) => PHASE5_GATED_TOOLS.includes(st.tool)) || null;
}

// Bind the exact social action into the approval before pausing:
// connection checked, payload validated, file hashed, target
// video/media resolved to exactly one item, before/after fetched.
// Returns { failed } or { preview }; mutates the gated step's args
// to the exact bound payload that will run on approval.
async function bindPhase5Approval(task, plan, steps, results) {
  const step = findPhase5Step(plan);
  if (!step) return null;
  const fs = require('fs');
  const metaOAuth = require('./metaOAuth');
  const youtubeOAuth = require('./youtubeOAuth');
  const instagramService = require('./instagram');
  const youtubeService = require('./youtube');
  const pendingUploads = require('./pendingUploads');
  const syncStep = () => {
    const idx = steps.findIndex((s) => s.tool === step.tool);
    if (idx >= 0) steps[idx] = { ...steps[idx], args: { ...step.args } };
  };
  if (!task.userId) return { failed: 'Social accounts need a signed-in account. Nothing was changed.' };

  if (step.tool === 'publish_instagram' || step.tool === 'post_instagram_comment') {
    const status = metaOAuth.getStatus(task.userId);
    if (!status.connected) return { failed: `${status.detail} Nothing was published or posted.` };
    if (step.tool === 'publish_instagram') {
      let payload;
      try {
        payload = instagramService.validatePublishInput(step.args);
      } catch (err) {
        return { failed: `${err.message} Nothing was published.` };
      }
      step.args = payload;
      syncStep();
      return { preview: { kind: 'instagram_publish', ...payload, account: status.account } };
    }
    const media = results.instagram_media?.media || [];
    if (!media.length) {
      return { failed: 'No Instagram media was found to comment on, so nothing was posted.' };
    }
    const message = String(step.args.message || '').trim();
    if (!message) return { failed: 'The comment is empty, so nothing was posted.' };
    step.args = { mediaId: media[0].id, message };
    syncStep();
    return {
      preview: {
        kind: 'instagram_comment', mediaId: media[0].id,
        mediaCaption: media[0].caption || '', permalink: media[0].permalink || null,
        message, account: status.account,
      },
    };
  }

  const ytStatus = youtubeOAuth.getStatus(task.userId);
  if (!ytStatus.connected) return { failed: `${ytStatus.detail} Nothing was uploaded or changed.` };

  if (step.tool === 'upload_youtube_video') {
    const filePath = step.args.filePath || '';
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return { failed: `The video file "${filePath}" could not be found on this machine. Nothing was uploaded.` };
    }
    let metadata;
    try {
      metadata = youtubeService.validateMetadataInput(step.args.metadata);
    } catch (err) {
      return { failed: `${err.message} Nothing was uploaded.` };
    }
    step.args = { filePath, fileName: filePath.split('/').pop(), metadata };
    syncStep();
    return {
      preview: {
        kind: 'youtube_upload', filePath, fileName: step.args.fileName,
        size: stat.size, sha256: pendingUploads.sha256File(filePath), metadata,
        account: ytStatus.account,
        note: 'If your Google Cloud project has not passed YouTube\'s API audit, YouTube locks API uploads to private regardless of the requested privacy.',
      },
    };
  }

  // update_youtube_metadata / set_youtube_thumbnail: resolve the
  // exact video from the preceding read step.
  const videos = results.youtube_videos?.videos || [];
  if (!videos.length) {
    return { failed: 'No matching YouTube video was found, so nothing was changed.' };
  }
  if (videos.length > 1) {
    const list = videos.slice(0, 5).map((v) => `"${v.title}"`).join('; ');
    return { failed: `More than one video matches: ${list}. Please name the exact video (or say "latest video"). Nothing was changed.` };
  }
  const video = videos[0];
  if (step.tool === 'update_youtube_metadata') {
    let preview;
    try {
      preview = await youtubeService.previewMetadataUpdate(task.userId, video.id, step.args.changes || {});
    } catch (err) {
      return { failed: `Could not read the current video metadata: ${err.message} Nothing was changed.` };
    }
    step.args = { videoId: video.id, metadata: preview.after };
    syncStep();
    return { preview: { kind: 'youtube_metadata_update', videoId: video.id, before: preview.before, after: preview.after } };
  }
  // set_youtube_thumbnail
  const filePath = step.args.filePath || '';
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { failed: `The thumbnail image "${filePath}" could not be found on this machine. Nothing was changed.` };
  }
  step.args = { videoId: video.id, filePath };
  syncStep();
  return {
    preview: {
      kind: 'youtube_thumbnail', videoId: video.id, videoTitle: video.title,
      filePath, size: stat.size, sha256: pendingUploads.sha256File(filePath),
    },
  };
}


// --- Phase 6 gated steps (Developer Assistant) -----------------------
const PHASE6_GATED_TOOLS = ['dev_apply_edit', 'dev_create_file', 'dev_run_command', 'dev_git_commit', 'dev_git_push', 'dev_git_branch'];
function findPhase6Step(plan) {
  return (plan?.steps || []).find((st) => PHASE6_GATED_TOOLS.includes(st.tool)) || null;
}

// Bind the exact developer action into the approval before pausing:
// project resolved against the account allowlist, detected command
// resolved from package.json, diff/files/message/remote previewed
// through the same bound-token flow as the Developer workspace.
// Returns { failed } or { preview }; mutates the gated step's args
// to the exact bound payload that will run on approval.
async function bindPhase6Approval(task, plan, steps) {
  const step = findPhase6Step(plan);
  if (!step) return null;
  const devProjects = require('./devProjects');
  const devCommands = require('./devCommands');
  const syncStep = () => {
    const idx = steps.findIndex((st) => st.tool === step.tool);
    if (idx >= 0) steps[idx] = { ...steps[idx], args: { ...step.args } };
  };
  if (!task.userId) return { failed: 'Developer tools need a signed-in account. Nothing was changed.' };
  let project;
  try {
    project = devProjects.resolveProject(task.userId, step.args.project || '');
  } catch (err) {
    return { failed: err.message };
  }
  try {
    if (step.tool === 'dev_run_command') {
      let command = step.args.command || '';
      const detect = command.match(/^__detect:(test|build|lint|typecheck)__$/);
      if (detect) {
        const detected = devProjects.detectedCommands(task.userId, project.id);
        const found = detected.commands[detect[1]];
        if (!found) {
          return { failed: `No "${detect[1]}" script was found in ${project.name}'s package.json, so there is no ${detect[1]} command to run. Add the script or ask me to run an exact command in backticks. Nothing was run.` };
        }
        command = found.command;
      }
      const preview = devCommands.previewCommand(task.userId, project.id, { command });
      step.args = {
        projectId: project.id, command, timeoutMs: preview.timeoutMs,
        approvalToken: preview.approvalToken,
        // The approval card shows the destructive warning; approving
        // it is the explicit acknowledgement.
        acknowledgedDestructive: preview.destructive,
      };
      syncStep();
      return { preview: { kind: 'dev_run_command', projectName: project.name, command, class: preview.class, warnings: preview.warnings, destructive: preview.destructive, note: preview.note } };
    }
    if (step.tool === 'dev_apply_edit' || step.tool === 'dev_create_file') {
      const preview = devProjects.previewEdit(task.userId, project.id, { path: step.args.path, newContent: step.args.newContent });
      if (step.tool === 'dev_create_file' && !preview.isNewFile) {
        return { failed: `"${step.args.path}" already exists in ${project.name}, so it was not overwritten. Use the Developer workspace edit flow to change it with a diff. Nothing was changed.` };
      }
      step.args = {
        projectId: project.id, path: preview.path, newContent: step.args.newContent,
        approvalToken: preview.approvalToken,
      };
      syncStep();
      return { preview: { kind: step.tool, projectName: project.name, path: preview.path, isNewFile: preview.isNewFile, diff: preview.diff, warning: preview.warning } };
    }
    if (step.tool === 'dev_git_commit') {
      let files = step.args.files;
      if (!Array.isArray(files) || !files.length) {
        const status = await devCommands.gitStatus(task.userId, project.id);
        files = status.files.map((f) => f.path).filter((f) => !devProjects.isSecretPath(f));
        if (!files.length) {
          return { failed: `No changed files to commit in ${project.name} (working tree clean, or only secret files changed — those are never committed here). Nothing was committed.` };
        }
      }
      const preview = await devCommands.previewGitCommit(task.userId, project.id, { message: step.args.message, files });
      step.args = { projectId: project.id, message: preview.message, files: preview.files, approvalToken: preview.approvalToken };
      syncStep();
      return { preview: { kind: 'dev_git_commit', projectName: project.name, branch: preview.branch, message: preview.message, files: preview.files, warning: preview.warning } };
    }
    if (step.tool === 'dev_git_push') {
      const preview = await devCommands.previewGitPush(task.userId, project.id, { remote: step.args.remote || 'origin', branch: step.args.branch || '' });
      step.args = { projectId: project.id, remote: preview.remote, branch: preview.branch, approvalToken: preview.approvalToken };
      syncStep();
      return { preview: { kind: 'dev_git_push', projectName: project.name, remote: preview.remote, branch: preview.branch, remoteUrl: preview.remoteUrl, warning: preview.warning } };
    }
    if (step.tool === 'dev_git_branch') {
      const preview = await devCommands.previewGitBranch(task.userId, project.id, { name: step.args.name });
      step.args = { projectId: project.id, name: preview.name, approvalToken: preview.approvalToken };
      syncStep();
      return { preview: { kind: 'dev_git_branch', projectName: project.name, name: preview.name, warning: preview.warning } };
    }
  } catch (err) {
    return { failed: `${err.message} Nothing was changed.` };
  }
  return null;
}


// --- Phase 7 gated steps (Documents & Files) -------------------------
const PHASE7_GATED_TOOLS = ['delete_document', 'move_document', 'rename_document', 'create_document'];
function findPhase7Step(plan) {
  return (plan?.steps || []).find((st) => PHASE7_GATED_TOOLS.includes(st.tool)) || null;
}

// Bind the exact document action into the approval before pausing:
// the document is resolved against the account's own library
// (ambiguity/not-found fails honestly), the target folder resolved,
// created content drafted first so the card shows the EXACT text —
// all through the same bound-token preview flow as the Documents
// workspace. Returns { failed } or { preview }; mutates the gated
// step's args to the exact bound payload that runs on approval.
async function bindPhase7Approval(task, plan, steps, results = {}) {
  const step = findPhase7Step(plan);
  if (!step) return null;
  const documents = require('./documents');
  const syncStep = () => {
    const idx = steps.findIndex((st) => st.tool === step.tool);
    if (idx >= 0) steps[idx] = { ...steps[idx], args: { ...step.args } };
  };
  if (!task.userId) return { failed: 'Document tools need a signed-in account. Nothing was changed.' };
  try {
    if (step.tool === 'create_document') {
      let content = step.args.content || '';
      let degraded = false;
      if (step.args.contentFromSummary) {
        // Cross-domain research -> document: the exact summary the
        // read steps produced is what gets bound and approved.
        content = results.summarize_results?.summary || '';
        if (!content.trim()) {
          return { failed: 'The research summary was empty, so there is nothing to save. Nothing was created.' };
        }
      }
      if (!content.trim()) {
        const drafted = await documents.draftGeneratedContent({ title: step.args.title, topic: step.args.topic || step.args.title });
        content = drafted.content;
        degraded = drafted.degraded;
      }
      const preview = documents.previewAction(task.userId, 'create', {
        title: step.args.title, format: step.args.format || 'md', content, folderId: step.args.folderId || null,
      });
      step.args = {
        title: step.args.title, format: step.args.format || 'md', content,
        folderId: step.args.folderId || null, approvalToken: preview.approvalToken,
      };
      syncStep();
      return { preview: { kind: 'create_document', ...preview.details, degraded } };
    }
    const doc = documents.resolveDocument(task.userId, step.args.document || '');
    if (step.tool === 'delete_document') {
      const preview = documents.previewAction(task.userId, 'delete', { documentId: doc.id });
      step.args = { documentId: doc.id, approvalToken: preview.approvalToken };
      syncStep();
      return { preview: { kind: 'delete_document', document: preview.document, ...preview.details } };
    }
    if (step.tool === 'rename_document') {
      const preview = documents.previewAction(task.userId, 'rename', { documentId: doc.id, newName: step.args.newName });
      step.args = { documentId: doc.id, newName: preview.details.toName, approvalToken: preview.approvalToken };
      syncStep();
      return { preview: { kind: 'rename_document', document: preview.document, ...preview.details } };
    }
    if (step.tool === 'move_document') {
      const { folders } = documents.listDocuments(task.userId, {});
      const wanted = String(step.args.folder || '').trim().toLowerCase();
      const folder = folders.find((f) => f.name.toLowerCase() === wanted)
        || folders.filter((f) => f.name.toLowerCase().includes(wanted))[0];
      if (!folder || folders.filter((f) => f.name.toLowerCase().includes(wanted)).length > 1 && folder.name.toLowerCase() !== wanted) {
        return { failed: folder
          ? `More than one folder matches "${step.args.folder}": ${folders.map((f) => f.name).join(', ')}. Name the exact folder. Nothing was moved.`
          : `No folder named "${step.args.folder}" exists in your library${folders.length ? ` (folders: ${folders.map((f) => f.name).join(', ')})` : ' — create it in the Documents workspace first'}. Nothing was moved.` };
      }
      const preview = documents.previewAction(task.userId, 'move', { documentId: doc.id, toFolderId: folder.id });
      step.args = { documentId: doc.id, toFolderId: folder.id, approvalToken: preview.approvalToken };
      syncStep();
      return { preview: { kind: 'move_document', document: preview.document, ...preview.details } };
    }
  } catch (err) {
    return { failed: `${err.message} Nothing was changed.` };
  }
  return null;
}

// Pause a task before its first world-changing step. The preparation
// already ran (draft, search results); the gated step has NOT run
// and will not run until the user approves. For a WhatsApp send the
// contact is resolved now, so the card shows the number; for an
// email send the address and account are validated now, so the card
// shows the address, subject and body.
async function pauseForApproval(taskId, plan, steps, toolResults, collectedSources) {
  const task = tasks.getTask(taskId);
  if (!task) return null;
  const found = findSendStep(plan);
  const results = { ...(toolResults || {}) };
  // Cross-domain document -> email: the bound body is the exact
  // summary the read step produced, shown on the approval card.
  if (found?.step?.args?.messageFromDocumentSummary) {
    const summaryText = results.summarise_document?.summary || '';
    if (!summaryText.trim()) {
      return tasks.updateTask(taskId, {
        status: 'failed', steps, toolResults: results, sources: collectedSources,
        errorMessage: 'The document summary was empty, so there is nothing to email. Nothing was sent.',
        recovery: classifyError(new Error('empty document summary'), 'send_email'),
      });
    }
    found.step.args = { ...found.step.args, message: summaryText };
    results.prepare_message = {
      draft: summaryText, recipient: found.step.args.recipient,
      subject: found.step.args.subject, purpose: task.instruction,
    };
  }
  if (found) {
    const { step: sendStep, channel, contactKey } = found;
    // The send text is the draft when the plan left it blank (the
    // rules plan does): surface it as the draft so the card always
    // shows exactly what would be sent.
    if (!results.prepare_message) {
      results.prepare_message = {
        draft: (sendStep.args && sendStep.args.message) || '',
        recipient: (sendStep.args && sendStep.args.recipient) || '',
        purpose: task.instruction,
        ...(sendStep.args && sendStep.args.subject ? { subject: sendStep.args.subject } : {}),
      };
    } else if (!results.prepare_message.draft && sendStep.args?.message) {
      // Drafting degraded (provider down) but the instruction
      // carried the exact message text: the card must show that
      // exact text, not an empty draft with an error.
      results.prepare_message = { ...results.prepare_message, draft: sendStep.args.message, error: null };
    }
    const resolved =
      channel === 'email'
        ? await resolveEmailSend(task, sendStep, results)
        : await resolveSendContact(task, sendStep, results);
    if (resolved.failed) {
      return tasks.updateTask(taskId, {
        status: 'failed',
        steps,
        toolResults: results,
        sources: collectedSources,
        errorMessage: resolved.failed,
      });
    }
    results[contactKey] = resolved.contact;
    // Sync the send step args (plan and the steps copy) with the
    // draft: what the user sees on the card is what gets sent.
    const synced = { ...(sendStep.args || {}), recipient: resolved.recipient, message: resolved.message };
    if (channel === 'email') {
      synced.subject = resolved.subject;
      synced.cc = resolved.cc || '';
      synced.bcc = resolved.bcc || '';
      if (resolved.attachments?.length) synced.attachments = resolved.attachments;
      results.prepare_message = { ...(results.prepare_message || {}), subject: resolved.subject, cc: resolved.cc || '', bcc: resolved.bcc || '' };
    }
    if (resolved.phone) synced.phone = resolved.phone;
    sendStep.args = synced;
    const sIdx = steps.findIndex((s) => s.tool === sendStep.tool);
    if (sIdx >= 0) steps[sIdx] = { ...steps[sIdx], args: { ...synced } };
  }
  // manage_email: bind the exact message list found by the search
  // step into the approval, so approving acts on precisely those
  // messages — nothing found later, nothing else.
  const manageStep = (plan.steps || []).find((st) => st.tool === 'manage_email');
  if (manageStep && !found) {
    const foundMessages = results.search_email?.messages || results.read_email?.messages || [];
    const items = foundMessages.map((m) => ({ folder: m.folder, uid: m.uid, subject: m.subject, from: m.from }));
    manageStep.args = { ...(manageStep.args || {}), items };
    const mIdx = steps.findIndex((st) => st.tool === 'manage_email');
    if (mIdx >= 0) steps[mIdx] = { ...steps[mIdx], args: { ...manageStep.args } };
    results.email_manage_preview = {
      action: manageStep.args.action,
      targetFolder: manageStep.args.targetFolder || '',
      count: items.length,
      items: items.slice(0, 50),
    };
    if (!items.length) {
      return tasks.updateTask(taskId, {
        status: 'failed', steps, toolResults: results, sources: collectedSources,
        errorMessage: 'No matching emails were found, so there is nothing to act on. Nothing was changed.',
      });
    }
  }
  // Phase 4: bind the exact calendar/reminder/task action (with
  // conflict check) into the approval, or fail honestly.
  const phase4 = await bindPhase4Approval(task, plan, steps, results);
  if (phase4?.failed) {
    return tasks.updateTask(taskId, {
      status: 'failed',
      steps,
      toolResults: results,
      sources: collectedSources,
      errorMessage: phase4.failed,
    });
  }
  if (phase4?.preview) results.planner_preview = phase4.preview;
  // Phase 5: bind the exact Instagram/YouTube action likewise.
  const phase5 = await bindPhase5Approval(task, plan, steps, results);
  if (phase5?.failed) {
    return tasks.updateTask(taskId, {
      status: 'failed', steps, toolResults: results,
      sources: collectedSources, errorMessage: phase5.failed,
    });
  }
  if (phase5?.preview) results.social_preview = phase5.preview;
  // Phase 6: bind the exact developer action likewise.
  const phase6 = await bindPhase6Approval(task, plan, steps);
  if (phase6?.failed) {
    return tasks.updateTask(taskId, {
      status: 'failed', steps, toolResults: results,
      sources: collectedSources, errorMessage: phase6.failed,
    });
  }
  if (phase6?.preview) results.dev_preview = phase6.preview;
  // Phase 7: bind the exact document action likewise.
  const phase7 = await bindPhase7Approval(task, plan, steps, results);
  if (phase7?.failed) {
    return tasks.updateTask(taskId, {
      status: 'failed', steps, toolResults: results,
      sources: collectedSources, errorMessage: phase7.failed,
    });
  }
  if (phase7?.preview) results.document_preview = phase7.preview;
  // Cross-domain skip: findings say the consequential step is not
  // needed (e.g. no urgent email). Complete honestly with the
  // findings; the gated step is marked skipped, never run.
  const skip = phase4?.skip || phase5?.skip || phase6?.skip || phase7?.skip;
  if (skip) {
    const gated = steps.find((st) => isConsequentialTool(st.tool));
    if (gated) gated.status = 'skipped';
    recordActivity(task, 'orchestration.step_skipped', 'info', skip.summary);
    const doneTask = tasks.updateTask(taskId, {
      status: 'completed', currentStep: 'Done', currentTool: null,
      plan, toolResults: results, sources: collectedSources, steps,
      summary: skip.summary, approvalRequired: false, errorMessage: null,
    });
    setPipeline(taskId, 'completed');
    return tasks.getTask(taskId) || doneTask;
  }
  recordActivity(task, 'orchestration.approval_requested', 'pending', plan.approvalDescription || plan.kind);
  const findings = plan.crossDomain
    ? (results.summarize_email?.summary || results.summarize_results?.summary || results.summarise_document?.summary || null)
    : null;
  const paused = tasks.updateTask(taskId, {
    ...(findings ? { summary: findings } : {}),
    status: 'awaiting_approval',
    currentStep: 'Waiting for your approval',
    approvalRequired: true,
    approvalDescription: plan.approvalDescription || task.approvalDescription || '',
    plan,
    toolResults: results,
    sources: collectedSources,
    steps,
  });
  setPipeline(taskId, 'awaiting_approval');
  return tasks.getTask(taskId) || paused;
}

// Re-resolve the recipient for an edited draft (the approval card's
// Edit action): the user may have changed the recipient, so the
// number / address on the card must be re-checked before they
// approve the edited version. Used by the draft-update endpoint;
// never throws.
async function refreshContactResolution(taskId) {
  const task = tasks.getTask(taskId);
  if (!task || task.status !== 'awaiting_approval') return task;
  const found = findSendStep(task.plan);
  if (!found) return task;
  const { step: sendStep, channel, contactKey } = found;
  const results = { ...(task.toolResults || {}) };
  const resolved =
    channel === 'email'
      ? await resolveEmailSend(task, sendStep, results)
      : await resolveSendContact(task, sendStep, results);
  if (resolved.failed) {
    results[contactKey] = { status: 'uncertain', detail: resolved.failed };
  } else {
    results[contactKey] = resolved.contact;
  }
  return tasks.updateTask(taskId, { toolResults: results });
}

// Guarantee the summary ends with a Sources section listing every
// collected source as a Markdown link. The AI is told to include one,
// but it can drop it or get cut off — the links must not depend on
// the model remembering them. If the summary already has a Sources
// section, the missing links are appended under it instead of adding
// a second heading.
function ensureSources(summary, sources) {
  const list = (sources || []).filter((s) => s && s.url);
  if (!list.length) return summary || '';
  const text = summary || '';
  const missing = list.filter((s) => !text.includes(s.url));
  if (!missing.length) return text;
  const lines = [text];
  if (!/^##\s+Sources/m.test(text)) lines.push('', '## Sources');
  for (const s of missing) lines.push(`- [${s.title || s.url}](${s.url})`);
  return lines.join('\n');
}

// Finish a task whose steps all ran: build the summary and sources.
function finishTask(taskId, toolResults, collectedSources) {
  const task = tasks.getTask(taskId);
  if (!task) return null;
  const summaryStep = toolResults.summarize_results;
  let summary = '';
  let sources = collectedSources.map((s) => ({ title: s.title, url: s.url }));
  if (summaryStep && summaryStep.summary) {
    summary = ensureSources(summaryStep.summary, Array.isArray(summaryStep.sources) && summaryStep.sources.length ? summaryStep.sources : collectedSources);
    if (Array.isArray(summaryStep.sources)) sources = summaryStep.sources;
  } else if (toolResults.summarize_email) {
    summary = toolResults.summarize_email.summary || 'No summary was produced.';
  } else if (toolResults.read_email || toolResults.search_email) {
    const result = toolResults.read_email || toolResults.search_email;
    const msgs = result.messages || [];
    if (!msgs.length) {
      summary = 'No matching emails were found.';
    } else {
      const lines = [`Found ${result.total ?? msgs.length} email${(result.total ?? msgs.length) === 1 ? '' : 's'}${result.unreadInResult ? ` (${result.unreadInResult} unread in this list)` : ''}:`, ''];
      for (const m of msgs.slice(0, 20)) {
        const from = (m.from || []).map((a) => a.name || a.address).join(', ') || 'Unknown sender';
        lines.push(`- ${m.unread ? '**Unread** · ' : ''}${from} — ${m.subject}${m.hasAttachments ? ' (attachment)' : ''}`);
      }
      summary = lines.join('\n');
    }
  } else if (toolResults.today_agenda) {
    const a = toolResults.today_agenda;
    const lines = ['**Today**'];
    if (a.events?.length) {
      lines.push('', 'Calendar:');
      for (const e of a.events) lines.push(`- ${e.allDay ? 'All day' : formatInTimeZone(e.start, a.timezone)} — ${e.title}`);
    } else if (!a.googleConnected) {
      lines.push('', `Calendar: not connected (${a.googleDetail})`);
    } else {
      lines.push('', 'Calendar: nothing scheduled today.');
    }
    if (a.googleError) lines.push(`(Calendar could not be read: ${a.googleError})`);
    lines.push('', a.reminders?.length ? 'Reminders due:' : 'Reminders: none due today.');
    for (const r of a.reminders || []) lines.push(`- ${formatInTimeZone(r.dueAt, a.timezone)} — ${r.title}${r.overdue ? ' (overdue)' : ''}`);
    lines.push('', a.tasks?.length ? 'Tasks due / overdue:' : 'Tasks: nothing due today.');
    for (const t of a.tasks || []) lines.push(`- ${t.title} (${t.priority}${t.overdue ? ', overdue' : ''})`);
    summary = lines.join('\n');
  } else if (toolResults.list_tasks) {
    const list = toolResults.list_tasks.tasks || [];
    summary = list.length
      ? [`You have ${list.length} ${toolResults.list_tasks.filter === 'overdue' ? 'overdue' : 'pending'} task${list.length === 1 ? '' : 's'}:`, '',
        ...list.map((t) => `- ${t.title} (${t.priority}, ${t.category}${t.deadline ? `, due ${formatInTimeZone(t.deadline, task.userId ? userSettings.getTimezone(task.userId) : 'Asia/Kolkata')}` : ''}${t.overdue ? ', **overdue**' : ''})`)].join('\n')
      : 'You have no pending tasks.';
  } else if (toolResults.list_reminders) {
    const list = toolResults.list_reminders.reminders || [];
    summary = list.length
      ? ['Your upcoming reminders:', '', ...list.map((r) => `- ${formatInTimeZone(r.dueAt, r.timezone)} — ${r.title}${r.overdue ? ' (overdue)' : ''}`)].join('\n')
      : 'You have no upcoming reminders.';
  } else if (toolResults.list_calendar_events || toolResults.search_calendar_events) {
    const result = toolResults.list_calendar_events || toolResults.search_calendar_events;
    const list = result.events || [];
    summary = list.length
      ? ['Calendar events:', '', ...list.map((e) => `- ${e.allDay ? 'All day' : formatInTimeZone(e.start, e.timeZone || (task.userId ? userSettings.getTimezone(task.userId) : 'Asia/Kolkata'))} — ${e.title}${e.location ? ` (${e.location})` : ''}`)].join('\n')
      : 'No calendar events found for that period.';
  } else if (toolResults.instagram_performance || toolResults.youtube_performance) {
    const p = (toolResults.instagram_performance || toolResults.youtube_performance).performance;
    if (toolResults.instagram_performance) {
      const a = p.account;
      const lines = [
        `**Instagram @${a.username || a.id}** — ${a.followersCount ?? 'unknown'} followers, ${a.followsCount ?? 'unknown'} following, ${a.mediaCount ?? 'unknown'} posts.`,
        '',
        `Average engagement per recent post: ${p.averageEngagementPerPost ?? 'unavailable'}${p.engagementRatePercent !== null ? ` (${p.engagementRatePercent}% of followers)` : ''}.`,
        '',
        'Top recent posts (likes + comments, from Meta):',
        ...p.topMedia.map((m) => `- ${m.engagement} — ${(m.caption || '(no caption)').slice(0, 80)}${m.permalink ? ` (${m.permalink})` : ''}`),
        '',
        ...p.notes.map((n) => `_${n}_`),
      ];
      summary = lines.join('\n');
    } else {
      const c = p.channel;
      const lines = [
        `**YouTube "${c.title}"** — ${c.subscribersHidden ? 'subscriber count hidden' : `${c.subscriberCount ?? 'unknown'} subscribers`}, ${c.viewCount ?? 'unknown'} total views, ${c.videoCount ?? 'unknown'} videos.`,
        '',
        `Average views per recent video: ${p.averageViewsPerVideo ?? 'unavailable'}.`,
        '',
        'Top recent videos (views, from YouTube):',
        ...p.topVideos.map((v) => `- ${v.viewCount ?? 'unknown'} views — ${v.title} (${v.url})`),
      ];
      if (p.analytics?.available) {
        const t = p.analytics.daily.totals;
        lines.push('', `Analytics ${p.analytics.startDate} → ${p.analytics.endDate}: ${t.views ?? 0} views, ${t.estimatedMinutesWatched ?? 0} watch minutes, +${t.subscribersGained ?? 0}/−${t.subscribersLost ?? 0} subscribers.`);
      }
      lines.push('', ...p.notes.map((n) => `_${n}_`));
      summary = lines.join('\n');
    }
  } else if (toolResults.instagram_account) {
    const a = toolResults.instagram_account.account;
    summary = `Instagram @${a.username || a.id}${a.name ? ` (${a.name})` : ''}: ${a.followersCount ?? 'unknown'} followers, ${a.followsCount ?? 'unknown'} following, ${a.mediaCount ?? 'unknown'} posts.`;
  } else if (toolResults.instagram_media) {
    const media = toolResults.instagram_media.media || [];
    summary = media.length
      ? ['Your recent Instagram media:', '', ...media.map((m) => `- ${m.mediaType || 'MEDIA'} · ${m.likeCount ?? '?'} likes · ${m.commentsCount ?? '?'} comments — ${(m.caption || '(no caption)').slice(0, 80)}${m.permalink ? ` (${m.permalink})` : ''}`)].join('\n')
      : 'No Instagram media found on the connected account.';
  } else if (toolResults.youtube_channel) {
    const c = toolResults.youtube_channel.channel;
    summary = `YouTube channel "${c.title}": ${c.subscribersHidden ? 'subscriber count hidden' : `${c.subscriberCount ?? 'unknown'} subscribers`}, ${c.viewCount ?? 'unknown'} total views, ${c.videoCount ?? 'unknown'} videos.`;
  } else if (toolResults.youtube_videos) {
    const videos = toolResults.youtube_videos.videos || [];
    summary = videos.length
      ? ['Your YouTube videos:', '', ...videos.map((v) => `- ${v.title} — ${v.viewCount ?? '?'} views, ${v.likeCount ?? '?'} likes (${v.privacyStatus || 'privacy unknown'}) ${v.url}`)].join('\n')
      : 'No videos found on the connected channel.';
  } else if (toolResults.youtube_analytics) {
    const a = toolResults.youtube_analytics.analytics;
    summary = a.available
      ? `YouTube Analytics ${a.startDate} → ${a.endDate}: ${a.daily.totals.views ?? 0} views, ${a.daily.totals.estimatedMinutesWatched ?? 0} watch minutes, +${a.daily.totals.subscribersGained ?? 0}/−${a.daily.totals.subscribersLost ?? 0} subscribers.`
      : `YouTube Analytics unavailable: ${a.reason}`;
  } else if (toolResults.generate_youtube_metadata) {
    const r = toolResults.generate_youtube_metadata;
    summary = `Here is the prepared YouTube metadata${r.video ? ` for "${r.video.title}"` : ''} (draft only — nothing was uploaded or changed):\n\n${r.metadata}${r.degraded ? `\n\n_(Template fallback — AI unavailable: ${r.providerError?.message || 'provider error'})_` : ''}`;
  } else if (toolResults.generate_caption) {
    const r = toolResults.generate_caption;
    summary = `Here is a caption draft (nothing was posted):\n\n${r.caption}${r.degraded ? `\n\n_(Template fallback — AI unavailable: ${r.providerError?.message || 'provider error'})_` : ''}`;
  } else if (toolResults.generate_hashtags) {
    const r = toolResults.generate_hashtags;
    summary = `Hashtag draft (nothing was posted):\n\n${(r.hashtags || []).join(' ')}${r.degraded ? `\n\n_(Template fallback — AI unavailable)_` : ''}`;
  } else if (toolResults.generate_content_ideas) {
    const r = toolResults.generate_content_ideas;
    summary = `Content ideas (draft only):\n\n${r.ideas}${r.degraded ? `\n\n_(Template fallback — AI unavailable: ${r.providerError?.message || 'provider error'})_` : ''}`;
  } else if (toolResults.draft_comment) {
    const r = toolResults.draft_comment;
    summary = `Comment draft (nothing was posted):\n\n${r.draft}${r.degraded ? `\n\n_(Template fallback — AI unavailable)_` : ''}`;
  } else if (toolResults.dev_code_assist) {
    const r = toolResults.dev_code_assist;
    summary = `${r.answer}${r.degraded ? '\n\n_(Structured guidance — AI provider unavailable; nothing here was run or verified.)_' : ''}`;
  } else if (toolResults.dev_git_status) {
    const r = toolResults.dev_git_status;
    summary = r.clean
      ? `Git status in "${r.project.name}" (branch ${r.branch || 'detached HEAD'}): working tree clean, nothing to commit.`
      : [`Git status in "${r.project.name}" (branch ${r.branch || 'detached HEAD'}): ${r.files.length} changed file(s):`, '',
        ...r.files.slice(0, 50).map((f) => `- ${f.status.trim() || 'modified'} ${f.path}`)].join('\n');
  } else if (toolResults.dev_git_diff) {
    const r = toolResults.dev_git_diff;
    summary = r.diff.trim()
      ? `Git diff in "${r.project.name}"${r.staged ? ' (staged)' : ''}:\n\n\`\`\`diff\n${r.diff.slice(0, 8000)}\n\`\`\`${r.truncated ? '\n\n_(diff truncated)_' : ''}`
      : `No ${r.staged ? 'staged ' : ''}changes to diff in "${r.project.name}".`;
  } else if (toolResults.dev_git_log) {
    const r = toolResults.dev_git_log;
    summary = r.commits.length
      ? [`Recent commits in "${r.project.name}":`, '', ...r.commits.map((c) => `- ${c.shortHash} ${c.subject} (${c.author})`)].join('\n')
      : (r.note || `No commits yet in "${r.project.name}".`);
  } else if (toolResults.dev_search_code) {
    const r = toolResults.dev_search_code;
    summary = r.results.length
      ? [`Found ${r.matchCount} match(es) for "${r.query}" in "${r.project.name}" (${r.filesScanned} files searched):`, '',
        ...r.results.slice(0, 30).map((m) => `- ${m.path}:${m.line} — ${m.text}`),
        ...(r.truncated ? ['', '_(more matches exist — results capped)_'] : [])].join('\n')
      : `No matches for "${r.query}" in "${r.project.name}" (${r.filesScanned} files searched; secret/dependency folders are never searched).`;
  } else if (toolResults.dev_read_file) {
    const r = toolResults.dev_read_file;
    summary = `${r.path} in "${r.project.name}" (${r.lines} lines):\n\n\`\`\`${r.language}\n${r.content.slice(0, 8000)}\n\`\`\``;
  } else if (toolResults.dev_analyse_project) {
    summary = toolResults.dev_analyse_project.summary;
  } else if (toolResults.list_documents) {
    const r = toolResults.list_documents;
    summary = r.documents.length
      ? [`You have ${r.documents.length} document(s) (${Math.round(r.usage.bytes / 1024)} KB of ${Math.round(r.usage.quotaBytes / 1048576)} MB):`, '',
        ...r.documents.slice(0, 30).map((d) => `- ${d.name} (${d.format.toUpperCase()}, ${Math.round(d.size / 1024)} KB${d.folderName ? `, folder: ${d.folderName}` : ''})`)].join('\n')
      : 'Your document library is empty. Upload a PDF, DOCX, TXT, MD, CSV, XLSX or JSON file in the Documents workspace.';
  } else if (toolResults.search_documents) {
    const r = toolResults.search_documents;
    summary = r.results.length
      ? [`Found "${r.query}" in ${r.total} document(s):`, '',
        ...r.results.slice(0, 15).map((m) => `- **${m.document.name}**${m.section ? ` (${m.section})` : ''}: ${m.snippet}`)].join('\n')
      : `No document in your library mentions "${r.query}".`;
  } else if (toolResults.read_document) {
    const r = toolResults.read_document;
    summary = r.text
      ? `**${r.document.name}**:\n\n${r.text}${r.truncated ? '\n\n_(truncated — open it in the Documents workspace for the full text)_' : ''}`
      : `**${r.document.name}** has no extracted text. ${r.note || ''}`;
  } else if (toolResults.summarise_document) {
    const r = toolResults.summarise_document;
    summary = r.summary
      ? `Summary of **${r.document.name}**:\n\n${r.summary}${r.degraded ? `\n\n_(Extractive summary — AI provider unavailable${r.providerError ? `: ${r.providerError.message}` : ''})_` : ''}`
      : `Could not summarise **${r.document.name}**: ${r.note || 'no extracted text.'}`;
  } else if (toolResults.ask_documents) {
    const r = toolResults.ask_documents;
    summary = r.answer
      ? `${r.answer}\n\nSources: ${r.citations.map((c) => `[${c.ref}] ${c.documentName} (${c.section})`).join('; ')}${r.degraded ? '\n\n_(Relevant passages shown directly — AI provider unavailable)_' : ''}`
      : (r.note || 'No answer could be grounded in your documents.');
  } else if (toolResults.compare_documents) {
    const r = toolResults.compare_documents;
    summary = `${r.comparison}${r.degraded ? '\n\n_(Structured comparison — AI provider unavailable)_' : ''}`;
  } else if (toolResults.extract_document_info) {
    const r = toolResults.extract_document_info;
    const lines = [
      r.dates.length ? `- Dates: ${r.dates.join(', ')}` : null,
      r.amounts.length ? `- Amounts: ${r.amounts.join(', ')}` : null,
      r.emails.length ? `- Emails: ${r.emails.join(', ')}` : null,
      r.names.length ? `- Names: ${r.names.join(', ')}` : null,
    ].filter(Boolean);
    summary = lines.length
      ? `Key information in **${r.document.name}**:\n\n${lines.join('\n')}${r.degraded ? `\n\n_(Local pattern extraction — AI provider unavailable)_` : ''}`
      : `No dates, amounts, emails or names were found in **${r.document.name}**.${r.note ? ` ${r.note}` : ''}`;
  } else if (toolResults.list_memories) {
    const list = toolResults.list_memories.memories || [];
    summary = list.length
      ? ['Your saved memories:', '', ...list.map((m) => `- **${m.key}**: ${m.value}${m.category ? ` (${m.category})` : ''}`)].join('\n')
      : 'You have no saved memories yet. Memories are saved only after you approve them on the chat memory card or in Settings → Memory.';
  } else if (toolResults.prepare_message) {
    const draft = toolResults.prepare_message;
    summary = draft.draft
      ? `Here is the draft${draft.recipient ? ` for ${draft.recipient}` : ''}:\n\n${draft.draft}`
      : draft.error || 'Could not draft the message.';
  } else if (collectedSources.length) {
    const lines = [`Found ${collectedSources.length} source${collectedSources.length === 1 ? '' : 's'}:`];
    for (const s of collectedSources) lines.push(`- [${s.title || s.url}](${s.url})${s.snippet ? ` — ${s.snippet}` : ''}`);
    summary = lines.join('\n');
  } else {
    summary = 'The task ran, but no results were collected.';
  }
  const finished = tasks.updateTask(taskId, {
    status: 'completed',
    currentStep: 'Done',
    currentTool: null,
    toolResults,
    summary,
    sources,
  });
  setPipeline(taskId, 'completed');
  return tasks.getTask(taskId) || finished;
}

// Plain-answer tasks: no tools, just the normal chat brain (with the
// user's memories, like any other chat).
async function finishWithAnswer(taskId, memories) {
  const task = tasks.getTask(taskId);
  if (!task) return null;
  tasks.updateTask(taskId, { status: 'running', currentStep: 'Answering', totalSteps: 1, stepIndex: 0 });
  try {
    const reply = await getAIResponse(task.instruction, [], [], memories);
    const doneTask = tasks.updateTask(taskId, { status: 'completed', currentStep: 'Done', summary: reply, sources: [] });
    setPipeline(taskId, 'completed');
    return tasks.getTask(taskId) || doneTask;
  } catch (err) {
    return tasks.updateTask(taskId, { status: 'failed', errorMessage: `Could not answer: ${err.message}` });
  }
}

// Resume a task the user approved. Runs only the remaining gated
// steps (the world-changing ones the executor paused before).
// Idempotent: a task that already sent (toolResults.send_whatsapp
// status 'sent') completes again with the same result and never
// sends twice — a double approve or a retry after success cannot
// duplicate the message. A send whose outcome is 'uncertain' fails
// the task honestly instead of claiming success or retrying blindly.
async function finishApprovedTask(taskId) {
  return tasks.enqueue(async () => {
    const task = tasks.getTask(taskId);
    if (!task || task.status !== 'running') return task;
    setPipeline(taskId, 'executing_approved');
    const toolResults = { ...(task.toolResults || {}) };
    const steps = Array.isArray(task.steps) ? task.steps.map((s) => ({ ...s })) : [];
    const found = findSendStep(task.plan);
    const sendStep = found?.step;

    // Phase 4 gated step approved: run exactly the bound payload.
    // Idempotent: a recorded result completes again, never repeats.
    const phase4Step = findPhase4Step(task.plan) || findPhase5Step(task.plan) || findPhase6Step(task.plan) || findPhase7Step(task.plan);
    if (!sendStep && phase4Step) {
      if (toolResults[phase4Step.tool] !== undefined) {
        return tasks.updateTask(taskId, {
          status: 'completed', currentStep: 'Done', currentTool: null, toolResults, steps,
          summary: task.summary || 'Already done earlier — not repeated.',
          errorMessage: null,
        });
      }
      const tz = task.userId ? userSettings.getTimezone(task.userId) : 'Asia/Kolkata';
      try {
        const result = await withTimeout(
          runTool(phase4Step.tool, { ...(phase4Step.args || {}), approved: true, userId: task.userId || null }),
          STEP_TIMEOUT_MS, phase4Step.tool
        );
        toolResults[phase4Step.tool] = result;
        const idx = steps.findIndex((st) => st.tool === phase4Step.tool);
        if (idx >= 0) steps[idx] = { ...steps[idx], status: 'completed', result };
        const summary =
          phase4Step.tool === 'create_reminder'
            ? `Reminder set: "${result.reminder.title}" on ${formatInTimeZone(result.reminder.dueAt, tz)} (${tz})${result.reminder.recurrence?.type !== 'none' ? `, repeating ${result.reminder.recurrence.type}` : ''}.`
            : phase4Step.tool === 'create_task'
              ? `Task created: "${result.task.title}" (${result.task.priority} priority, ${result.task.category})${result.task.deadline ? `, due ${formatInTimeZone(result.task.deadline, tz)} (${tz})` : ''}.`
              : phase4Step.tool === 'complete_task'
                ? `Done: "${result.task.title}" marked complete.`
                : phase4Step.tool === 'create_calendar_event'
                  ? `Event created: "${result.event.title}" on ${formatInTimeZone(result.event.start, tz)} (${tz}).`
                  : phase4Step.tool === 'update_calendar_event'
                    ? `Event moved: "${result.event.title}" is now on ${formatInTimeZone(result.event.start, tz)} (${tz}).`
                    : phase4Step.tool === 'cancel_calendar_event'
                      ? `Event cancelled: "${result.title || phase4Step.args.title || 'the event'}".`
                      : phase4Step.tool === 'publish_instagram'
                        ? `Published to Instagram (media ${result.mediaId})${result.permalink ? `: ${result.permalink}` : ''}.`
                        : phase4Step.tool === 'post_instagram_comment'
                          ? `Comment posted on Instagram (comment ${result.commentId}).`
                          : phase4Step.tool === 'upload_youtube_video'
                            ? `Uploaded to YouTube: "${result.title}" (${result.privacyStatus}) — ${result.url}. ${result.note || ''}`
                            : phase4Step.tool === 'update_youtube_metadata'
                              ? `YouTube metadata updated: "${result.video.title}" is now ${result.video.privacyStatus || ''} — ${result.video.url}.`
                              : phase4Step.tool === 'set_youtube_thumbnail'
                                ? `Thumbnail set for YouTube video ${result.videoId}.`
                                : phase4Step.tool === 'dev_run_command'
                                  ? result.success
                                    ? `Command finished in "${result.project.name}": ${result.command} (exit 0${result.testCounts ? `, tests ${result.testCounts.passed}/${result.testCounts.total} passed` : ''}).\n\n\`\`\`\n${(result.stdout || result.stderr).slice(-4000)}\n\`\`\``
                                    : `Command ${result.timedOut ? 'timed out' : `failed (exit ${result.exitCode})`} in "${result.project.name}": ${result.command}${result.testCounts ? ` — tests ${result.testCounts.passed}/${result.testCounts.total} passed, ${result.testCounts.failed} failed` : ''}.\n\n\`\`\`\n${(result.stderr || result.stdout).slice(-4000)}\n\`\`\``
                                  : phase4Step.tool === 'dev_apply_edit' || phase4Step.tool === 'dev_create_file'
                                    ? `${result.isNewFile ? 'Created' : 'Edited'} ${result.path} in "${result.project.name}"${result.backupPath ? ' (backup of the previous version kept)' : ''}.`
                                    : phase4Step.tool === 'dev_git_commit'
                                      ? `Committed ${result.files.length} file(s) in "${result.project.name}" on ${result.branch}: ${result.commit} — "${result.message}". Nothing was pushed.`
                                      : phase4Step.tool === 'dev_git_push'
                                        ? `Pushed "${result.branch}" to ${result.remote} (${result.remoteUrl}) from "${result.project.name}".`
                                        : phase4Step.tool === 'dev_git_branch'
                                          ? `Created branch "${result.name}" in "${result.project.name}" (not switched).`
                                          : phase4Step.tool === 'delete_document'
                                            ? `Moved "${result.document.name}" to trash. You can restore it (undo) from Trash in the Documents workspace.`
                                            : phase4Step.tool === 'move_document'
                                              ? `Moved "${result.document.name}" to ${result.document.folderName ? `folder "${result.document.folderName}"` : 'the library root'}.`
                                              : phase4Step.tool === 'rename_document'
                                                ? `Renamed the document to "${result.document.name}".`
                                                : phase4Step.tool === 'create_document'
                                                  ? `Created "${result.document.name}" in your document library (${result.document.format.toUpperCase()}, ${result.document.size} bytes). Open it in the Documents workspace to read or download it.`
                                                  : 'Done.';
        const verification = verificationFor(phase4Step.tool, result);
        toolResults.verification = verification;
        recordActivity(task, 'orchestration.executed', verification.verified ? 'success' : 'info',
          verificationLine(verification));
        const doneTask = tasks.updateTask(taskId, {
          status: 'completed', currentStep: 'Done', currentTool: null, toolResults, steps,
          summary: `${summary}\n\n${verificationLine(verification)}`, errorMessage: null,
          verification,
        });
        setPipeline(taskId, 'completed');
        return tasks.getTask(taskId) || doneTask;
      } catch (err) {
        const idx = steps.findIndex((st) => st.tool === phase4Step.tool);
        if (idx >= 0) steps[idx] = { ...steps[idx], status: 'failed', error: err.message };
        const recovery = classifyError(err, phase4Step.tool);
        recordActivity(task, 'orchestration.execution_failed', 'failed', `${phase4Step.tool}: ${err.message}`, err.message);
        const failedTask = tasks.updateTask(taskId, {
          status: 'failed', currentStep: 'Failed', currentTool: null, toolResults, steps,
          errorMessage: `Could not complete that: ${err.message} Nothing was changed. ${recovery.guidance}`,
          recovery: { ...recovery, failedStep: phase4Step.tool, partialResults: true },
        });
        setPipeline(taskId, 'failed');
        return tasks.getTask(taskId) || failedTask;
      }
    }

    // manage_email approved: run exactly the bound item list.
    const manageStep = (task.plan?.steps || []).find((st) => st.tool === 'manage_email');
    if (!sendStep && manageStep) {
      if (toolResults.manage_email?.affected !== undefined) {
        return tasks.updateTask(taskId, {
          status: 'completed', currentStep: 'Done', currentTool: null, toolResults,
          summary: task.summary || `Already done: ${toolResults.manage_email.action} applied to ${toolResults.manage_email.affected} email(s). Not repeated.`,
          errorMessage: null,
        });
      }
      const items = (manageStep.args?.items || []).map((i) => ({ folder: i.folder, uid: i.uid }));
      if (!items.length) {
        return tasks.updateTask(taskId, {
          status: 'failed', currentStep: 'Failed', currentTool: null, toolResults, steps,
          errorMessage: 'No emails were bound to this approval, so nothing was changed.',
        });
      }
      try {
        const result = await withTimeout(
          runTool('manage_email', { action: manageStep.args.action, items, targetFolder: manageStep.args.targetFolder || '', approved: true, userId: task.userId || null }),
          STEP_TIMEOUT_MS, 'Manage email'
        );
        toolResults.manage_email = result;
        const verification = verificationFor('manage_email', result);
        toolResults.verification = verification;
        recordActivity(task, 'orchestration.executed', 'success', verificationLine(verification));
        const mIdx = steps.findIndex((st) => st.tool === 'manage_email');
        if (mIdx >= 0) steps[mIdx] = { ...steps[mIdx], status: 'completed', result };
        const doneTask = tasks.updateTask(taskId, {
          status: 'completed', currentStep: 'Done', currentTool: null, toolResults, steps,
          summary: `${result.action} applied to ${result.affected} email${result.affected === 1 ? '' : 's'}${result.destination ? ` (destination: ${result.destination})` : ''}.\n\n${verificationLine(verification)}`,
          errorMessage: null, verification,
        });
        setPipeline(taskId, 'completed');
        return tasks.getTask(taskId) || doneTask;
      } catch (err) {
        return tasks.updateTask(taskId, {
          status: 'failed', currentStep: 'Failed', currentTool: null, toolResults, steps,
          errorMessage: `Could not ${manageStep.args.action} the emails: ${err.message}`,
        });
      }
    }

    // No send step (prepare-only task, e.g. a draft with no send
    // requested): the honest behaviour — the preparation is kept,
    // the action itself was never planned, nothing was sent.
    if (!sendStep) {
      const draft = toolResults.prepare_message?.draft || '';
      const action = task.approvalDescription || 'the requested action';
      const note = draft
        ? `Approved. Here is what was prepared:\n\n${draft}\n\nNote: ${action} is not connected in Stage 4 yet — nothing was sent. The draft above is ready to copy.`
        : `Approved, but ${action} is not connected in Stage 4 yet — nothing was sent or changed.`;
      return tasks.updateTask(taskId, {
        status: 'completed',
        currentStep: 'Done',
        currentTool: null,
        summary: task.summary || note,
        errorMessage: null,
      });
    }

    // Already sent? Complete with the recorded result — never resend.
    if (toolResults[found.resultKey]?.status === 'sent') {
      const sent = toolResults[found.resultKey];
      return tasks.updateTask(taskId, {
        status: 'completed',
        currentStep: 'Done',
        currentTool: null,
        toolResults,
        summary:
          task.summary ||
          (found.channel === 'email'
            ? `Sent an email to ${sent.to} (subject: ${sent.subject || ''}).`
            : `Sent via WhatsApp to ${sent.to}${sent.phone ? ` (${sent.phone})` : ''}.`),
        errorMessage: null,
      });
    }
    // The approved version is what gets sent: the draft may have
    // been edited on the approval card, so read the recipient and
    // message from it (falling back to the plan step), not from the
    // pre-edit plan.
    const draft = toolResults.prepare_message || {};
    const recipient = (draft.recipient || sendStep.args?.recipient || '').trim();
    const message = (draft.draft || sendStep.args?.message || '').trim();
    const subject = (draft.subject || sendStep.args?.subject || '').trim() || email.DEFAULT_SUBJECT;
    const log = Array.isArray(toolResults.send_log) ? [...toolResults.send_log] : [];
    const fail = (errorMessage, patch = {}) => {
      const uncertain = /uncertain|may already have been delivered/i.test(errorMessage);
      const recovery = {
        ...classifyError(new Error(errorMessage), sendStep.tool),
        // A send is never auto-retried; an uncertain send must not
        // be retried at all until the user checks delivery.
        retryable: false,
        guidance: uncertain
          ? 'Do not retry yet: check whether the message was delivered first, to avoid sending twice.'
          : classifyError(new Error(errorMessage), sendStep.tool).guidance,
        failedStep: sendStep.tool, partialResults: true, uncertain,
      };
      recordActivity(task, 'orchestration.execution_failed', 'failed', errorMessage, errorMessage);
      const failedTask = tasks.updateTask(taskId, {
        status: 'failed',
        currentStep: 'Failed',
        currentTool: null,
        toolResults: { ...toolResults, send_log: log },
        steps,
        errorMessage,
        recovery,
        ...patch,
      });
      setPipeline(taskId, 'failed');
      return tasks.getTask(taskId) || failedTask;
    };

    if (!message) {
      return fail('Nothing to send — the message is empty. Edit the draft and approve again.');
    }
    if (!recipient && !sendStep.args?.phone) {
      return fail('No recipient — name the contact or give their number, then approve again.');
    }

    // Re-validate the (possibly edited) recipient now: the number
    // on the card may be stale. An unresolvable recipient bounces
    // the task back to awaiting_approval with the problem attached,
    // so the user can fix it and approve the corrected version.
    // Re-validate the (possibly edited) recipient now: the number /
    // address on the card may be stale. An unresolvable recipient
    // bounces the task back to awaiting_approval with the problem
    // attached, so the user can fix it and approve the corrected
    // version.
    const contact =
      found.channel === 'email'
        ? await resolveEmailSend(task, { ...sendStep, args: { ...sendStep.args, recipient, subject, message, cc: draft.cc !== undefined ? draft.cc : sendStep.args?.cc, bcc: draft.bcc !== undefined ? draft.bcc : sendStep.args?.bcc } }, toolResults)
        : await resolveSendContact(task, { ...sendStep, args: { ...sendStep.args, recipient, message } }, toolResults);
    if (contact.failed || (contact.contact && contact.contact.status !== 'resolved')) {
      const status = contact.contact?.status;
      const detail =
        contact.failed ||
        (found.channel === 'email'
          ? `Could not confirm the email recipient "${recipient}"${contact.contact?.detail ? ` — ${contact.contact.detail}` : ''}. Edit the recipient, then approve again.`
          : status === 'ambiguous'
            ? (contact.contact?.detail ||
              `More than one contact matches "${recipient}" — edit the recipient to the exact name or phone number, then approve again.`)
            : status === 'not_found'
              ? `No WhatsApp contact named "${recipient}" was found — edit the recipient or enter their phone number, then approve again.`
              : `Could not confirm a WhatsApp contact for "${recipient}"${contact.contact?.detail ? ` — ${contact.contact.detail}` : ''}. Edit the recipient or enter their phone number, then approve again.`);
      toolResults[found.contactKey] = contact.contact || { status: 'uncertain', detail };
      return tasks.updateTask(taskId, {
        status: 'awaiting_approval',
        currentStep: 'Waiting for your approval',
        approvalRequired: true,
        approvedAt: null,
        toolResults,
        steps,
        errorMessage: detail,
      });
    }
    const phone = contact.contact?.phone || sendStep.args?.phone || '';

    // Durable duplicate-send guard: if a previous attempt for this
    // task already sent (or crashed mid-send with unknown outcome),
    // never send again.
    const journalEntry = sendJournal.lookup(taskId, found.channel, task.userId || undefined);
    if (journalEntry && journalEntry.status === 'sent') {
      return tasks.updateTask(taskId, {
        status: 'completed', currentStep: 'Done', currentTool: null, toolResults, steps,
        summary: task.summary || `Already sent via ${found.label} earlier — not sent again.`,
        errorMessage: null,
      });
    }
    if (journalEntry && journalEntry.status === 'attempting') {
      return fail(
        `A previous ${found.sendNoun} attempt for this task did not record its outcome (the backend may have stopped mid-send), so it may already have been delivered. Check before sending again — it was NOT resent.`
      );
    }

    // Run the send — the only gated step. approved:true is passed
    // only here, on the approved path; the tool refuses without it.
    const stepIdx = steps.findIndex((s) => s.tool === sendStep.tool);
    if (stepIdx >= 0) steps[stepIdx] = { ...steps[stepIdx], status: 'running' };
    tasks.updateTask(taskId, { currentStep: `Sending via ${found.label}`, currentTool: sendStep.tool, steps: steps.map((s) => ({ ...s })) });
    let result;
    try {
      const sendArgs =
        found.channel === 'email'
          ? { recipient, cc: contact.cc || '', bcc: contact.bcc || '', subject, message, attachments: contact.attachments || [], approved: true, userId: task.userId || null }
          : { recipient, message, phone, approved: true };
      sendJournal.recordAttempt({ taskId, channel: found.channel, recipient, message, userId: task.userId || undefined });
      result = await withTimeout(
        runTool(sendStep.tool, sendArgs),
        STEP_TIMEOUT_MS,
        `Send ${found.sendNoun}`
      );
      sendJournal.recordOutcome({ taskId, channel: found.channel, status: result.status || 'unknown', detail: result.detail || '', userId: task.userId || undefined });
    } catch (err) {
      sendJournal.recordOutcome({ taskId, channel: found.channel, status: 'failed', detail: err.message, userId: task.userId || undefined });
      if (stepIdx >= 0) {
        steps[stepIdx] = { ...steps[stepIdx], status: 'failed', error: err.message };
      }
      log.push({ at: new Date().toISOString(), to: recipient, phone: phone || null, status: 'failed', detail: err.message });
      sendHistory.record(task.userId, {
        channel: found.channel, recipient, phone: phone || null,
        subject: found.channel === 'email' ? subject : null, message,
        status: 'failed', detail: err.message, taskId,
      });
      return fail(`Could not send the ${found.sendNoun}: ${err.message}`);
    }

    toolResults[found.resultKey] = result;
    log.push({
      at: result.sentAt || new Date().toISOString(),
      to: result.to,
      phone: result.phone || phone || null,
      status: result.status,
      detail: result.detail || '',
    });
    toolResults.send_log = log;
    sendHistory.record(task.userId, {
      channel: found.channel, recipient: result.to || recipient, phone: result.phone || phone || null,
      subject: found.channel === 'email' ? (result.subject || subject) : null, message,
      status: result.status, detail: result.detail || '', at: result.sentAt || null, taskId,
      attachments: result.attachments || [],
    });
    if (stepIdx >= 0) {
      steps[stepIdx] = { ...steps[stepIdx], status: result.status === 'sent' ? 'completed' : 'failed', result };
    }
    if (result.status !== 'sent') {
      return fail(
        result.status === 'uncertain'
          ? `${found.label} send status is uncertain: ${result.detail || 'delivery could not be confirmed'}. Check before retrying, to avoid sending twice.`
          : `${found.label} send failed: ${result.detail || 'unknown error'}`
      );
    }
    const verification = verificationFor(sendStep.tool, result);
    toolResults.verification = verification;
    recordActivity(task, 'orchestration.executed', 'success', verificationLine(verification));
    const doneTask = tasks.updateTask(taskId, {
      status: 'completed',
      currentStep: 'Done',
      currentTool: null,
      toolResults,
      steps,
      summary:
        (found.channel === 'email'
          ? `Sent an email to ${result.to} at ${new Date(result.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (subject: ${result.subject || subject}):\n\n${message}`
          : `Sent via WhatsApp to ${result.to}${result.phone ? ` (${result.phone})` : ''} at ${new Date(result.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}:\n\n${message}`)
        + `\n\n${verificationLine(verification)}`,
      sources: task.sources || [],
      errorMessage: null,
      verification,
    });
    setPipeline(taskId, 'completed');
    return tasks.getTask(taskId) || doneTask;
  });
}

module.exports = { executeTask, finishApprovedTask, ensureSources, refreshContactResolution };
