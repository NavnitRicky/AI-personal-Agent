// Local planner API (Phase 4): reminders, tasks, notifications,
// activity, account settings. All per-account; direct UI actions
// here are the user's own explicit form submissions (no approval
// token — the form IS the confirmation). Agent-initiated changes
// go through the approval-gated tools instead, and Google Calendar
// mutations always need the bound preview (calendarRoutes.js).
const express = require('express');
const reminders = require('../services/reminders');
const localTasks = require('../services/tasks');
const notifications = require('../services/notifications');
const activity = require('../services/activityLog');
const userSettings = require('../services/userSettings');

function handler(fn) {
  return async (req, res, next) => {
    try { await fn(req, res); } catch (err) { next(err); }
  };
}

// --- Reminders ---
const reminderRouter = express.Router();
reminderRouter.get('/', (req, res) => {
  res.json({
    success: true,
    reminders: reminders.listReminders(req.user.id, {
      status: req.query.status || '',
      upcomingOnly: req.query.upcoming === '1',
      limit: req.query.limit,
    }),
    timezone: userSettings.getTimezone(req.user.id),
  });
});
reminderRouter.post('/', handler(async (req, res) => {
  const body = { ...(req.body || {}) };
  if (!body.timezone) body.timezone = userSettings.getTimezone(req.user.id);
  res.status(201).json({ success: true, reminder: reminders.createReminder(req.user.id, body) });
}));
reminderRouter.get('/:id', handler(async (req, res) => {
  res.json({ success: true, reminder: reminders.getReminder(req.user.id, req.params.id) });
}));
reminderRouter.patch('/:id', handler(async (req, res) => {
  res.json({ success: true, reminder: reminders.updateReminder(req.user.id, req.params.id, req.body || {}) });
}));
reminderRouter.delete('/:id', handler(async (req, res) => {
  res.json({ success: true, ...reminders.deleteReminder(req.user.id, req.params.id) });
}));
reminderRouter.post('/:id/complete', handler(async (req, res) => {
  res.json({ success: true, reminder: reminders.completeReminder(req.user.id, req.params.id) });
}));
reminderRouter.post('/:id/snooze', handler(async (req, res) => {
  res.json({ success: true, reminder: reminders.snoozeReminder(req.user.id, req.params.id, req.body || {}) });
}));

// --- Tasks ---
const taskRouter = express.Router();
taskRouter.get('/', (req, res) => {
  const q = req.query;
  res.json({
    success: true,
    tasks: localTasks.listTasks(req.user.id, {
      status: q.status || '',
      category: q.category || '',
      priority: q.priority || '',
      search: q.search || '',
      overdueOnly: q.overdue === '1',
      sort: q.sort || 'deadline',
      limit: q.limit,
    }),
    categories: localTasks.categories(req.user.id),
  });
});
taskRouter.post('/', handler(async (req, res) => {
  res.status(201).json({ success: true, task: localTasks.createTask(req.user.id, req.body || {}) });
}));
taskRouter.get('/:id', handler(async (req, res) => {
  res.json({ success: true, task: localTasks.getTask(req.user.id, req.params.id) });
}));
taskRouter.patch('/:id', handler(async (req, res) => {
  res.json({ success: true, task: localTasks.updateTask(req.user.id, req.params.id, req.body || {}) });
}));
taskRouter.delete('/:id', handler(async (req, res) => {
  res.json({ success: true, ...localTasks.deleteTask(req.user.id, req.params.id) });
}));

// --- Notifications (in-app centre) ---
const notificationRouter = express.Router();
notificationRouter.get('/', (req, res) => {
  res.json({
    success: true,
    ...notifications.list(req.user.id, {
      unreadOnly: req.query.unread === '1',
      limit: req.query.limit,
      offset: req.query.offset,
      kind: req.query.kind || '',
    }),
  });
});
notificationRouter.post('/read-all', handler(async (req, res) => {
  res.json({ success: true, ...notifications.markAllRead(req.user.id) });
}));
notificationRouter.post('/:id/read', handler(async (req, res) => {
  res.json({ success: true, notification: notifications.markRead(req.user.id, req.params.id) });
}));

// --- Activity log ---
const activityRouter = express.Router();
activityRouter.get('/', (req, res) => {
  res.json({
    success: true,
    ...activity.listPage(req.user.id, {
      limit: req.query.limit,
      offset: req.query.offset,
      action: req.query.action || '',
      status: req.query.status || '',
      source: req.query.source || '',
      search: req.query.search || '',
    }),
  });
});

// --- Account settings (timezone) ---
const settingsRouter = express.Router();
settingsRouter.get('/', (req, res) => {
  res.json({ success: true, settings: userSettings.getSettings(req.user.id) });
});
settingsRouter.patch('/', handler(async (req, res) => {
  res.json({ success: true, settings: userSettings.updateSettings(req.user.id, req.body || {}) });
}));

module.exports = { reminderRouter, taskRouter, notificationRouter, activityRouter, settingsRouter };
