export default function StatusIndicator({ status }) {
  const labels = { idle: 'Ready', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking…' };
  return <p style={{ color: '#94a3b8', textAlign: 'center', margin: '8px 0' }}>{labels[status] || status}</p>;
}
