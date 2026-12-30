const crypto = require('crypto');
const fs = require('fs');

/**
 * Compute SHA-256 hex hash of a file on disk.
 */
function computeFileHash(filePath) {
  try {
    const buffer = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buffer).digest('hex');
  } catch {
    return null;
  }
}

/**
 * Return current date (YYYY-MM-DD) and time (HH:mm:ss, 24-hour).
 */
function getNowDateAndTime() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  return { date, time };
}

/**
 * Normalize a 12-hour (e.g. "2:35 PM", "12:05am") or 24-hour (e.g. "14:35", "14:35:00")
 * time string into canonical 24-hour "HH:mm:ss" format. Returns null if invalid/empty.
 */
function normalizeTimeTo24h(input) {
  if (input === null || input === undefined) return null;
  const raw = String(input).trim();
  if (!raw) return null;

  // 12-hour format: H:MM AM/PM or H:MM:SS AM/PM
  const match12 = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)$/i);
  if (match12) {
    let hours = parseInt(match12[1], 10);
    const minutes = parseInt(match12[2], 10);
    const seconds = match12[3] ? parseInt(match12[3], 10) : 0;
    const meridiem = match12[4].toUpperCase();

    if (hours < 1 || hours > 12 || minutes > 59 || seconds > 59) return null;
    if (meridiem === 'AM') {
      if (hours === 12) hours = 0;
    } else if (meridiem === 'PM') {
      if (hours !== 12) hours += 12;
    }

    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }

  // 24-hour format: H:MM or HH:MM or HH:MM:SS
  const match24 = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (match24) {
    const hours = parseInt(match24[1], 10);
    const minutes = parseInt(match24[2], 10);
    const seconds = match24[3] ? parseInt(match24[3], 10) : 0;

    if (hours > 23 || minutes > 59 || seconds > 59) return null;

    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }

  return null;
}

/**
 * Convert a "HH:mm:ss" string to seconds since midnight, or null if invalid.
 */
function timeToSeconds(timeStr) {
  const normalized = normalizeTimeTo24h(timeStr);
  if (!normalized) return null;
  const [h, m, s] = normalized.split(':').map(Number);
  return h * 3600 + m * 60 + s;
}

/**
 * Format a DB date value safely to "YYYY-MM-DD".
 */
function toDateString(val) {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val).slice(0, 10);
}

/**
 * Tier 1: Find duplicate by exact SHA-256 file hash across saved transactions & receipts.
 */
async function findDuplicateByReceiptHash(executor, userId, fileHash, excludeTransactionId = null) {
  if (!fileHash) return null;

  const txParams = [userId, fileHash];
  let txSql =
    'SELECT id, title, amount, date, receipt_time, type FROM transactions WHERE user_id = ? AND receipt_hash = ?';
  if (excludeTransactionId) {
    txSql += ' AND id != ?';
    txParams.push(excludeTransactionId);
  }
  txSql += ' ORDER BY id DESC LIMIT 5';

  let txRows = [];
  try {
    const [rows] = await executor.query(txSql, txParams);
    txRows = rows;
  } catch {
    // Fallback if receipt_time column hasn't been migrated yet
    const fallbackSql = txSql.replace(', receipt_time', '');
    const [rows] = await executor.query(fallbackSql, txParams);
    txRows = rows;
  }

  const matchedMap = new Map();
  const addMatch = (row) => {
    const id = row.id || row.transaction_id || null;
    const key = id ? `tx-${id}` : `rcpt-${row.merchant_name}-${row.folder_date}-${row.amount}`;
    if (matchedMap.has(key)) return;
    matchedMap.set(key, {
      id,
      title: row.title || row.merchant_name || 'Receipt',
      amount: Number(row.amount || 0),
      date: toDateString(row.date || row.folder_date),
      time: row.receipt_time ? String(row.receipt_time).slice(0, 8) : null,
      type: row.type || 'expense',
    });
  };

  txRows.forEach(addMatch);

  const [rcptTable] = await executor.query(
    "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receipts'"
  );
  if (rcptTable.length > 0) {
    const rcptParams = [userId, fileHash];
    let rcptSql =
      "SELECT r.transaction_id, r.merchant_name, r.amount, r.folder_date, r.receipt_time, r.type FROM receipts r WHERE r.user_id = ? AND r.file_hash = ? AND r.status IN ('processed', 'duplicate_flagged')";
    if (excludeTransactionId) {
      rcptSql += ' AND (r.transaction_id IS NULL OR r.transaction_id != ?)';
      rcptParams.push(excludeTransactionId);
    }
    rcptSql += ' ORDER BY r.id DESC LIMIT 5';

    try {
      const [rcptRows] = await executor.query(rcptSql, rcptParams);
      rcptRows.forEach(addMatch);
    } catch {
      const fallbackSql = rcptSql.replace(', r.receipt_time', '');
      const [rcptRows] = await executor.query(fallbackSql, rcptParams);
      rcptRows.forEach(addMatch);
    }
  }

  const matches = Array.from(matchedMap.values());
  return matches.length > 0 ? matches[0] : null;
}

/**
 * Tier 2: Find potential duplicate by field values on the exact same day:
 * same type, amount +-0.01, exact same date, fuzzy title/merchant match,
 * and if both have receipt_time, time within +-2 minutes.
 */
async function findDuplicateByFields(
  executor,
  userId,
  { type, amount, date, time = null, title = '', excludeTransactionId = null }
) {
  const numAmount = Number(amount);
  const dateStr = toDateString(date);
  if (!type || !Number.isFinite(numAmount) || numAmount <= 0 || !dateStr) {
    return [];
  }

  const normMerchant = String(title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!normMerchant) return [];

  let sql = `SELECT id, title, amount, date, receipt_time, type, receipt_url
     FROM transactions
     WHERE user_id = ?
       AND type = ?
       AND ABS(amount - ?) <= 0.01
       AND date = ?`;
  if (excludeTransactionId) {
    sql += ' AND id != ?';
  }
  sql += ' ORDER BY id DESC LIMIT 10';

  const finalParams = excludeTransactionId
    ? [userId, type, numAmount, dateStr, excludeTransactionId]
    : [userId, type, numAmount, dateStr];

  let candidates = [];
  try {
    const [rows] = await executor.query(sql, finalParams);
    candidates = rows;
  } catch {
    const fallbackSql = sql.replace(', receipt_time', '');
    const [rows] = await executor.query(fallbackSql, finalParams);
    candidates = rows;
  }

  const targetSeconds = timeToSeconds(time);

  return candidates
    .map((tx) => {
      const normTitle = String(tx.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!normTitle) return null;

      const isExactTitle = normTitle === normMerchant;
      const isFuzzyTitle =
        isExactTitle ||
        normTitle.includes(normMerchant) ||
        normMerchant.includes(normTitle) ||
        (normTitle.length >= 4 &&
          normMerchant.length >= 4 &&
          normTitle.slice(0, 4) === normMerchant.slice(0, 4));
      if (!isFuzzyTitle) return null;

      // If both have a receipt_time, require times within +-2 minutes (120s)
      const txSeconds = timeToSeconds(tx.receipt_time);
      if (targetSeconds !== null && txSeconds !== null) {
        if (Math.abs(targetSeconds - txSeconds) > 120) {
          return null;
        }
      }

      return {
        id: tx.id,
        title: tx.title,
        amount: Number(tx.amount || 0),
        date: toDateString(tx.date),
        time: tx.receipt_time ? String(tx.receipt_time).slice(0, 8) : null,
        type: tx.type || 'expense',
        matchType: isExactTitle ? 'exact_title' : 'fuzzy_title',
      };
    })
    .filter(Boolean);
}

module.exports = {
  computeFileHash,
  getNowDateAndTime,
  normalizeTimeTo24h,
  toDateString,
  findDuplicateByReceiptHash,
  findDuplicateByFields,
};
