const { z } = require('zod');

const MAX_DECIMAL_10_2 = 99999999.99;

/**
 * Verifies a string starts with a real YYYY-MM-DD calendar date (no rollover like Feb 30).
 */
function isValidCalendarDate(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T[\d:.+-Z]+$)/.exec(trimmed);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;

  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Extracts normalized YYYY-MM-DD when valid, otherwise returns null.
 */
function normalizeCalendarDate(value) {
  if (!isValidCalendarDate(value)) return null;
  return value.trim().slice(0, 10);
}

const validDateSchema = (label = 'Date') =>
  z
    .string({ required_error: `${label} is required` })
    .trim()
    .refine(isValidCalendarDate, `${label} must be a valid YYYY-MM-DD date`);

const optionalValidDateSchema = (label = 'Date') =>
  validDateSchema(label).optional().nullable().or(z.literal(''));

const positiveMoneySchema = (label = 'Amount', max = MAX_DECIMAL_10_2) =>
  z.coerce
    .number({ invalid_type_error: `${label} must be a valid number`, required_error: `${label} is required` })
    .finite(`${label} must be a finite number`)
    .positive(`${label} must be greater than 0`)
    .max(max, `${label} cannot exceed ${max}`);

const nonNegativeMoneySchema = (label = 'Amount', max = MAX_DECIMAL_10_2) =>
  z.coerce
    .number({ invalid_type_error: `${label} must be a valid number` })
    .finite(`${label} must be a finite number`)
    .min(0, `${label} cannot be negative`)
    .max(max, `${label} cannot exceed ${max}`);

const positiveIntIdSchema = (label = 'ID') =>
  z.coerce.number().int(`${label} must be an integer`).positive(`Invalid ${label}`);

const optionalQueryIntSchema = (label = 'Value', min = 1, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce
    .number()
    .int(`${label} must be an integer`)
    .min(min, `${label} must be >= ${min}`)
    .max(max, `${label} must be <= ${max}`)
    .optional()
    .or(z.literal(''));

const booleanLikeSchema = z.union([
  z.boolean(),
  z.number().int().min(0).max(1),
  z.enum(['true', 'false', '0', '1']),
]);

module.exports = {
  MAX_DECIMAL_10_2,
  isValidCalendarDate,
  normalizeCalendarDate,
  validDateSchema,
  optionalValidDateSchema,
  positiveMoneySchema,
  nonNegativeMoneySchema,
  positiveIntIdSchema,
  optionalQueryIntSchema,
  booleanLikeSchema,
};
