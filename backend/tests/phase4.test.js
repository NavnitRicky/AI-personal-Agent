// Phase 4 tests — Calendar, Reminders, Tasks.
// Unit: recurrence/next-occurrence, NL date parsing, conflict
// detection, task filtering/overdue. Mocked: Google Calendar API
// (fetch override) + OAuth token exchange. Integration: real
// Express app on an ephemeral port, temp data dir, two accounts.
// No real Google/network. Fictional example.com addresses only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

process.env.APP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mypersonalai-phase4-'));
delete process.env.GROQ_API_KEY;
delete process.env.GOOGLE_OAUTH_CLIENT_ID;
delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const reminders = require('../src/services/reminders');
const localTasks = require('../src/services/tasks');
const notifications = require('../src/services/notifications');
const activity = require('../src/services/activityLog');
const userSettings = require('../src/services/userSettings');
const calendar = require('../src/services/googleCalendar');
const calendarOAuth = require('../src/services/googleCalendarOAuth');
const permissions = require('../src/services/permissions');
const { parsePlannerIntent, parseDateTime } = require('../src/services/nlPlanner');
const { ruleBasedPlan, repairPlan } = require('../src/services/agentPlanner');
const { runTool, getTool } = require('../src/services/agentTools');
const authService = require('../src/services/authService');
const agentTasks = require('../src/services/agentTasks');
const { executeTask, finishApprovedTask } = require('../src/services/agentExecutor');
const { createApp } = require('../src/app');

const primary = authService.register({ email: 'primary@example.com', password: 'password-123', name: 'Primary' });
const second = authService.register({ email: 'second@example.com', password: 'password-123', name: 'Second' });
const A = primary.user.id;
const B = second.user.id;

// Friday 2026-12-18 10:00 IST.
const NOW = new Date('2026-12-18T04:30:00.000Z');
const IST = 'Asia/Kolkata';

// --- NL date parsing ---------------------------------------------------

test('NL: "Remind me tomorrow at 10 AM to study DBMS" parses in IST', () => {
  const intent = parsePlannerIntent('Remind me tomorrow at 10 AM to study DBMS', { now: NOW, timezone: IST });
  assert.equal(intent.kind, 'create_reminder');
  assert.equal(intent.title, 'Study DBMS');
  assert.equal(intent.dueAt, '2026-12-19T04:30:00.000Z'); // 10:00 IST
});

test('NL: "Schedule a meeting on Monday at 3 PM" finds coming Monday 15:00 IST', () => {
  const intent = parsePlannerIntent('Schedule a meeting on Monday at 3 PM', { now: NOW, timezone: IST });
  assert.equal(intent.kind, 'create_event');
  assert.equal(intent.event.title, 'Meeting');
  assert.equal(intent.event.start, '2026-12-21T09:30:00.000Z');
  assert.equal(intent.event.end, '2026-12-21T10:30:00.000Z'); // default 1h
});

test('NL: relative "in 2 hours", agenda and pending-tasks reads', () => {
  const rel = parsePlannerIntent('Remind me in 2 hours to drink water', { now: NOW, timezone: IST });
  assert.equal(rel.dueAt, '2026-12-18T06:30:00.000Z');
  assert.equal(parsePlannerIntent('What do I have to do today?', { now: NOW }).kind, 'today_agenda');
  assert.deepEqual(parsePlannerIntent('Show my pending tasks', { now: NOW }), { kind: 'list_tasks', filter: 'pending' });
  assert.equal(parsePlannerIntent("What's on my calendar tomorrow?", { now: NOW }).range, 'tomorrow');
});

test('NL: ambiguous inputs clarify instead of guessing', () => {
  // Today IS Friday.
  const sameDay = parsePlannerIntent('Schedule a meeting on Friday at 3 PM', { now: NOW, timezone: IST });
  assert.match(sameDay.clarification, /Today is Friday/);
  const noMeridiem = parsePlannerIntent('Remind me at 10 to call home', { now: NOW, timezone: IST });
  assert.match(noMeridiem.clarification, /AM or PM/);
  const numeric = parseDateTime('on 5/6 at 10 AM', { now: NOW, timezone: IST });
  assert.equal(numeric.ambiguous, true);
  const noTime = parsePlannerIntent('Remind me tomorrow to study', { now: NOW, timezone: IST });
  assert.match(noTime.clarification, /What time/);
  const past = parsePlannerIntent('Remind me today at 9 AM to study', { now: NOW, timezone: IST });
  assert.match(past.clarification, /already in the past/);
});

test('NL: move to a date keeps time-of-day; move with time is exact', () => {
  const wed = new Date('2026-12-16T04:30:00.000Z');
  const dateOnly = parsePlannerIntent('Move my meeting to Friday', { now: wed, timezone: IST });
  assert.equal(dateOnly.kind, 'move_event');
  assert.equal(dateOnly.newDate, '2026-12-18');
  const exact = parsePlannerIntent('Move my dentist appointment to Monday at 11 AM', { now: NOW, timezone: IST });
  assert.equal(exact.query, 'dentist appointment');
  assert.equal(exact.newStart, '2026-12-21T05:30:00.000Z');
});

test('NL: task creation with deadline/priority; cancel; complete', () => {
  const task = parsePlannerIntent('Add a task: finish DBMS assignment by tomorrow, high priority', { now: NOW, timezone: IST });
  assert.equal(task.kind, 'create_task');
  assert.equal(task.priority, 'high');
  assert.equal(task.deadline, '2026-12-19T18:29:00.000Z'); // end of day IST
  assert.equal(parsePlannerIntent('Cancel my dentist appointment', { now: NOW }).kind, 'cancel_event');
  const done = parsePlannerIntent('Mark the DBMS assignment task as done', { now: NOW });
  assert.equal(done.kind, 'complete_task');
});

test('planner: reminder plan is approval-gated; clarify plan has no steps', () => {
  const plan = ruleBasedPlan('Remind me tomorrow at 10 AM to study DBMS', { now: NOW, timezone: IST });
  assert.equal(plan.needsApproval, true);
  assert.equal(plan.steps[0].tool, 'create_reminder');
  assert.match(plan.approvalDescription, /Study DBMS/);
  const clarify = ruleBasedPlan('Schedule a meeting on Friday at 3 PM', { now: NOW, timezone: IST });
  assert.equal(clarify.kind, 'clarify');
  assert.equal(clarify.steps.length, 0);
  // A model plan proposing a calendar mutation is rejected.
  const modelPlan = { kind: 'answer', steps: [{ tool: 'create_calendar_event', args: { event: {} } }], needsApproval: false };
  assert.equal(repairPlan(modelPlan, 'schedule something'), null);
});

test('permissions: phase 4 reads are read-only, mutations consequential; classifier agrees', () => {
  for (const name of ['list_calendar_events', 'search_calendar_events', 'list_reminders', 'list_tasks', 'today_agenda']) {
    assert.equal(permissions.classifyTool(name).classification, 'read-only', name);
    assert.equal(getTool(name).readOnly, true, name);
  }
  for (const name of ['create_calendar_event', 'update_calendar_event', 'cancel_calendar_event', 'create_reminder', 'create_task', 'complete_task']) {
    assert.equal(permissions.classifyTool(name).classification, 'consequential', name);
    assert.equal(getTool(name).needsApproval, true, name);
  }
  assert.equal(permissions.classifySensitivity('Schedule a meeting on Monday at 3 PM').sensitive, true);
  assert.equal(permissions.classifySensitivity('Remind me tomorrow at 10 AM to study').sensitive, true);
  assert.equal(permissions.classifySensitivity('Show my pending tasks').sensitive, false);
  assert.equal(permissions.classifySensitivity("What's on my calendar tomorrow?").sensitive, false);
});

// --- Reminders ----------------------------------------------------------

test('reminders: CRUD + validation + per-account isolation', () => {
  const r = reminders.createReminder(A, { title: 'Study DBMS', dueAt: '2026-12-19T04:30:00.000Z', timezone: IST });
  assert.equal(r.status, 'active');
  assert.equal(reminders.listReminders(B).length, 0);
  assert.throws(() => reminders.getReminder(B, r.id), /could not be found/);
  assert.throws(() => reminders.createReminder(A, { title: '', dueAt: '2026-12-19T04:30:00Z' }), /needs a title/);
  assert.throws(() => reminders.createReminder(A, { title: 'x', dueAt: 'junk' }), /valid date/);
  const updated = reminders.updateReminder(A, r.id, { title: 'Study DBMS chapter 4' });
  assert.equal(updated.title, 'Study DBMS chapter 4');
  reminders.deleteReminder(A, r.id);
  assert.equal(reminders.listReminders(A).filter((x) => x.id === r.id).length, 0);
});

test('reminders: next occurrence daily/weekly/monthly/weekdays (IST wall time)', () => {
  const base = { timezone: IST, dueAt: '2026-12-18T03:30:00.000Z', anchorDay: 18 }; // Fri 09:00 IST
  assert.equal(
    reminders.nextOccurrence({ ...base, recurrence: { type: 'daily', interval: 1 } }, base.dueAt),
    '2026-12-19T03:30:00.000Z'
  );
  assert.equal(
    reminders.nextOccurrence({ ...base, recurrence: { type: 'weekly', interval: 2 } }, base.dueAt),
    '2027-01-01T03:30:00.000Z'
  );
  // Mon/Wed/Fri from Friday -> Monday.
  assert.equal(
    reminders.nextOccurrence({ ...base, recurrence: { type: 'weekdays', weekdays: [1, 3, 5] } }, base.dueAt),
    '2026-12-21T03:30:00.000Z'
  );
  // Monthly anchor Jan 31 -> Feb 28 -> Mar 31.
  const jan31 = { timezone: IST, dueAt: '2027-01-31T03:30:00.000Z', anchorDay: 31, recurrence: { type: 'monthly', interval: 1 } };
  const feb = reminders.nextOccurrence(jan31, jan31.dueAt);
  assert.equal(feb, '2027-02-28T03:30:00.000Z');
  assert.equal(reminders.nextOccurrence({ ...jan31, dueAt: feb }, feb), '2027-03-31T03:30:00.000Z');
  // Until bound ends recurrence.
  assert.equal(
    reminders.nextOccurrence({ ...base, recurrence: { type: 'daily', interval: 1, until: '2026-12-18T23:59:00.000Z' } }, base.dueAt),
    null
  );
});

test('reminders: due firing happens exactly once across ticks/restarts', () => {
  const due = new Date(Date.now() - 60000).toISOString();
  const r = reminders.createReminder(A, { title: 'Fire once', dueAt: due, timezone: IST });
  const first = reminders.tickUser(A, new Date());
  assert.equal(first.filter((f) => f.reminder.id === r.id).length, 1);
  assert.equal(reminders.getReminder(A, r.id).status, 'due');
  // Second tick (simulating restart) must not re-fire.
  const secondTick = reminders.tickUser(A, new Date());
  assert.equal(secondTick.filter((f) => f.reminder.id === r.id).length, 0);
  const notes = notifications.list(A).notifications.filter((n) => n.relatedId === r.id);
  assert.equal(notes.length, 1);
  assert.match(notes[0].title, /Fire once/);
  assert.ok(activity.list(A).some((e) => e.action === 'reminder_fired' && /Fire once/.test(e.details)));
});

test('reminders: recurring tick advances and collapses missed occurrences', () => {
  const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString();
  const r = reminders.createReminder(A, {
    title: 'Daily standup', dueAt: threeDaysAgo, timezone: IST,
    recurrence: { type: 'daily', interval: 1 },
  });
  const fired = reminders.tickUser(A, new Date()).filter((f) => f.reminder.id === r.id);
  assert.equal(fired.length, 1);
  assert.ok(fired[0].missed >= 2);
  const after = reminders.getReminder(A, r.id);
  assert.equal(after.status, 'active');
  assert.ok(new Date(after.dueAt) > new Date());
});

test('reminders: snooze and complete (recurring advances, one-off completes)', () => {
  const r = reminders.createReminder(A, { title: 'Snooze me', dueAt: new Date(Date.now() - 1000).toISOString(), timezone: IST });
  const snoozed = reminders.snoozeReminder(A, r.id, { minutes: 30 });
  assert.ok(new Date(snoozed.dueAt) > new Date(Date.now() + 25 * 60000));
  assert.equal(snoozed.status, 'active');
  const done = reminders.completeReminder(A, r.id);
  assert.equal(done.status, 'completed');
  assert.throws(() => reminders.snoozeReminder(A, r.id, { minutes: 5 }), /completed/);

  const rec = reminders.createReminder(A, {
    title: 'Weekly review', dueAt: new Date(Date.now() + 3600000).toISOString(), timezone: IST,
    recurrence: { type: 'weekly', interval: 1 },
  });
  const advanced = reminders.completeReminder(A, rec.id);
  assert.equal(advanced.status, 'active');
  assert.ok(new Date(advanced.dueAt) > new Date(Date.now() + 6 * 86400000));
});

// --- Tasks --------------------------------------------------------------

test('tasks: CRUD, overdue, filtering, sorting, progress/status coherence', () => {
  const overdue = localTasks.createTask(A, {
    title: 'Overdue assignment', priority: 'high', category: 'Study',
    deadline: new Date(Date.now() - 86400000).toISOString(),
  });
  assert.equal(overdue.overdue, true);
  const future = localTasks.createTask(A, {
    title: 'Future task', priority: 'low', category: 'Personal',
    deadline: new Date(Date.now() + 86400000).toISOString(),
  });
  assert.equal(localTasks.listTasks(B).length, 0); // isolation
  assert.ok(localTasks.listTasks(A, { overdueOnly: true }).some((t) => t.id === overdue.id));
  assert.ok(localTasks.listTasks(A, { category: 'study' }).some((t) => t.id === overdue.id));
  assert.ok(localTasks.listTasks(A, { search: 'future' }).some((t) => t.id === future.id));
  const byPriority = localTasks.listTasks(A, { sort: 'priority' });
  assert.ok(byPriority.findIndex((t) => t.id === overdue.id) < byPriority.findIndex((t) => t.id === future.id));
  const done = localTasks.updateTask(A, overdue.id, { status: 'done' });
  assert.equal(done.progress, 100);
  assert.equal(done.overdue, false);
  assert.ok(activity.list(A).some((e) => e.action === 'task_completed'));
  assert.throws(() => localTasks.createTask(A, { title: 'x', priority: 'critical' }), /Priority must be/);
  localTasks.deleteTask(A, future.id);
  assert.throws(() => localTasks.getTask(A, future.id), /could not be found/);
});

// --- Settings / notifications / activity --------------------------------

test('settings: timezone defaults to Asia/Kolkata, validates, isolates', () => {
  assert.equal(userSettings.getTimezone(B), 'Asia/Kolkata');
  userSettings.updateSettings(B, { timezone: 'Europe/London' });
  assert.equal(userSettings.getTimezone(B), 'Europe/London');
  assert.equal(userSettings.getTimezone(A), 'Asia/Kolkata');
  assert.throws(() => userSettings.updateSettings(B, { timezone: 'Mars/Olympus' }), /not a recognised timezone/);
  userSettings.updateSettings(B, { timezone: 'Asia/Kolkata' });
});

test('notifications: list/mark read isolation', () => {
  const n = notifications.create(B, { kind: 'reminder', title: 'Reminder: test', body: 'Due now.' });
  assert.equal(notifications.list(B, { unreadOnly: true }).unreadCount >= 1, true);
  notifications.markRead(B, n.id);
  assert.equal(notifications.list(B).notifications.find((x) => x.id === n.id).read, true);
  assert.throws(() => notifications.markRead(A, n.id), /could not be found/);
});

// --- Google Calendar (mocked API) ----------------------------------------

let googleCalls = [];
let googleEvents = [];
function mockGoogleFetch(url, options = {}) {
  const method = options.method || 'GET';
  googleCalls.push({ url: String(url), method, body: options.body ? JSON.parse(options.body) : null });
  const json = (status, data) => Promise.resolve({
    ok: status >= 200 && status < 300, status,
    json: () => Promise.resolve(data),
  });
  const u = String(url);
  if (u.includes('/users/me/calendarList')) {
    return json(200, { items: [{ id: 'primary', summary: 'me@example.com', primary: true, accessRole: 'owner', timeZone: IST }] });
  }
  if (method === 'GET' && u.includes('/events?')) {
    const q = new URL(u).searchParams.get('q');
    const items = googleEvents.filter((e) => !q || (e.summary || '').toLowerCase().includes(q.toLowerCase()));
    return json(200, { items });
  }
  if (method === 'GET' && /\/events\/[^?]+$/.test(u)) {
    const id = decodeURIComponent(u.split('/events/')[1]);
    const found = googleEvents.find((e) => e.id === id);
    return found ? json(200, found) : json(404, { error: { message: 'Not Found' } });
  }
  if (method === 'POST' && u.endsWith('/events')) {
    const created = { id: `evt-${googleEvents.length + 1}`, status: 'confirmed', ...JSON.parse(options.body) };
    googleEvents.push(created);
    return json(200, created);
  }
  if (method === 'PATCH') {
    const id = decodeURIComponent(u.split('/events/')[1]);
    const idx = googleEvents.findIndex((e) => e.id === id);
    googleEvents[idx] = { ...googleEvents[idx], ...JSON.parse(options.body) };
    return json(200, googleEvents[idx]);
  }
  if (method === 'DELETE') {
    const id = decodeURIComponent(u.split('/events/')[1]);
    googleEvents = googleEvents.filter((e) => e.id !== id);
    return json(204, {});
  }
  return json(404, { error: { message: `unmocked ${method} ${u}` } });
}

function connectCalendarForTest(userId) {
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-client-id';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-client-secret';
  calendarOAuth.__writeTokensForTest(userId, {
    refreshToken: 'fake-refresh', accessToken: 'fake-access',
    expiresAt: Date.now() + 3600000, account: 'me@example.com',
    connectedAt: new Date().toISOString(),
  });
  calendar.__setFetchOverride(mockGoogleFetch);
}
test.afterEach(() => {
  calendar.__setFetchOverride(null);
  calendarOAuth.__setFetchOverride(null);
  delete process.env.GOOGLE_OAUTH_CLIENT_ID;
  delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  googleCalls = [];
  googleEvents = [];
});

test('calendar: honest not-configured / not-connected states', async () => {
  calendarOAuth.disconnect(B);
  const status = calendarOAuth.getStatus(B);
  assert.equal(status.configured, false);
  assert.equal(status.connected, false);
  assert.match(status.detail, /not configured/);
  await assert.rejects(calendar.listCalendars(B), /not configured/);
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'x';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'y';
  assert.match(calendarOAuth.getStatus(B).detail, /not connected yet/);
  await assert.rejects(calendar.listEvents(B, {}), /not connected/);
});

test('calendar: OAuth callback stores encrypted tokens; wrong state refused', async () => {
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'test-client-id';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'test-client-secret';
  const url = calendarOAuth.buildAuthUrl(B);
  assert.match(url, /calendar\.events/);
  assert.match(url, /calendar\.readonly/);
  const state = new URL(url).searchParams.get('state');
  await assert.rejects(
    calendarOAuth.handleCallback(A, { code: 'code', state }),
    /invalid or has expired/
  );
  const url2 = calendarOAuth.buildAuthUrl(B);
  const state2 = new URL(url2).searchParams.get('state');
  calendarOAuth.__setFetchOverride((u) => {
    if (String(u).includes('oauth2.googleapis.com/token')) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ access_token: 'at', refresh_token: 'rt', expires_in: 3600 }) });
    }
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ email: 'me@example.com' }) });
  });
  const result = await calendarOAuth.handleCallback(B, { code: 'code', state: state2 });
  assert.equal(result.connected, true);
  assert.equal(result.account, 'me@example.com');
  const raw = fs.readFileSync(path.join(process.env.APP_DATA_DIR, 'users', B, 'calendar-oauth.enc'), 'utf8');
  assert.ok(!raw.includes('rt')); // encrypted at rest
  calendarOAuth.disconnect(B);
  assert.equal(calendarOAuth.isConnected(B), false);
});

test('calendar: mocked list/search/create/update/cancel + recurring payload', async () => {
  connectCalendarForTest(A);
  googleEvents = [{
    id: 'evt-existing', summary: 'Dentist appointment', status: 'confirmed',
    start: { dateTime: '2026-12-21T05:30:00.000Z', timeZone: IST },
    end: { dateTime: '2026-12-21T06:30:00.000Z', timeZone: IST },
  }];
  const calendars = await calendar.listCalendars(A);
  assert.equal(calendars[0].primary, true);
  const found = await calendar.searchEvents(A, { query: 'dentist' });
  assert.equal(found.length, 1);
  assert.equal(found[0].title, 'Dentist appointment');

  const event = calendar.validateEventInput({
    title: 'Weekly sync', start: '2026-12-21T09:30:00.000Z', end: '2026-12-21T10:30:00.000Z',
    timeZone: IST, attendees: ['priya@example.com'], recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'],
  });
  const created = await calendar.createEvent(A, { event });
  assert.equal(created.title, 'Weekly sync');
  const post = googleCalls.find((c) => c.method === 'POST');
  assert.deepEqual(post.body.recurrence, ['RRULE:FREQ=WEEKLY;BYDAY=MO']);
  assert.deepEqual(post.body.attendees, [{ email: 'priya@example.com' }]);
  assert.equal(post.body.start.timeZone, IST);

  const moved = await calendar.updateEvent(A, {
    eventId: 'evt-existing',
    event: calendar.validateEventInput({ title: 'Dentist appointment', start: '2026-12-22T05:30:00.000Z', end: '2026-12-22T06:30:00.000Z', timeZone: IST }),
  });
  assert.equal(moved.start, '2026-12-22T05:30:00.000Z');
  const cancelled = await calendar.cancelEvent(A, { eventId: created.id, title: created.title });
  assert.equal(cancelled.cancelled, true);
  assert.ok(activity.list(A).some((e) => e.action === 'calendar_event_created'));
  assert.ok(activity.list(A).some((e) => e.action === 'calendar_event_cancelled'));
  calendarOAuth.disconnect(A);
});

test('calendar: conflict detection (overlap, touching, cancelled, all-day, self)', () => {
  const candidate = { title: 'New', start: '2026-12-21T09:30:00.000Z', end: '2026-12-21T10:30:00.000Z', allDay: false };
  const events = [
    { id: '1', title: 'Overlap', start: '2026-12-21T10:00:00.000Z', end: '2026-12-21T11:00:00.000Z', status: 'confirmed' },
    { id: '2', title: 'Touching', start: '2026-12-21T10:30:00.000Z', end: '2026-12-21T11:30:00.000Z', status: 'confirmed' },
    { id: '3', title: 'Cancelled overlap', start: '2026-12-21T09:45:00.000Z', end: '2026-12-21T10:15:00.000Z', status: 'cancelled' },
    { id: '4', title: 'All day', start: '2026-12-21', end: '2026-12-22', allDay: true, status: 'confirmed' },
  ];
  assert.deepEqual(calendar.findConflicts(candidate, events).map((e) => e.id), ['1']);
  assert.deepEqual(calendar.findConflicts(candidate, events, { excludeId: '1' }), []);
  assert.throws(() => calendar.validateEventInput({ title: 'x', start: '2026-12-21T10:00:00Z', end: '2026-12-21T09:00:00Z' }), /end after it starts/);
  assert.throws(() => calendar.validateEventInput({ title: 'x', start: '2026-12-21T10:00:00Z', recurrence: ['RRULE:FREQ=HOURLY'] }), /Unsupported recurrence/);
});

test('tools: phase 4 mutations refuse without approval', async () => {
  await assert.rejects(runTool('create_reminder', { title: 'x', dueAt: new Date().toISOString(), userId: A }), /requires approval/);
  await assert.rejects(runTool('create_calendar_event', { event: { title: 'x', start: new Date().toISOString() }, userId: A }), /requires approval/);
  await assert.rejects(runTool('create_task', { title: 'x', userId: A }), /requires approval/);
});

// --- Agent end-to-end (approval flow) ------------------------------------

async function runAgent(instruction, userId) {
  const task = agentTasks.createTask(instruction, { userId, supabaseOwnerId: null });
  await executeTask(task.id);
  return agentTasks.getTask(task.id, userId);
}

test('agent: reminder command pauses for approval, approve creates exactly it', async () => {
  const task = await runAgent('Remind me tomorrow at 10 AM to study DBMS', A);
  assert.equal(task.status, 'awaiting_approval');
  assert.equal(task.toolResults.planner_preview.kind, 'create_reminder');
  assert.equal(reminders.listReminders(A).filter((r) => r.title === 'Study DBMS').length, 0);
  agentTasks.approveTask(task.id, A);
  const finished = await finishApprovedTask(task.id);
  assert.equal(finished.status, 'completed');
  assert.match(finished.summary, /Reminder set: "Study DBMS"/);
  assert.equal(reminders.listReminders(A).filter((r) => r.title === 'Study DBMS').length, 1);
  // Double-approve cannot duplicate.
  const again = await finishApprovedTask(task.id);
  assert.equal(reminders.listReminders(A).filter((r) => r.title === 'Study DBMS').length, 1);
  void again;
});

test('agent: ambiguous schedule asks clarification and creates nothing', async () => {
  const task = await runAgent('Schedule a meeting at 10', A);
  assert.equal(task.status, 'completed');
  assert.match(task.summary, /AM or PM/);
});

test('agent: today agenda + pending tasks are read-only (no approval)', async () => {
  localTasks.createTask(A, { title: 'Agenda task', deadline: new Date().toISOString() });
  const agenda = await runAgent('What do I have to do today?', A);
  assert.equal(agenda.status, 'completed');
  assert.match(agenda.summary, /Today/);
  assert.match(agenda.summary, /not connected/); // honest calendar state
  const list = await runAgent('Show my pending tasks', A);
  assert.equal(list.status, 'completed');
  assert.match(list.summary, /Agenda task/);
});

test('agent: calendar create pauses with conflict preview; approve creates (mocked Google)', async () => {
  connectCalendarForTest(A);
  const intent = parsePlannerIntent('Schedule a meeting in 7 days', { timezone: IST });
  const start = new Date(intent.event.start);
  googleEvents = [{
    id: 'evt-clash', summary: 'Existing clash', status: 'confirmed',
    start: { dateTime: new Date(start.getTime() - 1800000).toISOString(), timeZone: IST },
    end: { dateTime: new Date(start.getTime() + 1800000).toISOString(), timeZone: IST },
  }];
  const task = await runAgent('Schedule a meeting in 7 days', A);
  assert.equal(task.status, 'awaiting_approval');
  assert.equal(task.toolResults.planner_preview.kind, 'calendar_create');
  assert.equal(task.toolResults.planner_preview.conflicts.length, 1);
  assert.equal(task.toolResults.planner_preview.conflicts[0].title, 'Existing clash');
  assert.equal(googleCalls.filter((c) => c.method === 'POST').length, 0);
  agentTasks.approveTask(task.id, A);
  const finished = await finishApprovedTask(task.id);
  assert.equal(finished.status, 'completed');
  assert.match(finished.summary, /Event created/);
  assert.equal(googleCalls.filter((c) => c.method === 'POST').length, 1);
  calendarOAuth.disconnect(A);
});

test('agent: calendar create without connection fails honestly before approval', async () => {
  calendarOAuth.disconnect(A);
  const task = await runAgent('Schedule a meeting on Monday at 3 PM', A);
  assert.equal(task.status, 'failed');
  assert.match(task.errorMessage, /not configured|not connected/);
  assert.match(task.errorMessage, /Nothing was changed/);
});

test('agent: move binds exactly one event; ambiguous match fails with list', async () => {
  connectCalendarForTest(A);
  const base = Date.now() + 3 * 86400000;
  googleEvents = [
    { id: 'm1', summary: 'Team meeting', status: 'confirmed', start: { dateTime: new Date(base).toISOString() }, end: { dateTime: new Date(base + 3600000).toISOString() } },
    { id: 'm2', summary: 'Team meeting', status: 'confirmed', start: { dateTime: new Date(base + 86400000).toISOString() }, end: { dateTime: new Date(base + 90000000).toISOString() } },
  ];
  const ambiguous = await runAgent('Move my team meeting to Monday at 4 PM', A);
  assert.equal(ambiguous.status, 'failed');
  assert.match(ambiguous.errorMessage, /More than one/);
  googleEvents = [googleEvents[0]];
  const task = await runAgent('Move my team meeting to Monday at 4 PM', A);
  assert.equal(task.status, 'awaiting_approval');
  assert.equal(task.toolResults.planner_preview.existing.id, 'm1');
  agentTasks.approveTask(task.id, A);
  const finished = await finishApprovedTask(task.id);
  assert.equal(finished.status, 'completed');
  assert.match(finished.summary, /Event moved/);
  assert.ok(googleCalls.some((c) => c.method === 'PATCH'));
  calendarOAuth.disconnect(A);
});

// --- HTTP integration -----------------------------------------------------

let server;
let base;
function req(method, p, { token, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request(`${base}${p}`, {
      method,
      headers: {
        'X-MyPersonalAI-Client': 'web',
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch { /* plain */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
test.before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('http: phase 4 endpoints are 401 unauthenticated', async () => {
  for (const p of ['/api/calendar/status', '/api/calendar/agenda', '/api/reminders', '/api/tasks', '/api/notifications', '/api/activity', '/api/settings']) {
    assert.equal((await req('GET', p)).status, 401, p);
  }
});

test('http: calendar status honest not-connected; local reminder/task flow + isolation', async () => {
  const tokenA = primary.token;
  const tokenB = second.token;
  const status = await req('GET', '/api/calendar/status', { token: tokenA });
  assert.equal(status.status, 200);
  assert.equal(status.json.google.connected, false);
  assert.equal(status.json.timezone, 'Asia/Kolkata');

  const created = await req('POST', '/api/reminders', {
    token: tokenA,
    body: { title: 'HTTP reminder', dueAt: new Date(Date.now() + 3600000).toISOString() },
  });
  assert.equal(created.status, 201);
  const listB = await req('GET', '/api/reminders', { token: tokenB });
  assert.ok(!listB.json.reminders.some((r) => r.id === created.json.reminder.id));
  assert.equal((await req('GET', `/api/reminders/${created.json.reminder.id}`, { token: tokenB })).status, 404);

  const task = await req('POST', '/api/tasks', { token: tokenA, body: { title: 'HTTP task', priority: 'high' } });
  assert.equal(task.status, 201);
  const agenda = await req('GET', '/api/calendar/agenda?range=today', { token: tokenA });
  assert.equal(agenda.json.googleConnected, false);
  // Today window is exactly one IST day.
  assert.equal(new Date(agenda.json.windowEnd) - new Date(agenda.json.windowStart), 86400000);
  assert.match(agenda.json.googleDetail, /not configured|not connected/);

  const settings = await req('PATCH', '/api/settings', { token: tokenA, body: { timezone: 'Asia/Kolkata' } });
  assert.equal(settings.json.settings.timezone, 'Asia/Kolkata');
  assert.equal((await req('PATCH', '/api/settings', { token: tokenA, body: { timezone: 'Nope/Zone' } })).status, 400);
});

test('http: calendar mutation requires bound approval token (mocked Google)', async () => {
  connectCalendarForTest(A);
  googleEvents = [];
  const tokenA = primary.token;
  const event = {
    title: 'Approved event',
    start: new Date(Date.now() + 86400000).toISOString(),
    end: new Date(Date.now() + 90000000).toISOString(),
    timeZone: IST,
  };
  // No token -> 403, nothing created.
  const unapproved = await req('POST', '/api/calendar/events', { token: tokenA, body: { calendarId: 'primary', event } });
  assert.equal(unapproved.status, 403);
  assert.equal(googleCalls.filter((c) => c.method === 'POST').length, 0);
  // Preview -> token; tampered payload -> 403; exact payload -> 201.
  const preview = await req('POST', '/api/calendar/events/preview', {
    token: tokenA, body: { action: 'create', calendarId: 'primary', event },
  });
  assert.equal(preview.status, 200);
  assert.ok(preview.json.approvalToken);
  assert.deepEqual(preview.json.preview.conflicts, []);
  const tampered = await req('POST', '/api/calendar/events', {
    token: tokenA,
    body: { calendarId: 'primary', event: { ...event, title: 'Sneaky change' }, approvalToken: preview.json.approvalToken },
  });
  assert.equal(tampered.status, 403);
  const preview2 = await req('POST', '/api/calendar/events/preview', {
    token: tokenA, body: { action: 'create', calendarId: 'primary', event },
  });
  const created = await req('POST', '/api/calendar/events', {
    token: tokenA,
    body: { calendarId: 'primary', event, approvalToken: preview2.json.approvalToken },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.event.title, 'Approved event');
  calendarOAuth.disconnect(A);
});
