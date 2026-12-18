import { useEffect, useRef } from 'react';
import { MessageSquareText, Mic, Send, Square, Volume2 } from 'lucide-react';
import StatusIndicator from './StatusIndicator.jsx';
import VoiceButton from './VoiceButton.jsx';

// Floating message composer: multiline textarea (Enter sends,
// Shift+Enter adds a line), hold-to-talk mic, send button, plus the
// reply-mode and hands-free toggles. Nothing here is decorative —
// every control is wired to the real handlers in Home.
export default function Composer({
  textInput,
  setTextInput,
  onSendText,
  isBusy,
  status,
  isRecording,
  micBusy,
  onPress,
  onRelease,
  replyMode,
  setReplyMode,
  handsFree,
  onToggleHandsFree,
  onStopSpeaking,
  onStopGenerating,
  micPermission,
}) {
  const textareaRef = useRef(null);

  const autoGrow = () => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  };

  // Shrink back to one line after the message is sent (text cleared).
  useEffect(() => {
    if (!textInput && textareaRef.current) textareaRef.current.style.height = 'auto';
  }, [textInput]);

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSendText();
    }
  };

  return (
    <div className="shrink-0 px-3 pb-3 pt-1 md:px-6 md:pb-5">
      <div className="mx-auto w-full max-w-3xl">
        <StatusIndicator status={isRecording ? 'listening' : status} />

        {/* Reply mode + hands-free */}
        <div className="mb-2 flex flex-wrap items-center justify-center gap-2">
          <div className="flex rounded-full border border-border bg-panel p-1">
            <button
              type="button"
              onClick={() => setReplyMode('voice')}
              title="Voice reply: spoken out loud"
              className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition ${
                replyMode === 'voice' ? 'btn-primary text-white shadow' : 'text-text-2 hover:text-text'
              }`}
            >
              <Volume2 className="h-3.5 w-3.5" />
              Voice reply
            </button>
            <button
              type="button"
              onClick={() => setReplyMode('text')}
              title="Text reply: shown as text only"
              className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium transition ${
                replyMode === 'text' ? 'btn-primary text-white shadow' : 'text-text-2 hover:text-text'
              }`}
            >
              <MessageSquareText className="h-3.5 w-3.5" />
              Text reply
            </button>
          </div>
          <button
            type="button"
            onClick={onToggleHandsFree}
            title={handsFree ? 'Turn hands-free listening off' : 'Turn hands-free listening on — just speak, no button needed'}
            className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
              handsFree
                ? 'border-green-500/50 bg-green-500/10 text-green-400'
                : 'border-border bg-panel text-text-2 hover:text-text'
            }`}
          >
            <Mic className="h-3.5 w-3.5" />
            {handsFree ? 'Hands-free: On' : 'Hands-free: Off'}
          </button>
        </div>

        {/* Input box */}
        <div className="composer-shell flex items-end gap-2 rounded-3xl border border-border bg-input p-2 shadow-soft">
          <VoiceButton isRecording={isRecording} isBusy={micBusy} onPress={onPress} onRelease={onRelease} />
          <textarea
            ref={textareaRef}
            rows={1}
            value={textInput}
            onChange={(e) => {
              setTextInput(e.target.value);
              autoGrow();
            }}
            onKeyDown={handleKeyDown}
            placeholder={replyMode === 'voice' ? 'Type a message… the reply will be spoken out loud' : 'Type a message… the reply will be shown as text'}
            disabled={isBusy}
            aria-label="Type a message"
            className="max-h-[180px] min-h-[40px] flex-1 resize-none bg-transparent px-1 py-2 text-[15px] leading-relaxed text-text outline-none placeholder:text-text-3 disabled:opacity-50"
          />
          <button
            type="button"
            onClick={onSendText}
            disabled={isBusy || !textInput.trim()}
            aria-label="Send message"
            title="Send (Enter)"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-600 to-blue-600 text-white shadow-md shadow-violet-600/25 transition hover:opacity-90 active:scale-95 disabled:opacity-40"
          >
            <Send className="h-4.5 w-4.5" />
          </button>
        </div>
        <div className="flex items-center justify-center gap-3 pt-2">
          {status === 'thinking' && onStopGenerating && (
            <button type="button" onClick={onStopGenerating} className="flex items-center gap-1.5 rounded-full border border-border bg-panel px-3 py-1 text-xs font-medium text-text-2 transition hover:text-text">
              <Square className="h-3 w-3" /> Stop generating
            </button>
          )}
          {status === 'speaking' && onStopSpeaking && (
            <button type="button" onClick={onStopSpeaking} className="flex items-center gap-1.5 rounded-full border border-border bg-panel px-3 py-1 text-xs font-medium text-text-2 transition hover:text-text">
              <Square className="h-3 w-3" /> Stop speaking
            </button>
          )}
          <p className="text-center text-[11px] text-text-3">
            Enter to send · Shift + Enter for a new line · {micPermission === 'denied' ? 'Microphone blocked — typing works' : 'Hold the mic to speak'}
          </p>
        </div>
      </div>
    </div>
  );
}
