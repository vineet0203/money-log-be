const express = require('express');
const router = express.Router();
const inquiryController = require('../controllers/inquiryController');
const validate = require('../middleware/validate');
const { inquiryLimiter } = require('../middleware/rateLimiters');
const { createInquirySchema } = require('../validations/inquiries/inquiryValidation');

router.post('/', inquiryLimiter, validate(createInquirySchema), inquiryController.createInquiry);

module.exports = router;
