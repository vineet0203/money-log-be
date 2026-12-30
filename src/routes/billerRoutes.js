const express = require('express');
const router = express.Router();
const billerController = require('../controllers/billerController');
const { verifyToken } = require('../middleware/authMiddleware');
const { requireMinPlan } = require('../middleware/planMiddleware');
const validate = require('../middleware/validate');
const { getUploadMiddleware } = require('../services/storageService');
const {
  createBillerSchema,
  updateBillerSchema,
  billerIdParamSchema,
  payBillerSchema,
} = require('../validations/billers/billerValidation');

const upload = getUploadMiddleware('receipts', 35);

router.use(verifyToken);
router.use(requireMinPlan('personal-pro'));

router.get('/', billerController.getBillers);
router.get('/:id', validate(billerIdParamSchema), billerController.getBillerDetails);
router.post('/', validate(createBillerSchema), billerController.createBiller);
router.put('/:id', validate(updateBillerSchema), billerController.updateBiller);
router.delete('/:id', validate(billerIdParamSchema), billerController.deleteBiller);
router.post('/:id/pay', upload.single('receipt'), validate(payBillerSchema), billerController.payBiller);

module.exports = router;
