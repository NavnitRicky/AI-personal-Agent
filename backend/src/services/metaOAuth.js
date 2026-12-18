// Meta (Facebook Login) OAuth for the Instagram Graph API (Phase 5).
//
// Implemented path: Facebook Login -> Instagram Graph API. This only
// works for an Instagram PROFESSIONAL account (Business or Creator)
// linked to a Facebook Page the user manages. Personal Instagram
// accounts cannot be read or published to through any supported Meta
// API — the status text and docs/instagram.md say so plainly.
//
// (Meta also offers the newer "Instagram API with Instagram Login"
// for professional accounts without a Page. It is documented in
// docs/instagram.md but NOT implemented here; this module is the
// Graph API path only, so nothing pretends to support both.)
//
// Env (backend/.env, the user's own Meta developer app):
//   META_APP_ID, META_APP_SECRET
//   META_OAUTH_REDIRECT_URI (default
//     http://localhost:5001/api/instagram/oauth/callback — must be
//     added verbatim to the app's Facebook Login redirect URIs)
//   META_GRAPH_VERSION (default v21.0)
//
// Flow: auth dialog (state-bound) -> short-lived user token ->
// long-lived user token exchange (fb_exchange_token, ~60 days) ->
// resolve the linked Instagram professional account via the user's
// Pages (me/accounts -> instagram_business_account). The long-lived
// token is stored AES-256-GCM encrypted per account (secretStore);
// it is refreshed by re-exchange when near expiry (Meta long-lived
// tokens can be refreshed while still valid). Disconnect deletes the
// local token and best-effort revokes app permissions via the Graph
// API. Tokens are never logged and never returned by any API.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { userDataDir } = require('../config/dataDir');
const secretStore = require('./secretStore');

const SCOPES = [
  'instagram_basic',
  'instagram_manage_insights',
  'instagram_content_publish',
  'instagram_manage_comments',
  'pages_show_list',
  'pages_read_engagement',
  'business_management',
];
const STATE_TTL_MS = 10 * 60 * 1000;
// Refresh the long-lived token when it has < 7 days left (Meta
// allows refreshing a still-valid long-lived token).
const REFRESH_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const pendingStates = new Map();
let fetchOverride = null;

function appId() { return (process.env.META_APP_ID || '').trim(); }
function appSecret() { return (process.env.META_APP_SECRET || '').trim(); }
function redirectUri() {
  return (process.env.META_OAUTH_REDIRECT_URI || 'http://localhost:5001/api/instagram/oauth/callback').trim();
}
function graphVersion() { return (process.env.META_GRAPH_VERSION || 'v21.0').trim(); }
function graphBase() { return `https://graph.facebook.com/${graphVersion()}`; }
function isConfigured() { return Boolean(appId() && appSecret()); }

function tokenFile(userId) {
  return path.join(userDataDir(userId), 'instagram-oauth.enc');
}
function readTokens(userId) {
  if (!userId) return null;
  try {
    const raw = fs.readFileSync(tokenFile(userId), 'utf8').trim();
    const tokens = JSON.parse(secretStore.decrypt(raw));
    return tokens && tokens.accessToken ? tokens : null;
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
function isConnected(userId) { return Boolean(readTokens(userId)?.instagramId); }

function getStatus(userId) {
  const tokens = readTokens(userId);
  const connected = Boolean(tokens?.instagramId);
  return {
    configured: isConfigured(),
    connected,
    account: connected ? tokens.username || null : null,
    instagramId: connected ? tokens.instagramId : null,
    pageName: connected ? tokens.pageName || null : null,
    redirectUri: redirectUri(),
    scopes: SCOPES,
    tokenExpiresAt: tokens?.expiresAt ? new Date(tokens.expiresAt).toISOString() : null,
    detail: !isConfigured()
      ? 'Instagram is not configured. Create your own Meta developer app, add META_APP_ID and META_APP_SECRET to backend/.env, and register the redirect URI shown in Settings (see docs/instagram.md). Only Instagram professional (Business/Creator) accounts linked to a Facebook Page can connect — personal accounts are not supported by Meta\'s APIs.'
      : connected
        ? `Instagram connected as @${tokens.username || tokens.instagramId}${tokens.pageName ? ` via the Facebook Page "${tokens.pageName}"` : ''}. Token stored encrypted on this machine.`
        : 'Meta app credentials are configured but Instagram is not connected yet. Use Connect Instagram and grant access for a professional account linked to a Facebook Page you manage.',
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
    client_id: appId(),
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: SCOPES.join(','),
    state,
  });
  return `https://www.facebook.com/${graphVersion()}/dialog/oauth?${params.toString()}`;
}

function doFetch(url, options) {
  return (fetchOverride || fetch)(url, options);
}

async function graphGet(pathAndQuery, accessToken) {
  const sep = pathAndQuery.includes('?') ? '&' : '?';
  const res = await doFetch(`${graphBase()}${pathAndQuery}${sep}access_token=${encodeURIComponent(accessToken)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const err = new Error(data.error?.message || `Meta Graph API error (${res.status}).`);
    err.status = 502;
    err.expose = true;
    err.metaError = data.error || null;
    throw err;
  }
  return data;
}

// Find the first Page (of the Pages this user manages) that has a
// linked Instagram professional account. Returns null when none —
// the honest "ineligible / not linked" outcome, never a guess.
async function resolveInstagramAccount(accessToken) {
  const data = await graphGet(
    '/me/accounts?fields=id,name,instagram_business_account{id,username}&limit=100',
    accessToken
  );
  for (const page of data.data || []) {
    const ig = page.instagram_business_account;
    if (ig && ig.id) {
      return { instagramId: ig.id, username: ig.username || null, pageId: page.id, pageName: page.name || null };
    }
  }
  return null;
}

async function handleCallback(userId, { code, state } = {}) {
  const entry = typeof state === 'string' ? pendingStates.get(state) : null;
  if (entry) pendingStates.delete(state);
  if (!entry || entry.expiresAt <= Date.now() || entry.userId !== userId) {
    const err = new Error('This Meta sign-in link is invalid or has expired. Start Connect Instagram again from Settings → Instagram.');
    err.status = 400;
    err.expose = true;
    throw err;
  }
  if (!code) {
    const err = new Error('Meta did not return an authorization code. Try Connect Instagram again.');
    err.status = 400;
    err.expose = true;
    throw err;
  }
  // 1) code -> short-lived user token.
  const shortParams = new URLSearchParams({
    client_id: appId(),
    client_secret: appSecret(),
    redirect_uri: redirectUri(),
    code,
  });
  const shortRes = await doFetch(`${graphBase()}/oauth/access_token?${shortParams.toString()}`);
  const shortData = await shortRes.json().catch(() => ({}));
  if (!shortRes.ok || !shortData.access_token) {
    throw new Error(`Meta token exchange failed (${shortRes.status}). Check META_APP_ID/META_APP_SECRET and that the redirect URI in backend/.env matches the Meta app exactly.`);
  }
  // 2) short-lived -> long-lived (~60 days). If the exchange fails
  // we keep the short-lived token and say so via its real expiry —
  // never pretend it is long-lived.
  let accessToken = shortData.access_token;
  let expiresIn = Number(shortData.expires_in) || 3600;
  try {
    const longParams = new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: appId(),
      client_secret: appSecret(),
      fb_exchange_token: shortData.access_token,
    });
    const longRes = await doFetch(`${graphBase()}/oauth/access_token?${longParams.toString()}`);
    const longData = await longRes.json().catch(() => ({}));
    if (longRes.ok && longData.access_token) {
      accessToken = longData.access_token;
      expiresIn = Number(longData.expires_in) || expiresIn;
    }
  } catch { /* keep short-lived token with its real expiry */ }

  // 3) Resolve the linked Instagram professional account.
  const ig = await resolveInstagramAccount(accessToken);
  if (!ig) {
    const err = new Error(
      'No Instagram professional account linked to a Facebook Page you manage was found. ' +
      'Instagram Graph API access requires a Business or Creator account linked to a Facebook Page ' +
      '(Instagram app → Settings → Account type, then link the Page in Meta Business Suite). ' +
      'Personal accounts cannot connect. Nothing was stored.'
    );
    err.status = 400;
    err.expose = true;
    err.code = 'instagram_ineligible';
    throw err;
  }
  writeTokens(userId, {
    accessToken,
    expiresAt: Date.now() + expiresIn * 1000,
    instagramId: ig.instagramId,
    username: ig.username,
    pageId: ig.pageId,
    pageName: ig.pageName,
    connectedAt: new Date().toISOString(),
  });
  return { connected: true, account: ig.username, instagramId: ig.instagramId, pageName: ig.pageName };
}

// Return a usable token, refreshing a near-expiry long-lived token
// by re-exchange while it is still valid. Returns null when not
// connected; throws an honest reconnect error when expired/revoked.
async function getAccessToken(userId) {
  const tokens = readTokens(userId);
  if (!tokens?.instagramId) return null;
  if (tokens.expiresAt && tokens.expiresAt <= Date.now()) {
    throw new Error('Instagram access has expired. Reconnect in Settings → Instagram. Nothing was read or changed.');
  }
  if (isConfigured() && tokens.expiresAt && tokens.expiresAt - Date.now() < REFRESH_WINDOW_MS) {
    try {
      const params = new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: appId(),
        client_secret: appSecret(),
        fb_exchange_token: tokens.accessToken,
      });
      const res = await doFetch(`${graphBase()}/oauth/access_token?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.access_token) {
        const updated = {
          ...tokens,
          accessToken: data.access_token,
          expiresAt: Date.now() + (Number(data.expires_in) || 60 * 24 * 3600) * 1000,
        };
        writeTokens(userId, updated);
        return { accessToken: updated.accessToken, instagramId: updated.instagramId, username: updated.username || null };
      }
    } catch { /* fall through with the still-valid token */ }
  }
  return { accessToken: tokens.accessToken, instagramId: tokens.instagramId, username: tokens.username || null };
}

async function disconnect(userId) {
  const tokens = readTokens(userId);
  // Best-effort revoke of the app's permissions; local deletion is
  // the guarantee, revoke failure never blocks disconnecting.
  if (tokens?.accessToken) {
    try {
      await doFetch(`${graphBase()}/me/permissions?access_token=${encodeURIComponent(tokens.accessToken)}`, { method: 'DELETE' });
    } catch { /* offline/revoked already — local delete still happens */ }
  }
  try {
    if (fs.existsSync(tokenFile(userId))) fs.unlinkSync(tokenFile(userId));
  } catch { /* already gone */ }
  return { connected: false };
}

module.exports = {
  SCOPES, isConfigured, isConnected, getStatus, buildAuthUrl,
  handleCallback, getAccessToken, disconnect, redirectUri, graphBase,
  resolveInstagramAccount,
  __setFetchOverride(fn) { fetchOverride = fn || null; },
  __writeTokensForTest: writeTokens,
  __readTokensForTest: readTokens,
};
