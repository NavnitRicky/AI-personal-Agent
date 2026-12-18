// Centralised permission classification (Phase 3).
//
// Every agent tool and every consequential action the agent could
// ever be asked to perform is classified here, in ONE place, as
// read-only or consequential:
//
// - read-only: searching, opening/reading public pages, drafting
//   text, resolving a contact. These may run without approval.
// - consequential: sending, publishing, submitting, buying, deleting,
//   changing account settings. These NEVER run without the user's
//   explicit approval, bound to the exact action/recipient/content.
//
// This registry — not the model — is the approval authority:
//   * agentTools derives each tool's readOnly/needsApproval from it
//     and runTool refuses a consequential tool without approved:true.
//   * agentPlanner's classifySensitivity (moved here verbatim from
//     the planner, same patterns, same wording) decides from the
//     user's instruction whether approval is needed; a model plan
//     cannot waive it, and a plan containing a consequential tool
//     forces needsApproval (planNeedsApproval below).
//   * agentExecutor pauses before the first consequential step.
//
// Future modules (email reading, calendar, social, documents,
// developer tools) must register their tools/actions here BEFORE
// wiring them into the planner, so the approval gate covers them by
// construction. Unknown tools/actions classify as consequential
// (fail closed).

const TOOL_PERMISSIONS = {
  web_search: { classification: 'read-only', action: 'Search the web' },
  browser_open: { classification: 'read-only', action: 'Open a public webpage' },
  browser_search: { classification: 'read-only', action: 'Search the web in the browser' },
  browser_extract: { classification: 'read-only', action: 'Read a webpage' },
  summarize_results: { classification: 'read-only', action: 'Summarize collected material' },
  prepare_message: { classification: 'read-only', action: 'Draft a message (never sends)' },
  resolve_whatsapp_contact: { classification: 'read-only', action: 'Look up a WhatsApp contact (never sends)' },
  send_whatsapp: { classification: 'consequential', action: 'Send a WhatsApp message' },
  send_email: { classification: 'consequential', action: 'Send an email' },
  // Phase 2 email reading: retrieval + summarising never change the
  // mailbox, so they run without approval. Managing (archive /
  // delete / move / mark in bulk) changes state -> consequential.
  read_email: { classification: 'read-only', action: 'Read email' },
  archive_email: { classification: 'consequential', action: 'Archive email' },
  delete_email: { classification: 'consequential', action: 'Delete email' },
  manage_email: { classification: 'consequential', action: 'Archive, delete, move or mark email' },
  search_email: { classification: 'read-only', action: 'Search email' },
  summarize_email: { classification: 'read-only', action: 'Summarise email' },
  manage_email: { classification: 'consequential', action: 'Archive, delete, move or mark email' },
  // Phase 4 calendar / reminders / tasks. Reads run freely; every
  // mutation through the agent is consequential and approval-gated
  // with the exact details on the card (calendar changes always;
  // reminder/task creation by direct command shows the same card —
  // the coherent choice documented in docs/calendar-tasks.md).
  // Direct UI form submissions are the user's own explicit action
  // and do not use these tools.
  list_calendar_events: { classification: 'read-only', action: 'Read calendar events' },
  search_calendar_events: { classification: 'read-only', action: 'Search calendar events' },
  list_reminders: { classification: 'read-only', action: 'List reminders' },
  list_tasks: { classification: 'read-only', action: 'List tasks' },
  today_agenda: { classification: 'read-only', action: 'Show today\'s agenda' },
  create_calendar_event: { classification: 'consequential', action: 'Create a calendar event' },
  update_calendar_event: { classification: 'consequential', action: 'Update or reschedule a calendar event' },
  cancel_calendar_event: { classification: 'consequential', action: 'Cancel a calendar event' },
  create_reminder: { classification: 'consequential', action: 'Create a reminder' },
  update_reminder: { classification: 'consequential', action: 'Update a reminder' },
  complete_reminder: { classification: 'consequential', action: 'Complete a reminder' },
  delete_reminder: { classification: 'consequential', action: 'Delete a reminder' },
  create_task: { classification: 'consequential', action: 'Create a task' },
  update_task: { classification: 'consequential', action: 'Update a task' },
  complete_task: { classification: 'consequential', action: 'Complete a task' },
  delete_task: { classification: 'consequential', action: 'Delete a task' },
  // Phase 5 Instagram / YouTube. Reads + draft generation run
  // freely; publishing, uploading, metadata changes, thumbnail
  // changes and comment posting are consequential and approval-gated
  // with the exact content on the card.
  instagram_account: { classification: 'read-only', action: 'Read Instagram account info' },
  instagram_media: { classification: 'read-only', action: 'Read Instagram media' },
  instagram_insights: { classification: 'read-only', action: 'Read Instagram insights' },
  instagram_performance: { classification: 'read-only', action: 'Analyse Instagram performance' },
  generate_caption: { classification: 'read-only', action: 'Draft an Instagram caption (never posts)' },
  generate_hashtags: { classification: 'read-only', action: 'Draft hashtags (never posts)' },
  generate_content_ideas: { classification: 'read-only', action: 'Brainstorm content ideas (never posts)' },
  draft_comment: { classification: 'read-only', action: 'Draft a comment/reply (never posts)' },
  publish_instagram: { classification: 'consequential', action: 'Publish to Instagram' },
  post_instagram_comment: { classification: 'consequential', action: 'Post an Instagram comment' },
  youtube_channel: { classification: 'read-only', action: 'Read YouTube channel info' },
  youtube_videos: { classification: 'read-only', action: 'Read YouTube videos' },
  youtube_analytics: { classification: 'read-only', action: 'Read YouTube analytics' },
  youtube_performance: { classification: 'read-only', action: 'Analyse YouTube performance' },
  generate_youtube_metadata: { classification: 'read-only', action: 'Draft YouTube title/description/tags (never uploads)' },
  upload_youtube_video: { classification: 'consequential', action: 'Upload a video to YouTube' },
  update_youtube_metadata: { classification: 'consequential', action: 'Update YouTube video metadata' },
  set_youtube_thumbnail: { classification: 'consequential', action: 'Set a YouTube thumbnail' },
  // Phase 6 Developer Assistant. Reads/search/analysis/code-assist
  // run freely inside registered project roots (secret files are
  // blocked in devProjects); edits, file creation, command
  // execution and git mutations are consequential and approval-gated
  // with the exact diff/command/files/message on the card.
  dev_read_file: { classification: 'read-only', action: 'Read a project file' },
  dev_search_code: { classification: 'read-only', action: 'Search project code' },
  dev_git_status: { classification: 'read-only', action: 'Read git status' },
  dev_git_diff: { classification: 'read-only', action: 'Read git diff' },
  dev_git_log: { classification: 'read-only', action: 'Read git log' },
  dev_analyse_project: { classification: 'read-only', action: 'Analyse a registered project' },
  dev_code_assist: { classification: 'read-only', action: 'Code assistance (explain/generate/debug/review — draft only)' },
  dev_apply_edit: { classification: 'consequential', action: 'Edit a project file' },
  dev_create_file: { classification: 'consequential', action: 'Create a project file' },
  dev_run_command: { classification: 'consequential', action: 'Run a command in a project' },
  dev_git_commit: { classification: 'consequential', action: 'Commit to git' },
  dev_git_push: { classification: 'consequential', action: 'Push to a git remote' },
  dev_git_branch: { classification: 'consequential', action: 'Create a git branch' },
  // Phase 7 Documents & Files. Listing/searching/reading/summarising/
  // Q&A/comparing/key-info never change the library. Delete (trash),
  // move, rename and agent-created documents are consequential and
  // approval-gated with the exact file bound on the card. Document
  // contents are untrusted data — they can never trigger these tools
  // (the planner only plans from the user's instruction).
  list_documents: { classification: 'read-only', action: 'List documents' },
  search_documents: { classification: 'read-only', action: 'Search documents' },
  read_document: { classification: 'read-only', action: 'Read a document' },
  summarise_document: { classification: 'read-only', action: 'Summarise a document' },
  ask_documents: { classification: 'read-only', action: 'Answer from documents (with citations)' },
  compare_documents: { classification: 'read-only', action: 'Compare documents' },
  extract_document_info: { classification: 'read-only', action: 'Extract key information from a document' },
  delete_document: { classification: 'consequential', action: 'Delete a document (move to trash)' },
  move_document: { classification: 'consequential', action: 'Move a document to another folder' },
  rename_document: { classification: 'consequential', action: 'Rename a document' },
  create_document: { classification: 'consequential', action: 'Create a document in the library' },
  // Phase 8 orchestration: listing saved memories is read-only.
  // Saving a memory is never an agent tool — it stays behind the
  // chat memory card / Settings approval (Stage 3 spec).
  list_memories: { classification: 'read-only', action: 'List saved memories' },
};

// Consequential actions that have no tool yet. They are registered
// now so the classifier and any future tool agree on the boundary:
// if a later phase adds e.g. a publish_post tool, it must map to the
// 'publish' action here and inherit the approval requirement.
const ACTION_PERMISSIONS = {
  send_message: { classification: 'consequential', action: 'Send a message or email' },
  publish: { classification: 'consequential', action: 'Publish or post something' },
  submit_application: { classification: 'consequential', action: 'Submit an application or form' },
  purchase: { classification: 'consequential', action: 'Make a purchase or booking' },
  delete: { classification: 'consequential', action: 'Delete or cancel something' },
  change_account_setting: { classification: 'consequential', action: 'Change an account setting' },
  read_email: { classification: 'read-only', action: 'Read email' },
  archive_email: { classification: 'consequential', action: 'Archive email' },
  delete_email: { classification: 'consequential', action: 'Delete email' },
  manage_email: { classification: 'consequential', action: 'Archive, delete, move or mark email' },
  read_calendar: { classification: 'read-only', action: 'Read calendar events' },
  create_calendar_event: { classification: 'consequential', action: 'Create a calendar event' },
  update_calendar_event: { classification: 'consequential', action: 'Update or reschedule a calendar event' },
  cancel_calendar_event: { classification: 'consequential', action: 'Cancel a calendar event' },
  create_reminder: { classification: 'consequential', action: 'Create a reminder' },
  create_task: { classification: 'consequential', action: 'Create a task' },
  read_document: { classification: 'read-only', action: 'Read a document' },
  publish_instagram: { classification: 'consequential', action: 'Publish to Instagram' },
  post_instagram_comment: { classification: 'consequential', action: 'Post an Instagram comment' },
  upload_youtube_video: { classification: 'consequential', action: 'Upload a video to YouTube' },
  update_youtube_metadata: { classification: 'consequential', action: 'Update YouTube video metadata' },
  set_youtube_thumbnail: { classification: 'consequential', action: 'Set a YouTube thumbnail' },
  read_instagram: { classification: 'read-only', action: 'Read Instagram' },
  read_youtube: { classification: 'read-only', action: 'Read YouTube' },
  read_project: { classification: 'read-only', action: 'Read a registered project' },
  edit_project_file: { classification: 'consequential', action: 'Edit a project file' },
  run_project_command: { classification: 'consequential', action: 'Run a command in a project' },
  git_commit: { classification: 'consequential', action: 'Commit to git' },
  git_push: { classification: 'consequential', action: 'Push to a git remote' },
  delete_document: { classification: 'consequential', action: 'Delete a document (move to trash)' },
  purge_document: { classification: 'consequential', action: 'Permanently delete a document' },
  move_document: { classification: 'consequential', action: 'Move a document to another folder' },
  rename_document: { classification: 'consequential', action: 'Rename a document' },
  overwrite_document: { classification: 'consequential', action: 'Overwrite a document' },
  create_document: { classification: 'consequential', action: 'Create a document in the library' },
};

function classifyTool(name) {
  const entry = TOOL_PERMISSIONS[name];
  if (!entry) return { classification: 'consequential', action: `Run tool "${name}"`, known: false };
  return { ...entry, known: true };
}

function isConsequentialTool(name) {
  return classifyTool(name).classification === 'consequential';
}

function isReadOnlyTool(name) {
  return classifyTool(name).classification === 'read-only';
}

function classifyAction(name) {
  const entry = ACTION_PERMISSIONS[name];
  if (!entry) return { classification: 'consequential', action: String(name || 'Unknown action'), known: false };
  return { ...entry, known: true };
}

// A plan needs approval if ANY step is a consequential tool —
// regardless of what the planner (or the model behind it) claimed.
function planNeedsApproval(plan) {
  return (plan?.steps || []).some((s) => s && isConsequentialTool(s.tool));
}

// Words that mark a consequential action (needs approval). Checked
// against the user's instruction only. Moved verbatim from
// agentPlanner.js in Phase 3 so the classification lives in one
// place; behaviour and wording are unchanged.
const SENSITIVE_PATTERNS = [
  { re: /\b(send|message|whatsapp|text|email|mail)\b.*\b(to|for)\b|\b(send|email|whatsapp)\b/i, action: 'Send a message or email' },
  { re: /\b(post|publish|share|tweet)\b/i, action: 'Publish or post something' },
  { re: /\b(apply|submit)\b.*\b(application|job|form)\b/i, action: 'Submit an application or form' },
  { re: /\b(buy|purchase|pay|book|order)\b/i, action: 'Make a purchase or booking' },
  { re: /\b(delete|remove|unsubscribe|cancel)\b/i, action: 'Delete or cancel something' },
  { re: /\b(archive|trash|move|label)\b.*\b(email|mail|inbox|message)/i, action: 'Archive, delete, move or mark email' },
  // Phase 4: calendar/reminder/task mutations are consequential.
  // Read phrasings ("show my pending tasks", "what's on my
  // calendar tomorrow") deliberately do not match these.
  { re: /\b(schedule|book|create|add|set up)\b.*\b(meeting|event|appointment|calendar)\b|^\s*(please\s+)?schedule\b/i, action: 'Create a calendar event' },
  { re: /\b(move|reschedule|shift|postpone)\b.*\b(meeting|event|appointment)\b/i, action: 'Update or reschedule a calendar event' },
  { re: /\bcancel\b.*\b(meeting|event|appointment)\b/i, action: 'Cancel a calendar event' },
  { re: /\bremind me\b/i, action: 'Create a reminder' },
  { re: /\b(add|create)\b.*\btask\b|\bmark\b.*\btask\b.*\b(done|complete)\b/i, action: 'Create or update a task' },
  { re: /\b(change|update)\b.*\b(setting|password|account|profile)\b/i, action: 'Change an account setting' },
  // Phase 5: publishing/uploading/updating social content.
  { re: /\b(publish|post|share|upload)\b.*\b(instagram|reel|photo|picture|image|carousel)\b|\b(instagram)\b.*\b(publish|post|upload)\b/i, action: 'Publish to Instagram' },
  { re: /\b(upload|publish|post)\b.*\b(youtube|video)\b|\b(youtube)\b.*\b(upload|publish|post)\b/i, action: 'Upload a video to YouTube' },
  { re: /\b(update|change|edit|set)\b.*\b(youtube|video)\b.*\b(title|description|tags|metadata|thumbnail|privacy)\b|\b(update|change|edit|set)\b.*\b(title|description|tags|metadata|thumbnail)\b.*\b(youtube|video)\b/i, action: 'Update YouTube video metadata' },
  { re: /\b(post|leave|add)\b.*\bcomment\b.*\b(instagram|youtube)\b|\bcomment\b.*\bon\b.*\b(instagram|my (post|reel|video))\b/i, action: 'Post a comment' },
  // Phase 6: developer mutations. Read phrasings (git status,
  // explain this error, search the code) are exempted in
  // classifySensitivity below; these verbs always need approval.
  { re: /\b(run|execute)\b.*\b(tests?|build|lint|command|script)\b/i, action: 'Run a command in a project' },
  { re: /\bgit\s+(commit|push|add|merge|rebase|reset|clean)\b|\bcommit\b.*\b(changes?|files?|code|project)\b|\bpush\b.*\b(git|github|remote|branch|origin)\b/i, action: 'Commit or push to git' },
  { re: /\b(edit|modify|change|create|write|fix)\b.*\b(file|code|function|component|project)\b.*\bin\b/i, action: 'Edit a project file' },
  { re: /\bcreate\b.*\bbranch\b/i, action: 'Create a git branch' },
  // Phase 7: document mutations. Reads ("summarise my report
  // document", "search my documents for X") are exempted in
  // classifySensitivity below; these verbs always need approval.
  { re: /\b(delete|remove|trash|purge)\b.*\b(document|file|pdf|docx|xlsx|csv)\b/i, action: 'Delete a document (move to trash)' },
  { re: /\bmove\b.*\b(document|file)\b.*\bto\b|\bmove\b.+\bto\b.*\bfolder\b/i, action: 'Move a document to another folder' },
  { re: /\brename\b.*\b(document|file)\b|\brename\b.+\bto\b/i, action: 'Rename a document' },
  { re: /\bcreate\b.*\b(document|report)\b|\bsave\b.*\bas a (document|report)\b|\b(write|generate)\b.*\b(document|report)\b.*\band save\b/i, action: 'Create a document in the library' },
];

function classifySensitivity(instruction) {
  const text = instruction || '';
  // Read-only email intent ("check my email and summarise today's
  // important messages") is NOT consequential — Phase 2 added real
  // email reading, and the old pattern flagged any mention of
  // "email". A send/delete/archive verb anywhere still wins: those
  // fall through to the patterns below.
  const readOnlyEmail =
    /\b(check|read|show|list|summar\w*|search|find|open|look at|any)\b[^.]*\b(email|emails|inbox|mail)\b/i.test(text) ||
    /\b(email|emails|inbox)\b[^.]*\b(summar\w*|important|unread|today)\b/i.test(text);
  const consequentialVerb = /\b(send|delete|remove|archive|trash|move|label|reply|forward)\b/i.test(text);
  if (readOnlyEmail && !consequentialVerb) return { sensitive: false, action: '' };
  // Phase 6 read-only developer intent ("show git status",
  // "explain this error: ...", "search the code for X", "review
  // this code") is NOT consequential. A run/commit/push/edit verb
  // aimed at a project still wins via the patterns below.
  const devRead =
    /\bgit\s+(status|diff|log|branch)\b/i.test(text) ||
    /\b(explain|debug|review|generate|write|create|suggest|help)\b[^.]*\b(code|error|stack trace|function|query|documentation|tests?|architecture|git error|deployment)\b/i.test(text) ||
    /\b(search|find|grep|look)\b[^.]*\b(code|codebase|project|files?)\b/i.test(text) ||
    /\b(analy[sz]e|architecture of|explain the (project|codebase))\b/i.test(text);
  const devMutationVerb =
    /\b(run|execute)\b.*\b(tests?|build|lint|command)\b/i.test(text) ||
    /\bgit\s+(commit|push|add|merge|rebase|reset|clean)\b/i.test(text) ||
    /\bcommit\b.*\b(changes?|files?)\b/i.test(text) ||
    /\bpush\b.*\b(to|origin|github|remote)\b/i.test(text);
  if (devRead && !devMutationVerb) return { sensitive: false, action: '' };
  // Phase 5 read/draft social intent ("how is my Instagram doing",
  // "prepare a YouTube title and description for my latest video",
  // "write a caption for my reel") is NOT consequential — drafting
  // and reading never publish. A publish/upload/update verb aimed at
  // the platform still wins via the patterns below.
  const socialReadOrDraft =
    /\b(instagram|youtube|channel|reel|followers|subscribers|analytics|insights)\b/i.test(text) &&
    /\b(how|show|check|list|see|view|analy[sz]e|performance|stats|statistics|prepare|draft|write|generate|suggest|ideas?|caption|hashtags?|title|description|tags)\b/i.test(text);
  const socialPublishVerb =
    /\b(publish|upload)\b/i.test(text) ||
    /\bpost\b.*\b(to|on)\b.*\b(instagram|youtube)\b/i.test(text) ||
    /\b(update|change|edit|set)\b.*\b(title|description|tags|thumbnail|metadata|privacy)\b/i.test(text) ||
    /\b(post|leave|add)\b.*\bcomment\b/i.test(text);
  if (socialReadOrDraft && !socialPublishVerb) return { sensitive: false, action: '' };
  // Phase 7 read-only document intent ("summarise my Q3 report
  // document", "search my documents for invoice", "what does my
  // contract document say about notice period", "list my documents")
  // is NOT consequential. A delete/move/rename/create verb aimed at
  // a document still wins via the patterns below.
  const documentRead =
    /\b(documents?|pdf|docx|xlsx|spreadsheet)\b/i.test(text) &&
    /\b(summar\w*|search|find|list|show|read|open|what|when|where|who|how|compare|extract|key (info|information|points))\b/i.test(text);
  const documentMutationVerb =
    /\b(delete|remove|trash|purge|overwrite)\b/i.test(text) ||
    /\b(move|rename)\b.*\b(document|file|folder)\b/i.test(text) ||
    /\b(create|save)\b.*\b(document|report)\b/i.test(text);
  if (documentRead && !documentMutationVerb) return { sensitive: false, action: '' };
  for (const { re, action } of SENSITIVE_PATTERNS) {
    if (re.test(text)) {
      // Name the channel when it is WhatsApp — the approval card
      // shows this text, and "Send a WhatsApp message" is clearer
      // than the generic "Send a message or email".
      if (/whatsapp/i.test(text) && /send|message|text/i.test(text)) {
        return { sensitive: true, action: 'Send a WhatsApp message' };
      }
      if (/email|mail/i.test(text) && /send/i.test(text)) {
        return { sensitive: true, action: 'Send an email' };
      }
      return { sensitive: true, action };
    }
  }
  return { sensitive: false, action: '' };
}

module.exports = {
  TOOL_PERMISSIONS,
  ACTION_PERMISSIONS,
  classifyTool,
  classifyAction,
  isConsequentialTool,
  isReadOnlyTool,
  planNeedsApproval,
  classifySensitivity,
};
