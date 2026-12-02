import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function UserMessage({ text, createdAt }) {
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
    <div className="group flex flex-col items-end gap-1 py-2">
      <div className="max-w-[85%] rounded-3xl rounded-br-lg bg-gradient-to-r from-violet-600 to-blue-600 px-4 py-3 text-[15px] leading-relaxed whitespace-pre-wrap break-words text-white shadow-md shadow-violet-600/20 md:max-w-[75%]">
        {text}
      </div>
      <div className="flex items-center gap-2 pr-1">
        {createdAt && <span className="text-[11px] text-text-3">{formatTime(createdAt)}</span>}
        <button
          type="button"
          onClick={copy}
          title="Copy message"
          aria-label="Copy message"
          className="rounded p-1 text-text-3 opacity-0 transition hover:text-text group-hover:opacity-100"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-green-400" /> : <Copy className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  );
}
