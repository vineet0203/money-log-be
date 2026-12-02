const PLANS = {
  free: {
    id: 'free',
    name: 'Free',
    tagline: 'Get started with the essentials at no cost.',
    rank: 0,
    monthlyAmountCents: 0,
    yearlyAmountCents: 0,
    stripePriceMonthly: null,
    stripePriceYearly: null,
  },
  'personal-pro': {
    id: 'personal-pro',
    name: 'Personal Pro',
    tagline: 'Everything you need for full financial control.',
    checkoutDescription:
      'Includes Bills & Payments Center, Biller & Vendor Manager, Subscriptions, Receipt Uploads, Reminders & Full Reports.',
    rank: 1,
    monthlyAmountCents: 999,
    yearlyAmountCents: 9588, // $7.99/mo billed yearly ($95.88/yr)
    stripePriceMonthly: process.env.STRIPE_PRICE_PRO_MONTHLY || null,
    stripePriceYearly: process.env.STRIPE_PRICE_PRO_YEARLY || null,
  },
  'family-business': {
    id: 'family-business',
    name: 'Family & Business',
    tagline: 'For growing businesses, retail POS, and teams.',
    checkoutDescription:
      'Includes everything in Personal Pro plus Full POS Register, Products & Inventory, Returns & Refunds, Suppliers, Purchase Orders & POS Reports.',
    rank: 2,
    monthlyAmountCents: 1999,
    yearlyAmountCents: 19188, // $15.99/mo billed yearly ($191.88/yr)
    stripePriceMonthly: process.env.STRIPE_PRICE_BUSINESS_MONTHLY || null,
    stripePriceYearly: process.env.STRIPE_PRICE_BUSINESS_YEARLY || null,
  },
};

const VALID_PLAN_IDS = Object.keys(PLANS);
const VALID_INTERVALS = ['monthly', 'yearly'];

function getPlanConfig(planId) {
  return PLANS[planId] || null;
}

function resolvePlanByPriceId(priceId) {
  if (!priceId) return null;
  for (const plan of Object.values(PLANS)) {
    if (plan.stripePriceMonthly === priceId) {
      return { planId: plan.id, interval: 'monthly' };
    }
    if (plan.stripePriceYearly === priceId) {
      return { planId: plan.id, interval: 'yearly' };
    }
  }
  return null;
}

module.exports = {
  PLANS,
  VALID_PLAN_IDS,
  VALID_INTERVALS,
  getPlanConfig,
  resolvePlanByPriceId,
};
