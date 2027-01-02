const { pool } = require('../config/db');
const {
  getRelativeKey,
  deleteFile,
  cleanupUploadedFiles,
  buildPublicUrl,
} = require('../services/storageService');
const { extractReceiptWithAI } = require('../services/receiptAiService');
const {
  computeFileHash,
  getNowDateAndTime,
  normalizeTimeTo24h,
  findDuplicateByReceiptHash,
  findDuplicateByFields,
} = require('../services/duplicateService');

let receiptsTableInitialized = false;
const backfilledUsers = new Set();

/**
 * Ensures the `receipts` table exists and backfills any legacy `transactions.receipt_url`
 * rows for the user so historical receipts appear in date-wise folders.
 */
async function ensureReceiptsTableAndBackfill(userId) {
  if (!receiptsTableInitialized) {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS receipts (
        id INT NOT NULL AUTO_INCREMENT,
        user_id INT NOT NULL,
        transaction_id INT DEFAULT NULL,
        folder_date DATE NOT NULL,
        file_url VARCHAR(255) NOT NULL,
        file_name VARCHAR(255) DEFAULT NULL,
        file_hash CHAR(64) DEFAULT NULL,
        merchant_name VARCHAR(255) NOT NULL DEFAULT 'Receipt',
        amount DECIMAL(10,2) NOT NULL DEFAULT 0.00,
        receipt_date DATE DEFAULT NULL,
        receipt_time TIME DEFAULT NULL,
        type ENUM('expense','income') NOT NULL DEFAULT 'expense',
        category_id INT DEFAULT NULL,
        payment_method VARCHAR(100) DEFAULT NULL,
        tax_amount DECIMAL(10,2) DEFAULT NULL,
        ai_raw_json JSON DEFAULT NULL,
        status ENUM('pending_review','processed','duplicate_flagged','failed') NOT NULL DEFAULT 'processed',
        duplicate_of_transaction_id INT DEFAULT NULL,
        created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_receipts_user_folder (user_id, folder_date),
        KEY idx_receipts_user_hash (user_id, file_hash),
        KEY idx_receipts_transaction (transaction_id),
        CONSTRAINT fk_receipts_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
        CONSTRAINT fk_receipts_tx FOREIGN KEY (transaction_id) REFERENCES transactions (id) ON DELETE SET NULL,
        CONSTRAINT fk_receipts_cat FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    `);
    const [rcptTimeCols] = await pool.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'receipts' AND COLUMN_NAME = 'receipt_time'"
    );
    if (rcptTimeCols.length === 0) {
      await pool.query(
        'ALTER TABLE receipts ADD COLUMN receipt_time TIME DEFAULT NULL AFTER receipt_date'
      );
    }
    receiptsTableInitialized = true;
  }

  if (userId && !backfilledUsers.has(userId)) {
    await pool.query(
      `INSERT INTO receipts (
        user_id, transaction_id, folder_date, file_url, file_name,
        merchant_name, amount, receipt_date, type, category_id, status
      )
      SELECT
        t.user_id, t.id, t.date, t.receipt_url, SUBSTRING_INDEX(t.receipt_url, '/', -1),
        t.title, t.amount, t.date, t.type, t.category_id, 'processed'
      FROM transactions t
      WHERE t.user_id = ?
        AND t.receipt_url IS NOT NULL
        AND t.receipt_url != ''
        AND NOT EXISTS (
          SELECT 1 FROM receipts r WHERE r.transaction_id = t.id
        )`,
      [userId]
    );
    backfilledUsers.add(userId);
  }
}

function formatReceiptRow(req, row) {
  if (!row) return null;
  let parsedAi = {};
  if (row.ai_raw_json) {
    try {
      parsedAi = typeof row.ai_raw_json === 'string' ? JSON.parse(row.ai_raw_json) : row.ai_raw_json;
    } catch {
      parsedAi = {};
    }
  }
  const fileUrl = buildPublicUrl(req, row.file_url);
  const folderDate =
    row.folder_date instanceof Date
      ? row.folder_date.toISOString().slice(0, 10)
      : String(row.folder_date || '').slice(0, 10);
  const receiptDate =
    row.receipt_date instanceof Date
      ? row.receipt_date.toISOString().slice(0, 10)
      : row.receipt_date
      ? String(row.receipt_date).slice(0, 10)
      : folderDate;

  return {
    id: row.id,
    userId: row.user_id,
    transactionId: row.transaction_id,
    folderDate,
    receiptDate,
    receiptTime: row.receipt_time ? String(row.receipt_time).slice(0, 8) : null,
    fileUrl,
    fileName: row.file_name || 'receipt',
    isPdf: String(row.file_url || '').toLowerCase().endsWith('.pdf'),
    merchantName: row.merchant_name,
    amount: Number(row.amount || 0),
    type: row.type || 'expense',
    categoryId: row.category_id,
    categoryName: row.category_name || parsedAi?.suggestedNewCategory?.name || 'Uncategorized',
    categoryColor: row.category_color || '#159A1D',
    paymentMethod: row.payment_method || null,
    taxAmount: row.tax_amount !== null && row.tax_amount !== undefined ? Number(row.tax_amount) : null,
    lineItems: Array.isArray(parsedAi?.lineItems) ? parsedAi.lineItems : [],
    notes: parsedAi?.notes || null,
    status: row.status,
    duplicateOfTransactionId: row.duplicate_of_transaction_id,
    createdAt: row.created_at,
  };
}

/**
 * POST /api/receipts/scan
 * Uploads a receipt, runs AI extraction, checks for duplicates, and stores a pending_review record.
 */
exports.scanReceipt = async (req, res) => {
  const userId = req.user.id;

  if (!req.file) {
    return res.status(400).json({ error: 'Please select or capture a receipt image/PDF.' });
  }

  try {
    await ensureReceiptsTableAndBackfill(userId);

    const relativeUrl = getRelativeKey(req, req.file, 'receipts');
    const fileHash = computeFileHash(req.file.path);

    // Tier 1: Exact file hash match in saved receipts or manually uploaded transactions (before AI call)
    const matchedTransactionsMap = new Map();
    const addMatchedTx = (tx) => {
      if (!tx || !tx.id || matchedTransactionsMap.has(tx.id)) return;
      matchedTransactionsMap.set(tx.id, {
        id: tx.id,
        title: tx.title,
        amount: Number(tx.amount || 0),
        date:
          tx.date instanceof Date
            ? tx.date.toISOString().slice(0, 10)
            : String(tx.date || '').slice(0, 10),
        type: tx.type || 'expense',
      });
    };

    if (fileHash) {
      const [hashMatches] = await pool.query(
        `SELECT r.id, r.transaction_id, r.merchant_name, r.amount, r.folder_date
         FROM receipts r
         WHERE r.user_id = ? AND r.file_hash = ? AND r.status IN ('processed', 'duplicate_flagged')
         ORDER BY r.id DESC
         LIMIT 5`,
        [userId, fileHash]
      );

      const txIdsFromReceipts = hashMatches.map((h) => h.transaction_id).filter(Boolean);
      if (txIdsFromReceipts.length > 0) {
        const [txRows] = await pool.query(
          'SELECT id, title, amount, date, type FROM transactions WHERE id IN (?) AND user_id = ?',
          [txIdsFromReceipts, userId]
        );
        txRows.forEach(addMatchedTx);
      }

      const [txHashCols] = await pool.query(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME = 'receipt_hash'"
      );
      if (txHashCols.length > 0) {
        const [txHashMatches] = await pool.query(
          'SELECT id, title, amount, date, type FROM transactions WHERE user_id = ? AND receipt_hash = ? ORDER BY id DESC LIMIT 5',
          [userId, fileHash]
        );
        txHashMatches.forEach(addMatchedTx);
      }

      if (hashMatches.length > 0 || matchedTransactionsMap.size > 0) {
        const matchedTransactions = Array.from(matchedTransactionsMap.values());
        deleteFile(relativeUrl);
        return res.status(409).json({
          error: 'This is a duplicate receipt and is already stored.',
          isDuplicate: true,
          matchedTransaction: matchedTransactions[0] || null,
          matchedTransactions,
        });
      }
    }

    const [categories] = await pool.query(
      'SELECT id, name, type, color, icon_name FROM categories WHERE user_id = ? ORDER BY name ASC',
      [userId]
    );

    const extracted = await extractReceiptWithAI({
      filePath: req.file.path,
      mimeType: req.file.mimetype,
      categories,
    });

    if (extracted.isReceipt === false) {
      deleteFile(relativeUrl);
      return res.status(422).json({
        error:
          extracted.rejectionReason ||
          'This file does not appear to be a receipt, invoice, or payment document.',
        isInvalidReceipt: true,
      });
    }

    // Tier 2: Shared field-value check on exact same day (fuzzy match -> show warning, don't hard-block)
    let matchedTransaction = null;
    let matchedTransactions = [];
    let isDuplicate = false;
    let duplicateReason = null;

    if (extracted.amount > 0) {
      const matchedList = await findDuplicateByFields(pool, userId, {
        type: extracted.type,
        amount: extracted.amount,
        date: extracted.receiptDate,
        time: extracted.receiptTime,
        title: extracted.merchantName,
      });

      if (matchedList.length > 0) {
        const first = matchedList[0];
        matchedTransaction = first;
        matchedTransactions = matchedList;
        duplicateReason = `Possible duplicate: a similar transaction ("${first.title}" for $${Number(first.amount).toFixed(2)}) already exists on ${first.date}${first.time ? ` at ${first.time.slice(0, 5)}` : ''}. Please verify before saving.`;
      }
    }

    const aiPayload = {
      lineItems: extracted.lineItems,
      notes: extracted.notes,
      suggestedNewCategory: extracted.suggestedNewCategory,
      confidence: extracted.confidence,
    };

    const [insertRes] = await pool.query(
      `INSERT INTO receipts (
        user_id, folder_date, file_url, file_name, file_hash,
        merchant_name, amount, receipt_date, receipt_time, type, category_id,
        payment_method, tax_amount, ai_raw_json, status, duplicate_of_transaction_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userId,
        extracted.receiptDate,
        relativeUrl,
        req.file.originalname || req.file.filename,
        fileHash,
        extracted.merchantName,
        extracted.amount,
        extracted.receiptDate,
        extracted.receiptTime || getNowDateAndTime().time,
        extracted.type,
        extracted.matchedCategoryId,
        extracted.paymentMethod,
        extracted.taxAmount,
        JSON.stringify(aiPayload),
        isDuplicate ? 'duplicate_flagged' : 'pending_review',
        isDuplicate ? (matchedTransaction?.id || null) : null,
      ]
    );

    const [rows] = await pool.query(
      `SELECT r.*, c.name AS category_name, c.color AS category_color
       FROM receipts r
       LEFT JOIN categories c ON r.category_id = c.id
       WHERE r.id = ? LIMIT 1`,
      [insertRes.insertId]
    );

    res.status(200).json({
      receipt: formatReceiptRow(req, rows[0]),
      extracted: {
        merchantName: extracted.merchantName,
        amount: extracted.amount,
        receiptDate: extracted.receiptDate,
        receiptTime: extracted.receiptTime || getNowDateAndTime().time,
        type: extracted.type,
        matchedCategoryId: extracted.matchedCategoryId,
        suggestedNewCategory: extracted.suggestedNewCategory,
        paymentMethod: extracted.paymentMethod,
        taxAmount: extracted.taxAmount,
        lineItems: extracted.lineItems,
        notes: extracted.notes,
        confidence: extracted.confidence,
      },
      isDuplicate,
      duplicateReason,
      matchedTransaction,
      matchedTransactions,
    });
  } catch (error) {
    cleanupUploadedFiles(req);
    console.error('[Receipts] scanReceipt error:', error);
    const status = error.statusCode || 500;
    res.status(status).json({
      error: error.message || 'Failed to scan receipt with AI.',
    });
  }
};

/**
 * POST /api/receipts/:id/confirm
 * Confirms AI-extracted details, optionally creates a suggested new category,
 * creates the actual transaction, and marks the receipt processed.
 */
exports.confirmReceipt = async (req, res) => {
  const userId = req.user.id;
  const receiptId = req.params.id;
  const {
    merchantName,
    amount,
    receiptDate,
    receiptTime,
    type = 'expense',
    categoryId,
    createCategory = false,
    newCategoryName,
    newCategoryColor = '#159A1D',
    paymentMethod,
    notes,
  } = req.body;

  const [txCols] = await pool.query(
    "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME IN ('payment_method', 'receipt_hash', 'receipt_time')"
  );
  const existingColNames = new Set(txCols.map((c) => c.COLUMN_NAME));
  if (!existingColNames.has('payment_method')) {
    await pool.query(
      'ALTER TABLE transactions ADD COLUMN payment_method VARCHAR(100) DEFAULT NULL AFTER icon_bg_color'
    );
  }
  if (!existingColNames.has('receipt_hash')) {
    await pool.query(
      'ALTER TABLE transactions ADD COLUMN receipt_hash CHAR(64) DEFAULT NULL AFTER receipt_url'
    );
  }
  if (!existingColNames.has('receipt_time')) {
    await pool.query(
      'ALTER TABLE transactions ADD COLUMN receipt_time TIME DEFAULT NULL AFTER date'
    );
  }

  const conn = await pool.getConnection();
  try {
    await ensureReceiptsTableAndBackfill(userId);
    await conn.beginTransaction();

    const [receiptRows] = await conn.query(
      'SELECT * FROM receipts WHERE id = ? AND user_id = ? LIMIT 1',
      [receiptId, userId]
    );
    if (receiptRows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Receipt not found.' });
    }
    const receipt = receiptRows[0];
    if (receipt.duplicate_of_transaction_id || receipt.status === 'duplicate_flagged') {
      await conn.rollback();
      return res.status(409).json({ error: 'Duplicate receipts cannot be saved.' });
    }

    const txType = type === 'income' ? 'income' : 'expense';
    const txAmount = Number(amount);
    if (!Number.isFinite(txAmount) || txAmount <= 0) {
      await conn.rollback();
      return res.status(400).json({ error: 'Amount must be greater than 0.' });
    }
    const txTitle = String(merchantName || receipt.merchant_name || 'Receipt').trim().slice(0, 255);
    const { date: nowDate, time: nowTime } = getNowDateAndTime();
    const txDate = /^\d{4}-\d{2}-\d{2}$/.test(String(receiptDate || ''))
      ? String(receiptDate)
      : nowDate;
    const txTime =
      normalizeTimeTo24h(receiptTime) ||
      normalizeTimeTo24h(receipt.receipt_time) ||
      nowTime;

    let finalCategoryId = categoryId ? Number(categoryId) : null;
    let createdCategory = null;

    if (createCategory && newCategoryName && String(newCategoryName).trim()) {
      const catName = String(newCategoryName).trim().slice(0, 100);
      const [existingCat] = await conn.query(
        'SELECT id, name, type, color FROM categories WHERE user_id = ? AND LOWER(name) = LOWER(?) LIMIT 1',
        [userId, catName]
      );
      if (existingCat.length > 0) {
        finalCategoryId = existingCat[0].id;
      } else {
        const safeColor = /^#[0-9A-Fa-f]{6}$/.test(String(newCategoryColor || ''))
          ? String(newCategoryColor)
          : '#159A1D';
        const [catRes] = await conn.query(
          'INSERT INTO categories (user_id, name, type, icon_name, color) VALUES (?, ?, ?, ?, ?)',
          [userId, catName, txType, 'receipt-outline', safeColor]
        );
        finalCategoryId = catRes.insertId;
        createdCategory = { id: finalCategoryId, name: catName, type: txType, color: safeColor };
      }
    } else if (finalCategoryId) {
      const [catCheck] = await conn.query(
        'SELECT id FROM categories WHERE id = ? AND user_id = ? LIMIT 1',
        [finalCategoryId, userId]
      );
      if (catCheck.length === 0) {
        finalCategoryId = null;
      }
    }

    const finalPaymentMethod = paymentMethod
      ? String(paymentMethod).trim()
      : (receipt.payment_method || null);
    const description = notes ? String(notes).trim() : null;

    const [txRes] = await conn.query(
      `INSERT INTO transactions (user_id, title, amount, type, date, receipt_time, category_id, payment_method, description, receipt_url, receipt_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, txTitle, txAmount, txType, txDate, txTime, finalCategoryId, finalPaymentMethod, description, receipt.file_url, receipt.file_hash || null]
    );

    const savedStatus = receipt.duplicate_of_transaction_id ? 'duplicate_flagged' : 'processed';

    await conn.query(
      `UPDATE receipts
       SET transaction_id = ?, folder_date = ?, merchant_name = ?, amount = ?,
           receipt_date = ?, receipt_time = ?, type = ?, category_id = ?, payment_method = ?, status = ?
       WHERE id = ? AND user_id = ?`,
      [
        txRes.insertId,
        txDate,
        txTitle,
        txAmount,
        txDate,
        txTime,
        txType,
        finalCategoryId,
        paymentMethod || receipt.payment_method || null,
        savedStatus,
        receiptId,
        userId,
      ]
    );

    await conn.commit();

    const [updatedRows] = await pool.query(
      `SELECT r.*, c.name AS category_name, c.color AS category_color
       FROM receipts r
       LEFT JOIN categories c ON r.category_id = c.id
       WHERE r.id = ? LIMIT 1`,
      [receiptId]
    );

    res.status(201).json({
      message: 'Receipt confirmed and transaction created.',
      receipt: formatReceiptRow(req, updatedRows[0]),
      transactionId: txRes.insertId,
      createdCategory,
    });
  } catch (error) {
    await conn.rollback();
    console.error('[Receipts] confirmReceipt error:', error);
    res.status(500).json({ error: 'Failed to confirm receipt and create transaction.' });
  } finally {
    conn.release();
  }
};

/**
 * GET /api/receipts/overview
 * Lightweight overview: SQL-aggregated stats, latest 5 receipts, and duplicate-flagged items.
 */
exports.getReceiptsOverview = async (req, res) => {
  const userId = req.user.id;
  try {
    await ensureReceiptsTableAndBackfill(userId);

    const nowMonthStart = `${new Date().toISOString().slice(0, 7)}-01`;

    const [[statsRow]] = await pool.query(
      `SELECT
         COALESCE(SUM(CASE WHEN type = 'expense' AND folder_date >= ? THEN amount ELSE 0 END), 0) AS monthlyTotal,
         COUNT(*) AS totalCount,
         COUNT(DISTINCT folder_date) AS folderCount,
         COALESCE(SUM(CASE WHEN status = 'duplicate_flagged' OR duplicate_of_transaction_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS duplicateCount
       FROM receipts
       WHERE user_id = ? AND status IN ('processed', 'duplicate_flagged')`,
      [nowMonthStart, userId]
    );

    const [recentRows] = await pool.query(
      `SELECT r.*, c.name AS category_name, c.color AS category_color
       FROM receipts r
       LEFT JOIN categories c ON r.category_id = c.id
       WHERE r.user_id = ? AND r.status IN ('processed', 'duplicate_flagged')
       ORDER BY r.folder_date DESC, r.created_at DESC
       LIMIT 5`,
      [userId]
    );

    const [duplicateRows] = await pool.query(
      `SELECT r.*, c.name AS category_name, c.color AS category_color
       FROM receipts r
       LEFT JOIN categories c ON r.category_id = c.id
       WHERE r.user_id = ?
         AND (r.status = 'duplicate_flagged' OR r.duplicate_of_transaction_id IS NOT NULL)
         AND r.status IN ('processed', 'duplicate_flagged')
       ORDER BY r.folder_date DESC, r.created_at DESC
       LIMIT 20`,
      [userId]
    );

    res.status(200).json({
      stats: {
        monthlyTotal: Number(Number(statsRow?.monthlyTotal || 0).toFixed(2)),
        totalCount: Number(statsRow?.totalCount || 0),
        folderCount: Number(statsRow?.folderCount || 0),
        duplicateCount: Number(statsRow?.duplicateCount || 0),
      },
      recent: recentRows.map((row) => formatReceiptRow(req, row)),
      duplicates: duplicateRows.map((row) => formatReceiptRow(req, row)),
    });
  } catch (error) {
    console.error('[Receipts] getReceiptsOverview error:', error);
    res.status(500).json({ error: 'Failed to load receipts.' });
  }
};

/**
 * GET /api/receipts/folders?page=1&limit=24&search=&datePreset=all|today|7d|30d|custom&date=YYYY-MM-DD
 * Returns paginated date-wise receipt folders.
 */
exports.getReceiptFolders = async (req, res) => {
  const userId = req.user.id;
  try {
    await ensureReceiptsTableAndBackfill(userId);

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 24));
    const offset = (page - 1) * limit;
    const search = String(req.query.search || '').trim().toLowerCase();
    const datePreset = String(req.query.datePreset || 'all');
    const customDate = String(req.query.date || '').trim();

    let whereSql = `WHERE user_id = ? AND status IN ('processed', 'duplicate_flagged')`;
    const params = [userId];

    if (datePreset === 'today') {
      whereSql += ' AND folder_date = CURDATE()';
    } else if (datePreset === '7d') {
      whereSql += ' AND folder_date >= DATE_SUB(CURDATE(), INTERVAL 7 DAY)';
    } else if (datePreset === '30d') {
      whereSql += ' AND folder_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)';
    } else if (datePreset === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(customDate)) {
      whereSql += ' AND folder_date = ?';
      params.push(customDate);
    }

    if (search) {
      whereSql += ' AND (LOWER(merchant_name) LIKE ? OR LOWER(file_name) LIKE ?)';
      const like = `%${search}%`;
      params.push(like, like);
    }

    const [[countRow]] = await pool.query(
      `SELECT COUNT(DISTINCT folder_date) AS totalItems FROM receipts ${whereSql}`,
      params
    );
    const totalItems = Number(countRow?.totalItems || 0);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));

    const [folderRows] = await pool.query(
      `SELECT
         folder_date AS date,
         COUNT(*) AS count,
         COALESCE(SUM(amount), 0) AS total
       FROM receipts
       ${whereSql}
       GROUP BY folder_date
       ORDER BY folder_date DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const data = folderRows.map((f) => ({
      date:
        f.date instanceof Date
          ? f.date.toISOString().slice(0, 10)
          : String(f.date || '').slice(0, 10),
      count: Number(f.count || 0),
      total: Number(Number(f.total || 0).toFixed(2)),
    }));

    res.status(200).json({
      data,
      pagination: {
        currentPage: page,
        totalPages,
        totalItems,
        itemsPerPage: limit,
        hasNextPage: page < totalPages,
      },
    });
  } catch (error) {
    console.error('[Receipts] getReceiptFolders error:', error);
    res.status(500).json({ error: 'Failed to load receipt folders.' });
  }
};

/**
 * GET /api/receipts/folders/:date?page=1&limit=20&search=
 * Returns paginated receipts inside a specific YYYY-MM-DD date folder.
 */
exports.getFolderReceipts = async (req, res) => {
  const userId = req.user.id;
  const folderDate = String(req.params.date || '').trim();

  if (!/^\d{4}-\d{2}-\d{2}$/.test(folderDate)) {
    return res.status(400).json({ error: 'Invalid folder date format (expected YYYY-MM-DD).' });
  }

  try {
    await ensureReceiptsTableAndBackfill(userId);

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const offset = (page - 1) * limit;
    const search = String(req.query.search || '').trim().toLowerCase();

    let whereSql = `WHERE r.user_id = ? AND r.folder_date = ? AND r.status IN ('processed', 'duplicate_flagged')`;
    const params = [userId, folderDate];

    if (search) {
      whereSql += ' AND (LOWER(r.merchant_name) LIKE ? OR LOWER(r.file_name) LIKE ?)';
      const like = `%${search}%`;
      params.push(like, like);
    }

    const [[countRow]] = await pool.query(
      `SELECT COUNT(*) AS totalItems FROM receipts r ${whereSql}`,
      params
    );
    const totalItems = Number(countRow?.totalItems || 0);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));

    const [rows] = await pool.query(
      `SELECT r.*, c.name AS category_name, c.color AS category_color
       FROM receipts r
       LEFT JOIN categories c ON r.category_id = c.id
       ${whereSql}
       ORDER BY r.created_at DESC, r.id DESC
       LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    res.status(200).json({
      date: folderDate,
      data: rows.map((row) => formatReceiptRow(req, row)),
      pagination: {
        currentPage: page,
        totalPages,
        totalItems,
        itemsPerPage: limit,
        hasNextPage: page < totalPages,
      },
    });
  } catch (error) {
    console.error('[Receipts] getFolderReceipts error:', error);
    res.status(500).json({ error: 'Failed to load folder receipts.' });
  }
};

/**
 * DELETE /api/receipts/:id
 * Deletes a single receipt record and its file from disk (keeps transaction intact, clears receipt_url).
 */
exports.deleteReceipt = async (req, res) => {
  const userId = req.user.id;
  const receiptId = req.params.id;
  const deleteTransaction =
    req.query.deleteTransaction === 'true' || req.body?.deleteTransaction === true;
  try {
    await ensureReceiptsTableAndBackfill(userId);
    const [rows] = await pool.query(
      'SELECT id, file_url, transaction_id FROM receipts WHERE id = ? AND user_id = ? LIMIT 1',
      [receiptId, userId]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Receipt not found.' });
    }
    const receipt = rows[0];

    await pool.query('DELETE FROM receipts WHERE id = ? AND user_id = ?', [receiptId, userId]);
    if (receipt.transaction_id) {
      if (deleteTransaction) {
        await pool.query('DELETE FROM transactions WHERE id = ? AND user_id = ?', [
          receipt.transaction_id,
          userId,
        ]);
      } else {
        await pool.query(
          'UPDATE transactions SET receipt_url = NULL WHERE id = ? AND user_id = ? AND receipt_url = ?',
          [receipt.transaction_id, userId, receipt.file_url]
        );
      }
    }
    if (receipt.file_url) {
      deleteFile(receipt.file_url);
    }

    res.status(200).json({
      message: deleteTransaction
        ? 'Receipt and associated transaction deleted successfully.'
        : 'Receipt deleted successfully.',
    });
  } catch (error) {
    console.error('[Receipts] deleteReceipt error:', error);
    res.status(500).json({ error: 'Failed to delete receipt.' });
  }
};

/**
 * DELETE /api/receipts/folders/:date
 * Deletes all receipts in a date folder and removes their files from disk (keeps financial transactions intact).
 */
exports.deleteFolder = async (req, res) => {
  const userId = req.user.id;
  const folderDate = req.params.date;
  const deleteTransaction =
    req.query.deleteTransaction === 'true' || req.body?.deleteTransaction === true;

  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(folderDate || ''))) {
    return res.status(400).json({ error: 'Invalid folder date format (expected YYYY-MM-DD).' });
  }

  try {
    await ensureReceiptsTableAndBackfill(userId);
    const [rows] = await pool.query(
      'SELECT id, file_url, transaction_id FROM receipts WHERE user_id = ? AND folder_date = ?',
      [userId, folderDate]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Folder not found or already empty.' });
    }

    await pool.query('DELETE FROM receipts WHERE user_id = ? AND folder_date = ?', [
      userId,
      folderDate,
    ]);

    const txIds = rows.map((r) => r.transaction_id).filter(Boolean);
    if (txIds.length > 0) {
      if (deleteTransaction) {
        await pool.query('DELETE FROM transactions WHERE user_id = ? AND id IN (?)', [
          userId,
          txIds,
        ]);
      } else {
        await pool.query(
          'UPDATE transactions SET receipt_url = NULL WHERE user_id = ? AND id IN (?)',
          [userId, txIds]
        );
      }
    }

    for (const row of rows) {
      if (row.file_url) {
        deleteFile(row.file_url);
      }
    }

    res.status(200).json({
      message: `Deleted ${rows.length} receipt(s) from folder ${folderDate}.`,
      deletedCount: rows.length,
    });
  } catch (error) {
    console.error('[Receipts] deleteFolder error:', error);
    res.status(500).json({ error: 'Failed to delete receipt folder.' });
  }
};
