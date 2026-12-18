// Durable duplicate-send protection.
//
// Before an approved send runs, an "attempting" entry is written to
// backend/data/send-journal.json (atomic temp+rename, gitignored with
// the rest of backend/data/). After the send, the outcome is recorded.
// If the backend crashes between sending and recording the result on
// the task, the journal still knows: a later approve/retry sees
// 'sent' (never resend) or 'attempting' with no outcome (uncertain —
// fail honestly, never resend blindly). Message text is NOT stored,
// only its SHA-256 hash plus recipient/channel/task id.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { getDataDir } = require('../config/dataDir');

function journalFile() {
  return process.env.SEND_JOURNAL_FILE || path.join(getDataDir(), 'send-journal.json');
}
const MAX_ENTRIES = 200;

function messageHash(message) {
  return crypto.createHash('sha256').update(String(message || '')).digest('hex');
}

function readEntries() {
  try {
    const data = JSON.parse(fs.readFileSync(journalFile(), 'utf8'));
    return Array.isArray(data.entries) ? data.entries : [];
  } catch {
    return [];
  }
}

function writeEntries(entries) {
  const file = journalFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ entries: entries.slice(-MAX_ENTRIES) }, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

// Latest entry for a task+channel, or null. When userId is given the
// entry must belong to that account — one user can never see (or be
// blocked by) another user's journal entries.
function lookup(taskId, channel, userId) {
  const entries = readEntries().filter(
    (e) => e.taskId === taskId && e.channel === channel && (!userId || e.userId === userId)
  );
  return entries.length ? entries[entries.length - 1] : null;
}

// Record intent BEFORE sending. Returns the entry. Best-effort: a
// journal write failure must not block an approved send, but it is
// reported in the return value so the caller can note it.
function recordAttempt({ taskId, channel, recipient, message, userId }) {
  const entry = {
    taskId, channel, recipient: recipient || '',
    ...(userId ? { userId } : {}),
    messageHash: messageHash(message),
    status: 'attempting',
    at: new Date().toISOString(),
  };
  try {
    const entries = readEntries();
    entries.push(entry);
    writeEntries(entries);
    return { ...entry, journaled: true };
  } catch {
    return { ...entry, journaled: false };
  }
}

function recordOutcome({ taskId, channel, status, detail = '', userId }) {
  try {
    const entries = readEntries();
    entries.push({
      taskId, channel, status,
      ...(userId ? { userId } : {}),
      detail: String(detail || '').slice(0, 300),
      at: new Date().toISOString(),
    });
    writeEntries(entries);
    return true;
  } catch {
    return false;
  }
}

// First-account claim: stamp pre-auth entries (no userId) with the
// claiming account, keeping a backup copy of the original file.
// Returns how many entries were claimed. Never deletes entries.
function claimLegacyEntries(userId) {
  const file = journalFile();
  if (!fs.existsSync(file)) return 0;
  const entries = readEntries();
  const unowned = entries.filter((e) => !e.userId);
  if (!unowned.length) return 0;
  try { fs.copyFileSync(file, `${file}.pre-auth-backup`); } catch { /* backup best-effort */ }
  for (const e of unowned) e.userId = userId;
  writeEntries(entries);
  return unowned.length;
}

module.exports = { lookup, recordAttempt, recordOutcome, messageHash, readEntries, claimLegacyEntries };
