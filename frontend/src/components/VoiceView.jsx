import { AnimatePresence, motion } from 'framer-motion';
import { useEffect } from 'react';
import { Mic, Square, X } from 'lucide-react';
import MarkdownText from './MarkdownText.jsx';
import VoiceOrb from './VoiceOrb.jsx';

// Dedicated voice interaction screen. Every state shown here is real:
// listening / recording come from the mic, thinking from the AI
// request, speaking from the browser voice. Tap the orb to start or
// stop recording; Stop ends recording or cuts off the spoken reply.
const STATE_TEXT = {
  idle: 'Tap the mic and speak',
  listening: 'Listening… just speak',
  thinking: 'Thinking…',
  speaking: 'Speaking…',
};

export default function VoiceView({
  open,
  onClose,
  status,
  isRecording,
  audioLevel,
  lastUserText,
  lastAssistantText,
  onTapMic,
  onStop,
}) {
  const effectiveStatus = isRecording ? 'listening' : status;
  const busy = isRecording || status === 'speaking' || status === 'thinking';

  // Escape closes the voice screen.
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex flex-col bg-bg/95 backdrop-blur-md"
        >
          <div className="flex items-center justify-between px-4 py-4 md:px-8">
            <p className="text-sm font-semibold tracking-wide text-text-2">Voice Assistant</p>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close voice view"
              className="rounded-full border border-border bg-panel p-2 text-text-2 transition hover:text-text"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-6 px-4 pb-10">
            <div className="relative">
              {/* Breathing halo behind the orb while listening. */}
              <div aria-hidden className="orb-halo pointer-events-none absolute left-1/2 top-1/2 h-72 w-72 -translate-x-1/2 -translate-y-1/2 rounded-full" />
              <div className="relative">
                <VoiceOrb level={audioLevel} active={isRecording || status === 'listening'} />
              </div>
            </div>

            <p className="relative text-center text-xl font-semibold tracking-tight text-text md:text-2xl">
              {STATE_TEXT[effectiveStatus] || 'Ready'}
            </p>

            {(lastUserText || lastAssistantText) && (
              <div className="relative w-full max-w-xl space-y-3 text-center">
                {lastUserText && (
                  <p className="rounded-2xl border border-border bg-panel/80 px-4 py-3 text-sm leading-relaxed text-text-2">
                    <span className="font-semibold text-text">You: </span>
                    {lastUserText}
                  </p>
                )}
                {lastAssistantText && (
                  <div className="rounded-2xl border border-border bg-panel/80 px-4 py-3 text-left text-[15px] leading-relaxed text-text">
                    <MarkdownText text={lastAssistantText} />
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onTapMic}
                className={`flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold text-white shadow-lg transition active:scale-95 ${
                  isRecording
                    ? 'bg-red-500 shadow-red-500/30'
                    : 'btn-primary shadow-violet-600/30'
                }`}
              >
                <Mic className="h-4 w-4" />
                {isRecording ? 'Tap to stop & send' : 'Tap to speak'}
              </button>
              {busy && (
                <button
                  type="button"
                  onClick={onStop}
                  className="flex items-center gap-2 rounded-full border border-border bg-panel px-5 py-3 text-sm font-semibold text-text transition hover:bg-panel-2 active:scale-95"
                >
                  <Square className="h-4 w-4" />
                  Stop
                </button>
              )}
            </div>
            <p className="text-xs text-text-3">
              {isRecording
                ? 'Recording — your words go to Groq Whisper when you stop.'
                : 'Your voice is processed live. Nothing is recorded until you tap.'}
            </p>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
