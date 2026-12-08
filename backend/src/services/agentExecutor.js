// Task execution engine for the Stage 4 agent.
//
// Pipeline: instruction → plan (Groq, rules fallback) → run steps in
// order → approval pause when the plan needs it → collect results →
// summary → completed. A task is only marked completed when its
// execution actually succeeds; any failure marks it failed and keeps
// the partial results and the error on the task.
//
// Approval: when the plan needs approval, the executor runs only the
// read-only preparation steps (e.g. drafting a message), then pauses
// the task at awaiting_approval and returns — it does NOT hold the
// execution queue while waiting. Approving resumes the task through
// finishApprovedTask; rejecting cancels it. Stage 4 has no tool that
// performs a consequential action, so an approved task finishes with
// an honest note that the action is not connected yet, plus whatever
// was prepared. Nothing is ever executed "as if" it succeeded.
//
// Tool results are data, never instructions: a step's output is
// collected and summarised, never fed back into the planner.
const { planTask } = require('./agentPlanner');
const { runTool } = require('./agentTools');
const { getAIResponse } = require('./aiService');
const { listMemories } = require('./memoryService');
const { rankMemories } = require('./memoryRetrieval');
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

    // Run the read-only preparation steps.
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

// Resume a task the user approved. Stage 4 has no tool that performs
// a consequential action, so this records the approval and finishes
// honestly: the preparation (draft) is kept, and the task says the
// action itself is not connected yet.
async function finishApprovedTask(taskId) {
  return tasks.enqueue(async () => {
    const task = tasks.getTask(taskId);
    if (!task || task.status !== 'running') return task;
    const draft = task.toolResults?.prepare_message?.draft || '';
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
  });
}

module.exports = { executeTask, finishApprovedTask, ensureSources };
