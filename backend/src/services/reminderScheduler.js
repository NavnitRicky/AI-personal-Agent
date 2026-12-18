// Reminder scheduler (Phase 4): a lightweight interval tick in the
// backend process. Every tick scans each account directory and
// fires due reminders exactly once (reminders.tickUser persists
// the fired marker before notifying, so restarts cannot duplicate).
// Started from server.js only — tests call tickAll() directly.
const fs = require('fs');
const path = require('path');
const { getDataDir } = require('../config/dataDir');
const reminders = require('./reminders');

const DEFAULT_INTERVAL_MS = 30000;
let timer = null;

function listUserIds() {
  try {
    const usersDir = path.join(getDataDir(), 'users');
    return fs.readdirSync(usersDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(e.name))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

function tickAll(now = new Date()) {
  let firedCount = 0;
  for (const userId of listUserIds()) {
    try {
      firedCount += reminders.tickUser(userId, now).length;
    } catch {
      // One account's corrupt file must not stop other reminders.
    }
  }
  return firedCount;
}

function start(intervalMs = Number(process.env.REMINDER_TICK_MS || DEFAULT_INTERVAL_MS)) {
  if (timer) return timer;
  // Fire anything that came due while the backend was off, then tick.
  tickAll();
  timer = setInterval(() => tickAll(), Math.max(5000, intervalMs));
  if (timer.unref) timer.unref();
  return timer;
}

function stop() {
  if (timer) clearInterval(timer);
  timer = null;
}

module.exports = { start, stop, tickAll, listUserIds };
