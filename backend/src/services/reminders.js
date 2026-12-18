// Local reminders (Phase 4) — fully functional without Google.
// Per-account atomic JSON: backend/data/users/<id>/reminders.json.
//
// Model: `dueAt` is the next occurrence instant (UTC ISO); the
// wall-clock time + timezone are kept so recurrence preserves the
// local time across DST. `lastFiredFor` records the occurrence
// instant that already fired — the scheduler persists the fired
// marker (and the advanced next occurrence) BEFORE creating the
// notification/activity entries, so a crash or restart can never
// duplicate-fire the same occurrence (at worst, in a crash between
// the two writes, one notification entry is lost — the reminder
// itself still shows as due/completed correctly).
const crypto = require('crypto');
const { readJson, writeJson, storeError, cleanText } = require('./localStore');
const { zonedParts, wallTimeToUtc, addDaysToDate, daysInMonth, normalizeTimeZone } = require('./dateTime');
const notifications = require('./notifications');
const activity = require('./activityLog');

const FILE = 'reminders.json';
const MAX_REMINDERS = 1000;
const RECURRENCE_TYPES = ['none', 'daily', 'weekly', 'monthly', 'weekdays'];

function readReminders(userId) {
  const data = readJson(userId, FILE, { reminders: [] });
  return Array.isArray(data.reminders) ? data.reminders : [];
}
function writeReminders(userId, reminders) {
  writeJson(userId, FILE, { reminders });
}

function normalizeRecurrence(input) {
  if (!input || typeof input !== 'object') return { type: 'none', interval: 1, weekdays: [] };
  const type = RECURRENCE_TYPES.includes(input.type) ? input.type : null;
  if (!type) throw storeError(`Recurrence must be one of: ${RECURRENCE_TYPES.join(', ')}.`);
  const interval = Math.min(Math.max(parseInt(input.interval, 10) || 1, 1), 365);
  let weekdays = [];
  if (type === 'weekdays') {
    weekdays = [...new Set((Array.isArray(input.weekdays) ? input.weekdays : [])
      .map((d) => parseInt(d, 10)).filter((d) => d >= 0 && d <= 6))].sort();
    if (!weekdays.length) throw storeError('Pick at least one weekday for a custom-weekday reminder.');
  }
  let until = null;
  if (input.until) {
    const d = new Date(input.until);
    if (Number.isNaN(d.getTime())) throw storeError('The recurrence end date is not a valid date.');
    until = d.toISOString();
  }
  return { type, interval, weekdays, ...(until ? { until } : {}) };
}

function normalizeInput(userId, input, existing = null) {
  const title = cleanText(input.title ?? existing?.title, 300, 'Title');
  if (!title) throw storeError('A reminder needs a title.');
  const notes = cleanText(input.notes ?? existing?.notes ?? '', 2000, 'Notes');
  const timezone = normalizeTimeZone(input.timezone || existing?.timezone);
  const dueRaw = input.dueAt ?? existing?.dueAt;
  const due = new Date(dueRaw);
  if (!dueRaw || Number.isNaN(due.getTime())) {
    throw storeError('A reminder needs a valid date and time.');
  }
  const recurrence = normalizeRecurrence(input.recurrence ?? existing?.recurrence);
  // Anchor day-of-month for monthly recurrence (Jan 31 -> Feb 28 ->
  // Mar 31, not Mar 28): remember the intended day.
  const anchorDay = recurrence.type === 'monthly'
    ? (existing?.anchorDay && input.dueAt === undefined ? existing.anchorDay : zonedParts(due, timezone).day)
    : null;
  return { title, notes, timezone, dueAt: due.toISOString(), recurrence, anchorDay };
}

// The next occurrence strictly after `afterIso`, or null when the
// recurrence has ended. Pure function — unit-tested directly.
function nextOccurrence(reminder, afterIso) {
  const rec = reminder.recurrence || { type: 'none' };
  if (rec.type === 'none') return null;
  const tz = normalizeTimeZone(reminder.timezone);
  const after = new Date(afterIso);
  const base = zonedParts(new Date(reminder.dueAt), tz);
  const time = { hour: base.hour, minute: base.minute, second: 0 };
  const interval = Math.max(1, rec.interval || 1);
  let candidate = null;

  if (rec.type === 'daily' || rec.type === 'weekly') {
    const stepDays = rec.type === 'daily' ? interval : 7 * interval;
    // Walk forward from the current occurrence date.
    let date = { year: base.year, month: base.month, day: base.day };
    for (let i = 0; i < 400; i++) {
      date = addDaysToDate(date, stepDays);
      candidate = wallTimeToUtc({ ...date, ...time }, tz);
      if (candidate > after) break;
      candidate = null;
    }
  } else if (rec.type === 'weekdays') {
    const days = new Set(rec.weekdays || []);
    let date = { year: base.year, month: base.month, day: base.day };
    for (let i = 0; i < 400; i++) {
      date = addDaysToDate(date, 1);
      if (!days.has(date.weekday)) continue;
      candidate = wallTimeToUtc({ ...date, ...time }, tz);
      if (candidate > after) break;
      candidate = null;
    }
  } else if (rec.type === 'monthly') {
    const anchor = reminder.anchorDay || base.day;
    let { year, month } = base;
    for (let i = 0; i < 240; i++) {
      month += interval;
      while (month > 12) { month -= 12; year += 1; }
      const day = Math.min(anchor, daysInMonth(year, month));
      candidate = wallTimeToUtc({ year, month, day, ...time }, tz);
      if (candidate > after) break;
      candidate = null;
    }
  }
  if (!candidate) return null;
  if (rec.until && candidate > new Date(rec.until)) return null;
  return candidate.toISOString();
}

function publicReminder(r, now = new Date()) {
  return {
    ...r,
    overdue: r.status !== 'completed' && new Date(r.dueAt) <= now,
  };
}

function listReminders(userId, { status = '', upcomingOnly = false, limit = 200 } = {}) {
  const now = new Date();
  return readReminders(userId)
    .filter((r) => !status || r.status === status)
    .filter((r) => !upcomingOnly || r.status !== 'completed')
    .sort((a, b) => {
      const rank = (r) => (r.status === 'completed' ? 2 : new Date(r.dueAt) <= now ? 0 : 1);
      return rank(a) - rank(b) || new Date(a.dueAt) - new Date(b.dueAt);
    })
    .slice(0, Math.min(Math.max(parseInt(limit, 10) || 200, 1), MAX_REMINDERS))
    .map((r) => publicReminder(r, now));
}

function getReminder(userId, id) {
  const r = readReminders(userId).find((x) => x.id === id);
  if (!r) throw storeError('That reminder could not be found.', 404);
  return publicReminder(r);
}

function createReminder(userId, input = {}, { source = 'app' } = {}) {
  const reminders = readReminders(userId);
  if (reminders.length >= MAX_REMINDERS) throw storeError(`You have ${MAX_REMINDERS} reminders — delete some before adding more.`);
  const now = new Date().toISOString();
  const reminder = {
    id: crypto.randomUUID(),
    ...normalizeInput(userId, input),
    status: 'active',
    snoozedUntil: null,
    lastFiredFor: null,
    fireCount: 0,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
  };
  reminders.push(reminder);
  writeReminders(userId, reminders);
  activity.record(userId, { action: 'reminder_created', details: `"${reminder.title}" due ${reminder.dueAt}`, source });
  return publicReminder(reminder);
}

function mutate(userId, id, fn) {
  const reminders = readReminders(userId);
  const index = reminders.findIndex((r) => r.id === id);
  if (index < 0) throw storeError('That reminder could not be found.', 404);
  const updated = fn({ ...reminders[index] });
  updated.updatedAt = new Date().toISOString();
  reminders[index] = updated;
  writeReminders(userId, reminders);
  return publicReminder(updated);
}

function updateReminder(userId, id, input = {}) {
  return mutate(userId, id, (existing) => {
    const normalized = normalizeInput(userId, input, existing);
    const dueChanged = normalized.dueAt !== existing.dueAt;
    return {
      ...existing,
      ...normalized,
      // A new due time is a new occurrence: it may fire again.
      ...(dueChanged ? { status: 'active', snoozedUntil: null, lastFiredFor: null, completedAt: null } : {}),
    };
  });
}

function deleteReminder(userId, id) {
  const reminders = readReminders(userId);
  const next = reminders.filter((r) => r.id !== id);
  if (next.length === reminders.length) throw storeError('That reminder could not be found.', 404);
  writeReminders(userId, next);
  return { deleted: true, id };
}

// Complete the current occurrence. Recurring reminders advance to
// the next future occurrence and stay active; one-off reminders
// complete for good.
function completeReminder(userId, id, { source = 'app' } = {}) {
  const result = mutate(userId, id, (r) => {
    if (r.recurrence?.type && r.recurrence.type !== 'none') {
      const next = nextOccurrence(r, new Date().toISOString());
      if (next) return { ...r, dueAt: next, status: 'active', snoozedUntil: null, lastFiredFor: null };
    }
    return { ...r, status: 'completed', completedAt: new Date().toISOString(), snoozedUntil: null };
  });
  activity.record(userId, {
    action: 'reminder_completed',
    details: result.status === 'completed'
      ? `"${result.title}" completed`
      : `"${result.title}" completed for this occurrence; next ${result.dueAt}`,
    source,
  });
  return result;
}

function snoozeReminder(userId, id, { minutes = 10, until = null } = {}) {
  const mins = Math.min(Math.max(parseInt(minutes, 10) || 10, 1), 7 * 24 * 60);
  const target = until ? new Date(until) : new Date(Date.now() + mins * 60000);
  if (Number.isNaN(target.getTime()) || target <= new Date()) {
    throw storeError('Snooze time must be in the future.');
  }
  return mutate(userId, id, (r) => {
    if (r.status === 'completed') throw storeError('A completed reminder cannot be snoozed.');
    return { ...r, dueAt: target.toISOString(), snoozedUntil: target.toISOString(), status: 'active', lastFiredFor: null };
  });
}

// Scheduler tick for one account: fire every due occurrence exactly
// once. Returns the fired reminders (for tests / logging counts).
function tickUser(userId, now = new Date()) {
  const reminders = readReminders(userId);
  const fired = [];
  let changed = false;
  for (const r of reminders) {
    if (r.status === 'completed') continue;
    if (new Date(r.dueAt) > now) continue;
    if (r.lastFiredFor === r.dueAt) continue; // already fired this occurrence
    const firedFor = r.dueAt;
    r.lastFiredFor = firedFor;
    r.fireCount = (r.fireCount || 0) + 1;
    r.snoozedUntil = null;
    r.updatedAt = now.toISOString();
    if (r.recurrence?.type && r.recurrence.type !== 'none') {
      // Advance beyond `now` in one step: occurrences missed while
      // the backend was off fire once (for the latest), not in a burst.
      let next = nextOccurrence(r, firedFor);
      let missed = 0;
      while (next && new Date(next) <= now) {
        missed += 1;
        const probe = { ...r, dueAt: next };
        next = nextOccurrence(probe, next);
        if (missed > 1000) break;
      }
      if (next) {
        r.dueAt = next;
        r.status = 'active';
        r.lastFiredFor = null; // next occurrence has not fired
      } else {
        r.status = 'due'; // recurrence ended; stays visible until completed
      }
      fired.push({ reminder: { ...r }, firedFor, missed });
    } else {
      r.status = 'due';
      fired.push({ reminder: { ...r }, firedFor, missed: 0 });
    }
    changed = true;
  }
  if (!changed) return [];
  // Persist fired markers FIRST (duplicate-fire guard), then record
  // the notification + activity entries.
  writeReminders(userId, reminders);
  for (const { reminder, missed } of fired) {
    notifications.create(userId, {
      kind: 'reminder',
      title: `Reminder: ${reminder.title}`,
      body: missed > 0 ? `Due now (${missed} earlier occurrence${missed === 1 ? '' : 's'} missed while the app was off).` : 'Due now.',
      relatedId: reminder.id,
    });
    activity.record(userId, {
      action: 'reminder_fired',
      details: `"${reminder.title}" fired${missed ? ` (${missed} missed occurrence(s) collapsed into one)` : ''}`,
      source: 'scheduler',
    });
  }
  return fired;
}

module.exports = {
  listReminders, getReminder, createReminder, updateReminder,
  deleteReminder, completeReminder, snoozeReminder,
  nextOccurrence, normalizeRecurrence, tickUser, RECURRENCE_TYPES,
};
