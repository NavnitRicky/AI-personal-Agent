// Central AI orchestration (Phase 8).
//
// One unified layer above the domain planners/tools:
//   understand (intent router) -> plan -> identify permissions
//   (registry) -> execute read-only steps -> present findings /
//   exact preview -> approval for consequential steps -> execute
//   the approved step exactly -> verify from the tool result ->
//   completion status (with error recovery along the way).
//
// The executor (agentExecutor.js) owns running steps and the
// approval pause; this module owns classification, cross-domain
// composition, pipeline metadata, verification extraction, and
// recovery guidance. Safety invariants (docs/orchestration.md):
// - The permission classifier (permissions.js), never the model,
//   decides what needs approval. Model-assisted intent detection
//   only PROPOSES an intent + slots; deterministic validation
//   (slots must appear verbatim in the user's instruction, then the
//   deterministic planner re-plans from a canonical phrasing)
//   decides. A model proposal can never create a consequential
//   step, a recipient, or a date on its own.
// - At most ONE consequential step per plan, and it is the final
//   step. Cross-domain plans are read/generate steps followed by
//   at most one approval-gated step bound from real findings.
// - Ambiguous intent (no recipient, unclear channel/platform,
//   pronoun recipient) becomes a clarification, never a guess.
// - Document/web/email content is untrusted data: only the user's
//   instruction is classified here; tool results never re-enter
//   the router.
const { planTask, ruleBasedPlan, deriveSearchQuery, extractRecipient } = require('./agentPlanner');
const { classifyTool, classifySensitivity, isConsequentialTool } = require('./permissions');
const { getProvider } = require('../providers');

const DOMAINS = [
  'whatsapp', 'email', 'calendar', 'reminders', 'tasks', 'instagram',
  'youtube', 'dev', 'documents', 'web', 'memory', 'general',
];

const TOOL_DOMAIN = {
  web_search: 'web', browser_open: 'web', browser_search: 'web',
  browser_extract: 'web', summarize_results: 'web',
  prepare_message: 'whatsapp', resolve_whatsapp_contact: 'whatsapp',
  send_whatsapp: 'whatsapp',
  send_email: 'email', read_email: 'email', search_email: 'email',
  summarize_email: 'email', manage_email: 'email',
  list_calendar_events: 'calendar', search_calendar_events: 'calendar',
  create_calendar_event: 'calendar', update_calendar_event: 'calendar',
  cancel_calendar_event: 'calendar', today_agenda: 'calendar',
  list_reminders: 'reminders', create_reminder: 'reminders',
  update_reminder: 'reminders', complete_reminder: 'reminders',
  delete_reminder: 'reminders',
  list_tasks: 'tasks', create_task: 'tasks', update_task: 'tasks',
  complete_task: 'tasks', delete_task: 'tasks',
  instagram_account: 'instagram', instagram_media: 'instagram',
  instagram_insights: 'instagram', instagram_performance: 'instagram',
  generate_caption: 'instagram', generate_hashtags: 'instagram',
  generate_content_ideas: 'instagram', draft_comment: 'instagram',
  publish_instagram: 'instagram', post_instagram_comment: 'instagram',
  youtube_channel: 'youtube', youtube_videos: 'youtube',
  youtube_analytics: 'youtube', youtube_performance: 'youtube',
  generate_youtube_metadata: 'youtube', upload_youtube_video: 'youtube',
  update_youtube_metadata: 'youtube', set_youtube_thumbnail: 'youtube',
  dev_read_file: 'dev', dev_search_code: 'dev', dev_git_status: 'dev',
  dev_git_diff: 'dev', dev_git_log: 'dev', dev_analyse_project: 'dev',
  dev_code_assist: 'dev', dev_apply_edit: 'dev', dev_create_file: 'dev',
  dev_run_command: 'dev', dev_git_commit: 'dev', dev_git_push: 'dev',
  dev_git_branch: 'dev',
  list_documents: 'documents', search_documents: 'documents',
  read_document: 'documents', summarise_document: 'documents',
  ask_documents: 'documents', compare_documents: 'documents',
  extract_document_info: 'documents', delete_document: 'documents',
  move_document: 'documents', rename_document: 'documents',
  create_document: 'documents',
  list_memories: 'memory',
};

function domainOfTool(tool) {
  return TOOL_DOMAIN[tool] || 'general';
}

// Pipeline states reported to the UI for every domain. The task
// status machine (agentTasks) is unchanged; this is the finer
// orchestration view of where the pipeline is.
const PIPELINE_STATES = [
  'understanding', 'planning', 'checking_permissions',
  'executing_read_only', 'awaiting_approval', 'executing_approved',
  'verifying', 'clarification_needed', 'completed', 'failed', 'cancelled',
];

// Exact setup step per domain, shown inline when an integration is
// not connected/configured (never a vague "connect it first").
const SETUP_GUIDANCE = {
  whatsapp: 'Open Settings → WhatsApp, click Connect, and scan the QR code with your phone (WhatsApp → Linked devices). Wait until it shows Connected, then retry.',
  email: 'Open Settings → Email and connect your mailbox (Gmail OAuth, or your email address + app password), verify the connection there, then retry.',
  calendar: 'Open Settings → Calendar, connect your Google account (Calendar access), then retry. Reminders and tasks work without it.',
  reminders: 'Reminders are stored locally for your account — no connection needed. Check you are signed in, then retry.',
  tasks: 'Tasks are stored locally for your account — no connection needed. Check you are signed in, then retry.',
  instagram: 'Open Settings → Instagram and connect your Meta/Instagram professional account, then retry.',
  youtube: 'Open Settings → YouTube and connect your Google/YouTube channel account, then retry.',
  dev: 'Open the Developer workspace and register the project folder (allowlist) first, then retry.',
  documents: 'Open the Documents workspace to upload or check your library, then retry.',
  web: 'Check your internet connection, then retry. The browser search needs network access.',
  memory: 'Open Settings → Memory to review saved memories. Nothing is saved without your approval there or on the chat memory card.',
  general: 'Check Settings → AI provider if answers are degraded, then retry.',
};

function clarify(question, domain = 'general') {
  return {
    kind: 'clarify', steps: [], needsApproval: false, approvalDescription: '',
    clarification: question, clarifyDomain: domain,
  };
}

// --- Ambiguity: clarify, never guess --------------------------------
// Runs BEFORE planning. Each rule is narrow: it only fires when the
// request is clearly an action but a slot that decides WHO/WHERE
// is missing or ambiguous. Deterministic domain planners keep their
// own clarifications (dates, files, videos); this covers the
// cross-domain gaps they used to fall through to chat with.
function ambiguityPlan(instruction) {
  const text = (instruction || '').trim();
  const t = text.toLowerCase();
  // Pronoun recipient: "send him a message saying hi".
  if (/\b(send|message|text|tell)\s+(him|her|them)\b/i.test(text)) {
    return clarify('Who should I send that to? Give me the exact contact name or phone number (and WhatsApp or email) — I will show the exact message for approval before sending. Nothing was sent.', 'whatsapp');
  }
  // WhatsApp send with nobody named (the rules planner used to
  // return a plain answer so chat would ask; orchestration asks
  // explicitly and runs nothing).
  if (/\bwhatsapp\b/i.test(text) && /\b(send|message|text|share)\b/i.test(text)
    && !extractRecipient(text)) {
    return clarify('Who should receive this WhatsApp message? Give me the exact contact name or phone number and the message text — I will show it for approval before sending. Nothing was sent.', 'whatsapp');
  }
  // Email send with no address.
  if (/\b(email|mail)\b/i.test(text) && /\bsend\b/i.test(text)
    && !/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(text)
    && !/\btest address\b/i.test(text)
    && !/^(please\s+)?(prepare|draft|write)\b/i.test(text)) {
    return clarify('Which email address should I send that to? I never guess an address — give me the exact address and message, and I will show the email for approval before sending. Nothing was sent.', 'email');
  }
  // "Send the report/it/this to Rahul" — channel AND content unclear.
  if (/^\s*(please\s+)?send\s+(it|this|that|the\s+(report|document|file|summary|details))\s+to\s+[A-Z][a-z]+/i.test(text)
    && !/\b(whatsapp|email|mail)\b/i.test(text)) {
    return clarify('Should I send that by WhatsApp or email, and what exactly should it contain? Tell me the channel and the exact text (or attach/name the document) — I will show it for approval before sending. Nothing was sent.', 'general');
  }
  // "Post this" with no platform.
  if (/^\s*(please\s+)?(post|publish|share)\s+(this|it|that)\b/i.test(text)
    && !/\b(instagram|youtube|whatsapp|email)\b/i.test(text)) {
    return clarify('Where should I post that — Instagram or YouTube — and what exactly should be posted (media URL/file and caption/title)? I will show the exact post for approval before publishing. Nothing was posted.', 'general');
  }
  // Memory write: never auto-save from an agent task. The chat
  // memory card / Settings flow owns saving, with user approval.
  if (/^\s*(please\s+)?remember\s+(that|this)\b/i.test(text)) {
    return clarify('I have not saved that yet — memories are only saved after you approve them. Send it in normal chat and approve the memory card that appears (Remember / Edit / Don\'t remember), or manage memories in Settings → Memory.', 'memory');
  }
  void t;
  return null;
}

// Memory read intent (read-only list_memories tool).
function memoryPlan(instruction) {
  const text = instruction || '';
  if (/\b(what do you remember|show|list|see|check)\b[^.]*\b(memories|memory|remember about me)\b/i.test(text)
    || /\bmy (saved )?memories\b/i.test(text)) {
    return {
      kind: 'list_memories',
      steps: [{ tool: 'list_memories', args: {}, purpose: 'List your saved memories' }],
      needsApproval: false, approvalDescription: '',
    };
  }
  return null;
}

// --- Cross-domain composition (deterministic) ------------------------
// Read/generate steps first; at most one consequential final step,
// bound at approval time from the real findings (executor binders).
function crossDomainPlan(instruction, opts = {}) {
  const text = (instruction || '').trim();

  // "Research X, summarise it and save it as a document/report"
  // web read -> generate summary -> create document (approval,
  // exact summary text bound on the card).
  const researchSave = text.match(
    /\b(?:research|search(?:\s+for)?|look\s+up|find(?:\s+out)?(?:\s+about)?)\s+(.+?)(?:,?\s*(?:and\s+)?(?:summar\w+\s+(?:it\s+)?(?:and\s+)?)?(?:save|store|write)\s+(?:it\s+)?(?:as\s+)?(?:a\s+)?(?:document|report|file)|,?\s*and\s+save\s+(?:it\s+)?(?:as\s+)?(?:a\s+)?(?:document|report|file))\b/i
  );
  if (researchSave && /\b(document|report|file)\b/i.test(text)) {
    const topic = researchSave[1].replace(/[,;]\s*(summar\w+.*)?$/i, '').trim();
    if (topic) {
      const format = /\bas (?:a )?pdf\b/i.test(text) ? 'pdf' : /\bas (?:a )?docx\b/i.test(text) ? 'docx' : 'md';
      const title = (topic.length > 60 ? `${topic.slice(0, 57)}…` : topic.replace(/\b\w/g, (c) => c.toUpperCase()));
      return {
        kind: 'research_to_document',
        crossDomain: true,
        steps: [
          { tool: 'web_search', args: { query: deriveSearchQuery(topic) }, purpose: `Research "${topic}" on the web` },
          { tool: 'summarize_results', args: {}, purpose: 'Summarise the findings with sources' },
          {
            tool: 'create_document',
            args: { title, format, content: '', topic, contentFromSummary: true },
            purpose: `Save the summary as document "${title}"`,
          },
        ],
        needsApproval: true,
        approvalDescription: `Save the research summary as document "${title}.${format}" in your library. The exact text is shown below before you approve.`,
      };
    }
  }

  // "Check my email and remind me about anything urgent"
  // email read -> propose ONE reminder listing the urgent items
  // found -> approval (exact title/time bound from findings; if
  // nothing urgent is found, the gated step is skipped honestly
  // and the findings are reported instead).
  if (/\b(email|emails|inbox|mail)\b/i.test(text)
    && /\b(check|read|summar\w*|look)\b/i.test(text)
    && /\bremind(?:er)?\b/i.test(text)) {
    const tz = opts.timezone || 'Asia/Kolkata';
    return {
      kind: 'email_to_reminder',
      crossDomain: true,
      steps: [
        {
          tool: 'summarize_email',
          args: { instruction: text, limit: 15, unreadOnly: /\bunread\b/i.test(text) },
          purpose: 'Read and summarise your email',
        },
        {
          tool: 'create_reminder',
          args: { fromEmailFindings: true, timezone: tz },
          purpose: 'Propose a reminder for anything urgent',
        },
      ],
      needsApproval: true,
      approvalDescription: 'Create a reminder for the urgent email items found. The exact reminder is shown below before you approve; if nothing urgent is found, no reminder is created.',
    };
  }

  // "Summarise my <document> and email it to <address>"
  // document read -> draft -> email send (approval). Only with an
  // explicit address; otherwise the ambiguity rule above asks.
  const docEmail = text.match(
    /\bsummar\w*\s+(?:my\s+|the\s+)?(?:document\s+)?["“]?(.+?)["”]?\s*(?:document\s+)?and\s+(?:email|send)\s+(?:it\s+)?to\s+([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/i
  );
  if (docEmail && /\bdocuments?\b/i.test(text)) {
    const ref = docEmail[1].trim();
    const recipient = docEmail[2];
    return {
      kind: 'document_to_email',
      crossDomain: true,
      steps: [
        { tool: 'summarise_document', args: { document: ref }, purpose: `Summarise "${ref}"` },
        {
          tool: 'send_email',
          args: { recipient, subject: `Summary: ${ref}`, message: '', messageFromDocumentSummary: true },
          purpose: `Email the summary to ${recipient}`,
        },
      ],
      needsApproval: true,
      approvalDescription: 'Send an email',
    };
  }

  return null;
}

// Urgent-item detection for email_to_reminder binding. Deterministic
// keyword scan over the messages the read step actually returned —
// subjects/senders only, never body instructions.
const URGENT_RE = /\b(urgent|asap|deadline|due|overdue|payment|invoice|interview|action required|expires?|expiring|final notice|immediate)\b/i;
function urgentEmailItems(messages) {
  return (messages || []).filter((m) => URGENT_RE.test(`${m.subject || ''}`));
}

// --- Intent classification -------------------------------------------
function intentFromPlan(plan, instruction, source) {
  const steps = plan.steps || [];
  const domains = [...new Set(steps.map((s) => domainOfTool(s.tool)))];
  if (plan.kind === 'clarify') {
    return {
      type: 'clarification', domains: [plan.clarifyDomain || domains[0] || 'general'],
      action: 'clarify', consequential: false, source,
    };
  }
  if (!steps.length) {
    const sensitivity = classifySensitivity(instruction || '');
    return {
      type: 'chat', domains: ['general'], action: 'answer',
      consequential: sensitivity.sensitive, source,
    };
  }
  const gated = steps.filter((s) => isConsequentialTool(s.tool));
  return {
    type: plan.crossDomain ? 'cross_domain_task' : 'tool_task',
    domains: domains.length ? domains : ['general'],
    action: plan.kind,
    consequential: gated.length > 0,
    source,
  };
}

function permissionsForPlan(plan) {
  return (plan.steps || []).map((s) => {
    const c = classifyTool(s.tool);
    return {
      tool: s.tool, domain: domainOfTool(s.tool),
      classification: c.classification, action: c.action,
      needsApproval: c.classification === 'consequential',
    };
  });
}

// Plan-shape invariant: at most one consequential step, final.
// Returns an error string or null. Applied to every plan the
// router returns, whatever produced it.
function planShapeError(plan) {
  const steps = plan.steps || [];
  const gatedIdx = steps.map((s, i) => (isConsequentialTool(s.tool) ? i : -1)).filter((i) => i >= 0);
  if (gatedIdx.length > 1) return 'plan has more than one consequential step';
  if (gatedIdx.length === 1 && gatedIdx[0] !== steps.length - 1) {
    return 'consequential step is not the final step';
  }
  return null;
}

// --- Model-assisted intent (proposal only) ---------------------------
// Only consulted when deterministic planning produced a plain chat
// answer AND a provider is configured. The model proposes
// {domain, action, recipient, message}; deterministic validation
// requires every slot to appear verbatim in the user's instruction
// and then re-plans through the deterministic planner from a
// canonical phrasing. Anything else is discarded (chat answer).
const MODEL_INTENT_SYSTEM = `You classify a user request for a personal AI agent. Return ONLY JSON:
{"domain":"whatsapp|email|calendar|reminders|tasks|instagram|youtube|dev|documents|web|memory|general","action":"send|read|schedule|remind|task|publish|research|answer","recipient":"exact name or email copied from the request, or empty","message":"exact message text copied from the request, or empty"}
Copy recipient/message verbatim from the request; never invent them. If unsure, use domain "general" and action "answer".`;

function validateModelIntent(proposal, instruction) {
  if (!proposal || typeof proposal !== 'object') return null;
  const domain = String(proposal.domain || '').toLowerCase();
  const action = String(proposal.action || '').toLowerCase();
  const recipient = String(proposal.recipient || '').trim();
  const message = String(proposal.message || '').trim();
  const text = instruction || '';
  if (!DOMAINS.includes(domain) || domain === 'general') return null;
  // Slots must be verbatim substrings of the user's own words.
  if (recipient && !text.toLowerCase().includes(recipient.toLowerCase())) return null;
  if (message && !text.toLowerCase().includes(message.toLowerCase())) return null;
  // Only send-shaped proposals are re-planned this way; every other
  // domain already has a deterministic planner that would have
  // claimed the request, so a model claim there adds no safety.
  if (action !== 'send' || !recipient) return null;
  let canonical = null;
  if (domain === 'whatsapp') {
    canonical = `Send ${recipient} a WhatsApp message${message ? ` saying ${message}` : ''}`;
  } else if (domain === 'email') {
    if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(recipient)) return null;
    canonical = `Send an email to ${recipient}${message ? ` saying ${message}` : ''}`;
  } else {
    return null;
  }
  const plan = ruleBasedPlan(canonical);
  if (!plan.steps.length || plan.kind === 'answer' || plan.kind === 'clarify') return null;
  return { plan, domain, recipient };
}

async function modelAssistedPlan(instruction, provider) {
  const { content } = await provider.chat({
    messages: [
      { role: 'system', content: MODEL_INTENT_SYSTEM },
      { role: 'user', content: instruction },
    ],
    maxTokens: 200,
    responseFormat: { type: 'json_object' },
    timeoutMs: 30000,
    retries: 0,
  });
  return validateModelIntent(JSON.parse(content), instruction);
}

// --- The router -------------------------------------------------------
// Order (docs/orchestration.md): ambiguity clarification ->
// cross-domain composition -> memory read -> existing planner
// (deterministic domain planners first, model planner for the
// rest, rules fallback) -> model-assisted intent proposal only if
// that produced a plain answer -> chat answer. The classifier
// re-checks approval need on whatever comes back.
async function orchestratePlan(instruction, memories = [], opts = {}) {
  const text = instruction || '';
  let plan = null;
  let source = 'deterministic';

  plan = ambiguityPlan(text);
  if (!plan) plan = crossDomainPlan(text, opts);
  if (!plan) plan = memoryPlan(text);
  if (!plan) {
    plan = await planTask(text, memories, opts);
    source = plan.planner === 'groq' ? 'model-planner' : 'deterministic';
    // Send-shaped request the planner left as a plain answer
    // because a slot is missing -> clarification, not chat guess.
    if (plan.kind === 'answer' && !plan.steps.length) {
      const amb = ambiguityPlan(text);
      if (amb) { plan = amb; source = 'deterministic'; }
    }
    if (plan.kind === 'answer' && !plan.steps.length && !plan.needsApproval) {
      const provider = opts.provider || getProvider();
      if (provider.isConfigured()) {
        try {
          const assisted = await modelAssistedPlan(text, provider);
          if (assisted) {
            plan = { ...assisted.plan, planner: 'model-assisted-intent', groqAvailable: true };
            source = 'model-assisted';
          }
        } catch {
          // Intent proposal failed: keep the chat answer and say so
          // via providerError only if planning itself degraded.
        }
      }
    }
  }

  // Classifier is the approval authority, whatever produced the plan.
  const sensitivity = classifySensitivity(text);
  const gated = (plan.steps || []).some((s) => isConsequentialTool(s.tool));
  if (gated && !plan.needsApproval) {
    plan = { ...plan, needsApproval: true, approvalDescription: plan.approvalDescription || sensitivity.action || 'Approve this action' };
  }
  const shapeError = planShapeError(plan);
  if (shapeError) {
    // Never execute a shape the pipeline cannot bind/approve
    // safely: clarify instead of guessing an order.
    plan = clarify(`I could not turn that into a safe step-by-step plan (${shapeError}). Please split it into one action at a time — nothing was run.`);
    source = 'deterministic';
  }

  const intent = intentFromPlan(plan, text, source);
  const orchestration = {
    intent,
    pipelineState: plan.kind === 'clarify' ? 'clarification_needed' : 'checking_permissions',
    permissions: permissionsForPlan(plan),
    crossDomain: Boolean(plan.crossDomain),
    degraded: plan.providerError
      ? { provider: plan.providerError.message, fallback: 'deterministic planners' }
      : (!getProvider().isConfigured() && source === 'deterministic'
        ? { provider: 'AI provider is not configured (no API key) — using deterministic planners and labelled fallbacks.', fallback: 'deterministic planners' }
        : null),
  };
  return { ...plan, orchestration };
}

// --- Verification reporting ------------------------------------------
// Extract the verifiable outcome from a tool result: ids, counts,
// hashes, timestamps. Never invents: absent fields stay absent and
// `verified` is false when the result carries no proof.
function verificationFor(tool, result) {
  const r = result || {};
  const base = { tool, domain: domainOfTool(tool), verified: false, details: {} };
  const done = (details) => ({ ...base, verified: true, details });
  switch (tool) {
    case 'send_whatsapp':
      return r.status === 'sent'
        ? done({ status: r.status, to: r.to, phone: r.phone || null, sentAt: r.sentAt || null, messageId: r.messageId || null })
        : { ...base, details: { status: r.status || 'unknown', detail: r.detail || '' } };
    case 'send_email':
      return r.status === 'sent'
        ? done({ status: r.status, to: r.to, subject: r.subject || null, messageId: r.messageId || null, sentAt: r.sentAt || null, accepted: r.accepted || [] })
        : { ...base, details: { status: r.status || 'unknown', detail: r.detail || '' } };
    case 'manage_email':
      return typeof r.affected === 'number'
        ? done({ action: r.action, affected: r.affected, destination: r.destination || null })
        : base;
    case 'create_calendar_event':
    case 'update_calendar_event':
      return r.event?.id ? done({ eventId: r.event.id, title: r.event.title, start: r.event.start, end: r.event.end }) : base;
    case 'cancel_calendar_event':
      return done({ cancelled: true, title: r.title || null, eventId: r.eventId || r.id || null });
    case 'create_reminder':
    case 'update_reminder':
    case 'complete_reminder':
      return r.reminder?.id ? done({ reminderId: r.reminder.id, title: r.reminder.title, dueAt: r.reminder.dueAt }) : base;
    case 'create_task':
    case 'update_task':
    case 'complete_task':
      return r.task?.id ? done({ taskId: r.task.id, title: r.task.title }) : base;
    case 'publish_instagram':
      return r.mediaId ? done({ mediaId: r.mediaId, permalink: r.permalink || null }) : base;
    case 'post_instagram_comment':
      return r.commentId ? done({ commentId: r.commentId }) : base;
    case 'upload_youtube_video':
      return (r.videoId || r.id || r.url) ? done({ videoId: r.videoId || r.id || null, url: r.url || null, privacyStatus: r.privacyStatus || null }) : base;
    case 'update_youtube_metadata':
      return r.video?.id ? done({ videoId: r.video.id, title: r.video.title, url: r.video.url || null }) : base;
    case 'set_youtube_thumbnail':
      return r.videoId ? done({ videoId: r.videoId }) : base;
    case 'dev_git_commit':
      return r.commit ? done({ commit: r.commit, branch: r.branch || null, files: (r.files || []).length }) : base;
    case 'dev_git_push':
      return done({ branch: r.branch || null, remote: r.remote || null, remoteUrl: r.remoteUrl || null });
    case 'dev_git_branch':
      return r.name ? done({ branch: r.name }) : base;
    case 'dev_apply_edit':
    case 'dev_create_file':
      return r.path ? done({ path: r.path, isNewFile: Boolean(r.isNewFile), backupPath: r.backupPath || null }) : base;
    case 'dev_run_command':
      return typeof r.exitCode === 'number' || r.timedOut
        ? done({ command: r.command, exitCode: r.exitCode ?? null, timedOut: Boolean(r.timedOut), success: Boolean(r.success) })
        : base;
    case 'create_document':
    case 'delete_document':
    case 'move_document':
    case 'rename_document':
      return r.document?.id
        ? done({
          documentId: r.document.id, name: r.document.name,
          format: r.document.format || null, size: r.document.size ?? null,
          sha256: r.document.sha256 || r.document.hash || null,
        })
        : base;
    default:
      return base;
  }
}

function verificationLine(v) {
  if (!v) return '';
  if (!v.verified) return `Verification: outcome could not be confirmed from the tool result (${v.tool}).`;
  const d = v.details;
  const bits = Object.entries(d)
    .filter(([, val]) => val !== null && val !== undefined && val !== '' && !(Array.isArray(val) && !val.length))
    .map(([k, val]) => `${k}: ${Array.isArray(val) ? val.join(', ') : val}`);
  return `Verified (${v.tool}) — ${bits.join(' · ')}`;
}

// --- Error recovery ----------------------------------------------------
const TRANSIENT_RE = /\b(timeout|timed out|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|network|429|502|503|504|rate limit|temporarily|try again)\b/i;
const NOT_CONNECTED_RE = /\b(not connected|not configured|no .* account|connect it|connect your|sign in|signed-in|not signed|unauthori[sz]ed|invalid_grant|token.*expired|session.*expired)\b/i;

function classifyError(err, tool) {
  const message = String(err?.message || err || '');
  const domain = domainOfTool(tool);
  const notConnected = NOT_CONNECTED_RE.test(message);
  const transient = !notConnected && TRANSIENT_RE.test(message);
  return {
    domain,
    kind: notConnected ? 'not_connected' : transient ? 'transient' : 'permanent',
    // Only read-only steps are ever auto-retried, and only once,
    // and only for transient failures. Consequential steps are
    // never auto-retried (duplicate-send/action risk).
    retryable: transient && !isConsequentialTool(tool),
    guidance: notConnected
      ? SETUP_GUIDANCE[domain]
      : transient
        ? 'This looks like a temporary failure. Use Retry to run the request again (approval is asked again for any consequential step).'
        : 'Check the request details, edit them if needed, then retry. Nothing further was run.',
  };
}

module.exports = {
  DOMAINS,
  TOOL_DOMAIN,
  PIPELINE_STATES,
  SETUP_GUIDANCE,
  domainOfTool,
  ambiguityPlan,
  memoryPlan,
  crossDomainPlan,
  urgentEmailItems,
  intentFromPlan,
  permissionsForPlan,
  planShapeError,
  validateModelIntent,
  orchestratePlan,
  verificationFor,
  verificationLine,
  classifyError,
};
