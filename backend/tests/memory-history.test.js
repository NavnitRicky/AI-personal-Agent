// Memory/history pure-function tests — run with:
//   node --test tests/memory-history.test.js
// (from backend/). No Supabase, no Groq, no network: these cover the
// validation and parsing helpers the memory system depends on.
const test = require('node:test');
const assert = require('node:assert/strict');

const { isSensitive } = require('../src/services/memoryService');
const { isExplicitRemember, detectForgetIntent, parseCandidateJson } = require('../src/services/memoryExtraction');

test('isSensitive blocks secrets and credentials', () => {
  assert.equal(isSensitive('my password is hunter2'), true);
  assert.equal(isSensitive('my api key is xyz'), true);
  assert.equal(isSensitive('gsk_abcdefgh12345678'), true);
  assert.equal(isSensitive('sk-abcdefgh12345678'), true);
  assert.equal(isSensitive('my OTP is 123456'), true);
  assert.equal(isSensitive('the secret token'), true);
  assert.equal(isSensitive('my auth token'), true);
  assert.equal(isSensitive('my credit card is 4111 1111 1111 1111'), true);
  assert.equal(isSensitive('4111-1111-1111-1111'), true);
});

test('isSensitive allows ordinary memories', () => {
  assert.equal(isSensitive('I like coffee in the morning'), false);
  assert.equal(isSensitive('My favourite editor is VS Code'), false);
  assert.equal(isSensitive('I work out on Mondays and Thursdays'), false);
  assert.equal(isSensitive(''), false);
  assert.equal(isSensitive(null), false);
});

test('isExplicitRemember detects remember requests only', () => {
  assert.equal(isExplicitRemember('Remember that I like tea'), true);
  assert.equal(isExplicitRemember('Remember my birthday is June 5'), true);
  assert.equal(isExplicitRemember('Please remember this for later'), true);
  assert.equal(isExplicitRemember('What is the weather today?'), false);
  assert.equal(isExplicitRemember('I remember going there once'), false); // no "that/this/my/me/to" after
  assert.equal(isExplicitRemember(''), false);
});

test('detectForgetIntent extracts the thing to forget', () => {
  assert.equal(detectForgetIntent('Forget my birthday'), 'birthday');
  assert.equal(detectForgetIntent('Please forget the meeting notes.'), 'meeting notes');
  assert.equal(detectForgetIntent('Remove my phone number'), 'phone number');
  assert.equal(detectForgetIntent('Delete my old address'), 'old address');
  assert.equal(detectForgetIntent('What is the capital of France?'), null);
  assert.equal(detectForgetIntent('I will never forget'), null); // "forget" with no target after it
  assert.equal(detectForgetIntent(''), null);
  // Known quirk, not fixed here: "never forget this day" IS read as
  // a forget request for "this day" — the detector cannot tell
  // "never forget" from "forget".
  assert.equal(detectForgetIntent('I will never forget this day'), 'this day');
});

test('parseCandidateJson handles clean, wrapped, and broken JSON', () => {
  assert.deepEqual(parseCandidateJson('{"found": true, "category": "preference"}'), { found: true, category: 'preference' });
  assert.deepEqual(
    parseCandidateJson('Here is the result:\n{"found": false}\nDone.'),
    { found: false }
  );
  assert.equal(parseCandidateJson('not json at all'), null);
  assert.equal(parseCandidateJson(''), null);
  assert.equal(parseCandidateJson(null), null);
});
