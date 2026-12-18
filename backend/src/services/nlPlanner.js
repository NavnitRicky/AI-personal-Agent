// Natural-language parsing for calendar / reminders / tasks
// (Phase 4). Deterministic rules — the same philosophy as the
// agent's rules planner: the model may suggest a plan, but dates,
// times and ambiguity are decided here, in code, relative to the
// account timezone (default Asia/Kolkata). Ambiguous input returns
// a clarification question instead of a guessed instant; nothing
// consequential is ever scheduled on a guess.
//
// Weekday convention (documented in docs/calendar-tasks.md):
//   "on Monday"  = the coming Monday (1–6 days ahead). If today IS
//                  Monday it is ambiguous (today or next week?) and
//                  we ask. "next Monday" on a Monday = +7 days;
//                  on any other day it means the coming Monday.
const { zonedParts, wallTimeToUtc, addDaysToDate, normalizeTimeZone } = require('./dateTime');

const WEEKDAYS = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4,
  friday: 5, fri: 5, saturday: 6, sat: 6,
};
const MONTHS = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11,
  december: 12, dec: 12,
};

// Parse a time-of-day. Returns { hour, minute, ambiguous, matched }
// or null. "at 10" with no am/pm and hour <= 12 is ambiguous.
function parseTime(text) {
  const t = ` ${text.toLowerCase()} `;
  let m = t.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)\b/);
  if (m) {
    let hour = Number(m[1]);
    const minute = Number(m[2] || 0);
    const pm = m[3].startsWith('p');
    if (hour < 1 || hour > 12 || minute > 59) return null;
    if (pm && hour !== 12) hour += 12;
    if (!pm && hour === 12) hour = 0;
    return { hour, minute, ambiguous: false, matched: m[0].trim() };
  }
  m = t.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (m) return { hour: Number(m[1]), minute: Number(m[2]), ambiguous: false, matched: m[0].trim() };
  if (/\bnoon\b/.test(t)) return { hour: 12, minute: 0, ambiguous: false, matched: 'noon' };
  if (/\bmidnight\b/.test(t)) return { hour: 0, minute: 0, ambiguous: false, matched: 'midnight' };
  m = t.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\b/);
  if (m) {
    const hour = Number(m[1]);
    const minute = Number(m[2] || 0);
    if (hour > 23 || minute > 59) return null;
    // "at 15" is unambiguous 24h; "at 10" could be either.
    return { hour, minute, ambiguous: hour >= 1 && hour <= 12, matched: m[0].trim() };
  }
  return null;
}

// Parse date + optional time from text.
// Returns { instant, hasDate, hasTime, ambiguous, clarification,
//           dateOnly } — instant is a Date or null.
function parseDateTime(text, { now = new Date(), timezone = 'Asia/Kolkata', requireTime = false } = {}) {
  const tz = normalizeTimeZone(timezone);
  const t = ` ${String(text || '').toLowerCase()} `;
  const todayParts = zonedParts(now, tz);
  const time = parseTime(text);
  let date = null;
  let hasDate = false;
  let clarification = null;

  const relative = t.match(/\bin\s+(\d+)\s*(minutes?|mins?|hours?|hrs?|days?)\b/);
  if (relative) {
    const n = Number(relative[1]);
    const unit = relative[2];
    const ms = unit.startsWith('day') ? n * 86400000 : unit.startsWith('h') ? n * 3600000 : n * 60000;
    return { instant: new Date(now.getTime() + ms), hasDate: true, hasTime: true, ambiguous: false, clarification: null, dateOnly: false };
  }
  if (/\bday after tomorrow\b/.test(t)) {
    date = addDaysToDate(todayParts, 2); hasDate = true;
  } else if (/\btomorrow\b/.test(t)) {
    date = addDaysToDate(todayParts, 1); hasDate = true;
  } else if (/\btoday\b|\btonight\b/.test(t)) {
    date = { year: todayParts.year, month: todayParts.month, day: todayParts.day }; hasDate = true;
  }

  if (!hasDate) {
    // ISO date 2026-12-25
    let m = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
    if (m) {
      date = { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }; hasDate = true;
    }
  }
  if (!hasDate) {
    // 25 December (2026) / December 25 (2026)
    let m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b(?:\s+(\d{4}))?/);
    if (!m) {
      const m2 = t.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:\s+(\d{4}))?/);
      if (m2) m = [m2[0], m2[2], m2[1], m2[3]];
    }
    if (m) {
      const day = Number(m[1]);
      const month = MONTHS[m[2]];
      let year = m[3] ? Number(m[3]) : todayParts.year;
      date = { year, month, day }; hasDate = true;
      // No year given and the date already passed: next year is the
      // only sensible reading for a future reminder/event, but say
      // so via clarification only when it is far past? Convention:
      // roll to next year silently is a guess — instead keep this
      // year and let the past-check below ask.
      void year;
    }
  }
  if (!hasDate) {
    // Numeric d/m(/yyyy). Both parts <= 12 is genuinely ambiguous
    // (5/6 = 5 June in India, May 6 in the US) — ask, never guess.
    const m = t.match(/\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/);
    if (m) {
      const a = Number(m[1]); const b = Number(m[2]);
      if (a <= 12 && b <= 12 && a !== b) {
        clarification = `Is that ${a}/${b} as day/month (${a} ${monthName(b)}) or month/day (${monthName(a)} ${b})? Please say the date with the month name, like "5 June".`;
        return { instant: null, hasDate: true, hasTime: Boolean(time), ambiguous: true, clarification, dateOnly: !time };
      }
      const day = a > 12 ? a : b;
      const month = a > 12 ? b : a;
      let year = m[3] ? Number(m[3]) : todayParts.year;
      if (year < 100) year += 2000;
      date = { year, month, day }; hasDate = true;
    }
  }
  if (!hasDate) {
    const m = t.match(/\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)\b/);
    if (m) {
      const target = WEEKDAYS[m[2]];
      const isNext = Boolean(m[1]);
      let delta = (target - todayParts.weekday + 7) % 7;
      if (delta === 0) {
        if (isNext) delta = 7;
        else {
          clarification = `Today is ${capitalise(m[2])}. Did you mean today${time ? ` at ${formatTime(time)}` : ''}, or next ${capitalise(m[2])}? Please say "today" or "next ${capitalise(m[2])}".`;
          return { instant: null, hasDate: true, hasTime: Boolean(time), ambiguous: true, clarification, dateOnly: !time };
        }
      }
      date = addDaysToDate(todayParts, delta); hasDate = true;
    }
  }

  if (time?.ambiguous) {
    clarification = `Did you mean ${time.hour}:${String(time.minute).padStart(2, '0')} AM or PM? Please say it with AM/PM so I schedule the right time.`;
    return { instant: null, hasDate, hasTime: true, ambiguous: true, clarification, dateOnly: false };
  }
  if (!hasDate && !time) {
    return { instant: null, hasDate: false, hasTime: false, ambiguous: false, clarification: null, dateOnly: false };
  }
  if (!hasDate && time) {
    // Time only: today if still ahead, otherwise tomorrow — but
    // that roll-over is a guess for a consequential action, so ask
    // when today's time has already passed.
    date = { year: todayParts.year, month: todayParts.month, day: todayParts.day };
    const candidate = wallTimeToUtc({ ...date, hour: time.hour, minute: time.minute }, tz);
    if (candidate <= now) {
      clarification = `${formatTime(time)} today has already passed. Did you mean tomorrow at ${formatTime(time)}? Please say "tomorrow at ${formatTime(time)}" if so.`;
      return { instant: null, hasDate: false, hasTime: true, ambiguous: true, clarification, dateOnly: false };
    }
    return { instant: candidate, hasDate: false, hasTime: true, ambiguous: false, clarification: null, dateOnly: false };
  }
  if (hasDate && !time) {
    if (requireTime) {
      clarification = 'What time should that be? Please add a time, like "at 10 AM".';
      return { instant: null, hasDate: true, hasTime: false, ambiguous: true, clarification, dateOnly: true };
    }
    // Date-only (task deadlines): end of that local day.
    const instant = wallTimeToUtc({ ...date, hour: 23, minute: 59 }, tz);
    return { instant, hasDate: true, hasTime: false, ambiguous: false, clarification: null, dateOnly: true };
  }
  const instant = wallTimeToUtc({ ...date, hour: time.hour, minute: time.minute }, tz);
  if (instant <= now) {
    clarification = 'That date and time is already in the past. Please give a future date and time.';
    return { instant: null, hasDate: true, hasTime: true, ambiguous: true, clarification, dateOnly: false };
  }
  return { instant, hasDate: true, hasTime: true, ambiguous: false, clarification: null, dateOnly: false };
}

function monthName(m) {
  return ['January','February','March','April','May','June','July','August','September','October','November','December'][m - 1] || '';
}
function capitalise(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
function formatTime(time) {
  const suffix = time.hour >= 12 ? 'PM' : 'AM';
  const h = time.hour % 12 === 0 ? 12 : time.hour % 12;
  return `${h}:${String(time.minute).padStart(2, '0')} ${suffix}`;
}

// Recurrence phrases: "every day", "daily", "every Monday",
// "every weekday", "weekly", "every month", "monthly".
function parseRecurrence(text) {
  const t = ` ${String(text || '').toLowerCase()} `;
  if (/\bevery\s+weekday\b|\bweekdays\b/.test(t)) return { type: 'weekdays', interval: 1, weekdays: [1, 2, 3, 4, 5] };
  const everyDay = t.match(/\bevery\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (everyDay) return { type: 'weekdays', interval: 1, weekdays: [WEEKDAYS[everyDay[1]]] };
  if (/\bevery\s+day\b|\bdaily\b/.test(t)) return { type: 'daily', interval: 1, weekdays: [] };
  if (/\bevery\s+week\b|\bweekly\b/.test(t)) return { type: 'weekly', interval: 1, weekdays: [] };
  if (/\bevery\s+month\b|\bmonthly\b/.test(t)) return { type: 'monthly', interval: 1, weekdays: [] };
  return { type: 'none', interval: 1, weekdays: [] };
}

// Remove date/time/recurrence phrases from a title candidate.
function stripDatePhrases(text) {
  return String(text || '')
    .replace(/\b(day after tomorrow|tomorrow|today|tonight)\b/gi, ' ')
    .replace(/\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi, ' ')
    .replace(/\bevery\s+(day|week|month|weekday|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi, ' ')
    .replace(/\b(daily|weekly|monthly|weekdays)\b/gi, ' ')
    .replace(/\bin\s+\d+\s*(minutes?|mins?|hours?|hrs?|days?)\b/gi, ' ')
    .replace(/\bat\s+\d{1,2}(:\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?\b/gi, ' ')
    .replace(/\b\d{1,2}(:\d{2})?\s*(am|pm)\b/gi, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}(st|nd|rd|th)?\s+(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)(\s+\d{4})?\b/gi, ' ')
    .replace(/\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\s+\d{1,2}(st|nd|rd|th)?(\s+\d{4})?\b/gi, ' ')
    .replace(/\bfor\s+\d+\s*(minutes?|mins?|hours?|hrs?)\b/gi, ' ')
    .replace(/\b(on|at|by|before)\s*$/i, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, '')
    .trim();
}

function parseDurationMinutes(text) {
  const m = String(text || '').toLowerCase().match(/\bfor\s+(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?)\b/);
  if (!m) return 60;
  const n = Number(m[1]);
  return Math.min(Math.max(m[2].startsWith('h') ? Math.round(n * 60) : Math.round(n), 5), 24 * 60);
}

// Main entry: classify a calendar/reminder/task instruction.
// Returns null when the instruction is not one of these (the rest
// of the planner handles it), otherwise an intent object. Intents
// with `clarification` set must be asked, never executed.
function parsePlannerIntent(instruction, { now = new Date(), timezone = 'Asia/Kolkata' } = {}) {
  const text = String(instruction || '').trim();
  const t = text.toLowerCase();
  const tz = normalizeTimeZone(timezone);

  // --- Reads -------------------------------------------------------
  if (/\bwhat do i have to do today\b|\bwhat'?s on (my )?(schedule|calendar|agenda) today\b|\bmy (day|agenda) today\b|\btoday'?s (schedule|agenda|tasks|plan)\b/.test(t)) {
    return { kind: 'today_agenda' };
  }
  if (/\b(show|list|what are|see)\b[^.]*\b(pending|open|my)?\s*tasks\b|\bmy tasks\b|\bpending tasks\b|\boverdue tasks\b/.test(t) && !/\b(add|create|new)\b/.test(t)) {
    return { kind: 'list_tasks', filter: /\boverdue\b/.test(t) ? 'overdue' : 'pending' };
  }
  if (/\b(show|list|see|check)\b[^.]*\breminders\b|\bmy reminders\b|\bupcoming reminders\b/.test(t)) {
    return { kind: 'list_reminders' };
  }
  if (/\b(what|show|list|see|check|do i have)\b[^.]*\b(calendar|schedule|meetings?|events?|appointments?)\b/.test(t)
    && !/\b(schedule|book|create|add|cancel|move|reschedule)\b/.test(t)) {
    const range = /\bthis week\b|\bweek\b/.test(t) ? 'week' : /\btomorrow\b/.test(t) ? 'tomorrow' : 'today';
    return { kind: 'list_calendar', range };
  }

  // --- Move / reschedule an existing event -------------------------
  let m = text.match(/^(?:please\s+)?(?:move|reschedule|shift|postpone)\s+(?:my\s+)?(.+?)\s+to\s+(.+)$/i);
  if (m) {
    const query = stripDatePhrases(m[1].replace(/\b(meeting|event|appointment)\b/i, (w) => w)).trim() || m[1].trim();
    // Date-only move ("Move my meeting to Friday") keeps the
    // event's existing time of day — bound at approval time.
    const when = parseDateTime(m[2], { now, timezone: tz, requireTime: false });
    if (when.clarification) return { kind: 'move_event', query, clarification: when.clarification };
    if (!when.instant) return { kind: 'move_event', query, clarification: 'When should I move it to? Please give a date and time, like "Friday at 3 PM".' };
    if (when.dateOnly) {
      const parts = zonedParts(when.instant, tz);
      const newDate = `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
      return { kind: 'move_event', query: cleanQuery(query), newDate, timezone: tz };
    }
    return { kind: 'move_event', query: cleanQuery(query), newStart: when.instant.toISOString(), timezone: tz };
  }

  // --- Cancel an existing event ------------------------------------
  m = text.match(/^(?:please\s+)?cancel\s+(?:my\s+)?(.+)$/i);
  if (m && /\b(meeting|event|appointment|calendar|call|class|session)\b/i.test(m[1])) {
    return { kind: 'cancel_event', query: cleanQuery(stripDatePhrases(m[1])) };
  }

  // --- Complete a task ----------------------------------------------
  m = text.match(/^(?:please\s+)?(?:mark|complete|finish)\s+(?:the\s+)?(.+?)(?:\s+task)?(?:\s+as\s+(?:done|complete))?$/i);
  if (m && /\b(task|done|complete)\b/i.test(text) && !/\bmeeting|event\b/i.test(text)) {
    return { kind: 'complete_task', query: cleanQuery(m[1]) };
  }

  // --- Create a reminder --------------------------------------------
  if (/\bremind me\b/i.test(text) || /^reminder[:\s]/i.test(text)) {
    const recurrence = parseRecurrence(text);
    const when = parseDateTime(text, { now, timezone: tz, requireTime: recurrence.type === 'none' });
    let titlePart = text
      .replace(/^(?:please\s+)?remind me\s*/i, '')
      .replace(/^reminder[:\s]*/i, '')
      .replace(/^(?:to|about)\s+/i, '');
    // "Remind me tomorrow at 10 AM to study DBMS": title follows "to".
    const toSplit = titlePart.match(/\bto\s+(.+)$/i);
    if (toSplit && /^(tomorrow|today|tonight|next|on|at|every|in)\b/i.test(titlePart)) {
      titlePart = toSplit[1];
    }
    const title = capitalise(stripDatePhrases(titlePart));
    if (!title) return { kind: 'create_reminder', clarification: 'What should I remind you about?' };
    if (when.clarification) return { kind: 'create_reminder', title, clarification: when.clarification };
    if (!when.instant) {
      return { kind: 'create_reminder', title, clarification: 'When should I remind you? Please add a date and time, like "tomorrow at 10 AM".' };
    }
    return {
      kind: 'create_reminder',
      title,
      dueAt: when.instant.toISOString(),
      timezone: tz,
      recurrence,
    };
  }

  // --- Create a task --------------------------------------------------
  m = text.match(/^(?:please\s+)?(?:add|create|new)\s+(?:a\s+)?task[:\s]+(.+)$/i)
    || text.match(/^(?:please\s+)?(?:add|create)\s+(.+?)\s+to my (?:task list|tasks|to-?do list)$/i);
  if (m) {
    const when = parseDateTime(text, { now, timezone: tz, requireTime: false });
    if (when.clarification) return { kind: 'create_task', clarification: when.clarification };
    const priority = /\burgent\b/i.test(text) ? 'urgent' : /\bhigh priority\b/i.test(text) ? 'high' : /\blow priority\b/i.test(text) ? 'low' : 'medium';
    const categoryMatch = text.match(/\bcategory[:\s]+([A-Za-z][\w -]{0,40})/i);
    let title = stripDatePhrases(m[1]
      .replace(/\b(urgent|high priority|low priority)\b/gi, ' ')
      .replace(/\bcategory[:\s]+[A-Za-z][\w -]{0,40}/i, ' ')
      .replace(/\bby\s*$/i, ' '));
    title = capitalise(title);
    if (!title) return { kind: 'create_task', clarification: 'What is the task?' };
    return {
      kind: 'create_task',
      title,
      deadline: when.instant ? when.instant.toISOString() : null,
      priority,
      category: categoryMatch ? capitalise(categoryMatch[1].trim()) : 'General',
    };
  }

  // --- Create a calendar event ---------------------------------------
  if (/^(?:please\s+)?(?:schedule|book|add|create|set up)\b/i.test(text)
    && (/\b(meeting|event|appointment|call|class|session)\b/i.test(text) || /\bschedule\b/i.test(text))) {
    const recurrence = parseRecurrence(text);
    const when = parseDateTime(text, { now, timezone: tz, requireTime: true });
    let titlePart = text.replace(/^(?:please\s+)?(?:schedule|book|add|create|set up)\s+(?:a\s+|an\s+|the\s+)?/i, '');
    let title = capitalise(stripDatePhrases(titlePart));
    if (!title) title = 'Meeting';
    if (/^meeting$/i.test(title)) title = 'Meeting';
    if (when.clarification) return { kind: 'create_event', title, clarification: when.clarification };
    if (!when.instant) {
      return { kind: 'create_event', title, clarification: 'When should I schedule it? Please add a date and time, like "Monday at 3 PM".' };
    }
    const duration = parseDurationMinutes(text);
    const attendees = [...text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((x) => x[0]);
    const rrule = recurrence.type === 'daily' ? 'RRULE:FREQ=DAILY'
      : recurrence.type === 'weekly' ? 'RRULE:FREQ=WEEKLY'
        : recurrence.type === 'monthly' ? 'RRULE:FREQ=MONTHLY'
          : recurrence.type === 'weekdays' ? `RRULE:FREQ=WEEKLY;BYDAY=${recurrence.weekdays.map((d) => ['SU','MO','TU','WE','TH','FR','SA'][d]).join(',')}`
            : null;
    return {
      kind: 'create_event',
      event: {
        title,
        start: when.instant.toISOString(),
        end: new Date(when.instant.getTime() + duration * 60000).toISOString(),
        timeZone: tz,
        attendees,
        recurrence: rrule ? [rrule] : [],
      },
    };
  }

  return null;
}

function cleanQuery(q) {
  return String(q || '')
    .replace(/^(?:the|my)\s+/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { parsePlannerIntent, parseDateTime, parseTime, parseRecurrence, stripDatePhrases };
