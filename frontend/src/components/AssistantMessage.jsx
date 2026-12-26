import { useState } from 'react';
import { Check, Copy, RefreshCw, Sparkles, Square, Volume2 } from 'lucide-react';
import MarkdownText from './MarkdownText';

function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function AssistantMessage({ text, createdAt, isLast, onRegenerate, failed = false, streaming = false, isSpeaking = false, onPlay = null }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="group flex gap-3 py-2.5">
      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-blue-500 text-white shadow-md shadow-violet-500/30 ring-1 ring-white/15">
        <Sparkles className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="bubble-in max-w-full rounded-3xl rounded-tl-lg border border-border/70 bg-bubble-ai px-4 py-3 text-[15px] leading-relaxed break-words text-text shadow-sm md:max-w-[85%]">
          <MarkdownText text={text} />
          {streaming && <span aria-hidden className="ml-1 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-accent align-text-bottom" />}
        </div>
        <div className="flex items-center gap-1 pt-1">
          {createdAt && <span className="px-1 text-[11px] text-text-3">{formatTime(createdAt)}</span>}
          <button
            type="button"
            onClick={copy}
            title="Copy response"
            aria-label="Copy response"
            className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-text-3 transition hover:bg-panel-2 hover:text-text"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-green-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          {onPlay && !streaming && (
            <button
              type="button"
              onClick={onPlay}
              title={isSpeaking ? 'Stop speaking' : 'Play this reply out loud'}
              aria-label={isSpeaking ? 'Stop speaking' : 'Play this reply out loud'}
              className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-text-3 transition hover:bg-panel-2 hover:text-text"
            >
              {isSpeaking ? <Square className="h-3.5 w-3.5 text-red-400" /> : <Volume2 className="h-3.5 w-3.5" />}
              {isSpeaking ? 'Stop' : 'Play'}
            </button>
          )}
          {isLast && onRegenerate && !streaming && (
            <button
              type="button"
              onClick={onRegenerate}
              title={failed ? 'Retry this message' : 'Regenerate response'}
              aria-label={failed ? 'Retry this message' : 'Regenerate response'}
              className={`flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition hover:bg-panel-2 hover:text-text ${failed ? 'font-medium text-amber-400' : 'text-text-3'}`}
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {failed ? 'Retry' : 'Regenerate'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
