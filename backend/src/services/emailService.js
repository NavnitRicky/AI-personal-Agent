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

// Configured means a real send is possible: SMTP credentials, or
// the explicit local test transport (which never delivers).
function isConfigured() {
  if (transportOverride) return true;
  if (transportMode() === 'stream') return true;
  return Boolean((process.env.EMAIL_USER || '').trim() && (process.env.EMAIL_PASS || '').trim());
}

function getStatus() {
  const mode = transportOverride ? 'test' : transportMode();
  const configured = isConfigured();
  refreshVerificationIfStale();
  const verified = configured ? (verifiedCache ? verifiedCache.verified : null) : false;
  let detail;
  if (!configured) {
    detail = SETUP_GUIDANCE;
  } else if (verified === false) {
    detail = `Email is connected as ${(process.env.EMAIL_USER || '').trim() || 'the configured account'}, but the credentials could not be verified (${verifiedCache?.error || 'check EMAIL_USER/EMAIL_PASS'}). Fix them in backend/.env and restart the backend.`;
  } else if (mode === 'stream' || mode === 'test') {
    detail = 'Email test transport — messages are composed but not delivered.';
  } else if (verified === null) {
    detail = `Email is connected as ${(process.env.EMAIL_USER || '').trim()}. Verifying credentials…`;
  } else {
    detail = `Email is connected as ${(process.env.EMAIL_USER || '').trim()}.`;
  }
  return {
    configured,
    verified,
    transport: mode,
    account: (process.env.EMAIL_USER || '').trim() || null,
    detail,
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
  let info;
  try {
    info = await transporter.sendMail({
      from: from || address,
      to: address,
      subject: cleanSubject,
      text: body,
    });
  } catch (err) {
    // A send failure (e.g. bad credentials) invalidates the cached
    // verification, so the status panel stops saying "connected".
    verifiedCache = { verified: false, at: Date.now(), error: err.message || 'Send failed.' };
    throw err;
  }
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
    verifiedCache = null;
  },
  __clearTransportOverride() {
    transportOverride = null;
    cachedTransporter = null;
    verifiedCache = null;
  },
};
