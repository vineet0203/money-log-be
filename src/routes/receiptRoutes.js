const express = require('express');
const router = express.Router();
const receiptController = require('../controllers/receiptController');
const { verifyToken } = require('../middleware/authMiddleware');
const { getUploadMiddleware } = require('../services/storageService');

const upload = getUploadMiddleware('receipts', 5);

router.use(verifyToken);

router.get('/overview', receiptController.getReceiptsOverview);
router.post('/scan', upload.single('receipt'), receiptController.scanReceipt);
router.post('/:id/confirm', receiptController.confirmReceipt);
router.delete('/folders/:date', receiptController.deleteFolder);
router.delete('/:id', receiptController.deleteReceipt);

module.exports = router;
