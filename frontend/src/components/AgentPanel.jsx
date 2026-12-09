// Agent activity panel (Stage 4) — shows a running agent task inside
// the chat: the execution plan, live progress, cancel, the approval
// card when the agent needs permission, and the results when it
// finishes. Results render as Markdown (headings, bullets, links),
// so a summary always looks organised; its Sources section carries
// the links, so there is no separate sources list.
import { AlertTriangle, Check, ChevronDown, ChevronUp, Loader2, ShieldAlert, X } from 'lucide-react';
import { useState } from 'react';
import MarkdownText from './MarkdownText';
import { getApprovalDetails } from './approvalDetails';

const STATUS_LABEL = {
  pending: 'Queued',
  planning: 'Planning',
  awaiting_approval: 'Needs your approval',
  running: 'Working',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const STATUS_STYLE = {
  pending: 'bg-panel-2 text-text-2',
  planning: 'bg-blue-500/15 text-blue-400',
  awaiting_approval: 'bg-amber-500/15 text-amber-400',
  running: 'bg-violet-500/15 text-violet-300',
  completed: 'bg-green-500/15 text-green-400',
  failed: 'bg-red-500/15 text-red-400',
  cancelled: 'bg-panel-2 text-text-3',
};

function StepRow({ step, index }) {
  const icon =
    step.status === 'completed' ? (
      <Check className="h-4 w-4 text-green-400" />
    ) : step.status === 'failed' ? (
      <X className="h-4 w-4 text-red-400" />
    ) : step.status === 'running' ? (
      <Loader2 className="h-4 w-4 animate-spin text-violet-300" />
    ) : (
      <span className="flex h-4 w-4 items-center justify-center rounded-full border border-border text-[10px] text-text-3">{index + 1}</span>
    );
  return (
    <li className="flex items-start gap-2 py-1">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0">
        <p className="text-sm text-text">{step.purpose || step.tool}</p>
        {step.error && <p className="mt-0.5 text-xs text-red-400">{step.error}</p>}
      </div>
    </li>
  );
}

export default function AgentPanel({ task, onCancel, onApprove, onReject, onClose, onUpdateDraft }) {
  const [showPlan, setShowPlan] = useState(true);
  const [editing, setEditing] = useState(false);
  const [editRecipient, setEditRecipient] = useState('');
  const [editMessage, setEditMessage] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editError, setEditError] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  if (!task) return null;
  const active = ['pending', 'planning', 'running'].includes(task.status);
  const awaiting = task.status === 'awaiting_approval';
  const done = task.status === 'completed';
  const failed = task.status === 'failed';
  // What the user is being asked to approve: the prepared draft, its
  // recipient, and what went wrong if no draft could be prepared.
  // The draft lives in toolResults.prepare_message — the panel used
  // to read only task.summary, which is empty while a task waits.
  // For WhatsApp sends the card also shows the resolved number (or
  // the ambiguity) from toolResults.whatsapp_contact.
  const approval = awaiting ? getApprovalDetails(task) : null;
  const isWhatsApp = Boolean(approval?.isWhatsApp);
  const isEmail = Boolean(approval?.isEmail);

  const startEditing = () => {
    setEditRecipient(approval?.recipient || '');
    setEditMessage(approval?.draft || '');
    setEditSubject(approval?.subject || '');
    setEditError('');
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!editRecipient.trim() || !editMessage.trim()) {
      setEditError('Both a recipient and a message are required.');
      return;
    }
    if (isEmail && !editSubject.trim()) {
      setEditError('A subject is required for email.');
      return;
    }
    setSavingEdit(true);
    setEditError('');
    try {
      await onUpdateDraft({
        recipient: editRecipient.trim(),
        message: editMessage.trim(),
        ...(isEmail ? { subject: editSubject.trim() } : {}),
      });
      setEditing(false);
    } catch (err) {
      setEditError(err.message || 'Could not save the edit.');
    } finally {
      setSavingEdit(false);
    }
  };
  const steps = Array.isArray(task.steps) ? task.steps : [];
  // Progress: completed steps plus half a step while one is running,
  // so the bar moves during the first step instead of sitting at 0%.
  // Capped below 100% until the task is actually done.
  const completedSteps = steps.filter((s) => s.status === 'completed').length;
  const hasRunningStep = steps.some((s) => s.status === 'running');
  const progress = done
    ? 100
    : task.totalSteps > 0
      ? Math.min(
          95,
          Math.round(
            ((steps.length ? completedSteps + (hasRunningStep ? 0.5 : 0) : task.stepIndex || 0) /
              task.totalSteps) *
              100
          )
        )
      : active
        ? 10
        : 100;

  return (
    <div className="card mx-3 mb-3 overflow-hidden rounded-2xl border border-border md:mx-5">
      {/* Header: task name + status + cancel/close */}
      <div className="flex items-center gap-3 border-b border-border px-4 py-3">
        <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
          active ? 'bg-violet-500/15 text-violet-300' : awaiting ? 'bg-amber-500/15 text-amber-400' : done ? 'bg-green-500/15 text-green-400' : 'bg-red-500/15 text-red-400'
        }`}>
          {active ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : awaiting ? (
            <ShieldAlert className="h-4 w-4" />
          ) : done ? (
            <Check className="h-4 w-4" />
          ) : (
            <AlertTriangle className="h-4 w-4" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-text">Agent task</p>
          <p className="truncate text-xs text-text-3">{task.instruction}</p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${STATUS_STYLE[task.status] || STATUS_STYLE.pending}`}>
          {STATUS_LABEL[task.status] || task.status}
        </span>
        {active && (
          <button
            type="button"
            onClick={onCancel}
            title="Cancel task"
            aria-label="Cancel task"
            className="shrink-0 rounded-lg px-2 py-1 text-xs font-medium text-text-2 transition hover:bg-panel-2 hover:text-text"
          >
            Cancel
          </button>
        )}
        {!active && !awaiting && (
          <button
            type="button"
            onClick={onClose}
            title="Close panel"
            aria-label="Close panel"
            className="shrink-0 rounded-lg p-1 text-text-3 transition hover:bg-panel-2 hover:text-text"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Progress */}
      {(active || awaiting) && (
        <div className="border-b border-border px-4 py-3">
          <div className="flex items-center justify-between gap-3">
            <p className="min-w-0 flex-1 truncate text-xs text-text-2">{task.currentStep || 'Working…'}</p>
            <p className="shrink-0 text-xs text-text-3">{progress}%</p>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-panel-2">
            <div className="progress-fill h-full rounded-full transition-all" style={{ width: `${progress}%` }} />
          </div>
        </div>
      )}

      {/* Execution plan */}
      {steps.length > 0 && (
        <div className="border-b border-border px-4 py-2">
          <button
            type="button"
            onClick={() => setShowPlan((v) => !v)}
            className="flex w-full items-center justify-between py-1 text-left text-xs font-semibold text-text-2"
          >
            Execution plan ({steps.filter((s) => s.status === 'completed').length}/{steps.length} steps)
            {showPlan ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          {showPlan && (
            <ul className="pb-1">
              {steps.map((step, i) => (
                <StepRow key={i} step={step} index={i} />
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Approval card — shows the full draft before any decision */}
      {awaiting && (
        <div className="border-b border-amber-500/30 bg-amber-500/[0.07] px-4 py-4">
          <p className="flex items-center gap-2 text-base font-semibold text-amber-300">
            <ShieldAlert className="h-5 w-5" /> Approval needed
          </p>
          <p className="mt-1.5 text-sm leading-relaxed text-text">
            {task.approvalDescription || 'This task wants to do something that needs your permission.'}
          </p>
          {task.errorMessage && (
            <p className="mt-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">{task.errorMessage}</p>
          )}
          {isWhatsApp && (
            <p className="mt-2 text-sm text-text-2">
              <span className="font-medium text-text">Platform:</span> WhatsApp
            </p>
          )}
          {isEmail && (
            <p className="mt-2 text-sm text-text-2">
              <span className="font-medium text-text">Platform:</span> Email
            </p>
          )}
          {editing ? (
            <div className="mt-3 space-y-2">
              <label className="block">
                <span className="text-xs font-semibold text-text-2">Recipient</span>
                <input
                  type="text"
                  value={editRecipient}
                  onChange={(e) => setEditRecipient(e.target.value)}
                  placeholder="Contact name or phone number"
                  className="mt-1 w-full rounded-xl border border-border bg-panel px-3 py-2 text-sm text-text outline-none"
                />
              </label>
              <label className="block">
                <span className="text-xs font-semibold text-text-2">Message</span>
                <textarea
                  value={editMessage}
                  onChange={(e) => setEditMessage(e.target.value)}
                  rows={4}
                  className="mt-1 w-full resize-y rounded-xl border border-border bg-panel px-3 py-2 text-sm text-text outline-none"
                />
              </label>
              {isEmail && (
                <label className="block">
                  <span className="text-xs font-semibold text-text-2">Subject</span>
                  <input
                    type="text"
                    value={editSubject}
                    onChange={(e) => setEditSubject(e.target.value)}
                    placeholder="Email subject"
                    className="mt-1 w-full rounded-xl border border-border bg-panel px-3 py-2 text-sm text-text outline-none"
                  />
                </label>
              )}
              {editError && <p className="text-sm text-red-400">{editError}</p>}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={saveEdit}
                  disabled={savingEdit}
                  className="rounded-xl btn-primary px-4 py-2 text-sm font-medium text-white shadow transition hover:opacity-90 disabled:opacity-50"
                >
                  {savingEdit ? 'Saving…' : 'Save changes'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(false)}
                  className="rounded-xl border border-border bg-panel px-4 py-2 text-sm font-medium text-text transition hover:bg-panel-2"
                >
                  Back
                </button>
              </div>
              <p className="text-xs text-text-3">Saving re-checks the contact — approving afterwards approves the edited version, never the old one.</p>
            </div>
          ) : (
            <>
              {approval && approval.recipient && (
                <p className="mt-2 text-sm text-text-2">
                  <span className="font-medium text-text">To:</span> {approval.recipient}
                </p>
              )}
              {isWhatsApp && approval?.phone && (
                <p className="mt-1 text-sm text-text-2">
                  <span className="font-medium text-text">Number:</span> {approval.phone}
                </p>
              )}
              {isEmail && approval?.subject && (
                <p className="mt-1 text-sm text-text-2">
                  <span className="font-medium text-text">Subject:</span> {approval.subject}
                </p>
              )}
              {isWhatsApp && !approval?.phone && approval?.contactStatus === 'ambiguous' && (
                <div className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                  <p className="text-sm font-medium text-amber-300">More than one contact matches — pick one:</p>
                  <ul className="mt-1 list-disc pl-5 text-sm text-text-2">
                    {approval.candidates.map((c, i) => (
                      <li key={i}>
                        {c.name}
                        {c.detail ? ` — ${c.detail}` : ''}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs text-text-3">Use Edit below to enter the exact name or phone number.</p>
                </div>
              )}
              {isWhatsApp && !approval?.phone && approval?.contactStatus === 'not_found' && (
                <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
                  No WhatsApp contact named “{approval.recipient}” was found. Use Edit below to correct the name or enter their phone number.
                </p>
              )}
              {isWhatsApp && !approval?.phone && approval?.contactStatus === 'uncertain' && (
                <p className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
                  {approval.contactDetail || 'The number could not be confirmed — it will be checked again when you approve.'}
                </p>
              )}
              {approval && approval.purpose && approval.purpose !== task.instruction && (
                <p className="mt-1 text-sm text-text-2">
                  <span className="font-medium text-text">About:</span> {approval.purpose}
                </p>
              )}
              {approval && approval.draft ? (
                <div className="mt-3 rounded-xl border border-border bg-panel-2/70 px-3.5 py-3">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-text-3">Draft message</p>
                  <div className="mt-1.5 text-sm leading-relaxed break-words whitespace-pre-wrap text-text">
                    <MarkdownText text={approval.draft} />
                  </div>
                </div>
              ) : approval && approval.error ? (
                <p className="mt-2 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400">{approval.error}</p>
              ) : (
                <p className="mt-2 text-sm text-text-2">No draft was prepared. Nothing has been sent or changed.</p>
              )}
            </>
          )}
          {task.summary && (
            <div className="mt-2 text-sm leading-relaxed text-text-2">
              <MarkdownText text={task.summary} />
            </div>
          )}
          {!editing && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={onApprove}
                className="rounded-xl btn-primary px-4 py-2 text-sm font-medium text-white shadow transition hover:opacity-90"
              >
                {isWhatsApp || isEmail ? 'Approve and Send' : 'Approve'}
              </button>
              {(isWhatsApp || isEmail) && onUpdateDraft && (
                <button
                  type="button"
                  onClick={startEditing}
                  className="rounded-xl border border-border bg-panel px-4 py-2 text-sm font-medium text-text transition hover:bg-panel-2"
                >
                  Edit
                </button>
              )}
              <button
                type="button"
                onClick={onReject}
                className="rounded-xl border border-border bg-panel px-4 py-2 text-sm font-medium text-text transition hover:bg-panel-2"
              >
                {isWhatsApp || isEmail ? 'Cancel' : 'Reject'}
              </button>
            </div>
          )}
          <p className="mt-2 text-xs text-text-3">
            {isWhatsApp || isEmail
              ? 'Nothing will be sent until you approve. Cancelling ends the task — nothing is sent.'
              : 'Nothing will happen until you approve. Rejecting cancels the task.'}
          </p>
        </div>
      )}

      {/* Error */}
      {failed && task.errorMessage && (
        <div className="border-b border-border px-4 py-3">
          <p className="text-sm text-red-400">{task.errorMessage}</p>
          <p className="mt-1 text-xs text-text-3">The task did not complete. Try again, or rephrase the request.</p>
        </div>
      )}

      {/* Results */}
      {(done || (task.summary && !awaiting)) && task.summary && (
        <div className="px-4 py-3">
          <p className="text-xs font-semibold text-text-2">Result</p>
          <div className="mt-1.5 text-sm leading-relaxed break-words text-text">
            <MarkdownText text={task.summary} />
          </div>
        </div>
      )}
    </div>
  );
}
