import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEmail, validatePassword, initialsFor } from '../src/utils/authValidation.js';

test('validateEmail accepts real addresses, rejects junk', () => {
  assert.equal(validateEmail('navnit@example.com'), '');
  assert.equal(validateEmail('  a@b.co '), '');
  assert.match(validateEmail('nope'), /valid email/);
  assert.match(validateEmail(''), /valid email/);
  assert.match(validateEmail('a@b'), /valid email/);
});

test('validatePassword enforces the 8-character minimum', () => {
  assert.equal(validatePassword('12345678'), '');
  assert.match(validatePassword('short'), /at least 8/);
  assert.match(validatePassword(''), /at least 8/);
});

test('initialsFor prefers name, falls back to email', () => {
  assert.equal(initialsFor({ name: 'Navnit Kumar', email: 'n@example.com' }), 'NA');
  assert.equal(initialsFor({ email: 'second@example.com' }), 'SE');
  assert.equal(initialsFor(null), '?');
});
