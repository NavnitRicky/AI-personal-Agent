// Phase 7 frontend tests — document workspace helpers + approval
// card details for document actions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalLines, extractionBadge, formatBytes, usagePercent, validateUploadName } from '../src/components/documentUtils.js';
import { getApprovalDetails } from '../src/components/approvalDetails.js';

test('formatBytes + usagePercent', () => {
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(25 * 1024 * 1024), '25.0 MB');
  assert.equal(usagePercent({ bytes: 250, quotaBytes: 1000 }), 25);
  assert.equal(usagePercent(null), 0);
  assert.equal(usagePercent({ bytes: 99999, quotaBytes: 1000 }), 100);
});

test('validateUploadName pre-check mirrors backend rules', () => {
  assert.equal(validateUploadName('report.pdf', 1000, 25 * 1024 * 1024), '');
  assert.match(validateUploadName('evil.exe', 1000), /Unsupported file type/);
  assert.match(validateUploadName('empty.txt', 0), /empty/);
  assert.match(validateUploadName('big.pdf', 30 * 1024 * 1024, 25 * 1024 * 1024), /too large/);
});

test('extractionBadge honest states', () => {
  assert.equal(extractionBadge({ extraction: { status: 'ok' } }).label, 'Text extracted');
  assert.equal(extractionBadge({ extraction: { status: 'empty' } }).label, 'No text layer');
  assert.equal(extractionBadge({ extraction: { status: 'failed' } }).tone, 'error');
});

test('approvalLines show the exact file/action', () => {
  const del = approvalLines({ action: 'delete', document: { name: 'report.pdf' }, details: { size: 2048, note: 'Moves to trash' } });
  assert.deepEqual(del[0], ['Delete (move to trash)', 'report.pdf']);
  const move = approvalLines({ action: 'move', document: { name: 'a.txt' }, details: { fromFolder: 'Library root', toFolder: 'Finance', renamedOnMove: true, finalName: 'a (2).txt' } });
  assert.ok(move.some(([label, value]) => label === 'To' && value === 'Finance'));
  assert.ok(move.some(([label]) => label === 'Name in destination'));
  const create = approvalLines({ action: 'create', details: { name: 'Plan.md', format: 'md', contentChars: 42 } });
  assert.deepEqual(create[0], ['Create', 'Plan.md']);
});

test('approvalDetails exposes document preview', () => {
  const task = {
    approvalDescription: 'Move document "report" to trash',
    plan: { steps: [{ tool: 'delete_document', args: { documentId: 'x' } }] },
    toolResults: {
      document_preview: {
        kind: 'delete_document',
        document: { id: 'x', name: 'report.pdf', format: 'pdf', size: 123 },
        size: 123,
        note: 'Moves to trash — you can restore it.',
      },
    },
  };
  const details = getApprovalDetails(task);
  assert.equal(details.isDocument, true);
  assert.equal(details.documentPreview.document.name, 'report.pdf');
  assert.equal(details.isDev, false);
});
