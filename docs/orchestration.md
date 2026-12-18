# Central AI Orchestration (Phase 8)

One unified layer so chat, voice, and the agent understand intent and
select the correct tool(s) across all domains — WhatsApp, email,
calendar, reminders, tasks, Instagram, YouTube, developer, documents,
web, memory, general — with a single
permission → approval → execution → verification → error-recovery
pipeline, instead of disconnected domain routing.

Code: `backend/src/services/orchestration.js` (router, cross-domain
composition, verification extraction, recovery classification),
`backend/src/services/agentExecutor.js` (pipeline execution, approval
pause/binding, retry/skip, activity log), existing deterministic
domain planners in `agentPlanner.js` / `nlPlanner.js`, permission
registry in `permissions.js`. UI: `AgentPanel.jsx` +
`orchestrationUtils.js`. Voice and text share the one send path in
`Home.jsx`, so voice commands route through the same orchestration.

## Pipeline

```
understand (intent router)
  -> plan (steps from the tool allowlist)
  -> identify permissions (registry classification per step)
  -> execute read-only steps (findings collected)
  -> present findings + exact preview
  -> approval for the consequential step (bound preview)
  -> execute the approved step exactly
  -> verify from the tool result (ids/counts/hashes)
  -> completion status (+ activity log entries throughout)
```

Pipeline states reported to the UI (`task.orchestration.pipelineState`,
also persisted inside the plan so approval-after-restart keeps it):
`understanding`, `planning`, `checking_permissions`,
`executing_read_only`, `awaiting_approval`, `executing_approved`,
`verifying`, `clarification_needed`, `completed`, `failed`,
`cancelled`. The task status machine in `agentTasks.js` is unchanged.

Every task carries `orchestration: { intent: { type, domains, action,
consequential, source }, pipelineState, permissions: [{ tool, domain,
classification, action, needsApproval }], crossDomain, degraded }`.
`source` is `deterministic`, `model-planner`, or `model-assisted`.

## Intent routing order

1. **Ambiguity clarification** — pronoun recipient ("send him…"),
   WhatsApp/email send with no recipient/address, unclear channel
   ("send the report to Rahul"), unclear platform ("post this"),
   memory-write requests (saving stays behind the chat memory card /
   Settings approval; never an agent tool). Clarification runs
   nothing and asks the exact question. Domain planners keep their
   own clarifications (dates/times, files, videos, projects).
2. **Cross-domain composition** (deterministic, see below).
3. **Memory read** — "show my saved memories" → read-only
   `list_memories` tool (account-scoped via server-injected owner id).
4. **Existing planner** (`planTask`): deterministic domain planners
   first (calendar/reminders/tasks, social, dev, documents — exact
   dates/files/commands never left to the model), then the model
   planner for web/messaging/email shapes, with plan repair and the
   rules fallback. Model-proposed mutations for deterministic domains
   are rejected in repair, as before.
5. **Model-assisted intent** — only when step 4 produced a plain chat
   answer AND a provider is configured. The model proposes
   `{domain, action, recipient, message}` only. Deterministic
   validation requires every slot to appear **verbatim** in the
   user's instruction, then re-plans through the deterministic
   planner from a canonical phrasing. Anything else is discarded.
   Only send-shaped proposals are re-planned this way; other domains
   already have deterministic planners that would have claimed the
   request.
6. **Chat answer** — general questions stay chat.

## Safety invariants (preserved, not weakened)

- The **classifier** (`permissions.js`), not the model, is the
  approval authority. The router re-checks: any plan containing a
  consequential tool needs approval, whatever produced it.
- **At most one consequential step per plan, and it is final**
  (enforced in the router and in model-plan repair). This is what
  makes exact approval binding possible for cross-domain plans.
- Consequential steps pause with the **exact bound preview**
  (recipient + number, address + subject + body, event + conflicts,
  media/file hash, diff/command, document content, reminder derived
  from findings). Editing a draft re-resolves and re-binds; approving
  approves the edited version only. The planner never self-approves;
  `runTool` refuses consequential tools without `approved: true`,
  which only the approved executor path passes.
- **No fake success.** Verification is extracted from the tool result
  (sent status + phone/messageId, event id, reminder/task id, media
  id, video id/url, commit hash, document id/size/sha256, affected
  count). Absent proof stays `verified: false` and is reported as
  unconfirmed.
- **Honest degraded states.** Provider unconfigured/failed →
  deterministic planners + labelled fallbacks, shown on the task
  (`orchestration.degraded`, provider warning banner). Integration
  not connected → inline guidance naming the exact setup step
  (e.g. Settings → WhatsApp → scan QR; Settings → Calendar → connect
  Google).
- **Per-account isolation** unchanged: tasks, memories, documents,
  dev projects, social/calendar tokens are account-scoped;
  WhatsApp/email remain primary-account integrations and other
  accounts fail honestly before any approval card.
- **Untrusted content**: only the user's instruction is classified.
  Web/document/email content is data for summarising, never fed back
  into the router or planner as instructions.
- Approval-restart restore, send journal, and duplicate-send
  protection are untouched.

## Cross-domain plans

Read/generate steps first; at most one approval-gated final step,
bound at approval time from the real findings:

- **Research → document**: "Research solar panels in India,
  summarise it and save it as a document" → `web_search` →
  `summarize_results` → `create_document` (exact summary text bound
  on the card; findings shown at approval).
- **Email → reminder**: "Check my email and remind me about anything
  urgent" → `summarize_email` → `create_reminder` proposed from
  urgent items actually found (deterministic keyword scan of
  subjects; due tomorrow 09:00 account timezone, shown exactly).
  If nothing urgent is found, the gated step is **skipped** and the
  findings are reported — no reminder is invented.
- **Document → email**: "Summarise my report document and email it
  to priya@example.com" → `summarise_document` → `send_email` with
  the exact summary as the bound body. Without an explicit address
  the ambiguity rule asks instead.

## Error recovery

- **Transient read-only failure** (timeout/network/429/5xx): retried
  exactly once, marked on the step. Consequential steps are never
  auto-retried.
- **Optional step failure**: skip-and-report (step marked `skipped`,
  error kept, later steps continue).
- **Abort**: honest partial results — completed steps/results stay on
  the task; error message includes inline guidance (exact setup step
  for not-connected integrations).
- **Retry** (`POST /api/agent/tasks/:id/retry`, UI button): runs the
  same instruction as a **new** task — fresh planning, binding, and
  approval; an old approval is never reused. A send whose outcome
  was **uncertain** is refused (409) and the UI disables retry, so a
  possibly-delivered message is never duplicated.
- Edit (draft) and Cancel/Reject remain on the approval card.

## Activity log

Orchestrated actions append per-account entries (`source:
'orchestration'`): `orchestration.planned`,
`orchestration.clarification`, `orchestration.approval_requested`,
`orchestration.executed` (with verification line),
`orchestration.execution_failed`, `orchestration.step_failed`,
`orchestration.step_skipped`. Domain services keep their own entries.

## Frontend

AgentPanel shows: domain chips + pipeline state, plan steps with
per-step status (completed/running/failed/skipped/retried),
permission list (read-only vs approval-required per step), consistent
approval cards across domains, clarification prompt ("nothing was
run"), verified-outcome box, recovery guidance with Retry (disabled
for uncertain sends), and the provider-degraded banner.

## Tests

`backend/tests/phase8.test.js` (mocked integrations, labelled):
intent matrix across all domains, ambiguity clarification,
model-assisted intent validation (invented slots rejected),
plan-shape rejection, the four brief examples end-to-end (mocked
WhatsApp/IMAP/Google Calendar/YouTube), cross-domain
research→document and email→reminder (incl. skip-when-none-urgent),
transient retry, not-connected guidance, uncertain-send retry
refusal state, verification extraction, approval binding after draft
edit. `frontend/tests/orchestrationUtils.test.js`: labels,
permissions, clarification, verification lines, retry safety.
