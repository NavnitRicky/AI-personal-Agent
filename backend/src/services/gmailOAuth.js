// Gmail OAuth (Phase 2) — the OAuth-ready alternative to the app
// password. Code-complete but honest: until the user supplies their
// own Google Cloud OAuth client credentials in backend/.env
// (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET), every entry
// point reports "not configured" and nothing pretends to connect.
//
// Flow (web UI, loopback backend):
//   1. GET /api/email/oauth/start  (signed in, primary account)
//      -> { url } Google consent URL with a random state bound to
//         the account (10-minute expiry, single-use).
//   2. Google redirects the browser to GOOGLE_OAUTH_REDIRECT_URI
//      (default http://localhost:5001/api/email/oauth/callback).
//      The session cookie (SameSite=Lax, Path=/api) rides the
//      top-level GET, so the callback is still authenticated, and
//      the state must match the account that started the flow.
//   3. The code is exchanged for tokens; the refresh token is stored
//      AES-256-GCM-encrypted via secretStore at
//      backend/data/users/<id>/email-oauth.enc (0600). Tokens are
//      never logged and never returned by any API.
//   4. IMAP (imapflow accessToken) and SMTP (nodemailer OAuth2)
//      use short-lived access tokens, refreshed on demand.
//
// Scope: https://mail.google.com/ is required for IMAP/SMTP XOAUTH2
// (the narrower gmail.* API scopes do not grant IMAP access), plus
// openid/email so the connected address can be shown. That is full
// mailbox access — the consent screen says so, and docs/email.md
// explains the trade-off against the app password.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { userDataDir } = require('../config/dataDir');
const secretStore = require('./secretStore');

const SCOPES = ['https://mail.google.com/', 'openid', 'email'];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const STATE_TTL_MS = 10 * 60 * 1000;

const pendingStates = new Map(); // state -> { userId, expiresAt }
let fetchOverride = null;

function clientId() { return (process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim(); }
function clientSecret() { return (process.env.GOOGLE_OAUTH_CLIENT_SECRET || '').trim(); }
function redirectUri() {
  return (process.env.GOOGLE_OAUTH_REDIRECT_URI || 'http://localhost:5001/api/email/oauth/callback').trim();
}

function isConfigured() {
  return Boolean(clientId() && clientSecret());
}

function tokenFile(userId) {
  return path.join(userDataDir(userId), 'email-oauth.enc');
}

function readTokens(userId) {
  if (!userId) return null;
  try {
    const raw = fs.readFileSync(tokenFile(userId), 'utf8').trim();
    const tokens = JSON.parse(secretStore.decrypt(raw));
    return tokens && tokens.refreshToken ? tokens : null;
  } catch {
    return null;
  }
}

function writeTokens(userId, tokens) {
  const file = tokenFile(userId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, secretStore.encrypt(JSON.stringify(tokens)), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function isConnected(userId) {
  return Boolean(readTokens(userId));
}

// Status for Settings/Email workspace. Never includes token material.
function getStatus(userId) {
  const tokens = readTokens(userId);
  return {
    configured: isConfigured(),
    connected: Boolean(tokens),
    account: tokens?.account || null,
    redirectUri: redirectUri(),
    detail: !isConfigured()
      ? 'Gmail OAuth is not configured. Add GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET from your own Google Cloud project to backend/.env (see docs/email.md), or keep using the app password.'
      : tokens
        ? `Gmail OAuth connected${tokens.account ? ` as ${tokens.account}` : ''}. Tokens are stored encrypted on this machine.`
        : 'Gmail OAuth is configured but not connected yet. Use Connect with Google to grant access.',
  };
}

function buildAuthUrl(userId) {
  if (!isConfigured()) {
    const err = new Error(getStatus(userId).detail);
    err.status = 400;
    err.expose = true;
    throw err;
  }
  const state = crypto.randomBytes(24).toString('base64url');
  pendingStates.set(state, { userId, expiresAt: Date.now() + STATE_TTL_MS });
  const params = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  return `${AUTH_URL}?${params.toString()}`;
}

function doFetch(url, options) {
  return (fetchOverride || fetch)(url, options);
}

async function exchangeCode(code) {
  const res = await doFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: clientId(),
      client_secret: clientSecret(),
      redirect_uri: redirectUri(),
      grant_type: 'authorization_code',
    }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error(`Google token exchange failed (${res.status}). Check the OAuth client credentials and redirect URI in backend/.env.`);
  }
  return data;
}

async function fetchAccountEmail(accessToken) {
  try {
    const res = await doFetch(USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!res.ok) return null;
    const data = await res.json().catch(() => ({}));
    return data.email || null;
  } catch {
    return null;
  }
}

// Complete the flow. State must exist, be fresh, and belong to the
// signed-in account — a callback for another account is refused.
async function handleCallback(userId, { code, state } = {}) {
  const entry = typeof state === 'string' ? pendingStates.get(state) : null;
  if (entry) pendingStates.delete(state); // single-use
  if (!entry || entry.expiresAt <= Date.now() || entry.userId !== userId) {
    const err = new Error('This Google sign-in link is invalid or has expired. Start Connect with Google again from Settings → Email.');
    err.status = 400;
    err.expose = true;
    throw err;
  }
  if (!code) {
    const err = new Error('Google did not return an authorization code. Try Connect with Google again.');
    err.status = 400;
    err.expose = true;
    throw err;
  }
  const data = await exchangeCode(code);
  if (!data.refresh_token) {
    throw new Error('Google did not return a refresh token. Remove MyPersonalAI from your Google Account third-party access, then connect again so consent is re-granted.');
  }
  const account = await fetchAccountEmail(data.access_token);
  writeTokens(userId, {
    refreshToken: data.refresh_token,
    accessToken: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    scope: data.scope || SCOPES.join(' '),
    account,
    connectedAt: new Date().toISOString(),
  });
  return { connected: true, account };
}

// A valid access token, refreshed when expired (60s safety margin).
// Returns null when OAuth is not connected for this account.
async function getAccessToken(userId) {
  const tokens = readTokens(userId);
  if (!tokens) return null;
  if (tokens.accessToken && tokens.expiresAt > Date.now() + 60000) {
    return { accessToken: tokens.accessToken, account: tokens.account || null };
  }
  if (!isConfigured()) return null;
  const res = await doFetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: tokens.refreshToken,
      client_id: clientId(),
      client_secret: clientSecret(),
      grant_type: 'refresh_token',
    }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error('Gmail OAuth access could not be refreshed — the grant may have been revoked. Reconnect in Settings → Email, or use the app password.');
  }
  const updated = {
    ...tokens,
    accessToken: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
  writeTokens(userId, updated);
  return { accessToken: updated.accessToken, account: updated.account || null };
}

function disconnect(userId) {
  try {
    if (fs.existsSync(tokenFile(userId))) fs.unlinkSync(tokenFile(userId));
  } catch {
    /* already gone */
  }
  return { connected: false };
}

module.exports = {
  SCOPES,
  isConfigured,
  isConnected,
  getStatus,
  buildAuthUrl,
  handleCallback,
  getAccessToken,
  disconnect,
  redirectUri,
  // Test seams.
  __setFetchOverride(fn) { fetchOverride = fn || null; },
  __writeTokensForTest: writeTokens,
  __readTokensForTest: readTokens,
};
