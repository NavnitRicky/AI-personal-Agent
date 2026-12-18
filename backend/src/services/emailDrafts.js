// Per-account email drafts (Phase 2).
//
// Drafts are local (backend/data/users/<id>/email-drafts.json, 0600,
// atomic writes) rather than IMAP APPENDs to Gmail's Drafts folder:
// they work before the mailbox is connected, they are isolated per
// account by construction, and sending one goes through the same
// approval gate as any other send. The trade-off (drafts do not
// appear in Gmail itself) is documented in docs/email.md.
// Attachments are stored base64 in the draft file, capped by the
// same validation as sending.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { userDataDir } = require('../config/dataDir');
const email = require('./emailService');

const MAX_DRAFTS = 100;

function draftsFile(userId) {
  return path.join(userDataDir(userId), 'email-drafts.json');
}

function readDrafts(userId) {
  try {
    const data = JSON.parse(fs.readFileSync(draftsFile(userId), 'utf8'));
    return Array.isArray(data.drafts) ? data.drafts : [];
  } catch {
    return [];
  }
}

function writeDrafts(userId, drafts) {
  const file = draftsFile(userId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ drafts }, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function draftError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

// Normalise + validate a draft payload (partial compose rules:
// recipients/body may be blank while drafting, but anything present
// must be valid, attachments included).
function normalizeDraft(input = {}) {
  const compose = email.validateCompose(
    { to: input.to || '', cc: input.cc || '', bcc: input.bcc || '', subject: input.subject || '', text: input.text || '', attachments: input.attachments || [] },
    { partial: true }
  );
  return {
    to: compose.to,
    cc: compose.cc,
    bcc: compose.bcc,
    subject: String(input.subject || '').trim(),
    text: compose.text,
    attachments: compose.attachments.map((f) => ({
      filename: f.filename,
      contentType: f.contentType,
      size: f.size,
      contentBase64: f.content.toString('base64'),
    })),
  };
}

// List view: no attachment content, just metadata.
function publicDraft(draft, { withContent = false } = {}) {
  return {
    ...draft,
    attachments: (draft.attachments || []).map((a) =>
      withContent ? a : { filename: a.filename, contentType: a.contentType, size: a.size }
    ),
  };
}

function listDrafts(userId) {
  return readDrafts(userId)
    .slice()
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
    .map((d) => publicDraft(d));
}

function getDraft(userId, id, { withContent = true } = {}) {
  const draft = readDrafts(userId).find((d) => d.id === id);
  if (!draft) throw draftError('That draft could not be found.', 404);
  return publicDraft(draft, { withContent });
}

function createDraft(userId, input) {
  const drafts = readDrafts(userId);
  if (drafts.length >= MAX_DRAFTS) throw draftError(`You have ${MAX_DRAFTS} drafts — delete some before saving more.`);
  const now = new Date().toISOString();
  const draft = { id: crypto.randomUUID(), ...normalizeDraft(input), createdAt: now, updatedAt: now };
  drafts.push(draft);
  writeDrafts(userId, drafts);
  return publicDraft(draft);
}

function updateDraft(userId, id, input) {
  const drafts = readDrafts(userId);
  const index = drafts.findIndex((d) => d.id === id);
  if (index < 0) throw draftError('That draft could not be found.', 404);
  drafts[index] = { ...drafts[index], ...normalizeDraft(input), updatedAt: new Date().toISOString() };
  writeDrafts(userId, drafts);
  return publicDraft(drafts[index]);
}

function deleteDraft(userId, id) {
  const drafts = readDrafts(userId);
  const next = drafts.filter((d) => d.id !== id);
  if (next.length === drafts.length) throw draftError('That draft could not be found.', 404);
  writeDrafts(userId, next);
  return { deleted: true, id };
}

module.exports = { listDrafts, getDraft, createDraft, updateDraft, deleteDraft, normalizeDraft, draftsFile };
