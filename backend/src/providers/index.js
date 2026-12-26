// Modular model-provider architecture.
//
// Chat and transcription go through a provider interface so another
// provider can be added as one new file implementing the same shape,
// selected with AI_PROVIDER in backend/.env. Implemented: groq
// (default, free), openai, gemini, anthropic (altProviders.js) —
// each needs its own key; without one it reports not-configured
// honestly. Keys stay backend-only; the frontend only ever sees
// status() output.
const { groqProvider } = require('./groqProvider');
const { openaiProvider, geminiProvider, anthropicProvider } = require('./altProviders');

const PROVIDERS = {
  groq: groqProvider,
  openai: openaiProvider,
  gemini: geminiProvider,
  anthropic: anthropicProvider,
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
