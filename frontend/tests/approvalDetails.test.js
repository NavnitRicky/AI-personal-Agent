// Approval-details helper tests — run with:
//   node --test frontend/tests/approvalDetails.test.js
// (from the project root). Pure node, no browser, no backend.
import test from 'node:test';
import assert from 'node:assert/strict';

import { getApprovalDetails } from '../src/components/approvalDetails.js';

test('approval details: full draft with recipient and purpose', () => {
  const task = {
    approvalDescription: 'Send a message or email — drafting only for now; sending needs approval.',
    toolResults: {
      prepare_message: {
        draft: 'Hi Raushan, just checking in — want to catch up this weekend?',
        recipient: 'Raushan',
        purpose: 'Prepare a message for Raushan and send it to him on WhatsApp',
      },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.action, task.approvalDescription);
  assert.equal(d.recipient, 'Raushan');
  assert.equal(d.draft, 'Hi Raushan, just checking in — want to catch up this weekend?');
  assert.equal(d.error, '');
});

test('approval details: draft failed — error is surfaced, not hidden', () => {
  const task = {
    approvalDescription: 'Send a message or email',
    toolResults: {
      prepare_message: {
        draft: '',
        recipient: 'Raushan',
        purpose: 'Send an email to the team',
        error: 'Could not draft the message (AI unavailable: GROQ_API_KEY is not set).',
      },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.recipient, 'Raushan');
  assert.equal(d.draft, '');
  assert.match(d.error, /Could not draft the message/);
});

test('approval details: no prepare_message step — action only', () => {
  const task = { approvalDescription: 'Delete something', toolResults: {} };
  const d = getApprovalDetails(task);
  assert.equal(d.action, 'Delete something');
  assert.equal(d.recipient, '');
  assert.equal(d.draft, '');
  assert.equal(d.error, '');
});

test('approval details: missing task returns null', () => {
  assert.equal(getApprovalDetails(null), null);
  assert.equal(getApprovalDetails(undefined), null);
});
