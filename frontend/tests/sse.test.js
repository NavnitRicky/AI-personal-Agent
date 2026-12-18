// Streaming SSE parser tests — pure, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createSseParser } from '../src/utils/sse.js';

test('sse parser: complete events in one chunk', () => {
  const p = createSseParser();
  const events = p.push('event: token\ndata: {"delta":"Hel"}\n\nevent: token\ndata: {"delta":"lo"}\n\n');
  assert.deepEqual(events, [
    { event: 'token', data: { delta: 'Hel' } },
    { event: 'token', data: { delta: 'lo' } },
  ]);
});

test('sse parser: events split across chunks are buffered', () => {
  const p = createSseParser();
  assert.deepEqual(p.push('event: token\nda'), []);
  assert.deepEqual(p.push('ta: {"delta":"x"}\n'), []);
  assert.deepEqual(p.push('\n'), [{ event: 'token', data: { delta: 'x' } }]);
});

test('sse parser: garbled data is skipped, stream continues', () => {
  const p = createSseParser();
  const events = p.push('event: token\ndata: {broken\n\nevent: done\ndata: {"reply":"ok"}\n\n');
  assert.deepEqual(events, [{ event: 'done', data: { reply: 'ok' } }]);
});
