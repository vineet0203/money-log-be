const fs = require('fs');
const crypto = require('crypto');
const { pool } = require('../config/db');
const {
  getRelativeKey,
  deleteFile,
  cleanupUploadedFiles,
  buildPublicUrl,
} = require('../services/storageService');
const { extractReceiptWithAI } = require('../services/receiptAiService');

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

function computeFileHash(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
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

    const [categories] = await pool.query(
      'SELECT id, name, type, color, icon_name FROM categories WHERE user_id = ? ORDER BY name ASC',
      [userId]
    );

    const extracted = await extractReceiptWithAI({
      filePath: req.file.path,
      mimeType: req.file.mimetype,
      categories,
    });

    // 2-tier duplicate detection
    let isDuplicate = false;
    let duplicateReason = null;
    let matchedTransaction = null;

    // Tier 1: Exact file hash match in saved receipts or manually uploaded transactions
    const [hashMatches] = await pool.query(
      `SELECT r.id, r.transaction_id, r.merchant_name, r.amount, r.folder_date
       FROM receipts r
       WHERE r.user_id = ? AND r.file_hash = ? AND r.status IN ('processed', 'duplicate_flagged')
       LIMIT 1`,
      [userId, fileHash]
    );

    if (hashMatches.length > 0) {
      isDuplicate = true;
      duplicateReason = 'This exact receipt file has already been uploaded and saved.';
      if (hashMatches[0].transaction_id) {
        const [txRows] = await pool.query(
          'SELECT id, title, amount, date, type FROM transactions WHERE id = ? AND user_id = ? LIMIT 1',
          [hashMatches[0].transaction_id, userId]
        );
        matchedTransaction = txRows[0] || null;
      }
    }

    if (!isDuplicate && fileHash) {
      const [txHashCols] = await pool.query(
        "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME = 'receipt_hash'"
      );
      if (txHashCols.length > 0) {
        const [txHashMatches] = await pool.query(
          'SELECT id, title, amount, date, type FROM transactions WHERE user_id = ? AND receipt_hash = ? LIMIT 1',
          [userId, fileHash]
        );
        if (txHashMatches.length > 0) {
          isDuplicate = true;
          duplicateReason = `This exact receipt file was already uploaded manually ("${txHashMatches[0].title}").`;
          matchedTransaction = {
            ...txHashMatches[0],
            amount: Number(txHashMatches[0].amount),
            date:
              txHashMatches[0].date instanceof Date
                ? txHashMatches[0].date.toISOString().slice(0, 10)
                : String(txHashMatches[0].date).slice(0, 10),
          };
        }
      }
    }

    // Tier 2: Matching transaction (same amount +-0.01, date +-2 days, and similar merchant/title)
    if (!isDuplicate && extracted.amount > 0) {
      const [txCandidates] = await pool.query(
        `SELECT id, title, amount, date, type, receipt_url
         FROM transactions
         WHERE user_id = ?
           AND type = ?
           AND ABS(amount - ?) <= 0.01
           AND ABS(DATEDIFF(date, ?)) <= 2
         ORDER BY ABS(DATEDIFF(date, ?)) ASC
         LIMIT 5`,
        [userId, extracted.type, extracted.amount, extracted.receiptDate, extracted.receiptDate]
      );

      const normMerchant = extracted.merchantName.toLowerCase().replace(/[^a-z0-9]/g, '');
      const matched = txCandidates.find((tx) => {
        const normTitle = String(tx.title || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!normMerchant || !normTitle) return false;
        return (
          normTitle.includes(normMerchant) ||
          normMerchant.includes(normTitle) ||
          normTitle.slice(0, 4) === normMerchant.slice(0, 4)
        );
      });

      if (matched) {
        isDuplicate = true;
        duplicateReason = `A similar transaction ("${matched.title}" for $${Number(matched.amount).toFixed(2)}) already exists around this date.`;
        matchedTransaction = {
          ...matched,
          amount: Number(matched.amount),
          date:
            matched.date instanceof Date
              ? matched.date.toISOString().slice(0, 10)
              : String(matched.date).slice(0, 10),
        };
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
        merchant_name, amount, receipt_date, type, category_id,
        payment_method, tax_amount, ai_raw_json, status, duplicate_of_transaction_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userId,
        extracted.receiptDate,
        relativeUrl,
        req.file.originalname || req.file.filename,
        fileHash,
        extracted.merchantName,
        extracted.amount,
        extracted.receiptDate,
        extracted.type,
        extracted.matchedCategoryId,
        extracted.paymentMethod,
        extracted.taxAmount,
        JSON.stringify(aiPayload),
        isDuplicate ? 'duplicate_flagged' : 'pending_review',
        matchedTransaction?.id || null,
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
    type = 'expense',
    categoryId,
    createCategory = false,
    newCategoryName,
    newCategoryColor = '#159A1D',
    paymentMethod,
    notes,
  } = req.body;

  const [txCols] = await pool.query(
    "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'transactions' AND COLUMN_NAME IN ('payment_method', 'receipt_hash')"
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

    const txType = type === 'income' ? 'income' : 'expense';
    const txAmount = Number(amount);
    if (!Number.isFinite(txAmount) || txAmount <= 0) {
      await conn.rollback();
      return res.status(400).json({ error: 'Amount must be greater than 0.' });
    }
    const txTitle = String(merchantName || receipt.merchant_name || 'Receipt').trim().slice(0, 255);
    const txDate = /^\d{4}-\d{2}-\d{2}$/.test(String(receiptDate || ''))
      ? String(receiptDate)
      : new Date().toISOString().slice(0, 10);

    let finalCategoryId = categoryId ? Number(categoryId) : null;
    let createdCategory = null;

    if (createCategory && newCategoryName && String(newCategoryName).trim()) {
      const catName = String(newCategoryName).trim().slice(0, 100);
      const [existingCat] = await conn.query(
        'SELECT id, name, type, color FROM categories WHERE user_id = ? AND LOWER(name) = LOWER(?) AND type = ? LIMIT 1',
        [userId, catName, txType]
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
      `INSERT INTO transactions (user_id, title, amount, type, date, category_id, payment_method, description, receipt_url, receipt_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [userId, txTitle, txAmount, txType, txDate, finalCategoryId, finalPaymentMethod, description, receipt.file_url, receipt.file_hash || null]
    );

    const savedStatus = receipt.duplicate_of_transaction_id ? 'duplicate_flagged' : 'processed';

    await conn.query(
      `UPDATE receipts
       SET transaction_id = ?, folder_date = ?, merchant_name = ?, amount = ?,
           receipt_date = ?, type = ?, category_id = ?, payment_method = ?, status = ?
       WHERE id = ? AND user_id = ?`,
      [
        txRes.insertId,
        txDate,
        txTitle,
        txAmount,
        txDate,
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
 * Returns monthly stats, latest 5 processed receipts, and date-wise folders.
 */
exports.getReceiptsOverview = async (req, res) => {
  const userId = req.user.id;
  try {
    await ensureReceiptsTableAndBackfill(userId);

    const [rows] = await pool.query(
      `SELECT r.*, c.name AS category_name, c.color AS category_color
       FROM receipts r
       LEFT JOIN categories c ON r.category_id = c.id
       WHERE r.user_id = ? AND r.status IN ('processed', 'duplicate_flagged')
       ORDER BY r.folder_date DESC, r.created_at DESC`,
      [userId]
    );

    const formatted = rows.map((row) => formatReceiptRow(req, row));

    const nowMonth = new Date().toISOString().slice(0, 7);
    const monthlyTotal = formatted.reduce((sum, r) => {
      if (r.type === 'expense' && r.folderDate.startsWith(nowMonth)) {
        return sum + r.amount;
      }
      return sum;
    }, 0);

    const folderMap = new Map();
    for (const item of formatted) {
      if (!folderMap.has(item.folderDate)) {
        folderMap.set(item.folderDate, {
          date: item.folderDate,
          count: 0,
          total: 0,
          items: [],
        });
      }
      const f = folderMap.get(item.folderDate);
      f.count += 1;
      f.total += item.amount;
      f.items.push(item);
    }

    const folders = Array.from(folderMap.values()).sort((a, b) => b.date.localeCompare(a.date));
    const duplicates = formatted.filter(
      (r) => r.status === 'duplicate_flagged' || Boolean(r.duplicateOfTransactionId)
    );

    res.status(200).json({
      stats: {
        monthlyTotal: Number(monthlyTotal.toFixed(2)),
        totalCount: formatted.length,
        folderCount: folders.length,
        duplicateCount: duplicates.length,
      },
      recent: formatted.slice(0, 5),
      duplicates,
      folders,
    });
  } catch (error) {
    console.error('[Receipts] getReceiptsOverview error:', error);
    res.status(500).json({ error: 'Failed to load receipts.' });
  }
};

/**
 * DELETE /api/receipts/:id
 * Deletes a single receipt record and its file from disk (keeps transaction intact, clears receipt_url).
 */
exports.deleteReceipt = async (req, res) => {
  const userId = req.user.id;
  const receiptId = req.params.id;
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
      await pool.query(
        'UPDATE transactions SET receipt_url = NULL WHERE id = ? AND user_id = ? AND receipt_url = ?',
        [receipt.transaction_id, userId, receipt.file_url]
      );
    }
    if (receipt.file_url) {
      deleteFile(receipt.file_url);
    }

    res.status(200).json({ message: 'Receipt deleted successfully.' });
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
      await pool.query(
        'UPDATE transactions SET receipt_url = NULL WHERE user_id = ? AND id IN (?)',
        [userId, txIds]
      );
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
