const express = require('express');
const router = express.Router();
const path = require('path');
const multer = require('multer');
const productController = require('../../controllers/pos/posProductController');
const { verifyToken } = require('../../middleware/authMiddleware');

const CSV_MAX_MB = 10;
const ALLOWED_CSV_MIME_TYPES = new Set([
  'text/csv',
  'text/x-csv',
  'application/csv',
  'application/x-csv',
  'application/vnd.ms-excel',
  'text/plain',
  'application/octet-stream',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: CSV_MAX_MB * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').split(';')[0].trim().toLowerCase();
    if (ext === '.csv' && ALLOWED_CSV_MIME_TYPES.has(mime)) {
      cb(null, true);
    } else {
      const err = new Error('Invalid file type. Only CSV (.csv) files are allowed.');
      err.statusCode = 400;
      cb(err);
    }
  },
});

const uploadCsv = (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        err.maxMb = CSV_MAX_MB;
      }
      return next(err);
    }
    next();
  });
};

router.use(verifyToken);

// Scan lookup must come before /:id param route
router.get('/scan/:code', productController.scanProduct);

// Bulk Import & Export routes (must precede /:id)
router.get('/export', productController.exportProducts);
router.post('/import', uploadCsv, productController.importProducts);

// Product CRUD with pagination & filters
router.get('/', productController.getProducts);
router.post('/', productController.createProduct);
router.get('/:id', productController.getProductById);
router.put('/:id', productController.updateProduct);
router.delete('/:id', productController.deleteProduct);

module.exports = router;
