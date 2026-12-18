// Phase 5 approval-details tests: the social preview bound by the
// backend executor must reach the approval card verbatim.
// Pure node, no browser, no backend.
import test from 'node:test';
import assert from 'node:assert/strict';

import { getApprovalDetails } from '../src/components/approvalDetails.js';

test('approval details: instagram publish preview is surfaced exactly', () => {
  const task = {
    approvalDescription: 'Publish this image to Instagram',
    toolResults: {
      social_preview: {
        kind: 'instagram_publish',
        mediaType: 'image',
        mediaUrls: ['https://example.com/photo.jpg'],
        caption: 'Exact caption',
        account: 'navnit.test',
      },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.isSocial, true);
  assert.equal(d.socialPreview.caption, 'Exact caption');
  assert.deepEqual(d.socialPreview.mediaUrls, ['https://example.com/photo.jpg']);
});

test('approval details: youtube upload preview carries privacy + hash', () => {
  const task = {
    approvalDescription: 'Upload video to YouTube',
    toolResults: {
      social_preview: {
        kind: 'youtube_upload',
        fileName: 'video.mp4',
        size: 2048,
        sha256: 'abc123',
        metadata: { title: 'T', description: 'D', tags: [], privacyStatus: 'private' },
      },
    },
  };
  const d = getApprovalDetails(task);
  assert.equal(d.isSocial, true);
  assert.equal(d.socialPreview.metadata.privacyStatus, 'private');
  assert.equal(d.socialPreview.sha256, 'abc123');
});

test('approval details: no social preview -> isSocial false', () => {
  const d = getApprovalDetails({ approvalDescription: 'x', toolResults: {} });
  assert.equal(d.isSocial, false);
  assert.equal(d.socialPreview, null);
});
