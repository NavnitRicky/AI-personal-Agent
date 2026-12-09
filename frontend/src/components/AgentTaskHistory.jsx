// Agent task history (Stage 4) — recent tasks from the backend, so a
// task survives a refresh. Shown in Settings → Agent tasks.
import { useEffect, useState } from 'react';
import { listAgentTasks } from '../services/apiService.js';

const STATUS_DOT = {
  completed: 'bg-green-400',
  failed: 'bg-red-400',
  cancelled: 'bg-panel-2',
  awaiting_approval: 'bg-amber-400',
  running: 'bg-violet-400',
  planning: 'bg-blue-400',
  pending: 'bg-panel-2',
};

function formatTime(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export default function AgentTaskHistory({ refreshKey }) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);

  // Refresh while the panel is open, so the list does not go stale
  // after a task finishes while Settings is showing.
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      listAgentTasks(10)
        .then((list) => {
          if (!cancelled) setTasks(list || []);
        })
        .catch(() => {
          if (!cancelled) setTasks([]);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    };
    setLoading(true);
    load();
    const timer = window.setInterval(load, 10000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [refreshKey]);

  if (loading) return <p className="text-xs text-text-3">Loading tasks…</p>;
  if (!tasks.length) {
    return (
      <p className="text-xs leading-relaxed text-text-3">
        No agent tasks yet. Ask the assistant to search the web or open a website — for example,
        “Search for the latest React interview questions” — and the task will show up here.
      </p>
    );
  }

  return (
    <ul className="space-y-2">
      {tasks.map((t) => {
        // Send outcomes, when this task sent (or tried to send) one.
        const send = t.toolResults?.send_whatsapp;
        const contact = t.toolResults?.whatsapp_contact;
        const emailSend = t.toolResults?.send_email;
        const emailContact = t.toolResults?.email_contact;
        return (
          <li key={t.id} className="rounded-xl border border-border bg-bg px-3 py-2">
            <div className="flex items-center gap-2">
              <span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[t.status] || STATUS_DOT.pending}`} />
              <p className="min-w-0 flex-1 truncate text-sm text-text">{t.instruction}</p>
              <span className="shrink-0 text-[11px] text-text-3">{formatTime(t.createdAt)}</span>
            </div>
            <p className="mt-0.5 pl-4 text-xs text-text-3">
              {t.status === 'completed' ? 'Completed' : t.status === 'failed' ? `Failed${t.errorMessage ? ` — ${t.errorMessage}` : ''}` : t.status === 'cancelled' ? 'Cancelled' : t.status === 'awaiting_approval' ? 'Waiting for approval' : t.currentStep || t.status}
            </p>
            {send && (
              <p className="mt-0.5 pl-4 text-xs text-text-2">
                WhatsApp → {send.to || contact?.name || 'contact'}
                {send.phone ? ` (${send.phone})` : ''}
                {' — '}
                {send.status === 'sent' ? 'sent' : send.status === 'uncertain' ? 'sent, but not confirmed — check WhatsApp' : `not sent (${send.detail || send.status})`}
                {send.sentAt ? ` · ${formatTime(send.sentAt)}` : ''}
              </p>
            )}
            {emailSend && (
              <p className="mt-0.5 pl-4 text-xs text-text-2">
                Email → {emailSend.to || emailContact?.name || 'contact'}
                {emailSend.subject ? ` — “${emailSend.subject}”` : ''}
                {' — '}
                {emailSend.status === 'sent' ? 'sent' : `not sent (${emailSend.detail || emailSend.status})`}
                {emailSend.sentAt ? ` · ${formatTime(emailSend.sentAt)}` : ''}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}
