// Calendar API (Phase 4).
//
//   GET    /api/calendar/status              Google connection state (honest)
//   GET    /api/calendar/oauth/start|callback, POST /oauth/disconnect
//   GET    /api/calendar/calendars           list Google calendars
//   GET    /api/calendar/events              list/search (?calendarId&timeMin&timeMax&q)
//   GET    /api/calendar/events/:id          one event (?calendarId)
//   GET    /api/calendar/agenda              local reminders/tasks + Google events
//   POST   /api/calendar/events/preview      bound approval preview (+ conflicts)
//   POST   /api/calendar/events              create (approval token required)
//   PATCH  /api/calendar/events/:id          update/reschedule (approval token)
//   POST   /api/calendar/events/:id/cancel   cancel (approval token)
//
// Google Calendar is per-account (each account connects its own
// Google account; tokens encrypted per account) — unlike email's
// primary-account model, because calendar tokens were never shared
// device state. Every mutation requires a bound single-use approval
// token from a preview call showing the exact event + conflicts:
// "always confirm consequential calendar changes before execution".
const express = require('express');
const oauth = require('../services/googleCalendarOAuth');
const calendar = require('../services/googleCalendar');
const approvalGate = require('../services/approvalGate');
const reminders = require('../services/reminders');
const localTasks = require('../services/tasks');
const userSettings = require('../services/userSettings');
const activity = require('../services/activityLog');
const { localDayRange, normalizeTimeZone } = require('../services/dateTime');

const router = express.Router();

function handler(fn) {
  return async (req, res, next) => {
    try { await fn(req, res); } catch (err) { next(err); }
  };
}

router.get('/status', (req, res) => {
  res.json({
    success: true,
    google: oauth.getStatus(req.user.id),
    timezone: userSettings.getTimezone(req.user.id),
  });
});

// --- OAuth ---
router.get('/oauth/start', handler(async (req, res) => {
  res.json({ success: true, url: oauth.buildAuthUrl(req.user.id) });
}));
router.get('/oauth/callback', handler(async (req, res) => {
  const base = (process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '');
  try {
    const result = await oauth.handleCallback(req.user.id, { code: req.query.code, state: req.query.state });
    activity.record(req.user.id, { action: 'calendar_connected', details: `Google Calendar connected${result.account ? ` as ${result.account}` : ''}` });
    return res.redirect(`${base}/?calendarOAuth=connected`);
  } catch {
    return res.redirect(`${base}/?calendarOAuth=error`);
  }
}));
router.post('/oauth/disconnect', handler(async (req, res) => {
  const result = oauth.disconnect(req.user.id);
  activity.record(req.user.id, { action: 'calendar_disconnected', details: 'Google Calendar disconnected (local token deleted)' });
  res.json({ success: true, ...result, google: oauth.getStatus(req.user.id) });
}));

// --- Reads ---
router.get('/calendars', handler(async (req, res) => {
  res.json({ success: true, calendars: await calendar.listCalendars(req.user.id) });
}));

router.get('/events', handler(async (req, res) => {
  const q = req.query;
  const events = await calendar.listEvents(req.user.id, {
    calendarId: q.calendarId || 'primary',
    timeMin: q.timeMin || undefined,
    timeMax: q.timeMax || undefined,
    query: q.q || '',
    maxResults: q.maxResults,
  });
  res.json({ success: true, events });
}));

router.get('/events/:id', handler(async (req, res) => {
  const event = await calendar.getEvent(req.user.id, req.query.calendarId || 'primary', req.params.id);
  res.json({ success: true, event });
}));

// Agenda: local reminders + tasks always; Google events only when
// actually connected (googleConnected says which — never faked).
router.get('/agenda', handler(async (req, res) => {
  const timezone = userSettings.getTimezone(req.user.id);
  const range = ['today', 'tomorrow', 'week'].includes(req.query.range) ? req.query.range : 'today';
  const anchor = req.query.date ? new Date(req.query.date) : new Date();
  const offset = range === 'tomorrow' ? 1 : 0;
  const { start } = localDayRange(anchor, timezone, offset);
  const end = localDayRange(anchor, timezone, offset + (range === 'week' ? 7 : 1)).start;
  const inWindow = (iso) => iso && new Date(iso) >= start && new Date(iso) < end;
  const dueReminders = reminders.listReminders(req.user.id, { upcomingOnly: true })
    .filter((r) => inWindow(r.dueAt) || (range === 'today' && r.overdue));
  const dueTasks = localTasks.listTasks(req.user.id, {})
    .filter((t) => t.status !== 'done' && (inWindow(t.deadline) || (range === 'today' && t.overdue)));
  let events = [];
  let googleError = null;
  const google = oauth.getStatus(req.user.id);
  if (google.connected) {
    try {
      events = await calendar.listEvents(req.user.id, {
        calendarId: req.query.calendarId || 'primary',
        timeMin: start.toISOString(),
        timeMax: end.toISOString(),
        maxResults: 250,
      });
    } catch (err) {
      googleError = err.message;
    }
  }
  res.json({
    success: true,
    range,
    timezone,
    windowStart: start.toISOString(),
    windowEnd: end.toISOString(),
    googleConnected: google.connected,
    googleConfigured: google.configured,
    googleDetail: google.detail,
    googleError,
    events,
    reminders: dueReminders,
    tasks: dueTasks,
  });
}));

// --- Mutations (bound approval) ---
function mutationPayload(req, action) {
  const body = req.body || {};
  const timezone = userSettings.getTimezone(req.user.id);
  if (action === 'cancel') {
    return {
      action,
      calendarId: body.calendarId || req.query.calendarId || 'primary',
      eventId: req.params.id || body.eventId || '',
      title: typeof body.title === 'string' ? body.title : '',
      event: null,
    };
  }
  return {
    action,
    calendarId: body.calendarId || 'primary',
    eventId: action === 'update' ? (req.params.id || body.eventId || '') : '',
    title: '',
    event: calendar.validateEventInput(body.event || body, { timezone }),
  };
}

router.post('/events/preview', handler(async (req, res) => {
  const action = req.body?.action;
  if (!['create', 'update', 'cancel'].includes(action)) {
    return res.status(400).json({ success: false, message: 'Preview action must be create, update or cancel.' });
  }
  const payload = mutationPayload(
    { ...req, params: { id: req.body?.eventId || '' } },
    action
  );
  if ((action === 'update' || action === 'cancel') && !payload.eventId) {
    return res.status(400).json({ success: false, message: 'Which event? An event id is required.' });
  }
  // For cancel/update, fetch the current event so the preview shows
  // exactly what exists now (and fails honestly if it is gone).
  let existing = null;
  if (action !== 'create') {
    existing = await calendar.getEvent(req.user.id, payload.calendarId, payload.eventId);
    // payload.title stays exactly as the client sent it so the
    // approval hash matches at execute time; `existing` in the
    // preview shows the real title being cancelled/changed.
  }
  let conflicts = [];
  if (action !== 'cancel') {
    conflicts = await calendar.checkConflicts(req.user.id, payload.event, {
      calendarId: payload.calendarId,
      excludeId: action === 'update' ? payload.eventId : null,
    });
  }
  const approval = approvalGate.issue(req.user.id, `calendar_${action}`, payload);
  res.json({
    success: true,
    preview: { ...payload, existing, conflicts, timezone: normalizeTimeZone(payload.event?.timeZone || userSettings.getTimezone(req.user.id)) },
    ...approval,
  });
}));

router.post('/events', handler(async (req, res) => {
  const payload = mutationPayload(req, 'create');
  approvalGate.consume(req.user.id, 'calendar_create', payload, req.body?.approvalToken);
  const event = await calendar.createEvent(req.user.id, { calendarId: payload.calendarId, event: payload.event });
  res.status(201).json({ success: true, event });
}));

router.patch('/events/:id', handler(async (req, res) => {
  const payload = mutationPayload(req, 'update');
  approvalGate.consume(req.user.id, 'calendar_update', payload, req.body?.approvalToken);
  const event = await calendar.updateEvent(req.user.id, {
    calendarId: payload.calendarId, eventId: payload.eventId, event: payload.event,
  });
  res.json({ success: true, event });
}));

router.post('/events/:id/cancel', handler(async (req, res) => {
  const payload = mutationPayload(req, 'cancel');
  approvalGate.consume(req.user.id, 'calendar_cancel', payload, req.body?.approvalToken);
  const result = await calendar.cancelEvent(req.user.id, {
    calendarId: payload.calendarId, eventId: payload.eventId, title: payload.title,
  });
  res.json({ success: true, ...result });
}));

module.exports = router;
