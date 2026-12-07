const { z } = require('zod');
const { validDateSchema, optionalQueryIntSchema } = require('../commonValidation');

const monthlyReportQuerySchema = z.object({
  query: z.object({
    year: optionalQueryIntSchema('Year', 1970, 2100),
    month: optionalQueryIntSchema('Month', 1, 12),
  }),
});

const dashboardAnalyticsQuerySchema = z.object({
  query: z.object({
    startDate: validDateSchema('startDate'),
    endDate: validDateSchema('endDate'),
  }),
});

const seriesReportQuerySchema = z.object({
  query: z.object({
    metric: z.string().max(30).optional(),
    from: validDateSchema('from').optional().or(z.literal('')),
    to: validDateSchema('to').optional().or(z.literal('')),
    fromDate: validDateSchema('fromDate').optional().or(z.literal('')),
    toDate: validDateSchema('toDate').optional().or(z.literal('')),
    granularity: z.enum(['day', 'week', 'month', '']).optional(),
    category_id: optionalQueryIntSchema('category_id', 1),
  }),
});

const breakdownReportQuerySchema = z.object({
  query: z.object({
    type: z.enum(['expense', 'income']).optional(),
    from: validDateSchema('from').optional().or(z.literal('')),
    to: validDateSchema('to').optional().or(z.literal('')),
    fromDate: validDateSchema('fromDate').optional().or(z.literal('')),
    toDate: validDateSchema('toDate').optional().or(z.literal('')),
    limit: z.coerce.number().int().min(1).max(100).optional(),
  }),
});

module.exports = {
  monthlyReportQuerySchema,
  dashboardAnalyticsQuerySchema,
  seriesReportQuerySchema,
  breakdownReportQuerySchema,
};
