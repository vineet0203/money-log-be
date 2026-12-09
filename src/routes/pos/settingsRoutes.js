const express = require('express');
const router = express.Router();
const settingsController = require('../../controllers/pos/posSettingsController');
const { verifyToken } = require('../../middleware/authMiddleware');
const { getUploadMiddleware } = require('../../services/storageService');

const upload = getUploadMiddleware('pos', 5);

router.use(verifyToken);

router.get('/', settingsController.getSettings);
router.put(
  '/',
  upload.fields([
    { name: 'storeLogo', maxCount: 1 },
    { name: 'upiQrImage', maxCount: 1 },
  ]),
  settingsController.updateSettings
);

module.exports = router;
