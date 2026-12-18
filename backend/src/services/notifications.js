// In-app notification centre (Phase 4): per-account entries the UI
// polls and displays; the browser Notification API is layered on
// top by the frontend when the user grants permission. Entries are
// created by the reminder scheduler (and later phases) — never
// faked: an entry exists only because something actually happened.
const crypto = require('crypto');
const { readJson, writeJson, storeError } = require('./localStore');

const FILE = 'notifications.json';
const MAX_ENTRIES = 200;

function readEntries(userId) {
  const data = readJson(userId, FILE, { notifications: [] });
  return Array.isArray(data.notifications) ? data.notifications : [];
}

function writeEntries(userId, notifications) {
  writeJson(userId, FILE, { notifications: notifications.slice(-MAX_ENTRIES) });
}

function create(userId, { kind = 'info', title, body = '', relatedId = null } = {}) {
  const entry = {
    id: crypto.randomUUID(),
    kind: String(kind),
    title: String(title || '').slice(0, 300),
    body: String(body || '').slice(0, 1000),
    relatedId,
    read: false,
    createdAt: new Date().toISOString(),
  };
  const entries = readEntries(userId);
  entries.push(entry);
  writeEntries(userId, entries);
  return entry;
}

function list(userId, { unreadOnly = false, limit = 100, offset = 0, kind = '' } = {}) {
  const capped = Math.min(Math.max(parseInt(limit, 10) || 100, 1), MAX_ENTRIES);
  const start = Math.max(parseInt(offset, 10) || 0, 0);
  const all = readEntries(userId).slice().reverse();
  const filtered = all
    .filter((n) => !unreadOnly || !n.read)
    .filter((n) => !kind || n.kind === kind);
  const page = filtered.slice(start, start + capped);
  return {
    notifications: page,
    unreadCount: all.filter((n) => !n.read).length,
    total: filtered.length,
    limit: capped,
    offset: start,
    hasMore: start + page.length < filtered.length,
  };
}

function markRead(userId, id) {
  const entries = readEntries(userId);
  const entry = entries.find((n) => n.id === id);
  if (!entry) throw storeError('That notification could not be found.', 404);
  entry.read = true;
  writeEntries(userId, entries);
  return entry;
}

function markAllRead(userId) {
  const entries = readEntries(userId);
  let changed = 0;
  for (const n of entries) if (!n.read) { n.read = true; changed += 1; }
  if (changed) writeEntries(userId, entries);
  return { marked: changed };
}

module.exports = { create, list, markRead, markAllRead };
