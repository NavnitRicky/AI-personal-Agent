// Bound, single-use approval tokens for direct (non-agent) UI actions.
//
// The agent flow pauses a task and the user approves the exact card.
// Direct UI actions that are consequential (sending an email from the
// Email workspace, bulk archive/delete/label) need the same binding:
// the UI first asks the backend to preview the exact action, the
// backend returns a short-lived token bound to a hash of the exact
// payload + account + action, the user confirms in a dialog showing
// that exact payload, and the execute call must present the token
// with a payload that hashes identically. Editing anything after the
// preview invalidates the approval — a fresh preview is required.
// Tokens are single-use and expire; they live only in memory.
const crypto = require('crypto');

const TTL_MS = 5 * 60 * 1000;
const pending = new Map(); // token -> { userId, action, hash, expiresAt }

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) out[key] = canonical(value[key]);
    }
    return out;
  }
  return value;
}

function payloadHash(userId, action, payload) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify({ userId, action, payload: canonical(payload) }))
    .digest('hex');
}

function sweep(now = Date.now()) {
  for (const [token, entry] of pending) {
    if (entry.expiresAt <= now) pending.delete(token);
  }
}

function issue(userId, action, payload) {
  sweep();
  const token = crypto.randomBytes(24).toString('base64url');
  const expiresAt = Date.now() + TTL_MS;
  pending.set(token, { userId, action, hash: payloadHash(userId, action, payload), expiresAt });
  return { approvalToken: token, expiresAt: new Date(expiresAt).toISOString() };
}

// Verify + consume. Throws (expose, 403) on any mismatch — the
// caller must not perform the action.
function consume(userId, action, payload, token) {
  sweep();
  const entry = typeof token === 'string' ? pending.get(token) : null;
  if (!entry) {
    const err = new Error('Approval required: preview the exact action and confirm it before it runs. The approval may have expired — preview again.');
    err.status = 403;
    err.expose = true;
    throw err;
  }
  // Single-use whatever happens next.
  pending.delete(token);
  if (entry.userId !== userId || entry.action !== action || entry.hash !== payloadHash(userId, action, payload)) {
    const err = new Error('The action changed after it was approved, so it was not run. Preview the updated action and approve it again.');
    err.status = 403;
    err.expose = true;
    throw err;
  }
  return true;
}

module.exports = { issue, consume, payloadHash, TTL_MS, __pendingCount: () => pending.size };
