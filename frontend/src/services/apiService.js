const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001';

// "Failed to fetch" is what fetch() throws when the backend is not
// reachable at all (not running, wrong port, crashed). Turn that into
// a message the user can act on instead of a raw browser error.
async function apiFetch(url, options) {
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error(
      `Cannot reach the backend at ${API_URL}. Start it first: in a terminal run "npm run dev:backend", wait for "Server is listening on port 5001", then try again.`
    );
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    if (!res.ok) throw new Error(`Backend error (${res.status}). Is the backend running?`);
  }
  if (!res.ok) throw new Error(data.message || 'Backend request failed');
  return data;
}

export async function checkBackendHealth() {
  try {
    const data = await apiFetch(`${API_URL}/api/health`);
    return data.status === 'OK';
  } catch {
    return false;
  }
}

export async function transcribeAudio(audioBlob) {
  const form = new FormData();
  form.append('audio', audioBlob, 'audio.webm');
  const data = await apiFetch(`${API_URL}/api/voice/transcribe`, { method: 'POST', body: form });
  return data.text;
}

export async function sendChatMessage(message, history = [], conversationId = null) {
  const data = await apiFetch(`${API_URL}/api/voice/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, history, conversationId }),
  });
  return data.reply;
}

// Saved chat history — stored on the backend in backend/data/history.json
// (gitignored, never pushed to GitHub).
export async function listConversations() {
  const data = await apiFetch(`${API_URL}/api/history`);
  return data.conversations;
}

export async function getConversation(id) {
  const data = await apiFetch(`${API_URL}/api/history/${id}`);
  return data.conversation;
}

export async function saveConversation(conversation) {
  const data = await apiFetch(`${API_URL}/api/history`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(conversation),
  });
  return data.conversation;
}

export async function deleteConversation(id) {
  await apiFetch(`${API_URL}/api/history/${id}`, { method: 'DELETE' });
  return true;
}

// Speak is handled in the browser now (audioService.speakWithBrowserVoice,
// window.speechSynthesis) — free, no TTS API call. The backend
// POST /api/voice/speak endpoint is kept for later use, but the UI does
// not call it.
