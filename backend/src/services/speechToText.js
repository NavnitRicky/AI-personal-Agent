// Speech-to-text via the active model provider (Groq Whisper today).
const { getProvider } = require('../providers');

async function transcribeAudio(buffer, filename = 'audio.webm', mimetype = 'audio/webm') {
  return getProvider().transcribe(buffer, filename, mimetype);
}

module.exports = { transcribeAudio };
