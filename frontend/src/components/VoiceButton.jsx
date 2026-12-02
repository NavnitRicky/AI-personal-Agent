export default function VoiceButton({ isRecording, isBusy, onPress, onRelease }) {
  // Pointer events (not separate mouse + touch handlers): on a touch
  // screen both mouse and touch handlers can fire, starting recording
  // twice. Pointer events fire once for mouse, touch and pen.
  // No onPointerLeave: it also fires right after pointer-up, so the
  // release handler ran twice and the same message was sent twice.
  // NOTE: this button must NOT be disabled while recording — a disabled
  // button never fires pointer-up, so releasing it would never stop.
  return (
    <button
      onPointerDown={onPress}
      onPointerUp={onRelease}
      onPointerCancel={onRelease}
      onContextMenu={(e) => e.preventDefault()}
      disabled={isBusy}
      style={{
        width: 72, height: 72, borderRadius: '50%', border: 'none',
        background: isRecording ? '#ef4444' : '#3b82f6',
        color: '#fff', fontSize: 28, touchAction: 'none',
      }}
      aria-label={isRecording ? 'Release to send' : 'Hold to speak'}
    >
      🎙️
    </button>
  );
}
