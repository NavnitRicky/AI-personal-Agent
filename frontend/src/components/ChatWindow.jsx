import UserMessage from './UserMessage.jsx';
import AssistantMessage from './AssistantMessage.jsx';

export default function ChatWindow({ messages, replyMode = 'voice' }) {
  return (
    <div style={{ flex: 1, overflowY: 'auto', padding: 16, maxWidth: 720, margin: '0 auto', width: '100%' }}>
      {messages.length === 0 && (
        <p style={{ color: '#94a3b8', textAlign: 'center' }}>
          {replyMode === 'voice'
            ? 'Hold the mic and speak, turn on Hands-free and just speak, or type below — I\'ll answer and speak back.'
            : 'Hold the mic and speak, turn on Hands-free and just speak, or type below — I\'ll answer in text.'}
        </p>
      )}
      {messages.map((m, i) => m.role === 'user'
        ? <UserMessage key={i} text={m.content} />
        : <AssistantMessage key={i} text={m.content} />)}
    </div>
  );
}
