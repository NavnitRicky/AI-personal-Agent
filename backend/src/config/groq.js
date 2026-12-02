// Groq configuration — reads only from env, no keys in code.
// Groq is OpenAI-compatible: same chat / audio endpoints, different base URL.
// Free tier (GroqCloud Free plan): chat and Whisper are free, rate-limited.
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
const GROQ_API_URL = 'https://api.groq.com/openai/v1';

function requireApiKey() {
  if (!GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is not set. Copy backend/.env.example to backend/.env and add your free Groq key from console.groq.com.');
  }
}

module.exports = { GROQ_API_KEY, GROQ_API_URL, requireApiKey };
