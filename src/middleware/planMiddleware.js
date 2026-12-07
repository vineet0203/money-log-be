const { pool } = require('../config/db');
const { PLANS, getPlanConfig } = require('../config/plans');

const ACTIVE_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing']);

/**
 * Temporary bypass while Stripe/payment/plan selection is disabled.
 * All users receive Family & Business access by default until re-enabled.
 */
const BYPASS_BILLING_PLANS = true;

async function getUserSubscriptionRecord(userId) {
  const [rows] = await pool.query(
    `SELECT id, user_id, plan_id, billing_interval, status,
            stripe_customer_id, stripe_subscription_id, stripe_price_id,
            current_period_start, current_period_end, cancel_at_period_end,
            created_at, updated_at
     FROM user_subscriptions
     WHERE user_id = ?
     LIMIT 1`,
    [userId]
  );

  if (rows.length === 0) {
    return {
      has_selected_plan: false,
      plan_id: 'free',
      billing_interval: 'monthly',
      status: 'active',
      stripe_customer_id: null,
      stripe_subscription_id: null,
      stripe_price_id: null,
      current_period_start: null,
      current_period_end: null,
      cancel_at_period_end: 0,
    };
  }

  return {
    ...rows[0],
    has_selected_plan: true,
  };
}

function isSubscriptionCurrentlyActive(sub) {
  if (!sub) return false;
  if (sub.plan_id === 'free') return true;
  if (!ACTIVE_SUBSCRIPTION_STATUSES.has(sub.status)) return false;
  if (sub.current_period_end && new Date(sub.current_period_end) < new Date()) {
    return false;
  }
  return true;
}

/**
 * Attaches the user's current subscription plan to req.plan without blocking access.
 */
const attachPlan = async (req, res, next) => {
  try {
    if (!req.user?.id) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (BYPASS_BILLING_PLANS) {
      req.plan = {
        has_selected_plan: true,
        plan_id: 'family-business',
        billing_interval: 'monthly',
        status: 'active',
        effective_plan_id: 'family-business',
        is_active: true,
        config: getPlanConfig('family-business') || PLANS['family-business'],
      };
      return next();
    }
    const sub = await getUserSubscriptionRecord(req.user.id);
    const active = isSubscriptionCurrentlyActive(sub);
    req.plan = {
      ...sub,
      effective_plan_id: active ? sub.plan_id : 'free',
      is_active: active,
      config: getPlanConfig(active ? sub.plan_id : 'free') || PLANS.free,
    };
    next();
  } catch (error) {
    console.error('Error loading user plan:', error);
    res.status(500).json({ error: 'Failed to verify subscription plan' });
  }
};

/**
 * Temporary bypass for mobile clients until mobile subscription gating is enabled.
 * Remove this check when enforcing plan restrictions on mobile.
 */
function isMobileClient(req) {
  return String(req.headers?.['x-client-type'] || '').toLowerCase() === 'mobile';
}

/**
 * Requires the user to be on one of the specified plan IDs (e.g. requirePlan('personal-pro', 'family-business')).
 */
const requirePlan = (...allowedPlans) => {
  return async (req, res, next) => {
    try {
      if (BYPASS_BILLING_PLANS || isMobileClient(req)) {
        return next();
      }

      if (!req.plan) {
        await new Promise((resolve, reject) => {
          attachPlan(req, res, (err) => (err ? reject(err) : resolve()));
        });
        if (res.headersSent) return;
      }

      if (!allowedPlans.includes(req.plan.effective_plan_id)) {
        return res.status(403).json({
          error: 'Upgrade required: your current plan does not include this feature.',
          code: 'PLAN_UPGRADE_REQUIRED',
          currentPlan: req.plan.effective_plan_id,
          requiredPlans: allowedPlans,
        });
      }

      next();
    } catch (error) {
      console.error('Plan middleware error:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to verify plan access' });
      }
    }
  };
};

/**
 * Requires at least the given plan tier rank (e.g. requireMinPlan('personal-pro') allows personal-pro & family-business).
 */
const requireMinPlan = (minPlanId) => {
  const minRank = getPlanConfig(minPlanId)?.rank ?? 0;
  return async (req, res, next) => {
    try {
      if (BYPASS_BILLING_PLANS || isMobileClient(req)) {
        return next();
      }

      if (!req.plan) {
        await new Promise((resolve, reject) => {
          attachPlan(req, res, (err) => (err ? reject(err) : resolve()));
        });
        if (res.headersSent) return;
      }

      const currentRank = req.plan.config?.rank ?? 0;
      if (currentRank < minRank) {
        return res.status(403).json({
          error: `This feature requires at least the ${getPlanConfig(minPlanId)?.name || minPlanId} plan.`,
          code: 'PLAN_UPGRADE_REQUIRED',
          currentPlan: req.plan.effective_plan_id,
          requiredMinPlan: minPlanId,
        });
      }

      next();
    } catch (error) {
      console.error('Plan middleware error:', error);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to verify plan access' });
      }
    }
  };
};

module.exports = {
  BYPASS_BILLING_PLANS,
  getUserSubscriptionRecord,
  isSubscriptionCurrentlyActive,
  attachPlan,
  requirePlan,
  requireMinPlan,
};
