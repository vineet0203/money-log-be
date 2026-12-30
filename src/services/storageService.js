const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const sharp = require('sharp');
const { PDFDocument } = require('pdf-lib');

/**
 * Single Storage Boundary (§7)
 * Centralizes all file writes, deletes, MIME validation, and URL construction.
 * Storing relative paths (uploads/<user_id>/<entity>/<uuid>.<ext>) enables instant future cloud migrations.
 */

// Supported image and document MIME types
const IMAGE_MIME_TYPES = {
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/pjpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/heic': '.heic',
  'image/heif': '.heif',
};

const ALLOWED_MIME_TYPES = {
  ...IMAGE_MIME_TYPES,
  'application/pdf': '.pdf',
};

const CANONICAL_MIME_MAP = {
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/pjpeg': 'image/jpeg',
  'image/png': 'image/png',
  'image/webp': 'image/webp',
  'image/heic': 'image/heic',
  'image/heif': 'image/heic',
  'application/pdf': 'application/pdf',
};

const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heif', 'mif1', 'msf1']);

const normalizeMimeType = (mime) => String(mime || '').split(';')[0].trim().toLowerCase();

const createUploadError = (message, statusCode = 400) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

const unlinkIfExists = (filePath) => {
  if (!filePath || typeof filePath !== 'string') return;
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.error(`[Storage] Failed to cleanup uploaded file: ${filePath}`, err);
  }
};

/**
 * Safely clean up any uploaded files attached by Multer (single or array/map)
 */
const cleanupUploadedFiles = (req) => {
  if (!req) return;
  if (req.file && req.file.path) {
    unlinkIfExists(req.file.path);
  }
  if (req.files) {
    const fileList = Array.isArray(req.files)
      ? req.files
      : Object.values(req.files).flat();
    for (const file of fileList) {
      if (file && file.path) {
        unlinkIfExists(file.path);
      }
    }
  }
};

/**
 * Inspect leading magic bytes of an uploaded file to prevent MIME spoofing
 */
const detectMimeFromMagicBytes = (filePath) => {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(64);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);

    if (bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'image/jpeg';
    }

    if (
      bytesRead >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      return 'image/png';
    }

    if (
      bytesRead >= 12 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP'
    ) {
      return 'image/webp';
    }

    if (bytesRead >= 5 && buf.toString('ascii', 0, 5) === '%PDF-') {
      return 'application/pdf';
    }

    if (bytesRead >= 12 && buf.toString('ascii', 4, 8) === 'ftyp') {
      const majorBrand = buf.toString('ascii', 8, 12).toLowerCase();
      if (HEIF_BRANDS.has(majorBrand)) {
        return 'image/heic';
      }
      const boxSize = Math.min(bytesRead, buf.readUInt32BE(0) || bytesRead);
      for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
        const compatBrand = buf.toString('ascii', offset, offset + 4).toLowerCase();
        if (HEIF_BRANDS.has(compatBrand)) {
          return 'image/heic';
        }
      }
    }

    return null;
  } catch (err) {
    console.error(`[Storage] Magic byte inspection failed for ${filePath}:`, err);
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close failure
      }
    }
  }
};

/**
 * Losslessly optimize an uploaded PDF using object streams and keep it only if smaller.
 * Encrypted or unreadable PDFs are left untouched.
 */
const optimizeUploadedPdf = async (file) => {
  if (!file || !file.path) return;

  try {
    const originalBytes = fs.readFileSync(file.path);
    const pdfDoc = await PDFDocument.load(originalBytes, { updateMetadata: false });
    const optimizedBytes = await pdfDoc.save({
      useObjectStreams: true,
      addDefaultPage: false,
    });

    if (optimizedBytes.length < originalBytes.length) {
      fs.writeFileSync(file.path, optimizedBytes);
      file.size = optimizedBytes.length;
    }
  } catch (err) {
    console.warn(`[Storage] PDF optimization skipped for ${file.filename}:`, err.message);
  }
};

/**
 * Optimize any supported uploaded file (images -> lossless .webp, PDFs -> object-stream compressed .pdf).
 */
const optimizeUploadedFile = async (file, detectedMime) => {
  if (!file || !file.path) return;
  if (detectedMime === 'application/pdf') {
    await optimizeUploadedPdf(file);
    return;
  }
  await optimizeUploadedImage(file, detectedMime);
};

/**
 * Optimize an uploaded image by auto-orienting, resizing to fit within 2000x2000px
 * (without enlarging smaller images), and converting to deterministic WebP (q82).
 * PDFs are left untouched.
 */
const optimizeUploadedImage = async (file, detectedMime) => {
  if (!file || !file.path || detectedMime === 'application/pdf') {
    return;
  }

  const parsed = path.parse(file.filename);
  const targetFilename = `${parsed.name}.webp`;
  const targetPath = path.join(path.dirname(file.path), targetFilename);
  const tempPath = targetPath === file.path
    ? path.join(path.dirname(file.path), `${parsed.name}.tmp.webp`)
    : targetPath;

  try {
    const info = await sharp(file.path)
      .rotate()
      .resize({
        width: 2000,
        height: 2000,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 82, effort: 4 })
      .toFile(tempPath);

    if (tempPath !== targetPath) {
      fs.renameSync(tempPath, targetPath);
    } else {
      unlinkIfExists(file.path);
    }

    file.path = targetPath;
    file.filename = targetFilename;
    file.mimetype = 'image/webp';
    file.size = info.size;
  } catch (err) {
    unlinkIfExists(tempPath !== file.path ? tempPath : null);
    console.warn(`[Storage] Image optimization skipped for ${file.filename}:`, err.message);
  }
};

/**
 * Configure Multer middleware for a specific entity type (e.g. 'receipts', 'profiles')
 * Uses per-user subdirectory: uploads/<userId>/<entityType>/
 * Performs MIME normalization, magic-byte inspection, and automatic bad-file cleanup.
 */
const getUploadMiddleware = (entityType = 'receipts', maxMb = 35) => {
  const allowedMap = entityType === 'profiles' ? IMAGE_MIME_TYPES : ALLOWED_MIME_TYPES;
  const allowedLabel = entityType === 'profiles'
    ? 'JPEG, PNG, WebP, or HEIC/HEIF images'
    : 'JPEG, PNG, WebP, HEIC/HEIF, or PDF files';

  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      const userId = req.user?.id ? String(req.user.id) : 'common';
      const dirPath = path.join(process.cwd(), 'uploads', userId, entityType);

      try {
        fs.mkdirSync(dirPath, { recursive: true });
        cb(null, dirPath);
      } catch (err) {
        cb(err);
      }
    },
    filename: (req, file, cb) => {
      const normalizedMime = normalizeMimeType(file.mimetype);
      const ext = allowedMap[normalizedMime] || path.extname(file.originalname || '').toLowerCase() || '.jpg';
      const uniqueName = `${crypto.randomUUID()}${ext}`;
      cb(null, uniqueName);
    },
  });

  const multerInstance = multer({
    storage,
    limits: {
      fileSize: maxMb * 1024 * 1024,
    },
    fileFilter: (req, file, cb) => {
      const normalizedMime = normalizeMimeType(file.mimetype);
      if (allowedMap[normalizedMime]) {
        cb(null, true);
      } else {
        cb(createUploadError(`Invalid file type. Only ${allowedLabel} are allowed.`, 400));
      }
    },
  });

  return {
    single: (fieldName) => (req, res, next) => {
      multerInstance.single(fieldName)(req, res, (err) => {
        if (err) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            err.maxMb = maxMb;
          }
          cleanupUploadedFiles(req);
          return next(err);
        }

        if (!req.file) {
          return next();
        }

        const declaredMime = CANONICAL_MIME_MAP[normalizeMimeType(req.file.mimetype)];
        const detectedMime = detectMimeFromMagicBytes(req.file.path);

        if (!detectedMime || !allowedMap[detectedMime] || detectedMime !== declaredMime) {
          cleanupUploadedFiles(req);
          req.file = undefined;
          return next(createUploadError(`Invalid or corrupted file content. Expected ${allowedLabel}.`, 400));
        }

        optimizeUploadedFile(req.file, detectedMime)
          .then(() => next())
          .catch((optErr) => {
            cleanupUploadedFiles(req);
            req.file = undefined;
            next(optErr);
          });
      });
    },
    fields: (fieldSpecs) => (req, res, next) => {
      multerInstance.fields(fieldSpecs)(req, res, (err) => {
        if (err) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            err.maxMb = maxMb;
          }
          cleanupUploadedFiles(req);
          return next(err);
        }

        if (!req.files) {
          return next();
        }

        const allFiles = Object.values(req.files).flat();
        const detectedMimes = [];
        for (const file of allFiles) {
          const declaredMime = CANONICAL_MIME_MAP[normalizeMimeType(file.mimetype)];
          const detectedMime = detectMimeFromMagicBytes(file.path);

          if (!detectedMime || !allowedMap[detectedMime] || detectedMime !== declaredMime) {
            cleanupUploadedFiles(req);
            req.files = undefined;
            return next(createUploadError(`Invalid or corrupted file content. Expected ${allowedLabel}.`, 400));
          }
          detectedMimes.push(detectedMime);
        }

        Promise.all(allFiles.map((file, idx) => optimizeUploadedFile(file, detectedMimes[idx])))
          .then(() => next())
          .catch((optErr) => {
            cleanupUploadedFiles(req);
            req.files = undefined;
            next(optErr);
          });
      });
    },
  };
};

/**
 * Compute the relative key to store in the DB (never store absolute URLs)
 * e.g., "uploads/12/receipts/550e8400-e29b-41d4-a716-446655440000.jpg"
 */
const getRelativeKey = (req, file, entityType = 'receipts') => {
  if (!file) return null;
  const userId = req.user?.id ? String(req.user.id) : 'common';
  return `uploads/${userId}/${entityType}/${file.filename}`;
};

/**
 * Safely delete a file from disk given its relative DB key or relative URL
 */
const deleteFile = (relativeKeyOrUrl) => {
  if (!relativeKeyOrUrl) return;

  try {
    // Extract everything starting from 'uploads/'
    let relativePath = relativeKeyOrUrl;
    if (relativePath.includes('/uploads/')) {
      relativePath = 'uploads/' + relativePath.split('/uploads/')[1];
    } else if (relativePath.startsWith('/uploads/')) {
      relativePath = relativePath.slice(1);
    }

    const fullPath = path.resolve(process.cwd(), relativePath);

    // Guard against path traversal outside the uploads directory
    const uploadsDir = path.resolve(process.cwd(), 'uploads');
    const uploadsPrefix = uploadsDir.endsWith(path.sep) ? uploadsDir : uploadsDir + path.sep;
    if (!fullPath.startsWith(uploadsPrefix)) {
      console.warn(`[Storage] Blocked attempted path traversal: ${relativePath}`);
      return;
    }

    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }
  } catch (err) {
    // Log without throwing, preserving database transaction outcome
    console.error(`[Storage] Failed to delete file: ${relativeKeyOrUrl}`, err);
  }
};

/**
 * Build absolute public URL dynamically at response time
 */
const buildPublicUrl = (req, relativeKey) => {
  if (!relativeKey) return null;
  if (
    relativeKey.startsWith('http://') ||
    relativeKey.startsWith('https://') ||
    relativeKey.startsWith('data:')
  ) {
    return relativeKey;
  }
  const baseUrl = `${req.protocol}://${req.get('host')}`;
  const cleanKey = relativeKey.startsWith('/') ? relativeKey.slice(1) : relativeKey;
  return `${baseUrl}/${cleanKey}`;
};

module.exports = {
  getUploadMiddleware,
  getRelativeKey,
  deleteFile,
  cleanupUploadedFiles,
  detectMimeFromMagicBytes,
  buildPublicUrl,
};
