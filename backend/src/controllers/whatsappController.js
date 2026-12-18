// WhatsApp connection API — the Settings → WhatsApp panel.
//
// GET    /api/whatsapp/status     — disconnected / awaiting_qr / connected
// POST   /api/whatsapp/connect    — open WhatsApp Web and start login (returns the QR when awaiting one)
// GET    /api/whatsapp/qr         — fresh QR code (base64 PNG) while awaiting one
// POST   /api/whatsapp/disconnect — close the session and forget it
// POST   /api/whatsapp/reconnect  — manual reconnect (fresh retry budget)
// GET    /api/whatsapp/history    — this account's approved-send history
//
// Local-only like the rest of the backend (loopback bind + CORS
// allow-list). No message content ever passes through these
// endpoints — they only manage the connection.
//
// Phase 3: the WhatsApp session is a device-level integration owned
// by the first account (it was connected before accounts existed).
// Other accounts get an honest "not connected for this account"
// status and cannot connect/disconnect/see the QR — per-account
// WhatsApp is a later phase.
const whatsapp = require('../services/whatsappService');
const authService = require('../services/authService');
const sendHistory = require('../services/sendHistory');
const activity = require('../services/activityLog');

const NOT_OWNER = {
  status: 'disconnected',
  detail: 'WhatsApp is connected under the primary account on this device. It is not available for this account yet.',
};

function isOwner(req) {
  return authService.isIntegrationOwner(req.user);
}

async function status(req, res, next) {
  try {
    if (!isOwner(req)) return res.json({ success: true, whatsapp: NOT_OWNER });
    res.json({ success: true, whatsapp: await whatsapp.getStatus() });
  } catch (err) {
    next(err);
  }
}

async function connect(req, res, next) {
  try {
    if (!isOwner(req)) return res.status(403).json({ success: false, message: NOT_OWNER.detail });
    const status = await whatsapp.startLogin();
    activity.record(req.user.id, {
      action: status.status === 'connected' ? 'whatsapp_connected' : 'whatsapp_connect_started',
      status: status.status === 'connected' ? 'success' : 'pending',
      details: status.status === 'connected' ? 'WhatsApp connected' : 'WhatsApp connection started — waiting for QR scan',
      source: 'whatsapp',
    });
    res.json({ success: true, whatsapp: status });
  } catch (err) {
    next(err);
  }
}

async function qr(req, res, next) {
  try {
    if (!isOwner(req)) return res.status(403).json({ success: false, message: NOT_OWNER.detail });
    const png = await whatsapp.getQr();
    if (!png) {
      return res.status(404).json({ success: false, message: 'No QR code right now — WhatsApp may already be connected.' });
    }
    res.json({ success: true, qr: png });
  } catch (err) {
    next(err);
  }
}

async function disconnect(req, res, next) {
  try {
    if (!isOwner(req)) return res.status(403).json({ success: false, message: NOT_OWNER.detail });
    const status = await whatsapp.disconnect();
    activity.record(req.user.id, { action: 'whatsapp_disconnected', details: 'WhatsApp disconnected (session forgotten)', source: 'whatsapp' });
    res.json({ success: true, whatsapp: status });
  } catch (err) {
    next(err);
  }
}

async function reconnect(req, res, next) {
  try {
    if (!isOwner(req)) return res.status(403).json({ success: false, message: NOT_OWNER.detail });
    const status = await whatsapp.reconnect();
    activity.record(req.user.id, {
      action: status.status === 'connected' ? 'whatsapp_connected' : 'whatsapp_reconnect_started',
      status: status.status === 'connected' ? 'success' : 'pending',
      details: status.status === 'connected' ? 'WhatsApp reconnected' : 'WhatsApp reconnect started — not verified connected yet',
      source: 'whatsapp',
    });
    res.json({ success: true, whatsapp: status });
  } catch (err) {
    next(err);
  }
}

// Approved-send history for the signed-in account (own data, so any
// account may read its own; incoming history is not fabricated).
function history(req, res) {
  res.json({ success: true, history: sendHistory.list(req.user.id, { channel: 'whatsapp', limit: req.query.limit }) });
}

module.exports = { status, connect, qr, disconnect, reconnect, history };
