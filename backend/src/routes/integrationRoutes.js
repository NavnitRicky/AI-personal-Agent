// Unified integration status (Phase 9): GET /api/integrations —
// one snapshot for shell dots, dashboard and Settings. Read-only;
// connect/disconnect stay on each integration's own routes.
const express = require('express');
const { getIntegrations } = require('../services/integrations');

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    res.json({ success: true, ...(await getIntegrations(req.user)) });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
