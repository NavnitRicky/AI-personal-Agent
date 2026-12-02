const express = require('express');
const memoryController = require('../controllers/memoryController');

const router = express.Router();

// NOTE: /configured must come before /:id, or "configured" would be
// read as a memory id.
router.get('/configured', memoryController.configured);
router.get('/', memoryController.list);
router.get('/:id', memoryController.getOne);
router.post('/', memoryController.create);
router.patch('/:id', memoryController.update);
router.delete('/:id', memoryController.remove);

module.exports = router;
