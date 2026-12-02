// OpenAI configuration — reads only from env, no keys in code.
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const OPENAI_API_URL = 'https://api.openai.com/v1';

function requireApiKey() {
  if (!OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is not set. Copy backend/.env.example to backend/.env and add your key.');
  }
}

module.exports = { OPENAI_API_KEY, OPENAI_API_URL, requireApiKey };
