const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001';

// "Failed to fetch" is what fetch() throws when the backend is not
// reachable at all (not running, wrong port, crashed). Turn that into
// a message the user can act on instead of a raw browser error.
// Every request also has a timeout (default 60s) so a hung backend
// can never hang the UI forever — chat and transcription pass longer
// limits because the backend's own worst case there is higher.
async function apiFetch(url, options, timeoutMs = 60000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') {
      throw new Error(
        `The backend took longer than ${Math.round(timeoutMs / 1000)}s to answer. It may be stuck — try again, or restart it.`
      );
    }
    throw new Error(
      `Cannot reach the backend at ${API_URL}. Start it first: in a terminal run "npm run dev:backend", wait for "Server is listening on port 5001", then try again.`
    );
  }
  clearTimeout(timer);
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
  // Whisper uploads get 150s: the backend allows 120s for the upload
  // itself, plus margin for the round trip.
  const data = await apiFetch(`${API_URL}/api/voice/transcribe`, { method: 'POST', body: form }, 150000);
  return data.text;
}

export async function sendChatMessage(message, history = [], conversationId = null) {
  // Chat gets 90s: the backend's chat call is 30s + 1 retry at most,
  // plus memory extraction afterwards.
  const data = await apiFetch(`${API_URL}/api/voice/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, history, conversationId }),
  }, 90000);
  // Full response: { reply, memorySuggestion, forgetCandidates }.
  // memorySuggestion is a pending memory the assistant noticed and
  // wants approval for; forgetCandidates are saved memories matching
  // a "forget my ..." request, awaiting confirmation.
  return data;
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

// Personal Memory System — stored in Supabase (backend only; the
// service-role key never reaches this frontend). Memories are only
// used by the AI after you approve them.
export async function getMemoryConfigured() {
  const data = await apiFetch(`${API_URL}/api/memory/configured`);
  return data.configured;
}

export async function listMemories(params = {}) {
  const qs = new URLSearchParams();
  if (params.category) qs.set('category', params.category);
  if (params.status) qs.set('status', params.status);
  if (params.search) qs.set('search', params.search);
  if (params.limit) qs.set('limit', String(params.limit));
  const suffix = qs.toString() ? `?${qs}` : '';
  const data = await apiFetch(`${API_URL}/api/memory${suffix}`);
  return data.memories;
}

export async function createMemory(memory) {
  const data = await apiFetch(`${API_URL}/api/memory`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(memory),
  });
  return data.memory;
}

export async function updateMemory(id, patch) {
  const data = await apiFetch(`${API_URL}/api/memory/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return data.memory;
}

export async function deleteMemory(id) {
  await apiFetch(`${API_URL}/api/memory/${id}`, { method: 'DELETE' });
  return true;
}

// Stage 4 AI Agent — browser automation and web research. Tasks run
// on the backend and are polled for progress; the agent never runs
// in this frontend.
export async function executeAgentTask(instruction) {
  const data = await apiFetch(`${API_URL}/api/agent/execute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ instruction }),
  });
  return data.task;
}

export async function getAgentTask(id) {
  const data = await apiFetch(`${API_URL}/api/agent/tasks/${id}`);
  return data.task;
}

export async function listAgentTasks(limit = 20) {
  const data = await apiFetch(`${API_URL}/api/agent/tasks?limit=${limit}`);
  return data.tasks;
}

export async function cancelAgentTask(id) {
  const data = await apiFetch(`${API_URL}/api/agent/tasks/${id}/cancel`, { method: 'POST' });
  return data.task;
}

export async function approveAgentTask(id) {
  const data = await apiFetch(`${API_URL}/api/agent/tasks/${id}/approve`, { method: 'POST' });
  return data.task;
}

export async function rejectAgentTask(id) {
  const data = await apiFetch(`${API_URL}/api/agent/tasks/${id}/reject`, { method: 'POST' });
  return data.task;
}

// Edit the recipient/message (and subject, for email) of a task that
// is waiting for approval. The backend re-validates the recipient,
// so the card shows the fresh number/address (or the problem) before
// the edited version is approved.
export async function updateAgentTaskDraft(id, { recipient, message, subject }) {
  const data = await apiFetch(`${API_URL}/api/agent/tasks/${id}/draft`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient, message, subject }),
  });
  return data.task;
}

// Email — connection status for Settings → Email. The backend holds
// the account credentials; the frontend only shows whether sending
// is configured and as which account.
export async function getEmailStatus() {
  const data = await apiFetch(`${API_URL}/api/email/status`);
  return data;
}

// WhatsApp — connection management for Settings → WhatsApp. The
// backend holds the session (backend/data/whatsapp-state.json); the
// frontend only shows status and the QR image.
export async function getWhatsappStatus() {
  const data = await apiFetch(`${API_URL}/api/whatsapp/status`);
  return data.whatsapp;
}

export async function connectWhatsapp() {
  const data = await apiFetch(`${API_URL}/api/whatsapp/connect`, { method: 'POST' });
  return data.whatsapp;
}

export async function getWhatsappQr() {
  const data = await apiFetch(`${API_URL}/api/whatsapp/qr`);
  return data.qr;
}

export async function disconnectWhatsapp() {
  const data = await apiFetch(`${API_URL}/api/whatsapp/disconnect`, { method: 'POST' });
  return data.whatsapp;
}

// Speak is handled in the browser now (audioService.speakWithBrowserVoice,
// window.speechSynthesis) — free, no TTS API call. The backend
// POST /api/voice/speak endpoint is kept for later use, but the UI does
// not call it.
