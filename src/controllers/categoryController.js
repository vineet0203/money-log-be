const { pool } = require('../config/db');

exports.getCategories = async (req, res) => {
  try {
    const [rows] = await pool.query(`
      SELECT 
        c.*, 
        COALESCE(SUM(t.amount), 0) AS spent_this_month
      FROM categories c
      LEFT JOIN transactions t 
        ON c.id = t.category_id 
        AND t.date >= DATE_FORMAT(CURDATE(), '%Y-%m-01')
        AND t.date < DATE_ADD(DATE_FORMAT(CURDATE(), '%Y-%m-01'), INTERVAL 1 MONTH)
      WHERE c.user_id = ?
      GROUP BY c.id
      ORDER BY c.name ASC
    `, [req.user.id]);
    
    res.status(200).json(rows);
  } catch (error) {
    console.error('Error fetching categories:', error);
    res.status(500).json({ error: 'Failed to fetch categories' });
  }
};

exports.addCategory = async (req, res) => {
  const { name, icon_name, color, budget_limit } = req.body;

  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Name is required' });
  }

  try {
    const normalizedBudget = budget_limit !== undefined && budget_limit !== null && String(budget_limit).trim() !== ''
      ? Number(budget_limit)
      : null;

    const [result] = await pool.query(
      'INSERT INTO categories (user_id, name, icon_name, color, budget_limit) VALUES (?, ?, ?, ?, ?)',
      [req.user.id, String(name).trim(), icon_name || null, color || null, normalizedBudget]
    );

    res.status(201).json({ id: result.insertId, message: 'Category added successfully' });
  } catch (error) {
    console.error('Error adding category:', error);
    res.status(500).json({ error: 'Failed to add category' });
  }
};

exports.updateCategory = async (req, res) => {
  const categoryId = req.params.id;
  const { name, icon_name, color, budget_limit } = req.body;

  if (name !== undefined && !String(name).trim()) {
    return res.status(400).json({ error: 'Category name cannot be empty' });
  }

  try {
    // Check if category exists and belongs to user
    const [category] = await pool.query(
      'SELECT id, name, icon_name, color, budget_limit FROM categories WHERE id = ? AND user_id = ?',
      [categoryId, req.user.id]
    );
    
    if (category.length === 0) {
      return res.status(404).json({ error: 'Category not found or unauthorized' });
    }

    const current = category[0];
    const nextName = name !== undefined ? String(name).trim() : current.name;
    const nextIcon = icon_name !== undefined ? (icon_name || null) : current.icon_name;
    const nextColor = color !== undefined ? (color || null) : current.color;
    const nextBudgetLimit = budget_limit !== undefined
      ? (budget_limit === '' || budget_limit === null ? null : budget_limit)
      : current.budget_limit;

    await pool.query(
      'UPDATE categories SET name = ?, icon_name = ?, color = ?, budget_limit = ? WHERE id = ? AND user_id = ?',
      [nextName, nextIcon, nextColor, nextBudgetLimit, categoryId, req.user.id]
    );

    res.status(200).json({ message: 'Category updated successfully' });
  } catch (error) {
    console.error('Error updating category:', error);
    res.status(500).json({ error: 'Failed to update category' });
  }
};

exports.deleteCategory = async (req, res) => {
  const categoryId = req.params.id;

  try {
    const [result] = await pool.query('DELETE FROM categories WHERE id = ? AND user_id = ?', [categoryId, req.user.id]);
    
    if (result.affectedRows === 0) {
      return res.status(404).json({ error: 'Category not found or unauthorized' });
    }

    res.status(200).json({ message: 'Category deleted successfully' });
  } catch (error) {
    if (error.code === 'ER_ROW_IS_REFERENCED_2' || error.errno === 1451) {
      return res.status(409).json({ error: 'Cannot delete category because it is assigned to existing billers.' });
    }
    console.error('Error deleting category:', error);
    res.status(500).json({ error: 'Failed to delete category' });
  }
};
