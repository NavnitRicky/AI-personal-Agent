// Alternative provider tests (OpenAI/Gemini/Anthropic) — stubbed
// fetch, no real keys or network. Groq stays the default.
const test = require('node:test');
const assert = require('node:assert/strict');

delete process.env.OPENAI_API_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.ANTHROPIC_API_KEY;
delete process.env.AI_PROVIDER;

const { PROVIDERS, getProvider, providerStatus } = require('../src/providers');
const alt = require('../src/providers/altProviders');

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300, status, body: null,
    async json() { return body; },
    async text() { return JSON.stringify(body); },
  };
}
function sseRes(text) {
  return { ok: true, status: 200, body: null, async text() { return text; }, async json() { return {}; } };
}
test.afterEach(() => {
  alt.__setFetchOverride(null);
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.AI_PROVIDER;
});

test('registry lists groq/openai/gemini/anthropic, groq is default', () => {
  assert.deepEqual(Object.keys(PROVIDERS).sort(), ['anthropic', 'gemini', 'groq', 'openai']);
  assert.equal(getProvider().id, 'groq');
  process.env.AI_PROVIDER = 'gemini';
  assert.equal(getProvider().id, 'gemini');
  process.env.AI_PROVIDER = 'nonsense';
  assert.equal(getProvider().id, 'groq'); // unknown falls back, never crashes
  const status = providerStatus();
  assert.deepEqual(status.available.sort(), ['anthropic', 'gemini', 'groq', 'openai']);
});

test('without keys, alt providers are honestly not configured', async () => {
  for (const id of ['openai', 'gemini', 'anthropic']) {
    assert.equal(PROVIDERS[id].isConfigured(), false);
    assert.equal(PROVIDERS[id].status().configured, false);
    await assert.rejects(
      PROVIDERS[id].chat({ messages: [{ role: 'user', content: 'hi' }] }),
      (err) => err.providerKind === 'not_configured'
    );
  }
  // Status never carries key material, even when a key exists.
  process.env.OPENAI_API_KEY = 'sk-test-secret-value';
  assert.equal(PROVIDERS.openai.isConfigured(), true);
  assert.ok(!JSON.stringify(PROVIDERS.openai.status()).includes('sk-test-secret-value'));
});

test('openai chat + stream use chat-completions shape', async () => {
  process.env.OPENAI_API_KEY = 'sk-test';
  const calls = [];
  alt.__setFetchOverride(async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body), auth: options.headers.Authorization });
    return jsonRes({ choices: [{ message: { content: ' Hello from OpenAI ' } }] });
  });
  const out = await PROVIDERS.openai.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(out.content, 'Hello from OpenAI');
  assert.equal(out.provider, 'openai');
  assert.match(calls[0].url, /api\.openai\.com\/v1\/chat\/completions$/);
  assert.equal(calls[0].auth, 'Bearer sk-test');

  alt.__setFetchOverride(async () => sseRes(
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n'
  ));
  const tokens = [];
  const streamed = await PROVIDERS.openai.chatStream({
    messages: [{ role: 'user', content: 'hi' }], onToken: (t) => tokens.push(t),
  });
  assert.equal(streamed.content, 'Hello');
  assert.deepEqual(tokens, ['Hel', 'lo']);
});

test('gemini uses its OpenAI-compatibility endpoint; no transcription', async () => {
  process.env.GEMINI_API_KEY = 'gem-test';
  let seenUrl = '';
  alt.__setFetchOverride(async (url) => {
    seenUrl = url;
    return jsonRes({ choices: [{ message: { content: 'Namaste' } }] });
  });
  const out = await PROVIDERS.gemini.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(out.content, 'Namaste');
  assert.match(seenUrl, /generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions$/);
  await assert.rejects(PROVIDERS.gemini.transcribe(Buffer.from('x')), /does not provide transcription/);
});

test('anthropic chat maps system prompt and content blocks; stream deltas', async () => {
  process.env.ANTHROPIC_API_KEY = 'ant-test';
  let seen = null;
  alt.__setFetchOverride(async (url, options) => {
    seen = { url, body: JSON.parse(options.body), headers: options.headers };
    return jsonRes({ content: [{ type: 'text', text: 'Claude says hi' }] });
  });
  const out = await PROVIDERS.anthropic.chat({
    messages: [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'hi' },
    ],
  });
  assert.equal(out.content, 'Claude says hi');
  assert.equal(seen.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen.body.system, 'Be brief.');
  assert.deepEqual(seen.body.messages, [{ role: 'user', content: 'hi' }]);
  assert.equal(seen.headers['x-api-key'], 'ant-test');
  assert.ok(seen.headers['anthropic-version']);

  alt.__setFetchOverride(async () => sseRes(
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}\n\n' +
    'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}\n\n' +
    'data: {"type":"message_stop"}\n'
  ));
  const tokens = [];
  const streamed = await PROVIDERS.anthropic.chatStream({
    messages: [{ role: 'user', content: 'hi' }], onToken: (t) => tokens.push(t),
  });
  assert.equal(streamed.content, 'Hello');
  assert.deepEqual(tokens, ['Hel', 'lo']);
  await assert.rejects(PROVIDERS.anthropic.transcribe(Buffer.from('x')), /does not provide transcription/);
});

test('auth failure is classified and surfaced as degraded, key never shown', async () => {
  process.env.OPENAI_API_KEY = 'sk-bad';
  alt.__setFetchOverride(async () => jsonRes({ error: 'invalid' }, 401));
  await assert.rejects(
    PROVIDERS.openai.chat({ messages: [{ role: 'user', content: 'hi' }], retries: 0 }),
    (err) => err.providerKind === 'auth'
  );
  const status = PROVIDERS.openai.status();
  assert.equal(status.degraded, true);
  assert.match(status.lastError.message, /rejected the API key/);
  assert.ok(!JSON.stringify(status).includes('sk-bad'));
});
