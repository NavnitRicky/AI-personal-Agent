// Security middleware (Phase 3): headers, rate limiting, auth, CSRF.
//
// Headers are set manually (helmet-equivalent set for a JSON API)
// instead of adding a dependency: the backend must keep installing
// and running on the user's Mac with no new packages, and the set an
// API needs is small and stable. If the app ever serves HTML from
// the backend, revisit with helmet + a real CSP.
const store = require('../services/authStore');

const SESSION_COOKIE = 'mpa_session';

function securityHeaders(req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-site',
    'Cross-Origin-Opener-Policy': 'same-origin',
    // The API returns JSON/SSE only; nothing it serves may load
    // scripts, frames or objects. (The frontend is served by Vite /
    // Electron, not by this backend, so this does not affect the UI.)
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cache-Control': 'no-store',
  });
  // HSTS only makes sense over HTTPS; sending it on loopback HTTP
  // would be ignored at best. Set it when the request arrived via a
  // TLS-terminating proxy that says so.
  if (req.headers['x-forwarded-proto'] === 'https') {
    res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

// Fixed-window in-memory rate limiter. Honest 429 with Retry-After;
// limits are per client IP (+ optional bucket). In-memory is right
// for a single-process local backend — a restart resets windows,
// which is acceptable here and documented in docs/auth-security.md.
function createRateLimiter({ windowMs, max, bucket = 'api', message } = {}) {
  const hits = new Map(); // key -> { count, resetAt }
  return function rateLimiter(req, res, next) {
    const now = Date.now();
    const key = `${bucket}:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
      // Opportunistic prune so the map cannot grow without bound.
      if (hits.size > 1000) {
        for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
      }
    }
    entry.count += 1;
    res.set('X-RateLimit-Limit', String(max));
    res.set('X-RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        success: false,
        message: message || 'Too many requests — wait a moment and try again.',
      });
    }
    return next();
  };
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) cookies[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return cookies;
}

function sessionTokenFromRequest(req) {
  const auth = req.headers.authorization || '';
  if (/^Bearer\s+/i.test(auth)) {
    return { token: auth.replace(/^Bearer\s+/i, '').trim(), via: 'bearer' };
  }
  const cookieToken = parseCookies(req)[SESSION_COOKIE];
  if (cookieToken) return { token: cookieToken, via: 'cookie' };
  return { token: null, via: null };
}

// Resolve the session (if any) onto req without rejecting. Used by
// /api/auth/status and by requireAuth.
function attachUser(req) {
  const { token, via } = sessionTokenFromRequest(req);
  req.sessionToken = token;
  req.authVia = via;
  req.user = null;
  req.session = null;
  if (!token) return null;
  const found = store.findSessionByToken(token);
  if (!found) return null;
  req.session = found.session;
  // Only the fields handlers need — never password/recovery hashes.
  req.user = {
    id: found.user.id,
    email: found.user.email,
    name: found.user.name || '',
    supabaseOwnerId: found.user.supabaseOwnerId,
    isFirstAccount: Boolean(found.user.isFirstAccount),
  };
  return req.user;
}

// Every API endpoint except health + the auth entry points sits
// behind this. 401 with a generic message; the frontend sends the
// user to the login screen on any 401.
function requireAuth(req, res, next) {
  if (!attachUser(req)) {
    return res.status(401).json({ success: false, message: 'Please log in to continue.' });
  }
  return next();
}

// CSRF: cookie-authenticated mutations must carry the custom client
// header. A cross-site form/fetch cannot set custom headers without
// a CORS preflight, which the allow-list refuses — so this plus
// SameSite=Lax closes the ambient-authority hole. Bearer requests
// are exempt: the token is not ambient, a cross-site page cannot
// attach it. The frontend sends the header on every request.
const CSRF_HEADER = 'x-mypersonalai-client';
function csrfGuard(req, res, next) {
  const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  if (mutating && req.authVia === 'cookie' && req.headers[CSRF_HEADER] !== 'web') {
    return res.status(403).json({ success: false, message: 'Request blocked (missing client header). Reload the app and try again.' });
  }
  return next();
}

function setSessionCookie(res, token) {
  const maxAge = Math.floor(store.SESSION_TTL_MS / 1000);
  // httpOnly (JS can never read it), SameSite=Lax (not sent on
  // cross-site POSTs), Path=/api (only the API sees it). Secure is
  // set only when COOKIE_SECURE=1 — on loopback HTTP a Secure cookie
  // would never be sent back and login would silently not stick;
  // set it if the backend is ever put behind HTTPS.
  const secure = process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
  res.set('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/api; Max-Age=${maxAge}${secure}`);
}

function clearSessionCookie(res) {
  res.set('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api; Max-Age=0`);
}

module.exports = {
  SESSION_COOKIE,
  CSRF_HEADER,
  securityHeaders,
  createRateLimiter,
  parseCookies,
  attachUser,
  requireAuth,
  csrfGuard,
  setSessionCookie,
  clearSessionCookie,
};
