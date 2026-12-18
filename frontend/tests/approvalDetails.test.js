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

test('approval details: WhatsApp send shows platform, number and resolved contact', () => {
  const task = {
    approvalDescription: 'Send a WhatsApp message',
    plan: {
      kind: 'send_whatsapp',
      steps: [
        { tool: 'prepare_message', args: { recipient: 'Raushan', purpose: 'say hi' } },
        { tool: 'send_whatsapp', args: { recipient: 'Raushan', message: 'Hi' } },
      ],
    },
    toolResults: {
      prepare_message: { draft: 'Hi', recipient: 'Raushan', purpose: 'say hi' },
      whatsapp_contact: { status: 'resolved', name: 'Raushan Kumar', phone: '+15551234567', candidates: [] },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.isWhatsApp, true);
  assert.equal(d.platform, 'WhatsApp');
  assert.equal(d.recipient, 'Raushan');
  assert.equal(d.draft, 'Hi');
  assert.equal(d.phone, '+15551234567');
  assert.equal(d.contactStatus, 'resolved');
  assert.deepEqual(d.candidates, []);
});

test('approval details: WhatsApp send with a blank draft falls back to the send step message', () => {
  // Without a Groq key the draft fails; the send step still carries
  // the user's own words, and that is what the card must show.
  const task = {
    approvalDescription: 'Send a WhatsApp message',
    plan: {
      kind: 'send_whatsapp',
      steps: [{ tool: 'send_whatsapp', args: { recipient: 'Raushan', message: 'Hi' } }],
    },
    toolResults: {
      prepare_message: { draft: '', recipient: 'Raushan', purpose: 'say hi', error: 'Could not draft the message.' },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.isWhatsApp, true);
  assert.equal(d.draft, 'Hi');
  assert.equal(d.phone, '');
  assert.equal(d.contactStatus, 'unknown');
});

test('approval details: ambiguous WhatsApp contact surfaces the candidates', () => {
  const task = {
    approvalDescription: 'Send a WhatsApp message',
    plan: { kind: 'send_whatsapp', steps: [{ tool: 'send_whatsapp', args: { recipient: 'Rahul', message: 'Hi' } }] },
    toolResults: {
      prepare_message: { draft: 'Hi', recipient: 'Rahul', purpose: 'say hi' },
      whatsapp_contact: {
        status: 'ambiguous',
        candidates: [
          { name: 'Rahul Sharma', detail: '+15550001111' },
          { name: 'Rahul Verma', detail: '+15550002222' },
        ],
      },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.isWhatsApp, true);
  assert.equal(d.contactStatus, 'ambiguous');
  assert.equal(d.phone, '');
  assert.equal(d.candidates.length, 2);
  assert.equal(d.candidates[0].name, 'Rahul Sharma');
});

test('approval details: non-WhatsApp task has no platform or phone', () => {
  const task = {
    approvalDescription: 'Send a message or email — drafting only for now; sending needs approval.',
    toolResults: {
      prepare_message: { draft: 'Hello team', recipient: 'the team', purpose: 'Send an email to the team' },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.isWhatsApp, false);
  assert.equal(d.platform, '');
  assert.equal(d.phone, '');
  assert.equal(d.contactStatus, '');
});

test('approval details: email send shows platform, address and subject', () => {
  const task = {
    approvalDescription: 'Send an email',
    plan: {
      steps: [
        { tool: 'prepare_message', args: { recipient: 'test@example.com', purpose: 'Email' } },
        { tool: 'send_email', args: { recipient: 'test@example.com', subject: 'Hello', message: 'Hi there' } },
      ],
    },
    toolResults: {
      prepare_message: { draft: 'Hi there', recipient: 'test@example.com', purpose: 'Email', subject: 'Hello' },
      email_contact: { status: 'resolved', name: 'test@example.com' },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.isEmail, true);
  assert.equal(d.isWhatsApp, false);
  assert.equal(d.platform, 'Email');
  assert.equal(d.recipient, 'test@example.com');
  assert.equal(d.subject, 'Hello');
  assert.equal(d.draft, 'Hi there');
  assert.equal(d.contactStatus, 'resolved');
});

test('approval details: email subject falls back to the send step', () => {
  const task = {
    approvalDescription: 'Send an email',
    plan: {
      steps: [{ tool: 'send_email', args: { recipient: 'test@example.com', subject: 'Message from MyPersonalAI', message: 'Hi' } }],
    },
    toolResults: {
      prepare_message: { draft: 'Hi', recipient: 'test@example.com', purpose: 'Email' },
      email_contact: { status: 'resolved', name: 'test@example.com' },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.subject, 'Message from MyPersonalAI');
});

test('approval details: email send shows Cc/Bcc/attachments (Phase 2)', () => {
  const task = {
    approvalDescription: 'Send an email',
    plan: { steps: [{ tool: 'send_email', args: { recipient: 'a@example.com', cc: 'c@example.com', bcc: 'd@example.com', subject: 'Hi', message: 'Body' } }] },
    toolResults: {
      prepare_message: { draft: 'Body', recipient: 'a@example.com', subject: 'Hi', cc: 'c@example.com', bcc: 'd@example.com' },
      email_contact: { status: 'resolved', name: 'a@example.com', attachments: [{ filename: 'notes.txt', size: 2 }] },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.cc, 'c@example.com');
  assert.equal(d.bcc, 'd@example.com');
  assert.equal(d.attachments[0].filename, 'notes.txt');
});

test('approval details: manage_email shows exact bound list (Phase 2)', () => {
  const task = {
    approvalDescription: 'Archive, delete, move or mark email',
    plan: { steps: [
      { tool: 'search_email', args: { from: 'spam@example.com' } },
      { tool: 'manage_email', args: { action: 'archive', items: [{ folder: 'INBOX', uid: 1 }] } },
    ] },
    toolResults: {
      email_manage_preview: { action: 'archive', count: 1, items: [{ folder: 'INBOX', uid: 1, subject: 'Win money' }] },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.isManageEmail, true);
  assert.equal(d.manageAction, 'archive');
  assert.equal(d.manageCount, 1);
  assert.equal(d.manageItems[0].subject, 'Win money');
});
