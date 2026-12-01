const { z } = require('zod');

const createInquirySchema = z.object({
  body: z.object({
    type: z
      .enum(['request_demo', 'contact_us', 'other'])
      .optional()
      .default('request_demo'),
    firstName: z.string().trim().min(1, 'First name is required').max(100),
    lastName: z.string().trim().min(1, 'Last name is required').max(100),
    workEmail: z
      .string()
      .trim()
      .email('Please provide a valid email address')
      .max(255),
    mobileNumber: z.string().trim().max(30).optional().nullable(),
    scheduleDate: z.string().trim().max(20).optional().nullable(),
    scheduleTime: z.string().trim().max(30).optional().nullable(),
    address: z.string().trim().max(1000).optional().nullable(),
    message: z.string().trim().max(2000).optional().nullable(),
  }),
});

module.exports = {
  createInquirySchema,
};
