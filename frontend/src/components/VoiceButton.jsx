import { Mic } from 'lucide-react';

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
      type="button"
      onPointerDown={onPress}
      onPointerUp={onRelease}
      onPointerCancel={onRelease}
      onContextMenu={(e) => e.preventDefault()}
      disabled={isBusy}
      aria-label={isRecording ? 'Release to send' : 'Hold to speak'}
      title={isRecording ? 'Release to send' : 'Hold to speak'}
      className={`flex h-10 w-10 shrink-0 touch-none items-center justify-center rounded-full text-white shadow-md transition active:scale-95 disabled:opacity-40 ${
        isRecording
          ? 'animate-pulse-ring bg-red-500 shadow-red-500/30'
          : 'bg-gradient-to-br from-violet-500 to-blue-500 shadow-violet-500/25 hover:opacity-90'
      }`}
    >
      <Mic className="h-5 w-5" />
    </button>
  );
}
