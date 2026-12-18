// Chat history store — plain JSON files, no database needed.
// Phase 3: each account has its own file at
// backend/data/users/<userId>/history.json (gitignored, so saved
// chats stay on the user's own computer and are never pushed to
// GitHub). The pre-auth backend/data/history.json is claimed by the
// first registered account (see authService.claimLegacyData) and is
// only used directly when no userId is passed (legacy/internal
// callers and older tests). HISTORY_FILE overrides that legacy path
// for tests.
const fs = require('fs/promises');
const path = require('path');
const { getDataDir, userDataDir } = require('../config/dataDir');

function dataFile(userId) {
  if (userId) return path.join(userDataDir(userId), 'history.json');
  return process.env.HISTORY_FILE || path.join(getDataDir(), 'history.json');
}

// Client errors (bad input) are 400s, not 500s — the error handler
// uses err.status when it is set.
function clientError(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

async function readAll(userId) {
  try {
    const raw = await fs.readFile(dataFile(userId), 'utf8');
    const data = JSON.parse(raw);
    return Array.isArray(data.conversations) ? data.conversations : [];
  } catch (err) {
    // A missing file is normal (no chats saved yet). A corrupt file
    // is not — log it instead of silently pretending there is no
    // history, so it can be recovered from the file itself.
    if (err && err.code !== 'ENOENT') {
      // eslint-disable-next-line no-console
      console.warn('history.json could not be read, treating history as empty:', err.message);
    }
    return [];
  }
}

// Atomic write: write to a temp file in the same directory, then
// rename over the real file. A crash mid-write used to leave a
// half-written history.json that readAll() then swallowed as "no
// history" — the rename is atomic, so readers only ever see the old
// complete file or the new complete file.
async function writeAll(conversations, userId) {
  const file = dataFile(userId);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmpFile = `${file}.tmp-${process.pid}`;
  await fs.writeFile(tmpFile, JSON.stringify({ conversations }, null, 2), 'utf8');
  await fs.rename(tmpFile, file);
}

function cleanMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => {
      const clean = { role: m.role, content: m.content.slice(0, 4000) };
      // Per-message timestamp, persisted server-side. Optional and
      // validated: old history files without it still load, and a
      // bogus value is dropped rather than stored.
      if (typeof m.createdAt === 'string' && !Number.isNaN(Date.parse(m.createdAt))) {
        clean.createdAt = new Date(m.createdAt).toISOString();
      }
      return clean;
    })
    .slice(-100);
}

function summarize(c, query) {
  const out = {
    id: c.id,
    title: c.title || 'New chat',
    titleLocked: Boolean(c.titleLocked),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    messageCount: c.messages.length,
    preview: c.messages.length ? c.messages[c.messages.length - 1].content.slice(0, 80) : '',
  };
  if (query) {
    // Show WHERE the search matched, not just that it did.
    const q = query.toLowerCase();
    const hit = c.messages.find((m) => m.content.toLowerCase().includes(q));
    if (hit) {
      const idx = hit.content.toLowerCase().indexOf(q);
      const start = Math.max(0, idx - 30);
      out.matchedPreview = `${start > 0 ? '…' : ''}${hit.content.slice(start, idx + q.length + 50)}…`;
    }
  }
  return out;
}

// List saved chats, newest first. With `query`, search title AND
// full message content (the sidebar used to search only title +
// last-message preview, so older content was unfindable).
async function listConversations({ query, userId } = {}) {
  const all = await readAll(userId);
  const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
  return all
    .filter((c) => !q
      || (c.title || '').toLowerCase().includes(q)
      || c.messages.some((m) => m.content.toLowerCase().includes(q)))
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
    .map((c) => summarize(c, q || undefined));
}

async function getConversation(id, userId) {
  const all = await readAll(userId);
  return all.find((c) => c.id === id) || null;
}

async function saveConversation({ id, title, messages, userId }) {
  if (!id || typeof id !== 'string') throw clientError('Conversation id is required.');
  const cleaned = cleanMessages(messages);
  if (!cleaned.length) throw clientError('No messages to save.');
  const all = await readAll(userId);
  const now = new Date().toISOString();
  const existing = all.find((c) => c.id === id);
  // A renamed (titleLocked) conversation keeps the user's title —
  // auto-save must never overwrite it with the first message again.
  const convTitle = existing && existing.titleLocked
    ? existing.title
    : (title || cleaned.find((m) => m.role === 'user')?.content || 'New chat').slice(0, 60);
  if (existing) {
    existing.title = convTitle;
    existing.messages = cleaned;
    existing.updatedAt = now;
  } else {
    all.push({ id, title: convTitle, messages: cleaned, createdAt: now, updatedAt: now });
  }
  await writeAll(all, userId);
  return { id, title: convTitle, titleLocked: Boolean(existing?.titleLocked), createdAt: existing?.createdAt || now, updatedAt: now, messageCount: cleaned.length };
}

// Rename a conversation. Locks the title so auto-save keeps it.
// Returns the updated summary, or null when not found.
async function renameConversation(id, title, userId) {
  const clean = typeof title === 'string' ? title.trim().slice(0, 80) : '';
  if (!clean) throw clientError('A title is required to rename a chat.');
  const all = await readAll(userId);
  const conv = all.find((c) => c.id === id);
  if (!conv) return null;
  conv.title = clean;
  conv.titleLocked = true;
  await writeAll(all, userId);
  return summarize(conv);
}

async function deleteConversation(id, userId) {
  const all = await readAll(userId);
  const next = all.filter((c) => c.id !== id);
  if (next.length === all.length) return false;
  await writeAll(next, userId);
  return true;
}

// Recent messages from OTHER conversations, for the AI to remember.
// Returns [{ role, content }] capped so it stays small for the prompt.
async function getMemoryContext(excludeId, limit = 12, userId) {
  const all = await readAll(userId);
  const others = all
    .filter((c) => c.id !== excludeId)
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const memory = [];
  for (const conv of others) {
    for (const m of conv.messages.slice(-4)) memory.push({ role: m.role, content: m.content });
    if (memory.length >= limit) break;
  }
  return memory.slice(-limit);
}

module.exports = { listConversations, getConversation, saveConversation, renameConversation, deleteConversation, getMemoryContext, cleanMessages };
