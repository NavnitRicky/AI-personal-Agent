const express = require('express');
const multer = require('multer');
const voiceController = require('../controllers/voiceController');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

router.post('/transcribe', upload.single('audio'), voiceController.transcribe);
router.post('/chat', voiceController.chat);
router.post('/chat/stream', voiceController.chatStream);
router.post('/speak', voiceController.speak);

module.exports = router;
