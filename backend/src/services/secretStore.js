// Secrets at rest (Phase 3): AES-256-GCM encryption for future
// integration tokens (email/calendar/social OAuth tokens and the
// like). Nothing stores a token through here yet — this is the
// vetted helper those modules must use instead of inventing their
// own crypto or, worse, storing plaintext.
//
// Key sources, in order:
//   1. APP_SECRET in backend/.env (any string; SHA-256 derives the
//      32-byte key, so a long random passphrase works).
//   2. A generated local key file: backend/data/.secret-key
//      (32 random bytes, base64, mode 0600, gitignored with the rest
//      of backend/data/). Created on first use.
// The key is never logged and never returned by any API.
//
// Ciphertext format: v1.<iv b64>.<authTag b64>.<ciphertext b64>
// GCM's auth tag makes tampering detectable: decrypt() throws on
// any modification, wrong key, or malformed input — it never
// returns garbled plaintext.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getDataDir } = require('../config/dataDir');

let cachedKey = null;
let cachedKeySource = null;

function keyFilePath() {
  return path.join(getDataDir(), '.secret-key');
}

function loadOrCreateKeyFile() {
  const file = keyFilePath();
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    const key = Buffer.from(raw, 'base64');
    if (key.length === 32) return key;
    // A corrupt/short key file must not silently rotate the key —
    // that would make every stored secret undecryptable without a
    // word. Fail loudly instead (message carries no key material).
    throw new Error('The local secret key file (backend/data/.secret-key) is corrupt. Restore it from backup, or delete it only if no stored secrets depend on it.');
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // 'wx' so two processes racing to create it cannot both win; the
  // loser re-reads the winner's key.
  try {
    fs.writeFileSync(file, key.toString('base64'), { mode: 0o600, flag: 'wx' });
    return key;
  } catch (err) {
    if (err && err.code === 'EEXIST') return loadOrCreateKeyFile();
    throw err;
  }
}

function getKey() {
  const secret = (process.env.APP_SECRET || '').trim();
  const source = secret ? 'env' : 'file';
  if (cachedKey && cachedKeySource === source) return cachedKey;
  cachedKey = secret
    ? crypto.createHash('sha256').update(secret).digest()
    : loadOrCreateKeyFile();
  cachedKeySource = source;
  return cachedKey;
}

function encrypt(plaintext) {
  if (typeof plaintext !== 'string') throw new Error('encrypt() needs a string.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join('.');
}

function decrypt(payload) {
  if (typeof payload !== 'string') throw new Error('decrypt() needs a string.');
  const parts = payload.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('Stored secret is not in a recognised format.');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const decipher = crypto.createDecipheriv('aes-256-gcm', getKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  // final() throws if the auth tag does not verify (tampered data
  // or wrong key) — that throw is the tamper detection.
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

module.exports = {
  encrypt,
  decrypt,
  // Test seam: forget the cached key (e.g. after changing APP_SECRET
  // or APP_DATA_DIR). Never used in production paths.
  __resetKeyCache() {
    cachedKey = null;
    cachedKeySource = null;
  },
};
