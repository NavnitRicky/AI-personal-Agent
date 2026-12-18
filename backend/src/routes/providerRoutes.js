const express = require('express');
const { providerStatus } = require('../providers');

const router = express.Router();

// Honest provider status for Settings: configured or not, model
// names, degraded (invalid key), last error/success. No key material.
router.get('/status', (req, res) => {
  res.json({ success: true, provider: providerStatus() });
});

module.exports = router;
