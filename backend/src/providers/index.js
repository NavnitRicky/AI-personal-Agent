// Modular model-provider architecture.
//
// Chat and transcription go through a provider interface so another
// provider (OpenAI, Anthropic, Gemini, a local model) can be added as
// one new file implementing the same shape, selected with AI_PROVIDER
// in backend/.env. Only Groq is implemented today — the registry says
// so honestly instead of pretending the others exist. Keys stay
// backend-only; the frontend only ever sees status() output.
const { groqProvider } = require('./groqProvider');

const PROVIDERS = {
  groq: groqProvider,
  // Planned, not implemented: openai, anthropic, gemini.
};

function getProvider() {
  const wanted = (process.env.AI_PROVIDER || 'groq').toLowerCase();
  return PROVIDERS[wanted] || groqProvider;
}

// Status for Settings: the active provider in detail, plus which
// providers exist. Never includes any key material.
function providerStatus() {
  const active = getProvider();
  return {
    active: active.id,
    ...active.status(),
    available: Object.keys(PROVIDERS),
  };
}

module.exports = { PROVIDERS, getProvider, providerStatus };
