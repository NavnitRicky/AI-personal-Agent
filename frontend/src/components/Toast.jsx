// Toast host — listens for 'mpa-toast' events (see utils/toast.js)
// and renders them as a small stack above the composer. No component
// needs to know about it; showToast() is the whole API.
import { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

export default function ToastHost() {
  const [toasts, setToasts] = useState([]);

  useEffect(() => {
    const onToast = (event) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const { message, durationMs } = event.detail || {};
      setToasts((list) => [...list.slice(-2), { id, message }]);
      window.setTimeout(() => {
        setToasts((list) => list.filter((t) => t.id !== id));
      }, durationMs || 5000);
    };
    window.addEventListener('mpa-toast', onToast);
    return () => window.removeEventListener('mpa-toast', onToast);
  }, []);

  if (!toasts.length) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-24 z-[70] flex flex-col items-center gap-2 px-4" aria-live="polite">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="mpa-toast pointer-events-auto flex max-w-lg items-start gap-2 rounded-xl border border-border bg-panel px-4 py-3 text-sm text-text shadow-lift"
          role="alert"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
          <p className="min-w-0 flex-1 leading-relaxed">{t.message}</p>
          <button
            type="button"
            aria-label="Dismiss"
            onClick={() => setToasts((list) => list.filter((x) => x.id !== t.id))}
            className="shrink-0 rounded p-0.5 text-text-3 transition hover:text-text"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
