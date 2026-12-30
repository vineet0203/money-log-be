const express = require('express');
const router = express.Router();
const subscriptionController = require('../controllers/subscriptionController');
const { verifyToken } = require('../middleware/authMiddleware');
const { requireMinPlan } = require('../middleware/planMiddleware');
const { getUploadMiddleware } = require('../services/storageService');
const validate = require('../middleware/validate');
const {
  listSubscriptionsQuerySchema,
  previewRecurrenceQuerySchema,
  createSubscriptionSchema,
  updateSubscriptionSchema,
  subscriptionIdParamSchema,
  getOccurrencesQuerySchema,
  occurrenceActionParamSchema,
  payOccurrenceSchema,
  paySubscriptionSchema,
} = require('../validations/subscriptions/subscriptionValidation');

const upload = getUploadMiddleware('receipts', 35);

router.use(verifyToken);
router.use(requireMinPlan('personal-pro'));

router.get('/', validate(listSubscriptionsQuerySchema), subscriptionController.getSubscriptions);
router.get('/stats', subscriptionController.getSubscriptionStats);
router.get('/bills-stats', subscriptionController.getBillStats);
router.get('/bills-list', subscriptionController.getBillsList);
router.get('/bills-calendar', subscriptionController.getBillsCalendar);
router.get('/preview', validate(previewRecurrenceQuerySchema), subscriptionController.previewRecurrence);
router.get('/catch-up', subscriptionController.getCatchUpOccurrences);
router.post('/catch-up/bulk', subscriptionController.bulkProcessCatchUp);
router.post('/', validate(createSubscriptionSchema), subscriptionController.addSubscription);

router.get('/:id/occurrences', validate(getOccurrencesQuerySchema), subscriptionController.getOccurrences);
router.post('/:id/occurrences/:occId/pay', upload.single('receipt'), validate(payOccurrenceSchema), subscriptionController.payOccurrence);
router.post('/:id/occurrences/:occId/skip', validate(occurrenceActionParamSchema), subscriptionController.skipOccurrence);
router.post('/:id/occurrences/:occId/unskip', validate(occurrenceActionParamSchema), subscriptionController.unskipOccurrence);
router.put('/:id', validate(updateSubscriptionSchema), subscriptionController.updateSubscription);
router.delete('/:id', validate(subscriptionIdParamSchema), subscriptionController.deleteSubscription);
router.get('/:id/details', validate(subscriptionIdParamSchema), subscriptionController.getSubscriptionDetails);
router.post('/:id/pay', upload.single('receipt'), validate(paySubscriptionSchema), subscriptionController.paySubscription);
router.post('/:id/undo-payment', validate(subscriptionIdParamSchema), subscriptionController.undoPayment);

module.exports = router;
