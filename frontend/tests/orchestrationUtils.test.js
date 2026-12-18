// Phase 8 frontend tests — orchestration display helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  domainLabels, pipelineLabel, isClarification, permissionSummary,
  verificationLines, canRetry, recoveryGuidance,
} from '../src/components/orchestrationUtils.js';

const task = {
  status: 'awaiting_approval',
  plan: { kind: 'research_to_document' },
  orchestration: {
    intent: { type: 'cross_domain_task', domains: ['web', 'documents'] },
    pipelineState: 'awaiting_approval',
    permissions: [
      { tool: 'web_search', domain: 'web', classification: 'read-only', action: 'Search the web', needsApproval: false },
      { tool: 'create_document', domain: 'documents', classification: 'consequential', action: 'Create a document in the library', needsApproval: true },
    ],
  },
};

test('domain + pipeline labels for cross-domain task', () => {
  assert.deepEqual(domainLabels(task), ['Web research', 'Documents']);
  assert.equal(pipelineLabel(task), 'Waiting for your approval');
  assert.equal(isClarification(task), false);
});

test('permission summary distinguishes read-only from approval-required', () => {
  const perms = permissionSummary(task);
  assert.equal(perms[0].needsApproval, false);
  assert.equal(perms[1].needsApproval, true);
  assert.match(perms[1].label, /Documents:/);
});

test('clarification detection', () => {
  assert.equal(isClarification({ plan: { kind: 'clarify' } }), true);
  assert.equal(isClarification({ orchestration: { intent: { type: 'clarification' } } }), true);
});

test('verification lines show ids; unverified warns', () => {
  assert.deepEqual(
    verificationLines({ verification: { tool: 'send_email', verified: true, details: { messageId: '<m1>', to: 'a@example.com', cc: null } } }),
    ['messageId: <m1>', 'to: a@example.com']
  );
  assert.match(
    verificationLines({ verification: { tool: 'send_whatsapp', verified: false, details: {} } })[0],
    /could not be confirmed/
  );
  assert.deepEqual(verificationLines({}), []);
});

test('retry offered only when safe (never uncertain sends)', () => {
  assert.equal(canRetry({ status: 'failed', recovery: {} }), true);
  assert.equal(canRetry({ status: 'cancelled' }), true);
  assert.equal(canRetry({ status: 'failed', recovery: { uncertain: true } }), false);
  assert.equal(canRetry({ status: 'awaiting_approval' }), false);
  assert.equal(canRetry({ status: 'completed' }), false);
  assert.equal(recoveryGuidance({ recovery: { guidance: 'Open Settings → WhatsApp' } }), 'Open Settings → WhatsApp');
});
