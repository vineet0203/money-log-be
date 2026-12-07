const express = require('express');
const router = express.Router();
const categoryController = require('../controllers/categoryController');
const { verifyToken } = require('../middleware/authMiddleware');
const validate = require('../middleware/validate');
const {
  listCategoriesQuerySchema,
  createCategorySchema,
  updateCategorySchema,
  categoryIdParamSchema,
} = require('../validations/categories/categoryValidation');

router.use(verifyToken);

router.get('/', validate(listCategoriesQuerySchema), categoryController.getCategories);
router.post('/', validate(createCategorySchema), categoryController.addCategory);
router.put('/:id', validate(updateCategorySchema), categoryController.updateCategory);
router.delete('/:id', validate(categoryIdParamSchema), categoryController.deleteCategory);

module.exports = router;
