export default function UserMessage({ text }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '8px 0' }}>
      <div style={{ background: '#3b82f6', color: '#fff', padding: '10px 14px', borderRadius: 16, maxWidth: '80%' }}>{text}</div>
    </div>
  );
}
