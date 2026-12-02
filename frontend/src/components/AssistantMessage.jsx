export default function AssistantMessage({ text }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-start', margin: '8px 0' }}>
      <div style={{ background: '#1e293b', padding: '10px 14px', borderRadius: 16, maxWidth: '80%' }}>{text}</div>
    </div>
  );
}
