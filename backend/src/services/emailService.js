// Email sending for the Stage 4 agent (Nodemailer SMTP).
//
// This is the email provider, the same seam WhatsApp has behind
// whatsappService.js: provider-specific code lives here, and the
// agent only sees `sendEmail` / `getStatus`. No provider code lives
// outside this module and the tool registration in agentTools.js.
//
// Configuration (backend/.env — never in git, never in chat):
//   EMAIL_USER / EMAIL_PASS — the sending account. For Gmail this is
//     the address plus a 16-character app password (Google Account →
//     Security → 2-Step Verification → App passwords), NOT the Google
//     account password. The app password is revocable and only ever
//     grants mail access.
//   EMAIL_HOST (default smtp.gmail.com), EMAIL_PORT (default 465),
//   EMAIL_FROM (default EMAIL_USER).
//   EMAIL_TRANSPORT (default smtp) — 'stream' is a documented local
//     test mode that composes the message and buffers it instead of
//     delivering it. It exists so the full plan → approve → send flow
//     can be exercised without credentials or network; it is never
//     the default, and getStatus() reports it plainly.
//
// The service never pretends email is connected: without credentials
// (and without the explicit test transport) isConfigured() is false
// and sendEmail() throws with the setup steps instead of sending.
// Phase 2: CC/BCC + validated attachments, IMAP reading lives in
// emailMailbox.js, and Gmail OAuth (gmailOAuth.js) is implemented as
// an alternative credential: when the primary account has connected
// OAuth, SMTP uses XOAUTH2 with the encrypted-at-rest refresh token;
// otherwise the app password is used. Reading uses the same choice.
const nodemailer = require('nodemailer');
const gmailOAuth = require('./gmailOAuth');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_SUBJECT = 'Message from MyPersonalAI';
const SETUP_GUIDANCE =
  'Email is not connected. In backend/.env set EMAIL_USER and EMAIL_PASS (for Gmail: your address plus a 16-character app password from Google Account → Security → 2-Step Verification → App passwords), then restart the backend.';

// Compose limits (Phase 2). Gmail rejects messages over ~25 MB
// including encoding overhead, so attachments are capped below that;
// executable/script attachments are refused because Gmail blocks
// them anyway and silently dropping them would be dishonest.
const MAX_RECIPIENTS = 50;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_BODY_CHARS = 200000;
const BLOCKED_ATTACHMENT_EXT = new Set(['exe','bat','cmd','com','msi','scr','ps1','vbs','js','jar','sh','dll','app','dmg','pkg','deb','rpm']);

function composeError(message) {
  const err = new Error(message);
  err.status = 400;
  err.expose = true;
  return err;
}

// "a@example.com, b@example.com" or an array -> validated, deduped
// address list. Header-injection characters are refused outright.
function parseAddressList(value, field = 'recipient') {
  const raw = Array.isArray(value) ? value : String(value || '').split(/[,;]/);
  const out = [];
  for (const item of raw) {
    const address = String(item || '').trim();
    if (!address) continue;
    if (/[\r\n]/.test(address) || !isValidEmailAddress(address)) {
      throw composeError(`"${address}" in ${field} does not look like a valid email address.`);
    }
    if (!out.some((a) => a.toLowerCase() === address.toLowerCase())) out.push(address);
  }
  return out;
}

function validateAttachments(attachments) {
  const list = Array.isArray(attachments) ? attachments : [];
  if (list.length > 10) throw composeError('At most 10 attachments per email.');
  let total = 0;
  return list.map((a) => {
    const filename = String(a?.filename || '').trim();
    if (!filename || /[/\\\r\n]/.test(filename) || filename.length > 200) {
      throw composeError('Each attachment needs a plain file name (no paths).');
    }
    const ext = filename.includes('.') ? filename.split('.').pop().toLowerCase() : '';
    if (BLOCKED_ATTACHMENT_EXT.has(ext)) {
      throw composeError(`"${filename}" cannot be attached — Gmail blocks executable/script files (.${ext}). Zip it first if you really need to send it.`);
    }
    let content = null;
    if (Buffer.isBuffer(a.content)) content = a.content;
    else if (typeof a.contentBase64 === 'string' && a.contentBase64) {
      if (!/^[A-Za-z0-9+/=\s]+$/.test(a.contentBase64)) throw composeError(`Attachment "${filename}" is not valid base64 data.`);
      content = Buffer.from(a.contentBase64, 'base64');
    }
    if (!content || !content.length) throw composeError(`Attachment "${filename}" is empty or missing its data.`);
    if (content.length > MAX_ATTACHMENT_BYTES) throw composeError(`Attachment "${filename}" is larger than 20 MB.`);
    total += content.length;
    if (total > MAX_TOTAL_ATTACHMENT_BYTES) throw composeError('Attachments total more than 20 MB — Gmail would reject the message.');
    return {
      filename,
      contentType: typeof a.contentType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(a.contentType) ? a.contentType : 'application/octet-stream',
      content,
      size: content.length,
    };
  });
}

// Validate a full compose payload once, so the approval preview and
// the send itself agree on exactly what will go out. `partial` is
// for drafts (recipients/body may still be blank).
function validateCompose({ to = '', cc = '', bcc = '', subject = '', text = '', attachments = [] } = {}, { partial = false } = {}) {
  const toList = parseAddressList(to, 'To');
  const ccList = parseAddressList(cc, 'Cc');
  const bccList = parseAddressList(bcc, 'Bcc');
  if (!partial && !toList.length) throw composeError('Add at least one recipient in To.');
  if (toList.length + ccList.length + bccList.length > MAX_RECIPIENTS) {
    throw composeError(`At most ${MAX_RECIPIENTS} recipients in total.`);
  }
  const cleanSubject = String(subject || '').trim();
  if (/[\r\n]/.test(cleanSubject)) throw composeError('The subject cannot contain line breaks.');
  if (cleanSubject.length > 998) throw composeError('The subject is too long (998 characters max).');
  const body = String(text || '');
  if (!partial && !body.trim()) throw composeError('Cannot send an empty email.');
  if (body.length > MAX_BODY_CHARS) throw composeError('The email body is too long.');
  const files = validateAttachments(attachments);
  return {
    to: toList, cc: ccList, bcc: bccList,
    subject: cleanSubject || DEFAULT_SUBJECT,
    text: body,
    attachments: files,
  };
}

// Attachment metadata only (never content) for previews/history.
function attachmentMeta(files) {
  return (files || []).map((f) => ({ filename: f.filename, contentType: f.contentType, size: f.size ?? (f.content ? f.content.length : null) }));
}

let transportOverride = null;
let cachedTransporter = null;

// Credential verification, cached: "connected" used to mean only
// "env vars are present", so wrong credentials were discovered only
// at send time — after approval. Now getStatus() verifies the
// account against the SMTP server (once per process, re-checked
// every 10 minutes) and reports verified: true / false / null
// (null = check still running). The check runs in the background so
// getStatus() stays synchronous and never blocks a status poll.
let verifiedCache = null; // { verified: boolean, at: number, error: string|null }
const VERIFY_CACHE_MS = 10 * 60 * 1000;

async function verifyTransport() {
  const mode = transportOverride ? 'test' : transportMode();
  if (!isConfigured()) {
    verifiedCache = { verified: false, at: Date.now(), error: SETUP_GUIDANCE };
    return verifiedCache;
  }
  if (mode === 'stream' || mode === 'test') {
    // Local transports always work — there is nothing to verify.
    verifiedCache = { verified: true, at: Date.now(), error: null };
    return verifiedCache;
  }
  try {
    await getTransporter().verify();
    verifiedCache = { verified: true, at: Date.now(), error: null };
  } catch (err) {
    verifiedCache = { verified: false, at: Date.now(), error: err.message || 'Could not verify credentials.' };
  }
  return verifiedCache;
}

function refreshVerificationIfStale() {
  if (!isConfigured()) return;
  const mode = transportOverride ? 'test' : transportMode();
  if (mode === 'stream') {
    verifiedCache = { verified: true, at: Date.now(), error: null };
    return;
  }
  if (mode === 'test') {
    // The injected test transport is not a real server to verify
    // against; it counts as verified unless a send through it just
    // failed (which sendEmail records in the cache).
    if (!verifiedCache) verifiedCache = { verified: true, at: Date.now(), error: null };
    return;
  }
  if (!verifiedCache || Date.now() - verifiedCache.at > VERIFY_CACHE_MS) {
    // Fire and forget — getStatus() reports verified: null until
    // the first check lands.
    verifyTransport().catch(() => {});
  }
}

function isValidEmailAddress(value) {
  return typeof value === 'string' && EMAIL_RE.test(value.trim());
}

function transportMode() {
  return (process.env.EMAIL_TRANSPORT || 'smtp').trim().toLowerCase();
}

// Configured means a real send is possible: SMTP app-password
// credentials, a connected Gmail OAuth grant for this account, or
// the explicit local test transport (which never delivers).
function hasAppPassword() {
  return Boolean((process.env.EMAIL_USER || '').trim() && (process.env.EMAIL_PASS || '').trim());
}
function isConfigured(userId) {
  if (transportOverride) return true;
  if (transportMode() === 'stream') return true;
  if (hasAppPassword()) return true;
  return Boolean(userId && gmailOAuth.isConnected(userId));
}

// Reading (IMAP) needs the same credential: app password or OAuth.
// The stream test transport cannot read a mailbox — say so honestly.
function isReadingConfigured(userId) {
  if (hasAppPassword()) return true;
  return Boolean(userId && gmailOAuth.isConnected(userId));
}

function imapConfig() {
  return {
    host: (process.env.EMAIL_IMAP_HOST || 'imap.gmail.com').trim(),
    port: Number(process.env.EMAIL_IMAP_PORT || 993),
  };
}

function getStatus(userId) {
  const mode = transportOverride ? 'test' : transportMode();
  const configured = isConfigured(userId);
  const oauth = gmailOAuth.getStatus(userId);
  refreshVerificationIfStale();
  const verified = configured ? (verifiedCache ? verifiedCache.verified : null) : false;
  const account = oauth.connected && oauth.account ? oauth.account : (process.env.EMAIL_USER || '').trim() || null;
  let detail;
  if (!configured) {
    detail = SETUP_GUIDANCE;
  } else if (verified === false) {
    detail = `Email is connected as ${account || 'the configured account'}, but the credentials could not be verified (${verifiedCache?.error || 'check EMAIL_USER/EMAIL_PASS'}). Fix them in backend/.env and restart the backend.`;
  } else if (mode === 'stream' || mode === 'test') {
    detail = 'Email test transport — messages are composed but not delivered.';
  } else if (oauth.connected) {
    detail = oauth.detail;
  } else if (verified === null) {
    detail = `Email is connected as ${account}. Verifying credentials…`;
  } else {
    detail = `Email is connected as ${account}.`;
  }
  return {
    configured,
    verified: oauth.connected && verified === null ? true : verified,
    transport: mode,
    account,
    detail,
    readingConfigured: isReadingConfigured(userId),
    imap: imapConfig(),
    oauth: { configured: oauth.configured, connected: oauth.connected, account: oauth.account, redirectUri: oauth.redirectUri, detail: oauth.detail },
    authMethod: oauth.connected ? 'oauth' : hasAppPassword() ? 'app-password' : null,
  };
}

function createTransporter() {
  if (transportOverride) return transportOverride;
  if (transportMode() === 'stream') {
    return nodemailer.createTransport({ streamTransport: true, newline: 'unix', buffer: true });
  }
  const host = (process.env.EMAIL_HOST || 'smtp.gmail.com').trim();
  const port = Number(process.env.EMAIL_PORT || 465);
  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: {
      user: (process.env.EMAIL_USER || '').trim(),
      pass: (process.env.EMAIL_PASS || '').trim(),
    },
  });
}

function getTransporter() {
  if (!cachedTransporter) cachedTransporter = createTransporter();
  return cachedTransporter;
}

// Transport for a specific account: OAuth (XOAUTH2) when connected,
// otherwise the shared app-password/test transport. OAuth transports
// are created per send because access tokens rotate.
async function getTransporterFor(userId) {
  if (transportOverride || transportMode() === 'stream') return { transporter: getTransporter(), from: null };
  if (userId && gmailOAuth.isConnected(userId)) {
    const token = await gmailOAuth.getAccessToken(userId);
    if (token) {
      const host = (process.env.EMAIL_HOST || 'smtp.gmail.com').trim();
      const port = Number(process.env.EMAIL_PORT || 465);
      return {
        transporter: nodemailer.createTransport({
          host, port, secure: port === 465,
          auth: { type: 'OAuth2', user: token.account || (process.env.EMAIL_USER || '').trim(), accessToken: token.accessToken },
        }),
        from: token.account || null,
      };
    }
  }
  return { transporter: getTransporter(), from: null };
}

// Send one email (To/Cc/Bcc lists, attachments). Returns
// { status: 'sent', to, cc, bcc, subject, messageId, accepted,
// rejected, sentAt }. Throws on validation, on missing
// configuration, and on transport failure — the caller maps the
// error to failed/uncertain and never claims a send it cannot
// verify. If the server accepts nobody, that is a failure, not a
// send. Partial rejection is reported in `rejected`, never hidden.
async function sendEmail({ to = '', cc = '', bcc = '', subject = '', text = '', attachments = [], userId = null } = {}) {
  const compose = validateCompose({ to, cc, bcc, subject, text, attachments });
  if (!isConfigured(userId)) throw new Error(SETUP_GUIDANCE);
  const { transporter, from: oauthFrom } = await getTransporterFor(userId);
  const from = (process.env.EMAIL_FROM || '').trim() || oauthFrom || (process.env.EMAIL_USER || '').trim() || compose.to[0];
  let info;
  try {
    info = await transporter.sendMail({
      from,
      to: compose.to.join(', '),
      ...(compose.cc.length ? { cc: compose.cc.join(', ') } : {}),
      ...(compose.bcc.length ? { bcc: compose.bcc.join(', ') } : {}),
      subject: compose.subject,
      text: compose.text,
      ...(compose.attachments.length
        ? { attachments: compose.attachments.map((f) => ({ filename: f.filename, contentType: f.contentType, content: f.content })) }
        : {}),
    });
  } catch (err) {
    // A send failure (e.g. bad credentials) invalidates the cached
    // verification, so the status panel stops saying "connected".
    verifiedCache = { verified: false, at: Date.now(), error: err.message || 'Send failed.' };
    throw err;
  }
  const accepted = Array.isArray(info?.accepted) ? info.accepted.map(String) : [...compose.to, ...compose.cc, ...compose.bcc];
  const rejected = Array.isArray(info?.rejected) ? info.rejected.map(String) : [];
  if (!accepted.length) {
    throw new Error(`The mail server rejected every recipient (${rejected.join(', ') || 'no reason given'}). Nothing was sent.`);
  }
  return {
    status: 'sent',
    to: compose.to.join(', '),
    recipients: compose.to,
    cc: compose.cc,
    bcc: compose.bcc,
    subject: compose.subject,
    attachments: attachmentMeta(compose.attachments),
    messageId: info && info.messageId ? String(info.messageId) : null,
    accepted,
    rejected,
    sentAt: new Date().toISOString(),
    detail: rejected.length ? `Sent, but the server rejected: ${rejected.join(', ')}.` : undefined,
  };
}

module.exports = {
  isConfigured,
  isReadingConfigured,
  hasAppPassword,
  imapConfig,
  getStatus,
  sendEmail,
  validateCompose,
  parseAddressList,
  validateAttachments,
  attachmentMeta,
  isValidEmailAddress,
  DEFAULT_SUBJECT,
  SETUP_GUIDANCE,
  // Test seam: inject a fake transport (an object with sendMail()).
  // Mirrors the WhatsApp browser override; never used in production.
  __setTransportOverride(transport) {
    transportOverride = transport;
    cachedTransporter = null;
    verifiedCache = null;
  },
  __clearTransportOverride() {
    transportOverride = null;
    cachedTransporter = null;
    verifiedCache = null;
  },
};
