const { z } = require('zod');
const {
  positiveMoneySchema,
  validDateSchema,
  optionalValidDateSchema,
  positiveIntIdSchema,
} = require('../commonValidation');

const optionalEmail = z
  .string()
  .trim()
  .email('Invalid email address')
  .max(255)
  .optional()
  .nullable()
  .or(z.literal(''));

const optionalPhone = z
  .string()
  .trim()
  .regex(/^\+?[0-9\s\-().]{7,20}$/, 'Invalid phone number format')
  .optional()
  .nullable()
  .or(z.literal(''));

const createBillerSchema = z.object({
  body: z.object({
    category_id: positiveIntIdSchema('category'),
    name: z.string().trim().min(1, 'Biller / Vendor name is required').max(255),
    amount: positiveMoneySchema('Price'),
    account_number: z.string().trim().max(100).optional().nullable().or(z.literal('')),
    phone_number: optionalPhone,
    email: optionalEmail,
    due_date: validDateSchema('Due date'),
  }),
});

const updateBillerSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('biller ID'),
  }),
  body: z.object({
    category_id: positiveIntIdSchema('category').optional(),
    name: z.string().trim().min(1).max(255).optional(),
    amount: positiveMoneySchema('Price').optional(),
    account_number: z.string().trim().max(100).optional().nullable().or(z.literal('')),
    phone_number: optionalPhone,
    email: optionalEmail,
    due_date: validDateSchema('Due date'),
  }),
});

const billerIdParamSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('biller ID'),
  }),
});

const payBillerSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('biller ID'),
  }),
  body: z.object({
    amount: positiveMoneySchema('Payment amount').optional(),
    date: optionalValidDateSchema('Payment date'),
    notes: z.string().trim().max(500).nullable().optional(),
  }),
});

module.exports = {
  createBillerSchema,
  updateBillerSchema,
  billerIdParamSchema,
  payBillerSchema,
};
