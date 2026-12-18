# Authentication + Security (Phase 3, 2026-12-18)

MyPersonalAI now has accounts. Before Phase 3 the loopback bind was
the only barrier; now every API endpoint except `GET /api/health`
and the auth entry points requires a signed-in session, and each
account's data is isolated from every other account.

## First run: claiming your existing data

If no account exists, the app shows **first-run registration**. The
first account created claims the pre-auth single-user data — nothing
is deleted:

| Existing data | What happens |
|---|---|
| `backend/data/history.json` | Copied atomically to `backend/data/users/<your-id>/history.json`; the original is renamed to `history.json.claimed-<timestamp>.bak` as a backup. |
| `backend/data/send-journal.json` | Unowned entries are stamped with your account id; a `send-journal.json.pre-auth-backup` copy is kept. |
| Supabase memories + agent tasks (under `MEMORY_OWNER_ID`) | Your account inherits that owner id, so the existing rows are already yours. No row migration. |
| WhatsApp session + `EMAIL_*` config | Become the first (primary) account's integrations. |
| Agent tasks restored at startup | Assigned to the first account. |

Later accounts start empty and isolated: chats in their own
`backend/data/users/<id>/` directory, memories/tasks under their own
Supabase owner id. WhatsApp/email show an honest "connected under
the primary account — not available for this account yet" state for
them, and their agent send tasks fail with that explanation instead
of sending through the primary account's session. Per-account
integrations are a later phase.

## Accounts and sessions

- Register / log in / log out; email + password (min 8 chars).
  Duplicate emails are rejected; login errors are generic
  ("Email or password is incorrect") with equalised timing — the API
  never reveals whether an email exists.
- Passwords are hashed with Node `crypto.scrypt` (per-user salt,
  N=16384 r=8 p=1), compared timing-safe. Plaintext is never stored
  or logged. Accounts live in `backend/data/auth.json` (mode 0600,
  atomic writes, gitignored).
- Sessions are 32-byte random tokens; only their SHA-256 hash is
  stored. Default expiry 30 days (`SESSION_TTL_DAYS`). The browser
  gets an `httpOnly; SameSite=Lax` cookie (`Path=/api`); API/Electron
  clients can use `Authorization: Bearer <token>` (returned by
  login/register). Settings → Account lists your sessions, can sign
  out other sessions, and changing your password (current password
  required) revokes every other session. Logout revokes immediately.

## Password reset

- **Recovery code** (always available): shown once at registration
  (`XXXX-XXXX-XXXX-XXXX`), stored hashed. Resetting with it rotates
  it — the new code is shown once, the old one never works again —
  and revokes all sessions.
- **Email link** (only when SMTP is configured via `EMAIL_USER` /
  `EMAIL_PASS`): single-use token, 1-hour expiry, sent to the
  account's own address. The request endpoint answers identically
  whether or not the account exists. When email is not configured,
  the UI says so honestly and points at the recovery code.
- Local-only limit: there is no admin/support reset. If you lose the
  password **and** the recovery code **and** email is not configured,
  the account cannot be recovered through the app (your data files
  remain on disk under `backend/data/`).

## Hardening

- Security headers on every response (nosniff, frame DENY,
  no-referrer, `default-src 'none'` CSP for the JSON API,
  Permissions-Policy, no-store; HSTS when behind HTTPS). Set manually
  in `middleware/security.js` — helmet-equivalent for an API, no new
  dependency to install on the Mac.
- Rate limits (in-memory, per IP): auth entry points 60/15 min,
  general API 600/min, agent execute keeps its per-user 10/min +
  5-active limits. Honest `429` + `Retry-After`.
- CSRF: cookie-authenticated mutations must carry the
  `X-MyPersonalAI-Client: web` header (a cross-site page cannot set
  custom headers without a CORS preflight the allow-list refuses),
  on top of `SameSite=Lax`. Bearer requests are exempt (not ambient).
- CORS allow-list unchanged (exact origins, never `*`), now with
  credentials for the session cookie. Loopback bind unchanged.
- JSON body limit 1 MB (`JSON_BODY_LIMIT`); audio upload keeps its
  25 MB multer cap.
- Error handler: clients see deliberate guidance (4xx / `expose`
  errors) or a generic message — upstream/internal messages (Groq,
  Supabase, file paths) are logged server-side only. Streaming chat
  errors use the provider's safe description.
- Input validation on auth endpoints (email shape/length, password
  length bounds, name cap).

## Secrets at rest

`backend/src/services/secretStore.js` is the vetted AES-256-GCM
helper future integration tokens (email/calendar/social) must use.
Key from `APP_SECRET` in `backend/.env` (SHA-256-derived) or a
generated `backend/data/.secret-key` (0600, gitignored). Tampering
or a wrong key makes `decrypt()` throw — never garbled plaintext.
Nothing stores tokens through it yet.

## Permission classification

`backend/src/services/permissions.js` is the single registry
classifying every agent tool/action as **read-only** or
**consequential** (send/publish/submit/buy/delete/change settings).
The tool registry derives `readOnly`/`needsApproval` from it,
`runTool` refuses consequential tools without `approved: true`, the
planner's sensitivity classifier lives there (moved verbatim), a plan
containing a consequential tool forces approval, and the executor
pauses before the first consequential step. Unknown tools/actions
classify as consequential (fail closed). The model is never the
approval authority; approval stays bound to the exact
action/recipient/content shown on the card.

## Configuration (`backend/.env`)

```ini
# Optional: encryption key material for stored integration secrets.
# Without it, a key file is generated at backend/data/.secret-key.
# APP_SECRET=<long random string>
# Optional: session lifetime in days (default 30).
# SESSION_TTL_DAYS=30
# Set to 1 only if the backend is ever served over HTTPS.
# COOKIE_SECURE=1
# Optional: data directory override (tests/probes).
# APP_DATA_DIR=/path/to/data
```

## Still to verify on the Mac

1. Pull, restart backend + frontend, register the first account —
   confirm existing chats/memories appear, WhatsApp still connected,
   recovery code saved.
2. Log out/in, wrong-password message, session survives a backend
   restart, voice + text + agent + memory flows unchanged.
3. Register a second account — confirm it sees none of the first
   account's chats/memories/tasks and WhatsApp/email show the
   primary-account message.
4. Electron shell login (file:// origin + cookie) — if the cookie
   does not stick there, the Bearer token path is the fallback to
   wire into the desktop shell.
