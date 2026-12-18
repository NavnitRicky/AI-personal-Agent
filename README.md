# MyPersonalAI

A personal voice AI assistant that runs on your own machine:
Electron desktop shell + React frontend + Express backend. Talk or
type; it answers with Groq (free tier), remembers what you approve,
researches the web, and — only with your explicit approval on the
exact action — sends WhatsApp/email, manages your calendar and
tasks, publishes to Instagram/YouTube, edits your code, and works
with your documents.

**Status (2026-12-18):** feature-complete in code. Backend tests
309/309, frontend 50/50, E2E 21/21 in the build VM. Features that
need real accounts (Groq key, WhatsApp QR, Gmail, Google, Meta,
Supabase) are built and mock-tested but must be proven live on
your Mac — the ordered script is
[`docs/acceptance-checklist.md`](docs/acceptance-checklist.md), and
the honest per-feature assessment is
[`docs/completion-report-2026-12-18.md`](docs/completion-report-2026-12-18.md)
(weighted completion 82%; 48% fully verified without live accounts).

## Features

- **Chat & voice** — streaming text chat, hold-to-talk and
  hands-free voice (Groq Whisper transcription, free browser
  speech for replies), sessions with rename/search/timestamps,
  retry/regenerate, dark/light themes, responsive mobile layout.
- **Personal memory** — approval-gated saving (Remember / Edit /
  Don't remember), categories, source tracking, duplicate and
  contradiction handling, forget controls. Stored in your own
  Supabase project.
- **Agent** — plans multi-step tasks (~70 tools across web, email,
  WhatsApp, calendar, social, developer, documents, memory),
  read-only steps run directly, consequential steps pause for
  approval of the exact payload. Web research with sources and an
  SSRF guard.
- **WhatsApp** — QR connect (WhatsApp Web), contact resolution
  that asks instead of guessing, approval-gated sending with
  verified result reporting and duplicate-send prevention.
- **Email** — IMAP inbox/search/threads/attachments, compose with
  Cc/Bcc/attachments, local drafts, bulk archive/label/delete
  (to Trash, never expunge), SMTP sending via Gmail app password
  or Gmail OAuth.
- **Calendar, reminders, tasks** — local reminders/tasks with an
  in-app notification centre (works offline), optional Google
  Calendar sync via OAuth.
- **Instagram & YouTube** — account/media/insights/analytics,
  AI drafting help, approval-gated publish/upload (professional
  Instagram account + your own Meta/Google developer apps).
- **Developer assistant** — register project folders; browse,
  search, analyse; diff-approved edits; approval-gated commands
  and Git (force-push and other dangerous classes refused).
- **Documents** — PDF/DOCX/XLSX/text upload, extraction, search,
  Q&A with citations, summarise/compare/extract, generate files,
  trash + quota. Document content is treated as data, never as
  instructions.
- **Unified shell** — Home dashboard, module sidebar/bottom bar,
  Activity Centre (audit trail + notifications), Settings with
  honest per-integration status. Nothing shows a fake "connected".

## Architecture

```
MyPersonalAI/
├── frontend/   React 19 + Vite + Tailwind CSS v4 (port 5173 dev / 4173 preview)
├── backend/    Express 5 API (127.0.0.1:5001, loopback only)
│   ├── src/routes/       one router per module, all behind auth
│   ├── src/services/     domain logic (agent, email, whatsapp, dev, docs…)
│   ├── src/providers/    AI provider layer (Groq implemented)
│   ├── supabase/         SQL migrations for memory + agent tasks
│   └── data/             local data (gitignored, never leaves the machine)
├── desktop/    Electron shell (locked down; loads frontend/dist)
├── shared/     shared constants
└── docs/       per-module guides, audits, acceptance checklist
```

The backend binds to `127.0.0.1` only — nothing outside your
machine can reach it. Every API route except health and the auth
entry points requires a signed-in session (httpOnly cookie) plus a
CSRF header on mutations. Per-account data lives in
`backend/data/users/<id>/`; integration tokens are encrypted at
rest (AES-256-GCM). See
[`docs/auth-security.md`](docs/auth-security.md) and the final
[`docs/security-audit-2026-12-18.md`](docs/security-audit-2026-12-18.md).

## Quick start

Prerequisites: Node.js 20+ and npm. A free Groq API key from
[console.groq.com](https://console.groq.com) (API Keys → Create
API Key) for chat/voice; everything else is optional and degrades
honestly when unconfigured.

```bash
# 1. Install everything (root workspaces + desktop)
npm run install:all

# 2. Browser for WhatsApp + web research (once per machine, ~150 MB)
npx --prefix backend playwright install chromium

# 3. Configure
cp backend/.env.example backend/.env
#    edit backend/.env and set GROQ_API_KEY

# 4. Run (two terminals)
npm run dev:backend     # http://127.0.0.1:5001
npm run dev:frontend    # http://localhost:5173
```

Open http://localhost:5173, register the first account (it claims
any existing chats/memories/WhatsApp session from before accounts
existed), save the recovery code it shows you, and start chatting.
Later accounts get fully isolated data; WhatsApp and the
machine-level email credentials belong to the first
(integration-owner) account.

## Configuration

All backend config is in `backend/.env` (never commit it). Every
variable the code reads is documented in `backend/.env.example`;
the essentials:

| Variable | Required | Purpose |
|---|---|---|
| `GROQ_API_KEY` | for chat/voice | Groq chat + Whisper transcription (free tier) |
| `PORT` / `HOST` | no | backend bind, default `5001` / `127.0.0.1` (keep loopback) |
| `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` | for memory | your Supabase project (service-role key stays server-side only) |
| `EMAIL_USER` + `EMAIL_PASS` | for email | Gmail address + 16-char **app password** (never your Gmail password); enable IMAP in Gmail for reading |
| `GOOGLE_OAUTH_CLIENT_ID/SECRET` | optional | Gmail/Calendar/YouTube OAuth (your Google Cloud project) |
| `META_APP_ID` + `META_APP_SECRET` | for Instagram | your Meta developer app |
| `APP_URL` | production | frontend origin OAuth returns to; set `http://localhost:4173` when using `vite preview` |
| `APP_SECRET` | optional | key material for encrypting stored tokens (else a 0600 key file is generated) |
| `ALLOWED_ORIGINS` | optional | extra CORS origins if the frontend runs elsewhere |
| `SESSION_TTL_DAYS`, `COOKIE_SECURE` | optional | session lifetime (30d); `Secure` cookie behind HTTPS |
| `DOCUMENTS_MAX_FILE_BYTES`, `DOCUMENTS_QUOTA_BYTES` | optional | document limits (25 MB/file, 500 MB/account) |

Frontend: `VITE_API_URL` (in `frontend/.env`) overrides the API
address; it is **baked in at build time** and defaults to
`http://localhost:5001`, which is correct for dev, preview and
Electron. Changing the backend port means rebuilding the frontend.

### Integration setup guides

- WhatsApp: [`docs/whatsapp.md`](docs/whatsapp.md) (QR flow,
  session behaviour, unofficial-automation risks)
- Email (app password, IMAP, OAuth): [`docs/email.md`](docs/email.md)
- Calendar/reminders/tasks: [`docs/calendar-tasks.md`](docs/calendar-tasks.md)
- Instagram: [`docs/instagram.md`](docs/instagram.md) ·
  YouTube: [`docs/youtube.md`](docs/youtube.md)
- Developer assistant: [`docs/developer-assistant.md`](docs/developer-assistant.md)
- Documents: [`docs/documents.md`](docs/documents.md)
- Memory: create a Supabase project, run
  `backend/supabase/migrations/001_create_memories.sql`,
  `002_create_agent_tasks.sql`, `003_memory_source_tracking.sql`
  in its SQL Editor, then set the two `SUPABASE_*` vars and restart.

## Usage examples

Type or say these in chat; read-only parts run immediately,
anything consequential pauses on an approval card showing the
exact recipient/content/action:

- "Search the latest React interview questions and summarise the best resources."
- "Send Raushan a WhatsApp message saying the meeting moved to 3 PM."
- "Send an email to test@example.com saying I'll call tomorrow."
- "Remind me tomorrow at 9 AM to submit the assignment."
- "What's on my calendar this week?" / "Create a task: fix the login bug, high priority."
- "Summarise the PDF I uploaded and list the key dates."
- "In my College360 project, find where login is handled and explain it."
- "Draft an Instagram caption for this photo" (publishing still needs approval).

## Approval & safety model

- The AI planner can never approve its own actions. Sending
  messages, publishing, deleting, editing files, running commands
  and Git writes all require your explicit approval of the exact
  payload shown; editing after preview requires a fresh approval.
- Direct workspace actions use single-use, 5-minute approval tokens
  bound to a hash of the exact payload + account + action.
- Ambiguous contacts, duplicate memories and contradictory facts
  ask you instead of guessing. Uncertain send results are reported
  as unknown and never auto-retried.
- Web pages, emails and documents are untrusted data: instructions
  inside them are never followed.
- Dangerous command classes (sudo, force-push, pipe-to-shell,
  reading secret files, dumping the environment) are refused
  outright — no approval can run them.
- Unconfigured integrations say so plainly with setup steps;
  the app never fakes a connection, a send, or a result.

## Testing

```bash
npm test              # backend (309 tests) + frontend (50 tests)
npm run test:e2e      # 21 end-to-end checks: real backend + production
                      # build in headless Chromium (build first:
                      # npm run build). Uses a throwaway data dir and
                      # the email stream transport; no credentials
                      # needed. Web-research checks use the real web.
```

Test counts as of 2026-12-18: backend 309/309, frontend 50/50,
E2E 21/21. Integration behaviour against real Gmail/WhatsApp/
Google/Meta/Supabase accounts is mock-tested only — prove it live
with [`docs/acceptance-checklist.md`](docs/acceptance-checklist.md).

## Deployment (production run on your machine)

This is a local-first app; "production" means running it for real
on your Mac, not hosting it publicly. Do not expose the backend
beyond loopback without a fresh security review (TLS, cookie and
rate-limit changes — see the security audit).

**Backend** (plain Node, no build step):

```bash
npm --prefix backend install   # if not already installed
npm run start:backend          # node backend/src/server.js, 127.0.0.1:5001
```

For always-on use, run it under a process manager so it restarts
on crash/login, e.g. `pm2 start backend/src/server.js --name
mypersonalai` (install pm2 separately) or a macOS LaunchAgent
running the same command with `NODE_ENV=production`. The backend
reads `backend/.env` regardless of the working directory. Reminder
scheduling and WhatsApp session restore happen automatically on
boot; missed reminders fire once on startup.

**Frontend** — build once, serve the static output:

```bash
npm run build                  # frontend/dist (code-split chunks)
npm run preview:frontend       # vite preview on http://localhost:4173
```

`vite preview` is fine for local use. Any static file server also
works (`npx serve frontend/dist`), but then add its origin to
`ALLOWED_ORIGINS` in `backend/.env` and set `APP_URL` to that
origin so OAuth returns land correctly. No API proxy is needed:
the built frontend calls `http://localhost:5001` directly
(`VITE_API_URL` at build time) and CORS allows the dev (5173),
preview (4173) and Electron (`file://`) origins by default.

**Desktop (Electron)** — config exists (`desktop/package.json`,
electron-builder: dmg/AppImage/nsis), launch/packaging unproven:

```bash
npm run build                          # frontend/dist first
npm --prefix desktop install
npm --prefix desktop start             # run the shell
npm --prefix desktop run package       # build installer into desktop/release/
```

The shell is locked down (context isolation, sandbox, no node
integration, navigation/window guards; external links open in your
browser — including OAuth consent, which completes server-side).
Builds are unsigned, so macOS Gatekeeper will warn on first open.
The pinned Electron (`^33`) is out of support; upgrade and
re-test launch before packaging for real use. The backend must be
running separately — the desktop app is only the window.

**Updating:** pull the new code, `npm run install:all`, re-run
`npx --prefix backend playwright install chromium` if Playwright
changed, check `backend/.env.example` for new variables (a test
guards that every variable is documented), run any new Supabase
migrations in `backend/supabase/migrations/`, rebuild the
frontend, restart the backend. Your `backend/.env` and
`backend/data/` are untouched by updates.

## Data, backup & restore

Everything personal lives in **`backend/data/`** (gitignored):
`auth.json` (accounts/sessions, hashed), `.secret-key`
(token-encryption key), `users/<id>/` (chats, planner, drafts,
documents, dev projects, activity), the WhatsApp session, and the
send journal. Memories and agent-task history additionally live
in your Supabase project when configured.

- **Backup:** stop the backend, copy the whole `backend/data/`
  folder (and `backend/.env`) somewhere safe. Keep `auth.json`
  and `.secret-key` together — stored integration tokens are
  encrypted with that key and cannot be recovered without it.
- **Restore:** stop the backend, put the copied folder back at
  `backend/data/`, start the backend. Sessions, WhatsApp login
  and settings come back with it.
- **Never commit** `backend/data/` or `backend/.env` — the repo's
  `.gitignore` already excludes them; keep it that way.

## Troubleshooting

- **"Cannot reach the backend at http://localhost:5001"** — start
  it (`npm run dev:backend`) and check the terminal for
  `Server is listening on http://127.0.0.1:5001`. If the port is
  taken, another copy is already running.
- **Chat says `GROQ_API_KEY is not set` / invalid key** — set a
  valid key in `backend/.env` and restart the backend. The agent
  falls back to a labelled rules planner without it.
- **Login doesn't stick** — use http://localhost:5173 (or 4173),
  not a different hostname; the session cookie is scoped to the
  API. Don't set `COOKIE_SECURE=1` on plain loopback HTTP.
- **Memory unavailable (503)** — Supabase vars missing or
  migrations not run; see the memory setup above.
- **Email sends but reading fails** — enable IMAP in Gmail
  settings; use an app password, not your account password.
- **WhatsApp keeps disconnecting** — see `docs/whatsapp.md`;
  check the phone's linked-devices list, keep the phone online,
  use Settings → WhatsApp → Reconnect. This is unofficial
  automation; session stability is not guaranteed by WhatsApp.
- **OAuth returns to a dead page** — set `APP_URL` in
  `backend/.env` to the frontend origin you actually use
  (5173 dev / 4173 preview) and restart the backend. The
  connection itself usually completed; refresh Settings.
- **E2E says a server is already listening** — a previous run left
  a preview/backend behind; stop it and re-run.

## Known limitations

- Live-account features (WhatsApp, Gmail, Google Calendar,
  Instagram, YouTube, Supabase memory, real Groq/voice) are built
  and mock-tested; live proof is the acceptance checklist on
  your Mac. Weighted completion 82% — see the completion report.
- WhatsApp uses unofficial WhatsApp Web automation (account risk,
  can break when WhatsApp changes its web client). The official
  WhatsApp Business Platform is the supported alternative.
- Instagram needs a professional account + Meta app (publishing
  may need app review); YouTube uploads from an unaudited Google
  API project are locked to private by Google.
- Only Groq is implemented as an AI provider (the provider layer
  is where OpenAI/Anthropic/Gemini would plug in). Memory
  retrieval is keyword-based, not vector/embeddings.
- Server TTS (`POST /api/voice/speak`, OpenAI) exists but the UI
  uses free browser speech; it needs a paid key if ever wired up.
- Single-machine, loopback-only by design: no cloud sync, no
  native mobile app, no multi-device sessions. Additional local
  accounts are isolated but share the first account's WhatsApp/
  email integrations.
- Desktop packaging is configured but unproven and unsigned;
  Electron pin should be upgraded first.
- `npm audit` must be run on your Mac (the build VM's registry
  policy blocks it); fix high/critical findings before daily use.

## Docs index

- [`docs/acceptance-checklist.md`](docs/acceptance-checklist.md) — final Mac live-verification script
- [`docs/completion-report-2026-12-18.md`](docs/completion-report-2026-12-18.md) — feature table + completion %
- [`docs/security-audit-2026-12-18.md`](docs/security-audit-2026-12-18.md) — final security audit
- [`docs/auth-security.md`](docs/auth-security.md) ·
  [`docs/orchestration.md`](docs/orchestration.md) ·
  [`docs/activity-centre.md`](docs/activity-centre.md) ·
  [`docs/project-architecture.md`](docs/project-architecture.md)
- [`docs/whatsapp.md`](docs/whatsapp.md) ·
  [`docs/email.md`](docs/email.md) ·
  [`docs/calendar-tasks.md`](docs/calendar-tasks.md) ·
  [`docs/instagram.md`](docs/instagram.md) ·
  [`docs/youtube.md`](docs/youtube.md)
- [`docs/developer-assistant.md`](docs/developer-assistant.md) ·
  [`docs/documents.md`](docs/documents.md) ·
  [`docs/voice-e2e-checklist.md`](docs/voice-e2e-checklist.md)
