const { z } = require('zod');

const MAX_MEDIA_URL_LENGTH = 500;
const MAX_QR_IMAGE_LENGTH = 1048576; // 1 MB max for custom QR base64 strings

const SAFE_RASTER_DATA_URI_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/]+=*$/i;

/**
 * Validates http://, https://, or /uploads/ relative media URLs without unsafe schemes.
 */
function isSafeHttpOrUploadUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return false;

  if (trimmed.startsWith('/uploads/')) {
    return !trimmed.includes('..');
  }

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validates receipt QR image URLs: allows safe http(s)/uploads URLs or base64 raster images.
 * Disallows javascript:, vbscript:, HTML, and active SVG data URIs.
 */
function isSafeQrImageUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) return false;

  if (SAFE_RASTER_DATA_URI_RE.test(trimmed)) {
    return true;
  }

  return trimmed.length <= MAX_MEDIA_URL_LENGTH && isSafeHttpOrUploadUrl(trimmed);
}

const safeMediaUrlSchema = z
  .string()
  .trim()
  .max(MAX_MEDIA_URL_LENGTH, `Image URL cannot exceed ${MAX_MEDIA_URL_LENGTH} characters`)
  .refine(
    (val) => isSafeHttpOrUploadUrl(val),
    'Image URL must use http://, https://, or start with /uploads/'
  );

const safeQrImageUrlSchema = z
  .string()
  .trim()
  .max(MAX_QR_IMAGE_LENGTH, `QR image value cannot exceed ${MAX_QR_IMAGE_LENGTH} characters`)
  .refine(
    (val) => isSafeQrImageUrl(val),
    'QR image must be an http(s)/uploads URL or a valid PNG/JPEG/WebP/GIF base64 image'
  );

module.exports = {
  MAX_MEDIA_URL_LENGTH,
  MAX_QR_IMAGE_LENGTH,
  isSafeHttpOrUploadUrl,
  isSafeQrImageUrl,
  safeMediaUrlSchema,
  safeQrImageUrlSchema,
};
