const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001';

export async function transcribeAudio(audioBlob) {
  const form = new FormData();
  form.append('audio', audioBlob, 'audio.webm');
  const res = await fetch(`${API_URL}/api/voice/transcribe`, { method: 'POST', body: form });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Transcription failed');
  return data.text;
}

export async function sendChatMessage(message, history = [], conversationId = null) {
  const res = await fetch(`${API_URL}/api/voice/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, history, conversationId }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Chat failed');
  return data.reply;
}

// Saved chat history — stored on the backend in backend/data/history.json
// (gitignored, never pushed to GitHub).
export async function listConversations() {
  const res = await fetch(`${API_URL}/api/history`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Could not load saved chats');
  return data.conversations;
}

export async function getConversation(id) {
  const res = await fetch(`${API_URL}/api/history/${id}`);
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Could not load that chat');
  return data.conversation;
}

export async function saveConversation(conversation) {
  const res = await fetch(`${API_URL}/api/history`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(conversation),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Could not save that chat');
  return data.conversation;
}

export async function deleteConversation(id) {
  const res = await fetch(`${API_URL}/api/history/${id}`, { method: 'DELETE' });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Could not delete that chat');
  return true;
}

// Speak is handled in the browser now (audioService.speakWithBrowserVoice,
// window.speechSynthesis) — free, no TTS API call. The backend
// POST /api/voice/speak endpoint is kept for later use, but the UI does
// not call it.
