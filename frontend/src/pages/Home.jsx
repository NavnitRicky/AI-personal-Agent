import { useEffect, useRef, useState } from 'react';
import ChatWindow from '../components/ChatWindow.jsx';
import VoiceButton from '../components/VoiceButton.jsx';
import StatusIndicator from '../components/StatusIndicator.jsx';
import { useVoice } from '../hooks/useVoice.js';
import {
  transcribeAudio,
  sendChatMessage,
  listConversations,
  getConversation,
  saveConversation,
  deleteConversation,
  checkBackendHealth,
} from '../services/apiService.js';
import { speakWithBrowserVoice } from '../services/audioService.js';

function newConversationId() {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function chatTitle(messages) {
  const firstUser = messages.find((m) => m.role === 'user');
  return (firstUser?.content || 'New chat').slice(0, 60);
}

export default function Home() {
  const [messages, setMessages] = useState([]);
  const [status, setStatus] = useState('idle');
  const [conversations, setConversations] = useState([]);
  const [currentId, setCurrentId] = useState(() => newConversationId());
  const [textInput, setTextInput] = useState('');
  const [handsFree, setHandsFree] = useState(false);
  const [backendOnline, setBackendOnline] = useState(true);
  // Reply mode: 'voice' = reply spoken out loud (the existing
  // Voice → Voice and Text → Voice behaviour), 'text' = reply shown
  // as text only (the new Voice → Text and Text → Text behaviour).
  // Default is 'voice', so nothing existing changes unless the user
  // switches it. Remembered in localStorage across reloads.
  const [replyMode, setReplyMode] = useState(() => {
    try { return localStorage.getItem('mypersonalai-reply-mode') === 'text' ? 'text' : 'voice'; }
    catch { return 'voice'; }
  });
  useEffect(() => {
    try { localStorage.setItem('mypersonalai-reply-mode', replyMode); } catch { /* private mode */ }
  }, [replyMode]);
  // Guards against double-sends: the same voice message or text must
  // never be sent twice, even if a button / release event fires twice.
  const sendingRef = useRef(false);
  const releaseRef = useRef(false);
  const { isRecording, startRecording, stopRecording, startAutoListen, stopAutoListen } = useVoice();
  const isBusy = status === 'thinking' || status === 'speaking' || isRecording;
  // Mic button must NOT be disabled while recording: a disabled button
  // never fires mouse-up, so releasing it would never stop recording.
  // Only disable it while thinking / speaking, or while hands-free
  // listening is on (the mic is already listening then).
  const micBusy = status === 'thinking' || status === 'speaking' || handsFree;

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
  };

  const openConversation = async (id) => {
    try {
      const conv = await getConversation(id);
      setCurrentId(conv.id);
      setMessages(conv.messages || []);
      setTextInput('');
      setStatus('idle');
    } catch (err) {
      alert(err.message || 'Could not open that chat.');
    }
  };

  const handleDelete = async (id, title) => {
    if (!window.confirm(`Delete this saved chat?\n\n"${title}"\n\nThis cannot be undone.`)) return;
    try {
      await deleteConversation(id);
      setConversations((list) => list.filter((c) => c.id !== id));
      if (id === currentId) startNewChat();
    } catch (err) {
      alert(err.message || 'Could not delete that chat.');
    }
  };

  // Send a message — from voice (transcribed) or from typing — and get
  // the reply back. Used by both paths, so typed chats are saved and
  // answered from history exactly like voice chats. The reply is
  // spoken out loud only when replyMode is 'voice'; in 'text' mode
  // the reply is shown as text only and nothing is spoken.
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
    // Capture the mode at send time, so switching it mid-reply does
    // not change how this reply comes back.
    const mode = replyMode;
    try {
      setStatus('thinking');
      const history = [...messages, { role: 'user', content: text }];
      setMessages(history);
      // The backend also uses earlier saved chats as memory, so the
      // reply can be based on your history, not just this chat.
      const reply = await sendChatMessage(text, history, currentId);
      const fullMessages = [...history, { role: 'assistant', content: reply }];
      setMessages(fullMessages);
      // Save this chat (auto-saved after every reply).
      try {
        const saved = await saveConversation({ id: currentId, title: chatTitle(fullMessages), messages: fullMessages });
        setConversations((list) => {
          const rest = list.filter((c) => c.id !== currentId);
          return [{ ...saved, preview: reply.slice(0, 80) }, ...rest];
        });
      } catch { /* chat still works even if saving fails */ }
      // Voice mode (existing behaviour): reply is spoken by the
      // browser's built-in voice — free, no TTS API. Speaking is
      // non-blocking: if the browser voice fails or is interrupted,
      // the chat text is already shown and saved, so do not pop up
      // an error for it. Text mode: skip speaking entirely — the
      // reply stays as text in the chat, nothing is spoken.
      if (mode === 'voice') {
        setStatus('speaking');
        try { await speakWithBrowserVoice(reply); } catch { /* text reply already shown */ }
      }
    } catch (err) {
      alert(err.message || 'Something went wrong.');
    } finally { sendingRef.current = false; setStatus('idle'); }
  };

  const handleSendText = async () => {
    const text = textInput.trim();
    if (!text) return;
    setTextInput('');
    await sendMessage(text);
  };

  const handlePress = async () => {
    try { setStatus('listening'); await startRecording(); }
    catch (err) {
      setStatus('idle');
      alert(err?.name === 'NotAllowedError'
        ? 'Microphone access is blocked. Allow the mic in Chrome (lock icon in the address bar > Site settings > Microphone > Allow), then reload the page.'
        : `Microphone error: ${err?.message || 'Microphone access is needed to record.'}`);
    }
  };

  const handleRelease = async () => {
    if (releaseRef.current) return; // pointer-up already being handled
    releaseRef.current = true;
    try {
      const blob = await stopRecording();
      if (!blob) return;
      // Only a near-empty recording (a quick tap, almost no audio) is
      // rejected here. The old check also rejected anything held under
      // 700ms or under 1000 bytes — a normal short sentence spoken
      // quickly could fail that even though it was fine, and Groq only
      // needs 0.01s of audio. So send anything real to Groq and let it
      // decide; if it does say the audio is too short, show a
      // friendly message instead of its raw error.
      if (blob.size < 200) {
        setStatus('idle');
        alert('That was too short — hold the mic button, speak a full sentence, then let go.');
        return;
      }
      const text = await transcribeAudio(blob);
      if (!text.trim()) { setStatus('idle'); return; }
      await sendMessage(text);
    } catch (err) {
      alert(/too short/i.test(err.message || '')
        ? 'That was too short — hold the mic button, speak a full sentence, then let go.'
        : (err.message || 'Something went wrong.'));
      setStatus('idle');
    } finally {
      releaseRef.current = false;
    }
  };

  // Hands-free: called with the audio the auto-listener captured when
  // it heard you speak and then heard silence. Same path as the mic
  // button — transcribe, chat, save, then reply (spoken in voice
  // mode, text only in text mode) — then listening resumes
  // automatically when the status goes back to idle.
  const handleAutoSpeech = async (blob) => {
    try {
      if (!blob || blob.size < 200) { setStatus('idle'); return; }
      setStatus('listening');
      const text = await transcribeAudio(blob);
      if (!text.trim()) { setStatus('idle'); return; }
      await sendMessage(text);
    } catch (err) {
      alert(err.message || 'Something went wrong.');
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
    if (!handsFree) { stopAutoListen(); return; }
    if (status !== 'idle') return;
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      startAutoListen((blob) => handleAutoSpeechRef.current(blob)).catch((err) => {
        setHandsFree(false);
        setStatus('idle');
        alert(err?.name === 'NotAllowedError'
          ? 'Microphone access is blocked. Allow the mic in Chrome (lock icon in the address bar > Site settings > Microphone > Allow), then reload the page.'
          : `Microphone error: ${err?.message || 'Microphone access is needed for hands-free listening.'}`);
      });
    }, 600);
    return () => { cancelled = true; clearTimeout(timer); stopAutoListen(); };
  }, [handsFree, status, startAutoListen, stopAutoListen]);

  return (
    <div style={{ display: 'flex', height: '100vh' }}>
      <aside style={{ width: 260, flexShrink: 0, borderRight: '1px solid #1e293b', display: 'flex', flexDirection: 'column', padding: 12 }}>
        <button
          type="button"
          onClick={startNewChat}
          style={{ padding: '10px 12px', borderRadius: 8, border: '1px solid #334155', background: '#1e293b', color: '#fff', cursor: 'pointer', marginBottom: 12 }}
        >
          + New chat
        </button>
        <p style={{ margin: '0 0 8px', color: '#94a3b8', fontSize: 13 }}>Saved chats</p>
        <div style={{ flex: 1, overflowY: 'auto' }}>
          {conversations.length === 0 && (
            <p style={{ color: '#64748b', fontSize: 13 }}>No saved chats yet. Your chats will appear here after you speak or type.</p>
          )}
          {conversations.map((c) => (
            <div
              key={c.id}
              onClick={() => openConversation(c.id)}
              style={{
                display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', borderRadius: 8,
                cursor: 'pointer', background: c.id === currentId ? '#1e293b' : 'transparent',
              }}
            >
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontSize: 14 }}>{c.title}</div>
                <div style={{ color: '#64748b', fontSize: 12 }}>{c.messageCount} messages</div>
              </div>
              <button
                type="button"
                title="Delete this chat"
                aria-label={`Delete ${c.title}`}
                onClick={(e) => { e.stopPropagation(); handleDelete(c.id, c.title); }}
                style={{ border: 'none', background: 'transparent', color: '#94a3b8', cursor: 'pointer', fontSize: 16, padding: 4 }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </aside>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
        <header style={{ padding: 16, textAlign: 'center', borderBottom: '1px solid #1e293b' }}>
          <h1 style={{ margin: 0 }}>MyPersonalAI</h1>
        </header>
        {!backendOnline && (
          <p style={{ margin: 0, padding: '10px 16px', background: '#7f1d1d', color: '#fecaca', fontSize: 14, textAlign: 'center' }}>
            Backend is offline — in a terminal run <b>npm run dev:backend</b>, wait for “Server is listening on port 5001”, then refresh this page.
          </p>
        )}
        <ChatWindow messages={messages} replyMode={replyMode} />
        <StatusIndicator status={isRecording ? 'listening' : status} />
        <div style={{ display: 'flex', justifyContent: 'center', gap: 8, padding: '8px 20px 0' }}>
          <button
            type="button"
            onClick={() => setReplyMode('voice')}
            title="Voice → Voice and Text → Voice: the reply is spoken out loud"
            style={{
              padding: '8px 16px', borderRadius: 999, border: '1px solid #334155',
              background: replyMode === 'voice' ? '#3b82f6' : '#1e293b', color: '#fff', cursor: 'pointer', fontSize: 14,
            }}
          >
            🔊 Voice reply
          </button>
          <button
            type="button"
            onClick={() => setReplyMode('text')}
            title="Voice → Text and Text → Text: the reply is shown as text only"
            style={{
              padding: '8px 16px', borderRadius: 999, border: '1px solid #334155',
              background: replyMode === 'text' ? '#3b82f6' : '#1e293b', color: '#fff', cursor: 'pointer', fontSize: 14,
            }}
          >
            💬 Text reply
          </button>
        </div>
        <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 20px 0' }}>
          <VoiceButton isRecording={isRecording} isBusy={micBusy} onPress={handlePress} onRelease={handleRelease} />
        </div>
        <div style={{ display: 'flex', justifyContent: 'center', padding: '10px 20px 0' }}>
          <button
            type="button"
            onClick={() => setHandsFree((v) => !v)}
            style={{
              padding: '8px 16px', borderRadius: 999, border: '1px solid #334155',
              background: handsFree ? '#16a34a' : '#1e293b', color: '#fff', cursor: 'pointer', fontSize: 14,
            }}
          >
            {handsFree ? '🎙 Hands-free: On — just speak, no button needed' : '🎙 Hands-free: Off — tap to listen without the mic button'}
          </button>
        </div>
        <div style={{ display: 'flex', gap: 8, padding: 16, maxWidth: 720, margin: '0 auto', width: '100%' }}>
          <input
            type="text"
            value={textInput}
            onChange={(e) => setTextInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleSendText(); }}
            placeholder={replyMode === 'voice' ? 'Type a message… the reply will be spoken out loud' : 'Type a message… the reply will be shown as text'}
            disabled={isBusy}
            style={{ flex: 1, padding: '10px 12px', borderRadius: 8, border: '1px solid #334155', background: '#0f172a', color: '#fff', outline: 'none' }}
          />
          <button
            type="button"
            onClick={handleSendText}
            disabled={isBusy || !textInput.trim()}
            style={{ padding: '10px 16px', borderRadius: 8, border: '1px solid #334155', background: '#1e293b', color: '#fff', cursor: 'pointer' }}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
