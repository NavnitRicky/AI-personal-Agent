// Phase 8 orchestration display helpers (pure, unit-tested).
// The backend orchestration layer owns intent/permissions/
// verification/recovery; these only label them for the UI.

export const DOMAIN_LABEL = {
  whatsapp: 'WhatsApp',
  email: 'Email',
  calendar: 'Calendar',
  reminders: 'Reminders',
  tasks: 'Tasks',
  instagram: 'Instagram',
  youtube: 'YouTube',
  dev: 'Developer',
  documents: 'Documents',
  web: 'Web research',
  memory: 'Memory',
  general: 'General',
};

export const PIPELINE_LABEL = {
  understanding: 'Understanding the request',
  planning: 'Planning',
  checking_permissions: 'Checking permissions',
  executing_read_only: 'Gathering information (read-only)',
  awaiting_approval: 'Waiting for your approval',
  executing_approved: 'Running the approved action',
  verifying: 'Verifying the result',
  clarification_needed: 'Clarification needed',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

export function domainLabels(task) {
  const domains = task?.orchestration?.intent?.domains
    || task?.plan?.orchestration?.intent?.domains
    || [];
  return domains.map((d) => DOMAIN_LABEL[d] || d);
}

export function pipelineLabel(task) {
  const state = task?.orchestration?.pipelineState
    || task?.plan?.orchestration?.pipelineState;
  return state ? (PIPELINE_LABEL[state] || state) : null;
}

export function isClarification(task) {
  return task?.plan?.kind === 'clarify'
    || task?.orchestration?.intent?.type === 'clarification';
}

export function permissionSummary(task) {
  const perms = task?.orchestration?.permissions
    || task?.plan?.orchestration?.permissions
    || [];
  return perms.map((p) => ({
    tool: p.tool,
    label: `${DOMAIN_LABEL[p.domain] || p.domain}: ${p.action}`,
    needsApproval: Boolean(p.needsApproval),
  }));
}

export function verificationLines(task) {
  const v = task?.verification || task?.toolResults?.verification;
  if (!v) return [];
  if (!v.verified) {
    return [`Outcome could not be confirmed from the tool result (${v.tool}). Check before retrying.`];
  }
  return Object.entries(v.details || {})
    .filter(([, val]) => val !== null && val !== undefined && val !== ''
      && !(Array.isArray(val) && val.length === 0))
    .map(([key, val]) => `${key}: ${Array.isArray(val) ? val.join(', ') : val}`);
}

// Retry is offered only for failed/cancelled tasks whose outcome
// is not uncertain — an uncertain send must never be re-run blind.
export function canRetry(task) {
  if (!task || !['failed', 'cancelled'].includes(task.status)) return false;
  if (task.recovery?.uncertain) return false;
  return true;
}

export function recoveryGuidance(task) {
  return task?.recovery?.guidance || null;
}
