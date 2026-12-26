// Alternative model providers (OpenAI, Gemini, Anthropic) implementing
// the same interface as groqProvider.js — see providers/index.js.
//
// Groq stays the default (free). These exist so Navnit can switch with
// AI_PROVIDER=openai|gemini|anthropic plus that provider's key in
// backend/.env. Keys are read from env at call time (never logged,
// never returned in status). Without a key every call fails honestly
// with a not_configured error — nothing is simulated.
//
// OpenAI and Gemini both speak the OpenAI chat-completions shape
// (Gemini via its OpenAI-compatibility endpoint), so they share one
// implementation. Anthropic uses its native Messages API.
// Transcription: OpenAI has Whisper; Gemini/Anthropic chat APIs do
// not offer it here, so transcribe() says so plainly instead of
// pretending — voice input needs AI_PROVIDER=groq or openai.
const { fetchWithTimeout, parseSseLine, providerError, isTransientStatus, isTransientError } = require('../services/groqClient');

let fetchOverride = null; // tests only
function __setFetchOverride(fn) { fetchOverride = fn; }
function doFetch(url, options, timeoutMs) {
  return fetchOverride ? fetchOverride(url, options, timeoutMs) : fetchWithTimeout(url, options, timeoutMs);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeState(label, keyEnv) {
  let lastError = null;
  let lastSuccessAt = null;
  return {
    ok() { lastSuccessAt = new Date().toISOString(); lastError = null; },
    fail(err) {
      const kind = (err && err.providerKind) || 'network';
      const messages = {
        auth: `${label} rejected the API key (invalid or revoked). Check ${keyEnv} in backend/.env.`,
        rate_limit: `${label} rate limit reached — wait a moment and try again.`,
        timeout: `${label} took too long to answer.`,
        not_configured: `${keyEnv} is not set in backend/.env.`,
        upstream: `${label} had a server error.`,
        request: `${label} rejected the request.`,
        network: `Could not reach ${label} (network error).`,
      };
      lastError = { kind, message: messages[kind] || messages.network, at: new Date().toISOString() };
    },
    snapshot() { return { lastError, lastSuccessAt }; },
  };
}

function requireKey(keyEnv, label) {
  const key = process.env[keyEnv];
  if (!key) {
    const err = new Error(`${keyEnv} is not set. Add your ${label} key to backend/.env to use AI_PROVIDER=${label.toLowerCase()}.`);
    err.providerKind = 'not_configured';
    throw err;
  }
  return key;
}

// One POST with the same discipline as groqClient: timeout is never
// retried, at most one retry for transient (network/429/5xx) failures.
async function postWithRetry({ url, headers, body, timeoutMs, retries, label }) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res;
    try {
      res = await doFetch(url, { method: 'POST', headers, body }, timeoutMs);
    } catch (err) {
      lastError = err && err.name === 'AbortError'
        ? Object.assign(new Error(`${label} request timed out after ${Math.round(timeoutMs / 1000)}s`), { providerKind: 'timeout' })
        : providerError(`${label} request failed: ${err.message}`);
      if (attempt < retries && isTransientError(err)) { await sleep(500 * (attempt + 1)); continue; }
      throw lastError;
    }
    if (!res.ok) {
      const status = res.status;
      if (attempt < retries && isTransientStatus(status)) {
        await res.text().catch(() => {});
        await sleep(500 * (attempt + 1));
        continue;
      }
      throw providerError(`AI request failed: ${status} ${(await res.text()).slice(0, 300)}`, status);
    }
    return res;
  }
  throw lastError || new Error(`${label} request failed.`);
}

function makeOpenAiCompatible({ id, label, keyEnv, baseUrlEnv, defaultBaseUrl, modelEnv, defaultModel, transcribeModel }) {
  const state = makeState(label, keyEnv);
  const baseUrl = () => (process.env[baseUrlEnv] || defaultBaseUrl).replace(/\/$/, '');
  const chatModel = () => process.env[modelEnv] || defaultModel;
  const provider = {
    id,
    label,
    get chatModel() { return chatModel(); },
    transcriptionModel: transcribeModel || null,
    isConfigured() { return Boolean(process.env[keyEnv]); },
    status() {
      const { lastError, lastSuccessAt } = state.snapshot();
      return {
        id, label, configured: this.isConfigured(), chatModel: chatModel(),
        transcriptionModel: transcribeModel || null,
        degraded: Boolean(lastError && lastError.kind === 'auth'),
        lastError, lastSuccessAt,
      };
    },
    async chat({ messages, maxTokens = 500, responseFormat, extra, timeoutMs = 30000, retries = 1 }) {
      const key = requireKey(keyEnv, label);
      try {
        const res = await postWithRetry({
          url: `${baseUrl()}/chat/completions`,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model: chatModel(), messages, max_tokens: maxTokens,
            ...(responseFormat ? { response_format: responseFormat } : {}), ...(extra || {}),
          }),
          timeoutMs, retries, label,
        });
        const data = await res.json();
        state.ok();
        return { content: data.choices?.[0]?.message?.content?.trim() || '', model: chatModel(), provider: id };
      } catch (err) { state.fail(err); throw err; }
    },
    async chatStream({ messages, maxTokens = 500, extra, timeoutMs = 60000, retries = 1, onToken }) {
      const key = requireKey(keyEnv, label);
      try {
        const res = await postWithRetry({
          url: `${baseUrl()}/chat/completions`,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
          body: JSON.stringify({ model: chatModel(), messages, max_tokens: maxTokens, stream: true, ...(extra || {}) }),
          timeoutMs, retries: 0, label, // no retry once streaming starts
        });
        let full = '';
        const emit = (delta) => { if (delta) { full += delta; if (onToken) onToken(delta); } };
        if (!res.body || typeof res.body.getReader !== 'function') {
          for (const line of (await res.text()).split('\n')) {
            const parsed = parseSseLine(line);
            if (parsed) emit(parsed.delta);
          }
        } else {
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';
            for (const line of lines) { const p = parseSseLine(line); if (p) emit(p.delta); }
          }
          const p = parseSseLine(buffer);
          if (p) emit(p.delta);
        }
        state.ok();
        return { content: full.trim(), model: chatModel(), provider: id, streamed: true };
      } catch (err) { state.fail(err); throw err; }
    },
    async transcribe(buffer, filename = 'audio.webm', mimetype = 'audio/webm') {
      if (!transcribeModel) {
        const err = new Error(`${label} does not provide transcription in this app. Voice input needs AI_PROVIDER=groq or openai.`);
        err.providerKind = 'request';
        throw err;
      }
      const key = requireKey(keyEnv, label);
      const form = new FormData();
      form.append('file', new Blob([buffer], { type: mimetype }), filename);
      form.append('model', transcribeModel);
      try {
        const res = await postWithRetry({
          url: `${baseUrl()}/audio/transcriptions`,
          headers: { Authorization: `Bearer ${key}` }, body: form,
          timeoutMs: 120000, retries: 0, label,
        });
        const data = await res.json();
        state.ok();
        return data.text || '';
      } catch (err) { state.fail(err); throw err; }
    },
  };
  return provider;
}

const openaiProvider = makeOpenAiCompatible({
  id: 'openai', label: 'OpenAI', keyEnv: 'OPENAI_API_KEY',
  baseUrlEnv: 'OPENAI_API_URL', defaultBaseUrl: 'https://api.openai.com/v1',
  modelEnv: 'OPENAI_CHAT_MODEL', defaultModel: 'gpt-4o-mini',
  transcribeModel: 'whisper-1',
});

const geminiProvider = makeOpenAiCompatible({
  id: 'gemini', label: 'Gemini', keyEnv: 'GEMINI_API_KEY',
  baseUrlEnv: 'GEMINI_API_URL',
  defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
  modelEnv: 'GEMINI_CHAT_MODEL', defaultModel: 'gemini-2.5-flash',
  transcribeModel: null,
});

// Anthropic Messages API: system prompt is a top-level field, replies
// come back as content blocks, streaming events are content_block_delta.
const anthropicState = makeState('Anthropic', 'ANTHROPIC_API_KEY');
const anthropicModel = () => process.env.ANTHROPIC_CHAT_MODEL || 'claude-sonnet-4-5';
function anthropicBody({ messages, maxTokens, stream }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = messages.filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({ role: m.role, content: m.content }));
  return JSON.stringify({
    model: anthropicModel(), max_tokens: maxTokens,
    ...(system ? { system } : {}), messages: turns, ...(stream ? { stream: true } : {}),
  });
}
function anthropicHeaders(key) {
  return { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
}
const anthropicProvider = {
  id: 'anthropic',
  label: 'Anthropic (Claude)',
  get chatModel() { return anthropicModel(); },
  transcriptionModel: null,
  isConfigured() { return Boolean(process.env.ANTHROPIC_API_KEY); },
  status() {
    const { lastError, lastSuccessAt } = anthropicState.snapshot();
    return {
      id: 'anthropic', label: this.label, configured: this.isConfigured(),
      chatModel: anthropicModel(), transcriptionModel: null,
      degraded: Boolean(lastError && lastError.kind === 'auth'), lastError, lastSuccessAt,
    };
  },
  async chat({ messages, maxTokens = 500, timeoutMs = 30000, retries = 1 }) {
    const key = requireKey('ANTHROPIC_API_KEY', 'Anthropic');
    try {
      const res = await postWithRetry({
        url: 'https://api.anthropic.com/v1/messages', headers: anthropicHeaders(key),
        body: anthropicBody({ messages, maxTokens }), timeoutMs, retries, label: 'Anthropic',
      });
      const data = await res.json();
      const content = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
      anthropicState.ok();
      return { content, model: anthropicModel(), provider: 'anthropic' };
    } catch (err) { anthropicState.fail(err); throw err; }
  },
  async chatStream({ messages, maxTokens = 500, timeoutMs = 60000, onToken }) {
    const key = requireKey('ANTHROPIC_API_KEY', 'Anthropic');
    try {
      const res = await postWithRetry({
        url: 'https://api.anthropic.com/v1/messages', headers: anthropicHeaders(key),
        body: anthropicBody({ messages, maxTokens, stream: true }), timeoutMs, retries: 0, label: 'Anthropic',
      });
      let full = '';
      const handleLine = (line) => {
        const t = (line || '').trim();
        if (!t.startsWith('data:')) return;
        try {
          const json = JSON.parse(t.slice(5).trim());
          const delta = json.type === 'content_block_delta' ? json.delta?.text || '' : '';
          if (delta) { full += delta; if (onToken) onToken(delta); }
        } catch { /* garbled line must not kill the stream */ }
      };
      if (!res.body || typeof res.body.getReader !== 'function') {
        for (const line of (await res.text()).split('\n')) handleLine(line);
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) handleLine(line);
        }
        handleLine(buffer);
      }
      anthropicState.ok();
      return { content: full.trim(), model: anthropicModel(), provider: 'anthropic', streamed: true };
    } catch (err) { anthropicState.fail(err); throw err; }
  },
  async transcribe() {
    const err = new Error('Anthropic does not provide transcription in this app. Voice input needs AI_PROVIDER=groq or openai.');
    err.providerKind = 'request';
    throw err;
  },
};

module.exports = { openaiProvider, geminiProvider, anthropicProvider, __setFetchOverride };
