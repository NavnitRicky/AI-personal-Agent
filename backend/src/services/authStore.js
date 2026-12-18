// Account + session storage (Phase 3).
//
// One JSON file — backend/data/auth.json (gitignored, mode 0600,
// atomic temp+rename writes) — holding:
//   users:    [{ id, email, name, passwordHash, recoveryCodeHash,
//                supabaseOwnerId, isFirstAccount, createdAt,
//                passwordChangedAt }]
//   sessions: [{ id, userId, tokenHash, createdAt, expiresAt,
//                lastSeenAt, userAgent }]
//   resetTokens: [{ id, userId, tokenHash, createdAt, expiresAt, usedAt }]
//   meta:     { legacyClaimedBy, legacyClaimedAt, integrationOwnerId }
//
// Security properties:
// - Passwords are hashed with Node crypto scrypt (per-user random
//   salt, N=16384 r=8 p=1, 64-byte key), stored as
//   scrypt$N$r$p$saltB64$hashB64, compared timing-safe. Plaintext
//   passwords are never stored or logged.
// - Session tokens, recovery codes and reset tokens are high-entropy
//   random values; only their SHA-256 hashes are stored, so reading
//   auth.json does not yield a usable credential.
// - Writes are synchronous + atomic: auth state is small and every
//   mutation must be durable before the response goes out (a session
//   that exists only in memory would vanish on restart; a revoked
//   session that is only revoked in memory would come back).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getDataDir } = require('../config/dataDir');

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };
const SESSION_TTL_MS = Number(process.env.SESSION_TTL_DAYS || 30) * 24 * 60 * 60 * 1000;
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

function authFile() {
  return path.join(getDataDir(), 'auth.json');
}

function emptyStore() {
  return { users: [], sessions: [], resetTokens: [], meta: {} };
}

function load() {
  try {
    const data = JSON.parse(fs.readFileSync(authFile(), 'utf8'));
    return {
      users: Array.isArray(data.users) ? data.users : [],
      sessions: Array.isArray(data.sessions) ? data.sessions : [],
      resetTokens: Array.isArray(data.resetTokens) ? data.resetTokens : [],
      meta: data.meta && typeof data.meta === 'object' ? data.meta : {},
    };
  } catch (err) {
    if (err && err.code === 'ENOENT') return emptyStore();
    // A corrupt auth file must never be silently treated as "no
    // accounts" — that would reopen first-run registration and hand
    // the existing data to whoever registers next.
    throw new Error('The account store (backend/data/auth.json) could not be read. Restore it from backup before starting the backend.');
  }
}

function save(store) {
  const file = authFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* best-effort on odd filesystems */ }
}

// --- Password hashing (scrypt) ---

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), hash.toString('base64')].join('$');
}

function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, saltB64, hashB64] = String(stored || '').split('$');
    if (scheme !== 'scrypt') return false;
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(String(password), Buffer.from(saltB64, 'base64'), expected.length, {
      N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// A real scrypt hash of a throwaway password. Login verifies against
// this when the email is unknown, so "no such account" takes the
// same time as "wrong password" (no user enumeration by timing).
let dummyHash = null;
function verifyAgainstDummy(password) {
  if (!dummyHash) dummyHash = hashPassword(crypto.randomBytes(24).toString('base64'));
  return verifyPassword(password, dummyHash);
}

// --- High-entropy tokens (sessions, recovery codes, reset tokens) ---

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function newSessionToken() {
  return crypto.randomBytes(32).toString('base64url');
}

// Recovery code: 16 chars from an unambiguous alphabet (~80 bits),
// grouped XXXX-XXXX-XXXX-XXXX for reading off paper. Shown once at
// registration; only its hash is stored.
const RECOVERY_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newRecoveryCode() {
  const bytes = crypto.randomBytes(16);
  const chars = [...bytes].map((b) => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}

function normalizeRecoveryCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashRecoveryCode(code) {
  return sha256(normalizeRecoveryCode(code));
}

// --- Users ---

function countUsers() {
  return load().users.length;
}

function findUserByEmail(email) {
  const needle = String(email || '').trim().toLowerCase();
  return load().users.find((u) => u.email === needle) || null;
}

function findUserById(id) {
  return load().users.find((u) => u.id === id) || null;
}

function findUserBySupabaseOwnerId(ownerId) {
  return load().users.find((u) => u.supabaseOwnerId === ownerId) || null;
}

// Internal: id + owner mapping for every account (task restore).
// Never exposed through the API.
function listUserOwners() {
  return load().users.map((u) => ({ id: u.id, supabaseOwnerId: u.supabaseOwnerId }));
}

function firstUser() {
  const users = load().users;
  return users.find((u) => u.isFirstAccount) || users[0] || null;
}

function createUserRecord({ email, name, passwordHash, recoveryCodeHash, supabaseOwnerId, isFirstAccount }) {
  const store = load();
  const user = {
    id: crypto.randomUUID(),
    email,
    name: name || '',
    passwordHash,
    recoveryCodeHash,
    supabaseOwnerId,
    isFirstAccount: Boolean(isFirstAccount),
    createdAt: new Date().toISOString(),
    passwordChangedAt: null,
  };
  store.users.push(user);
  save(store);
  return user;
}

function updateUser(id, patch) {
  const store = load();
  const user = store.users.find((u) => u.id === id);
  if (!user) return null;
  Object.assign(user, patch);
  save(store);
  return user;
}

function getMeta() {
  return load().meta;
}

function setMeta(patch) {
  const store = load();
  store.meta = { ...store.meta, ...patch };
  save(store);
  return store.meta;
}

// --- Sessions ---

function createSession(userId, userAgent = '') {
  const token = newSessionToken();
  const now = Date.now();
  const session = {
    id: crypto.randomUUID(),
    userId,
    tokenHash: sha256(token),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_TTL_MS).toISOString(),
    lastSeenAt: new Date(now).toISOString(),
    userAgent: String(userAgent || '').slice(0, 200),
  };
  const store = load();
  // Prune expired sessions opportunistically so the file stays small.
  store.sessions = store.sessions.filter((s) => new Date(s.expiresAt).getTime() > now);
  store.sessions.push(session);
  save(store);
  return { token, session };
}

// Returns { session, user } or null. Expired sessions are rejected
// (and pruned); lastSeenAt is updated at most once an hour to avoid
// a file write per request.
function findSessionByToken(token) {
  if (!token || typeof token !== 'string') return null;
  const store = load();
  const hash = sha256(token);
  const session = store.sessions.find((s) => s.tokenHash === hash);
  if (!session) return null;
  const now = Date.now();
  if (new Date(session.expiresAt).getTime() <= now) {
    store.sessions = store.sessions.filter((s) => s.id !== session.id);
    save(store);
    return null;
  }
  const user = store.users.find((u) => u.id === session.userId);
  if (!user) return null;
  if (now - new Date(session.lastSeenAt).getTime() > 60 * 60 * 1000) {
    session.lastSeenAt = new Date(now).toISOString();
    save(store);
  }
  return { session, user };
}

function revokeSessionByToken(token) {
  if (!token) return false;
  const store = load();
  const hash = sha256(token);
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((s) => s.tokenHash !== hash);
  if (store.sessions.length === before) return false;
  save(store);
  return true;
}

function revokeSessionById(userId, sessionId) {
  const store = load();
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((s) => !(s.id === sessionId && s.userId === userId));
  if (store.sessions.length === before) return false;
  save(store);
  return true;
}

// Revoke every session for a user, optionally keeping one (the
// session performing a password change stays signed in; every other
// device is signed out).
function revokeAllSessions(userId, keepSessionId = null) {
  const store = load();
  const before = store.sessions.length;
  store.sessions = store.sessions.filter((s) => s.userId !== userId || s.id === keepSessionId);
  const revoked = before - store.sessions.length;
  if (revoked) save(store);
  return revoked;
}

function listSessions(userId) {
  const now = Date.now();
  return load().sessions
    .filter((s) => s.userId === userId && new Date(s.expiresAt).getTime() > now)
    .map((s) => ({
      id: s.id,
      createdAt: s.createdAt,
      expiresAt: s.expiresAt,
      lastSeenAt: s.lastSeenAt,
      userAgent: s.userAgent || '',
    }))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

// --- Email reset tokens ---

function createResetToken(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  const store = load();
  // One live reset token per user: a new request kills the old link.
  store.resetTokens = store.resetTokens.filter((t) => t.userId !== userId && !t.usedAt);
  store.resetTokens.push({
    id: crypto.randomUUID(),
    userId,
    tokenHash: sha256(token),
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + RESET_TOKEN_TTL_MS).toISOString(),
    usedAt: null,
  });
  save(store);
  return token;
}

// Consume a reset token: returns the userId once, then never again
// (single-use, expiry enforced). Returns null for unknown/expired/used.
function consumeResetToken(token) {
  if (!token || typeof token !== 'string') return null;
  const store = load();
  const hash = sha256(token);
  const record = store.resetTokens.find((t) => t.tokenHash === hash);
  if (!record || record.usedAt) return null;
  if (new Date(record.expiresAt).getTime() <= Date.now()) return null;
  record.usedAt = new Date().toISOString();
  save(store);
  return record.userId;
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    email: user.email,
    name: user.name || '',
    isFirstAccount: Boolean(user.isFirstAccount),
    createdAt: user.createdAt,
  };
}

module.exports = {
  SESSION_TTL_MS,
  hashPassword,
  verifyPassword,
  verifyAgainstDummy,
  newRecoveryCode,
  hashRecoveryCode,
  normalizeRecoveryCode,
  countUsers,
  findUserByEmail,
  findUserById,
  findUserBySupabaseOwnerId,
  listUserOwners,
  firstUser,
  createUserRecord,
  updateUser,
  getMeta,
  setMeta,
  createSession,
  findSessionByToken,
  revokeSessionByToken,
  revokeSessionById,
  revokeAllSessions,
  listSessions,
  createResetToken,
  consumeResetToken,
  publicUser,
  // Exposed for tests/diagnostics (path only, no contents).
  authFile,
};
