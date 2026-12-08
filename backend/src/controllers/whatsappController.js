// WhatsApp connection API — the Settings → WhatsApp panel.
//
// GET    /api/whatsapp/status     — disconnected / awaiting_qr / connected
// POST   /api/whatsapp/connect    — open WhatsApp Web and start login (returns the QR when awaiting one)
// GET    /api/whatsapp/qr         — fresh QR code (base64 PNG) while awaiting one
// POST   /api/whatsapp/disconnect — close the session and forget it
//
// Local-only like the rest of the backend (loopback bind + CORS
// allow-list). No message content ever passes through these
// endpoints — they only manage the connection.
const whatsapp = require('../services/whatsappService');

async function status(req, res, next) {
  try {
    res.json({ success: true, whatsapp: await whatsapp.getStatus() });
  } catch (err) {
    next(err);
  }
}

async function connect(req, res, next) {
  try {
    res.json({ success: true, whatsapp: await whatsapp.startLogin() });
  } catch (err) {
    next(err);
  }
}

async function qr(req, res, next) {
  try {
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
    res.json({ success: true, whatsapp: await whatsapp.disconnect() });
  } catch (err) {
    next(err);
  }
}

module.exports = { status, connect, qr, disconnect };
