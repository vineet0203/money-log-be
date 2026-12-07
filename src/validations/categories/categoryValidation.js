const { z } = require('zod');
const { nonNegativeMoneySchema, positiveIntIdSchema } = require('../commonValidation');

const budgetLimitField = nonNegativeMoneySchema('Budget limit').nullable().optional().or(z.literal(''));

const listCategoriesQuerySchema = z.object({
  query: z.object({
    type: z.enum(['expense', 'income', 'all']).optional(),
  }),
});

const createCategorySchema = z.object({
  body: z.object({
    name: z.string({ required_error: 'Name is required' }).trim().min(1, 'Name is required').max(100, 'Category name cannot exceed 100 characters'),
    type: z.enum(['expense', 'income']).optional().default('expense'),
    icon_name: z.string().trim().max(100).nullable().optional(),
    color: z.string().trim().max(20).nullable().optional(),
    budget_limit: budgetLimitField,
  }),
});

const updateCategorySchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('category ID'),
  }),
  body: z.object({
    name: z.string().trim().min(1, 'Category name cannot be empty').max(100, 'Category name cannot exceed 100 characters').optional(),
    type: z.enum(['expense', 'income']).optional(),
    icon_name: z.string().trim().max(100).nullable().optional(),
    color: z.string().trim().max(20).nullable().optional(),
    budget_limit: budgetLimitField,
  }),
});

const categoryIdParamSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('category ID'),
  }),
});

module.exports = {
  listCategoriesQuerySchema,
  createCategorySchema,
  updateCategorySchema,
  categoryIdParamSchema,
};
