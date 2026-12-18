// Email API (Phase 2) — reading, composing, drafts, management.
//
//   GET    /api/email/status                  connection + OAuth status
//   GET    /api/email/folders                 IMAP folders/labels
//   GET    /api/email/messages                list/search (?folder&query&from&since&before&unread&hasAttachment&limit&offset)
//   GET    /api/email/messages/:uid?folder=   one full message
//   GET    /api/email/messages/:uid/attachments/:index?folder=  download
//   GET    /api/email/thread?folder&threadId|subject
//   POST   /api/email/messages/action/preview bound approval for bulk/delete
//   POST   /api/email/messages/action         mark/archive/move/delete
//   POST   /api/email/send/preview            bound approval preview
//   POST   /api/email/send                    send (approval token required)
//   GET/POST /api/email/drafts, GET/PATCH/DELETE /api/email/drafts/:id
//   POST   /api/email/drafts/:id/send/preview + /send
//   POST   /api/email/summarize               summarise selected messages
//   POST   /api/email/compose-assist          AI subject/body draft
//   GET    /api/email/history                 approved-send history (own account)
//   GET    /api/email/oauth/start|callback, POST /api/email/oauth/disconnect
//
// Account model (Phase 3): the mailbox + sending belong to the
// primary account; other accounts get an honest not-available state
// for mailbox/send/OAuth, while their own drafts and send history
// remain theirs. Consequential direct actions (send, bulk/delete)
// require a bound single-use approval token from a preview call —
// the exact payload approved is the exact payload executed.
const express = require('express');
const email = require('../services/emailService');
const mailbox = require('../services/emailMailbox');
const drafts = require('../services/emailDrafts');
const assistant = require('../services/emailAssistant');
const gmailOAuth = require('../services/gmailOAuth');
const approvalGate = require('../services/approvalGate');
const sendHistory = require('../services/sendHistory');
const authService = require('../services/authService');
const activity = require('../services/activityLog');

const router = express.Router();
// Attachments travel base64 in JSON; this router gets a larger body
// limit than the global 1 MB (app.js skips /api/email there).
router.use(express.json({ limit: '30mb' }));

const NOT_OWNER_DETAIL =
  'Email is configured under the primary account on this device. It is not available for this account yet.';

function isOwner(req) {
  return authService.isIntegrationOwner(req.user);
}

function requireOwner(req, res) {
  if (isOwner(req)) return true;
  res.status(403).json({ success: false, message: NOT_OWNER_DETAIL });
  return false;
}

function handler(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };
}

router.get('/status', (req, res) => {
  if (!isOwner(req)) {
    return res.json({
      success: true,
      configured: false,
      verified: false,
      transport: 'smtp',
      account: null,
      readingConfigured: false,
      authMethod: null,
      oauth: { configured: false, connected: false, account: null, detail: NOT_OWNER_DETAIL },
      detail: NOT_OWNER_DETAIL,
      primaryAccountOnly: true,
    });
  }
  return res.json({ success: true, ...email.getStatus(req.user.id) });
});

// --- Mailbox reading ---

router.get('/folders', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  res.json({ success: true, folders: await mailbox.listFolders(req.user.id) });
}));

router.get('/messages', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  const q = req.query;
  const result = await mailbox.listMessages(req.user.id, {
    folder: q.folder || 'INBOX',
    query: q.query || '',
    from: q.from || '',
    subject: q.subject || '',
    since: q.since || '',
    before: q.before || '',
    unreadOnly: q.unread === '1' || q.unread === 'true',
    hasAttachment: q.hasAttachment === '1' || q.hasAttachment === 'true',
    limit: q.limit,
    offset: q.offset,
  });
  res.json({ success: true, ...result });
}));

router.get('/messages/:uid/attachments/:index', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  const attachment = await mailbox.getAttachment(req.user.id, req.query.folder || 'INBOX', req.params.uid, req.params.index);
  res.setHeader('Content-Type', attachment.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${String(attachment.filename).replace(/["\r\n]/g, '')}"`);
  res.send(attachment.content);
}));

router.get('/messages/:uid', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  const message = await mailbox.getMessage(req.user.id, req.query.folder || 'INBOX', req.params.uid);
  res.json({ success: true, message });
}));

router.get('/thread', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  const thread = await mailbox.getThread(req.user.id, req.query.folder || 'INBOX', {
    threadId: req.query.threadId || '',
    subject: req.query.subject || '',
  });
  res.json({ success: true, ...thread });
}));

// --- Management (mark/archive/move/delete) ---

function actionPayload(body) {
  return {
    action: body?.action || '',
    items: (Array.isArray(body?.items) ? body.items : []).map((i) => ({ folder: i.folder, uid: Number(i.uid) })),
    targetFolder: body?.targetFolder || '',
  };
}
function actionNeedsApproval(payload) {
  return payload.items.length > 1 || payload.action === 'delete';
}

router.post('/messages/action/preview', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  const payload = actionPayload(req.body);
  if (!mailbox.BULK_ACTIONS.includes(payload.action)) {
    return res.status(400).json({ success: false, message: `Unknown email action "${payload.action}".` });
  }
  if (!payload.items.length) return res.status(400).json({ success: false, message: 'No messages were selected.' });
  const approval = approvalGate.issue(req.user.id, 'email_manage', payload);
  res.json({ success: true, preview: payload, count: payload.items.length, ...approval });
}));

router.post('/messages/action', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  const payload = actionPayload(req.body);
  if (actionNeedsApproval(payload)) {
    approvalGate.consume(req.user.id, 'email_manage', payload, req.body?.approvalToken);
  }
  const result = await mailbox.applyAction(req.user.id, payload);
  res.json({ success: true, ...result });
}));

// --- Sending (bound approval) ---

function composePayload(body) {
  return {
    to: body?.to || '',
    cc: body?.cc || '',
    bcc: body?.bcc || '',
    subject: body?.subject || '',
    text: body?.text || '',
    attachments: Array.isArray(body?.attachments) ? body.attachments : [],
  };
}

function previewResponse(req, res, payload, action) {
  const compose = email.validateCompose(payload);
  const approval = approvalGate.issue(req.user.id, action, payload);
  res.json({
    success: true,
    preview: {
      to: compose.to, cc: compose.cc, bcc: compose.bcc,
      subject: compose.subject, text: compose.text,
      attachments: email.attachmentMeta(compose.attachments),
    },
    ...approval,
  });
}

async function performSend(req, res, payload, action, { draftId = null } = {}) {
  approvalGate.consume(req.user.id, action, payload, req.body?.approvalToken);
  if (!email.isConfigured(req.user.id)) {
    return res.status(409).json({ success: false, message: email.SETUP_GUIDANCE });
  }
  try {
    const result = await email.sendEmail({ ...payload, userId: req.user.id });
    sendHistory.record(req.user.id, {
      channel: 'email', recipient: result.to, subject: result.subject,
      message: payload.text, status: 'sent', detail: result.detail || '',
      at: result.sentAt, attachments: result.attachments,
    });
    if (draftId) {
      try { drafts.deleteDraft(req.user.id, draftId); } catch { /* already gone */ }
    }
    return res.json({ success: true, result });
  } catch (err) {
    sendHistory.record(req.user.id, {
      channel: 'email', recipient: Array.isArray(payload.to) ? payload.to.join(', ') : payload.to,
      subject: payload.subject, message: payload.text, status: 'failed', detail: err.message,
    });
    const failure = new Error(`Could not send the email: ${err.message}`);
    failure.status = 502;
    failure.expose = true;
    throw failure;
  }
}

router.post('/send/preview', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  previewResponse(req, res, composePayload(req.body), 'email_send');
}));

router.post('/send', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  await performSend(req, res, composePayload(req.body), 'email_send');
}));

// --- Drafts (per-account) ---

router.get('/drafts', (req, res) => {
  res.json({ success: true, drafts: drafts.listDrafts(req.user.id) });
});
router.post('/drafts', handler(async (req, res) => {
  res.status(201).json({ success: true, draft: drafts.createDraft(req.user.id, req.body || {}) });
}));
router.get('/drafts/:id', handler(async (req, res) => {
  res.json({ success: true, draft: drafts.getDraft(req.user.id, req.params.id) });
}));
router.patch('/drafts/:id', handler(async (req, res) => {
  res.json({ success: true, draft: drafts.updateDraft(req.user.id, req.params.id, req.body || {}) });
}));
router.delete('/drafts/:id', handler(async (req, res) => {
  res.json({ success: true, ...drafts.deleteDraft(req.user.id, req.params.id) });
}));

function draftPayload(req) {
  const draft = drafts.getDraft(req.user.id, req.params.id);
  return {
    to: draft.to, cc: draft.cc, bcc: draft.bcc,
    subject: draft.subject, text: draft.text,
    attachments: draft.attachments,
  };
}
router.post('/drafts/:id/send/preview', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  previewResponse(req, res, draftPayload(req), 'email_draft_send');
}));
router.post('/drafts/:id/send', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  await performSend(req, res, draftPayload(req), 'email_draft_send', { draftId: req.params.id });
}));

// --- AI help + history ---

router.post('/summarize', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  const { folder = 'INBOX', uids = [], instruction = '' } = req.body || {};
  const list = (Array.isArray(uids) ? uids : []).slice(0, 10);
  if (!list.length) return res.status(400).json({ success: false, message: 'Select at least one message to summarise.' });
  const messages = [];
  for (const uid of list) messages.push(await mailbox.getMessage(req.user.id, folder, uid));
  const result = await assistant.summarizeEmails(messages, { instruction });
  res.json({ success: true, ...result });
}));

router.post('/compose-assist', handler(async (req, res) => {
  const result = await assistant.composeAssist(req.body || {});
  res.json({ success: true, ...result });
}));

router.get('/history', (req, res) => {
  res.json({ success: true, history: sendHistory.list(req.user.id, { channel: 'email', limit: req.query.limit }) });
});

// --- Gmail OAuth ---

router.get('/oauth/start', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  res.json({ success: true, url: gmailOAuth.buildAuthUrl(req.user.id) });
}));

router.get('/oauth/callback', handler(async (req, res) => {
  const base = (process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '');
  if (!isOwner(req)) return res.redirect(`${base}/?emailOAuth=error`);
  try {
    const result = await gmailOAuth.handleCallback(req.user.id, { code: req.query.code, state: req.query.state });
    activity.record(req.user.id, { action: 'email_connected', details: `Gmail connected${result?.account ? ` as ${result.account}` : ''}`, source: 'email' });
    return res.redirect(`${base}/?emailOAuth=connected`);
  } catch {
    return res.redirect(`${base}/?emailOAuth=error`);
  }
}));

router.post('/oauth/disconnect', handler(async (req, res) => {
  if (!requireOwner(req, res)) return;
  const result = gmailOAuth.disconnect(req.user.id);
  activity.record(req.user.id, { action: 'email_disconnected', details: 'Gmail OAuth disconnected (local token deleted)', source: 'email' });
  res.json({ success: true, ...result });
}));

module.exports = router;
