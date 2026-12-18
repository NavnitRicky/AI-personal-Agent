// Account logic (Phase 3): registration, login, password change and
// reset, and the one-time claim of pre-auth local data by the first
// registered account.
//
// MIGRATION PATH (existing single-user install → accounts):
// Before Phase 3 there was one implicit user: chats in
// backend/data/history.json, send journal in
// backend/data/send-journal.json, WhatsApp session in
// backend/data/whatsapp-state.json, email configured via backend/.env,
// Supabase memories/tasks under MEMORY_OWNER_ID. When NO account
// exists the app shows first-run registration. The FIRST account
// created claims that existing data:
//   - history.json is copied atomically to
//     backend/data/users/<id>/history.json, then the legacy file is
//     renamed to history.json.claimed-<timestamp>.bak (never deleted,
//     so the pre-auth original survives as a backup).
//   - send-journal entries without a userId are stamped with the
//     first account's id (a .pre-auth-backup copy is kept first).
//   - the account's supabaseOwnerId IS the legacy MEMORY_OWNER_ID, so
//     existing Supabase memories and agent tasks are already "theirs"
//     — no row migration needed. Later accounts get a fresh UUID as
//     their Supabase owner id and see none of it.
//   - the WhatsApp session + email env config become the first
//     account's integrations (meta.integrationOwnerId). Other
//     accounts cannot see or use them (per-account integrations are a
//     later phase; until then the honest state for them is
//     "not connected for this account").
//   - in-memory agent tasks restored from Supabase under the legacy
//     owner are assigned to the first account.
// Subsequent accounts start empty and isolated: their chats live in
// their own users/<id>/ directory, their memories/tasks under their
// own Supabase owner id.
const fs = require('fs');
const path = require('path');
const store = require('./authStore');
const { getDataDir, userDataDir } = require('../config/dataDir');
const { OWNER_ID: LEGACY_OWNER_ID } = require('../config/supabase');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 200;

function authError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

function validateEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean || clean.length > 254 || !EMAIL_RE.test(clean)) {
    throw authError('Enter a valid email address.');
  }
  return clean;
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    throw authError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw authError(`Password must be at most ${MAX_PASSWORD_LENGTH} characters.`);
  }
  return password;
}

function validateName(name) {
  const clean = String(name || '').trim().slice(0, 80);
  return clean;
}

function isFirstRun() {
  return store.countUsers() === 0;
}

// The account that owns the device-level integrations (WhatsApp
// session file, EMAIL_* env config): the first account. Null before
// any account exists.
function integrationOwnerId() {
  const meta = store.getMeta();
  if (meta.integrationOwnerId) return meta.integrationOwnerId;
  const first = store.firstUser();
  return first ? first.id : null;
}

function isIntegrationOwner(user) {
  return Boolean(user) && integrationOwnerId() === user.id;
}

// --- Legacy data claim (first account only) ---

function claimLegacyData(user) {
  const claimed = { history: false, sendJournal: false, tasks: 0 };
  const dataDir = getDataDir();

  // Chat history: copy legacy file into the account's directory
  // atomically, then rename the legacy file to a dated backup.
  // HISTORY_FILE (test override) counts as the legacy location.
  const legacyHistory = process.env.HISTORY_FILE || path.join(dataDir, 'history.json');
  const destHistory = path.join(userDataDir(user.id), 'history.json');
  try {
    if (fs.existsSync(legacyHistory) && !fs.existsSync(destHistory)) {
      fs.mkdirSync(path.dirname(destHistory), { recursive: true });
      const tmp = `${destHistory}.tmp-${process.pid}`;
      fs.copyFileSync(legacyHistory, tmp);
      fs.renameSync(tmp, destHistory);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      fs.renameSync(legacyHistory, `${legacyHistory}.claimed-${stamp}.bak`);
      claimed.history = true;
    }
  } catch (err) {
    // A failed claim must not fail registration or lose data: the
    // legacy file is untouched if the copy failed. Surface it in the
    // result so the UI/report can say the old chats were not moved.
    claimed.historyError = err.message;
  }

  // Send journal: stamp unowned entries with this account. Backup first.
  try {
    const journal = require('./sendJournal');
    claimed.sendJournal = journal.claimLegacyEntries(user.id) > 0;
  } catch {
    /* journal claim is best-effort; entries stay unowned, never deleted */
  }

  // In-memory agent tasks restored under the legacy owner.
  try {
    const tasks = require('./agentTasks');
    claimed.tasks = tasks.claimLegacyTasks(user);
  } catch {
    /* best-effort */
  }

  store.setMeta({
    legacyClaimedBy: user.id,
    legacyClaimedAt: new Date().toISOString(),
    integrationOwnerId: user.id,
  });
  return claimed;
}

// --- Registration / login ---

function register({ email, password, name } = {}, userAgent = '') {
  const cleanEmail = validateEmail(email);
  validatePassword(password);
  if (store.findUserByEmail(cleanEmail)) {
    throw authError('An account with this email already exists. Log in instead.', 409);
  }
  const first = isFirstRun();
  const recoveryCode = store.newRecoveryCode();
  const user = store.createUserRecord({
    email: cleanEmail,
    name: validateName(name),
    passwordHash: store.hashPassword(password),
    recoveryCodeHash: store.hashRecoveryCode(recoveryCode),
    // First account inherits the legacy Supabase owner id (existing
    // memories/tasks); later accounts get their own id as owner.
    supabaseOwnerId: first ? LEGACY_OWNER_ID : undefined,
    isFirstAccount: first,
  });
  // createUserRecord leaves supabaseOwnerId undefined for later
  // accounts; their own account id is the owner id.
  const finalUser = first ? user : store.updateUser(user.id, { supabaseOwnerId: user.id });
  const claimed = first ? claimLegacyData(finalUser) : null;
  const { token, session } = store.createSession(finalUser.id, userAgent);
  return {
    user: store.publicUser(finalUser),
    token,
    session,
    recoveryCode, // shown once by the UI; only the hash is stored
    firstRun: first,
    claimed,
  };
}

function login({ email, password } = {}, userAgent = '') {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const user = cleanEmail ? store.findUserByEmail(cleanEmail) : null;
  // Generic error + equalised timing: never reveal whether the email
  // exists.
  const ok = user
    ? store.verifyPassword(password || '', user.passwordHash)
    : store.verifyAgainstDummy(password || '');
  if (!user || !ok) {
    throw authError('Email or password is incorrect.', 401);
  }
  const { token, session } = store.createSession(user.id, userAgent);
  return { user: store.publicUser(user), token, session };
}

function logout(token) {
  return store.revokeSessionByToken(token);
}

function changePassword(user, { currentPassword, newPassword } = {}, keepSessionId = null) {
  validatePassword(newPassword);
  const fresh = store.findUserById(user.id);
  if (!fresh || !store.verifyPassword(currentPassword || '', fresh.passwordHash)) {
    throw authError('Current password is incorrect.', 401);
  }
  if (store.verifyPassword(newPassword, fresh.passwordHash)) {
    throw authError('New password must be different from the current password.');
  }
  store.updateUser(user.id, {
    passwordHash: store.hashPassword(newPassword),
    passwordChangedAt: new Date().toISOString(),
  });
  // Sign out every other session; the current one stays.
  const revoked = store.revokeAllSessions(user.id, keepSessionId);
  return { revokedSessions: revoked };
}

// Reset with the recovery code shown at registration. On success the
// code is rotated: the returned new code replaces the old one (the
// old code can never be used again), and all sessions are revoked.
function resetWithRecoveryCode({ email, recoveryCode, newPassword } = {}) {
  validatePassword(newPassword);
  const cleanEmail = String(email || '').trim().toLowerCase();
  const user = cleanEmail ? store.findUserByEmail(cleanEmail) : null;
  const provided = store.hashRecoveryCode(recoveryCode || '');
  const matches = user && user.recoveryCodeHash
    && provided.length === user.recoveryCodeHash.length
    && require('crypto').timingSafeEqual(Buffer.from(provided), Buffer.from(user.recoveryCodeHash));
  if (!matches) {
    throw authError('Email or recovery code is incorrect.', 401);
  }
  const newRecoveryCode = store.newRecoveryCode();
  store.updateUser(user.id, {
    passwordHash: store.hashPassword(newPassword),
    recoveryCodeHash: store.hashRecoveryCode(newRecoveryCode),
    passwordChangedAt: new Date().toISOString(),
  });
  store.revokeAllSessions(user.id);
  return { user: store.publicUser(user), recoveryCode: newRecoveryCode };
}

// Email reset: only when SMTP is configured. The response is the
// same whether or not the account exists (no enumeration); when the
// account exists and email is configured, a single-use 1-hour token
// link/code is sent to the account's own address. When email is NOT
// configured the caller is told honestly (emailConfigured:false) so
// the UI can point at the recovery code instead of pretending a
// mail was sent.
async function requestEmailReset({ email } = {}) {
  const emailService = require('./emailService');
  const configured = emailService.isConfigured();
  const cleanEmail = String(email || '').trim().toLowerCase();
  const user = configured && cleanEmail ? store.findUserByEmail(cleanEmail) : null;
  if (user) {
    const token = store.createResetToken(user.id);
    const base = (process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '');
    const link = `${base}/?resetToken=${encodeURIComponent(token)}`;
    try {
      await emailService.sendEmail({
        to: user.email,
        subject: 'Reset your MyPersonalAI password',
        text: [
          'Someone asked to reset the password for this MyPersonalAI account.',
          '',
          `Open this link within 1 hour to choose a new password: ${link}`,
          '',
          'If this was not you, ignore this email — your password has not changed.',
        ].join('\n'),
      });
    } catch {
      // Delivery failure is not reported per-account (that would leak
      // existence); the recovery code remains the fallback.
    }
  }
  return { emailConfigured: configured };
}

function resetWithEmailToken({ token, newPassword } = {}) {
  validatePassword(newPassword);
  const userId = store.consumeResetToken(token);
  if (!userId) {
    throw authError('This reset link is invalid or has expired. Request a new one, or use your recovery code.', 401);
  }
  store.updateUser(userId, {
    passwordHash: store.hashPassword(newPassword),
    passwordChangedAt: new Date().toISOString(),
  });
  store.revokeAllSessions(userId);
  return { user: store.publicUser(store.findUserById(userId)) };
}

module.exports = {
  EMAIL_RE,
  MIN_PASSWORD_LENGTH,
  validateEmail,
  validatePassword,
  isFirstRun,
  integrationOwnerId,
  isIntegrationOwner,
  claimLegacyData,
  register,
  login,
  logout,
  changePassword,
  resetWithRecoveryCode,
  requestEmailReset,
  resetWithEmailToken,
};
