const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const orderController = require('../controllers/pos/posOrderController');

const publicReceiptLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
});

// Public (no auth): access is granted by the signed, expiring token in the URL.
router.get('/:token', publicReceiptLimiter, orderController.getPublicReceipt);

module.exports = router;
