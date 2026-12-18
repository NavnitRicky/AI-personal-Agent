// Per-account activity log — the record the Activity Centre reads.
// Every consequential or notable event (reminder fired/completed,
// task completed, calendar created/updated/cancelled, connection
// changes, publishing, dev/document actions) appends one entry:
// { id, action, timestamp, status, details, result, error, source }.
// Status is honest: success only when the action succeeded, failed
// when it did not, pending while it awaits approval/completion,
// info for neutral events. Capped; newest first on read.
const crypto = require('crypto');
const { readJson, writeJson } = require('./localStore');

const FILE = 'activity.json';
const MAX_ENTRIES = 500;
const STATUSES = ['success', 'failed', 'pending', 'info'];

function readEntries(userId) {
  const data = readJson(userId, FILE, { entries: [] });
  return Array.isArray(data.entries) ? data.entries : [];
}

// Never throws into the caller's path: activity recording must not
// break the action it records. Failures are swallowed here only.
function record(userId, { action, status = 'success', details = '', result = null, error = null, source = 'app' } = {}) {
  if (!userId || !action) return null;
  try {
    const entry = {
      id: crypto.randomUUID(),
      action: String(action),
      timestamp: new Date().toISOString(),
      status: STATUSES.includes(status) ? status : 'info',
      details: String(details || '').slice(0, 1000),
      result: result ? String(result).slice(0, 1000) : null,
      error: error ? String(error).slice(0, 1000) : null,
      source: String(source || 'app'),
    };
    const entries = readEntries(userId);
    entries.push(entry);
    writeJson(userId, FILE, { entries: entries.slice(-MAX_ENTRIES) });
    return entry;
  } catch {
    return null;
  }
}

function filtered(userId, { action = '', status = '', source = '', search = '' } = {}) {
  const q = String(search || '').trim().toLowerCase();
  return readEntries(userId)
    .filter((e) => !action || e.action === action)
    .filter((e) => !status || e.status === status)
    .filter((e) => !source || e.source === source)
    .filter((e) => !q || `${e.action} ${e.details || ''} ${e.result || ''} ${e.error || ''} ${e.source || ''}`.toLowerCase().includes(q))
    .slice()
    .reverse();
}

// Paginated, filtered read for the Activity Centre (Phase 9).
// Isolation is structural: entries live in the account's own store.
function listPage(userId, { limit = 50, offset = 0, action = '', status = '', source = '', search = '' } = {}) {
  const capped = Math.min(Math.max(parseInt(limit, 10) || 50, 1), MAX_ENTRIES);
  const start = Math.max(parseInt(offset, 10) || 0, 0);
  const all = filtered(userId, { action, status, source, search });
  const page = all.slice(start, start + capped);
  return {
    activity: page,
    total: all.length,
    limit: capped,
    offset: start,
    hasMore: start + page.length < all.length,
  };
}

// Back-compat: earlier callers expect a plain newest-first array.
function list(userId, { limit = 100, action = '', status = '', source = '', search = '' } = {}) {
  return listPage(userId, { limit, action, status, source, search }).activity;
}

module.exports = { record, list, listPage, MAX_ENTRIES, STATUSES };
