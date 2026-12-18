// Google Calendar API client (Phase 4) — plain fetch against the
// Calendar API v3 (no googleapis dependency: the surface needed is
// small and fetch keeps the install unchanged). OAuth/token storage
// lives in googleCalendarOAuth.js; this module only calls the API
// with a fresh access token and normalises events for the UI/agent.
//
// Every function refuses honestly when Calendar is not connected —
// callers surface that state instead of inventing events.
const oauth = require('./googleCalendarOAuth');
const { storeError, cleanText } = require('./localStore');
const { normalizeTimeZone } = require('./dateTime');
const activity = require('./activityLog');

const API_BASE = 'https://www.googleapis.com/calendar/v3';
let fetchOverride = null;

function doFetch(url, options) {
  return (fetchOverride || fetch)(url, options);
}

async function api(userId, pathAndQuery, { method = 'GET', body = null } = {}) {
  const token = await oauth.getAccessToken(userId);
  if (!token) {
    const err = storeError(
      oauth.isConfigured()
        ? 'Google Calendar is not connected for this account. Connect it in Settings → Calendar first. Nothing was read or changed.'
        : 'Google Calendar is not configured (no Google Cloud credentials in backend/.env — see docs/calendar-tasks.md). Nothing was read or changed.',
      409
    );
    err.code = 'calendar_not_connected';
    throw err;
  }
  const res = await doFetch(`${API_BASE}${pathAndQuery}`, {
    method,
    headers: {
      Authorization: `Bearer ${token.accessToken}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (res.status === 204) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const detail = data?.error?.message || `Google Calendar API error (${res.status}).`;
    const err = storeError(detail, res.status === 404 ? 404 : 502);
    err.code = 'calendar_api_error';
    throw err;
  }
  return data;
}

// --- Event normalisation / validation -------------------------------

function normalizeEvent(raw, calendarId = 'primary') {
  if (!raw) return null;
  const allDay = Boolean(raw.start?.date && !raw.start?.dateTime);
  return {
    id: raw.id,
    calendarId,
    title: raw.summary || '(No title)',
    description: raw.description || '',
    location: raw.location || '',
    start: raw.start?.dateTime || raw.start?.date || null,
    end: raw.end?.dateTime || raw.end?.date || null,
    allDay,
    timeZone: raw.start?.timeZone || null,
    status: raw.status || 'confirmed',
    recurrence: Array.isArray(raw.recurrence) ? raw.recurrence : [],
    recurringEventId: raw.recurringEventId || null,
    attendees: (raw.attendees || []).map((a) => ({ email: a.email, name: a.displayName || '', responseStatus: a.responseStatus || '' })),
    htmlLink: raw.htmlLink || null,
    organizer: raw.organizer?.email || null,
  };
}

const RRULE_RE = /^RRULE:FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;INTERVAL=\d+)?(;BYDAY=[A-Z,]+)?(;COUNT=\d+)?(;UNTIL=[0-9TZ]+)?$/;

// Validate + normalise an event payload from UI/agent into the exact
// object that will be previewed for approval and then sent. The
// preview binds to THIS normalised shape, so what is approved is
// byte-for-byte what Google receives (modulo JSON key order).
function validateEventInput(input = {}, { timezone = 'Asia/Kolkata' } = {}) {
  const title = cleanText(input.title, 300, 'Event title');
  if (!title) throw storeError('An event needs a title.');
  const description = cleanText(input.description || '', 5000, 'Description');
  const location = cleanText(input.location || '', 500, 'Location');
  const tz = normalizeTimeZone(input.timeZone || timezone);
  const allDay = Boolean(input.allDay);
  let start; let end;
  if (allDay) {
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    start = String(input.start || '').slice(0, 10);
    end = String(input.end || '').slice(0, 10);
    if (!dateRe.test(start)) throw storeError('An all-day event needs a start date (YYYY-MM-DD).');
    if (!dateRe.test(end) || end <= start) {
      // Google all-day end is exclusive; default to the next day.
      const d = new Date(`${start}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      end = d.toISOString().slice(0, 10);
    }
  } else {
    const s = new Date(input.start);
    if (!input.start || Number.isNaN(s.getTime())) throw storeError('An event needs a valid start date and time.');
    const e = input.end ? new Date(input.end) : new Date(s.getTime() + 60 * 60000);
    if (Number.isNaN(e.getTime())) throw storeError('The event end is not a valid date and time.');
    if (e <= s) throw storeError('The event must end after it starts.');
    start = s.toISOString();
    end = e.toISOString();
  }
  const attendees = [];
  for (const a of Array.isArray(input.attendees) ? input.attendees : []) {
    const email = String(typeof a === 'string' ? a : a?.email || '').trim();
    if (!email) continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw storeError(`"${email}" is not a valid attendee email address.`);
    attendees.push(email.toLowerCase());
  }
  let recurrence = [];
  const rawRecurrence = input.recurrence;
  if (rawRecurrence) {
    const list = Array.isArray(rawRecurrence) ? rawRecurrence : [rawRecurrence];
    for (const rule of list) {
      const r = String(rule).trim().toUpperCase();
      if (!RRULE_RE.test(r)) {
        throw storeError(`Unsupported recurrence "${rule}". Use an RRULE like RRULE:FREQ=WEEKLY;BYDAY=MO or RRULE:FREQ=DAILY.`);
      }
      recurrence.push(r);
    }
  }
  return {
    title, description, location, start, end, allDay,
    timeZone: tz,
    attendees: [...new Set(attendees)],
    recurrence,
  };
}

function toGoogleEvent(event) {
  const body = {
    summary: event.title,
    description: event.description || undefined,
    location: event.location || undefined,
    start: event.allDay ? { date: event.start } : { dateTime: event.start, timeZone: event.timeZone },
    end: event.allDay ? { date: event.end } : { dateTime: event.end, timeZone: event.timeZone },
  };
  if (event.attendees?.length) body.attendees = event.attendees.map((email) => ({ email }));
  if (event.recurrence?.length) body.recurrence = event.recurrence;
  return body;
}

// --- Conflict detection (pure, unit-tested) --------------------------
// Overlap = start < otherEnd && otherStart < end. Cancelled events
// and the event being moved (excludeId) never conflict. All-day
// events conflict only with other all-day events on shared dates
// (a birthday does not block a 3 PM meeting).
function findConflicts(candidate, events, { excludeId = null } = {}) {
  const cStart = candidate.allDay ? Date.parse(`${candidate.start}T00:00:00Z`) : Date.parse(candidate.start);
  const cEnd = candidate.allDay ? Date.parse(`${candidate.end}T00:00:00Z`) : Date.parse(candidate.end);
  return (events || []).filter((e) => {
    if (!e || e.status === 'cancelled') return false;
    if (excludeId && e.id === excludeId) return false;
    if (Boolean(e.allDay) !== Boolean(candidate.allDay)) return false;
    const eStart = e.allDay ? Date.parse(`${String(e.start).slice(0, 10)}T00:00:00Z`) : Date.parse(e.start);
    const eEnd = e.allDay ? Date.parse(`${String(e.end).slice(0, 10)}T00:00:00Z`) : Date.parse(e.end);
    if ([cStart, cEnd, eStart, eEnd].some(Number.isNaN)) return false;
    return cStart < eEnd && eStart < cEnd;
  });
}

// --- API operations ---------------------------------------------------

async function listCalendars(userId) {
  const data = await api(userId, '/users/me/calendarList?maxResults=100');
  return (data.items || []).map((c) => ({
    id: c.id,
    summary: c.summary || c.id,
    primary: Boolean(c.primary),
    accessRole: c.accessRole || '',
    timeZone: c.timeZone || null,
    backgroundColor: c.backgroundColor || null,
  }));
}

async function listEvents(userId, { calendarId = 'primary', timeMin, timeMax, query = '', maxResults = 100 } = {}) {
  const params = new URLSearchParams({
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: String(Math.min(Math.max(parseInt(maxResults, 10) || 100, 1), 250)),
  });
  if (timeMin) params.set('timeMin', new Date(timeMin).toISOString());
  if (timeMax) params.set('timeMax', new Date(timeMax).toISOString());
  if (query) params.set('q', String(query));
  const data = await api(userId, `/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`);
  return (data.items || []).map((e) => normalizeEvent(e, calendarId));
}

async function searchEvents(userId, { calendarId = 'primary', query = '', timeMin, maxResults = 50 } = {}) {
  return listEvents(userId, {
    calendarId,
    query,
    timeMin: timeMin || new Date().toISOString(),
    maxResults,
  });
}

async function getEvent(userId, calendarId, eventId) {
  const data = await api(userId, `/calendars/${encodeURIComponent(calendarId || 'primary')}/events/${encodeURIComponent(eventId)}`);
  return normalizeEvent(data, calendarId || 'primary');
}

// Conflicts for a candidate event, checked against the live calendar
// window around it. Used by the approval preview (UI + agent) so
// the user sees the clash BEFORE approving.
async function checkConflicts(userId, candidate, { calendarId = 'primary', excludeId = null } = {}) {
  const padMs = 24 * 60 * 60000;
  const startMs = candidate.allDay ? Date.parse(`${candidate.start}T00:00:00Z`) : Date.parse(candidate.start);
  const endMs = candidate.allDay ? Date.parse(`${candidate.end}T00:00:00Z`) : Date.parse(candidate.end);
  const events = await listEvents(userId, {
    calendarId,
    timeMin: new Date(startMs - padMs).toISOString(),
    timeMax: new Date(endMs + padMs).toISOString(),
    maxResults: 250,
  });
  return findConflicts(candidate, events, { excludeId });
}

// Mutations. Callers MUST have approval first (approvalGate token in
// routes, executor pause for the agent) — this module records the
// activity entry but does not itself gate, mirroring emailService.
async function createEvent(userId, { calendarId = 'primary', event, source = 'app' } = {}) {
  const data = await api(userId, `/calendars/${encodeURIComponent(calendarId)}/events`, {
    method: 'POST',
    body: toGoogleEvent(event),
  });
  const created = normalizeEvent(data, calendarId);
  activity.record(userId, { action: 'calendar_event_created', details: `"${created.title}" ${created.start} → ${created.end}`, source });
  return created;
}

async function updateEvent(userId, { calendarId = 'primary', eventId, event, source = 'app' } = {}) {
  const data = await api(userId, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, {
    method: 'PATCH',
    body: toGoogleEvent(event),
  });
  const updated = normalizeEvent(data, calendarId);
  activity.record(userId, { action: 'calendar_event_updated', details: `"${updated.title}" ${updated.start} → ${updated.end}`, source });
  return updated;
}

async function cancelEvent(userId, { calendarId = 'primary', eventId, title = '', source = 'app' } = {}) {
  await api(userId, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' });
  activity.record(userId, { action: 'calendar_event_cancelled', details: `"${title || eventId}" cancelled`, source });
  return { cancelled: true, eventId, calendarId };
}

module.exports = {
  listCalendars, listEvents, searchEvents, getEvent,
  createEvent, updateEvent, cancelEvent,
  validateEventInput, toGoogleEvent, normalizeEvent,
  findConflicts, checkConflicts,
  __setFetchOverride(fn) { fetchOverride = fn || null; },
};
