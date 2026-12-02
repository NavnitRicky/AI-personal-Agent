const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001';

export async function transcribeAudio(audioBlob) {
  const form = new FormData();
  form.append('audio', audioBlob, 'audio.webm');
  const res = await fetch(`${API_URL}/api/voice/transcribe`, { method: 'POST', body: form });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Transcription failed');
  return data.text;
}

export async function sendChatMessage(message, history = []) {
  const res = await fetch(`${API_URL}/api/voice/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, history }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Chat failed');
  return data.reply;
}

// Speak is handled in the browser now (audioService.speakWithBrowserVoice,
// window.speechSynthesis) — free, no TTS API call. The backend
// POST /api/voice/speak endpoint is kept for later use, but the UI does
// not call it.
