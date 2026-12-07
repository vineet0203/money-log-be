const express = require('express');
const router = express.Router();
const reportController = require('../controllers/reportController');
const { verifyToken } = require('../middleware/authMiddleware');
const { reportsLimiter } = require('../middleware/rateLimiters');
const validate = require('../middleware/validate');
const {
  monthlyReportQuerySchema,
  dashboardAnalyticsQuerySchema,
  seriesReportQuerySchema,
  breakdownReportQuerySchema,
} = require('../validations/reports/reportValidation');

router.use(verifyToken);
router.use(reportsLimiter);
router.get('/series', validate(seriesReportQuerySchema), reportController.getSeriesReport);
router.get('/breakdown', validate(breakdownReportQuerySchema), reportController.getBreakdownReport);
router.get('/monthly', validate(monthlyReportQuerySchema), reportController.getMonthlyReport);
router.get('/dashboard', validate(dashboardAnalyticsQuerySchema), reportController.getDashboardAnalytics);

module.exports = router;
