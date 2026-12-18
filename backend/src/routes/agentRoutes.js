const express = require('express');
const agentController = require('../controllers/agentController');

const router = express.Router();

// NOTE: /tasks must come before /tasks/:id, or "tasks" would be read
// as a task id — same pattern as memoryRoutes.
router.post('/execute', agentController.execute);
router.get('/tasks', agentController.list);
router.get('/tasks/:id', agentController.getOne);
router.post('/tasks/:id/cancel', agentController.cancel);
router.post('/tasks/:id/approve', agentController.approve);
router.post('/tasks/:id/reject', agentController.reject);
router.patch('/tasks/:id/draft', agentController.updateDraft);
router.post('/tasks/:id/retry', agentController.retry);

module.exports = router;
