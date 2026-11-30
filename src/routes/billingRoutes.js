const express = require('express');
const router = express.Router();
const billingController = require('../controllers/billingController');
const { verifyToken } = require('../middleware/authMiddleware');

// Public catalog of plans
router.get('/plans', billingController.getPlans);

// Authenticated billing & subscription endpoints
router.use(verifyToken);

router.get('/subscription', billingController.getSubscriptionStatus);
router.post('/select-free', billingController.selectFreePlan);
router.post('/checkout', billingController.createCheckoutSession);
router.post('/verify-session', billingController.verifyCheckoutSession);
router.post('/upgrade', billingController.upgradePlan);
router.post('/portal', billingController.createPortalSession);
router.post('/cancel', billingController.cancelSubscription);

module.exports = router;
