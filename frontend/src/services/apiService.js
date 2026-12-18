import { createSseParser } from '../utils/sse.js';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5001';

// "Failed to fetch" is what fetch() throws when the backend is not
// reachable at all (not running, wrong port, crashed). Turn that into
// a message the user can act on instead of a raw browser error.
// Every request also has a timeout (default 60s) so a hung backend
// can never hang the UI forever — chat and transcription pass longer
// limits because the backend's own worst case there is higher.
// Phase 3 auth: the session lives in an httpOnly cookie the browser
// sends automatically (credentials: 'include'); JS never sees or
// stores the token. Every request carries the client header the
// backend's CSRF guard requires for cookie-authenticated mutations.
// A 401 from a non-auth endpoint means the session expired or was
// revoked — App listens for this event and shows the login screen.
export const UNAUTHORIZED_EVENT = 'mypersonalai:unauthorized';

function authHeaders(options) {
  return { 'X-MyPersonalAI-Client': 'web', ...(options?.headers || {}) };
}

async function apiFetch(url, options, timeoutMs = 60000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      ...options,
      credentials: 'include',
      headers: authHeaders(options),
      signal: controller.signal,
    });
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
  if (!res.ok) {
    if (res.status === 401 && !url.includes('/api/auth/')) {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    const err = new Error(data.message || 'Backend request failed');
    err.status = res.status;
    err.data = data; // e.g. memory duplicate (409) carries the existing memory
    throw err;
  }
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

// Streaming chat: tokens arrive via onToken(delta); resolves with
// the same shape as sendChatMessage. Throws with err.beforeTokens
// set when nothing was received yet (caller may fall back to the
// non-streaming path); an abort throws err.name === 'AbortError'
// with err.partial holding whatever text already arrived.
export async function sendChatMessageStream(message, history = [], conversationId = null, { onToken, signal } = {}) {
  let res;
  try {
    res = await fetch(`${API_URL}/api/voice/chat/stream`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-MyPersonalAI-Client': 'web' },
      body: JSON.stringify({ message, history, conversationId }),
      signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw err;
    const e = new Error(
      `Cannot reach the backend at ${API_URL}. Start it first: in a terminal run "npm run dev:backend", then try again.`
    );
    e.beforeTokens = true;
    e.fallbackOk = true; // transport failure — non-streaming may work
    throw e;
  }
  if (!res.ok || !res.body) {
    if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    const e = new Error(`Streaming chat unavailable (${res.status}).`);
    e.beforeTokens = true;
    e.fallbackOk = res.status === 404 || res.status === 501; // old backend without streaming
    e.status = res.status;
    throw e;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser();
  let partial = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const { event, data } of parser.push(decoder.decode(value, { stream: true }))) {
        if (event === 'token' && data.delta) {
          partial += data.delta;
          if (onToken) onToken(data.delta, partial);
        } else if (event === 'done') {
          return data;
        } else if (event === 'error') {
          const e = new Error(data.message || 'Something went wrong.');
          e.beforeTokens = partial.length === 0;
          e.partial = partial;
          throw e;
        }
      }
    }
  } catch (err) {
    if (err && err.name === 'AbortError') err.partial = partial;
    throw err;
  }
  const e = new Error('The reply stream ended unexpectedly.');
  e.beforeTokens = partial.length === 0;
  e.partial = partial;
  throw e;
}

// AI provider status for Settings (configured/degraded/models).
export async function getProviderStatus() {
  const data = await apiFetch(`${API_URL}/api/providers/status`);
  return data.provider;
}

// Saved chat history — stored on the backend in backend/data/history.json
// (gitignored, never pushed to GitHub).
export async function listConversations(query = '') {
  const suffix = query && query.trim() ? `?q=${encodeURIComponent(query.trim())}` : '';
  const data = await apiFetch(`${API_URL}/api/history${suffix}`);
  return data.conversations;
}

export async function renameConversation(id, title) {
  const data = await apiFetch(`${API_URL}/api/history/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  return data.conversation;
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

export async function retryAgentTask(id) {
  const data = await apiFetch(`${API_URL}/api/agent/tasks/${id}/retry`, { method: 'POST' });
  return data.task;
}

// Edit the recipient/message (and subject, for email) of a task that
// is waiting for approval. The backend re-validates the recipient,
// so the card shows the fresh number/address (or the problem) before
// the edited version is approved.
export async function updateAgentTaskDraft(id, { recipient, message, subject, cc, bcc }) {
  const data = await apiFetch(`${API_URL}/api/agent/tasks/${id}/draft`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient, message, subject, cc, bcc }),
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

export async function reconnectWhatsapp() {
  const data = await apiFetch(`${API_URL}/api/whatsapp/reconnect`, { method: 'POST' });
  return data.whatsapp;
}

export async function getWhatsappHistory(limit = 50) {
  const data = await apiFetch(`${API_URL}/api/whatsapp/history?limit=${limit}`);
  return data.history;
}

// --- Email workspace (Phase 2) ---
const jsonPost = (path, body, method = 'POST') =>
  apiFetch(`${API_URL}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  }, 120000);

export async function getEmailFolders() {
  const data = await apiFetch(`${API_URL}/api/email/folders`);
  return data.folders;
}
export async function listEmailMessages(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '' && v !== false) qs.set(k, String(v === true ? 1 : v));
  }
  const data = await apiFetch(`${API_URL}/api/email/messages?${qs}`, undefined, 120000);
  return data;
}
export async function getEmailMessage(folder, uid) {
  const data = await apiFetch(`${API_URL}/api/email/messages/${uid}?folder=${encodeURIComponent(folder)}`, undefined, 120000);
  return data.message;
}
export function emailAttachmentUrl(folder, uid, index) {
  return `${API_URL}/api/email/messages/${uid}/attachments/${index}?folder=${encodeURIComponent(folder)}`;
}
export async function previewEmailAction(payload) {
  return jsonPost('/api/email/messages/action/preview', payload);
}
export async function applyEmailAction(payload) {
  return jsonPost('/api/email/messages/action', payload);
}
export async function previewEmailSend(payload) {
  return jsonPost('/api/email/send/preview', payload);
}
export async function sendEmailDirect(payload) {
  return jsonPost('/api/email/send', payload);
}
export async function listEmailDrafts() {
  const data = await apiFetch(`${API_URL}/api/email/drafts`);
  return data.drafts;
}
export async function createEmailDraft(payload) {
  const data = await jsonPost('/api/email/drafts', payload);
  return data.draft;
}
export async function getEmailDraft(id) {
  const data = await apiFetch(`${API_URL}/api/email/drafts/${id}`);
  return data.draft;
}
export async function updateEmailDraft(id, payload) {
  const data = await jsonPost(`/api/email/drafts/${id}`, payload, 'PATCH');
  return data.draft;
}
export async function deleteEmailDraft(id) {
  return apiFetch(`${API_URL}/api/email/drafts/${id}`, { method: 'DELETE' });
}
export async function previewDraftSend(id) {
  return jsonPost(`/api/email/drafts/${id}/send/preview`, {});
}
export async function sendEmailDraft(id, approvalToken) {
  return jsonPost(`/api/email/drafts/${id}/send`, { approvalToken });
}
export async function summarizeEmailMessages(folder, uids, instruction = '') {
  return jsonPost('/api/email/summarize', { folder, uids, instruction });
}
export async function composeAssistEmail(payload) {
  return jsonPost('/api/email/compose-assist', payload);
}
export async function getEmailHistory(limit = 50) {
  const data = await apiFetch(`${API_URL}/api/email/history?limit=${limit}`);
  return data.history;
}
export async function startGmailOAuth() {
  const data = await apiFetch(`${API_URL}/api/email/oauth/start`);
  return data.url;
}
export async function disconnectGmailOAuth() {
  return jsonPost('/api/email/oauth/disconnect', {});
}

// Speak is handled in the browser now (audioService.speakWithBrowserVoice,
// window.speechSynthesis) — free, no TTS API call. The backend
// POST /api/voice/speak endpoint is kept for later use, but the UI does
// not call it.


// --- Accounts (Phase 3) ---
// Registration returns a recoveryCode exactly once — the UI shows it
// with a save-it-now warning; the backend stores only its hash.
export async function getAuthStatus() {
  return apiFetch(`${API_URL}/api/auth/status`);
}

export async function registerAccount({ email, password, name }) {
  return apiFetch(`${API_URL}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, name }),
  });
}

export async function loginAccount({ email, password }) {
  return apiFetch(`${API_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
}

export async function logoutAccount() {
  return apiFetch(`${API_URL}/api/auth/logout`, { method: 'POST' });
}

export async function changePassword({ currentPassword, newPassword }) {
  return apiFetch(`${API_URL}/api/auth/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
}

export async function resetWithRecoveryCode({ email, recoveryCode, newPassword }) {
  return apiFetch(`${API_URL}/api/auth/reset/recovery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, recoveryCode, newPassword }),
  });
}

export async function requestEmailReset(email) {
  return apiFetch(`${API_URL}/api/auth/reset/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  });
}

export async function resetWithEmailToken({ token, newPassword }) {
  return apiFetch(`${API_URL}/api/auth/reset/email`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, newPassword }),
  });
}

export async function listSessions() {
  const data = await apiFetch(`${API_URL}/api/auth/sessions`);
  return data.sessions;
}

export async function revokeSession(id) {
  return apiFetch(`${API_URL}/api/auth/sessions/${id}`, { method: 'DELETE' });
}

export async function revokeOtherSessions() {
  return apiFetch(`${API_URL}/api/auth/sessions/revoke-all`, { method: 'POST' });
}

// --- Calendar, reminders, tasks (Phase 4) ---
export async function getCalendarStatus() {
  return apiFetch(`${API_URL}/api/calendar/status`);
}
export async function startCalendarOAuth() {
  const data = await apiFetch(`${API_URL}/api/calendar/oauth/start`);
  return data.url;
}
export async function disconnectCalendarOAuth() {
  return jsonPost('/api/calendar/oauth/disconnect', {});
}
export async function listCalendars() {
  const data = await apiFetch(`${API_URL}/api/calendar/calendars`, undefined, 60000);
  return data.calendars;
}
export async function getAgenda(range = 'today', calendarId = 'primary') {
  return apiFetch(`${API_URL}/api/calendar/agenda?range=${range}&calendarId=${encodeURIComponent(calendarId)}`, undefined, 60000);
}
export async function searchCalendarEvents(q, calendarId = 'primary') {
  const data = await apiFetch(`${API_URL}/api/calendar/events?q=${encodeURIComponent(q)}&calendarId=${encodeURIComponent(calendarId)}`, undefined, 60000);
  return data.events;
}
export async function previewCalendarMutation(payload) {
  return jsonPost('/api/calendar/events/preview', payload);
}
export async function createCalendarEvent(payload) {
  return jsonPost('/api/calendar/events', payload);
}
export async function updateCalendarEvent(id, payload) {
  return jsonPost(`/api/calendar/events/${encodeURIComponent(id)}`, payload, 'PATCH');
}
export async function cancelCalendarEvent(id, payload) {
  return jsonPost(`/api/calendar/events/${encodeURIComponent(id)}/cancel`, payload);
}
export async function listReminders(params = {}) {
  const qs = new URLSearchParams(params);
  const data = await apiFetch(`${API_URL}/api/reminders?${qs}`);
  return data;
}
export async function createReminder(payload) {
  const data = await jsonPost('/api/reminders', payload);
  return data.reminder;
}
export async function updateReminder(id, payload) {
  const data = await jsonPost(`/api/reminders/${id}`, payload, 'PATCH');
  return data.reminder;
}
export async function deleteReminder(id) {
  return apiFetch(`${API_URL}/api/reminders/${id}`, { method: 'DELETE' });
}
export async function completeReminder(id) {
  const data = await jsonPost(`/api/reminders/${id}/complete`, {});
  return data.reminder;
}
export async function snoozeReminder(id, minutes = 10) {
  const data = await jsonPost(`/api/reminders/${id}/snooze`, { minutes });
  return data.reminder;
}
export async function listLocalTasks(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) qs.set(k, String(v));
  return apiFetch(`${API_URL}/api/tasks?${qs}`);
}
export async function createLocalTask(payload) {
  const data = await jsonPost('/api/tasks', payload);
  return data.task;
}
export async function updateLocalTask(id, payload) {
  const data = await jsonPost(`/api/tasks/${id}`, payload, 'PATCH');
  return data.task;
}
export async function deleteLocalTask(id) {
  return apiFetch(`${API_URL}/api/tasks/${id}`, { method: 'DELETE' });
}
export async function listNotifications(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '' && v !== false) qs.set(k, String(v === true ? 1 : v));
  }
  return apiFetch(`${API_URL}/api/notifications?${qs}`);
}
export async function markNotificationRead(id) {
  return jsonPost(`/api/notifications/${id}/read`, {});
}
export async function markAllNotificationsRead() {
  return jsonPost('/api/notifications/read-all', {});
}
export async function listActivity(limit = 100) {
  const data = await apiFetch(`${API_URL}/api/activity?limit=${limit}`);
  return data.activity;
}
// Phase 9 Activity Centre: paginated/filtered activity page
// ({ activity, total, hasMore, limit, offset }).
export async function listActivityPage(params = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  return apiFetch(`${API_URL}/api/activity?${qs}`);
}
// Phase 9 unified integration status (shell dots/dashboard/Settings).
export async function getIntegrations() {
  return apiFetch(`${API_URL}/api/integrations`);
}
export async function getAccountSettings() {
  const data = await apiFetch(`${API_URL}/api/settings`);
  return data.settings;
}
export async function updateAccountSettings(payload) {
  const data = await jsonPost('/api/settings', payload, 'PATCH');
  return data.settings;
}

// --- Instagram + YouTube (Phase 5) ---
// Every number shown comes from the backend's real Meta/Google API
// responses; publishing/uploading go through preview -> approval
// token -> execute, exactly like calendar/email mutations.
export async function getInstagramStatus() {
  const data = await apiFetch(`${API_URL}/api/instagram/status`);
  return data.instagram;
}
export async function startInstagramOAuth() {
  const data = await apiFetch(`${API_URL}/api/instagram/oauth/start`);
  return data.url;
}
export async function disconnectInstagram() {
  return jsonPost('/api/instagram/oauth/disconnect', {});
}
export async function getInstagramAccount() {
  const data = await apiFetch(`${API_URL}/api/instagram/account`, undefined, 60000);
  return data.account;
}
export async function listInstagramMedia(limit = 25) {
  const data = await apiFetch(`${API_URL}/api/instagram/media?limit=${limit}`, undefined, 60000);
  return data.media;
}
export async function getInstagramInsights() {
  const data = await apiFetch(`${API_URL}/api/instagram/insights`, undefined, 60000);
  return data.insights;
}
export async function getInstagramPerformance() {
  const data = await apiFetch(`${API_URL}/api/instagram/performance`, undefined, 90000);
  return data.performance;
}
export async function generateInstagramCaption(payload) {
  const data = await jsonPost('/api/instagram/generate/caption', payload);
  return data.result;
}
export async function generateHashtags(payload) {
  const data = await jsonPost('/api/instagram/generate/hashtags', payload);
  return data.result;
}
export async function generateContentIdeas(platform, payload) {
  const data = await jsonPost(`/api/${platform}/generate/ideas`, payload);
  return data.result;
}
export async function draftSocialComment(platform, payload) {
  const data = await jsonPost(`/api/${platform}/generate/comment-draft`, payload);
  return data.result;
}
export async function listSocialDrafts(platform) {
  const data = await apiFetch(`${API_URL}/api/${platform}/drafts`);
  return data.drafts;
}
export async function createSocialDraft(platform, payload) {
  const data = await jsonPost(`/api/${platform}/drafts`, payload);
  return data.draft;
}
export async function deleteSocialDraft(platform, id) {
  return apiFetch(`${API_URL}/api/${platform}/drafts/${id}`, { method: 'DELETE' });
}
export async function previewInstagramPublish(payload) {
  return jsonPost('/api/instagram/publish/preview', payload);
}
export async function publishInstagram(payload) {
  return jsonPost('/api/instagram/publish', payload);
}
export async function getInstagramHistory() {
  const data = await apiFetch(`${API_URL}/api/instagram/history`);
  return data.history;
}

export async function getYouTubeStatus() {
  const data = await apiFetch(`${API_URL}/api/youtube/status`);
  return data.youtube;
}
export async function startYouTubeOAuth() {
  const data = await apiFetch(`${API_URL}/api/youtube/oauth/start`);
  return data.url;
}
export async function disconnectYouTube() {
  return jsonPost('/api/youtube/oauth/disconnect', {});
}
export async function getYouTubeChannel() {
  const data = await apiFetch(`${API_URL}/api/youtube/channel`, undefined, 60000);
  return data.channel;
}
export async function listYouTubeVideos(limit = 25) {
  return apiFetch(`${API_URL}/api/youtube/videos?limit=${limit}`, undefined, 60000);
}
export async function searchYouTubeVideos(q) {
  return apiFetch(`${API_URL}/api/youtube/videos/search?q=${encodeURIComponent(q)}`, undefined, 60000);
}
export async function getYouTubeAnalytics() {
  const data = await apiFetch(`${API_URL}/api/youtube/analytics`, undefined, 60000);
  return data.analytics;
}
export async function getYouTubePerformance() {
  const data = await apiFetch(`${API_URL}/api/youtube/performance`, undefined, 90000);
  return data.performance;
}
export async function generateYouTubeMetadata(payload) {
  return jsonPost('/api/youtube/generate/metadata', payload);
}
// Multipart preview: the file goes to the backend, which hashes it
// and binds the approval token to the exact bytes + metadata.
export async function previewYouTubeUpload(file, metadata) {
  const form = new FormData();
  form.append('video', file);
  for (const [k, v] of Object.entries(metadata)) {
    form.append(k, Array.isArray(v) ? JSON.stringify(v) : String(v ?? ''));
  }
  return apiFetch(`${API_URL}/api/youtube/upload/preview`, { method: 'POST', body: form }, 600000);
}
export async function startYouTubeUpload(payload) {
  return jsonPost('/api/youtube/upload', payload);
}
export async function getYouTubeUploadJob(jobId) {
  const data = await apiFetch(`${API_URL}/api/youtube/upload/${encodeURIComponent(jobId)}`);
  return data.job;
}
export async function previewYouTubeMetadataUpdate(videoId, payload) {
  return jsonPost(`/api/youtube/videos/${encodeURIComponent(videoId)}/metadata/preview`, payload);
}
export async function updateYouTubeMetadata(videoId, payload) {
  return jsonPost(`/api/youtube/videos/${encodeURIComponent(videoId)}/metadata`, payload, 'PUT');
}
export async function previewYouTubeThumbnail(videoId, file) {
  const form = new FormData();
  form.append('thumbnail', file);
  return apiFetch(`${API_URL}/api/youtube/videos/${encodeURIComponent(videoId)}/thumbnail/preview`, { method: 'POST', body: form }, 120000);
}
export async function setYouTubeThumbnail(videoId, payload) {
  return jsonPost(`/api/youtube/videos/${encodeURIComponent(videoId)}/thumbnail`, payload);
}
export async function getYouTubeHistory() {
  const data = await apiFetch(`${API_URL}/api/youtube/history`);
  return data.history;
}

// --- Developer Assistant (Phase 6) ---
// Per-account project allowlist; edits/commands/git writes go
// through preview -> bound approval token -> execute, exactly like
// email/calendar/social mutations. Secret files are refused by the
// backend and surfaced as errors here.
export async function listDevProjects() {
  return apiFetch(`${API_URL}/api/dev/projects`);
}
export async function addDevProject(payload) {
  const data = await jsonPost('/api/dev/projects', payload);
  return data.project;
}
export async function removeDevProject(id) {
  return apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
export async function getDevTree(id) {
  return apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/tree`);
}
export async function getDevFile(id, path) {
  const data = await apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`);
  return data.file;
}
export async function searchDevCode(id, q, regex = false) {
  return apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/search?q=${encodeURIComponent(q)}${regex ? '&regex=1' : ''}`);
}
export async function analyseDevProject(id) {
  const data = await apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/analyse`);
  return data.analysis;
}
export async function getDevCommands(id) {
  return apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/commands`);
}
export async function previewDevEdit(id, payload) {
  const data = await jsonPost(`/api/dev/projects/${encodeURIComponent(id)}/edit/preview`, payload);
  return data.preview;
}
export async function applyDevEdit(id, payload) {
  const data = await jsonPost(`/api/dev/projects/${encodeURIComponent(id)}/edit`, payload);
  return data.result;
}
export async function suggestDevEdit(id, payload) {
  const data = await apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/suggest-edit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }, 90000);
  return data.preview;
}
export async function previewDevCommand(id, payload) {
  const data = await jsonPost(`/api/dev/projects/${encodeURIComponent(id)}/command/preview`, payload);
  return data.preview;
}
export async function runDevCommand(id, payload) {
  const data = await apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/command`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }, 330000);
  return data.result;
}
export async function getDevGitStatus(id) {
  const data = await apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/git/status`);
  return data.status;
}
export async function getDevGitDiff(id, staged = false) {
  return apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/git/diff${staged ? '?staged=1' : ''}`);
}
export async function getDevGitLog(id, limit = 20) {
  return apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/git/log?limit=${limit}`);
}
export async function previewDevGitCommit(id, payload) {
  const data = await jsonPost(`/api/dev/projects/${encodeURIComponent(id)}/git/commit/preview`, payload);
  return data.preview;
}
export async function devGitCommit(id, payload) {
  const data = await jsonPost(`/api/dev/projects/${encodeURIComponent(id)}/git/commit`, payload);
  return data.result;
}
export async function previewDevGitBranch(id, payload) {
  const data = await jsonPost(`/api/dev/projects/${encodeURIComponent(id)}/git/branch/preview`, payload);
  return data.preview;
}
export async function devGitBranch(id, payload) {
  const data = await jsonPost(`/api/dev/projects/${encodeURIComponent(id)}/git/branch`, payload);
  return data.result;
}
export async function previewDevGitPush(id, payload) {
  const data = await jsonPost(`/api/dev/projects/${encodeURIComponent(id)}/git/push/preview`, payload);
  return data.preview;
}
export async function devGitPush(id, payload) {
  const data = await apiFetch(`${API_URL}/api/dev/projects/${encodeURIComponent(id)}/git/push`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }, 200000);
  return data.result;
}
export async function devCodeAssist(payload) {
  const data = await apiFetch(`${API_URL}/api/dev/assist`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }, 90000);
  return data.result;
}

// --- Documents & Files (Phase 7) ---
// Per-account library; delete/move/rename/purge/overwrite go through
// preview -> bound approval token -> execute. Downloads are fetched
// as blobs so the session cookie + CSRF header ride along.
export async function listDocuments({ folderId, tag, trash } = {}) {
  const params = new URLSearchParams();
  if (folderId) params.set('folderId', folderId);
  if (tag) params.set('tag', tag);
  if (trash) params.set('trash', '1');
  const qs = params.toString();
  return apiFetch(`${API_URL}/api/documents${qs ? `?${qs}` : ''}`);
}
export async function uploadDocument(file, { folderId, tags } = {}) {
  const form = new FormData();
  form.append('file', file);
  if (folderId) form.append('folderId', folderId);
  if (tags?.length) form.append('tags', JSON.stringify(tags));
  const data = await apiFetch(`${API_URL}/api/documents/upload`, { method: 'POST', body: form }, 180000);
  return data.document;
}
export async function searchDocuments(q) {
  return apiFetch(`${API_URL}/api/documents/search?q=${encodeURIComponent(q)}`);
}
export async function getDocument(id) {
  return apiFetch(`${API_URL}/api/documents/${encodeURIComponent(id)}`);
}
async function downloadBlob(path, fallbackName) {
  const res = await fetch(`${API_URL}${path}`, {
    credentials: 'include',
    headers: authHeaders(),
  });
  if (!res.ok) {
    let message = `Download failed (${res.status}).`;
    try { message = (await res.json()).message || message; } catch { /* keep */ }
    if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    throw new Error(message);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = disposition.match(/filename\*=UTF-8''([^;]+)/);
  const name = match ? decodeURIComponent(match[1]) : fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return name;
}
export async function downloadDocument(id, name) {
  return downloadBlob(`/api/documents/${encodeURIComponent(id)}/download`, name || 'document');
}
export async function exportDocument(id, format, name) {
  return downloadBlob(`/api/documents/${encodeURIComponent(id)}/export?format=${encodeURIComponent(format)}`, name || `document.${format}`);
}
export async function summariseDocument(id) {
  const data = await apiFetch(`${API_URL}/api/documents/${encodeURIComponent(id)}/summarise`, { method: 'POST' }, 90000);
  return data.result;
}
export async function documentKeyInfo(id) {
  const data = await apiFetch(`${API_URL}/api/documents/${encodeURIComponent(id)}/key-info`, { method: 'POST' }, 90000);
  return data.result;
}
export async function askDocuments(payload) {
  const data = await apiFetch(`${API_URL}/api/documents/ask`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  }, 90000);
  return data.result;
}
export async function compareDocuments(documentIds) {
  const data = await apiFetch(`${API_URL}/api/documents/compare`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ documentIds }),
  }, 90000);
  return data.result;
}
export async function generateDocument(payload) {
  const data = await jsonPost('/api/documents/generate', payload);
  return data.document;
}
export async function createDocumentFolder(name) {
  const data = await jsonPost('/api/documents/folders', { name });
  return data.folder;
}
export async function deleteDocumentFolder(id) {
  const data = await apiFetch(`${API_URL}/api/documents/folders/${encodeURIComponent(id)}`, { method: 'DELETE' });
  return data.result;
}
export async function setDocumentTags(id, tags) {
  const data = await jsonPost(`/api/documents/${encodeURIComponent(id)}/tags`, { tags }, 'PUT');
  return data.document;
}
export async function restoreDocument(id) {
  const data = await jsonPost(`/api/documents/${encodeURIComponent(id)}/restore`, {});
  return data.document;
}
export async function previewDocumentAction(payload) {
  const data = await jsonPost('/api/documents/action/preview', payload);
  return data.preview;
}
export async function executeDocumentAction(payload, file) {
  if (file) {
    const form = new FormData();
    form.append('file', file);
    for (const [k, v] of Object.entries(payload)) form.append(k, String(v ?? ''));
    const data = await apiFetch(`${API_URL}/api/documents/action/execute`, { method: 'POST', body: form }, 180000);
    return data.result;
  }
  const data = await jsonPost('/api/documents/action/execute', payload);
  return data.result;
}
