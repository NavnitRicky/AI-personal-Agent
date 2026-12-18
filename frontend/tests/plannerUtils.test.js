// Phase 4 frontend unit tests — planner formatting/grouping and
// the approval-card planner preview extraction.
import test from 'node:test';
import assert from 'node:assert/strict';
import { formatDateTime, groupByDay, recurrenceLabel } from '../src/components/plannerUtils.js';
import { getApprovalDetails } from '../src/components/approvalDetails.js';

test('formatDateTime renders in the account timezone', () => {
  const text = formatDateTime('2026-12-19T04:30:00.000Z', 'Asia/Kolkata');
  assert.match(text, /19 Dec/);
  assert.match(text, /10:00/);
});

test('groupByDay groups by local day in timezone', () => {
  const items = [
    { id: 1, start: '2026-12-18T20:00:00.000Z' }, // 19 Dec 01:30 IST
    { id: 2, start: '2026-12-19T04:30:00.000Z' }, // 19 Dec 10:00 IST
    { id: 3, start: '2026-12-20T04:30:00.000Z' },
  ];
  const groups = groupByDay(items, (i) => i.start, 'Asia/Kolkata');
  assert.deepEqual(groups.map((g) => [g.date, g.items.length]), [['2026-12-19', 2], ['2026-12-20', 1]]);
});

test('recurrenceLabel describes recurrence', () => {
  assert.equal(recurrenceLabel({ type: 'none' }), '');
  assert.equal(recurrenceLabel({ type: 'daily', interval: 1 }), 'Daily');
  assert.equal(recurrenceLabel({ type: 'weekdays', weekdays: [1, 3, 5] }), 'Every Mon, Wed, Fri');
});

test('approval details expose the exact planner preview', () => {
  const task = {
    approvalDescription: 'Create a calendar event',
    plan: { steps: [{ tool: 'create_calendar_event', args: {} }] },
    toolResults: {
      planner_preview: {
        kind: 'calendar_create',
        timezone: 'Asia/Kolkata',
        event: { title: 'Meeting', start: '2026-12-21T09:30:00.000Z', end: '2026-12-21T10:30:00.000Z' },
        conflicts: [{ id: 'x', title: 'Clash', start: '2026-12-21T10:00:00.000Z', end: '2026-12-21T11:00:00.000Z' }],
      },
    },
  };
  const details = getApprovalDetails(task);
  assert.equal(details.isPlanner, true);
  assert.equal(details.plannerPreview.event.title, 'Meeting');
  assert.equal(details.plannerPreview.conflicts.length, 1);
  assert.equal(details.isWhatsApp, false);
  assert.equal(details.isEmail, false);
});
