const { GROQ_API_KEY, GROQ_API_URL, requireApiKey } = require('../config/groq');
const { fetchWithTimeout } = require('./groqClient');

// Transcribe an audio buffer with Groq Whisper (free tier).
// 120s timeout for the upload (audio files can be large); no retry —
// re-uploading audio blindly is wasteful, and a failed transcription
// is reported honestly to the user instead.
async function transcribeAudio(buffer, filename = 'audio.webm', mimetype = 'audio/webm') {
  requireApiKey();
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimetype }), filename);
  form.append('model', 'whisper-large-v3-turbo');

  let res;
  try {
    res = await fetchWithTimeout(`${GROQ_API_URL}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${GROQ_API_KEY}` },
      body: form,
    }, 120000);
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('Transcription timed out after 120s.');
    throw err;
  }
  if (!res.ok) throw new Error(`Transcription failed: ${res.status} ${await res.text()}`);
  const data = await res.json();
  return data.text || '';
}

module.exports = { transcribeAudio };
