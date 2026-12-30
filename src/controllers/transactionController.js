const { pool } = require('../config/db');
const { deleteFile, cleanupUploadedFiles, getRelativeKey, buildPublicUrl } = require('../services/storageService');
const recurringService = require('../services/recurringService');
const {
  computeFileHash,
  getNowDateAndTime,
  normalizeTimeTo24h,
  findDuplicateByReceiptHash,
  findDuplicateByFields,
} = require('../services/duplicateService');

let hasCheckedReceiptTimeColumn = false;
async function ensureTransactionReceiptTimeColumn() {
  if (hasCheckedReceiptTimeColumn) return;
  try {
    const [cols] = await pool.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME = 'receipt_time'"
    );
    if (cols.length === 0) {
      await pool.query(
        'ALTER TABLE transactions ADD COLUMN receipt_time TIME DEFAULT NULL AFTER date'
      );
    }
    hasCheckedReceiptTimeColumn = true;
  } catch (err) {
    console.warn('Could not check or add receipt_time column on transactions:', err.message);
  }
}

let hasCheckedReceiptHashColumn = false;
async function ensureTransactionReceiptHashColumn() {
  if (hasCheckedReceiptHashColumn) return;
  try {
    const [cols] = await pool.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME = 'receipt_hash'"
    );
    if (cols.length === 0) {
      await pool.query(
        'ALTER TABLE transactions ADD COLUMN receipt_hash CHAR(64) DEFAULT NULL AFTER receipt_url'
      );
    }
    hasCheckedReceiptHashColumn = true;
  } catch (err) {
    console.warn('Could not check or add receipt_hash column on transactions:', err.message);
  }
}

const US_CANADA_PAYMENT_METHODS = [
  'Credit Card',
  'Debit Card',
  'Cash',
  'Interac e-Transfer',
  'Apple Pay',
  'Google Pay',
  'PayPal',
  'Venmo',
  'Zelle',
  'ACH / Bank Transfer',
  'EFT (Electronic Funds Transfer)',
  'Pre-Authorized Debit',
  'Check / Cheque',
  'Wire Transfer',
  'Gift Card / Store Credit',
  'Buy Now, Pay Later (Affirm / Klarna)',
  'Online Card Payment',
];

exports.getPaymentMethods = async (_req, res) => {
  return res.json({
    success: true,
    data: US_CANADA_PAYMENT_METHODS,
  });
};

exports.checkReceiptHash = async (req, res) => {
  try {
    await ensureTransactionReceiptHashColumn();
    const excludeId = req.body?.exclude_transaction_id
      ? parseInt(req.body.exclude_transaction_id, 10)
      : null;

    let receiptHash = '';
    if (req.file?.path) {
      receiptHash = computeFileHash(req.file.path) || '';
    } else {
      receiptHash = String(req.body?.receipt_hash || '').trim().toLowerCase();
    }

    if (!receiptHash || !/^[a-f0-9]{64}$/.test(receiptHash)) {
      return res.status(400).json({ error: 'Valid receipt file or SHA-256 receipt_hash is required' });
    }

    const match = await findDuplicateByReceiptHash(
      pool,
      req.user.id,
      receiptHash,
      Number.isFinite(excludeId) ? excludeId : null
    );

    return res.json({
      success: true,
      isDuplicate: Boolean(match),
      matchedTransaction: match,
    });
  } catch (error) {
    console.error('Error checking receipt hash:', error);
    return res.status(500).json({ error: 'Failed to check receipt duplicate' });
  } finally {
    if (req.file) {
      cleanupUploadedFiles(req);
    }
  }
};

let hasCheckedPaymentMethodColumn = false;
async function ensureTransactionPaymentMethodColumn() {
  if (hasCheckedPaymentMethodColumn) return;
  try {
    const [cols] = await pool.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME = 'payment_method'"
    );
    if (cols.length === 0) {
      await pool.query(
        'ALTER TABLE transactions ADD COLUMN payment_method VARCHAR(100) DEFAULT NULL AFTER icon_bg_color'
      );
    }
    hasCheckedPaymentMethodColumn = true;
  } catch (err) {
    console.warn('Could not check or add payment_method column on transactions:', err.message);
  }
}

/**
 * Calculate next billing date with month-clamping
 */
const calculateNextBillingDate = (dateStr, cycle) => {
  const [y, m, d] = dateStr.split('-').map(Number);
  let targetYear = y;
  let targetMonth = m;
  let targetDay = d;

  if (cycle === 'yearly') {
    targetYear += 1;
  } else {
    targetMonth += 1;
    if (targetMonth > 12) {
      targetMonth = 1;
      targetYear += 1;
    }
  }

  const daysInMonth = new Date(targetYear, targetMonth, 0).getDate();
  const clampedDay = Math.min(targetDay, daysInMonth);

  const mm = String(targetMonth).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
};

/**
 * Build absolute receipt URL and normalize numeric values
 */
const formatTransactionRow = (req, tx) => {
  if (!tx) return null;
  return {
    ...tx,
    amount: parseFloat(tx.amount || 0),
    receipt_url: buildPublicUrl(req, tx.receipt_url),
  };
};

/**
 * Compute aggregate stats for a specific date window & filters
 */
const computeTransactionStatsForWindow = async (userId, winFrom, winTo, filterType, filterCategoryId, filterSearch, filterReceipt, filterRecurring) => {
  let query = `SELECT 
      SUM(CASE WHEN t.type = 'income' THEN t.amount ELSE 0 END) as income,
      SUM(CASE WHEN t.type = 'expense' THEN t.amount ELSE 0 END) as expense,
      MAX(CASE WHEN t.type = 'expense' THEN t.amount ELSE 0 END) as highestExpense,
      COUNT(*) as count,
      SUM(CASE WHEN t.type = 'income' THEN 1 ELSE 0 END) as incomeCount,
      SUM(CASE WHEN t.type = 'expense' THEN 1 ELSE 0 END) as expenseCount,
      AVG(CASE WHEN t.type = 'income' THEN t.amount ELSE NULL END) as incomeAverage,
      AVG(CASE WHEN t.type = 'expense' THEN t.amount ELSE NULL END) as expenseAverage,
      AVG(t.amount) as overallAverage
     FROM transactions t
     WHERE t.user_id = ?`;
  const params = [userId];

  if (winFrom) {
    query += ' AND t.date >= ?';
    params.push(winFrom);
  }
  if (winTo) {
    query += ' AND t.date <= ?';
    params.push(winTo);
  }
  if (filterType && filterType !== 'all') {
    query += ' AND t.type = ?';
    params.push(filterType);
  }
  if (filterCategoryId) {
    query += ' AND t.category_id = ?';
    params.push(filterCategoryId);
  }
  if (filterSearch) {
    query += ' AND (t.title LIKE ? OR t.description LIKE ?)';
    params.push(`%${filterSearch}%`, `%${filterSearch}%`);
  }
  if (filterReceipt === 'true' || filterReceipt === true) {
    query += ' AND t.receipt_url IS NOT NULL AND t.receipt_url != ""';
  }
  if (filterRecurring === 'true' || filterRecurring === true) {
    query += ' AND t.subscription_id IS NOT NULL';
  } else if (filterRecurring === 'false' || filterRecurring === false) {
    query += ' AND t.subscription_id IS NULL';
  }

  const [rows] = await pool.query(query, params);
  const row = rows[0] || {};

  const income = parseFloat(row.income || 0);
  const expense = parseFloat(row.expense || 0);
  const highestExpense = parseFloat(row.highestExpense || 0);
  const count = parseInt(row.count || 0, 10);
  const incomeCount = parseInt(row.incomeCount || 0, 10);
  const expenseCount = parseInt(row.expenseCount || 0, 10);
  const incomeAverage = parseFloat(row.incomeAverage || 0);
  const expenseAverage = parseFloat(row.expenseAverage || 0);
  const overallAverage = parseFloat(row.overallAverage || 0);
  const balance = income - expense;

  let average = overallAverage;
  if (filterType === 'income') average = incomeAverage;
  else if (filterType === 'expense') average = expenseAverage;

  let largest = null;
  let smallest = null;

  if (count > 0) {
    let orderQuery = `SELECT t.id, t.title, t.amount, t.type, t.date, c.name as category_name
                      FROM transactions t
                      LEFT JOIN categories c ON t.category_id = c.id
                      WHERE t.user_id = ?`;
    const orderParams = [userId];
    if (winFrom) {
      orderQuery += ' AND t.date >= ?';
      orderParams.push(winFrom);
    }
    if (winTo) {
      orderQuery += ' AND t.date <= ?';
      orderParams.push(winTo);
    }
    if (filterType && filterType !== 'all') {
      orderQuery += ' AND t.type = ?';
      orderParams.push(filterType);
    }
    if (filterCategoryId) {
      orderQuery += ' AND t.category_id = ?';
      orderParams.push(filterCategoryId);
    }
    if (filterSearch) {
      orderQuery += ' AND (t.title LIKE ? OR t.description LIKE ?)';
      orderParams.push(`%${filterSearch}%`, `%${filterSearch}%`);
    }
    if (filterReceipt === 'true' || filterReceipt === true) {
      orderQuery += ' AND t.receipt_url IS NOT NULL AND t.receipt_url != ""';
    }
    if (filterRecurring === 'true' || filterRecurring === true) {
      orderQuery += ' AND t.subscription_id IS NOT NULL';
    } else if (filterRecurring === 'false' || filterRecurring === false) {
      orderQuery += ' AND t.subscription_id IS NULL';
    }

    const [maxRows] = await pool.query(`${orderQuery} ORDER BY t.amount DESC, t.id DESC LIMIT 1`, orderParams);
    const [minRows] = await pool.query(`${orderQuery} ORDER BY t.amount ASC, t.id ASC LIMIT 1`, orderParams);

    if (maxRows.length > 0) {
      largest = {
        id: maxRows[0].id,
        title: maxRows[0].title,
        amount: parseFloat(maxRows[0].amount || 0),
        type: maxRows[0].type,
        date: maxRows[0].date,
        category_name: maxRows[0].category_name || 'Uncategorized',
      };
    }
    if (minRows.length > 0) {
      smallest = {
        id: minRows[0].id,
        title: minRows[0].title,
        amount: parseFloat(minRows[0].amount || 0),
        type: minRows[0].type,
        date: minRows[0].date,
        category_name: minRows[0].category_name || 'Uncategorized',
      };
    }
  }

  return {
    income,
    expense,
    balance,
    highestExpense,
    count,
    incomeCount,
    expenseCount,
    average,
    incomeAverage,
    expenseAverage,
    largest,
    smallest,
  };
};

exports.getStats = async (req, res) => {
  try {
    const { fromDate, toDate, from, to, type, category_id, search, has_receipt, is_recurring, compare } = req.query;
    const effectiveFrom = fromDate || from;
    const effectiveTo = toDate || to;

    const current = await computeTransactionStatsForWindow(
      req.user.id,
      effectiveFrom,
      effectiveTo,
      type,
      category_id,
      search,
      has_receipt,
      is_recurring
    );

    let previous = null;
    let delta = null;

    if (compare === 'previous' && effectiveFrom && effectiveTo) {
      const fromD = new Date(effectiveFrom);
      const toD = new Date(effectiveTo);
      if (isNaN(fromD.getTime()) || isNaN(toD.getTime())) {
        return res.status(400).json({ error: 'Invalid date format for stats comparison' });
      }
      const diffTime = Math.max(0, toD.getTime() - fromD.getTime());
      const diffDays = Math.max(1, Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1);

      const prevToD = new Date(fromD.getTime() - 24 * 60 * 60 * 1000);
      const prevFromD = new Date(prevToD.getTime() - (diffDays - 1) * 24 * 60 * 60 * 1000);

      const prevFrom = prevFromD.toISOString().split('T')[0];
      const prevTo = prevToD.toISOString().split('T')[0];

      const prevStats = await computeTransactionStatsForWindow(
        req.user.id,
        prevFrom,
        prevTo,
        type,
        category_id,
        search,
        has_receipt,
        is_recurring
      );

      // §3A.1 & §3A.4: If no preceding data, return null rather than zeros
      if (prevStats.count > 0 || prevStats.income > 0 || prevStats.expense > 0) {
        previous = prevStats;

        const calcDelta = (cur, prev) => {
          if (prev === null || prev === undefined || prev === 0) return null;
          return parseFloat((((cur - prev) / Math.abs(prev)) * 100).toFixed(2));
        };

        delta = {
          income: calcDelta(current.income, prevStats.income),
          expense: calcDelta(current.expense, prevStats.expense),
          balance: calcDelta(current.balance, prevStats.balance),
          count: calcDelta(current.count, prevStats.count),
          average: calcDelta(current.average, prevStats.average),
        };
      }
    }

    res.status(200).json({
      ...current,
      current,
      previous,
      delta,
    });
  } catch (error) {
    console.error('Error fetching stats:', error);
    res.status(500).json({ error: 'Failed to fetch stats' });
  }
};

exports.getTransactions = async (req, res) => {
  try {
    const requestedLimit = parseInt(req.query.limit, 10) || 20;
    const limit = Math.min(Math.max(1, requestedLimit), 100);
    const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);
    const { type, fromDate, toDate, category_id, search, has_receipt, is_recurring } = req.query;

    let query = `SELECT t.*, c.name as category_name 
                 FROM transactions t
                 LEFT JOIN categories c ON t.category_id = c.id
                 WHERE t.user_id = ?`;
    let countQuery = `SELECT COUNT(*) as total FROM transactions t WHERE t.user_id = ?`;
    const params = [req.user.id];
    const countParams = [req.user.id];

    if (type && type !== 'all') {
      query += ' AND t.type = ?';
      countQuery += ' AND t.type = ?';
      params.push(type);
      countParams.push(type);
    }
    
    if (fromDate) {
      query += ' AND t.date >= ?';
      countQuery += ' AND t.date >= ?';
      params.push(fromDate);
      countParams.push(fromDate);
    }
    if (toDate) {
      query += ' AND t.date <= ?';
      countQuery += ' AND t.date <= ?';
      params.push(toDate);
      countParams.push(toDate);
    }
    if (category_id) {
      query += ' AND t.category_id = ?';
      countQuery += ' AND t.category_id = ?';
      params.push(category_id);
      countParams.push(category_id);
    }
    if (search) {
      query += ' AND (t.title LIKE ? OR t.description LIKE ?)';
      countQuery += ' AND (t.title LIKE ? OR t.description LIKE ?)';
      params.push(`%${search}%`, `%${search}%`);
      countParams.push(`%${search}%`, `%${search}%`);
    }
    if (has_receipt === 'true' || has_receipt === true) {
      query += ' AND t.receipt_url IS NOT NULL AND t.receipt_url != ""';
      countQuery += ' AND t.receipt_url IS NOT NULL AND t.receipt_url != ""';
    }
    if (is_recurring === 'true' || is_recurring === true) {
      query += ' AND t.subscription_id IS NOT NULL';
      countQuery += ' AND t.subscription_id IS NOT NULL';
    } else if (is_recurring === 'false' || is_recurring === false) {
      query += ' AND t.subscription_id IS NULL';
      countQuery += ' AND t.subscription_id IS NULL';
    }

    query += ' ORDER BY t.date DESC, t.id DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const [transactions] = await pool.query(query, params);
    const [countRows] = await pool.query(countQuery, countParams);
    
    const nextOffset = transactions.length === limit ? offset + limit : null;
    const transactionsWithUrls = transactions.map(tx => formatTransactionRow(req, tx));
    
    res.status(200).json({
      data: transactionsWithUrls,
      total: countRows[0].total,
      nextOffset
    });
  } catch (error) {
    console.error('Error fetching transactions:', error);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
};

exports.createTransaction = async (req, res) => {
  const { title, amount, type, date, receipt_time, category_id, payment_method, save_as_duplicate, description, subscription_id, occurrence_id } = req.body;
  const receipt_url = req.file ? getRelativeKey(req, req.file, 'receipts') : null;
  const receipt_hash = req.file?.path ? computeFileHash(req.file.path) : null;

  if (!title || !amount || !type || !date) {
    cleanupUploadedFiles(req);
    return res.status(400).json({ error: 'Title, amount, type, and date are required' });
  }

  const normalizedReceiptTime =
    normalizeTimeTo24h(receipt_time) || (receipt_url ? getNowDateAndTime().time : null);

  await ensureTransactionPaymentMethodColumn();
  await ensureTransactionReceiptHashColumn();
  await ensureTransactionReceiptTimeColumn();

  const connection = await pool.getConnection();
  let committed = false;
  try {
    await connection.beginTransaction();

    let subToUpdate = null;
    let targetOcc = null;

    if (subscription_id) {
      const [existingSubs] = await connection.query(
        'SELECT * FROM subscriptions WHERE id = ? AND user_id = ?',
        [subscription_id, req.user.id]
      );

      if (existingSubs.length === 0) {
        await connection.rollback();
        return res.status(404).json({ error: 'Subscription not found' });
      }

      subToUpdate = existingSubs[0];

      if (occurrence_id) {
        // Specific occurrence targeted
        const [occs] = await connection.query(
          'SELECT * FROM recurring_occurrences WHERE id = ? AND recurring_id = ? AND user_id = ? FOR UPDATE',
          [occurrence_id, subscription_id, req.user.id]
        );
        if (occs.length === 0) {
          await connection.rollback();
          return res.status(404).json({ error: 'Occurrence not found or unauthorized' });
        }
        targetOcc = occs[0];
        if (targetOcc.status === 'paid') {
          await connection.rollback();
          return res.status(400).json({ error: 'This occurrence has already been paid' });
        }
      } else {
        // No occurrence_id passed: check early payment window against next_billing_date
        const today = new Date();
        const nextBillingDate = new Date(subToUpdate.next_billing_date);
        const diffTime = nextBillingDate.getTime() - today.getTime();
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        const maxDays = subToUpdate.billing_cycle === 'yearly' ? 30 : 15;
        
        if (diffDays > maxDays) {
          await connection.rollback();
          const actionText = subToUpdate.type === 'income' ? 'accept payment' : 'pay';
          return res.status(400).json({ error: `Too early! You can only ${actionText} up to ${maxDays} days before the due date.` });
        }

        const subDateStr = recurringService.toDateString(subToUpdate.next_billing_date);
        const [matchingOccs] = await connection.query(
          `SELECT * FROM recurring_occurrences 
           WHERE recurring_id = ? AND user_id = ? AND due_date = ? AND status IN ('due', 'missed') 
           LIMIT 1 FOR UPDATE`,
          [subscription_id, req.user.id, subDateStr]
        );
        if (matchingOccs.length > 0) {
          targetOcc = matchingOccs[0];
        }
      }
    }

    // Verify category_id belongs to authenticated user if provided
    let verifiedCategoryId = null;
    if (category_id !== undefined && category_id !== null && String(category_id).trim() !== '') {
      const parsedCatId = parseInt(category_id, 10);
      if (isNaN(parsedCatId) || parsedCatId <= 0) {
        await connection.rollback();
        return res.status(400).json({ error: 'Invalid category_id' });
      }
      const [catRows] = await connection.query(
        'SELECT id FROM categories WHERE id = ? AND user_id = ?',
        [parsedCatId, req.user.id]
      );
      if (catRows.length === 0) {
        await connection.rollback();
        return res.status(404).json({ error: 'Category not found or unauthorized' });
      }
      verifiedCategoryId = parsedCatId;
    }

    // Tier 1: Exact file hash match (shared with AI receipt scan)
    const matchedDuplicate = receipt_hash
      ? await findDuplicateByReceiptHash(connection, req.user.id, receipt_hash)
      : null;
    if (matchedDuplicate) {
      await connection.rollback();
      cleanupUploadedFiles(req);
      return res.status(409).json({
        error: `Duplicate receipt: this exact receipt file was already uploaded ("${matchedDuplicate.title}").`,
        isDuplicate: true,
        matchedTransaction: matchedDuplicate,
      });
    }

    // Tier 2: Shared field-value match on exact same day (warning only, do not hard-block)
    let fuzzyWarning = null;
    let fuzzyMatches = [];
    if (receipt_url) {
      const fieldMatches = await findDuplicateByFields(connection, req.user.id, {
        type,
        amount,
        date,
        time: normalizedReceiptTime,
        title,
      });
      if (fieldMatches.length > 0) {
        const first = fieldMatches[0];
        fuzzyMatches = fieldMatches;
        fuzzyWarning = `Possible duplicate: a similar transaction ("${first.title}" for $${Number(first.amount).toFixed(2)}) already exists on ${first.date}${first.time ? ` at ${first.time.slice(0, 5)}` : ''}.`;
      }
    }
    const duplicateOfTransactionId = null;

    // Insert Transaction
    const [result] = await connection.query(
      `INSERT INTO transactions 
      (user_id, title, amount, type, date, receipt_time, category_id, payment_method, description, receipt_url, receipt_hash, subscription_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.user.id,
        title,
        amount,
        type,
        date,
        normalizedReceiptTime,
        verifiedCategoryId,
        payment_method ? String(payment_method).trim() : null,
        description || null,
        receipt_url,
        receipt_hash,
        subscription_id || null,
      ]
    );

    const transactionId = result.insertId;

    // Keep manual receipt uploads in sync with the `receipts` table (same flow as AI)
    if (receipt_url) {
      const [rcptTbl] = await connection.query(
        "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receipts'"
      );
      if (rcptTbl.length > 0) {
        const [rcptTimeCols] = await connection.query(
          "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receipts' AND COLUMN_NAME = 'receipt_time'"
        );
        if (rcptTimeCols.length > 0) {
          await connection.query(
            `INSERT INTO receipts (
              user_id, transaction_id, folder_date, file_url, file_name, file_hash,
              merchant_name, amount, receipt_date, receipt_time, type, category_id, payment_method,
              status, duplicate_of_transaction_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              req.user.id,
              transactionId,
              date,
              receipt_url,
              req.file?.originalname || req.file?.filename || 'receipt',
              receipt_hash,
              title,
              amount,
              date,
              normalizedReceiptTime,
              type,
              verifiedCategoryId,
              payment_method ? String(payment_method).trim() : null,
              'processed',
              duplicateOfTransactionId,
            ]
          );
        } else {
          await connection.query(
            `INSERT INTO receipts (
              user_id, transaction_id, folder_date, file_url, file_name, file_hash,
              merchant_name, amount, receipt_date, type, category_id, payment_method,
              status, duplicate_of_transaction_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              req.user.id,
              transactionId,
              date,
              receipt_url,
              req.file?.originalname || req.file?.filename || 'receipt',
              receipt_hash,
              title,
              amount,
              date,
              type,
              verifiedCategoryId,
              payment_method ? String(payment_method).trim() : null,
              'processed',
              duplicateOfTransactionId,
            ]
          );
        }
      }
    }

    if (subToUpdate) {
      if (targetOcc) {
        // Mark occurrence paid
        await connection.query(
          `UPDATE recurring_occurrences 
           SET status = 'paid', amount = ?, transaction_id = ?, paid_at = NOW() 
           WHERE id = ? AND user_id = ?`,
          [amount, transactionId, targetOcc.id, req.user.id]
        );
      }

      // Resync next_billing_date
      const [earliestRows] = await connection.query(
        `SELECT due_date FROM recurring_occurrences
         WHERE recurring_id = ? AND status IN ('due', 'missed')
         ORDER BY due_date ASC LIMIT 1`,
        [subscription_id]
      );

      if (earliestRows.length > 0) {
        await connection.query(
          'UPDATE subscriptions SET next_billing_date = ? WHERE id = ? AND user_id = ?',
          [recurringService.toDateString(earliestRows[0].due_date), subscription_id, req.user.id]
        );
      } else {
        await recurringService.materializeOccurrencesForSubscription(subToUpdate, 90, 3, connection);
        const [newEarliest] = await connection.query(
          `SELECT due_date FROM recurring_occurrences
           WHERE recurring_id = ? AND status IN ('due', 'missed')
           ORDER BY due_date ASC LIMIT 1`,
          [subscription_id]
        );
        if (newEarliest.length > 0) {
          await connection.query(
            'UPDATE subscriptions SET next_billing_date = ? WHERE id = ? AND user_id = ?',
            [recurringService.toDateString(newEarliest[0].due_date), subscription_id, req.user.id]
          );
        } else {
          const legacyNext = calculateNextBillingDate(
            recurringService.toDateString(subToUpdate.next_billing_date),
            subToUpdate.billing_cycle
          );
          await connection.query(
            'UPDATE subscriptions SET next_billing_date = ? WHERE id = ? AND user_id = ?',
            [legacyNext, subscription_id, req.user.id]
          );
        }
      }

      // Clear notifications
      await connection.query(
        'DELETE FROM in_app_notifications WHERE user_id = ? AND link_url = ? AND is_read = FALSE',
        [req.user.id, `/subscriptions/${subscription_id}`]
      );
      await connection.query(
        'UPDATE notification_queue SET status = "failed" WHERE subscription_id = ? AND user_id = ? AND status = "pending"',
        [subscription_id, req.user.id]
      );
    }

    // Fetch the inserted transaction with category details
    const [insertedRows] = await connection.query(
      `SELECT t.*, c.name as category_name, c.icon_name as category_icon, c.color as category_color 
       FROM transactions t 
       LEFT JOIN categories c ON t.category_id = c.id 
       WHERE t.id = ? AND t.user_id = ?`,
      [transactionId, req.user.id]
    );

    await connection.commit();
    committed = true;

    const formattedTx = formatTransactionRow(req, insertedRows[0]);
    res.status(201).json({
      success: true,
      id: transactionId,
      message: 'Transaction created successfully',
      receipt_url: formattedTx?.receipt_url,
      duplicateWarning: fuzzyWarning,
      duplicateOfTransactionId,
      matchedTransactions: fuzzyMatches,
      data: formattedTx
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error creating transaction:', error);
    res.status(500).json({ error: 'Failed to create transaction' });
  } finally {
    connection.release();
    if (!committed) {
      cleanupUploadedFiles(req);
    }
  }
};

exports.getTransactionById = async (req, res) => {
  try {
    const transactionId = req.params.id;
    const [rows] = await pool.query(
      `SELECT t.*, c.name as category_name, c.icon_name as category_icon, c.color as category_color 
       FROM transactions t 
       LEFT JOIN categories c ON t.category_id = c.id 
       WHERE t.id = ? AND t.user_id = ?`,
      [transactionId, req.user.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const transaction = formatTransactionRow(req, rows[0]);
    res.status(200).json(transaction);
  } catch (error) {
    console.error('Error fetching transaction details:', error);
    res.status(500).json({ error: 'Failed to fetch transaction details' });
  }
};

/**
 * Update transaction with Section 1.1 subscription guard
 */
exports.updateTransaction = async (req, res) => {
  const transactionId = req.params.id;
  const userId = req.user.id;
  const { 
    title, 
    subtitle, 
    amount, 
    type, 
    date, 
    receipt_time,
    category_id, 
    payment_method,
    save_as_duplicate,
    description, 
    icon_name, 
    icon_bg_color,
    remove_receipt 
  } = req.body;

  const connection = await pool.getConnection();
  let oldReceiptToDelete = null;
  let committed = false;

  await ensureTransactionPaymentMethodColumn();
  await ensureTransactionReceiptHashColumn();
  await ensureTransactionReceiptTimeColumn();

  try {
    await connection.beginTransaction();

    // 1. Ownership & existence check
    const [existing] = await connection.query(
      'SELECT * FROM transactions WHERE id = ? AND user_id = ?',
      [transactionId, userId]
    );

    if (existing.length === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const tx = existing[0];

    // 2. Locked-field guard for subscription-linked transactions (§1.1)
    if (tx.subscription_id != null) {
      const dateStr = tx.date instanceof Date 
        ? tx.date.toISOString().split('T')[0] 
        : String(tx.date).split('T')[0];

      const isAmountChanged = amount !== undefined && parseFloat(amount) !== parseFloat(tx.amount);
      const isDateChanged = date !== undefined && String(date).split('T')[0] !== dateStr;
      const isTypeChanged = type !== undefined && type !== tx.type;

      if (isAmountChanged || isDateChanged || isTypeChanged) {
        await connection.rollback();
        return res.status(409).json({
          error: 'This transaction is linked to a subscription. Amount, date, and type are locked. To reverse this payment, use the subscription undo-payment action.'
        });
      }
    }

    // 3. Category ownership validation
    if (category_id !== undefined && category_id !== null && category_id !== '') {
      const [cat] = await connection.query(
        'SELECT id FROM categories WHERE id = ? AND user_id = ?',
        [category_id, userId]
      );
      if (cat.length === 0) {
        await connection.rollback();
        return res.status(400).json({ error: 'Selected category does not exist or does not belong to you' });
      }
    }

    // 4. Receipt lifecycle
    let newReceiptUrl = tx.receipt_url;
    let newReceiptHash = tx.receipt_hash || null;
    if (req.file) {
      newReceiptUrl = getRelativeKey(req, req.file, 'receipts');
      newReceiptHash = req.file.path ? computeFileHash(req.file.path) : null;
      if (newReceiptHash) {
        const matchedDuplicate = await findDuplicateByReceiptHash(
          connection,
          userId,
          newReceiptHash,
          Number(transactionId)
        );
        if (matchedDuplicate) {
          await connection.rollback();
          cleanupUploadedFiles(req);
          return res.status(409).json({
            error: `Duplicate receipt: this exact receipt file was already uploaded ("${matchedDuplicate.title}").`,
            isDuplicate: true,
            matchedTransaction: matchedDuplicate,
          });
        }
      }
      if (tx.receipt_url) {
        oldReceiptToDelete = tx.receipt_url;
      }
    } else if (remove_receipt === 'true' || remove_receipt === true) {
      newReceiptUrl = null;
      newReceiptHash = null;
      if (tx.receipt_url) {
        oldReceiptToDelete = tx.receipt_url;
      }
    }

    // 5. Update transaction fields (locked fields remain as tx value for subscription-linked)
    const updatedTitle = title !== undefined ? title : tx.title;
    const updatedSubtitle = subtitle !== undefined ? subtitle : tx.subtitle;
    const updatedAmount = tx.subscription_id != null ? tx.amount : (amount !== undefined ? parseFloat(amount) : tx.amount);
    const updatedType = tx.subscription_id != null ? tx.type : (type !== undefined ? type : tx.type);
    const updatedDate = tx.subscription_id != null ? tx.date : (date !== undefined ? date : tx.date);
    const updatedReceiptTime =
      receipt_time !== undefined
        ? normalizeTimeTo24h(receipt_time)
        : (tx.receipt_time ? String(tx.receipt_time).slice(0, 8) : (req.file ? getNowDateAndTime().time : null));

    // Tier 2 field-value check on exact same day (warning only, do not hard-block)
    let updateFuzzyWarning = null;
    if (newReceiptUrl && req.file) {
      const fieldMatches = await findDuplicateByFields(connection, userId, {
        type: updatedType,
        amount: updatedAmount,
        date: updatedDate,
        time: updatedReceiptTime,
        title: updatedTitle,
        excludeTransactionId: Number(transactionId),
      });
      if (fieldMatches.length > 0) {
        const first = fieldMatches[0];
        updateFuzzyWarning = `Possible duplicate: a similar transaction ("${first.title}" for $${Number(first.amount).toFixed(2)}) already exists on ${first.date}${first.time ? ` at ${first.time.slice(0, 5)}` : ''}.`;
      }
    }
    const updatedCategoryId = category_id !== undefined ? (category_id === '' || category_id === null ? null : category_id) : tx.category_id;
    const updatedPaymentMethod =
      payment_method !== undefined
        ? (payment_method ? String(payment_method).trim() : null)
        : (tx.payment_method || null);
    const updatedDescription = description !== undefined ? description : tx.description;
    const updatedIconName = icon_name !== undefined ? icon_name : tx.icon_name;
    const updatedIconBg = icon_bg_color !== undefined ? icon_bg_color : tx.icon_bg_color;

    await connection.query(
      `UPDATE transactions SET
        title = ?,
        subtitle = ?,
        amount = ?,
        type = ?,
        date = ?,
        receipt_time = ?,
        category_id = ?,
        payment_method = ?,
        description = ?,
        icon_name = ?,
        icon_bg_color = ?,
        receipt_url = ?,
        receipt_hash = ?,
        updated_at = NOW()
       WHERE id = ? AND user_id = ?`,
      [
        updatedTitle,
        updatedSubtitle,
        updatedAmount,
        updatedType,
        updatedDate,
        updatedReceiptTime,
        updatedCategoryId,
        updatedPaymentMethod,
        updatedDescription,
        updatedIconName,
        updatedIconBg,
        newReceiptUrl,
        newReceiptHash,
        transactionId,
        userId
      ]
    );

    // Fetch the updated row with category join
    const [updatedRows] = await connection.query(
      `SELECT t.*, c.name as category_name, c.icon_name as category_icon, c.color as category_color
       FROM transactions t
       LEFT JOIN categories c ON t.category_id = c.id
       WHERE t.id = ? AND t.user_id = ?`,
      [transactionId, userId]
    );

    await connection.commit();
    committed = true;

    // Delete old receipt file from disk after commit succeeds
    if (oldReceiptToDelete) {
      deleteFile(oldReceiptToDelete);
    }

    // Sync receipt record in `receipts` table (same flow as AI)
    const [rcptTblUpd] = await pool.query(
      "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receipts'"
    );
    if (rcptTblUpd.length > 0) {
      if (newReceiptUrl) {
        const matchedDup = req.file
          ? await findDuplicateByReceiptHash(pool, userId, newReceiptHash, Number(transactionId))
          : null;
        const expNormal = save_as_duplicate === 'false' || save_as_duplicate === false;
        const flagDup = Boolean(matchedDup) && !expNormal;
        const [existingRcpt] = await pool.query(
          'SELECT id FROM receipts WHERE transaction_id = ? AND user_id = ? LIMIT 1',
          [transactionId, userId]
        );
        if (existingRcpt.length > 0) {
          await pool.query(
            `UPDATE receipts SET
              folder_date = ?, file_url = ?, file_name = ?, file_hash = ?,
              merchant_name = ?, amount = ?, receipt_date = ?, type = ?,
              category_id = ?, payment_method = ?,
              status = IF(?, 'duplicate_flagged', status),
              duplicate_of_transaction_id = IF(?, ?, duplicate_of_transaction_id)
             WHERE id = ? AND user_id = ?`,
            [
              updatedDate,
              newReceiptUrl,
              req.file?.originalname || req.file?.filename || 'receipt',
              newReceiptHash,
              updatedTitle,
              updatedAmount,
              updatedDate,
              updatedType,
              updatedCategoryId,
              updatedPaymentMethod,
              req.file && flagDup ? 1 : 0,
              req.file && flagDup ? 1 : 0,
              matchedDup?.id || null,
              existingRcpt[0].id,
              userId,
            ]
          );
        } else {
          await pool.query(
            `INSERT INTO receipts (
              user_id, transaction_id, folder_date, file_url, file_name, file_hash,
              merchant_name, amount, receipt_date, type, category_id, payment_method,
              status, duplicate_of_transaction_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              userId,
              transactionId,
              updatedDate,
              newReceiptUrl,
              req.file?.originalname || req.file?.filename || 'receipt',
              newReceiptHash,
              updatedTitle,
              updatedAmount,
              updatedDate,
              updatedType,
              updatedCategoryId,
              updatedPaymentMethod,
              flagDup ? 'duplicate_flagged' : 'processed',
              flagDup ? matchedDup?.id || null : null,
            ]
          );
        }
      } else if (remove_receipt === 'true' || remove_receipt === true) {
        await pool.query('DELETE FROM receipts WHERE transaction_id = ? AND user_id = ?', [
          transactionId,
          userId,
        ]);
      }
    }

    const responseTx = formatTransactionRow(req, updatedRows[0]);
    return res.status(200).json({
      success: true,
      message: 'Transaction updated successfully',
      data: responseTx
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error updating transaction:', error);
    return res.status(500).json({ error: 'Failed to update transaction' });
  } finally {
    connection.release();
    if (!committed) {
      cleanupUploadedFiles(req);
    }
  }
};

/**
 * Delete transaction with Section 1.1 subscription guard
 */
exports.deleteTransaction = async (req, res) => {
  const transactionId = req.params.id;
  const userId = req.user.id;

  const connection = await pool.getConnection();
  await ensureTransactionPaymentMethodColumn();
  await ensureTransactionReceiptHashColumn();
  await ensureTransactionReceiptTimeColumn();

  try {
    await connection.beginTransaction();

    // 1. Ownership & existence check
    const [existing] = await connection.query(
      'SELECT * FROM transactions WHERE id = ? AND user_id = ?',
      [transactionId, userId]
    );

    if (existing.length === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'Transaction not found' });
    }

    const tx = existing[0];

    // 2. Locked-field guard for subscription-linked transactions (§1.1)
    if (tx.subscription_id != null) {
      await connection.rollback();
      return res.status(409).json({
        error: 'This transaction is linked to a subscription. To remove this payment and roll back the schedule, undo the payment from the subscription screen.'
      });
    }

    // 3. Delete transaction row
    await connection.query(
      'DELETE FROM transactions WHERE id = ? AND user_id = ?',
      [transactionId, userId]
    );

    await connection.commit();

    // 4. Delete file from disk after commit
    if (tx.receipt_url) {
      deleteFile(tx.receipt_url);
    }

    return res.status(200).json({
      success: true,
      message: 'Transaction deleted successfully'
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error deleting transaction:', error);
    return res.status(500).json({ error: 'Failed to delete transaction' });
  } finally {
    connection.release();
  }
};
