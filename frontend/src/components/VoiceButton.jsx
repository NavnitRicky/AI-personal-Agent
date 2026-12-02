export default function VoiceButton({ isRecording, isBusy, onPress, onRelease }) {
  return (
    <button
      onMouseDown={onPress}
      onMouseUp={onRelease}
      onTouchStart={onPress}
      onTouchEnd={onRelease}
      disabled={isBusy}
      style={{
        width: 72, height: 72, borderRadius: '50%', border: 'none',
        background: isRecording ? '#ef4444' : '#3b82f6',
        color: '#fff', fontSize: 28,
      }}
      aria-label={isRecording ? 'Release to send' : 'Hold to speak'}
    >
      🎙️
    </button>
  );
}
