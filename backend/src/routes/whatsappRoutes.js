const express = require('express');
const whatsappController = require('../controllers/whatsappController');

const router = express.Router();

router.get('/status', whatsappController.status);
router.post('/connect', whatsappController.connect);
router.get('/qr', whatsappController.qr);
router.post('/disconnect', whatsappController.disconnect);
router.post('/reconnect', whatsappController.reconnect);
router.get('/history', whatsappController.history);

module.exports = router;
