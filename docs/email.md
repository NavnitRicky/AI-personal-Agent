# Email sending (Stage 4)

The agent can send real emails — always after your approval on the task card, never on its own. Email is a second send channel next to WhatsApp, with the same rules: the planner drafts, you approve the exact recipient, subject and body, and the agent sends and reports the result (sent / failed / uncertain, with the provider's message ID when it succeeds).

## How it works

- **Provider:** Nodemailer SMTP, behind `backend/src/services/emailService.js` — the same seam WhatsApp has behind `whatsappService.js`. The agent only sees `sendEmail` / `getStatus`; no email code lives anywhere else except the `send_email` tool registration.
- **Tool:** `send_email` in `backend/src/services/agentTools.js` — not read-only, needs approval, and refuses unless the executor passes `approved: true` on the approved path (the same two guards as `send_whatsapp`).
- **Planning:** "Send an email to nav@example.com saying Hi" plans as draft-then-send (`prepare_message` → `send_email`). A missing address falls back to asking who it is for; the recipient is never invented. A plan that somehow loses its send step falls back to the rules planner instead of approving into "not connected".
- **Approval:** the card shows the address, subject and body. Editing re-validates the address and the account before the edited version can be approved. Approving twice never sends twice — a completed send is recorded and re-used.
- **Status:** Settings → Email shows whether sending is configured and as which account. No credential is ever shown or sent to the frontend.

## Connecting Gmail (app password)

1. In your Google Account, turn on 2-Step Verification (Security → 2-Step Verification).
2. Still under Security, open **App passwords** and create one (app: Mail, device: your computer). Google shows a 16-character code.
3. In `backend/.env` set:
   ```
   EMAIL_USER=you@gmail.com
   EMAIL_PASS=xxxx xxxx xxxx xxxx
   ```
   Use the app password, **never** your actual Gmail password. The app password is revocable and only grants mail access.
4. Optional: `EMAIL_TEST_ADDRESS=you@example.com` — the default recipient for "send a test email to my configured test address".
5. Restart the backend. Settings → Email will show "Connected as you@gmail.com".

Other providers work too: set `EMAIL_HOST` / `EMAIL_PORT` (defaults `smtp.gmail.com:465`) and `EMAIL_FROM` (default: `EMAIL_USER`).

## When email is not connected

Without `EMAIL_USER` / `EMAIL_PASS`, email tasks fail fast with the setup steps instead of pausing on an action that cannot run — and the Settings panel says "Not connected". Nothing is ever claimed sent without a provider message ID.

## Test mode

`EMAIL_TRANSPORT=stream` composes the message and buffers it instead of delivering it. It exists so the full plan → approve → send flow can be exercised locally without credentials or network. It is never the default, and the status endpoint reports it plainly.

## Gmail OAuth (not implemented)

OAuth (a Google Cloud project, consent screen, token storage and refresh) is a possible later upgrade. For this local-only single-user app the app-password SMTP transport is the working path, and the transport is the seam an OAuth sender would replace. If you prefer OAuth, the setup is: create a Google Cloud project, enable the Gmail API, create OAuth desktop credentials, and add a token flow in `emailService.js`.

## Phase 2: complete email (2026-12-18)

Email is now read + compose + manage, not send-only. Open **Email**
in the sidebar for the workspace (inbox, reader, search/filter,
compose, drafts, history); Settings → Email shows connection status.

### Reading (IMAP)

- Dependencies added, justified: **imapflow** (IMAP protocol —
  hand-rolling IMAP is unsafe) and **mailparser** (MIME parsing).
- Same credential as sending: Gmail app password
  (`EMAIL_USER`/`EMAIL_PASS`) or Gmail OAuth (below).
  `EMAIL_IMAP_HOST`/`EMAIL_IMAP_PORT` default `imap.gmail.com:993`.
- **Enable IMAP in Gmail:** Settings → See all settings → Forwarding
  and POP/IMAP → IMAP access: Enable. Without it, reading fails with
  an honest error even though sending works.
- Inbox/folders/labels (Gmail labels are folders), search by
  text/sender/subject/date, unread filter, has-attachment filter
  (applied after fetch — IMAP has no such search key — and labelled
  as such), full message view, attachment download, thread view
  (Gmail thread id when available, else normalised subject),
  summarise selected messages (AI via the provider layer; extractive
  fallback marked degraded when AI is unavailable). Bodies render as
  plain text — sender HTML is never injected.

### Compose / send / drafts

- To/Cc/Bcc lists (validated, deduped, header-injection refused),
  attachments (≤10 files, ≤20 MB total, executable/script types
  refused because Gmail blocks them), AI subject/body drafting
  (template fallback, marked degraded, when AI is unavailable).
- Sending always goes through an approval preview showing the exact
  recipients/subject/body/attachments; the backend requires a bound
  single-use approval token (5-minute expiry) matching that exact
  payload. The agent `send_email` flow keeps its task-card approval
  and now supports Cc/Bcc/attachments on the card (editable).
- Drafts are local per account
  (`backend/data/users/<id>/email-drafts.json`, 0600): save/list/
  edit/delete/send. They intentionally do **not** appear in Gmail's
  Drafts folder (local drafts work before connection and stay
  isolated per account); sending a draft uses the same approval
  preview and deletes the draft only after a verified send.
- Partial server rejection is reported (`rejected` list); if the
  server accepts nobody, the send fails — never claimed sent.

### Management

- Mark read/unread, archive (to All Mail/Archive), move/label
  (move to folder), delete (**move to Trash, never expunge**).
- Single-message actions run on click; **bulk actions and any
  delete require the bound approval preview** (exact list shown).
  The agent equivalents: `read_email`/`search_email`/
  `summarize_email` are read-only tools; `manage_email` is
  consequential — "archive all emails from spam@example.com" pauses
  with the exact found list before anything moves.

### Gmail OAuth (implemented, needs your Google Cloud project)

OAuth code is complete (`gmailOAuth.js`: consent URL, state-bound
callback, refresh, tokens AES-256-GCM encrypted via secretStore at
`backend/data/users/<id>/email-oauth.enc`). Until you supply client
credentials it honestly reports **not configured** and the app
password remains the working path. To enable:

1. Google Cloud Console → create/select a project → enable the
   **Gmail API**.
2. APIs & Services → OAuth consent screen: External, add your Gmail
   as a test user (or publish). Scope used:
   `https://mail.google.com/` (required for IMAP/SMTP XOAUTH2 — the
   narrower gmail.* scopes do not grant IMAP) + `openid`/`email`.
   That is full mailbox access; the consent screen says so.
3. Credentials → Create OAuth client ID → Web application →
   Authorized redirect URI:
   `http://localhost:5001/api/email/oauth/callback`
   (or your `GOOGLE_OAUTH_REDIRECT_URI`).
4. In `backend/.env` set `GOOGLE_OAUTH_CLIENT_ID` and
   `GOOGLE_OAUTH_CLIENT_SECRET` (never in chat/git), restart the
   backend, then Settings → Email → **Connect with Google**.
5. When connected, IMAP + SMTP prefer OAuth; disconnecting removes
   the stored tokens. Revoking in your Google Account also works —
   refresh then fails honestly and asks you to reconnect.

### Account model

Unchanged from Phase 3: the mailbox and sending belong to the
**primary account** (env app password and/or its OAuth grant). Other
accounts see an honest not-available state for mailbox/send/OAuth,
while their own drafts and send history stay isolated per account.
Per-account mailboxes would need per-account credentials — a later
phase, not silently faked here.
