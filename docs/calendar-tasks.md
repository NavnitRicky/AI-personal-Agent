# Calendar, Reminders & Tasks (Phase 4)

Local reminders and tasks work fully without Google. Google
Calendar is OAuth-ready code with honest states: until you supply
your own Google Cloud credentials it reports **not configured**;
until you consent it reports **not connected**. Nothing fakes a
connection or an event.

## What exists

- **Local reminders** — CRUD, date/time, recurrence (daily /
  weekly / monthly / custom weekdays, with interval and optional
  end date), complete, snooze, upcoming list, overdue highlight.
  A backend scheduler tick (30 s, `REMINDER_TICK_MS`) fires due
  reminders into the in-app notification centre (+ browser
  Notification API where you grant permission). The fired marker
  is persisted *before* the notification is written, so a restart
  can never duplicate-fire an occurrence; occurrences missed while
  the backend was off fire once, collapsed, with the missed count
  noted. Snoozing a recurring reminder shifts that occurrence (and
  therefore the time-of-day of later occurrences).
- **Local tasks** — CRUD, priority (low/medium/high/urgent),
  deadlines, descriptions, categories, status
  (todo/in-progress/done) + progress %, overdue detection,
  filtering (status/category/priority/search/overdue) and sorting
  (deadline/priority/newest/title).
- **Google Calendar** — connect/disconnect, list calendars, read
  upcoming events (daily/tomorrow/weekly agenda), search, event
  details, create/update/reschedule/cancel, conflict detection
  before create/update, recurring events via RRULE
  (`RRULE:FREQ=DAILY|WEEKLY|MONTHLY|YEARLY`, `BYDAY`, `INTERVAL`,
  `COUNT`, `UNTIL`), attendees, location, description, all-day
  events. Plain `fetch` against Calendar API v3 — no new
  dependency. Tokens are AES-256-GCM encrypted per account via
  `secretStore` (`backend/data/users/<id>/calendar-oauth.enc`,
  mode 0600), never logged, never returned by any API.
  Calendar is **per-account** (each account connects its own
  Google account), unlike email's primary-account model.
- **Natural language** (chat/agent, deterministic parser — the
  model never interprets dates):
  - “Remind me tomorrow at 10 AM to study DBMS”
  - “Schedule a meeting on Monday at 3 PM” / “…with Priya … for 30 minutes”
  - “What do I have to do today?” · “Show my pending tasks”
  - “Move my meeting to Friday” (keeps the event's time of day) /
    “Move my dentist appointment to Monday at 11 AM”
  - “Cancel my dentist appointment” · “Add a task: … by tomorrow”
  - “Mark the DBMS assignment task as done”
- **Activity log** — generic per-account record
  (`action, timestamp, status, details, error, source`, capped at
  500) for the future activity centre: reminder fired/completed/
  created, task created/completed, calendar
  created/updated/cancelled/connected/disconnected.

## Approval rules (the coherent choice)

- Reads (list/search/agenda) are read-only tools; they run freely.
- **Every agent-initiated mutation** — calendar create/update/
  cancel, reminder/task create/update/complete/delete — is
  classified **consequential** in the central permissions registry
  and pauses on an approval card showing the exact bound details
  (event + conflicts, reminder, or task). The planner never
  self-approves; a model-proposed calendar/reminder/task mutation
  is rejected by plan repair (only the deterministic NL parser
  builds them). Move/cancel/complete first search read-only and
  bind exactly one existing item: zero or multiple matches fail
  with a clarification, never a guess.
- **Direct UI** reminder/task forms are your own explicit action
  and save directly. **Google Calendar changes from the UI always**
  go through a preview modal (exact event + conflict warning) and
  a bound single-use approval token — editing after preview
  invalidates it.
- Approving twice cannot duplicate: the recorded result completes
  the task again without re-running.

## Timezone behaviour

- Default **Asia/Kolkata**, configurable per account in
  Settings → Calendar (stored in `users/<id>/settings.json`).
- All instants stored as UTC ISO; wall-clock arithmetic uses
  Node's built-in IANA tz database (`Intl`), so recurrence keeps
  the local time across DST. Monthly recurrence anchors the
  day-of-month (Jan 31 → Feb 28 → Mar 31).
- Weekday convention: “on Monday” = the coming Monday. If today
  *is* Monday it is ambiguous and the assistant asks (today or
  next Monday?). “next Monday” on a Monday = +7 days; on other
  days it means the coming Monday.
- Ambiguity is clarified, never guessed: “at 10” (AM or PM?),
  “5/6” (day/month or month/day?), a time already past today, or
  a missing time for a reminder/event. Task deadlines given as a
  bare date mean end of that local day.
- The browser's own timezone is only used to render
  `datetime-local` form inputs; display formatting uses the
  account timezone.

## Google setup (exact steps, on your Mac)

You need your own Google Cloud project — the same one as Gmail
OAuth if you already made it.

1. Go to <https://console.cloud.google.com/> and create (or pick)
   a project, e.g. `MyPersonalAI`.
2. **APIs & Services → Library**: enable **Google Calendar API**
   (and Gmail API too if you want Gmail OAuth).
3. **APIs & Services → OAuth consent screen**: External, app name
   `MyPersonalAI`, your email as support/developer contact. Add
   scopes: `.../auth/calendar.events`, `.../auth/calendar.readonly`,
   `openid`, `email`. Add your own Google account as a **test
   user** (while the app is in Testing, only test users can
   consent — that is fine for personal use; refresh tokens for
   test users expire after 7 days in Testing mode, so either
   reconnect weekly or publish the consent screen to Production).
4. **APIs & Services → Credentials → Create credentials → OAuth
   client ID → Web application**. Authorised redirect URIs — add
   both:
   - `http://localhost:5001/api/calendar/oauth/callback`
   - `http://localhost:5001/api/email/oauth/callback` (for Gmail OAuth)
5. Copy the client ID + secret into `backend/.env`:
   ```
   GOOGLE_OAUTH_CLIENT_ID=xxxx.apps.googleusercontent.com
   GOOGLE_OAUTH_CLIENT_SECRET=xxxx
   # optional, only if your backend is not on localhost:5001
   # GOOGLE_CALENDAR_OAUTH_REDIRECT_URI=http://localhost:5001/api/calendar/oauth/callback
   ```
   Never paste the secret into chat or the frontend.
6. Restart the backend (`npm run dev:backend`).
7. In the app: **Settings → Calendar, reminders & tasks → Connect
   Google Calendar**, consent with the test-user account. You
   return to the app with “Google Calendar connected”.
8. Live-test: open **Calendar & Tasks** (sidebar) → today's real
   events should list; create an event (preview → approve), check
   it in Google Calendar; ask in chat “Schedule a meeting tomorrow
   at 3 PM”, approve the card, verify; “Move my meeting to
   Friday”, approve, verify; cancel it the same way. Disconnect
   in Settings and confirm the status returns to not-connected.

## Architecture

| Piece | File |
|---|---|
| Timezone math (Intl, no deps) | `backend/src/services/dateTime.js` |
| NL parser (dates, ambiguity, intents) | `backend/src/services/nlPlanner.js` |
| Reminders + recurrence + tick | `backend/src/services/reminders.js` |
| Scheduler interval | `backend/src/services/reminderScheduler.js` |
| Tasks | `backend/src/services/tasks.js` |
| Notifications / activity / settings | `notifications.js`, `activityLog.js`, `userSettings.js` |
| Google OAuth (mirrors Gmail pattern) | `backend/src/services/googleCalendarOAuth.js` |
| Calendar API client + conflicts | `backend/src/services/googleCalendar.js` |
| Routes | `routes/calendarRoutes.js`, `routes/plannerRoutes.js` |
| Agent tools / planner / executor binding | `agentTools.js`, `agentPlanner.js`, `agentExecutor.js` |
| UI | `frontend/src/components/PlannerWorkspace.jsx`, `CalendarSettings.jsx` |

Storage: per-account atomic JSON (0600) under
`backend/data/users/<id>/` — `reminders.json`, `tasks.json`,
`notifications.json`, `activity.json`, `settings.json`,
`calendar-oauth.enc`. No new dependencies were added (backend or
frontend).

## Limitations (honest)

- Live Google behaviour is **not proven from the VM** — the API
  client and OAuth flow are unit/mocked-tested; real consent +
  event CRUD must be verified on your Mac with the steps above.
- Recurring-event *instance* editing (one occurrence of a series)
  is not special-cased: editing a recurring event edits the series
  payload Google returns for that event id.
- Reminder notifications need the backend running; the browser
  Notification additionally needs the app open and permission
  granted. There is no push/email delivery.
- NL parsing covers the documented phrasings deterministically;
  unusual phrasings fall back to normal chat rather than guessing.
