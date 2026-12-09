const { pool } = require('../config/db');
const { getRelativeKey, buildPublicUrl, cleanupUploadedFiles } = require('../services/storageService');
const { MAX_DECIMAL_10_2, normalizeCalendarDate } = require('../validations/commonValidation');

let hasCheckedBillerDueDateColumn = false;
async function ensureBillerDueDateColumn() {
  if (hasCheckedBillerDueDateColumn) return;
  try {
    const [cols] = await pool.query(
      "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'billers' AND COLUMN_NAME = 'due_date'"
    );
    if (cols.length === 0) {
      await pool.query('ALTER TABLE billers ADD COLUMN due_date DATE DEFAULT NULL AFTER email');
    }
    hasCheckedBillerDueDateColumn = true;
  } catch (err) {
    console.warn('Could not verify billers.due_date column:', err.message);
  }
}

exports.getBillers = async (req, res) => {
  try {
    await ensureBillerDueDateColumn();
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const offset = (page - 1) * limit;
    const category_id = req.query.category_id;
    const search = req.query.search;

    let whereSql = 'WHERE b.user_id = ?';
    const params = [req.user.id];

    if (category_id && category_id !== 'all') {
      whereSql += ' AND b.category_id = ?';
      params.push(category_id);
    }

    if (search && search.trim()) {
      whereSql += ' AND (b.name LIKE ? OR b.account_number LIKE ? OR b.phone_number LIKE ? OR b.email LIKE ?)';
      const term = `%${search.trim()}%`;
      params.push(term, term, term, term);
    }

    const listQuery = `
      SELECT b.*,
             c.name AS category_name,
             c.icon_name AS category_icon,
             c.color AS category_color
      FROM billers b
      LEFT JOIN categories c ON b.category_id = c.id
      ${whereSql}
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT ? OFFSET ?
    `;

    const countQuery = `SELECT COUNT(*) AS total FROM billers b ${whereSql}`;

    const [rows] = await pool.query(listQuery, [...params, limit, offset]);
    const [[countRow]] = await pool.query(countQuery, params);
    const totalItems = Number(countRow?.total || 0);
    const totalPages = Math.max(1, Math.ceil(totalItems / limit));

    res.status(200).json({
      data: rows.map((r) => ({ ...r, amount: Number(r.amount || 0) })),
      pagination: {
        currentPage: page,
        totalPages,
        totalItems,
        itemsPerPage: limit,
      },
    });
  } catch (error) {
    console.error('Error fetching billers:', error);
    res.status(500).json({ error: 'Failed to fetch billers' });
  }
};

exports.getBillerDetails = async (req, res) => {
  try {
    await ensureBillerDueDateColumn();
    const { id } = req.params;
    const [billerRows] = await pool.query(
      `SELECT b.*,
              c.name AS category_name,
              c.icon_name AS category_icon,
              c.color AS category_color
       FROM billers b
       LEFT JOIN categories c ON b.category_id = c.id
       WHERE b.id = ? AND b.user_id = ?`,
      [id, req.user.id]
    );

    if (billerRows.length === 0) {
      return res.status(404).json({ error: 'Biller not found' });
    }

    const biller = {
      ...billerRows[0],
      amount: Number(billerRows[0].amount || 0),
    };

    const [txRows] = await pool.query(
      `SELECT t.id, t.title, t.subtitle, t.amount, t.type, t.date, t.description, t.receipt_url, t.created_at,
              c.name AS category_name, c.icon_name AS category_icon, c.color AS category_color
       FROM transactions t
       LEFT JOIN categories c ON t.category_id = c.id
       WHERE t.user_id = ?
         AND t.type = 'expense'
         AND LOWER(t.title) = LOWER(?)
       ORDER BY t.date DESC, t.id DESC`,
      [req.user.id, biller.name]
    );

    const transactions = txRows.map((tx) => ({
      ...tx,
      amount: Number(tx.amount || 0),
      receipt_url: buildPublicUrl(req, tx.receipt_url),
    }));

    const totalPaid = transactions.reduce((sum, tx) => sum + tx.amount, 0);
    const paymentCount = transactions.length;
    const lastPaidDate = transactions[0]?.date || biller.last_paid_at || null;

    res.status(200).json({
      biller,
      stats: {
        totalPaid,
        paymentCount,
        lastPaidDate,
      },
      transactions,
    });
  } catch (error) {
    console.error('Error fetching biller details:', error);
    res.status(500).json({ error: 'Failed to fetch biller details' });
  }
};

exports.createBiller = async (req, res) => {
  try {
    await ensureBillerDueDateColumn();
    const { category_id, name, amount, account_number, phone_number, email, due_date } = req.body;
    const normalizedDueDate =
      due_date !== undefined && due_date !== null && String(due_date).trim() !== ''
        ? normalizeCalendarDate(String(due_date))
        : null;

    if (!category_id || !name || !String(name).trim() || amount === undefined || amount === null) {
      return res.status(400).json({ error: 'Category, name, and price are required.' });
    }

    const parsedAmount = parseFloat(amount);
    if (isNaN(parsedAmount) || parsedAmount <= 0) {
      return res.status(400).json({ error: 'Please enter a valid price greater than 0.' });
    }

    const parsedCategoryId = parseInt(category_id, 10);
    if (isNaN(parsedCategoryId) || parsedCategoryId <= 0) {
      return res.status(400).json({ error: 'Valid category is required.' });
    }

    const [catRows] = await pool.query(
      'SELECT id FROM categories WHERE id = ? AND user_id = ?',
      [parsedCategoryId, req.user.id]
    );
    if (catRows.length === 0) {
      return res.status(404).json({ error: 'Category not found or unauthorized.' });
    }

    const trimmedName = String(name).trim();
    const [existing] = await pool.query(
      'SELECT id FROM billers WHERE user_id = ? AND LOWER(name) = ?',
      [req.user.id, trimmedName.toLowerCase()]
    );
    if (existing.length > 0) {
      return res.status(409).json({ error: 'A biller / vendor with this name already exists.' });
    }

    const [result] = await pool.query(
      `INSERT INTO billers (user_id, category_id, name, amount, account_number, phone_number, email, due_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.user.id,
        parsedCategoryId,
        trimmedName,
        parsedAmount,
        account_number ? String(account_number).trim() : null,
        phone_number ? String(phone_number).trim() : null,
        email ? String(email).trim() : null,
        normalizedDueDate,
      ]
    );

    const [createdRows] = await pool.query(
      `SELECT b.*, c.name AS category_name, c.icon_name AS category_icon, c.color AS category_color
       FROM billers b
       LEFT JOIN categories c ON b.category_id = c.id
       WHERE b.id = ?`,
      [result.insertId]
    );

    res.status(201).json({
      message: 'Biller / Vendor added successfully',
      biller: { ...createdRows[0], amount: Number(createdRows[0].amount || 0) },
    });
  } catch (error) {
    console.error('Error creating biller:', error);
    res.status(500).json({ error: 'Failed to create biller' });
  }
};

exports.updateBiller = async (req, res) => {
  try {
    await ensureBillerDueDateColumn();
    const { id } = req.params;
    const { category_id, name, amount, account_number, phone_number, email, due_date } = req.body;

    const [existing] = await pool.query('SELECT * FROM billers WHERE id = ? AND user_id = ?', [
      id,
      req.user.id,
    ]);
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Biller not found' });
    }

    const current = existing[0];
    const nextAmount = amount !== undefined ? parseFloat(amount) : Number(current.amount);
    if (isNaN(nextAmount) || nextAmount <= 0) {
      return res.status(400).json({ error: 'Please enter a valid price greater than 0.' });
    }

    let nextCategoryId = current.category_id;
    if (category_id !== undefined) {
      const parsedCategoryId = parseInt(category_id, 10);
      if (isNaN(parsedCategoryId) || parsedCategoryId <= 0) {
        return res.status(400).json({ error: 'Invalid category.' });
      }
      const [catRows] = await pool.query(
        'SELECT id FROM categories WHERE id = ? AND user_id = ?',
        [parsedCategoryId, req.user.id]
      );
      if (catRows.length === 0) {
        return res.status(404).json({ error: 'Category not found or unauthorized.' });
      }
      nextCategoryId = parsedCategoryId;
    }

    const nextDueDate =
      due_date !== undefined
        ? due_date && String(due_date).trim() !== ''
          ? normalizeCalendarDate(String(due_date))
          : null
        : current.due_date;

    await pool.query(
      `UPDATE billers
       SET category_id = ?, name = ?, amount = ?, account_number = ?, phone_number = ?, email = ?, due_date = ?
       WHERE id = ? AND user_id = ?`,
      [
        nextCategoryId,
        name !== undefined ? String(name).trim() : current.name,
        nextAmount,
        account_number !== undefined ? (account_number ? String(account_number).trim() : null) : current.account_number,
        phone_number !== undefined ? (phone_number ? String(phone_number).trim() : null) : current.phone_number,
        email !== undefined ? (email ? String(email).trim() : null) : current.email,
        nextDueDate,
        id,
        req.user.id,
      ]
    );

    const [updatedRows] = await pool.query(
      `SELECT b.*, c.name AS category_name, c.icon_name AS category_icon, c.color AS category_color
       FROM billers b
       LEFT JOIN categories c ON b.category_id = c.id
       WHERE b.id = ?`,
      [id]
    );

    res.status(200).json({
      message: 'Biller updated successfully',
      biller: { ...updatedRows[0], amount: Number(updatedRows[0].amount || 0) },
    });
  } catch (error) {
    console.error('Error updating biller:', error);
    res.status(500).json({ error: 'Failed to update biller' });
  }
};

exports.deleteBiller = async (req, res) => {
  try {
    const { id } = req.params;
    const [result] = await pool.query('DELETE FROM billers WHERE id = ? AND user_id = ?', [
      id,
      req.user.id,
    ]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Biller not found' });
    }
    res.status(200).json({ message: 'Biller deleted successfully' });
  } catch (error) {
    console.error('Error deleting biller:', error);
    res.status(500).json({ error: 'Failed to delete biller' });
  }
};

exports.payBiller = async (req, res) => {
  const { id } = req.params;
  const { amount, date, notes } = req.body || {};

  const connection = await pool.getConnection();
  let committed = false;
  try {
    await connection.beginTransaction();

    const [rows] = await connection.query('SELECT * FROM billers WHERE id = ? AND user_id = ?', [
      id,
      req.user.id,
    ]);
    if (rows.length === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'Biller not found' });
    }

    const biller = rows[0];
    const hasCustomAmount = amount !== undefined && amount !== null && String(amount).trim() !== '';
    const payAmount = hasCustomAmount ? Number(amount) : Number(biller.amount);
    if (!Number.isFinite(payAmount) || payAmount <= 0 || payAmount > MAX_DECIMAL_10_2) {
      await connection.rollback();
      return res.status(400).json({ error: `Payment amount must be greater than 0 and at most ${MAX_DECIMAL_10_2}` });
    }

    const hasCustomDate = date !== undefined && date !== null && String(date).trim() !== '';
    const payDate = hasCustomDate
      ? normalizeCalendarDate(String(date))
      : new Date().toISOString().split('T')[0];
    if (!payDate) {
      await connection.rollback();
      return res.status(400).json({ error: 'Payment date must be a valid YYYY-MM-DD date' });
    }
    const subtitle = biller.account_number ? `Acct: ${biller.account_number}` : 'Biller Payment';
    const receipt_url = req.file ? getRelativeKey(req, req.file, 'receipts') : null;

    const [txRes] = await connection.query(
      `INSERT INTO transactions (user_id, category_id, title, subtitle, amount, type, date, description, receipt_url)
       VALUES (?, ?, ?, ?, ?, 'expense', ?, ?, ?)`,
      [
        req.user.id,
        biller.category_id,
        biller.name,
        subtitle,
        payAmount,
        payDate,
        notes ? String(notes).trim() : `Payment to ${biller.name}`,
        receipt_url,
      ]
    );

    await connection.query('UPDATE billers SET last_paid_at = NOW() WHERE id = ?', [biller.id]);

    await connection.commit();
    committed = true;
    res.status(200).json({
      message: 'Biller payment recorded successfully',
      transactionId: txRes.insertId,
    });
  } catch (error) {
    await connection.rollback();
    console.error('Error paying biller:', error);
    res.status(500).json({ error: 'Failed to record biller payment' });
  } finally {
    connection.release();
    if (!committed) {
      cleanupUploadedFiles(req);
    }
  }
};
