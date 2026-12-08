// groqClient unit tests — run with:
//   node --test tests/groqClient.test.js
// (from backend/). Uses a local HTTP stub server as the "Groq"
// endpoint (via groqChat's baseUrl), so no key and no network needed.
process.env.GROQ_API_KEY = 'test-key';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { fetchWithTimeout, groqChat } = require('../src/services/groqClient');

function chatReply(content) {
  return { choices: [{ message: { content } }] };
}

// A stub "Groq" server. Each test installs its own handler.
let server;
let handler;
let hits;

async function startStub() {
  hits = 0;
  server = http.createServer((req, res) => {
    hits += 1;
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function stopStub() {
  if (server) await new Promise((resolve) => server.close(resolve));
  server = null;
}

test('groqChat: success returns the parsed reply', async () => {
  const baseUrl = await startStub();
  try {
    handler = (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(chatReply('hello')));
    };
    const data = await groqChat({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000, baseUrl });
    assert.equal(data.choices[0].message.content, 'hello');
    assert.equal(hits, 1);
  } finally {
    await stopStub();
  }
});

test('groqChat: a 500 then a success retries exactly once', async () => {
  const baseUrl = await startStub();
  try {
    handler = (req, res) => {
      if (hits === 1) {
        res.writeHead(500);
        res.end('boom');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(chatReply('second try')));
      }
    };
    const data = await groqChat({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000, baseUrl });
    assert.equal(data.choices[0].message.content, 'second try');
    assert.equal(hits, 2);
  } finally {
    await stopStub();
  }
});

test('groqChat: a 429 then a success retries exactly once', async () => {
  const baseUrl = await startStub();
  try {
    handler = (req, res) => {
      if (hits === 1) {
        res.writeHead(429);
        res.end('slow down');
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(chatReply('after rate limit')));
      }
    };
    const data = await groqChat({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000, baseUrl });
    assert.equal(data.choices[0].message.content, 'after rate limit');
    assert.equal(hits, 2);
  } finally {
    await stopStub();
  }
});

test('groqChat: a 401 is never retried', async () => {
  const baseUrl = await startStub();
  try {
    handler = (req, res) => {
      res.writeHead(401);
      res.end('bad key');
    };
    await assert.rejects(() => groqChat({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000, baseUrl }), /AI request failed: 401/);
    assert.equal(hits, 1);
  } finally {
    await stopStub();
  }
});

test('groqChat: a persistent 500 fails after exactly one retry', async () => {
  const baseUrl = await startStub();
  try {
    handler = (req, res) => {
      res.writeHead(500);
      res.end('always broken');
    };
    await assert.rejects(() => groqChat({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000, baseUrl }), /AI request failed: 500/);
    assert.equal(hits, 2); // first attempt + 1 retry, never more
  } finally {
    await stopStub();
  }
});

test('groqChat: a connection failure retries once, then throws', async () => {
  // Nothing listens here — connection refused.
  const dead = await startStub();
  await stopStub();
  await assert.rejects(() => groqChat({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000, baseUrl: dead }), /Groq request failed/);
});

test('fetchWithTimeout: a slow server aborts at the timeout', async () => {
  const baseUrl = await startStub();
  try {
    handler = (req, res) => {
      setTimeout(() => {
        res.writeHead(200);
        res.end('too late');
      }, 500);
    };
    await assert.rejects(() => fetchWithTimeout(`${baseUrl}/slow`, {}, 50), /aborted|AbortError/);
    assert.equal(hits, 1); // one attempt, no retry on timeout
  } finally {
    await stopStub();
  }
});

test('groqChat: a hanging provider times out instead of hanging forever', async () => {
  const baseUrl = await startStub();
  try {
    handler = () => {
      // Never respond — the client must give up on its own.
    };
    await assert.rejects(
      () => groqChat({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 100, retries: 1, baseUrl }),
      /timed out after/
    );
    assert.equal(hits, 1); // timeouts are never retried
  } finally {
    await stopStub();
  }
});
