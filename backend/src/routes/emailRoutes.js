const express = require('express');
const email = require('../services/emailService');

const router = express.Router();

// GET /api/email/status — whether email sending is configured, and
// as which account. No credentials are ever returned.
router.get('/status', (req, res) => {
  res.json({ success: true, ...email.getStatus() });
});

module.exports = router;
