// Express app construction, separated from server.js (which only
// binds the port) so tests can exercise the real HTTP surface —
// auth, CSRF, rate limits, headers — on an ephemeral port with a
// temp data directory.
//
// Phase 3 security layout:
//   - security headers on everything
//   - CORS allow-list (unchanged) with credentials for the session
//     cookie; the allow-list is exact origins, never '*', so
//     credentialed CORS stays safe
//   - JSON body size limit (1 MB; audio upload has its own multer cap)
//   - rate limits: auth entry points strict, general API generous,
//     agent execute keeps its own per-user limit in the controller
//   - public: GET / , GET /api/health, /api/auth/* entry points
//   - everything else: requireAuth + CSRF guard for cookie mutations
const express = require('express');
const cors = require('cors');
const voiceRoutes = require('./routes/voiceRoutes');
const historyRoutes = require('./routes/historyRoutes');
const memoryRoutes = require('./routes/memoryRoutes');
const agentRoutes = require('./routes/agentRoutes');
const whatsappRoutes = require('./routes/whatsappRoutes');
const emailRoutes = require('./routes/emailRoutes');
const providerRoutes = require('./routes/providerRoutes');
const authRoutes = require('./routes/authRoutes');
const calendarRoutes = require('./routes/calendarRoutes');
const instagramRoutes = require('./routes/instagramRoutes');
const youtubeRoutes = require('./routes/youtubeRoutes');
const devRoutes = require('./routes/devRoutes');
const documentRoutes = require('./routes/documentRoutes');
const integrationRoutes = require('./routes/integrationRoutes');
const { reminderRouter, taskRouter, notificationRouter, activityRouter, settingsRouter } = require('./routes/plannerRoutes');
const errorHandler = require('./middleware/errorHandler');
const { securityHeaders, createRateLimiter, requireAuth, csrfGuard } = require('./middleware/security');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Loopback-only bind (server.js): req.ip is the local client.
  // Trusting proxies would let a forwarded header spoof rate-limit
  // keys, so it stays off.
  app.set('trust proxy', false);

  // CORS allow-list. The web UI runs on the Vite dev server (5173) or
  // `vite preview` (4173); the Electron desktop shell loads the built
  // frontend from file://, and pages loaded that way send
  // `Origin: null`, so that origin is allowed too. Requests with no
  // Origin header (curl, health checks) are allowed. Anything else is
  // refused. Override with ALLOWED_ORIGINS (comma-separated) in
  // backend/.env when the frontend runs somewhere else.
  const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  app.use(securityHeaders);
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || origin === 'null' || ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
        return callback(new Error(`Origin not allowed by CORS: ${origin}`));
      },
      credentials: true,
    })
  );
  const jsonParser = express.json({ limit: process.env.JSON_BODY_LIMIT || '1mb' });
  app.use((req, res, next) => {
    // Email compose/drafts carry base64 attachments and use their
    // own 30 MB parser in emailRoutes.
    if (req.path.startsWith('/api/email') || req.path.startsWith('/api/dev') || req.path.startsWith('/api/documents')) return next();
    return jsonParser(req, res, next);
  });

  const generalLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: Number(process.env.API_RATE_LIMIT_MAX || 600),
    bucket: 'api',
  });
  const authLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: Number(process.env.AUTH_RATE_LIMIT_MAX || 60),
    bucket: 'auth',
    message: 'Too many sign-in attempts — wait a few minutes and try again.',
  });
  app.use('/api', generalLimiter);

  app.get('/', (req, res) => res.send('MyPersonalAI backend is running!'));
  app.get('/api/health', (req, res) => {
    const { providerStatus } = require('./providers');
    const provider = providerStatus();
    res.json({
      status: 'OK',
      message: 'Backend server is running',
      timestamp: new Date().toISOString(),
      provider: { id: provider.id, configured: provider.configured, degraded: provider.degraded, chatModel: provider.chatModel },
    });
  });

  // Auth entry points (register/login/reset/status) are public but
  // rate-limited; the authenticated auth routes inside authRoutes
  // apply requireAuth themselves.
  app.use('/api/auth', authLimiter, authRoutes);

  // Everything below requires a signed-in account.
  const protectedApi = [requireAuth, csrfGuard];
  app.use('/api/voice', protectedApi, voiceRoutes);
  app.use('/api/history', protectedApi, historyRoutes);
  app.use('/api/memory', protectedApi, memoryRoutes);
  app.use('/api/agent', protectedApi, agentRoutes);
  app.use('/api/whatsapp', protectedApi, whatsappRoutes);
  app.use('/api/email', protectedApi, emailRoutes);
  app.use('/api/providers', protectedApi, providerRoutes);
  // Phase 4: calendar, local reminders/tasks, notifications,
  // activity, account settings — all per-account, all behind auth.
  app.use('/api/calendar', protectedApi, calendarRoutes);
  app.use('/api/reminders', protectedApi, reminderRouter);
  app.use('/api/tasks', protectedApi, taskRouter);
  app.use('/api/notifications', protectedApi, notificationRouter);
  app.use('/api/activity', protectedApi, activityRouter);
  app.use('/api/settings', protectedApi, settingsRouter);
  // Phase 5: Instagram (Meta Graph API) + YouTube (Data/Analytics
  // APIs) — per-account OAuth tokens, approval-gated publishing.
  app.use('/api/instagram', protectedApi, instagramRoutes);
  app.use('/api/youtube', protectedApi, youtubeRoutes);
  // Phase 6: Developer Assistant — per-account project allowlist,
  // approval-gated edits/commands/git writes, secret files blocked.
  app.use('/api/dev', protectedApi, devRoutes);
  // Phase 7: Documents & Files — per-account library, validated
  // uploads, extraction/search/Q&A with citations, approval-gated
  // delete/move/rename/overwrite, injection-delimited AI access.
  app.use('/api/documents', protectedApi, documentRoutes);
  // Phase 9: unified integration status for shell/dashboard/Settings.
  app.use('/api/integrations', protectedApi, integrationRoutes);

  app.use((req, res) => res.status(404).json({ success: false, message: 'Not found.' }));
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
