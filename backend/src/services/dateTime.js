// Timezone-aware date/time helpers (Phase 4) — no new dependency:
// Node's built-in Intl carries the full IANA tz database, which is
// all a single-user local app needs. All instants are stored as UTC
// ISO strings; wall-clock arithmetic ("tomorrow at 10 AM",
// "every Monday 9 AM") is done in the account's timezone so DST
// transitions keep the local time the user asked for.

const DEFAULT_TIMEZONE = 'Asia/Kolkata';

function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

function normalizeTimeZone(tz) {
  return isValidTimeZone(tz) ? tz.trim() : DEFAULT_TIMEZONE;
}

// Wall-clock parts of an instant in a timezone.
function zonedParts(date, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: normalizeTimeZone(timeZone),
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    weekday: 'short',
  });
  const parts = {};
  for (const p of dtf.formatToParts(date)) parts[p.type] = p.value;
  const weekdays = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: weekdays[parts.weekday],
  };
}

// Offset (ms) of `timeZone` at instant `date`: wallClock - UTC.
function tzOffsetMs(date, timeZone) {
  const p = zonedParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// Convert a wall-clock time in `timeZone` to the UTC instant.
// Two-pass offset resolution handles DST edges: the offset at the
// first guess may differ from the offset at the true instant.
function wallTimeToUtc({ year, month, day, hour = 0, minute = 0, second = 0 }, timeZone) {
  const tz = normalizeTimeZone(timeZone);
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  let utc = guess - tzOffsetMs(new Date(guess), tz);
  const refined = guess - tzOffsetMs(new Date(utc), tz);
  if (refined !== utc) utc = refined;
  return new Date(utc);
}

// Add calendar days to a wall-clock date (pure date math, no tz).
function addDaysToDate({ year, month, day }, days) {
  const d = new Date(Date.UTC(year, month - 1, day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay() };
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// Start (00:00 wall) and end of the local day containing `date`,
// as UTC instants. `dayOffset` shifts by whole local days.
function localDayRange(date, timeZone, dayOffset = 0) {
  const p = zonedParts(date, timeZone);
  const startDate = addDaysToDate(p, dayOffset);
  const endDate = addDaysToDate(p, dayOffset + 1);
  return {
    start: wallTimeToUtc({ ...startDate, hour: 0, minute: 0 }, timeZone),
    end: wallTimeToUtc({ ...endDate, hour: 0, minute: 0 }, timeZone),
    date: startDate,
  };
}

function formatInTimeZone(iso, timeZone, options = {}) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso || '');
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: normalizeTimeZone(timeZone),
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric',
    hour: 'numeric', minute: '2-digit', hour12: true,
    ...options,
  }).format(d);
}

module.exports = {
  DEFAULT_TIMEZONE,
  isValidTimeZone,
  normalizeTimeZone,
  zonedParts,
  tzOffsetMs,
  wallTimeToUtc,
  addDaysToDate,
  daysInMonth,
  localDayRange,
  formatInTimeZone,
};
