import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, Menu, Moon, Settings as SettingsIcon, Sun } from 'lucide-react';
import ChatWindow from '../components/ChatWindow.jsx';
import Composer from '../components/Composer.jsx';
import AgentPanel from '../components/AgentPanel.jsx';
import { ForgetCard, MemoryConflictCard, MemorySuggestionCard } from '../components/MemoryCards.jsx';
import Sidebar, { MobileBottomNav } from '../components/Sidebar.jsx';
import VoiceView from '../components/VoiceView.jsx';
import { LoadingState } from '../components/shellUtils.jsx';

// Phase 9 code-splitting: heavy workspaces load on first open, so
// the initial chat bundle stays small. Navigation is unchanged —
// each lazy view renders in the same shell slot with a loading state.
const SettingsPanel = lazy(() => import('../components/SettingsPanel.jsx'));
const EmailWorkspace = lazy(() => import('../components/EmailWorkspace.jsx'));
const PlannerWorkspace = lazy(() => import('../components/PlannerWorkspace.jsx'));
const SocialWorkspace = lazy(() => import('../components/SocialWorkspace.jsx'));
const DevWorkspace = lazy(() => import('../components/DevWorkspace.jsx'));
const DocumentsWorkspace = lazy(() => import('../components/DocumentsWorkspace.jsx'));
const Dashboard = lazy(() => import('../components/Dashboard.jsx'));
const ActivityCentre = lazy(() => import('../components/ActivityCentre.jsx'));
const MemoryWorkspace = lazy(() =>
  import('../components/ModuleWorkspaces.jsx').then((m) => ({ default: m.MemoryWorkspace }))
);
const WhatsAppWorkspace = lazy(() =>
  import('../components/ModuleWorkspaces.jsx').then((m) => ({ default: m.WhatsAppWorkspace }))
);
const AgentWorkspace = lazy(() =>
  import('../components/ModuleWorkspaces.jsx').then((m) => ({ default: m.AgentWorkspace }))
);
import { useTheme } from '../hooks/useTheme.js';
import { useVoice } from '../hooks/useVoice.js';
import {
  transcribeAudio,
  sendChatMessage,
  sendChatMessageStream,
  renameConversation,
  listConversations,
  getConversation,
  saveConversation,
  deleteConversation,
  updateMemory,
  deleteMemory,
  checkBackendHealth,
  executeAgentTask,
  getAgentTask,
  cancelAgentTask,
  approveAgentTask,
  rejectAgentTask,
  updateAgentTaskDraft,
  retryAgentTask,
  listNotifications,
  getIntegrations,
} from '../services/apiService.js';
import { speakWithBrowserVoice, stopAudio } from '../services/audioService.js';
import { stripMarkdownForSpeech } from '../utils/stripMarkdownForSpeech.js';
import { showToast } from '../utils/toast.js';

// Fast-path check for agent work: instructions that ask the assistant
// to DO something on the web (search, open a site, research, prepare a
// message) go to the agent; everything else stays on the normal chat
// path. The backend planner is the authority — if it decides the
// message is really a plain question, the agent just answers it.
//
// The list is deliberately wide: it also includes the consequential
// action words the backend's sensitivity classifier uses (send, email,
// buy, delete, ...). Without them, an instruction like "Send an email
// to the team" never reached the agent at all — it went to normal chat
// and failed — so the approval flow was unreachable from the UI.
// Over-routing is harmless (the planner answers plain questions
// itself); under-routing hides the agent.
const AGENT_PATTERN =
  /\b(search|find|look\s+up|lookup|google|browse|open|visit|check|latest|news|jobs|interview|research|summar|extract|collect|website|web\s?site|webpage|company|prepare|draft|send|message|msg|tell|text|whatsapp|email|post|publish|share|tweet|buy|purchase|pay|book|order|delete|remove|unsubscribe|cancel|apply|submit|instagram|youtube|caption|hashtags?|reel|thumbnail|upload|followers|subscribers|analytics|git|commit|push|tests?|lint|code|debug|stack trace|branch|documents?|pdf|docx|spreadsheet)\b/i;
// Phase 4 planner commands ("Remind me tomorrow at 10 AM…",
// "Schedule a meeting on Monday…", "Show my pending tasks",
// "What do I have to do today?", "Move my meeting to Friday")
// also go to the agent, whose deterministic NL parser handles dates.
// Phase 8 orchestration: memory reads and cross-domain phrasings
// also route to the agent (voice and text share this one path).
const ORCHESTRATION_PATTERN =
  /\bwhat do you remember\b|\bmy (saved )?memories\b|\bremind me about anything\b|\bsave (it|that) as a (document|report)\b/i;
const PLANNER_PATTERN =
  /\bremind me\b|^(please\s+)?(schedule|move|reschedule)\b|\b(pending|overdue|my) tasks\b|\bwhat do i have to do\b|\bmy (calendar|schedule|agenda|reminders)\b|\badd (a )?task\b/i;
const URL_PATTERN = /https?:\/\/|www\./i;
function looksLikeAgentTask(text) {
  return AGENT_PATTERN.test(text) || PLANNER_PATTERN.test(text) || ORCHESTRATION_PATTERN.test(text) || URL_PATTERN.test(text);
}

function newConversationId() {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function chatTitle(messages) {
  const firstUser = messages.find((m) => m.role === 'user');
  return (firstUser?.content || 'New chat').slice(0, 60);
}

// Chat API calls carry only { role, content } — the provider never
// sees timestamps or UI flags. History saves DO persist createdAt
// (backend stores it per message; old files without it still load).
const stripForApi = (messages) => messages.map(({ role, content }) => ({ role, content }));
const forHistory = (messages) =>
  messages.map(({ role, content, createdAt }) => ({ role, content, ...(createdAt ? { createdAt } : {}) }));
const nowIso = () => new Date().toISOString();

function loadSetting(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function saveSetting(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable (private mode) */
  }
}

function micErrorMessage(err) {
  if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') {
    return 'Microphone access is blocked. Allow the mic in Chrome (lock icon in the address bar > Site settings > Microphone > Allow), then reload the page. Typing still works.';
  }
  if (err?.name === 'NotFoundError' || err?.name === 'OverconstrainedError') {
    return 'No microphone was found on this device. Connect one, or type your message instead.';
  }
  if (err?.name === 'NotReadableError') {
    return 'The microphone is in use by another app. Close it there, then try again.';
  }
  return `Microphone error: ${err?.message || 'Microphone access is needed to record.'}`;
}

export default function Home({ user, onLogout }) {
  const [messages, setMessages] = useState([]);
  const [status, setStatus] = useState('idle');
  const [conversations, setConversations] = useState([]);
  const [currentId, setCurrentId] = useState(() => newConversationId());
  const [textInput, setTextInput] = useState('');
  const [handsFree, setHandsFree] = useState(false);
  const [backendOnline, setBackendOnline] = useState(true);
  const [replyMode, setReplyMode] = useState(() => loadSetting('mypersonalai-reply-mode', 'voice'));
  const [voiceRate, setVoiceRate] = useState(() => loadSetting('mypersonalai-voice-rate', 1));
  const [voicePitch, setVoicePitch] = useState(() => loadSetting('mypersonalai-voice-pitch', 1));
  const [voiceName, setVoiceName] = useState(() => loadSetting('mypersonalai-voice-name', ''));
  const [autoSave, setAutoSave] = useState(() => loadSetting('mypersonalai-auto-save', true));
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [voiceViewOpen, setVoiceViewOpen] = useState(false);
  // Phase 9 unified shell: one active module view. Settings and
  // Voice are overlays on top of it (their nav items open them).
  const [view, setView] = useState('dashboard');
  const [integrations, setIntegrations] = useState(null); // null = not checked yet (unknown)
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  // Personal Memory System: a pending memory the assistant noticed
  // (awaiting Remember / Edit / Don't remember), and saved memories
  // matching a "forget my ..." request (awaiting Remove / Keep).
  const [memorySuggestion, setMemorySuggestion] = useState(null);
  const [memoryConflict, setMemoryConflict] = useState(null);
  const [titleOverride, setTitleOverride] = useState(null);
  const [searchResults, setSearchResults] = useState(null);
  const [speakingIndex, setSpeakingIndex] = useState(null);
  const abortRef = useRef(null);
  const [forgetCandidates, setForgetCandidates] = useState([]);
  // Stage 4 agent: the active task shown in the AgentPanel. The task
  // runs on the backend; this page polls its status until it finishes.
  const [agentTask, setAgentTask] = useState(null);
  const agentPollRef = useRef(null);
  // Latest values for the agent poll callback (it runs later, outside
  // the render that started the task).
  const latestRef = useRef({});
  latestRef.current = { messages, currentId, replyMode, voiceRate, voicePitch, voiceName, autoSave, titleOverride };
  const { theme, setTheme } = useTheme();

  // Guards against double-sends: the same voice message or text must
  // never be sent twice, even if a button / release event fires twice.
  const sendingRef = useRef(false);
  const releaseRef = useRef(false);
  const { isRecording, audioLevel, micPermission, startRecording, stopRecording, startAutoListen, stopAutoListen } = useVoice();
  const isBusy = status === 'thinking' || status === 'speaking' || isRecording;
  // Mic button must NOT be disabled while recording: a disabled button
  // never fires mouse-up, so releasing it would never stop recording.
  // Only disable it while thinking / speaking, or while hands-free
  // listening is on (the mic is already listening then).
  const micBusy = status === 'thinking' || status === 'speaking' || handsFree;

  useEffect(() => saveSetting('mypersonalai-reply-mode', replyMode), [replyMode]);
  useEffect(() => saveSetting('mypersonalai-voice-rate', voiceRate), [voiceRate]);
  useEffect(() => saveSetting('mypersonalai-voice-pitch', voicePitch), [voicePitch]);
  useEffect(() => saveSetting('mypersonalai-voice-name', voiceName), [voiceName]);
  useEffect(() => saveSetting('mypersonalai-auto-save', autoSave), [autoSave]);

  // Load saved chats from the backend on start, and check the backend
  // is actually reachable — if not, show a banner instead of a raw
  // "Failed to fetch" alert later.
  useEffect(() => {
    checkBackendHealth().then(setBackendOnline);
    listConversations().then(setConversations).catch(() => {});
    // Google Calendar OAuth returns here with ?calendarOAuth=…
    const params = new URLSearchParams(window.location.search);
    if (params.get('calendarOAuth') === 'connected') {
      showToast('Google Calendar connected.');
      setView('planner');
      window.history.replaceState({}, '', window.location.pathname);
    } else if (params.get('calendarOAuth') === 'error') {
      showToast('Google Calendar connection failed. Check Settings → Calendar and try again.', 8000);
      window.history.replaceState({}, '', window.location.pathname);
    }
    if (params.get('instagramOAuth')) {
      showToast(params.get('instagramOAuth') === 'connected' ? 'Instagram connected.' : 'Instagram connection failed. Check Settings → Instagram (professional account linked to a Facebook Page required).', 8000);
      if (params.get('instagramOAuth') === 'connected') setView('instagram');
      window.history.replaceState({}, '', window.location.pathname);
    }
    if (params.get('youtubeOAuth')) {
      showToast(params.get('youtubeOAuth') === 'connected' ? 'YouTube connected.' : 'YouTube connection failed. Check Settings → YouTube.', 8000);
      if (params.get('youtubeOAuth') === 'connected') setView('youtube');
      window.history.replaceState({}, '', window.location.pathname);
    }
    if (params.get('emailOAuth')) {
      showToast(params.get('emailOAuth') === 'connected' ? 'Gmail connected.' : 'Gmail connection failed. Check Settings → Email.', 8000);
      window.history.replaceState({}, '', window.location.pathname);
    }
  }, []);

  // Due-reminder notifications: poll the in-app centre; toast each
  // new one and, where the user granted permission, also show a
  // browser Notification. Entries are real (created by the backend
  // scheduler when a reminder fires) — never synthesised here.
  const seenNotificationsRef = useRef(null);
  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const data = await listNotifications({ unread: 1 });
        if (cancelled) return;
        setUnreadNotifications(data.unreadCount || 0);
        const ids = new Set((data.notifications || []).map((n) => n.id));
        if (seenNotificationsRef.current === null) {
          seenNotificationsRef.current = ids;
          return;
        }
        for (const n of data.notifications || []) {
          if (!seenNotificationsRef.current.has(n.id)) {
            showToast(`${n.title}${n.body ? ` — ${n.body}` : ''}`, 10000);
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              try { new Notification(n.title, { body: n.body || '' }); } catch { /* browser refused */ }
            }
          }
        }
        seenNotificationsRef.current = ids;
      } catch { /* backend offline — banner already shows it */ }
    };
    poll();
    const timer = setInterval(poll, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, []);

  // Phase 9 shell status: integration dots + approval/notification
  // badges from one backend snapshot, refreshed every minute and
  // whenever the tab regains focus. A failed check keeps the last
  // known state but never invents a connected one.
  const refreshIntegrations = useCallback(async () => {
    try {
      const data = await getIntegrations();
      setIntegrations(data.integrations || []);
      setPendingApprovals(data.pendingApprovals || 0);
      setUnreadNotifications(data.unreadNotifications || 0);
      setBackendOnline(true);
    } catch {
      /* backend offline banner / unknown dots carry this honestly */
    }
  }, []);
  useEffect(() => {
    refreshIntegrations();
    const timer = setInterval(refreshIntegrations, 60000);
    const onFocus = () => refreshIntegrations();
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [refreshIntegrations]);

  const navigate = useCallback((next) => {
    setMobileSidebarOpen(false);
    if (next === 'settings') {
      setSettingsOpen(true);
      return;
    }
    if (next === 'voice') {
      setVoiceViewOpen(true);
      return;
    }
    setSettingsOpen(false);
    setView(next);
  }, []);

  // Chat search goes to the backend (title + full content), debounced.
  // Clearing the box returns to the full list.
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) { setSearchResults(null); return; }
    const timer = setTimeout(() => {
      listConversations(q).then(setSearchResults).catch(() => {});
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const startNewChat = () => {
    setMessages([]);
    setTextInput('');
    setCurrentId(newConversationId());
    setStatus('idle');
    setMemorySuggestion(null);
    setMemoryConflict(null);
    setTitleOverride(null);
    setForgetCandidates([]);
  };

  const openConversation = async (id) => {
    try {
      const conv = await getConversation(id);
      setCurrentId(conv.id);
      setMessages(conv.messages || []);
      setTitleOverride(conv.titleLocked ? conv.title : null);
      setTextInput('');
      setStatus('idle');
      setMemorySuggestion(null);
      setMemoryConflict(null);
      setForgetCandidates([]);
      setMobileSidebarOpen(false);
      setView('chat');
    } catch (err) {
      showToast(err.message || 'Could not open that chat.');
    }
  };

  const handleDelete = async (id, title) => {
    if (!window.confirm(`Delete this saved chat?\n\n"${title}"\n\nThis cannot be undone.`)) return;
    try {
      await deleteConversation(id);
      setConversations((list) => list.filter((c) => c.id !== id));
      setSearchResults((list) => (list ? list.filter((c) => c.id !== id) : list));
      if (id === currentId) startNewChat();
    } catch (err) {
      showToast(err.message || 'Could not delete that chat.');
    }
  };

  const handleRename = async (id, title) => {
    try {
      const renamed = await renameConversation(id, title);
      const apply = (list) => list.map((c) => (c.id === id ? { ...c, title: renamed.title, titleLocked: true } : c));
      setConversations(apply);
      setSearchResults((list) => (list ? apply(list) : list));
      if (id === currentId) setTitleOverride(renamed.title);
    } catch (err) {
      showToast(err.message || 'Could not rename that chat.');
    }
  };

  const deleteAllConversations = async () => {
    if (conversations.length === 0) return;
    if (!window.confirm(`Delete all ${conversations.length} saved chats?\n\nThis cannot be undone.`)) return;
    try {
      for (const c of conversations) {
        try {
          await deleteConversation(c.id);
        } catch {
          /* keep deleting the rest */
        }
      }
      setConversations([]);
      startNewChat();
      setSettingsOpen(false);
    } catch (err) {
      showToast(err.message || 'Could not delete all chats.');
    }
  };

  // Save a finished chat (only when auto-save is on) and refresh the
  // sidebar list with it.
  const persistConversation = async (fullMessages, reply) => {
    if (!autoSave) return;
    try {
      const saved = await saveConversation({
        id: currentId,
        title: titleOverride || chatTitle(fullMessages),
        messages: forHistory(fullMessages),
      });
      setConversations((list) => {
        const rest = list.filter((c) => c.id !== currentId);
        return [{ ...saved, preview: reply.slice(0, 80) }, ...rest];
      });
    } catch {
      /* chat still works even if saving fails */
    }
  };

  // Speak a reply (voice mode only) with the user's voice settings.
  // Non-blocking: if the browser voice fails or is interrupted, the
  // chat text is already shown and saved, so no error pops up.
  const speakReply = async (reply, mode, index = null) => {
    if (mode !== 'voice') return;
    setStatus('speaking');
    setSpeakingIndex(index);
    try {
      await speakWithBrowserVoice(stripMarkdownForSpeech(reply), { rate: voiceRate, pitch: voicePitch, voiceName });
    } catch {
      /* text reply already shown */
    } finally {
      setSpeakingIndex(null);
    }
  };

  // Voice interruption: stop any spoken reply immediately.
  const stopSpeaking = () => {
    stopAudio();
    setSpeakingIndex(null);
    setStatus((st) => (st === 'speaking' ? 'idle' : st));
  };

  // Play/stop a single assistant message out loud.
  const playMessage = async (index, text) => {
    if (speakingIndex === index) { stopSpeaking(); return; }
    stopAudio();
    setSpeakingIndex(index);
    setStatus('speaking');
    try {
      await speakWithBrowserVoice(stripMarkdownForSpeech(text), { rate: voiceRate, pitch: voicePitch, voiceName });
    } catch {
      /* text already shown */
    } finally {
      setSpeakingIndex(null);
      setStatus((st) => (st === 'speaking' ? 'idle' : st));
    }
  };

  const stopGenerating = () => {
    if (abortRef.current) abortRef.current.abort();
  };

  // Memory suggestion card actions — approve, reject, or edit-then-
  // approve a pending memory. The card disappears after any of them.
  const approveSuggestion = async (id) => {
    try {
      await updateMemory(id, { status: 'approved' });
    } catch (err) {
      showToast(err.message || 'Could not save that memory.');
    }
    setMemorySuggestion(null);
  };
  const rejectSuggestion = async (id) => {
    try {
      await updateMemory(id, { status: 'rejected' });
    } catch (err) {
      showToast(err.message || 'Could not reject that memory.');
    }
    setMemorySuggestion(null);
  };
  const editSuggestion = async (id, patch) => {
    try {
      await updateMemory(id, { ...patch, status: 'approved' });
    } catch (err) {
      showToast(err.message || 'Could not save that memory.');
    }
    setMemorySuggestion(null);
  };

  // Forget card actions — delete only the confirmed memory.
  const removeForgetCandidate = async (id) => {
    try {
      await deleteMemory(id);
    } catch (err) {
      showToast(err.message || 'Could not delete that memory.');
    }
    setForgetCandidates((list) => list.filter((c) => c.id !== id));
  };

  // Memory conflict: the user decides — replace the approved memory
  // with the new value, keep the old one, or keep both. Nothing is
  // overwritten without this explicit choice.
  const resolveConflict = async (choice) => {
    if (!memoryConflict) return;
    const { candidate, existing } = memoryConflict;
    try {
      if (choice === 'replace') {
        await updateMemory(existing.id, { memory_value: candidate.memory_value, category: candidate.category });
        await deleteMemory(candidate.id);
      } else if (choice === 'keep-both') {
        await updateMemory(candidate.id, { status: 'approved' });
      } else {
        await updateMemory(candidate.id, { status: 'rejected' });
      }
    } catch (err) {
      showToast(err.message || 'Could not resolve that memory conflict.');
    }
    setMemoryConflict(null);
  };

  // --- Stage 4 agent ---
  const stopAgentPolling = () => {
    if (agentPollRef.current) {
      clearInterval(agentPollRef.current);
      agentPollRef.current = null;
    }
  };

  // Stop polling when the page goes away.
  useEffect(() => stopAgentPolling, []);

  // Deliver a finished agent task into the chat: the summary becomes
  // an assistant message (saved and, in voice mode, spoken), exactly
  // like a normal reply.
  const finishAgentTask = async (task) => {
    const latest = latestRef.current;
    const mode = latest.replyMode;
    let text;
    if (task.status === 'completed' && task.summary) {
      text = task.summary;
    } else if (task.status === 'failed') {
      text = `I couldn't finish that task: ${task.errorMessage || 'something went wrong.'}`;
    } else if (task.status === 'cancelled') {
      return; // user cancelled — nothing to say
    } else {
      return;
    }
    const fullMessages = [...latest.messages, { role: 'assistant', content: text, createdAt: nowIso() }];
    setMessages(fullMessages);
    if (latest.autoSave) {
      try {
        const saved = await saveConversation({
          id: latest.currentId,
          title: latest.titleOverride || chatTitle(fullMessages),
          messages: forHistory(fullMessages),
        });
        setConversations((list) => {
          const rest = list.filter((c) => c.id !== latest.currentId);
          return [{ ...saved, preview: text.slice(0, 80) }, ...rest];
        });
      } catch {
        /* chat still works even if saving fails */
      }
    }
    await speakReply(text, mode);
    setStatus('idle');
  };

  const pollAgentTask = (taskId) => {
    stopAgentPolling();
    let failures = 0;
    agentPollRef.current = setInterval(async () => {
      try {
        const task = await getAgentTask(taskId);
        failures = 0;
        setAgentTask(task);
        if (['completed', 'failed', 'cancelled'].includes(task.status)) {
          stopAgentPolling();
          await finishAgentTask(task);
        }
      } catch {
        // One failed poll is not a failed task — keep polling; the
        // next tick retries. But a dead backend used to be polled
        // forever: after 5 straight failures (~10 s), stop and say so.
        failures += 1;
        if (failures >= 5) {
          stopAgentPolling();
          showToast('Lost connection to the backend — task updates paused. Check the backend is running, then send the request again.');
        }
      }
    }, 2000);
  };

  // Start an agent task for an instruction. The user message is added
  // to the chat immediately; the task runs in the background and its
  // result arrives as an assistant message when it finishes.
  const sendAgentMessage = async (text) => {
    const history = [...messages, { role: 'user', content: text, createdAt: nowIso() }];
    setMessages(history);
    setStatus('thinking');
    try {
      const task = await executeAgentTask(text);
      setAgentTask(task);
      pollAgentTask(task.id);
    } catch (err) {
      const fullMessages = [...history, { role: 'assistant', content: `I couldn't start that task: ${err.message || 'something went wrong.'}`, createdAt: nowIso() }];
      setMessages(fullMessages);
    } finally {
      setStatus('idle');
    }
  };

  const handleAgentCancel = async () => {
    if (!agentTask) return;
    try {
      const task = await cancelAgentTask(agentTask.id);
      setAgentTask(task);
    } catch (err) {
      showToast(err.message || 'Could not cancel that task.');
    }
  };

  const handleAgentApprove = async () => {
    if (!agentTask) return;
    try {
      const task = await approveAgentTask(agentTask.id);
      setAgentTask(task);
      pollAgentTask(task.id);
      refreshIntegrations();
    } catch (err) {
      showToast(err.message || 'Could not approve that task.');
    }
  };

  const handleAgentReject = async () => {
    if (!agentTask) return;
    try {
      const task = await rejectAgentTask(agentTask.id);
      setAgentTask(task);
      stopAgentPolling();
      refreshIntegrations();
    } catch (err) {
      showToast(err.message || 'Could not reject that task.');
    }
  };

  // Phase 8 recovery: retry runs the same instruction as a new
  // task (fresh planning/binding/approval). The backend refuses
  // uncertain sends, so this can never duplicate a delivery.
  const handleAgentRetry = async () => {
    if (!agentTask) return;
    try {
      const task = await retryAgentTask(agentTask.id);
      setAgentTask(task);
      pollAgentTask(task.id);
    } catch (err) {
      showToast(err.message || 'Could not retry that task.');
    }
  };

  // Edit the recipient/message of a task awaiting approval (WhatsApp
  // approval card). The backend re-resolves the contact and returns
  // the updated task — approving afterwards approves the edited
  // version, never the pre-edit one.
  const handleAgentUpdateDraft = async ({ recipient, message, subject, cc, bcc }) => {
    if (!agentTask) return;
    const task = await updateAgentTaskDraft(agentTask.id, { recipient, message, subject, cc, bcc });
    setAgentTask(task);
  };

  // Shared chat run for text, voice and regenerate — one send path,
  // so voice and text can never drift apart. Streams tokens into the
  // assistant bubble; falls back to the non-streaming endpoint only
  // when the stream transport itself failed before any token.
  const runChat = async (userText, baseHistory) => {
    const mode = replyMode;
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      setStatus('thinking');
      setMessages(baseHistory);
      let chatResult;
      try {
        chatResult = await sendChatMessageStream(userText, stripForApi(baseHistory), currentId, {
          signal: controller.signal,
          onToken: (_delta, partial) => {
            setMessages([...baseHistory, { role: 'assistant', content: partial, createdAt: nowIso(), streaming: true }]);
          },
        });
      } catch (err) {
        if (err && err.name === 'AbortError') {
          const partial = err.partial || '';
          const stopped = partial ? `${partial}\n\n_(stopped)_` : '_(stopped)_';
          const fullMessages = [...baseHistory, { role: 'assistant', content: stopped, createdAt: nowIso() }];
          setMessages(fullMessages);
          await persistConversation(fullMessages, stopped);
          return;
        }
        if (!err.fallbackOk) throw err;
        chatResult = await sendChatMessage(userText, stripForApi(baseHistory), currentId);
      }
      const reply = chatResult.reply;
      setMemorySuggestion(chatResult.memorySuggestion || null);
      setMemoryConflict(chatResult.memoryConflict || null);
      setForgetCandidates(chatResult.forgetCandidates || []);
      const fullMessages = [...baseHistory, { role: 'assistant', content: reply, createdAt: nowIso() }];
      setMessages(fullMessages);
      await persistConversation(fullMessages, reply);
      await speakReply(reply, mode, fullMessages.length - 1);
    } catch (err) {
      const message = err.message || 'Something went wrong.';
      showToast(message);
      // The failure is part of the conversation, not just a toast —
      // and it carries a Retry action (failed flag, UI-only).
      const failureText = err.partial
        ? `${err.partial}\n\nI couldn't finish that reply: ${message}`
        : `I couldn't answer that: ${message}`;
      const fullMessages = [...baseHistory, { role: 'assistant', content: failureText, createdAt: nowIso(), failed: true }];
      setMessages(fullMessages);
      try {
        await persistConversation(fullMessages, failureText);
      } catch {
        /* saving is best-effort; the message is on screen */
      }
    } finally {
      abortRef.current = null;
      setStatus('idle');
    }
  };

  // Send a message — from voice (transcribed) or from typing.
  const sendMessage = async (text) => {
    if (!text.trim()) return;
    setView('chat');
    if (sendingRef.current) return;
    sendingRef.current = true;
    try {
      if (looksLikeAgentTask(text)) {
        await sendAgentMessage(text);
        return;
      }
      await runChat(text, [...messages, { role: 'user', content: text, createdAt: nowIso() }]);
    } finally {
      sendingRef.current = false;
    }
  };

  // Regenerate / retry the last assistant reply.
  const regenerateLast = async () => {
    if (sendingRef.current) return;
    const lastUserIndex = messages.map((m) => m.role).lastIndexOf('user');
    if (lastUserIndex < 0) return;
    sendingRef.current = true;
    try {
      await runChat(messages[lastUserIndex].content, messages.slice(0, lastUserIndex + 1));
    } finally {
      sendingRef.current = false;
    }
  };

  const handleSendText = async () => {
    const text = textInput.trim();
    if (!text) return;
    setTextInput('');
    await sendMessage(text);
  };

  const handlePress = async () => {
    // Voice interruption: starting to talk stops the spoken reply.
    stopSpeaking();
    try {
      setStatus('listening');
      await startRecording();
    } catch (err) {
      setStatus('idle');
      showToast(micErrorMessage(err), 8000);
    }
  };

  const handleRelease = async () => {
    if (releaseRef.current) return; // pointer-up already being handled
    releaseRef.current = true;
    try {
      const blob = await stopRecording();
      // No audio captured (mic stopped before it produced a blob):
      // go back to idle instead of leaving the status stuck on
      // "Listening…", which used to happen here.
      if (!blob) {
        setStatus('idle');
        return;
      }
      // Only a near-empty recording (a quick tap, almost no audio) is
      // rejected here. Groq only needs 0.01s of audio, so anything
      // real is sent to Groq and let it decide; if it does say the
      // audio is too short, show a friendly message instead of its
      // raw error.
      if (blob.size < 200) {
        setStatus('idle');
        showToast('That was too short — hold the mic button, speak a full sentence, then let go.');
        return;
      }
      const text = await transcribeAudio(blob);
      if (!text.trim()) {
        setStatus('idle');
        return;
      }
      await sendMessage(text);
    } catch (err) {
      showToast(
        /too short/i.test(err.message || '')
          ? 'That was too short — hold the mic button, speak a full sentence, then let go.'
          : err.message || 'Something went wrong.'
      );
      setStatus('idle');
    } finally {
      releaseRef.current = false;
    }
  };

  // Voice view: tap the orb to start recording, tap again to stop
  // and send. Stop ends a recording, or cuts off a spoken reply.
  const handleTapMic = async () => {
    if (isRecording) await handleRelease();
    else await handlePress();
  };
  const handleVoiceStop = async () => {
    if (isRecording) await handleRelease();
    else {
      stopAudio();
      setStatus('idle');
    }
  };

  // Hands-free: called with the audio the auto-listener captured when
  // it heard you speak and then heard silence. Same path as the mic
  // button — transcribe, chat, save, then reply (spoken in voice
  // mode, text only in text mode) — then listening resumes
  // automatically when the status goes back to idle.
  const handleAutoSpeech = async (blob) => {
    try {
      if (!blob || blob.size < 200) {
        setStatus('idle');
        return;
      }
      setStatus('listening');
      const text = await transcribeAudio(blob);
      if (!text.trim()) {
        setStatus('idle');
        return;
      }
      await sendMessage(text);
    } catch (err) {
      showToast(err.message || 'Something went wrong.');
      setStatus('idle');
    }
  };
  // Keep the latest handler in a ref so the hands-free effect (which
  // only re-runs on status / toggle changes) never calls a stale one.
  const handleAutoSpeechRef = useRef(handleAutoSpeech);
  handleAutoSpeechRef.current = handleAutoSpeech;

  // Hands-free listening: when it is on and the app is idle, listen
  // for sound. Stop while thinking / speaking, and restart (after a
  // short pause so the reply's echo fades) once idle again.
  useEffect(() => {
    if (!handsFree) {
      stopAutoListen();
      return;
    }
    if (status !== 'idle') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      startAutoListen((blob) => handleAutoSpeechRef.current(blob)).catch((err) => {
        setHandsFree(false);
        setStatus('idle');
        showToast(micErrorMessage(err), 8000);
      });
    }, 600);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      stopAutoListen();
    };
  }, [handsFree, status, startAutoListen, stopAutoListen]);

  const lastUserText = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
  const lastAssistantText = [...messages].reverse().find((m) => m.role === 'assistant')?.content || '';
  const currentTitle = titleOverride || chatTitle(messages);
  const aiIntegration = (integrations || []).find((i) => i.id === 'ai') || null;
  const aiState = !integrations ? 'unknown' : aiIntegration?.state || 'unknown';

  return (
    <div className="flex h-full text-text">
      <Sidebar
        conversations={searchResults ?? conversations}
        currentId={currentId}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        onNewChat={() => {
          startNewChat();
          setMobileSidebarOpen(false);
          setView('chat');
        }}
        onOpen={openConversation}
        onDelete={handleDelete}
        onRename={handleRename}
        view={settingsOpen ? 'settings' : voiceViewOpen ? 'voice' : view}
        onNavigate={navigate}
        integrations={integrations}
        pendingApprovals={pendingApprovals}
        unreadNotifications={unreadNotifications}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        user={user}
        onLogout={onLogout}
      />

      <Suspense
        fallback={
          <div className="flex min-w-0 flex-1 items-start justify-center px-4 pt-16">
            <LoadingState text="Loading workspace…" />
          </div>
        }
      >
      {view === 'dashboard' ? (
        <Dashboard
          user={user}
          integrations={integrations}
          pendingApprovals={pendingApprovals}
          unreadNotifications={unreadNotifications}
          onNavigate={navigate}
          onNewChat={() => { startNewChat(); setView('chat'); }}
          onOpenMobile={() => setMobileSidebarOpen(true)}
        />
      ) : view === 'documents' ? (
        <DocumentsWorkspace onClose={() => setView('chat')} />
      ) : view === 'developer' ? (
        <DevWorkspace onClose={() => setView('chat')} />
      ) : view === 'instagram' || view === 'youtube' ? (
        <SocialWorkspace key={view} initialTab={view} onClose={() => setView('chat')} />
      ) : view === 'planner' ? (
        <PlannerWorkspace onClose={() => setView('chat')} />
      ) : view === 'email' ? (
        <EmailWorkspace onClose={() => setView('chat')} />
      ) : view === 'memory' ? (
        <MemoryWorkspace onBack={() => setView('chat')} onOpenMobile={() => setMobileSidebarOpen(true)} />
      ) : view === 'whatsapp' ? (
        <WhatsAppWorkspace onBack={() => setView('chat')} onOpenMobile={() => setMobileSidebarOpen(true)} onNavigate={navigate} />
      ) : view === 'agent' ? (
        <AgentWorkspace
          onBack={() => setView('chat')}
          onOpenMobile={() => setMobileSidebarOpen(true)}
          agentTask={agentTask}
          onCancel={handleAgentCancel}
          onApprove={handleAgentApprove}
          onReject={handleAgentReject}
          onCloseTask={() => setAgentTask(null)}
          onUpdateDraft={handleAgentUpdateDraft}
          onRetry={handleAgentRetry}
          onOpenApproval={(task) => { setAgentTask(task); pollAgentTask(task.id); }}
          onNavigate={navigate}
        />
      ) : view === 'activity' ? (
        <ActivityCentre
          onBack={() => setView('chat')}
          onOpenMobile={() => setMobileSidebarOpen(true)}
          onOpenApproval={(task) => {
            // Exact approval card, in chat — never approve from a list.
            setAgentTask(task);
            setView('chat');
            pollAgentTask(task.id);
          }}
          onCountsChange={({ unread, pending }) => {
            setUnreadNotifications(unread);
            setPendingApprovals(pending);
          }}
        />
      ) : (
      <div className="view-enter flex min-w-0 flex-1 flex-col pb-16 md:pb-0">
        {/* Header */}
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-panel/70 px-3 backdrop-blur md:px-5">
          <button
            type="button"
            onClick={() => setMobileSidebarOpen(true)}
            aria-label="Open menu"
            className="rounded-lg p-2 text-text-2 transition hover:bg-panel-2 hover:text-text md:hidden"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-semibold tracking-tight">{currentTitle}</p>
            <p className="flex items-center gap-1.5 truncate text-xs text-text-3">
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${!backendOnline ? 'bg-red-400' : aiState === 'connected' ? 'bg-green-400' : aiState === 'unknown' ? 'bg-amber-400' : 'bg-red-400'}`} />
              {!backendOnline
                ? 'Backend offline'
                : aiState === 'connected'
                  ? `Groq · ${aiIntegration?.account || 'configured'}`
                  : aiState === 'unknown'
                    ? 'Checking AI provider…'
                    : (<>AI provider not configured<span className="hidden sm:inline"> — see Settings → Integrations</span></>)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setVoiceViewOpen(true)}
            title="Open voice assistant"
            className="flex items-center gap-1.5 rounded-full border border-border bg-panel px-3 py-1.5 text-xs font-medium text-text-2 transition hover:text-text"
          >
            <AudioLines className="h-4 w-4 text-accent" />
            <span className="hidden sm:inline">Voice</span>
          </button>
          <button
            type="button"
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            className="rounded-lg p-2 text-text-2 transition hover:bg-panel-2 hover:text-text"
          >
            {theme === 'dark' ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </button>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            title="Settings"
            aria-label="Settings"
            className="rounded-lg p-2 text-text-2 transition hover:bg-panel-2 hover:text-text"
          >
            <SettingsIcon className="h-5 w-5" />
          </button>
        </header>

        {!backendOnline && (
          <p className="shrink-0 bg-red-900/80 px-4 py-2.5 text-center text-sm text-red-100">
            Backend is offline — in a terminal run <b>npm run dev:backend</b>, wait for
            “Server is listening on port 5001”, then refresh this page.
          </p>
        )}

        {micPermission === 'denied' && (
          <p className="shrink-0 bg-amber-900/70 px-4 py-2 text-center text-sm text-amber-100">
            Microphone access is blocked — allow it in Chrome (lock icon &gt; Site settings &gt; Microphone &gt; Allow) and reload. Typing still works.
          </p>
        )}

        <ChatWindow
          messages={messages}
          status={status}
          replyMode={replyMode}
          onPrompt={sendMessage}
          onRegenerate={regenerateLast}
          onPlayMessage={playMessage}
          speakingIndex={speakingIndex}
        />

        {memorySuggestion && (
          <MemorySuggestionCard
            suggestion={memorySuggestion}
            onApprove={approveSuggestion}
            onReject={rejectSuggestion}
            onEdit={editSuggestion}
          />
        )}

        {memoryConflict && (
          <MemoryConflictCard conflict={memoryConflict} onResolve={resolveConflict} />
        )}

        {forgetCandidates.length > 0 && (
          <ForgetCard
            candidates={forgetCandidates}
            onRemove={removeForgetCandidate}
            onKeep={() => setForgetCandidates([])}
          />
        )}

        {agentTask && (
          <AgentPanel
            task={agentTask}
            onCancel={handleAgentCancel}
            onApprove={handleAgentApprove}
            onReject={handleAgentReject}
            onClose={() => setAgentTask(null)}
            onUpdateDraft={handleAgentUpdateDraft}
            onRetry={handleAgentRetry}
          />
        )}

        <Composer
          textInput={textInput}
          setTextInput={setTextInput}
          onSendText={handleSendText}
          isBusy={isBusy}
          status={status}
          isRecording={isRecording}
          micBusy={micBusy}
          onPress={handlePress}
          onRelease={handleRelease}
          replyMode={replyMode}
          setReplyMode={setReplyMode}
          handsFree={handsFree}
          onToggleHandsFree={() => setHandsFree((v) => !v)}
          onStopSpeaking={stopSpeaking}
          onStopGenerating={stopGenerating}
          micPermission={micPermission}
        />
      </div>
      )}
      </Suspense>

      <MobileBottomNav
        view={view}
        onNavigate={navigate}
        onOpenMore={() => setMobileSidebarOpen(true)}
        pendingApprovals={pendingApprovals}
        unreadNotifications={unreadNotifications}
      />

      <VoiceView
        open={voiceViewOpen}
        onClose={() => setVoiceViewOpen(false)}
        status={status}
        isRecording={isRecording}
        audioLevel={audioLevel}
        lastUserText={lastUserText}
        lastAssistantText={lastAssistantText}
        onTapMic={handleTapMic}
        onStop={handleVoiceStop}
      />

      <Suspense fallback={null}>
      <SettingsPanel
        open={settingsOpen}
        onNavigate={navigate}
        onClose={() => setSettingsOpen(false)}
        theme={theme}
        setTheme={setTheme}
        replyMode={replyMode}
        setReplyMode={setReplyMode}
        handsFree={handsFree}
        onToggleHandsFree={() => setHandsFree((v) => !v)}
        voiceRate={voiceRate}
        setVoiceRate={setVoiceRate}
        voicePitch={voicePitch}
        setVoicePitch={setVoicePitch}
        voiceName={voiceName}
        setVoiceName={setVoiceName}
        autoSave={autoSave}
        setAutoSave={setAutoSave}
        backendOnline={backendOnline}
        conversationCount={conversations.length}
        onDeleteAll={deleteAllConversations}
        user={user}
        onLogout={onLogout}
      />
      </Suspense>
    </div>
  );
}
