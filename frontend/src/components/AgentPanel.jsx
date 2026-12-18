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
import { formatDateTime, formatTime, recurrenceLabel } from './plannerUtils.js';
import {
  domainLabels, pipelineLabel, isClarification, permissionSummary,
  verificationLines, canRetry, recoveryGuidance,
} from './orchestrationUtils.js';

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
    ) : step.status === 'skipped' ? (
      <span className="flex h-4 w-4 items-center justify-center rounded-full border border-border text-[10px] text-text-3">–</span>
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
        <p className="text-sm text-text">
          {step.purpose || step.tool}
          {step.status === 'skipped' && <span className="ml-2 text-xs text-text-3">(skipped)</span>}
          {step.retried && <span className="ml-2 text-xs text-text-3">(retried once)</span>}
        </p>
        {step.error && <p className="mt-0.5 text-xs text-red-400">{step.error}</p>}
      </div>
    </li>
  );
}

export default function AgentPanel({ task, onCancel, onApprove, onReject, onClose, onUpdateDraft, onRetry }) {
  const [showPlan, setShowPlan] = useState(true);
  const [editing, setEditing] = useState(false);
  const [editRecipient, setEditRecipient] = useState('');
  const [editMessage, setEditMessage] = useState('');
  const [editSubject, setEditSubject] = useState('');
  const [editCc, setEditCc] = useState('');
  const [editBcc, setEditBcc] = useState('');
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
    setEditCc(approval?.cc || '');
    setEditBcc(approval?.bcc || '');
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
        ...(isEmail ? { subject: editSubject.trim(), cc: editCc.trim(), bcc: editBcc.trim() } : {}),
      });
      setEditing(false);
    } catch (err) {
      setEditError(err.message || 'Could not save the edit.');
    } finally {
      setSavingEdit(false);
    }
  };
  const steps = Array.isArray(task.steps) ? task.steps : [];
  const providerWarning = task.providerWarning || task.plan?.providerError?.message || null;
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
          {(domainLabels(task).length > 0 || pipelineLabel(task)) && (
            <p className="mt-1 flex flex-wrap items-center gap-1.5">
              {domainLabels(task).map((label) => (
                <span key={label} className="rounded-full bg-panel-2 px-2 py-0.5 text-[11px] font-medium text-text-2">{label}</span>
              ))}
              {pipelineLabel(task) && (
                <span className="text-[11px] text-text-3">{pipelineLabel(task)}</span>
              )}
            </p>
          )}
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
            <p className="min-w-0 flex-1 truncate text-xs text-text-2" role="status" aria-live="polite">{task.currentStep || 'Working…'}</p>
            <p className="shrink-0 text-xs text-text-3">{progress}%</p>
          </div>
          <div
            className="mt-2 h-1.5 overflow-hidden rounded-full bg-panel-2"
            role="progressbar"
            aria-label="Agent task progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <div className="progress-fill h-full rounded-full transition-all" style={{ width: `${progress}%` }} />
          </div>
          {providerWarning && (
            <p className="mt-2 flex items-start gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {providerWarning}
            </p>
          )}
        </div>
      )}
      {!active && !awaiting && providerWarning && (
        <p className="mx-4 mt-3 flex items-start gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-300">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {providerWarning}
        </p>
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
          {showPlan && permissionSummary(task).length > 0 && (
            <ul className="border-t border-border pb-2 pt-2">
              {permissionSummary(task).map((perm) => (
                <li key={perm.tool} className="flex items-center gap-2 py-0.5 text-xs text-text-3">
                  <span className={perm.needsApproval ? 'text-amber-400' : 'text-green-400'}>
                    {perm.needsApproval ? 'Approval required' : 'Read-only'}
                  </span>
                  <span>{perm.label}</span>
                </li>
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
                <>
                <label className="block">
                  <span className="text-xs font-semibold text-text-2">Cc</span>
                  <input type="text" value={editCc} onChange={(e) => setEditCc(e.target.value)} placeholder="Optional, comma-separated"
                    className="mt-1 w-full rounded-xl border border-border bg-panel px-3 py-2 text-sm text-text outline-none" />
                </label>
                <label className="block">
                  <span className="text-xs font-semibold text-text-2">Bcc</span>
                  <input type="text" value={editBcc} onChange={(e) => setEditBcc(e.target.value)} placeholder="Optional, comma-separated"
                    className="mt-1 w-full rounded-xl border border-border bg-panel px-3 py-2 text-sm text-text outline-none" />
                </label>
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
                </>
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
              {isEmail && approval?.cc && (
                <p className="mt-1 text-sm text-text-2"><span className="font-medium text-text">Cc:</span> {approval.cc}</p>
              )}
              {isEmail && approval?.bcc && (
                <p className="mt-1 text-sm text-text-2"><span className="font-medium text-text">Bcc:</span> {approval.bcc}</p>
              )}
              {isEmail && approval?.attachments?.length > 0 && (
                <p className="mt-1 text-sm text-text-2">
                  <span className="font-medium text-text">Attachments:</span>{' '}
                  {approval.attachments.map((a) => a.filename).join(', ')}
                </p>
              )}
              {approval?.isPlanner && (() => {
                const pv = approval.plannerPreview;
                const tz = pv.timezone || 'Asia/Kolkata';
                return (
                  <div className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-text-2">
                    {pv.existing && <p><span className="font-medium text-text">Existing event:</span> “{pv.existing.title}” · {formatDateTime(pv.existing.start, tz)}</p>}
                    {pv.event && (
                      <>
                        <p><span className="font-medium text-text">Event:</span> “{pv.event.title}”</p>
                        <p><span className="font-medium text-text">When:</span> {formatDateTime(pv.event.start, tz)} – {formatTime(pv.event.end, tz)} ({tz})</p>
                        {pv.event.location && <p><span className="font-medium text-text">Location:</span> {pv.event.location}</p>}
                        {pv.event.attendees?.length > 0 && <p><span className="font-medium text-text">Attendees:</span> {pv.event.attendees.join(', ')}</p>}
                        {pv.event.recurrence?.length > 0 && <p><span className="font-medium text-text">Recurrence:</span> {pv.event.recurrence.join(' ')}</p>}
                      </>
                    )}
                    {pv.reminder && (
                      <>
                        <p><span className="font-medium text-text">Reminder:</span> “{pv.reminder.title}”</p>
                        <p><span className="font-medium text-text">When:</span> {formatDateTime(pv.reminder.dueAt, tz)} ({tz}){recurrenceLabel(pv.reminder.recurrence) ? ` · ${recurrenceLabel(pv.reminder.recurrence)}` : ''}</p>
                      </>
                    )}
                    {pv.task && (
                      <>
                        <p><span className="font-medium text-text">Task:</span> “{pv.task.title}”</p>
                        <p>{pv.task.priority ? `${pv.task.priority} priority` : ''}{pv.task.category ? ` · ${pv.task.category}` : ''}{pv.task.deadline ? ` · due ${formatDateTime(pv.task.deadline, tz)} (${tz})` : ''}</p>
                      </>
                    )}
                    {pv.conflicts?.length > 0 && (
                      <div className="mt-2 rounded-lg border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-red-300">
                        <p className="font-medium">Conflict warning — this overlaps:</p>
                        <ul className="mt-1 list-disc pl-5">
                          {pv.conflicts.map((c) => <li key={c.id}>“{c.title}” · {formatDateTime(c.start, tz)} – {formatTime(c.end, tz)}</li>)}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })()}
              {approval?.isSocial && (() => {
                const pv = approval.socialPreview;
                return (
                  <div className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-text-2">
                    {pv.kind === 'instagram_publish' && (
                      <>
                        <p><span className="font-medium text-text">Publish to Instagram{pv.account ? ` @${pv.account}` : ''}:</span> {pv.mediaType}</p>
                        {(pv.mediaUrls || []).map((u) => <p key={u} className="break-all">{u}</p>)}
                        <p className="whitespace-pre-wrap"><span className="font-medium text-text">Caption (exact):</span> {pv.caption || '(no caption)'}</p>
                      </>
                    )}
                    {pv.kind === 'instagram_comment' && (
                      <>
                        <p><span className="font-medium text-text">Comment on:</span> {pv.permalink || pv.mediaId}</p>
                        <p className="whitespace-pre-wrap"><span className="font-medium text-text">Comment (exact):</span> {pv.message}</p>
                      </>
                    )}
                    {pv.kind === 'youtube_upload' && (
                      <>
                        <p><span className="font-medium text-text">Upload to YouTube:</span> {pv.fileName} ({pv.size} bytes)</p>
                        <p className="break-all text-xs">SHA-256: {pv.sha256}</p>
                        <p><span className="font-medium text-text">Title:</span> {pv.metadata?.title}</p>
                        <p className="whitespace-pre-wrap"><span className="font-medium text-text">Description:</span> {pv.metadata?.description || '(empty)'}</p>
                        <p><span className="font-medium text-text">Privacy:</span> {pv.metadata?.privacyStatus}</p>
                        {pv.note && <p className="mt-1 text-xs">{pv.note}</p>}
                      </>
                    )}
                    {pv.kind === 'youtube_metadata_update' && (
                      <>
                        <p><span className="font-medium text-text">Video:</span> {pv.before?.title} ({pv.videoId})</p>
                        <p><span className="font-medium text-text">Title:</span> {pv.before?.title} → {pv.after?.title}</p>
                        <p className="whitespace-pre-wrap"><span className="font-medium text-text">Description:</span> {pv.before?.description || '(empty)'} → {pv.after?.description || '(empty)'}</p>
                        <p><span className="font-medium text-text">Privacy:</span> {pv.before?.privacyStatus || '?'} → {pv.after?.privacyStatus}</p>
                      </>
                    )}
                    {pv.kind === 'youtube_thumbnail' && (
                      <>
                        <p><span className="font-medium text-text">Thumbnail for:</span> {pv.videoTitle || pv.videoId}</p>
                        <p>{pv.filePath} ({pv.size} bytes)</p>
                        <p className="break-all text-xs">SHA-256: {pv.sha256}</p>
                      </>
                    )}
                  </div>
                );
              })()}
              {approval?.isDev && (() => {
                const pv = approval.devPreview;
                return (
                  <div className={`mt-2 rounded-xl border px-3 py-2 text-sm text-text-2 ${pv.destructive ? 'border-red-500/40 bg-red-500/10' : 'border-amber-500/30 bg-amber-500/10'}`}>
                    <p><span className="font-medium text-text">Project:</span> {pv.projectName}</p>
                    {pv.command && <p className="break-all"><span className="font-medium text-text">Exact command:</span> <code>{pv.command}</code> ({pv.class})</p>}
                    {pv.destructive && <p className="mt-1 font-semibold text-red-300">⚠ Destructive: {(pv.warnings || []).join('; ')}. Approving runs exactly this command.</p>}
                    {pv.path && <p><span className="font-medium text-text">{pv.isNewFile ? 'Create file:' : 'Edit file:'}</span> {pv.path}</p>}
                    {pv.diff && (
                      <pre className="mt-2 max-h-64 overflow-auto whitespace-pre rounded-lg bg-panel-2 p-2 text-xs leading-relaxed">
                        {pv.diff.split('\n').map((line, i) => (
                          <div key={i} className={line.startsWith('+') && !line.startsWith('+++') ? 'diff-add' : line.startsWith('-') && !line.startsWith('---') ? 'diff-remove' : line.startsWith('@@') ? 'diff-hunk' : ''}>{line || ' '}</div>
                        ))}
                      </pre>
                    )}
                    {pv.message && <p><span className="font-medium text-text">Commit message:</span> “{pv.message}” on {pv.branch || '(detached HEAD)'}</p>}
                    {pv.files && <p className="break-words"><span className="font-medium text-text">Files ({pv.files.length}):</span> {pv.files.join(', ')}</p>}
                    {pv.remote && <p className="break-all"><span className="font-medium text-text">Push:</span> {pv.branch} → {pv.remote} ({pv.remoteUrl})</p>}
                    {pv.kind === 'dev_git_branch' && <p><span className="font-medium text-text">New branch:</span> {pv.name}</p>}
                    {(pv.warning || pv.note) && <p className="mt-1 text-xs">{pv.warning || pv.note}</p>}
                  </div>
                );
              })()}
              {approval?.isDocument && (() => {
                const pv = approval.documentPreview;
                return (
                  <div className={`mt-2 rounded-xl border px-3 py-2 text-sm text-text-2 ${pv.kind === 'delete_document' ? 'border-red-500/40 bg-red-500/10' : 'border-amber-500/30 bg-amber-500/10'}`}>
                    {pv.kind === 'delete_document' && (
                      <>
                        <p><span className="font-medium text-text">Delete (move to trash):</span> {pv.document?.name} ({pv.document?.format?.toUpperCase()}, {pv.size} bytes)</p>
                        <p className="mt-1 text-xs">{pv.note}</p>
                      </>
                    )}
                    {pv.kind === 'move_document' && (
                      <p><span className="font-medium text-text">Move:</span> {pv.name} — {pv.fromFolder} → {pv.toFolder}{pv.renamedOnMove ? ` (renamed to ${pv.finalName} there)` : ''}</p>
                    )}
                    {pv.kind === 'rename_document' && (
                      <p><span className="font-medium text-text">Rename:</span> {pv.fromName} → {pv.toName}</p>
                    )}
                    {pv.kind === 'create_document' && (
                      <>
                        <p><span className="font-medium text-text">Create:</span> {pv.name} ({pv.contentChars} characters){pv.degraded ? ' — drafted locally, AI unavailable' : ''}</p>
                        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-panel-2 p-2 text-xs leading-relaxed">{pv.contentPreview}</pre>
                      </>
                    )}
                  </div>
                );
              })()}
              {approval?.isManageEmail && (
                <div className="mt-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2">
                  <p className="text-sm font-medium text-amber-300">
                    {approval.manageAction} {approval.manageCount} email(s)
                    {approval.manageTargetFolder ? ` to ${approval.manageTargetFolder}` : ''}
                    {approval.manageAction === 'delete' ? ' (moves to Trash, not permanent)' : ''}
                  </p>
                  <ul className="mt-1 max-h-40 list-disc overflow-y-auto pl-5 text-sm text-text-2">
                    {approval.manageItems.map((item, i) => (
                      <li key={i}>{item.subject || '(no subject)'}</li>
                    ))}
                  </ul>
                  {approval.manageCount > approval.manageItems.length && (
                    <p className="mt-1 text-xs text-text-3">…and {approval.manageCount - approval.manageItems.length} more, exactly as found.</p>
                  )}
                </div>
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
              {approval?.isManageEmail || approval?.isPlanner || approval?.isSocial || approval?.isDev || approval?.isDocument ? null : approval && approval.draft ? (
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

      {/* Clarification: nothing ran; the question is the result */}
      {isClarification(task) && task.summary && (
        <div className="border-b border-border px-4 py-3">
          <p className="text-xs font-semibold text-amber-300">Clarification needed — nothing was run</p>
          <div className="mt-1.5 text-sm leading-relaxed break-words text-text">
            <MarkdownText text={task.summary} />
          </div>
        </div>
      )}

      {/* Error + recovery actions */}
      {failed && task.errorMessage && (
        <div className="border-b border-border px-4 py-3">
          <p className="text-sm text-red-400">{task.errorMessage}</p>
          {recoveryGuidance(task) && (
            <p className="mt-1 text-xs leading-relaxed text-text-2">{recoveryGuidance(task)}</p>
          )}
          <p className="mt-1 text-xs text-text-3">The task did not complete. Completed steps above keep their results.</p>
          {canRetry(task) && onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="mt-2 rounded-xl border border-border bg-panel px-4 py-2 text-sm font-medium text-text transition hover:bg-panel-2"
            >
              Retry request
            </button>
          )}
          {task.recovery?.uncertain && (
            <p className="mt-2 text-xs font-medium text-amber-300">
              Retry is disabled: this may already have been delivered. Check first to avoid sending twice.
            </p>
          )}
        </div>
      )}

      {/* Verified outcome from the tool result */}
      {verificationLines(task).length > 0 && (
        <div className="border-b border-border px-4 py-3">
          <p className="text-xs font-semibold text-green-400">Verified outcome</p>
          <ul className="mt-1 list-disc pl-5 text-xs leading-relaxed text-text-2">
            {verificationLines(task).map((line) => <li key={line} className="break-all">{line}</li>)}
          </ul>
        </div>
      )}

      {/* Results */}
      {(done || (task.summary && !awaiting)) && task.summary && !isClarification(task) && (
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
