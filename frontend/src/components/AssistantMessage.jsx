import { useState } from 'react';
import { Check, Copy, RefreshCw, Sparkles } from 'lucide-react';
import MarkdownText from './MarkdownText';

function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function AssistantMessage({ text, createdAt, isLast, onRegenerate }) {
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
        <div className="max-w-full rounded-3xl rounded-tl-lg border border-border/70 bg-bubble-ai px-4 py-3 text-[15px] leading-relaxed break-words text-text shadow-sm md:max-w-[85%]">
          <MarkdownText text={text} />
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
          {isLast && onRegenerate && (
            <button
              type="button"
              onClick={onRegenerate}
              title="Regenerate response"
              aria-label="Regenerate response"
              className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-text-3 transition hover:bg-panel-2 hover:text-text"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Regenerate
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
