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
  const pressStartedAtRef = useRef(0);
  const { isRecording, startRecording, stopRecording } = useVoice();

  // Load saved chats from the backend on start.
  useEffect(() => {
    listConversations().then(setConversations).catch(() => {});
  }, []);

  const startNewChat = () => {
    setMessages([]);
    setCurrentId(newConversationId());
    setStatus('idle');
  };

  const openConversation = async (id) => {
    try {
      const conv = await getConversation(id);
      setCurrentId(conv.id);
      setMessages(conv.messages || []);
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

  const handlePress = async () => {
    try { pressStartedAtRef.current = Date.now(); setStatus('listening'); await startRecording(); }
    catch { setStatus('idle'); alert('Microphone access is needed to record.'); }
  };

  const handleRelease = async () => {
    try {
      const blob = await stopRecording();
      if (!blob) return;
      // Groq Whisper needs at least 0.01s of audio. A quick tap sends
      // almost nothing, so catch it here with a friendly message
      // instead of a raw Groq "audio_too_short" error.
      const heldMs = Date.now() - pressStartedAtRef.current;
      if (heldMs < 700 || blob.size < 1000) {
        setStatus('idle');
        alert('That was too short — hold the mic button, speak a full sentence, then let go.');
        return;
      }
      setStatus('thinking');
      const text = await transcribeAudio(blob);
      if (!text.trim()) { setStatus('idle'); return; }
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
      setStatus('speaking');
      // Reply is spoken by the browser's built-in voice — free, no TTS API.
      await speakWithBrowserVoice(reply);
    } catch (err) {
      alert(err.message || 'Something went wrong.');
    } finally { setStatus('idle'); }
  };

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
            <p style={{ color: '#64748b', fontSize: 13 }}>No saved chats yet. Your chats will appear here after you speak.</p>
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
        <ChatWindow messages={messages} />
        <StatusIndicator status={isRecording ? 'listening' : status} />
        <div style={{ display: 'flex', justifyContent: 'center', padding: 20 }}>
          <VoiceButton isRecording={isRecording} isBusy={status === 'thinking' || status === 'speaking'} onPress={handlePress} onRelease={handleRelease} />
        </div>
      </div>
    </div>
  );
}
