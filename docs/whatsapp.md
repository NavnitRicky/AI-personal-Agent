# WhatsApp messaging (Stage 4 agent)

The agent can send a real WhatsApp message — but only after you approve the exact draft, recipient and number on the approval card. Sending is an **additional** feature: everything from Stages 1–4 (chat, voice, memory, research, drafts) works exactly as before, and a message instruction that used to stop at a draft now continues to a real send once you approve it.

## How it works

1. **Command** — say or type, for example:
   - "Send Raushan a WhatsApp message saying Hi"
   - "Tell Rahul I will call him tomorrow"
   - "Message Piyush that I have completed the project"
2. **Plan** — the planner routes it to two steps: `prepare_message` (draft the message) and then `send_whatsapp` (send it). The send step never runs on its own.
3. **Draft + contact check** — the agent drafts the message, then looks the contact up on WhatsApp Web so the card can show their number. If the name matches nobody, or more than one person, the card says so and nothing is sent.
4. **Approval** — the card shows the platform (WhatsApp), the recipient, their number, and the complete message, with **Approve and Send**, **Edit** and **Cancel**. Editing the recipient or message updates the task and re-checks the contact — approving afterwards approves the edited version, never the pre-edit one. Cancelling ends the task; nothing is sent.
5. **Send** — on approval the backend sends the message through WhatsApp Web and checks that it appeared in the chat. The task then shows **Sent via WhatsApp to … (number) at …**, and the send is listed in Settings → Agent tasks.
6. **Status** — the result is `sent`, `failed`, or `uncertain`. `uncertain` means the message was entered but its delivery could not be confirmed — the task fails honestly and tells you to check WhatsApp before retrying, so you never send twice by accident. An approved task can never send twice: the send outcome is recorded on the task, and approving or retrying again completes with the recorded result instead of resending.

## Setup (first time, on your Mac)

1. Start the backend and frontend as usual (`npm run dev` in `backend/`, `npm run dev` in `frontend/` — or the desktop app).
2. Open **Settings → WhatsApp** and click **Connect WhatsApp**.
3. A QR code appears. On your phone, open WhatsApp → **Settings → Linked Devices → Link a Device**, and point the phone at the code.
4. The panel flips to **Connected** (and shows the linked number). The session is saved on your own machine in `backend/data/whatsapp-state.json` and survives restarts — you only scan again after Disconnect, or if the phone's WhatsApp session expires.
5. Try a real send: "Send Raushan a WhatsApp message saying Hi". Check the card shows Raushan's number, approve it, and confirm the message arrives on the other phone.
6. If the contact is ambiguous, the card lists the matches — use **Edit** to enter the exact name or phone number, then approve the edited version.

To disconnect, use **Disconnect** in the same panel. That forgets the session on this machine (and also unlinks the browser session from the phone's Linked Devices list — check there if the phone still shows it).

**Staying connected — the auto-disconnect fix.** The backend runs under nodemon (`npm run dev`), which used to watch `backend/data/` — and the app rewrites `backend/data/whatsapp-state.json` on every connected status poll plus `backend/data/history.json` on every chat message. Each write restarted the backend and destroyed the in-memory WhatsApp session, so the connection dropped seconds after the QR scan. Two changes fix it: `backend/nodemon.json` now watches only `src/` and ignores `data/`, and the session file is rewritten at most once a minute instead of on every 3-second poll. Leave `npm run dev` running; a code change still restarts the backend, and the saved session restores on the next status check without a new QR scan.

**Finding a contact — robust search.** The lookup waits for WhatsApp Web to finish loading (up to 15s) instead of judging one instant, finds the search box by its accessibility role/label first (`textbox` named "Search") with CSS selectors only as fallbacks, waits for results to appear, and verifies the open conversation's header matches the intended contact before any send — a definite mismatch fails instead of messaging the wrong person. If the search box cannot be found at all, the failure saves a screenshot plus a page summary under `backend/data/whatsapp-diagnostics/` and reports the actual WhatsApp state, so it never claims the contact is missing when the search never ran.

**Selecting the right contact — no guessing on partial matches.** A query only auto-resolves on a strong match (exact name, first name, or the name starting with the query). A substring such as "Nav" inside "Abhinav Bhaiya Prayagraj 4th Year" is only a *possible* match: the task pauses, shows the full name, and waits for you to confirm it by editing the recipient to the exact name. The conversation is opened with a real click on the matched result row, never on a header control. The header check skips the "Contact info" control (the button that opens the contact-info drawer) and reads the actual name; a wrong conversation fails with a screenshot saved under `backend/data/whatsapp-diagnostics/`.

## What is used

- **WhatsApp Web** through the existing Playwright Chromium — no second browser, no new dependency. The provider lives in `backend/src/services/whatsappService.js` behind a small interface (`getStatus`, `startLogin`, `getQr`, `disconnect`, `resolveContact`, `sendMessage`), so a Business API provider could replace it later without touching the agent, executor or UI.
- **The existing approval system** — `send_whatsapp` is the one non-readOnly tool; the executor pauses before it even if a plan forgot `needsApproval`, and the tool itself refuses to run unless `approved: true` (only the executor passes that, only on the approved path).
- Session state: `backend/data/whatsapp-state.json` (gitignored via the existing `backend/data/` entry — never committed, never logged).

## Honest limitations

- **WhatsApp Web is unofficial automation.** There is no official WhatsApp API for a personal account; this drives the web client the way a browser would. WhatsApp can change the page at any time (selectors break) and, if the account is used for spam or bulk messaging, can restrict or ban it. Use it for your own occasional messages, exactly as you would type them yourself — never for bulk or automated outreach.
- **Your phone must stay online.** WhatsApp Web mirrors the phone: if the phone is off, offline, or WhatsApp is killed, sends fail and the status flips back to disconnected. The task then fails with a clear reason instead of pretending it sent.
- **Numbers are read from WhatsApp itself.** If a chat's number cannot be read (for example a contact saved without a visible number), the send is reported `uncertain` rather than guessed.
- **One browser, one session.** The WhatsApp page shares the backend's single Playwright browser with agent research browsing (separate context/page, so research is unaffected), but a send and a research browse never run at the same moment — operations are serialised.
- **Not tested live in this VM** (no real WhatsApp account, no QR scan possible here): the real QR login, real contact lookup and a real send. Those are the manual Mac steps above. What *is* tested: contact matching/ambiguity, phone validation, draft/edit/approval transitions, duplicate-send prevention, validation failures, and the full approval→send flow against a mocked provider (`backend/tests/whatsapp.test.js`).

## Phase 2 hardening (2026-12-18)

- **Connection state machine** (`backend/src/services/whatsappConnection.js`):
  statuses are now `disconnected`, `awaiting_qr`, `connected`,
  `reconnecting`, `session_expired`, `unknown`. "Connected" is only
  reported while the last positive verification is fresh (45s) — a
  stale Connected degrades to `unknown` instead of lying.
- **Auto-reconnect:** when a previously connected session drops, the
  backend reloads WhatsApp Web up to 5 times with backoff
  (1s/2s/5s/10s/30s), then stops and says so. Settings → WhatsApp
  shows the attempt count and next retry, and **Reconnect** resets
  the budget manually (`POST /api/whatsapp/reconnect`).
- **Session expiry:** if WhatsApp shows a QR again after a linked
  session, the status is `session_expired` with re-scan guidance —
  never a fake Connected, and sends fail with that explanation.
- **Send history:** every approved send outcome (sent/failed/
  uncertain, recipient, number, message, timestamp) is recorded per
  account in `backend/data/users/<id>/send-history.json` and shown in
  Settings → WhatsApp. Incoming history is **not** read or fabricated
  — the unofficial integration cannot read it reliably.
- **Session encrypted at rest:** the Playwright storage state is now
  AES-256-GCM encrypted (secretStore) in
  `backend/data/whatsapp-state.enc` (0600). A legacy plaintext
  `whatsapp-state.json` is still read for restore; after the first
  successful encrypted save it is renamed to
  `whatsapp-state.json.pre-encryption.bak` (not silently deleted).
  **After verifying reconnect works on your Mac, delete that .bak
  file yourself** — it is a plaintext copy of the old session.
  Disconnect deletes all three files. Note the limit: Playwright
  storage state captures cookies/localStorage, not IndexedDB, so
  restore depends on what WhatsApp Web keeps where — the QR re-scan
  path remains the fallback and is reported honestly.
- **Media sending (image/document) is NOT implemented.** The current
  Playwright selectors cannot attach media and verify the exact file
  landed in the right chat reliably enough for the approval rules
  (card showing the file + verified delivery). Shipping it unverified
  would risk sending the wrong file to the wrong person, so it is a
  documented limitation, not a hidden gap. Text sending is unchanged.

## Audit: unofficial WhatsApp Web vs official Business Platform

**Current approach (kept, not silently replaced):** Playwright drives
WhatsApp Web with your personal account, QR-linked like a browser.

- Reliability: depends on WhatsApp Web markup (selectors drift),
  your phone staying online, and the linked-device session staying
  valid. Hardening above makes failures visible and recoverable, but
  cannot make it official-grade.
- Session security: encrypted at rest now (above); the session is
  still a full linked-device credential on this machine — anyone
  with the decrypted state + key file could impersonate the linked
  browser. Keep `backend/data/` private; Disconnect revokes it.
- ToS/compliance risk: WhatsApp's terms prohibit unofficial
  automation/bulk messaging. Occasional personal messages you approve
  one by one are the intended use here; bulk/automated outreach risks
  restriction or a ban of your personal number. This app never sends
  without per-message approval, which limits volume but does not
  make the method official.

**Official alternative — WhatsApp Business Platform (Cloud API):**

- Requirements: a Meta Business Portfolio + WhatsApp Business
  Account, a dedicated phone number (not your personal number in
  normal use; coexistence options exist via some providers), business
  verification for higher limits, a payment method, and either
  Meta's Cloud API directly or a Business Solution Provider (BSP).
  Webhooks must be reachable over HTTPS for delivery/incoming events
  (a local-only backend would need a tunnel or a small hosted relay).
- Cost (India, Meta list rates checked 2026-12-18, per delivered
  message, ex-GST, BSP fees extra): marketing template ≈ ₹0.8631,
  utility/authentication/service ≈ ₹0.115, first 1,000 service
  replies per number/month free. Rates change quarterly — verify on
  Meta's pricing page before budgeting.
- Template rules: outside the 24-hour customer-service window (which
  opens when the user messages you), you may only send pre-approved
  template messages (marketing/utility/authentication) to opted-in
  users. Free-form personal messages like "Hi, how are you?" to a
  friend are not what this API is for — it is a business channel,
  with opt-in, quality ratings, and messaging limits.
- Recommendation: keep the current approval-gated WhatsApp Web
  integration for personal use; adopt the Cloud API only if/when
  MyPersonalAI needs business messaging (notifications to opted-in
  customers of e.g. PadhaiXpress/RapidStack) on a dedicated number.
  The provider seam (`whatsappService.js` interface) is where a
  Cloud API provider would plug in without touching agent/UI.
