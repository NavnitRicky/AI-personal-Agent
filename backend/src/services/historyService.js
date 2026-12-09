// Chat history store — plain JSON file, no database needed.
// File lives at backend/data/history.json and is gitignored, so saved
// chats stay on the user's own computer and are never pushed to GitHub.
const fs = require('fs/promises');
const path = require('path');

const DATA_FILE = path.join(__dirname, '..', '..', 'data', 'history.json');

// Client errors (bad input) are 400s, not 500s — the error handler
// uses err.status when it is set.
function clientError(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

async function readAll() {
  try {
    const raw = await fs.readFile(DATA_FILE, 'utf8');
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
async function writeAll(conversations) {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  const tmpFile = `${DATA_FILE}.tmp-${process.pid}`;
  await fs.writeFile(tmpFile, JSON.stringify({ conversations }, null, 2), 'utf8');
  await fs.rename(tmpFile, DATA_FILE);
}

function cleanMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({ role: m.role, content: m.content.slice(0, 4000) }))
    .slice(-100);
}

async function listConversations() {
  const all = await readAll();
  return all
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
    .map((c) => ({
      id: c.id,
      title: c.title || 'New chat',
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      messageCount: c.messages.length,
      preview: c.messages.length ? c.messages[c.messages.length - 1].content.slice(0, 80) : '',
    }));
}

async function getConversation(id) {
  const all = await readAll();
  return all.find((c) => c.id === id) || null;
}

async function saveConversation({ id, title, messages }) {
  if (!id || typeof id !== 'string') throw clientError('Conversation id is required.');
  const cleaned = cleanMessages(messages);
  if (!cleaned.length) throw clientError('No messages to save.');
  const all = await readAll();
  const now = new Date().toISOString();
  const existing = all.find((c) => c.id === id);
  const convTitle = (title || cleaned.find((m) => m.role === 'user')?.content || 'New chat').slice(0, 60);
  if (existing) {
    existing.title = convTitle;
    existing.messages = cleaned;
    existing.updatedAt = now;
  } else {
    all.push({ id, title: convTitle, messages: cleaned, createdAt: now, updatedAt: now });
  }
  await writeAll(all);
  return { id, title: convTitle, createdAt: existing?.createdAt || now, updatedAt: now, messageCount: cleaned.length };
}

async function deleteConversation(id) {
  const all = await readAll();
  const next = all.filter((c) => c.id !== id);
  if (next.length === all.length) return false;
  await writeAll(next);
  return true;
}

// Recent messages from OTHER conversations, for the AI to remember.
// Returns [{ role, content }] capped so it stays small for the prompt.
async function getMemoryContext(excludeId, limit = 12) {
  const all = await readAll();
  const others = all
    .filter((c) => c.id !== excludeId)
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const memory = [];
  for (const conv of others) {
    for (const m of conv.messages.slice(-4)) memory.push(m);
    if (memory.length >= limit) break;
  }
  return memory.slice(-limit);
}

module.exports = { listConversations, getConversation, saveConversation, deleteConversation, getMemoryContext };
