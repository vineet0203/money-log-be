/**
 * Shared date formatting and normalization utilities.
 */

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Normalizes any Date or string to 'YYYY-MM-DD'
 */
function toDateString(d) {
  if (!d) return null;
  if (d instanceof Date) {
    return isNaN(d.getTime()) ? null : d.toISOString().split('T')[0];
  }
  const str = String(d).trim().split('T')[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
  return str;
}

/**
 * Parse a calendar date ('YYYY-MM-DD' or Date) safely in UTC without local-timezone day shifts.
 */
function parseCalendarDate(value) {
  if (!value) return null;
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }
  const str = String(value).trim();
  const dateOnly = str.split('T')[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
    const [y, m, d] = dateOnly.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }
  const parsed = new Date(str);
  return isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Formats a date as 'MMM D, YYYY' (e.g. 'Dec 9, 2026').
 */
function formatDate(value, emptyText = '—') {
  if (!value) return emptyText;
  const parsed = parseCalendarDate(value);
  if (!parsed) return String(value);
  return `${MONTHS_SHORT[parsed.getUTCMonth()]} ${parsed.getUTCDate()}, ${parsed.getUTCFullYear()}`;
}

/**
 * Formats a date as 'MMM D' (e.g. 'Dec 9').
 */
function formatShortDate(value, emptyText = '—') {
  if (!value) return emptyText;
  const parsed = parseCalendarDate(value);
  if (!parsed) return String(value);
  return `${MONTHS_SHORT[parsed.getUTCMonth()]} ${parsed.getUTCDate()}`;
}

/**
 * Formats a date as short month name 'MMM' (e.g. 'Dec').
 */
function formatMonthShort(value, emptyText = '—') {
  if (!value) return emptyText;
  const parsed = parseCalendarDate(value);
  if (!parsed) return String(value);
  return MONTHS_SHORT[parsed.getUTCMonth()];
}

/**
 * Converts a Unix timestamp (seconds) to MySQL DATETIME string ('YYYY-MM-DD HH:MM:SS').
 */
function toMysqlDatetime(unixSeconds) {
  if (!unixSeconds) return null;
  return new Date(unixSeconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = {
  toDateString,
  formatDate,
  formatShortDate,
  formatMonthShort,
  toMysqlDatetime,
};
