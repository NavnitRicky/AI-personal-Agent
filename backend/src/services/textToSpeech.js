const { OPENAI_API_KEY, OPENAI_API_URL, requireApiKey } = require('../config/openai');

// Convert text to speech with OpenAI TTS. Returns an MP3 buffer.
async function textToSpeech(text, voice = 'alloy') {
  requireApiKey();
  if (!text || !text.trim()) throw new Error('Text is required.');

  const res = await fetch(`${OPENAI_API_URL}/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OPENAI_API_KEY}` },
    body: JSON.stringify({ model: 'tts-1', input: text.slice(0, 4000), voice }),
  });
  if (!res.ok) throw new Error(`Text-to-speech failed: ${res.status} ${await res.text()}`);
  return Buffer.from(await res.arrayBuffer());
}

module.exports = { textToSpeech };
