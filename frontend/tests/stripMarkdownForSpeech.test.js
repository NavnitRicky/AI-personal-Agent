// stripMarkdownForSpeech tests — run with:
//   node --test frontend/tests/stripMarkdownForSpeech.test.js
// (from the project root). Pure node, no browser: the spoken reply
// must never read Markdown symbols out loud.
import test from 'node:test';
import assert from 'node:assert/strict';

import { stripMarkdownForSpeech } from '../src/utils/stripMarkdownForSpeech.js';

test('links become their title text', () => {
  assert.equal(
    stripMarkdownForSpeech('Read [React docs](https://react.dev/) for details.'),
    'Read React docs for details.'
  );
  assert.equal(
    stripMarkdownForSpeech('- [GeeksforGeeks](https://example.com/gfg)'),
    '- GeeksforGeeks'
  );
});

test('headings, emphasis and pipes are dropped', () => {
  assert.equal(stripMarkdownForSpeech('## Sources'), 'Sources');
  assert.equal(stripMarkdownForSpeech('**bold** and *italic*'), 'bold and italic');
  assert.equal(stripMarkdownForSpeech('a | b | c'), 'a b c');
  assert.equal(stripMarkdownForSpeech('# Hello `code` ~strike~'), 'Hello code strike');
});

test('a full agent summary reads as plain sentences', () => {
  const summary = '## Summary for: React interview questions\n\n### Hooks\n- Hooks let you use state.\n\n## Sources\n- [React](https://react.dev/)';
  const spoken = stripMarkdownForSpeech(summary);
  assert.ok(!spoken.includes('#'), spoken);
  assert.ok(!spoken.includes('['), spoken);
  assert.ok(!spoken.includes(']'), spoken);
  assert.ok(!spoken.includes('|'), spoken);
  assert.ok(!spoken.includes('https://'), spoken);
  assert.ok(spoken.includes('Summary for: React interview questions'), spoken);
  assert.ok(spoken.includes('Hooks let you use state.'), spoken);
  assert.ok(spoken.includes('Sources'), spoken);
});

test('newlines become sentence breaks, whitespace collapses', () => {
  assert.equal(stripMarkdownForSpeech('One\nTwo\n\nThree'), 'One. Two. Three');
  assert.equal(stripMarkdownForSpeech('  spaced   out  '), 'spaced out');
});

test('empty and missing input stay empty', () => {
  assert.equal(stripMarkdownForSpeech(''), '');
  assert.equal(stripMarkdownForSpeech(null), '');
  assert.equal(stripMarkdownForSpeech(undefined), '');
});
