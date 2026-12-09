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
