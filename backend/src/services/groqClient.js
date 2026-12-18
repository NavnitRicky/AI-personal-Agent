// Shared Groq HTTP client — every Groq request in the backend goes
// through here so timeouts and retries behave the same everywhere.
//
// Why this exists: the Groq fetch() calls used to have no timeout at
// all. When the provider (or the network path to it) hangs, a call
// would hang forever — the summarize step's 120s executor timeout
// would then kill the whole step, so the fallback summary never got
// a chance to run and the task failed instead of degrading. A hung
// planner call could also stall the serial agent queue indefinitely.
//
// Rules:
// - Every request has a timeout (AbortSignal). A timeout is a failure
//   of that attempt, never a retry: retrying a too-slow provider just
//   queues another slow call.
// - At most ONE retry, and only for transient failures: network
//   errors, HTTP 429 and 5xx. Auth/validation errors (400/401/403/404)
//   are never retried.
// - The caller picks the timeout: chat/extraction 30s, planner and
//   summarize 45–60s, audio upload 120s.
const { GROQ_API_KEY, GROQ_API_URL } = require('../config/groq');

const DEFAULT_TIMEOUT_MS = 30000;
const RETRY_DELAY_MS = 500;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isTransientStatus(status) {
  return status === 408 || status === 429 || status >= 500;
}

// Undici fetch throws TypeError for network failures (DNS, refused,
// reset...). An AbortError means OUR timeout fired — not transient.
function isTransientError(err) {
  if (!err || err.name === 'AbortError') return false;
  return err.name === 'TypeError';
}

async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// POST a chat-completions request to Groq and return the parsed JSON.
// `baseUrl` exists so tests can point at a local stub server; in
// production it is always the configured Groq URL.
const DEFAULT_CHAT_MODEL = process.env.GROQ_CHAT_MODEL || 'openai/gpt-oss-120b';

function providerError(message, statusCode) {
  const err = new Error(message);
  if (statusCode) err.statusCode = statusCode;
  err.providerKind =
    statusCode === 401 || statusCode === 403 ? 'auth'
    : statusCode === 429 ? 'rate_limit'
    : statusCode >= 500 ? 'upstream'
    : statusCode ? 'request'
    : 'network';
  return err;
}

async function groqChat({ messages, maxTokens = 500, responseFormat, extra, timeoutMs = DEFAULT_TIMEOUT_MS, retries = 1, baseUrl = GROQ_API_URL, model = DEFAULT_CHAT_MODEL }) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res;
    try {
      res = await fetchWithTimeout(
        `${baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GROQ_API_KEY}` },
          body: JSON.stringify({
            model,
            messages,
            max_tokens: maxTokens,
            ...(responseFormat ? { response_format: responseFormat } : {}),
            ...(extra || {}),
          }),
        },
        timeoutMs
      );
    } catch (err) {
      lastError =
        err && err.name === 'AbortError'
          ? Object.assign(new Error(`Groq request timed out after ${Math.round(timeoutMs / 1000)}s`), { providerKind: 'timeout' })
          : providerError(`Groq request failed: ${err.message}`);
      if (attempt < retries && isTransientError(err)) {
        await sleep(RETRY_DELAY_MS * (attempt + 1));
        continue;
      }
      throw lastError;
    }
    if (!res.ok) {
      const status = res.status;
      if (attempt < retries && isTransientStatus(status)) {
        await res.text().catch(() => {});
        await sleep(RETRY_DELAY_MS * (attempt + 1));
        continue;
      }
      throw providerError(`AI request failed: ${status} ${(await res.text()).slice(0, 300)}`, status);
    }
    return res.json();
  }
  throw lastError || new Error('Groq request failed.');
}


// --- Streaming (Server-Sent Events from the provider) ---
// Groq/OpenAI-compatible streams send lines like:
//   data: {"choices":[{"delta":{"content":"Hel"}}]}
//   data: [DONE]
// parseSseLine is pure so it can be unit-tested without a network.
function parseSseLine(line) {
  const trimmed = (line || '').trim();
  if (!trimmed.startsWith('data:')) return null;
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === '[DONE]') return payload === '[DONE]' ? { done: true, delta: '' } : null;
  try {
    const json = JSON.parse(payload);
    const delta = json.choices?.[0]?.delta?.content || json.choices?.[0]?.message?.content || '';
    return { done: false, delta: typeof delta === 'string' ? delta : '' };
  } catch {
    return null; // a partial/garbled line must not kill the stream
  }
}

// Stream a chat completion, calling onToken(delta) per chunk and
// resolving with the full text. Same timeout/retry discipline as
// groqChat, except a retry is only possible BEFORE the first token:
// once text has reached the user, re-asking would duplicate it.
async function groqChatStream({ messages, maxTokens = 500, extra, timeoutMs = 60000, retries = 1, baseUrl = GROQ_API_URL, model = DEFAULT_CHAT_MODEL, onToken }) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let res;
    try {
      res = await fetchWithTimeout(
        `${baseUrl}/chat/completions`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GROQ_API_KEY}` },
          body: JSON.stringify({ model, messages, max_tokens: maxTokens, stream: true, ...(extra || {}) }),
        },
        timeoutMs
      );
    } catch (err) {
      lastError =
        err && err.name === 'AbortError'
          ? Object.assign(new Error(`Groq request timed out after ${Math.round(timeoutMs / 1000)}s`), { providerKind: 'timeout' })
          : providerError(`Groq request failed: ${err.message}`);
      if (attempt < retries && isTransientError(err)) { await sleep(RETRY_DELAY_MS * (attempt + 1)); continue; }
      throw lastError;
    }
    if (!res.ok) {
      const status = res.status;
      if (attempt < retries && isTransientStatus(status)) {
        await res.text().catch(() => {});
        await sleep(RETRY_DELAY_MS * (attempt + 1));
        continue;
      }
      throw providerError(`AI request failed: ${status} ${(await res.text()).slice(0, 300)}`, status);
    }
    if (!res.body || typeof res.body.getReader !== 'function') {
      // Non-streaming body (very old runtime / stub): read it whole.
      const text = await res.text();
      let full = '';
      for (const line of text.split('\n')) {
        const parsed = parseSseLine(line);
        if (parsed && parsed.delta) { full += parsed.delta; if (onToken) onToken(parsed.delta); }
      }
      return full;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        const parsed = parseSseLine(line);
        if (parsed && parsed.delta) { full += parsed.delta; if (onToken) onToken(parsed.delta); }
      }
    }
    if (buffer.trim()) {
      const parsed = parseSseLine(buffer);
      if (parsed && parsed.delta) { full += parsed.delta; if (onToken) onToken(parsed.delta); }
    }
    return full;
  }
  throw lastError || new Error('Groq request failed.');
}

module.exports = { fetchWithTimeout, groqChat, groqChatStream, parseSseLine, providerError, isTransientStatus, isTransientError, DEFAULT_TIMEOUT_MS, DEFAULT_CHAT_MODEL };

