const { z } = require('zod');
const { positiveIntIdSchema } = require('../commonValidation');

const accountTypeSchema = z.enum(['bank', 'card', 'wallet']);

const createAccountSchema = z.object({
  body: z.object({
    type: accountTypeSchema.optional().default('bank'),
    name: z.string({ required_error: 'Account name is required' }).trim().min(1, 'Account name is required').max(255),
    account_number: z.string().trim().max(255).nullable().optional(),
    holder_name: z.string().trim().max(255).nullable().optional(),
    expiry_date: z.string().trim().max(10).nullable().optional(),
    provider: z.string().trim().max(100).nullable().optional(),
    external_id: z.string().trim().max(255).nullable().optional(),
  }),
});

const updateAccountSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('account ID'),
  }),
  body: z.object({
    type: accountTypeSchema.optional(),
    name: z.string().trim().min(1, 'Account name cannot be empty').max(255).optional(),
    account_number: z.string().trim().max(255).nullable().optional(),
    holder_name: z.string().trim().max(255).nullable().optional(),
    expiry_date: z.string().trim().max(10).nullable().optional(),
    provider: z.string().trim().max(100).nullable().optional(),
    external_id: z.string().trim().max(255).nullable().optional(),
  }),
});

const accountIdParamSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('account ID'),
  }),
});

module.exports = {
  createAccountSchema,
  updateAccountSchema,
  accountIdParamSchema,
};
