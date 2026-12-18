// Phase 6 frontend tests — syntax highlighting tokenizer, diff
// line classification, and developer approval-card details.
import test from 'node:test';
import assert from 'node:assert/strict';
import { highlightCode, diffLineType } from '../src/components/codeHighlight.js';
import { getApprovalDetails } from '../src/components/approvalDetails.js';

test('highlightCode tokenises keywords, strings, comments, numbers, functions', () => {
  const tokens = highlightCode('const x = add(1, "hi"); // sum');
  const byType = (type) => tokens.filter((t) => t.type === type).map((t) => t.text);
  assert.deepEqual(byType('keyword'), ['const']);
  assert.deepEqual(byType('function'), ['add']);
  assert.deepEqual(byType('number'), ['1']);
  assert.deepEqual(byType('string'), ['"hi"']);
  assert.deepEqual(byType('comment'), ['// sum']);
  // Round-trip: tokens reassemble to the exact source.
  const src = 'function f(a) {\n  return `v=${a}`;\n}';
  assert.equal(highlightCode(src).map((t) => t.text).join(''), src);
});

test('diffLineType classifies unified diff lines', () => {
  assert.equal(diffLineType('--- a/x.js'), 'header');
  assert.equal(diffLineType('+++ b/x.js'), 'header');
  assert.equal(diffLineType('@@ -1,3 +1,4 @@'), 'hunk');
  assert.equal(diffLineType('+added'), 'add');
  assert.equal(diffLineType('-removed'), 'remove');
  assert.equal(diffLineType(' context'), 'context');
});

test('approvalDetails exposes the developer preview', () => {
  const task = {
    approvalDescription: 'Run the test command',
    plan: { steps: [{ tool: 'dev_run_command', args: {} }] },
    toolResults: {
      dev_preview: {
        kind: 'dev_run_command', projectName: 'DemoApp', command: 'npm test',
        class: 'allowlist', destructive: false, warnings: [],
      },
    },
  };
  const details = getApprovalDetails(task);
  assert.equal(details.isDev, true);
  assert.equal(details.devPreview.command, 'npm test');
  assert.equal(details.devPreview.projectName, 'DemoApp');
  const plain = getApprovalDetails({ plan: { steps: [] }, toolResults: {} });
  assert.equal(plain.isDev, false);
  assert.equal(plain.devPreview, null);
});
