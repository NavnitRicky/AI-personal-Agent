// Per-account record of approved sends (Phase 2).
//
// The send journal (sendJournal.js) is duplicate-send protection: it
// deliberately stores only a message hash. This history is the
// user-facing record the WhatsApp/Email dashboards show: what was
// approved and sent, to whom, when, and how it ended
// (sent / failed / uncertain). Only sends that passed an approval
// gate are recorded — the executor records agent sends, the email
// routes record direct workspace sends. Incoming WhatsApp history is
// NOT recorded: the unofficial WhatsApp Web integration cannot read
// it reliably, and fabricating it would be worse than omitting it.
//
// Stored per account at backend/data/users/<id>/send-history.json
// (0600, atomic writes). Message text is stored because the user
// asked to see their own send history; it never leaves this machine
// and is only ever returned to the owning account.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { userDataDir } = require('../config/dataDir');

const MAX_ENTRIES = 500;

function historyFile(userId) {
  return path.join(userDataDir(userId), 'send-history.json');
}

function readEntries(userId) {
  if (!userId) return [];
  try {
    const data = JSON.parse(fs.readFileSync(historyFile(userId), 'utf8'));
    return Array.isArray(data.entries) ? data.entries : [];
  } catch {
    return [];
  }
}

function writeEntries(userId, entries) {
  const file = historyFile(userId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ entries: entries.slice(-MAX_ENTRIES) }, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Record one approved send outcome. Best-effort: a history write
// failure must never fail (or worse, duplicate) the send itself.
function record(userId, { channel, recipient, phone = null, subject = null, message = '', status, detail = '', at = null, taskId = null, attachments = [] } = {}) {
  if (!userId || !channel || !status) return null;
  const entry = {
    id: crypto.randomUUID(),
    channel,
    recipient: String(recipient || ''),
    ...(phone ? { phone } : {}),
    ...(subject ? { subject } : {}),
    message: String(message || '').slice(0, 10000),
    status,
    detail: String(detail || '').slice(0, 500),
    ...(attachments && attachments.length ? { attachments: attachments.map((a) => ({ filename: a.filename, size: a.size ?? null })) } : {}),
    ...(taskId ? { taskId } : {}),
    at: at || new Date().toISOString(),
  };
  try {
    const entries = readEntries(userId);
    entries.push(entry);
    writeEntries(userId, entries);
    return entry;
  } catch {
    return null;
  }
}

function list(userId, { channel = null, limit = 100 } = {}) {
  const capped = Math.min(Math.max(Number(limit) || 100, 1), MAX_ENTRIES);
  return readEntries(userId)
    .filter((e) => !channel || e.channel === channel)
    .slice(-capped)
    .reverse();
}

module.exports = { record, list, readEntries, historyFile };
