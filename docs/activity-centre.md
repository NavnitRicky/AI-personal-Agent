# Unified shell, dashboard & Activity Centre (Phase 9)

## Shell

One sidebar (desktop) / drawer + bottom bar (mobile) reaches every
module: Home, Chat, Voice, Agent, Memory, WhatsApp, Email,
Calendar & Tasks, Instagram, YouTube, Developer, Documents,
Activity, Settings. The active module is highlighted
(`aria-current`), each integration-backed module carries a status
dot from the backend, and pending approvals / unread notifications
show as badges. Heavy workspaces are code-split (`React.lazy`) and
load on first open with a loading state.

Status dots come from `GET /api/integrations` (authenticated,
per-account), refreshed every minute and on tab focus. States are
honest: `connected`, `local` (on-device store ready),
`not_connected`, `not_configured` (credentials missing),
`degraded` (configured but the last real check failed), and
`unknown` (cannot verify right now — never shown as connected).
WhatsApp status for the shell is a *peek*: it reports the last
verified state without launching a browser; a saved-but-unverified
session reads `unknown` until the WhatsApp panel verifies it.

## Dashboard (Home)

At-a-glance cards from real data only: today's events/reminders/
due tasks (Google events only when actually connected), pending
tasks, unread email count (only when the mailbox is connected and
readable — otherwise the card says why there is no count),
connection states, and recent activity with its real status.
Each card loads independently with its own loading /
error-with-retry / empty state. Quick actions navigate to the real
modules.

## Activity Centre

`Activity` in the shell lists, per account:

- **Pending approvals** — actionable, but only by opening the exact
  approval card (full recipient/content preview) in Chat or the
  Agent module. Nothing is approved from a list row.
- **Upcoming reminders** (overdue flagged).
- **Notifications** — mark read / mark all read, unread count.
- **Activity log** — every recorded action with name, date/time,
  status (`Completed` / `Failed` / `Pending approval` / `Info`),
  details, result and error; filter by type and status, search,
  and paginate with Load more. Failed is always shown as failed.

Backend: `GET /api/activity?limit&offset&status&source&action&search`
returns `{ activity, total, hasMore, limit, offset }`;
`GET /api/notifications?limit&offset&kind&unread=1` likewise.
Entries live in the account's own store (isolation is structural).
Connection changes are recorded for WhatsApp, Gmail OAuth, Google
Calendar, Instagram and YouTube connect/disconnect.

## Settings → Integrations

Every integration (AI provider, WhatsApp, Email, Google Calendar,
Instagram, YouTube, Memory/Supabase, Developer projects, Documents
storage) in one list with real status, account/detail, direct
connect (OAuth consent) / disconnect where the backend supports
it, a jump to the detailed section below, and the setup-guide doc
path (`docs/*.md` in the project folder).

## Accessibility

Keyboard-operable navigation and dialogs: Escape closes, Tab is
trapped in modals/drawers, focus moves in on open and returns to
the opener. Toasts and agent progress are `aria-live`; the agent
progress bar is a real `progressbar`; icon buttons are labelled;
muted-text tokens meet 4.5:1 contrast in both themes;
`prefers-reduced-motion` disables interface animation.
