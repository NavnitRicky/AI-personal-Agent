// Approval details — pure helper for the AgentPanel approval card.
//
// The executor pauses a task at `awaiting_approval` with the prepared
// work in `task.toolResults.prepare_message` ({ draft, recipient,
// purpose, error, subject for email }) and, for WhatsApp sends, the
// resolved contact in `task.toolResults.whatsapp_contact` ({ status,
// name, phone, candidates }), or for email sends the validated
// address in `task.toolResults.email_contact` ({ status, name }).
// This extracts what the user must see before deciding — the draft
// itself, who it is for, their number / the subject, the platform,
// and what went wrong when no draft could be prepared or the contact
// could not be confirmed. Kept free of JSX so it can be unit-tested
// with plain node.
export function getApprovalDetails(task) {
  if (!task || typeof task !== 'object') return null;
  const prep = task.toolResults?.prepare_message || null;
  const sendStep = (task.plan?.steps || []).find((s) => s.tool === 'send_whatsapp' || s.tool === 'send_email') || null;
  const manageStep = (task.plan?.steps || []).find((s) => s.tool === 'manage_email') || null;
  const managePreview = task.toolResults?.email_manage_preview || null;
  const isWhatsApp = sendStep?.tool === 'send_whatsapp';
  const isEmail = sendStep?.tool === 'send_email';
  const contact = isEmail ? task.toolResults?.email_contact || null : task.toolResults?.whatsapp_contact || null;
  // The draft is the prepared message; when the plan left the send
  // step's message blank, the executor filled it from the draft, so
  // the send step is only a fallback source here.
  const draft = prep?.draft || sendStep?.args?.message || '';
  const recipient = prep?.recipient || sendStep?.args?.recipient || '';
  return {
    // What the agent wants permission to do.
    action: task.approvalDescription || 'the requested action',
    recipient,
    purpose: prep?.purpose || '',
    draft,
    error: prep?.error || '',
    // WhatsApp send details (empty for non-WhatsApp tasks).
    isWhatsApp,
    platform: isWhatsApp ? 'WhatsApp' : isEmail ? 'Email' : '',
    phone: contact?.phone || sendStep?.args?.phone || '',
    contactStatus: contact?.status || (isWhatsApp || isEmail ? 'unknown' : ''),
    contactDetail: contact?.detail || '',
    candidates: Array.isArray(contact?.candidates) ? contact.candidates : [],
    sendStatus: task.toolResults?.send_whatsapp?.status || task.toolResults?.send_email?.status || '',
    // Email send details (empty for non-email tasks).
    isEmail,
    subject: prep?.subject || sendStep?.args?.subject || '',
    cc: prep?.cc || sendStep?.args?.cc || contact?.cc || '',
    bcc: prep?.bcc || sendStep?.args?.bcc || contact?.bcc || '',
    attachments: Array.isArray(contact?.attachments) ? contact.attachments : [],
    // Email management approval (exact bound list).
    isManageEmail: Boolean(manageStep),
    manageAction: managePreview?.action || manageStep?.args?.action || '',
    manageCount: managePreview?.count ?? (manageStep?.args?.items?.length || 0),
    manageItems: Array.isArray(managePreview?.items) ? managePreview.items : [],
    manageTargetFolder: managePreview?.targetFolder || manageStep?.args?.targetFolder || '',
    // Phase 4 planner approval: exact bound preview from the
    // executor (calendar event + conflicts, reminder, or task).
    plannerPreview: task.toolResults?.planner_preview || null,
    isPlanner: Boolean(task.toolResults?.planner_preview),
    // Phase 5 social approval: exact bound preview from the
    // executor (media URL + caption, file hash + metadata + privacy,
    // or metadata before/after).
    socialPreview: task.toolResults?.social_preview || null,
    isSocial: Boolean(task.toolResults?.social_preview),
    // Phase 6 developer approval: exact bound preview from the
    // executor (diff, exact command + destructive warning, git
    // files/message/remote/branch).
    devPreview: task.toolResults?.dev_preview || null,
    isDev: Boolean(task.toolResults?.dev_preview),
    // Phase 7 document approval: exact bound preview from the
    // executor (exact file, destination folder, new name, or the
    // exact content of a document to create).
    documentPreview: task.toolResults?.document_preview || null,
    isDocument: Boolean(task.toolResults?.document_preview),
  };
}
