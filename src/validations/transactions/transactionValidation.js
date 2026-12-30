const { z } = require('zod');
const {
  MAX_DECIMAL_10_2,
  validDateSchema,
  positiveIntIdSchema,
  optionalQueryIntSchema,
} = require('../commonValidation');

// Schema for creating a transaction (§5.2)
const createTransactionSchema = z.object({
  body: z.object({
    title: z.string({ required_error: 'Title is required' }).trim().min(1, 'Title cannot be empty').max(255),
    amount: z.coerce
      .number({ required_error: 'Amount is required', invalid_type_error: 'Amount must be a valid number' })
      .finite('Amount must be finite')
      .positive('Amount must be greater than 0')
      .max(MAX_DECIMAL_10_2, `Amount cannot exceed ${MAX_DECIMAL_10_2}`)
      .refine(
        (val) => Number(val.toFixed(2)) === val,
        'Amount cannot have more than 2 decimal places'
      ),
    type: z.enum(['expense', 'income'], {
      required_error: 'Transaction type must be expense or income',
    }),
    date: validDateSchema('Date'),
    receipt_time: z.string().trim().max(20).nullable().optional(),
    category_id: positiveIntIdSchema('category_id').nullable().optional().or(z.literal('')),
    payment_method: z.string().trim().max(100).nullable().optional(),
    save_as_duplicate: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
    description: z.string().max(1000).nullable().optional(),
    subscription_id: positiveIntIdSchema('subscription_id').nullable().optional(),
  })
});

// Schema for updating a transaction (§1.2, §5.2)
const updateTransactionSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('transaction ID')
  }),
  body: z.object({
    title: z.string().trim().min(1).max(255).optional(),
    subtitle: z.string().max(255).nullable().optional(),
    amount: z.coerce
      .number({ invalid_type_error: 'Amount must be a valid number' })
      .finite('Amount must be finite')
      .positive('Amount must be greater than 0')
      .max(MAX_DECIMAL_10_2, `Amount cannot exceed ${MAX_DECIMAL_10_2}`)
      .refine(
        (val) => Number(val.toFixed(2)) === val,
        'Amount cannot have more than 2 decimal places'
      )
      .optional(),
    type: z.enum(['expense', 'income']).optional(),
    date: validDateSchema('Date').optional(),
    receipt_time: z.string().trim().max(20).nullable().optional(),
    category_id: positiveIntIdSchema('category_id').nullable().optional().or(z.literal('')),
    payment_method: z.string().trim().max(100).nullable().optional(),
    save_as_duplicate: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
    description: z.string().max(1000).nullable().optional(),
    remove_receipt: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
  })
});

// Schema for transaction ID param
const transactionIdParamSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('transaction ID')
  })
});

// Schema for querying transactions list
const listTransactionsQuerySchema = z.object({
  query: z.object({
    type: z.enum(['expense', 'income', 'all']).optional(),
    fromDate: validDateSchema('fromDate').optional().or(z.literal('')),
    toDate: validDateSchema('toDate').optional().or(z.literal('')),
    category_id: optionalQueryIntSchema('category_id', 1),
    search: z.string().max(100).optional(),
    has_receipt: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
    is_recurring: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
    limit: optionalQueryIntSchema('limit', 1, 100),
    offset: optionalQueryIntSchema('offset', 0),
    page: optionalQueryIntSchema('page', 1),
  })
});

// Schema for transaction stats query
const getTransactionStatsQuerySchema = z.object({
  query: z.object({
    type: z.enum(['expense', 'income', 'all']).optional(),
    fromDate: validDateSchema('fromDate').optional().or(z.literal('')),
    toDate: validDateSchema('toDate').optional().or(z.literal('')),
    from: validDateSchema('from').optional().or(z.literal('')),
    to: validDateSchema('to').optional().or(z.literal('')),
    category_id: optionalQueryIntSchema('category_id', 1),
    search: z.string().max(100).optional(),
    has_receipt: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
    is_recurring: z.union([z.boolean(), z.enum(['true', 'false'])]).optional(),
    compare: z.enum(['previous', 'none', '']).optional(),
  })
});

module.exports = {
  createTransactionSchema,
  updateTransactionSchema,
  transactionIdParamSchema,
  listTransactionsQuerySchema,
  getTransactionStatsQuerySchema,
};
