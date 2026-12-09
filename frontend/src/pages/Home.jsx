import { useEffect, useRef, useState } from 'react';
import { AudioLines, Menu, Moon, Settings as SettingsIcon, Sun } from 'lucide-react';
import ChatWindow from '../components/ChatWindow.jsx';
import Composer from '../components/Composer.jsx';
import AgentPanel from '../components/AgentPanel.jsx';
import { ForgetCard, MemorySuggestionCard } from '../components/MemoryCards.jsx';
import SettingsPanel from '../components/SettingsPanel.jsx';
import Sidebar from '../components/Sidebar.jsx';
import VoiceView from '../components/VoiceView.jsx';
import { useTheme } from '../hooks/useTheme.js';
import { useVoice } from '../hooks/useVoice.js';
import {
  transcribeAudio,
  sendChatMessage,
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
  /\b(search|find|look\s+up|lookup|google|browse|open|visit|check|latest|news|jobs|interview|research|summar|extract|collect|website|web\s?site|webpage|company|prepare|draft|send|message|msg|tell|text|whatsapp|email|post|publish|share|tweet|buy|purchase|pay|book|order|delete|remove|unsubscribe|cancel|apply|submit)\b/i;
const URL_PATTERN = /https?:\/\/|www\./i;
function looksLikeAgentTask(text) {
  return AGENT_PATTERN.test(text) || URL_PATTERN.test(text);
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

// The backend only stores role + content per message, so timestamps
// are kept client-side only: they show while you are in the session
// and are not persisted. Strip them before any API call so the
// backend / Groq only ever sees { role, content }.
const stripForApi = (messages) => messages.map(({ role, content }) => ({ role, content }));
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

export default function Home() {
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
  // Personal Memory System: a pending memory the assistant noticed
  // (awaiting Remember / Edit / Don't remember), and saved memories
  // matching a "forget my ..." request (awaiting Remove / Keep).
  const [memorySuggestion, setMemorySuggestion] = useState(null);
  const [forgetCandidates, setForgetCandidates] = useState([]);
  // Stage 4 agent: the active task shown in the AgentPanel. The task
  // runs on the backend; this page polls its status until it finishes.
  const [agentTask, setAgentTask] = useState(null);
  const agentPollRef = useRef(null);
  // Latest values for the agent poll callback (it runs later, outside
  // the render that started the task).
  const latestRef = useRef({});
  latestRef.current = { messages, currentId, replyMode, voiceRate, voicePitch, voiceName, autoSave };
  const { theme, setTheme } = useTheme();

  // Guards against double-sends: the same voice message or text must
  // never be sent twice, even if a button / release event fires twice.
  const sendingRef = useRef(false);
  const releaseRef = useRef(false);
  const { isRecording, audioLevel, startRecording, stopRecording, startAutoListen, stopAutoListen } = useVoice();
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
  }, []);

  const startNewChat = () => {
    setMessages([]);
    setTextInput('');
    setCurrentId(newConversationId());
    setStatus('idle');
    setMemorySuggestion(null);
    setForgetCandidates([]);
  };

  const openConversation = async (id) => {
    try {
      const conv = await getConversation(id);
      setCurrentId(conv.id);
      setMessages(conv.messages || []);
      setTextInput('');
      setStatus('idle');
      setMemorySuggestion(null);
      setForgetCandidates([]);
      setMobileSidebarOpen(false);
    } catch (err) {
      showToast(err.message || 'Could not open that chat.');
    }
  };

  const handleDelete = async (id, title) => {
    if (!window.confirm(`Delete this saved chat?\n\n"${title}"\n\nThis cannot be undone.`)) return;
    try {
      await deleteConversation(id);
      setConversations((list) => list.filter((c) => c.id !== id));
      if (id === currentId) startNewChat();
    } catch (err) {
      showToast(err.message || 'Could not delete that chat.');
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
        title: chatTitle(fullMessages),
        messages: stripForApi(fullMessages),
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
  const speakReply = async (reply, mode) => {
    if (mode !== 'voice') return;
    setStatus('speaking');
    try {
      await speakWithBrowserVoice(stripMarkdownForSpeech(reply), { rate: voiceRate, pitch: voicePitch, voiceName });
    } catch {
      /* text reply already shown */
    }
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
          title: chatTitle(fullMessages),
          messages: stripForApi(fullMessages),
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
    } catch (err) {
      showToast(err.message || 'Could not reject that task.');
    }
  };

  // Edit the recipient/message of a task awaiting approval (WhatsApp
  // approval card). The backend re-resolves the contact and returns
  // the updated task — approving afterwards approves the edited
  // version, never the pre-edit one.
  const handleAgentUpdateDraft = async ({ recipient, message, subject }) => {
    if (!agentTask) return;
    const task = await updateAgentTaskDraft(agentTask.id, { recipient, message, subject });
    setAgentTask(task);
  };

  // Send a message — from voice (transcribed) or from typing — and get
  // the reply back. Used by both paths, so typed chats are saved and
  // answered from history exactly like voice chats.
  const sendMessage = async (text) => {
    // No isBusy check here on purpose: when this is called from voice,
    // the closure still thinks recording is in progress (isRecording
    // was true when the release handler was created), so checking it
    // would silently drop every voice message. The Send button and the
    // mic button are already disabled while thinking / speaking, so
    // double-sends are prevented by the UI instead.
    if (!text.trim()) return;
    if (sendingRef.current) return; // already sending this message
    sendingRef.current = true;
    // Agent instructions (search the web, open a site, research, ...)
    // run as background tasks instead of a normal chat reply.
    if (looksLikeAgentTask(text)) {
      try {
        await sendAgentMessage(text);
      } finally {
        sendingRef.current = false;
      }
      return;
    }
    // Capture the mode at send time, so switching it mid-reply does
    // not change how this reply comes back.
    const mode = replyMode;
    const history = [...messages, { role: 'user', content: text, createdAt: nowIso() }];
    try {
      setStatus('thinking');
      setMessages(history);
      // The backend also uses earlier saved chats as memory, so the
      // reply can be based on your history, not just this chat. The
      // response can also carry a pending memory suggestion and any
      // saved memories matching a "forget my ..." request.
      const chatResult = await sendChatMessage(text, stripForApi(history), currentId);
      const reply = chatResult.reply;
      setMemorySuggestion(chatResult.memorySuggestion || null);
      setForgetCandidates(chatResult.forgetCandidates || []);
      const fullMessages = [...history, { role: 'assistant', content: reply, createdAt: nowIso() }];
      setMessages(fullMessages);
      await persistConversation(fullMessages, reply);
      await speakReply(reply, mode);
    } catch (err) {
      const message = err.message || 'Something went wrong.';
      showToast(message);
      // The failure is also part of the conversation, not just a
      // toast that disappears: the assistant says so honestly, and
      // the message is saved like any other reply (the same pattern
      // failed agent tasks already use).
      const failureText = `I couldn't answer that: ${message}`;
      const fullMessages = [...history, { role: 'assistant', content: failureText, createdAt: nowIso() }];
      setMessages(fullMessages);
      try {
        await persistConversation(fullMessages, failureText);
      } catch {
        // Saving is best-effort; the message is already on screen.
      }
    } finally {
      sendingRef.current = false;
      setStatus('idle');
    }
  };

  // Regenerate the last assistant reply: re-send the last user message
  // without adding it to the chat again, and replace the old reply.
  const regenerateLast = async () => {
    if (sendingRef.current) return;
    const lastUserIndex = messages.map((m) => m.role).lastIndexOf('user');
    if (lastUserIndex < 0) return;
    const historyUpToUser = messages.slice(0, lastUserIndex + 1);
    const userText = messages[lastUserIndex].content;
    sendingRef.current = true;
    const mode = replyMode;
    try {
      setStatus('thinking');
      setMessages(historyUpToUser);
      const chatResult = await sendChatMessage(userText, stripForApi(historyUpToUser), currentId);
      const reply = chatResult.reply;
      setMemorySuggestion(chatResult.memorySuggestion || null);
      setForgetCandidates(chatResult.forgetCandidates || []);
      const fullMessages = [...historyUpToUser, { role: 'assistant', content: reply, createdAt: nowIso() }];
      setMessages(fullMessages);
      await persistConversation(fullMessages, reply);
      await speakReply(reply, mode);
    } catch (err) {
      const message = err.message || 'Something went wrong.';
      showToast(message);
      // Same as sendMessage: the failure belongs in the conversation,
      // not only in a toast that disappears.
      const failureText = `I couldn't answer that: ${message}`;
      const fullMessages = [...historyUpToUser, { role: 'assistant', content: failureText, createdAt: nowIso() }];
      setMessages(fullMessages);
      try {
        await persistConversation(fullMessages, failureText);
      } catch {
        // Saving is best-effort; the message is already on screen.
      }
    } finally {
      sendingRef.current = false;
      setStatus('idle');
    }
  };

  const handleSendText = async () => {
    const text = textInput.trim();
    if (!text) return;
    setTextInput('');
    await sendMessage(text);
  };

  const handlePress = async () => {
    try {
      setStatus('listening');
      await startRecording();
    } catch (err) {
      setStatus('idle');
      showToast(
        err?.name === 'NotAllowedError'
          ? 'Microphone access is blocked. Allow the mic in Chrome (lock icon in the address bar > Site settings > Microphone > Allow), then reload the page.'
          : `Microphone error: ${err?.message || 'Microphone access is needed to record.'}`,
        8000
      );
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
        showToast(
          err?.name === 'NotAllowedError'
            ? 'Microphone access is blocked. Allow the mic in Chrome (lock icon in the address bar > Site settings > Microphone > Allow), then reload the page.'
            : `Microphone error: ${err?.message || 'Microphone access is needed for hands-free listening.'}`
        );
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
  const currentTitle = chatTitle(messages);

  return (
    <div className="flex h-full bg-bg text-text">
      <Sidebar
        conversations={conversations}
        currentId={currentId}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((v) => !v)}
        onNewChat={() => {
          startNewChat();
          setMobileSidebarOpen(false);
        }}
        onOpen={openConversation}
        onDelete={handleDelete}
        onOpenSettings={() => setSettingsOpen(true)}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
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
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${backendOnline ? 'bg-green-400' : 'bg-red-400'}`} />
              {backendOnline ? 'Groq · openai/gpt-oss-120b' : 'Backend offline'}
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

        <ChatWindow
          messages={messages}
          status={status}
          replyMode={replyMode}
          onPrompt={sendMessage}
          onRegenerate={regenerateLast}
        />

        {memorySuggestion && (
          <MemorySuggestionCard
            suggestion={memorySuggestion}
            onApprove={approveSuggestion}
            onReject={rejectSuggestion}
            onEdit={editSuggestion}
          />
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
        />
      </div>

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

      <SettingsPanel
        open={settingsOpen}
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
      />
    </div>
  );
}
