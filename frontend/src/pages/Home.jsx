import { useState } from 'react';
import ChatWindow from '../components/ChatWindow.jsx';
import VoiceButton from '../components/VoiceButton.jsx';
import StatusIndicator from '../components/StatusIndicator.jsx';
import { useVoice } from '../hooks/useVoice.js';
import { transcribeAudio, sendChatMessage } from '../services/apiService.js';
import { speakWithBrowserVoice } from '../services/audioService.js';

export default function Home() {
  const [messages, setMessages] = useState([]);
  const [status, setStatus] = useState('idle');
  const { isRecording, startRecording, stopRecording } = useVoice();

  const handlePress = async () => {
    try { setStatus('listening'); await startRecording(); }
    catch { setStatus('idle'); alert('Microphone access is needed to record.'); }
  };

  const handleRelease = async () => {
    try {
      const blob = await stopRecording();
      if (!blob) return;
      setStatus('thinking');
      const text = await transcribeAudio(blob);
      if (!text.trim()) { setStatus('idle'); return; }
      const history = [...messages, { role: 'user', content: text }];
      setMessages(history);
      const reply = await sendChatMessage(text, history);
      setMessages([...history, { role: 'assistant', content: reply }]);
      setStatus('speaking');
      // Reply is spoken by the browser's built-in voice — free, no TTS API.
      await speakWithBrowserVoice(reply);
    } catch (err) {
      alert(err.message || 'Something went wrong.');
    } finally { setStatus('idle'); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}>
      <header style={{ padding: 16, textAlign: 'center', borderBottom: '1px solid #1e293b' }}>
        <h1 style={{ margin: 0 }}>MyPersonalAI</h1>
      </header>
      <ChatWindow messages={messages} />
      <StatusIndicator status={isRecording ? 'listening' : status} />
      <div style={{ display: 'flex', justifyContent: 'center', padding: 20 }}>
        <VoiceButton isRecording={isRecording} isBusy={status === 'thinking' || status === 'speaking'} onPress={handlePress} onRelease={handleRelease} />
      </div>
    </div>
  );
}
