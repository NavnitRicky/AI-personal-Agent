// Error-code tests (audit fixes) — run with:
//   node --test tests/error-codes.test.js
// (from backend/). Proves client errors get 400/404 instead of 500:
// a missing memory is a 404 (and a real Supabase failure is NOT
// misreported as "not found"), a chat call without a message is a
// 400, and an empty history save is a 400. Supabase is stubbed with
// an in-memory fake, so no project and no network needed.
const test = require('node:test');
const assert = require('node:assert/strict');

// --- Fake Supabase for memoryService -----------------------------------
// getMemory/updateMemory use .single(), which returns error code
// PGRST116 when no row matches. Any other error is a real failure.
function makeMemoryQuery(error) {
  const query = {
    eq: () => query,
    select: () => query,
    update: () => query,
    single: () => Promise.resolve({ data: null, error }),
  };
  return query;
}

const supabasePath = require.resolve('../src/config/supabase');
let memoryError = { code: 'PGRST116', message: 'No rows found' };
require.cache[supabasePath] = {
  id: supabasePath,
  filename: supabasePath,
  loaded: true,
  exports: {
    getSupabase: () => ({
      from: () => ({
        select: () => makeMemoryQuery(memoryError),
        update: () => makeMemoryQuery(memoryError),
      }),
    }),
    isSupabaseConfigured: () => true,
    OWNER_ID: '00000000-0000-0000-0000-000000000000',
  },
};

const memoryService = require('../src/services/memoryService');

test('memory: a missing row is a 404, not a 500', async () => {
  memoryError = { code: 'PGRST116', message: 'No rows found' };
  await assert.rejects(memoryService.getMemory('does-not-exist'), (err) => {
    assert.equal(err.status, 404);
    assert.equal(err.message, 'Memory not found.');
    return true;
  });
  await assert.rejects(memoryService.updateMemory('does-not-exist', { status: 'approved' }), (err) => {
    assert.equal(err.status, 404);
    return true;
  });
});

test('memory: a real Supabase failure is NOT reported as "not found"', async () => {
  memoryError = { code: '42P01', message: 'relation "memories" does not exist' };
  await assert.rejects(memoryService.getMemory('any-id'), (err) => {
    assert.notEqual(err.status, 404);
    assert.match(err.message, /does not exist/);
    return true;
  });
});

// --- Voice chat validation ----------------------------------------------
const voiceController = require('../src/controllers/voiceController');

function mockRes() {
  const res = {};
  res.statusCode = null;
  res.body = null;
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  return res;
}

test('voice chat: a missing message is a 400, not a 500', async () => {
  for (const body of [{}, { message: '' }, { message: '   ' }, { message: 42 }]) {
    const res = mockRes();
    await voiceController.chat({ body }, res, (err) => {
      throw err;
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /message is required/i);
  }
});

// --- History validation --------------------------------------------------
const historyService = require('../src/services/historyService');

test('history: saving without an id or without messages is a 400', async () => {
  await assert.rejects(historyService.saveConversation({ messages: [{ role: 'user', content: 'hi' }] }), (err) => {
    assert.equal(err.status, 400);
    return true;
  });
  await assert.rejects(historyService.saveConversation({ id: 'x', messages: [] }), (err) => {
    assert.equal(err.status, 400);
    assert.match(err.message, /No messages/);
    return true;
  });
});
