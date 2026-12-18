// YouTube OAuth (Phase 5) — mirrors the Gmail/Calendar Google OAuth
// pattern: same Google Cloud OAuth client
// (GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET), separate
// consent + token file because the scopes differ. Honest states:
// until credentials exist every entry point reports "not
// configured"; until the user consents, "not connected".
//
// Redirect URI: GOOGLE_YOUTUBE_OAUTH_REDIRECT_URI, default
// http://localhost:5001/api/youtube/oauth/callback — add this exact
// URI to the OAuth client's authorised redirect URIs, and enable
// BOTH the YouTube Data API v3 and the YouTube Analytics API in the
// Google Cloud project (docs/youtube.md).
//
// Scopes:
//   youtube.readonly      channel/video reads
//   youtube.upload        video uploads
//   youtube               manage own videos (metadata, thumbnails)
//   yt-analytics.readonly analytics reports
//   openid/email          show the connected account
// Tokens: AES-256-GCM via secretStore at
// backend/data/users/<id>/youtube-oauth.enc (0600). Never logged,
// never returned by any API.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { userDataDir } = require('../config/dataDir');
const secretStore = require('./secretStore');

const SCOPES = [
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.upload',
  'https://www.googleapis.com/auth/youtube',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'openid',
  'email',
];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const STATE_TTL_MS = 10 * 60 * 1000;

const pendingStates = new Map();
let fetchOverride = null;

function clientId() { return (process.env.GOOGLE_OAUTH_CLIENT_ID || '').trim(); }
function clientSecret() { return (process.env.GOOGLE_OAUTH_CLIENT_SECRET || '').trim(); }
function redirectUri() {
  return (process.env.GOOGLE_YOUTUBE_OAUTH_REDIRECT_URI || 'http://localhost:5001/api/youtube/oauth/callback').trim();
}
function isConfigured() { return Boolean(clientId() && clientSecret()); }

function tokenFile(userId) {
  return path.join(userDataDir(userId), 'youtube-oauth.enc');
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
function isConnected(userId) { return Boolean(readTokens(userId)); }

function getStatus(userId) {
  const tokens = readTokens(userId);
  return {
    configured: isConfigured(),
    connected: Boolean(tokens),
    account: tokens?.account || null,
    channelTitle: tokens?.channelTitle || null,
    redirectUri: redirectUri(),
    scopes: SCOPES,
    detail: !isConfigured()
      ? 'YouTube is not configured. Add GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET from your own Google Cloud project to backend/.env, enable the YouTube Data API v3 and YouTube Analytics API, and add the redirect URI shown in Settings (see docs/youtube.md).'
      : tokens
        ? `YouTube connected${tokens.account ? ` as ${tokens.account}` : ''}${tokens.channelTitle ? ` (channel "${tokens.channelTitle}")` : ''}. Tokens are stored encrypted on this machine.`
        : 'Google credentials are configured but YouTube is not connected yet. Use Connect YouTube to grant access.',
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

async function handleCallback(userId, { code, state } = {}) {
  const entry = typeof state === 'string' ? pendingStates.get(state) : null;
  if (entry) pendingStates.delete(state);
  if (!entry || entry.expiresAt <= Date.now() || entry.userId !== userId) {
    const err = new Error('This Google sign-in link is invalid or has expired. Start Connect YouTube again from Settings → YouTube.');
    err.status = 400;
    err.expose = true;
    throw err;
  }
  if (!code) {
    const err = new Error('Google did not return an authorization code. Try Connect YouTube again.');
    err.status = 400;
    err.expose = true;
    throw err;
  }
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
    throw new Error(`Google token exchange failed (${res.status}). Check the OAuth client credentials, that the YouTube APIs are enabled, and the redirect URI in backend/.env.`);
  }
  if (!data.refresh_token) {
    throw new Error('Google did not return a refresh token. Remove MyPersonalAI from your Google Account third-party access, then connect again so consent is re-granted.');
  }
  let account = null;
  try {
    const info = await doFetch(USERINFO_URL, { headers: { Authorization: `Bearer ${data.access_token}` } });
    if (info.ok) account = (await info.json().catch(() => ({}))).email || null;
  } catch { /* account label is optional */ }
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
    throw new Error('YouTube access could not be refreshed — the grant may have been revoked. Reconnect in Settings → YouTube.');
  }
  const updated = {
    ...tokens,
    accessToken: data.access_token,
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
  };
  writeTokens(userId, updated);
  return { accessToken: updated.accessToken, account: updated.account || null };
}

async function disconnect(userId) {
  const tokens = readTokens(userId);
  // Best-effort revoke at Google; local deletion is the guarantee.
  if (tokens?.refreshToken) {
    try {
      await doFetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: tokens.refreshToken }).toString(),
      });
    } catch { /* offline/revoked already */ }
  }
  try {
    if (fs.existsSync(tokenFile(userId))) fs.unlinkSync(tokenFile(userId));
  } catch { /* already gone */ }
  return { connected: false };
}

module.exports = {
  SCOPES, isConfigured, isConnected, getStatus, buildAuthUrl,
  handleCallback, getAccessToken, disconnect, redirectUri,
  __setFetchOverride(fn) { fetchOverride = fn || null; },
  __writeTokensForTest: writeTokens,
  __readTokensForTest: readTokens,
};
