const { z } = require('zod');

const optionalEmail = z
  .string()
  .trim()
  .email('Invalid email address')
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
    category_id: z.coerce.number().int().positive('Valid category is required'),
    name: z.string().trim().min(1, 'Biller / Vendor name is required').max(255),
    amount: z.coerce.number().positive('Price must be greater than 0'),
    account_number: z.string().trim().max(100).optional().nullable().or(z.literal('')),
    phone_number: optionalPhone,
    email: optionalEmail,
  }),
});

const updateBillerSchema = z.object({
  params: z.object({
    id: z.coerce.number().int().positive('Invalid biller ID'),
  }),
  body: z.object({
    category_id: z.coerce.number().int().positive().optional(),
    name: z.string().trim().min(1).max(255).optional(),
    amount: z.coerce.number().positive('Price must be greater than 0').optional(),
    account_number: z.string().trim().max(100).optional().nullable().or(z.literal('')),
    phone_number: optionalPhone,
    email: optionalEmail,
  }),
});

const billerIdParamSchema = z.object({
  params: z.object({
    id: z.coerce.number().int().positive('Invalid biller ID'),
  }),
});

module.exports = {
  createBillerSchema,
  updateBillerSchema,
  billerIdParamSchema,
};
