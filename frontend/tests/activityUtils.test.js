// Phase 9 pure-logic tests: activity filtering/formatting, badge
// counts, honest status/integration mapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activityCategory,
  activityStatus,
  badgeLabel,
  filterActivity,
  formatWhen,
  humanizeAction,
  integrationById,
  integrationState,
} from '../src/components/activityUtils.js';

const entries = [
  { id: '1', action: 'whatsapp_connected', status: 'success', details: 'WhatsApp connected', source: 'whatsapp' },
  { id: '2', action: 'orchestration.approval_requested', status: 'pending', details: 'Send email to team', source: 'orchestration' },
  { id: '3', action: 'dev_git_push', status: 'failed', details: 'Push failed', error: 'rejected', source: 'developer' },
  { id: '4', action: 'document_trashed', status: 'success', details: 'report.pdf', source: 'documents' },
  { id: '5', action: 'instagram_published', status: 'success', details: 'Post live', source: 'app' },
  { id: '6', action: 'reminder_created', status: 'info', details: 'Study DBMS', source: 'app' },
];

test('failed is never presented as success; pending is visibly waiting', () => {
  assert.equal(activityStatus('failed').label, 'Failed');
  assert.equal(activityStatus('failed').tone, 'danger');
  assert.equal(activityStatus('success').label, 'Completed');
  assert.equal(activityStatus('pending').label, 'Pending approval');
  assert.equal(activityStatus('weird').label, 'weird');
  assert.equal(activityStatus(undefined).label, 'Unknown');
});

test('categories derive from action/source, connections first', () => {
  assert.equal(activityCategory(entries[0]), 'connections');
  assert.equal(activityCategory(entries[1]), 'agent');
  assert.equal(activityCategory(entries[2]), 'developer');
  assert.equal(activityCategory(entries[3]), 'documents');
  assert.equal(activityCategory(entries[4]), 'publishing');
  assert.equal(activityCategory(entries[5]), 'planner');
  assert.equal(activityCategory({ action: 'email_connected', source: 'email' }), 'connections');
  assert.equal(activityCategory({ action: 'email_sent', source: 'email' }), 'email');
  assert.equal(activityCategory({}), 'other');
});

test('filterActivity combines category, status and search', () => {
  assert.equal(filterActivity(entries, {}).length, 6);
  assert.deepEqual(filterActivity(entries, { status: 'failed' }).map((e) => e.id), ['3']);
  assert.deepEqual(filterActivity(entries, { category: 'documents' }).map((e) => e.id), ['4']);
  assert.deepEqual(filterActivity(entries, { search: 'rejected' }).map((e) => e.id), ['3']);
  assert.deepEqual(filterActivity(entries, { category: 'agent', status: 'success' }), []);
  assert.deepEqual(filterActivity(null, {}), []);
});

test('badgeLabel hides zero and caps large counts', () => {
  assert.equal(badgeLabel(0), null);
  assert.equal(badgeLabel(-2), null);
  assert.equal(badgeLabel(undefined), null);
  assert.equal(badgeLabel(3), '3');
  assert.equal(badgeLabel(150), '99+');
});

test('integration states are honest: unknown/degraded never read connected', () => {
  assert.equal(integrationState('connected').label, 'Connected');
  assert.equal(integrationState('unknown').label, 'Status unknown');
  assert.equal(integrationState('degraded').tone, 'danger');
  assert.equal(integrationState('not_configured').label, 'Not configured');
  assert.equal(integrationState('bogus').label, 'Status unknown');
  assert.equal(integrationById([{ id: 'email', state: 'connected' }], 'email').state, 'connected');
  assert.equal(integrationById(null, 'email'), null);
});

test('humanizeAction and formatWhen', () => {
  assert.equal(humanizeAction('whatsapp_connected'), 'Whatsapp connected');
  assert.equal(humanizeAction('orchestration.approval_requested'), 'Orchestration approval requested');
  assert.equal(humanizeAction(''), 'Activity');
  const now = new Date('2026-12-18T10:00:00');
  assert.match(formatWhen('2026-12-18T09:30:00', now), /^Today /);
  assert.match(formatWhen('2026-12-17T09:30:00', now), /Dec 17/);
  assert.equal(formatWhen('not-a-date', now), '');
  assert.equal(formatWhen(null, now), '');
});
