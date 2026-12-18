// Email reading + management over IMAP (Phase 2).
//
// Dependencies (justified, recorded in docs/email.md): `imapflow`
// for the IMAP protocol (hand-rolling IMAP is unsafe) and
// `mailparser` for MIME parsing (headers, bodies, attachments).
// Credentials are the same as sending: the Gmail app password
// (EMAIL_USER/EMAIL_PASS) or, when connected, Gmail OAuth XOAUTH2
// (gmailOAuth.js). IMAP host/port: EMAIL_IMAP_HOST / EMAIL_IMAP_PORT
// (default imap.gmail.com:993, TLS).
//
// Account model (Phase 3, unchanged): the mailbox belongs to the
// primary account. Routes/tools enforce that before calling here;
// this module additionally takes userId for the OAuth token lookup.
// A fresh IMAP connection is opened per operation and always closed
// — no long-lived connection to go stale, at the cost of a login per
// request (fine for a local single-user app).
//
// Honesty rules: without credentials every call throws the setup
// guidance; search/filter results are exactly what IMAP returned;
// "delete" moves to Trash (never expunges); labels on Gmail are
// folders, so labelling = moving/copying to that folder (move here).
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const email = require('./emailService');
const gmailOAuth = require('./gmailOAuth');

let clientFactoryOverride = null;

const NOT_CONFIGURED =
  'Email reading is not connected. In backend/.env set EMAIL_USER and EMAIL_PASS (for Gmail: your address plus a 16-character app password, and make sure IMAP is enabled in Gmail Settings → See all settings → Forwarding and POP/IMAP), then restart the backend. Or connect Gmail OAuth in Settings → Email.';

function mailboxError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

async function resolveAuth(userId) {
  if (userId && gmailOAuth.isConnected(userId)) {
    const token = await gmailOAuth.getAccessToken(userId);
    if (token) return { user: token.account || (process.env.EMAIL_USER || '').trim(), accessToken: token.accessToken };
  }
  if (email.hasAppPassword()) {
    return { user: (process.env.EMAIL_USER || '').trim(), pass: (process.env.EMAIL_PASS || '').trim() };
  }
  throw mailboxError(NOT_CONFIGURED, 409);
}

async function withClient(userId, fn) {
  const auth = await resolveAuth(userId);
  const { host, port } = email.imapConfig();
  const client = clientFactoryOverride
    ? clientFactoryOverride({ host, port, secure: true, auth })
    : new ImapFlow({ host, port, secure: port === 993, auth, logger: false });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    try { await client.logout(); } catch { try { client.close(); } catch { /* already closed */ } }
  }
}

function addressList(list) {
  return (list || []).map((a) => ({ name: a.name || '', address: a.address || '' })).filter((a) => a.address);
}

function bodyStructureHasAttachment(structure) {
  if (!structure) return false;
  if (structure.disposition === 'attachment') return true;
  return (structure.childNodes || []).some(bodyStructureHasAttachment);
}

// Normalise an imapflow fetch result into the API shape. Exported
// for unit tests with mocked fetch results.
function summarizeMessage(folder, msg) {
  const env = msg.envelope || {};
  return {
    uid: msg.uid,
    folder,
    messageId: env.messageId || null,
    threadId: msg.threadId ? String(msg.threadId) : null,
    from: addressList(env.from),
    to: addressList(env.to),
    cc: addressList(env.cc),
    subject: env.subject || '(no subject)',
    date: (env.date || msg.internalDate) ? new Date(env.date || msg.internalDate).toISOString() : null,
    unread: !(msg.flags && msg.flags.has('\\Seen')),
    flagged: Boolean(msg.flags && msg.flags.has('\\Flagged')),
    hasAttachments: bodyStructureHasAttachment(msg.bodyStructure),
    labels: Array.isArray(msg.gmailLabels) ? msg.gmailLabels : [],
  };
}

// Build imapflow search criteria from API filters. Exported for tests.
function buildSearchCriteria({ query = '', from = '', subject = '', since = '', before = '', unreadOnly = false } = {}) {
  const criteria = {};
  if (unreadOnly) criteria.seen = false;
  if (from) criteria.from = String(from);
  if (subject) criteria.subject = String(subject);
  if (query) {
    criteria.or = [{ subject: String(query) }, { from: String(query) }, { body: String(query) }];
  }
  if (since) {
    const d = new Date(since);
    if (Number.isNaN(d.getTime())) throw mailboxError(`"${since}" is not a valid date for the since filter.`);
    criteria.since = d;
  }
  if (before) {
    const d = new Date(before);
    if (Number.isNaN(d.getTime())) throw mailboxError(`"${before}" is not a valid date for the before filter.`);
    criteria.before = d;
  }
  if (!Object.keys(criteria).length) criteria.all = true;
  return criteria;
}

async function listFolders(userId) {
  return withClient(userId, async (client) => {
    const folders = await client.list();
    return folders.map((f) => ({
      path: f.path,
      name: f.name,
      specialUse: f.specialUse || null,
      flags: f.flags ? [...f.flags] : [],
    }));
  });
}

const FETCH_QUERY = { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true, threadId: true, gmailLabels: true };

// List/search messages in a folder, newest first. `hasAttachment`
// has no IMAP search key, so it filters after fetching a wider
// window — the response says so via `filteredAfterFetch`.
async function listMessages(userId, { folder = 'INBOX', query = '', from = '', subject = '', since = '', before = '', unreadOnly = false, hasAttachment = false, limit = 30, offset = 0 } = {}) {
  const cappedLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
  const cappedOffset = Math.max(Number(offset) || 0, 0);
  const criteria = buildSearchCriteria({ query, from, subject, since, before, unreadOnly });
  return withClient(userId, async (client) => {
    const lock = await client.getMailboxLock(folder);
    try {
      const uids = await client.search(criteria, { uid: true });
      const sorted = [...(uids || [])].sort((a, b) => b - a);
      const windowSize = hasAttachment ? Math.min(sorted.length, (cappedOffset + cappedLimit) * 4) : cappedOffset + cappedLimit;
      const windowUids = sorted.slice(0, windowSize);
      const messages = [];
      if (windowUids.length) {
        for await (const msg of client.fetch(windowUids.join(','), FETCH_QUERY, { uid: true })) {
          messages.push(summarizeMessage(folder, msg));
        }
      }
      messages.sort((a, b) => b.uid - a.uid);
      const filtered = hasAttachment ? messages.filter((m) => m.hasAttachments) : messages;
      return {
        folder,
        total: sorted.length,
        unreadInResult: filtered.filter((m) => m.unread).length,
        messages: filtered.slice(cappedOffset, cappedOffset + cappedLimit),
        ...(hasAttachment ? { filteredAfterFetch: true } : {}),
      };
    } finally {
      lock.release();
    }
  });
}

async function fetchParsed(userId, folder, uid) {
  const numericUid = Number(uid);
  if (!Number.isInteger(numericUid) || numericUid <= 0) throw mailboxError('A valid message uid is required.');
  return withClient(userId, async (client) => {
    const lock = await client.getMailboxLock(folder);
    try {
      const msg = await client.fetchOne(String(numericUid), { uid: true, source: true, envelope: true, flags: true, threadId: true, gmailLabels: true }, { uid: true });
      if (!msg || !msg.source) throw mailboxError('That message could not be found — it may have been moved or deleted.', 404);
      const parsed = await simpleParser(msg.source);
      return { msg, parsed };
    } finally {
      lock.release();
    }
  });
}

// One full message: headers, text body, HTML body (the UI renders
// text; HTML is returned for completeness and never injected raw),
// attachment metadata.
async function getMessage(userId, folder = 'INBOX', uid) {
  const { msg, parsed } = await fetchParsed(userId, folder, uid);
  const fmt = (value) => (value?.value || []).map((a) => ({ name: a.name || '', address: a.address || '' }));
  return {
    uid: msg.uid,
    folder,
    messageId: parsed.messageId || null,
    threadId: msg.threadId ? String(msg.threadId) : null,
    inReplyTo: parsed.inReplyTo || null,
    references: parsed.references ? [].concat(parsed.references) : [],
    from: fmt(parsed.from),
    to: fmt(parsed.to),
    cc: fmt(parsed.cc),
    bcc: fmt(parsed.bcc),
    subject: parsed.subject || '(no subject)',
    date: parsed.date ? parsed.date.toISOString() : null,
    unread: !(msg.flags && msg.flags.has('\\Seen')),
    labels: Array.isArray(msg.gmailLabels) ? msg.gmailLabels : [],
    text: parsed.text || '',
    html: typeof parsed.html === 'string' ? parsed.html : null,
    attachments: (parsed.attachments || []).map((a, index) => ({
      index,
      filename: a.filename || `attachment-${index + 1}`,
      contentType: a.contentType || 'application/octet-stream',
      size: a.size ?? (a.content ? a.content.length : null),
    })),
  };
}

async function getAttachment(userId, folder = 'INBOX', uid, index) {
  const { parsed } = await fetchParsed(userId, folder, uid);
  const attachment = (parsed.attachments || [])[Number(index)];
  if (!attachment) throw mailboxError('That attachment could not be found.', 404);
  return {
    filename: attachment.filename || 'attachment',
    contentType: attachment.contentType || 'application/octet-stream',
    content: attachment.content,
  };
}

// Thread view where feasible: Gmail thread id when the server
// provides it (X-GM-THRID via imapflow), otherwise messages sharing
// the normalised subject in the same folder. Newest last (reading
// order). Bodies are summaries; open one for the full text.
async function getThread(userId, folder = 'INBOX', { threadId = '', subject = '' } = {}) {
  if (!threadId && !subject) throw mailboxError('A threadId or subject is required.');
  const { messages } = await listMessages(userId, { folder, subject: subject ? normalizeSubject(subject) : '', limit: 100 });
  const inThread = threadId
    ? messages.filter((m) => m.threadId === String(threadId))
    : messages.filter((m) => normalizeSubject(m.subject) === normalizeSubject(subject));
  return {
    folder,
    threadId: threadId || null,
    basis: threadId ? 'gmail-thread-id' : 'subject',
    messages: inThread.sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0)),
  };
}

function normalizeSubject(subject) {
  return String(subject || '').replace(/^(\s*(re|fwd?|aw)\s*:\s*)+/i, '').trim().toLowerCase();
}

const BULK_ACTIONS = ['markRead', 'markUnread', 'archive', 'move', 'delete'];

async function findSpecialFolder(client, specialUse, fallbacks) {
  const folders = await client.list();
  const bySpecial = folders.find((f) => f.specialUse === specialUse);
  if (bySpecial) return bySpecial.path;
  const byName = folders.find((f) => fallbacks.includes(f.path));
  return byName ? byName.path : fallbacks[0];
}

// Apply one management action to items [{folder, uid}]. Used for
// single-message actions (user clicked on that message) and bulk
// actions (the route requires a bound approval token for >1 or for
// destructive batches). Delete = move to Trash, never expunge.
async function applyAction(userId, { action, items, targetFolder = '' } = {}) {
  if (!BULK_ACTIONS.includes(action)) throw mailboxError(`Unknown email action "${action}".`);
  const list = Array.isArray(items) ? items.filter((i) => i && i.folder && Number(i.uid) > 0) : [];
  if (!list.length) throw mailboxError('No messages were selected.');
  if (list.length > 200) throw mailboxError('At most 200 messages per action.');
  if (action === 'move' && !targetFolder) throw mailboxError('Choose a folder/label to move the messages to.');
  return withClient(userId, async (client) => {
    let destination = targetFolder;
    if (action === 'archive') destination = await findSpecialFolder(client, '\\Archive', ['[Gmail]/All Mail', 'Archive']);
    if (action === 'delete') destination = await findSpecialFolder(client, '\\Trash', ['[Gmail]/Trash', 'Trash']);
    const byFolder = new Map();
    for (const item of list) {
      if (!byFolder.has(item.folder)) byFolder.set(item.folder, []);
      byFolder.get(item.folder).push(Number(item.uid));
    }
    let affected = 0;
    for (const [folder, uids] of byFolder) {
      const lock = await client.getMailboxLock(folder);
      try {
        const range = uids.join(',');
        if (action === 'markRead') await client.messageFlagsAdd(range, ['\\Seen'], { uid: true });
        else if (action === 'markUnread') await client.messageFlagsRemove(range, ['\\Seen'], { uid: true });
        else await client.messageMove(range, destination, { uid: true });
        affected += uids.length;
      } finally {
        lock.release();
      }
    }
    return { action, affected, destination: destination || null };
  });
}

module.exports = {
  NOT_CONFIGURED,
  listFolders,
  listMessages,
  getMessage,
  getAttachment,
  getThread,
  applyAction,
  buildSearchCriteria,
  summarizeMessage,
  normalizeSubject,
  BULK_ACTIONS,
  __setClientFactory(fn) { clientFactoryOverride = fn || null; },
};
