const express = require('express');
const router = express.Router();
const orderController = require('../../controllers/pos/posOrderController');
const { verifyToken } = require('../../middleware/authMiddleware');

router.use(verifyToken);

router.get('/', orderController.getOrders);
router.post('/', orderController.createOrder);
router.post('/receipt/preview-html', orderController.previewReceiptHtml);
router.post('/:id/mark-paid', orderController.markOrderPaid);
router.get('/:id/receipt/html', orderController.getOrderReceiptHtml);
router.post('/:id/receipt/share-link', orderController.createReceiptShareLink);
router.get('/:id', orderController.getOrderById);

module.exports = router;
