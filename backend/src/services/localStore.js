// Shared per-account JSON store helpers (Phase 4).
// Same pattern as emailDrafts.js: backend/data/users/<id>/<file>,
// mode 0600, atomic tmp+rename writes so a crash mid-write can
// never corrupt the previous good copy.
const fs = require('fs');
const path = require('path');
const { userDataDir } = require('../config/dataDir');

function storeFile(userId, filename) {
  return path.join(userDataDir(userId), filename);
}

function readJson(userId, filename, fallback) {
  try {
    const data = JSON.parse(fs.readFileSync(storeFile(userId, filename), 'utf8'));
    return data && typeof data === 'object' ? data : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(userId, filename, data) {
  const file = storeFile(userId, filename);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function storeError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

function cleanText(value, max, field) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > max) throw storeError(`${field} is too long (max ${max} characters).`);
  return text;
}

module.exports = { storeFile, readJson, writeJson, storeError, cleanText };
