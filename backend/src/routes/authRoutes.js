// Auth API (Phase 3).
//
// Public (rate-limited in app.js):
//   GET  /api/auth/status            first-run? signed in? who?
//   POST /api/auth/register          create account (+ recovery code, once)
//   POST /api/auth/login
//   POST /api/auth/reset/recovery    reset via recovery code
//   POST /api/auth/reset/request     email reset link (if SMTP set)
//   POST /api/auth/reset/email       reset via emailed token
// Authenticated:
//   GET  /api/auth/me
//   POST /api/auth/logout
//   POST /api/auth/change-password   (current password required)
//   GET  /api/auth/sessions          list my sessions
//   DELETE /api/auth/sessions/:id    revoke one session
//   POST /api/auth/sessions/revoke-all
//
// Login/register set an httpOnly SameSite cookie AND return the
// session token in the body for Bearer clients (Electron/API). The
// web UI uses the cookie and never stores the token in JS storage.
const express = require('express');
const authService = require('../services/authService');
const store = require('../services/authStore');
const { attachUser, requireAuth, csrfGuard, setSessionCookie, clearSessionCookie } = require('../middleware/security');

const router = express.Router();

function body(req) {
  return req.body && typeof req.body === 'object' ? req.body : {};
}

router.get('/status', (req, res) => {
  const user = attachUser(req);
  const email = require('../services/emailService');
  res.json({
    success: true,
    firstRun: authService.isFirstRun(),
    authenticated: Boolean(user),
    user: user ? { id: user.id, email: user.email, name: user.name, isFirstAccount: user.isFirstAccount } : null,
    // Honest capability flags for the login screen: email reset only
    // exists when SMTP is actually configured.
    emailResetAvailable: email.isConfigured(),
  });
});

router.post('/register', (req, res, next) => {
  try {
    const { email, password, name } = body(req);
    const result = authService.register({ email, password, name }, req.headers['user-agent']);
    setSessionCookie(res, result.token);
    res.status(201).json({
      success: true,
      user: result.user,
      token: result.token,
      recoveryCode: result.recoveryCode,
      firstRun: result.firstRun,
      claimed: result.claimed,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/login', (req, res, next) => {
  try {
    const { email, password } = body(req);
    const result = authService.login({ email, password }, req.headers['user-agent']);
    setSessionCookie(res, result.token);
    res.json({ success: true, user: result.user, token: result.token });
  } catch (err) {
    next(err);
  }
});

router.post('/reset/recovery', (req, res, next) => {
  try {
    const { email, recoveryCode, newPassword } = body(req);
    const result = authService.resetWithRecoveryCode({ email, recoveryCode, newPassword });
    clearSessionCookie(res);
    res.json({ success: true, user: result.user, recoveryCode: result.recoveryCode });
  } catch (err) {
    next(err);
  }
});

router.post('/reset/request', async (req, res, next) => {
  try {
    const { email } = body(req);
    const result = await authService.requestEmailReset({ email });
    // Same response whether or not the account exists.
    res.json({
      success: true,
      emailConfigured: result.emailConfigured,
      message: result.emailConfigured
        ? 'If an account with that email exists, a reset link has been sent to it.'
        : 'Email sending is not configured on this device, so no reset email can be sent. Use your recovery code instead.',
    });
  } catch (err) {
    next(err);
  }
});

router.post('/reset/email', (req, res, next) => {
  try {
    const { token, newPassword } = body(req);
    const result = authService.resetWithEmailToken({ token, newPassword });
    clearSessionCookie(res);
    res.json({ success: true, user: result.user });
  } catch (err) {
    next(err);
  }
});

// --- Authenticated below ---
router.use(requireAuth, csrfGuard);

router.get('/me', (req, res) => {
  res.json({
    success: true,
    user: { id: req.user.id, email: req.user.email, name: req.user.name, isFirstAccount: req.user.isFirstAccount },
  });
});

router.post('/logout', (req, res) => {
  authService.logout(req.sessionToken);
  clearSessionCookie(res);
  res.json({ success: true });
});

router.post('/change-password', (req, res, next) => {
  try {
    const { currentPassword, newPassword } = body(req);
    const result = authService.changePassword(req.user, { currentPassword, newPassword }, req.session?.id);
    res.json({ success: true, revokedSessions: result.revokedSessions });
  } catch (err) {
    next(err);
  }
});

router.get('/sessions', (req, res) => {
  const sessions = store.listSessions(req.user.id).map((s) => ({
    ...s,
    current: s.id === req.session?.id,
  }));
  res.json({ success: true, sessions });
});

router.delete('/sessions/:id', (req, res) => {
  const revoked = store.revokeSessionById(req.user.id, req.params.id);
  if (!revoked) return res.status(404).json({ success: false, message: 'Session not found.' });
  if (req.params.id === req.session?.id) clearSessionCookie(res);
  return res.json({ success: true, revoked: true });
});

router.post('/sessions/revoke-all', (req, res) => {
  const revoked = store.revokeAllSessions(req.user.id, req.session?.id);
  res.json({ success: true, revokedSessions: revoked });
});

module.exports = router;
