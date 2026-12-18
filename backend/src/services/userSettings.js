// Per-account settings (Phase 4): timezone today, generic shape
// for later phases. Stored at backend/data/users/<id>/settings.json.
const { readJson, writeJson, storeError } = require('./localStore');
const { DEFAULT_TIMEZONE, isValidTimeZone } = require('./dateTime');

const FILE = 'settings.json';

function getSettings(userId) {
  const raw = readJson(userId, FILE, {});
  return {
    timezone: isValidTimeZone(raw.timezone) ? raw.timezone : DEFAULT_TIMEZONE,
  };
}

function updateSettings(userId, patch = {}) {
  const current = getSettings(userId);
  const next = { ...current };
  if (patch.timezone !== undefined) {
    if (!isValidTimeZone(patch.timezone)) {
      throw storeError(`"${patch.timezone}" is not a recognised timezone. Pick one from the list (for example Asia/Kolkata).`);
    }
    next.timezone = patch.timezone.trim();
  }
  writeJson(userId, FILE, next);
  return next;
}

function getTimezone(userId) {
  return getSettings(userId).timezone;
}

module.exports = { getSettings, updateSettings, getTimezone, DEFAULT_TIMEZONE };
