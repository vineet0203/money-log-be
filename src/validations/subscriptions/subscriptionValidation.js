const { z } = require('zod');
const {
  positiveMoneySchema,
  validDateSchema,
  optionalValidDateSchema,
  positiveIntIdSchema,
  optionalQueryIntSchema,
  booleanLikeSchema,
} = require('../commonValidation');

const FREQUENCY_ENUM = z.enum([
  'daily',
  'weekly',
  'biweekly',
  'monthly',
  'quarterly',
  'half_yearly',
  'yearly',
  'custom',
]);

const SUBSCRIPTION_STATUS_ENUM = z.enum(['active', 'paused', 'cancelled']);
const END_MODE_ENUM = z.enum(['never', 'on_date', 'after_n']);

const listSubscriptionsQuerySchema = z.object({
  query: z.object({
    page: optionalQueryIntSchema('page', 1),
    limit: optionalQueryIntSchema('limit', 1),
    status: z.string().trim().max(30).optional(),
    category_id: z.union([positiveIntIdSchema('category_id'), z.literal('all'), z.literal('')]).optional(),
    search: z.string().max(100).optional(),
  }),
});

const previewRecurrenceQuerySchema = z.object({
  query: z.object({
    start_date: optionalValidDateSchema('start_date'),
    frequency: FREQUENCY_ENUM.optional().or(z.literal('')),
    interval_count: optionalQueryIntSchema('interval_count', 1, 365),
    by_month_day: optionalQueryIntSchema('by_month_day', 1, 31).nullable(),
    by_weekday: optionalQueryIntSchema('by_weekday', 0, 6).nullable(),
    end_mode: END_MODE_ENUM.optional().or(z.literal('')),
    end_date: optionalValidDateSchema('end_date'),
    occurrences_total: optionalQueryIntSchema('occurrences_total', 1, 10000).nullable(),
    count: optionalQueryIntSchema('count', 1, 24),
  }),
});

const createSubscriptionSchema = z.object({
  body: z.object({
    name: z.string({ required_error: 'Name is required' }).trim().min(1, 'Name is required').max(255),
    amount: positiveMoneySchema('Amount'),
    type: z.enum(['expense', 'income']).optional().default('expense'),
    billing_cycle: z.enum(['monthly', 'yearly']).optional(),
    frequency: FREQUENCY_ENUM.optional(),
    interval_count: z.coerce.number().int().min(1).max(365).optional(),
    by_month_day: z.coerce.number().int().min(1).max(31).nullable().optional().or(z.literal('')),
    by_weekday: z.coerce.number().int().min(0).max(6).nullable().optional().or(z.literal('')),
    end_mode: END_MODE_ENUM.optional(),
    end_date: optionalValidDateSchema('end_date'),
    occurrences_total: z.coerce.number().int().min(1).max(10000).nullable().optional().or(z.literal('')),
    auto_post: booleanLikeSchema.optional(),
    start_date: validDateSchema('start_date'),
    status: SUBSCRIPTION_STATUS_ENUM.optional(),
    source: z.string().trim().max(255).nullable().optional(),
    category_id: positiveIntIdSchema('category_id').nullable().optional().or(z.literal('')),
    is_reminder_on: booleanLikeSchema.optional(),
    reminder_days: z.coerce.number().int().min(0).max(30).nullable().optional(),
    is_sms_enabled: booleanLikeSchema.optional(),
    is_email_enabled: booleanLikeSchema.optional(),
    is_push_enabled: booleanLikeSchema.optional(),
  }),
});

const updateSubscriptionSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('subscription ID'),
  }),
  body: z.object({
    name: z.string().trim().min(1, 'Name cannot be empty').max(255).optional(),
    amount: positiveMoneySchema('Amount').optional(),
    type: z.enum(['expense', 'income']).optional(),
    billing_cycle: z.enum(['monthly', 'yearly']).optional(),
    frequency: FREQUENCY_ENUM.optional(),
    interval_count: z.coerce.number().int().min(1).max(365).optional(),
    by_month_day: z.coerce.number().int().min(1).max(31).nullable().optional().or(z.literal('')),
    by_weekday: z.coerce.number().int().min(0).max(6).nullable().optional().or(z.literal('')),
    end_mode: END_MODE_ENUM.optional(),
    end_date: optionalValidDateSchema('end_date'),
    occurrences_total: z.coerce.number().int().min(1).max(10000).nullable().optional().or(z.literal('')),
    auto_post: booleanLikeSchema.optional(),
    start_date: validDateSchema('start_date').optional(),
    status: SUBSCRIPTION_STATUS_ENUM.optional(),
    source: z.string().trim().max(255).nullable().optional(),
    category_id: positiveIntIdSchema('category_id').nullable().optional().or(z.literal('')),
    is_reminder_on: booleanLikeSchema.optional(),
    reminder_days: z.coerce.number().int().min(0).max(30).nullable().optional(),
    is_sms_enabled: booleanLikeSchema.optional(),
    is_email_enabled: booleanLikeSchema.optional(),
    is_push_enabled: booleanLikeSchema.optional(),
  }),
});

const subscriptionIdParamSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('subscription ID'),
  }),
});

const getOccurrencesQuerySchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('subscription ID'),
  }),
  query: z.object({
    status: z.enum(['all', 'due', 'paid', 'skipped', 'missed', '']).optional(),
    from: optionalValidDateSchema('from'),
    to: optionalValidDateSchema('to'),
    page: optionalQueryIntSchema('page', 1),
    limit: optionalQueryIntSchema('limit', 1),
    sort: z.enum(['asc', 'desc', 'ASC', 'DESC', '']).optional(),
  }),
});

const occurrenceActionParamSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('subscription ID'),
    occId: positiveIntIdSchema('occurrence ID'),
  }),
});

const payOccurrenceSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('subscription ID'),
    occId: positiveIntIdSchema('occurrence ID'),
  }),
  body: z.object({
    amount: positiveMoneySchema('Payment amount').optional(),
    date: optionalValidDateSchema('Payment date'),
    category_id: positiveIntIdSchema('category_id').nullable().optional().or(z.literal('')),
    notes: z.string().trim().max(500).nullable().optional(),
  }),
});

const paySubscriptionSchema = z.object({
  params: z.object({
    id: positiveIntIdSchema('subscription ID'),
  }),
  body: z.object({
    amount: positiveMoneySchema('Payment amount').optional(),
    date: optionalValidDateSchema('Payment date'),
    category_id: positiveIntIdSchema('category_id').nullable().optional().or(z.literal('')),
    notes: z.string().trim().max(500).nullable().optional(),
  }),
});

module.exports = {
  listSubscriptionsQuerySchema,
  previewRecurrenceQuerySchema,
  createSubscriptionSchema,
  updateSubscriptionSchema,
  subscriptionIdParamSchema,
  getOccurrencesQuerySchema,
  occurrenceActionParamSchema,
  payOccurrenceSchema,
  paySubscriptionSchema,
};
