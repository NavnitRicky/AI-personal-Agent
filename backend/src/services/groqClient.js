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
async function groqChat({ messages, maxTokens = 500, responseFormat, extra, timeoutMs = DEFAULT_TIMEOUT_MS, retries = 1, baseUrl = GROQ_API_URL }) {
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
            model: 'openai/gpt-oss-120b',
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
          ? new Error(`Groq request timed out after ${Math.round(timeoutMs / 1000)}s`)
          : new Error(`Groq request failed: ${err.message}`);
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
      throw new Error(`AI request failed: ${status} ${await res.text()}`);
    }
    return res.json();
  }
  throw lastError || new Error('Groq request failed.');
}

module.exports = { fetchWithTimeout, groqChat, isTransientStatus, isTransientError, DEFAULT_TIMEOUT_MS };
