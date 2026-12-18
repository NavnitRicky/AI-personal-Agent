// Dedicated module views for Memory, WhatsApp and Agent (Phase 9
// shell). They reuse the existing, verified panels — MemoryManager,
// WhatsAppSettings, AgentTaskHistory + the exact AgentPanel approval
// card — inside the shared workspace chrome instead of burying them
// only in Settings.
import { useCallback, useEffect, useState } from 'react';
import { Bot, RefreshCw, ShieldAlert } from 'lucide-react';
import MemoryManager from './MemoryManager.jsx';
import WhatsAppSettings from './WhatsAppSettings.jsx';
import AgentTaskHistory from './AgentTaskHistory.jsx';
import AgentPanel from './AgentPanel.jsx';
import { EmptyState, WorkspaceHeader } from './shellUtils.jsx';
import { listAgentTasks } from '../services/apiService.js';

function Shell({ title, subtitle, onBack, onOpenMobile, actions, children }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <WorkspaceHeader title={title} subtitle={subtitle} onBack={onBack} onOpenMobile={onOpenMobile} actions={actions} />
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 pb-24 md:px-5 md:pb-6">
        <div className="mx-auto max-w-3xl space-y-4">{children}</div>
      </div>
    </div>
  );
}

export function MemoryWorkspace({ onBack, onOpenMobile }) {
  return (
    <Shell
      title="Memory"
      subtitle="Only approved memories are used in replies — nothing is saved without your approval"
      onBack={onBack}
      onOpenMobile={onOpenMobile}
    >
      <div className="card rounded-2xl p-4">
        <MemoryManager />
      </div>
    </Shell>
  );
}

export function WhatsAppWorkspace({ onBack, onOpenMobile, onNavigate }) {
  return (
    <Shell
      title="WhatsApp"
      subtitle="Connection and approved sends — messages only ever send after your approval"
      onBack={onBack}
      onOpenMobile={onOpenMobile}
    >
      <div className="card rounded-2xl p-4">
        <WhatsAppSettings />
      </div>
      <p className="text-sm leading-relaxed text-text-2">
        To send a message, ask in{' '}
        <button type="button" onClick={() => onNavigate('chat')} className="font-medium text-accent hover:underline">
          Chat
        </button>{' '}
        (for example “Send a WhatsApp message to …”). The agent prepares the exact message and
        waits for your approval on the task card before anything is sent.
      </p>
    </Shell>
  );
}

export function AgentWorkspace({
  onBack,
  onOpenMobile,
  agentTask,
  onCancel,
  onApprove,
  onReject,
  onCloseTask,
  onUpdateDraft,
  onRetry,
  onOpenApproval,
  onNavigate,
}) {
  const [pending, setPending] = useState([]);
  const [refreshKey, setRefreshKey] = useState(0);

  const loadPending = useCallback(async () => {
    try {
      const tasks = await listAgentTasks(50);
      setPending((tasks || []).filter((t) => t.status === 'awaiting_approval'));
    } catch {
      setPending([]);
    }
  }, []);
  useEffect(() => { loadPending(); }, [loadPending, refreshKey, agentTask?.status]);

  return (
    <Shell
      title="Agent"
      subtitle="Web research, browser tasks and approval-gated actions"
      onBack={onBack}
      onOpenMobile={onOpenMobile}
      actions={
        <button
          type="button"
          onClick={() => setRefreshKey((k) => k + 1)}
          aria-label="Refresh agent tasks"
          className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-panel px-3 py-2 text-sm font-medium text-text transition hover:bg-panel-2"
        >
          <RefreshCw className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Refresh</span>
        </button>
      }
    >
      {agentTask && (
        <div className="[&>div]:mx-0 [&>div]:mb-0">
          <AgentPanel
            task={agentTask}
            onCancel={onCancel}
            onApprove={onApprove}
            onReject={onReject}
            onClose={onCloseTask}
            onUpdateDraft={onUpdateDraft}
            onRetry={onRetry}
          />
        </div>
      )}

      {pending.length > 0 && (
        <section aria-label="Pending approvals" className="rounded-2xl border border-amber-500/40 bg-amber-500/[0.07] p-4">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-amber-300">
            <ShieldAlert className="h-4 w-4" aria-hidden /> Waiting for your approval
          </h2>
          <ul className="mt-3 space-y-2">
            {pending.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-panel px-3 py-2.5">
                <p className="min-w-0 flex-1 truncate text-sm text-text">{t.approvalDescription || t.instruction}</p>
                <button
                  type="button"
                  onClick={() => onOpenApproval(t)}
                  className="btn-primary shrink-0 rounded-xl px-3 py-2 text-sm font-semibold text-white transition hover:opacity-90"
                >
                  Review exact preview
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Recent agent tasks" className="card rounded-2xl p-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-text">
          <Bot className="h-4 w-4 text-accent" aria-hidden /> Recent tasks
        </h2>
        <p className="mb-3 mt-1 text-xs leading-relaxed text-text-3">
          Read-only work (searching, opening public pages) runs on its own. Anything that sends,
          publishes, buys or deletes waits for your approval on the exact preview first. Start a
          task from{' '}
          <button type="button" onClick={() => onNavigate('chat')} className="font-medium text-accent hover:underline">
            Chat
          </button>
          .
        </p>
        <AgentTaskHistory refreshKey={refreshKey} />
      </section>

      {!agentTask && pending.length === 0 && (
        <EmptyState text="No task is running right now and nothing is waiting for approval." />
      )}
    </Shell>
  );
}
