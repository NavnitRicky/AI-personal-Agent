// Groq implementation of the model-provider interface.
//
// Interface every provider implements (see providers/index.js):
//   id, label
//   isConfigured()            -> boolean (key present; NOT proof it works)
//   status()                  -> honest status object for Settings
//   chat({messages, maxTokens, responseFormat, extra, timeoutMs, retries})
//                             -> { content, model, provider }
//   chatStream({...same, onToken}) -> { content, model, provider }
//   transcribe(buffer, filename, mimetype) -> text
//
// Keys are backend-only (backend/.env). Status never includes the key.
// `configured` only means a key is present; `lastError`/`lastSuccessAt`
// record what actually happened on real calls, so an invalid key is
// surfaced as degraded instead of silently falling back.
const { GROQ_API_KEY, GROQ_API_URL, requireApiKey } = require('../config/groq');
const groqClient = require('../services/groqClient');

const CHAT_MODEL = process.env.GROQ_CHAT_MODEL || 'openai/gpt-oss-120b';
const TRANSCRIBE_MODEL = process.env.GROQ_TRANSCRIBE_MODEL || 'whisper-large-v3-turbo';

let lastError = null; // { kind, message, at }
let lastSuccessAt = null;

function classifyError(err) {
  if (err && err.providerKind) return err.providerKind;
  const msg = (err && err.message) || '';
  if (/not set/i.test(msg)) return 'not_configured';
  if (/timed out/i.test(msg)) return 'timeout';
  if (/\b401\b|\b403\b|invalid api key/i.test(msg)) return 'auth';
  if (/\b429\b/.test(msg)) return 'rate_limit';
  return 'network';
}

// Short, safe description for the UI — never the key, never a raw
// upstream body dump.
function describeError(err) {
  const kind = classifyError(err);
  const messages = {
    auth: 'Groq rejected the API key (invalid or revoked). Check GROQ_API_KEY in backend/.env.',
    rate_limit: 'Groq rate limit reached — wait a moment and try again.',
    timeout: 'Groq took too long to answer.',
    not_configured: 'GROQ_API_KEY is not set in backend/.env.',
    upstream: 'Groq had a server error.',
    request: 'Groq rejected the request.',
    network: 'Could not reach Groq (network error).',
  };
  return { kind, message: messages[kind] || messages.network };
}

function recordSuccess() {
  lastSuccessAt = new Date().toISOString();
  lastError = null;
}
function recordFailure(err) {
  const { kind, message } = describeError(err);
  lastError = { kind, message, at: new Date().toISOString() };
  return lastError;
}

const groqProvider = {
  id: 'groq',
  label: 'Groq (free tier)',
  chatModel: CHAT_MODEL,
  transcriptionModel: TRANSCRIBE_MODEL,

  isConfigured() {
    return Boolean(GROQ_API_KEY);
  },

  status() {
    return {
      id: 'groq',
      label: this.label,
      configured: this.isConfigured(),
      chatModel: CHAT_MODEL,
      transcriptionModel: TRANSCRIBE_MODEL,
      // Degraded = configured but the last real call failed on auth,
      // i.e. the key is present but does not work. Other failures
      // (rate limit, network) are reported but not "degraded".
      degraded: Boolean(lastError && lastError.kind === 'auth'),
      lastError,
      lastSuccessAt,
    };
  },

  async chat({ messages, maxTokens = 500, responseFormat, extra, timeoutMs = 30000, retries = 1 }) {
    requireApiKey();
    try {
      const data = await groqClient.groqChat({
        messages, maxTokens, responseFormat, extra, timeoutMs, retries, model: CHAT_MODEL,
      });
      recordSuccess();
      return { content: data.choices?.[0]?.message?.content?.trim() || '', model: CHAT_MODEL, provider: 'groq' };
    } catch (err) {
      recordFailure(err);
      throw err;
    }
  },

  async chatStream({ messages, maxTokens = 500, extra, timeoutMs = 60000, retries = 1, onToken }) {
    requireApiKey();
    if (typeof groqClient.groqChatStream !== 'function') {
      // Older/stubbed client without streaming: fall back to a single
      // non-streaming call and deliver it as one chunk — still honest,
      // the caller gets the real reply, just not token by token.
      const { content } = await this.chat({ messages, maxTokens, extra, timeoutMs, retries });
      if (content && onToken) onToken(content);
      return { content, model: CHAT_MODEL, provider: 'groq', streamed: false };
    }
    try {
      const content = await groqClient.groqChatStream({
        messages, maxTokens, extra, timeoutMs, retries, model: CHAT_MODEL, onToken,
      });
      recordSuccess();
      return { content: (content || '').trim(), model: CHAT_MODEL, provider: 'groq', streamed: true };
    } catch (err) {
      recordFailure(err);
      throw err;
    }
  },

  // Transcribe an audio buffer with Groq Whisper. 120s timeout for the
  // upload; no retry — re-uploading audio blindly is wasteful, and a
  // failed transcription is reported honestly instead.
  async transcribe(buffer, filename = 'audio.webm', mimetype = 'audio/webm') {
    requireApiKey();
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mimetype }), filename);
    form.append('model', TRANSCRIBE_MODEL);
    let res;
    try {
      res = await groqClient.fetchWithTimeout(`${GROQ_API_URL}/audio/transcriptions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${GROQ_API_KEY}` },
        body: form,
      }, 120000);
    } catch (err) {
      recordFailure(err);
      if (err && err.name === 'AbortError') throw new Error('Transcription timed out after 120s.');
      throw err;
    }
    if (!res.ok) {
      const status = res.status;
      const body = (await res.text()).slice(0, 300);
      const err = new Error(`Transcription failed: ${status} ${body}`);
      err.statusCode = status;
      err.providerKind = status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate_limit' : 'upstream';
      recordFailure(err);
      throw err;
    }
    const data = await res.json();
    recordSuccess();
    return data.text || '';
  },
};

module.exports = { groqProvider, classifyError, describeError, CHAT_MODEL, TRANSCRIBE_MODEL };
