const { OPENAI_API_KEY, OPENAI_API_URL, requireApiKey } = require('../config/openai');

// Transcribe an audio buffer with OpenAI Whisper.
async function transcribeAudio(buffer, filename = 'audio.webm', mimetype = 'audio/webm') {
  requireApiKey();
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimetype }), filename);
  form.append('model', 'whisper-1');

  const res = await fetch(`${OPENAI_API_URL}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Transcription failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return data.text || '';
}

module.exports = { transcribeAudio };
