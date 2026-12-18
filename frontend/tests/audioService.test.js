// Speech chunking tests — pure helper, no browser APIs touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { splitForSpeech } from '../src/services/audioService.js';

test('splitForSpeech: sentence chunks, trimmed, no empties', () => {
  assert.deepEqual(splitForSpeech('Hello there. How are you? Great!'), [
    'Hello there.',
    'How are you?',
    'Great!',
  ]);
  assert.deepEqual(splitForSpeech('One line only'), ['One line only']);
  assert.deepEqual(splitForSpeech(''), []);
});
