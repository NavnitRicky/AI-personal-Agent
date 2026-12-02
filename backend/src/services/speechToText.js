const { GROQ_API_KEY, GROQ_API_URL, requireApiKey } = require('../config/groq');

// Transcribe an audio buffer with Groq Whisper (free tier).
async function transcribeAudio(buffer, filename = 'audio.webm', mimetype = 'audio/webm') {
  requireApiKey();
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimetype }), filename);
  form.append('model', 'whisper-large-v3-turbo');

  const res = await fetch(`${GROQ_API_URL}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${GROQ_API_KEY}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Transcription failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return data.text || '';
}

module.exports = { transcribeAudio };
