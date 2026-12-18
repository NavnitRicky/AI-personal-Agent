# MyPersonalAI — Final Security Audit (Phase 10, 2026-12-18)

Scope: full codebase review at the end of the completion programme
(phases 0–9): `backend/src`, `frontend/src`, `desktop`, config,
dependencies, and the built frontend bundle. Method: manual code
review of every route group and security-relevant service, grep
sweeps (secrets, `eval`, shell execution, `innerHTML`, TODO/mock
markers), a live boot probe against a throwaway data directory
(health, registration, cookie attributes, CSRF, CORS, integration
states), and the full test suites. Live-account behaviour (real
Gmail/WhatsApp/Google/Meta) cannot be audited from the VM and is
covered by `docs/acceptance-checklist.md` on the Mac.

**Headline: no Critical or High findings.** The Phase 3 auth/security
foundation and the per-phase approval/isolation work held up under
review. One Medium issue was fixed in this phase (Electron
navigation), plus documentation/config fixes. Remaining items are
Medium/Low with recommendations.

## What was verified good

### Authentication & sessions
- Passwords: scrypt (N=16384, r=8, p=1, 64-byte key, per-user salt),
  timing-safe compare, dummy-hash verify for unknown emails (no
  user-enumeration timing oracle), generic login error.
- Session/recovery/reset tokens: 32-byte random, only SHA-256 hashes
  stored in `backend/data/auth.json` (mode 0600, atomic writes).
  Corrupt auth file fails loudly instead of reopening first-run
  registration (which would hand existing data to a stranger).
- Cookie: `HttpOnly; SameSite=Lax; Path=/api`, `Secure` behind
  `COOKIE_SECURE=1` for HTTPS deployments. Verified live in probe.
- Auth entry points rate-limited (60 / 15 min / IP, configurable);
  general API 600/min/IP; agent execute has its own per-user limit.
  429s carry `Retry-After`. In-memory limiter is appropriate for a
  single-process local backend (restart resets windows — documented).

### Isolation (every route group)
- `app.js` puts **all** route groups behind `requireAuth` +
  `csrfGuard` except `GET /`, `GET /api/health`, and `/api/auth/*`
  entry points: voice, history, memory, agent, whatsapp, email,
  providers, calendar, reminders, tasks, notifications, activity,
  settings, instagram, youtube, dev, documents, integrations.
- Handlers scope by `req.user.id` (history, memory owner id,
  planner, email drafts, dev projects, documents, social tokens,
  activity, notifications). WhatsApp/email-credential integrations
  are additionally restricted to the integration-owner (first)
  account, since they use one shared session/credential set.
- CSRF: cookie-authenticated mutations require the
  `X-MyPersonalAI-Client: web` header (verified: 403 without it);
  bearer requests are exempt because the token is not ambient.

### Approval binding
- Agent flow: planner can never approve its own actions; approval is
  bound to the exact recipient/message/payload shown on the card;
  edits re-validate; duplicate-send prevention + send journal.
- Direct UI actions use `approvalGate`: single-use, 5-minute tokens
  bound to a SHA-256 of the canonical payload + user + action;
  any change after preview invalidates the approval. Tokens are
  consumed even on mismatch (no probing oracle).

### Secrets
- No key-shaped strings (`gsk_…`, `sk-…`, `AIza…`, JWT-shaped) in
  frontend source, desktop source, backend source, or the built
  `frontend/dist` bundle. The bundle contains env-var *names* in
  setup help text only, and `http://localhost:5001` as the API URL.
- No secret values in log statements (grep-verified); error handler
  returns generic messages for 5xx, never stack traces, file paths,
  or upstream bodies; CORS refusals don't echo the origin.
- Integration tokens encrypted at rest (AES-256-GCM, `secretStore`);
  key from `APP_SECRET` or a 0600 key file that refuses to silently
  rotate when corrupt. `.gitignore` covers `.env`, `backend/data/`
  (auth, sessions, WhatsApp session, documents), `dist/`.
  Phase 10 added regression tests for these invariants
  (`backend/tests/phase10.test.js`).

### SSRF / injection / traversal
- Agent browser: `urlSafety.validateUrl` blocks non-http(s),
  credentials-in-URL, loopback/private/link-local/CGNAT/reserved
  IPv4, IPv6 loopback/ULA/link-local/multicast, IPv4-mapped IPv6
  (dotted and hex forms), metadata hostnames, and hostnames
  resolving to any blocked address. Residual DNS-rebinding TOCTOU
  is documented in the module; exposure is bounded to URLs the
  user/search asked for. Other outbound HTTP goes to fixed provider
  hosts (Groq, Google, Meta, Bing RSS, OpenAI TTS).
- No `eval`/`new Function`/`vm` in backend; no
  `dangerouslySetInnerHTML`/`innerHTML` in frontend (markdown via
  react-markdown, links `target=_blank rel=noreferrer`, email
  bodies rendered as plain text, code highlighting as text nodes).
- Document/web content is delimited as data with anti-injection
  instructions; delimiter look-alikes inside content are handled.
- Dev assistant: project-root allowlist with traversal/symlink
  escape checks, secret files blocked, commands approval-gated
  with exact text, scrubbed environment (no backend secrets in
  child processes), timeout + output caps, refused classes
  (sudo, force-push, pipe-to-shell, env dump, secret-file access).
  Only `spawn` sites in the backend are here (argv form for
  allowlist class, shell only for explicitly approved arbitrary
  commands).
- Uploads: multer caps everywhere (voice 25 MB memory, documents
  25 MB + 500 MB/account quota, YouTube video cap + 2 MB thumbnail),
  type validation in the documents/email layers.

### Headers / CORS / transport
- Manual helmet-equivalent set on every response (verified live):
  CSP `default-src 'none'; frame-ancestors 'none'`, nosniff,
  `X-Frame-Options: DENY`, no-referrer, COOP/CORP, Permissions-Policy,
  `Cache-Control: no-store`, HSTS when behind a TLS proxy,
  `x-powered-by` disabled, `trust proxy` off (rate-limit keys can't
  be spoofed via forwarded headers).
- CORS is an exact-origin allow-list with credentials (never `*`);
  disallowed origins get 403 with no `Access-Control-Allow-Origin`
  (verified live). Backend binds `127.0.0.1` by default — the bind,
  not CORS, is the primary network protection.

## Findings

### Medium — fixed in Phase 10
1. **Electron renderer could navigate/open windows.** `desktop/main.js`
   had context isolation + no node integration but no `sandbox`
   flag and no navigation/window-open guards, while the renderer
   displays untrusted markdown/email content with links. Fixed:
   `sandbox: true`, `setWindowOpenHandler` denies in-app windows
   (http/https opens in the real browser), `will-navigate` blocks
   leaving the app (file://, the not-built data page, and the Vite
   dev URL in development are allowed). Note: OAuth consent started
   from the desktop app now opens in the system browser; the
   callback still completes server-side (state-bound), and the app
   picks up the connected state on refresh. Syntax-checked; real
   Electron launch remains Mac verification (not installed in VM).
2. **`.env.example` gaps.** A malformed line
   (`GROQ_TRANSCRIBE_MODEL=…turboyour-groq-api-key-here`) and eight
   undocumented vars (`APP_URL`, `API_RATE_LIMIT_MAX`,
   `AUTH_RATE_LIMIT_MAX`, `JSON_BODY_LIMIT`, `HTTP_PROXY`,
   `HISTORY_FILE`, `SEND_JOURNAL_FILE`, `VITE_DEV_URL`). Fixed and
   guarded by a new test that fails if code reads an undocumented
   env var. `APP_URL` matters in production: with `vite preview`
   (port 4173) it must be set or OAuth returns land on the dev port.

### Medium — documented, recommendation given
3. **Dependency audit could not be run in the VM.** `npm audit`
   is blocked by the VM's registry policy (403 `policy_denied` on
   the audit endpoint) for root/frontend/backend/desktop. Installed
   direct versions were inventoried instead (express 5.3.0, multer
   2.5.0, nodemailer 10.6.7, imapflow 2.15.0, mailparser 3.15.5,
   playwright 1.65.2, react 19.3.1, vite 7.3.8 — all current lines).
   **Action on the Mac:** run `npm audit` in root, `frontend/`,
   `backend/`, `desktop/` after install and fix anything high+.
   The desktop pins (`electron ^33`, `electron-builder ^25`) are the
   oldest lines in the tree — Electron 33 is out of support;
   upgrading Electron before packaging is recommended (test launch
   after upgrade; the shell is small).
4. **WhatsApp uses unofficial WhatsApp Web automation.** Session
   cookies live in `backend/data/` (gitignored, local only).
   Account-restriction risk and breakage on WhatsApp Web changes
   are inherent; see `docs/whatsapp.md` for the official Business
   Platform comparison. Never expose the backend beyond loopback
   with this connected.
5. **Single shared integration credentials.** WhatsApp session and
   `EMAIL_USER/EMAIL_PASS` are machine-level, restricted to the
   first (integration-owner) account by design. Additional accounts
   get isolated data but cannot use those integrations. Documented
   behaviour, not a bug — revisit only if multi-user becomes real.

### Low — documented
6. `GET /api/health` is unauthenticated and reveals provider id,
   configured/degraded state and chat model name. Acceptable on
   loopback (the UI needs it pre-login); revisit if `HOST` is ever
   changed from `127.0.0.1`.
7. CORS allows `Origin: null` (Electron `file://` pages) with
   credentials. Mitigated by SameSite=Lax (cookie not sent on
   cross-site fetch) + CSRF header on mutations; a local file page
   cannot read authenticated responses without the cookie.
8. Dev-command allowlist class includes `node -e …` and
   `git <read-verb> <args…>`. Every command — allowlist included —
   still requires approval of the exact text, runs in the project
   root with a scrubbed env, so this is a labelling concern, not a
   bypass. Consider reclassifying `node -e` as arbitrary for
   clearer approval cards.
9. Expensive endpoints (transcription, document upload/extraction,
   YouTube upload) rely on the general 600/min limiter plus size
   caps rather than dedicated limits. Fine for single-user loopback;
   add per-endpoint limits before any non-loopback exposure.
10. Rate-limit and approval-token state is in-memory: a backend
    restart resets windows and invalidates pending approvals
    (fail-closed — users re-preview). Acceptable and documented.
11. `HOST=0.0.0.0` remains possible via env. The `.env.example`
    warns against it; there is no TLS, and several protections
    (cookie `Secure`, HSTS) only engage behind a TLS proxy. Treat
    non-loopback deployment as a new security review, not a config
    change.

## Grep sweeps (Phase 10)
- TODO/FIXME/HACK in shipped code: none (only the recovery-code
  `XXXX-XXXX` format strings).
- mock/dummy/fake markers: only test seams (`__setClientOverride`,
  fake email transport injection) and comments stating the opposite
  of faking. No mock data paths in production code.
- Secrets in frontend bundle/source/logs: none (see above).
