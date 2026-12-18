// Pending upload files (Phase 5) — the bridge that lets an approval
// preview bind to the EXACT file bytes.
//
// Flow: the UI posts the file to a preview endpoint; the file is
// stored per-account under backend/data/users/<id>/pending-uploads/
// (0600) with its SHA-256 + size; the approval token binds to that
// hash + the exact metadata. The execute call presents the token +
// pending id; a different file (different hash) cannot reuse the
// approval. Files expire after 30 minutes and are deleted after use
// — they are never published by being stored here.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { userDataDir } = require('../config/dataDir');
const { storeError } = require('./localStore');

const TTL_MS = 30 * 60 * 1000;

function dir(userId) {
  return path.join(userDataDir(userId), 'pending-uploads');
}
function metaFile(userId, id) { return path.join(dir(userId), `${id}.json`); }
function dataFile(userId, id) { return path.join(dir(userId), `${id}.bin`); }

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let read;
    while ((read = fs.readSync(fd, buf, 0, buf.length, null)) > 0) hash.update(buf.subarray(0, read));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function sweep(userId) {
  try {
    for (const name of fs.readdirSync(dir(userId))) {
      if (!name.endsWith('.json')) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(dir(userId), name), 'utf8'));
        if (meta.expiresAt <= Date.now()) remove(userId, meta.id);
      } catch { /* unreadable meta — leave it */ }
    }
  } catch { /* no dir yet */ }
}

// Store an uploaded temp file (multer disk path) as a pending
// upload. The source file is moved, not copied.
function store(userId, { sourcePath, fileName, mimeType, purpose }) {
  sweep(userId);
  const id = crypto.randomUUID();
  fs.mkdirSync(dir(userId), { recursive: true });
  const dest = dataFile(userId, id);
  fs.renameSync(sourcePath, dest);
  try { fs.chmodSync(dest, 0o600); } catch { /* best effort */ }
  const stat = fs.statSync(dest);
  const meta = {
    id,
    fileName: String(fileName || 'upload').slice(0, 300),
    mimeType: String(mimeType || 'application/octet-stream').slice(0, 100),
    purpose: String(purpose || 'youtube-video'),
    size: stat.size,
    sha256: sha256File(dest),
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + TTL_MS,
  };
  fs.writeFileSync(metaFile(userId, id), JSON.stringify(meta, null, 2), { encoding: 'utf8', mode: 0o600 });
  return meta;
}

function get(userId, id) {
  if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw storeError('That pending upload could not be found. Preview the upload again.', 404);
  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(metaFile(userId, id), 'utf8'));
  } catch {
    throw storeError('That pending upload could not be found in this account. Preview the upload again.', 404);
  }
  if (meta.expiresAt <= Date.now()) {
    remove(userId, id);
    throw storeError('That pending upload expired (30 minutes). Preview the upload again.', 410);
  }
  return { ...meta, path: dataFile(userId, id) };
}

function remove(userId, id) {
  for (const f of [metaFile(userId, id), dataFile(userId, id)]) {
    try { fs.unlinkSync(f); } catch { /* already gone */ }
  }
}

module.exports = { store, get, remove, sha256File, TTL_MS };
