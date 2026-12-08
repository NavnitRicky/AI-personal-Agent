// Approval details — pure helper for the AgentPanel approval card.
//
// The executor pauses a task at `awaiting_approval` with the prepared
// work in `task.toolResults.prepare_message` ({ draft, recipient,
// purpose, error }). This extracts what the user must see before
// deciding — the draft itself, who it is for, and what went wrong
// when no draft could be prepared. Kept free of JSX so it can be
// unit-tested with plain node.
export function getApprovalDetails(task) {
  if (!task || typeof task !== 'object') return null;
  const prep = task.toolResults?.prepare_message || null;
  return {
    // What the agent wants permission to do.
    action: task.approvalDescription || 'the requested action',
    recipient: prep?.recipient || '',
    purpose: prep?.purpose || '',
    draft: prep?.draft || '',
    error: prep?.error || '',
  };
}
