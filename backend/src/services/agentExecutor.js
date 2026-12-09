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
const { planTask } = require('./agentPlanner');
const { getTool, runTool } = require('./agentTools');
const { getAIResponse } = require('./aiService');
const { listMemories } = require('./memoryService');
const { rankMemories } = require('./memoryRetrieval');
const whatsapp = require('./whatsappService');
const email = require('./emailService');
const tasks = require('./agentTasks');

const STEP_TIMEOUT_MS = 120000;
const PLAN_TIMEOUT_MS = 120000;

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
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

async function relevantMemories(instruction) {
  try {
    const all = await listMemories({ limit: 200 });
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
    const memories = await relevantMemories(task.instruction);
    let plan;
    try {
      // Planning itself is time-boxed: planTask has its own 45s
      // timeout + 1 retry (worst case ~91s), and this outer 120s
      // bound is the backstop so a hung planner can never stall the
      // serial queue indefinitely. planTask falls back to its rule
      // planner on ordinary Groq failures; only a hard timeout here
      // fails the task.
      plan = await withTimeout(planTask(task.instruction, memories), PLAN_TIMEOUT_MS, 'Planning');
    } catch (err) {
      tasks.updateTask(taskId, { status: 'failed', errorMessage: `Could not plan the task: ${err.message}` });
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
      steps,
    });

    // No tool steps: either a plain answer, or a sensitive request
    // with nothing safe to prepare — both go through the right path.
    if (!steps.length) {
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
      if (tool && !tool.readOnly) {
        return pauseForApproval(taskId, plan, steps, toolResults, collectedSources);
      }
      tasks.updateTask(taskId, {
        currentStep: step.purpose || step.tool,
        currentTool: step.tool,
        stepIndex: i,
        steps: steps.map((s, idx) => ({ ...s, status: idx < i ? s.status : idx === i ? 'running' : 'pending' })),
      });
      try {
        const args = { ...(step.args || {}) };
        if (step.tool === 'summarize_results') {
          args.instruction = task.instruction;
          args.sources = collectedSources;
        }
        const result = await withTimeout(runTool(step.tool, args), STEP_TIMEOUT_MS, `Step "${step.purpose || step.tool}"`);
        step.status = 'completed';
        step.result = result;
        toolResults[step.tool] = result;
        collectedSources.push(...sourcesFromStep(step.tool, result));
      } catch (err) {
        step.status = 'failed';
        step.error = err.message;
        tasks.updateTask(taskId, {
          steps,
          status: 'failed',
          errorMessage: `Step "${step.purpose || step.tool}" failed: ${err.message}`,
          toolResults,
        });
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
async function resolveSendContact(task, sendStep, toolResults) {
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
  const draft = toolResults.prepare_message || {};
  const recipient = ((sendStep.args && sendStep.args.recipient) || draft.recipient || '').trim();
  const subject = ((sendStep.args && sendStep.args.subject) || draft.subject || '').trim() || email.DEFAULT_SUBJECT;
  const message = ((sendStep.args && sendStep.args.message) || draft.draft || '').trim();
  if (!recipient) {
    return { failed: 'I could not tell which email address to send this to. Please give an email address.' };
  }
  if (!email.isValidEmailAddress(recipient)) {
    return { failed: `"${recipient}" does not look like a valid email address.` };
  }
  if (!email.isConfigured()) {
    return { failed: email.SETUP_GUIDANCE };
  }
  return { contact: { status: 'resolved', name: recipient }, recipient, subject, message };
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
      results.prepare_message = { ...(results.prepare_message || {}), subject: resolved.subject };
    }
    if (resolved.phone) synced.phone = resolved.phone;
    sendStep.args = synced;
    const sIdx = steps.findIndex((s) => s.tool === sendStep.tool);
    if (sIdx >= 0) steps[sIdx] = { ...steps[sIdx], args: { ...synced } };
  }
  return tasks.updateTask(taskId, {
    status: 'awaiting_approval',
    currentStep: 'Waiting for your approval',
    approvalRequired: true,
    approvalDescription: plan.approvalDescription || task.approvalDescription || '',
    plan,
    toolResults: results,
    sources: collectedSources,
    steps,
  });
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
  return tasks.updateTask(taskId, {
    status: 'completed',
    currentStep: 'Done',
    currentTool: null,
    toolResults,
    summary,
    sources,
  });
}

// Plain-answer tasks: no tools, just the normal chat brain (with the
// user's memories, like any other chat).
async function finishWithAnswer(taskId, memories) {
  const task = tasks.getTask(taskId);
  if (!task) return null;
  tasks.updateTask(taskId, { status: 'running', currentStep: 'Answering', totalSteps: 1, stepIndex: 0 });
  try {
    const reply = await getAIResponse(task.instruction, [], [], memories);
    return tasks.updateTask(taskId, { status: 'completed', currentStep: 'Done', summary: reply, sources: [] });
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
    const toolResults = { ...(task.toolResults || {}) };
    const steps = Array.isArray(task.steps) ? task.steps.map((s) => ({ ...s })) : [];
    const found = findSendStep(task.plan);
    const sendStep = found?.step;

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
    const fail = (errorMessage, patch = {}) =>
      tasks.updateTask(taskId, {
        status: 'failed',
        currentStep: 'Failed',
        currentTool: null,
        toolResults: { ...toolResults, send_log: log },
        steps,
        errorMessage,
        ...patch,
      });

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
        ? await resolveEmailSend(task, { ...sendStep, args: { ...sendStep.args, recipient, subject, message } }, toolResults)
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

    // Run the send — the only gated step. approved:true is passed
    // only here, on the approved path; the tool refuses without it.
    const stepIdx = steps.findIndex((s) => s.tool === sendStep.tool);
    if (stepIdx >= 0) steps[stepIdx] = { ...steps[stepIdx], status: 'running' };
    tasks.updateTask(taskId, { currentStep: `Sending via ${found.label}`, currentTool: sendStep.tool, steps: steps.map((s) => ({ ...s })) });
    let result;
    try {
      const sendArgs =
        found.channel === 'email'
          ? { recipient, subject, message, approved: true }
          : { recipient, message, phone, approved: true };
      result = await withTimeout(
        runTool(sendStep.tool, sendArgs),
        STEP_TIMEOUT_MS,
        `Send ${found.sendNoun}`
      );
    } catch (err) {
      if (stepIdx >= 0) {
        steps[stepIdx] = { ...steps[stepIdx], status: 'failed', error: err.message };
      }
      log.push({ at: new Date().toISOString(), to: recipient, phone: phone || null, status: 'failed', detail: err.message });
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
    return tasks.updateTask(taskId, {
      status: 'completed',
      currentStep: 'Done',
      currentTool: null,
      toolResults,
      steps,
      summary:
        found.channel === 'email'
          ? `Sent an email to ${result.to} at ${new Date(result.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (subject: ${result.subject || subject}):\n\n${message}`
          : `Sent via WhatsApp to ${result.to}${result.phone ? ` (${result.phone})` : ''} at ${new Date(result.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}:\n\n${message}`,
      sources: task.sources || [],
      errorMessage: null,
    });
  });
}

module.exports = { executeTask, finishApprovedTask, ensureSources, refreshContactResolution };
