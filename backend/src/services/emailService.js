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
// Gmail OAuth (a Google Cloud project + consent + token flow) is a
// possible later upgrade; for this local-only single-user app the
// app-password SMTP transport is the working path, and the transport
// is the seam an OAuth sender would replace.
const nodemailer = require('nodemailer');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_SUBJECT = 'Message from MyPersonalAI';
const SETUP_GUIDANCE =
  'Email is not connected. In backend/.env set EMAIL_USER and EMAIL_PASS (for Gmail: your address plus a 16-character app password from Google Account → Security → 2-Step Verification → App passwords), then restart the backend.';

let transportOverride = null;
let cachedTransporter = null;

function isValidEmailAddress(value) {
  return typeof value === 'string' && EMAIL_RE.test(value.trim());
}

function transportMode() {
  return (process.env.EMAIL_TRANSPORT || 'smtp').trim().toLowerCase();
}

// Configured means a real send is possible: SMTP credentials, or
// the explicit local test transport (which never delivers).
function isConfigured() {
  if (transportOverride) return true;
  if (transportMode() === 'stream') return true;
  return Boolean((process.env.EMAIL_USER || '').trim() && (process.env.EMAIL_PASS || '').trim());
}

function getStatus() {
  const mode = transportOverride ? 'test' : transportMode();
  return {
    configured: isConfigured(),
    transport: mode,
    account: (process.env.EMAIL_USER || '').trim() || null,
    detail: isConfigured()
      ? mode === 'stream' || mode === 'test'
        ? 'Email test transport — messages are composed but not delivered.'
        : `Email is connected as ${(process.env.EMAIL_USER || '').trim()}.`
      : SETUP_GUIDANCE,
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

// Send one email. Returns { status: 'sent', to, subject, messageId,
// sentAt }. Throws on validation, on missing configuration, and on
// transport failure — the caller maps the error to failed/uncertain
// and never claims a send it cannot verify.
async function sendEmail({ to = '', subject = '', text = '' } = {}) {
  const address = (to || '').trim();
  if (!isValidEmailAddress(address)) {
    throw new Error(`"${to}" does not look like a valid email address.`);
  }
  const cleanSubject = (subject || '').trim() || DEFAULT_SUBJECT;
  const body = (text || '').trim();
  if (!body) throw new Error('Cannot send an empty email.');
  if (!isConfigured()) throw new Error(SETUP_GUIDANCE);
  const transporter = getTransporter();
  const from = (process.env.EMAIL_FROM || process.env.EMAIL_USER || '').trim();
  const info = await transporter.sendMail({
    from: from || address,
    to: address,
    subject: cleanSubject,
    text: body,
  });
  return {
    status: 'sent',
    to: address,
    subject: cleanSubject,
    messageId: info && info.messageId ? String(info.messageId) : null,
    sentAt: new Date().toISOString(),
  };
}

module.exports = {
  isConfigured,
  getStatus,
  sendEmail,
  isValidEmailAddress,
  DEFAULT_SUBJECT,
  SETUP_GUIDANCE,
  // Test seam: inject a fake transport (an object with sendMail()).
  // Mirrors the WhatsApp browser override; never used in production.
  __setTransportOverride(transport) {
    transportOverride = transport;
    cachedTransporter = null;
  },
  __clearTransportOverride() {
    transportOverride = null;
    cachedTransporter = null;
  },
};
