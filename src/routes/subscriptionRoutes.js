const express = require('express');
const router = express.Router();
const subscriptionController = require('../controllers/subscriptionController');
const { verifyToken } = require('../middleware/authMiddleware');
const { requireMinPlan } = require('../middleware/planMiddleware');
const { getUploadMiddleware } = require('../services/storageService');

const upload = getUploadMiddleware('receipts', 5);

router.use(verifyToken);
router.use(requireMinPlan('personal-pro'));

router.get('/', subscriptionController.getSubscriptions);
router.get('/stats', subscriptionController.getSubscriptionStats);
router.get('/bills-stats', subscriptionController.getBillStats);
router.get('/bills-list', subscriptionController.getBillsList);
router.get('/bills-calendar', subscriptionController.getBillsCalendar);
router.get('/preview', subscriptionController.previewRecurrence);
router.get('/catch-up', subscriptionController.getCatchUpOccurrences);
router.post('/catch-up/bulk', subscriptionController.bulkProcessCatchUp);
router.post('/', subscriptionController.addSubscription);

router.get('/:id/occurrences', subscriptionController.getOccurrences);
router.post('/:id/occurrences/:occId/pay', upload.single('receipt'), subscriptionController.payOccurrence);
router.post('/:id/occurrences/:occId/skip', subscriptionController.skipOccurrence);
router.post('/:id/occurrences/:occId/unskip', subscriptionController.unskipOccurrence);
router.put('/:id', subscriptionController.updateSubscription);
router.delete('/:id', subscriptionController.deleteSubscription);
router.get('/:id/details', subscriptionController.getSubscriptionDetails);
router.post('/:id/pay', subscriptionController.paySubscription);
router.post('/:id/undo-payment', subscriptionController.undoPayment);

module.exports = router;
