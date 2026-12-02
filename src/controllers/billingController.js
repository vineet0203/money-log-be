const Stripe = require('stripe');
const { pool } = require('../config/db');
const {
  PLANS,
  VALID_PLAN_IDS,
  VALID_INTERVALS,
  getPlanConfig,
  resolvePlanByPriceId,
} = require('../config/plans');
const { getUserSubscriptionRecord } = require('../middleware/planMiddleware');

function getStripeClient() {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new Error('STRIPE_SECRET_KEY is not configured in environment variables');
  }
  return new Stripe(key);
}

function getPrimaryFrontendUrl() {
  const raw = process.env.FRONTEND_URL || 'http://localhost:3000';
  return raw.split(',')[0].trim().replace(/\/$/, '');
}

function toMysqlDatetime(unixSeconds) {
  if (!unixSeconds) return null;
  return new Date(unixSeconds * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

function getSubscriptionPeriod(stripeSub) {
  if (!stripeSub || typeof stripeSub === 'string') {
    return { start: null, end: null };
  }
  const firstItem = stripeSub.items?.data?.[0];
  return {
    start: toMysqlDatetime(stripeSub.current_period_start ?? firstItem?.current_period_start),
    end: toMysqlDatetime(stripeSub.current_period_end ?? firstItem?.current_period_end),
  };
}

function buildLineItem(plan, interval) {
  const configuredPriceId =
    interval === 'yearly' ? plan.stripePriceYearly : plan.stripePriceMonthly;

  if (configuredPriceId) {
    return { price: configuredPriceId, quantity: 1 };
  }

  const unitAmount =
    interval === 'yearly' ? plan.yearlyAmountCents : plan.monthlyAmountCents;

  return {
    price_data: {
      currency: 'usd',
      product_data: {
        name: `moneylog - ${plan.name}`,
        description: plan.checkoutDescription || plan.tagline,
      },
      unit_amount: unitAmount,
      recurring: {
        interval: interval === 'yearly' ? 'year' : 'month',
      },
    },
    quantity: 1,
  };
}

async function ensureStripeCustomer(stripe, user) {
  const existing = await getUserSubscriptionRecord(user.id);
  if (existing?.stripe_customer_id) {
    return existing.stripe_customer_id;
  }

  const customer = await stripe.customers.create({
    email: user.email,
    name: user.name || undefined,
    metadata: { userId: String(user.id) },
  });

  await pool.query(
    `INSERT INTO user_subscriptions (user_id, plan_id, billing_interval, status, stripe_customer_id)
     VALUES (?, 'free', 'monthly', 'active', ?)
     ON DUPLICATE KEY UPDATE stripe_customer_id = COALESCE(stripe_customer_id, VALUES(stripe_customer_id))`,
    [user.id, customer.id]
  );

  return customer.id;
}

async function upsertUserSubscription({
  userId,
  planId,
  interval,
  status,
  stripeCustomerId,
  stripeSubscriptionId,
  stripePriceId,
  periodStart,
  periodEnd,
  cancelAtPeriodEnd,
}) {
  await pool.query(
    `INSERT INTO user_subscriptions (
      user_id, plan_id, billing_interval, status,
      stripe_customer_id, stripe_subscription_id, stripe_price_id,
      current_period_start, current_period_end, cancel_at_period_end
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      plan_id = VALUES(plan_id),
      billing_interval = VALUES(billing_interval),
      status = VALUES(status),
      stripe_customer_id = COALESCE(VALUES(stripe_customer_id), stripe_customer_id),
      stripe_subscription_id = VALUES(stripe_subscription_id),
      stripe_price_id = VALUES(stripe_price_id),
      current_period_start = VALUES(current_period_start),
      current_period_end = VALUES(current_period_end),
      cancel_at_period_end = VALUES(cancel_at_period_end)`,
    [
      userId,
      planId,
      interval,
      status,
      stripeCustomerId || null,
      stripeSubscriptionId || null,
      stripePriceId || null,
      periodStart || null,
      periodEnd || null,
      cancelAtPeriodEnd ? 1 : 0,
    ]
  );
}

exports.getPlans = async (req, res) => {
  res.status(200).json({
    plans: Object.values(PLANS).map((p) => ({
      id: p.id,
      name: p.name,
      tagline: p.tagline,
      rank: p.rank,
      monthlyPrice: p.monthlyAmountCents / 100,
      yearlyPrice: p.yearlyAmountCents / 100,
    })),
  });
};

exports.getSubscriptionStatus = async (req, res) => {
  try {
    let subscription = await getUserSubscriptionRecord(req.user.id);

    // Backfill period dates from Stripe if missing on an existing paid subscription
    if (
      subscription?.stripe_subscription_id &&
      (!subscription.current_period_end || !subscription.current_period_start)
    ) {
      try {
        const stripe = getStripeClient();
        const stripeSub = await stripe.subscriptions.retrieve(subscription.stripe_subscription_id);
        const period = getSubscriptionPeriod(stripeSub);
        if (period.start || period.end) {
          await pool.query(
            `UPDATE user_subscriptions
             SET current_period_start = COALESCE(?, current_period_start),
                 current_period_end = COALESCE(?, current_period_end),
                 status = COALESCE(?, status),
                 cancel_at_period_end = ?
             WHERE user_id = ?`,
            [
              period.start,
              period.end,
              stripeSub.status || null,
              stripeSub.cancel_at_period_end ? 1 : 0,
              req.user.id,
            ]
          );
          subscription = await getUserSubscriptionRecord(req.user.id);
        }
      } catch (syncErr) {
        console.warn('Unable to backfill subscription period from Stripe:', syncErr.message);
      }
    }

    const [payments] = await pool.query(
      `SELECT id, plan_id, billing_interval, amount, currency, payment_type, status, paid_at, created_at
       FROM plan_payments
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT 20`,
      [req.user.id]
    );

    res.status(200).json({
      subscription,
      plan: getPlanConfig(subscription.plan_id) || PLANS.free,
      payments: payments.map((p) => ({
        ...p,
        amount: Number(p.amount || 0),
      })),
    });
  } catch (error) {
    console.error('Error fetching billing subscription:', error);
    res.status(500).json({ error: 'Failed to fetch subscription status' });
  }
};

exports.selectFreePlan = async (req, res) => {
  try {
    const existing = await getUserSubscriptionRecord(req.user.id);
    if (existing?.stripe_subscription_id && ['active', 'trialing'].includes(existing.status)) {
      return res.status(400).json({
        error: 'You currently have an active paid subscription. Cancel it via the billing portal first.',
      });
    }

    await upsertUserSubscription({
      userId: req.user.id,
      planId: 'free',
      interval: 'monthly',
      status: 'active',
      stripeCustomerId: existing?.stripe_customer_id,
      stripeSubscriptionId: null,
      stripePriceId: null,
      periodStart: null,
      periodEnd: null,
      cancelAtPeriodEnd: false,
    });

    const subscription = await getUserSubscriptionRecord(req.user.id);
    res.status(200).json({ message: 'Free plan activated', subscription });
  } catch (error) {
    console.error('Error selecting free plan:', error);
    res.status(500).json({ error: 'Failed to activate free plan' });
  }
};

exports.createCheckoutSession = async (req, res) => {
  try {
    const {
      planId,
      billingInterval = 'monthly',
      paymentType = 'subscription',
      returnPath = '/select-plan',
      uiMode = 'hosted',
      returnUrl,
      successUrl,
      cancelUrl,
    } = req.body;

    if (!VALID_PLAN_IDS.includes(planId) || planId === 'free') {
      return res.status(400).json({ error: 'Please select a valid paid plan (personal-pro or family-business).' });
    }
    if (!VALID_INTERVALS.includes(billingInterval)) {
      return res.status(400).json({ error: 'billingInterval must be monthly or yearly.' });
    }

    const plan = getPlanConfig(planId);
    const existing = await getUserSubscriptionRecord(req.user.id);
    if (
      paymentType === 'subscription' &&
      existing?.stripe_subscription_id &&
      ['active', 'trialing'].includes(existing.status)
    ) {
      return res.status(400).json({
        error: 'You already have an active subscription. Manage or upgrade it from Billing.',
      });
    }

    const stripe = getStripeClient();
    const customerId = await ensureStripeCustomer(stripe, req.user);
    const frontendUrl = getPrimaryFrontendUrl();
    const safeReturnPath =
      returnPath === '/profile' || returnPath === '/billing' ? returnPath : '/select-plan';

    const baseSessionParams = {
      customer: customerId,
      mode: 'subscription',
      currency: 'usd',
      adaptive_pricing: { enabled: false },
      allowed_payment_method_types: ['card', 'us_bank_account'],
      line_items: [buildLineItem(plan, billingInterval)],
      metadata: {
        userId: String(req.user.id),
        planId,
        billingInterval,
        paymentType,
      },
      subscription_data: {
        metadata: {
          userId: String(req.user.id),
          planId,
          billingInterval,
        },
      },
    };

    if (uiMode === 'embedded') {
      const session = await stripe.checkout.sessions.create({
        ...baseSessionParams,
        ui_mode: 'embedded_page',
        return_url:
          returnUrl ||
          `${frontendUrl}${safeReturnPath}?session_id={CHECKOUT_SESSION_ID}`,
      });

      return res.status(200).json({
        sessionId: session.id,
        clientSecret: session.client_secret,
      });
    }

    const session = await stripe.checkout.sessions.create({
      ...baseSessionParams,
      branding_settings: {
        display_name: 'moneylog',
        button_color: '#159A1D',
        border_style: 'rounded',
        font_family: 'inter',
        logo: {
          type: 'url',
          url: 'https://moneylog.com/logo/logo_text.png',
        },
      },
      success_url:
        successUrl ||
        `${frontendUrl}${safeReturnPath}?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: cancelUrl || `${frontendUrl}${safeReturnPath}?canceled=1`,
    });

    res.status(200).json({
      sessionId: session.id,
      url: session.url,
    });
  } catch (error) {
    console.error('Error creating Stripe checkout session:', error);
    res.status(500).json({ error: error.message || 'Failed to create checkout session' });
  }
};

exports.verifyCheckoutSession = async (req, res) => {
  try {
    const { sessionId } = req.body;
    if (!sessionId) {
      return res.status(400).json({ error: 'sessionId is required' });
    }

    const stripe = getStripeClient();
    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ['subscription'],
    });

    const sessionUserId = session.metadata?.userId;
    if (sessionUserId && String(sessionUserId) !== String(req.user.id)) {
      return res.status(403).json({ error: 'Forbidden: session does not belong to this user' });
    }

    if (session.payment_status !== 'paid' && session.status !== 'complete') {
      return res.status(400).json({ error: 'Payment has not completed yet', status: session.payment_status });
    }

    const stripeSub = session.subscription;
    const planId = session.metadata?.planId || 'personal-pro';
    const interval = session.metadata?.billingInterval || 'monthly';
    const priceId = stripeSub?.items?.data?.[0]?.price?.id || null;
    const period = getSubscriptionPeriod(stripeSub);

    await upsertUserSubscription({
      userId: req.user.id,
      planId,
      interval,
      status: stripeSub?.status || 'active',
      stripeCustomerId: typeof session.customer === 'string' ? session.customer : session.customer?.id,
      stripeSubscriptionId: typeof stripeSub === 'string' ? stripeSub : stripeSub?.id,
      stripePriceId: priceId,
      periodStart: period.start,
      periodEnd: period.end,
      cancelAtPeriodEnd: Boolean(stripeSub?.cancel_at_period_end),
    });

    if (session.amount_total !== null && session.amount_total !== undefined) {
      const [subRow] = await pool.query('SELECT id FROM user_subscriptions WHERE user_id = ?', [req.user.id]);
      const invoiceId = typeof session.invoice === 'string' ? session.invoice : session.invoice?.id || null;
      await pool.query(
        `INSERT IGNORE INTO plan_payments (
          user_id, user_subscription_id, plan_id, billing_interval,
          stripe_invoice_id, stripe_checkout_session_id,
          amount, currency, payment_type, status, paid_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', NOW())`,
        [
          req.user.id,
          subRow[0]?.id || null,
          planId,
          interval,
          invoiceId,
          session.id,
          Number(session.amount_total) / 100,
          session.currency || 'usd',
          session.metadata?.paymentType || 'subscription',
        ]
      );
    }

    const subscription = await getUserSubscriptionRecord(req.user.id);
    res.status(200).json({ message: 'Subscription verified', subscription });
  } catch (error) {
    console.error('Error verifying checkout session:', error);
    res.status(500).json({ error: error.message || 'Failed to verify checkout session' });
  }
};

exports.upgradePlan = async (req, res) => {
  try {
    const { planId, billingInterval = 'monthly' } = req.body;
    if (!VALID_PLAN_IDS.includes(planId) || planId === 'free') {
      return res.status(400).json({ error: 'Please select a valid paid plan to upgrade to.' });
    }
    if (!VALID_INTERVALS.includes(billingInterval)) {
      return res.status(400).json({ error: 'billingInterval must be monthly or yearly.' });
    }

    const existing = await getUserSubscriptionRecord(req.user.id);
    if (!existing?.stripe_subscription_id || !['active', 'trialing'].includes(existing.status)) {
      // No active Stripe subscription yet — start Checkout instead
      req.body.paymentType = 'upgrade';
      return exports.createCheckoutSession(req, res);
    }

    const stripe = getStripeClient();
    const stripeSub = await stripe.subscriptions.retrieve(existing.stripe_subscription_id);
    const currentItemId = stripeSub.items?.data?.[0]?.id;
    if (!currentItemId) {
      return res.status(400).json({ error: 'Unable to find active subscription item to upgrade.' });
    }

    const plan = getPlanConfig(planId);
    const lineItem = buildLineItem(plan, billingInterval);

    const updatedSub = await stripe.subscriptions.update(existing.stripe_subscription_id, {
      items: [{ id: currentItemId, ...lineItem }],
      proration_behavior: 'create_prorations',
      metadata: {
        userId: String(req.user.id),
        planId,
        billingInterval,
      },
    });

    const updatedPeriod = getSubscriptionPeriod(updatedSub);
    await upsertUserSubscription({
      userId: req.user.id,
      planId,
      interval: billingInterval,
      status: updatedSub.status,
      stripeCustomerId: existing.stripe_customer_id,
      stripeSubscriptionId: updatedSub.id,
      stripePriceId: updatedSub.items?.data?.[0]?.price?.id || null,
      periodStart: updatedPeriod.start,
      periodEnd: updatedPeriod.end,
      cancelAtPeriodEnd: Boolean(updatedSub.cancel_at_period_end),
    });

    const subscription = await getUserSubscriptionRecord(req.user.id);
    res.status(200).json({ message: 'Plan upgraded successfully', subscription });
  } catch (error) {
    console.error('Error upgrading plan:', error);
    res.status(500).json({ error: error.message || 'Failed to upgrade plan' });
  }
};

exports.createPortalSession = async (req, res) => {
  try {
    const stripe = getStripeClient();
    const customerId = await ensureStripeCustomer(stripe, req.user);
    const frontendUrl = getPrimaryFrontendUrl();

    const portalSession = await stripe.billingPortal.sessions.create({
      customer: customerId,
      return_url: req.body?.returnUrl || `${frontendUrl}/profile`,
    });

    res.status(200).json({ url: portalSession.url });
  } catch (error) {
    console.error('Error creating billing portal session:', error);
    res.status(500).json({ error: error.message || 'Failed to open billing portal' });
  }
};

exports.cancelSubscription = async (req, res) => {
  try {
    const existing = await getUserSubscriptionRecord(req.user.id);
    if (!existing?.stripe_subscription_id) {
      return res.status(400).json({ error: 'No active paid subscription to cancel.' });
    }

    const stripe = getStripeClient();
    const updatedSub = await stripe.subscriptions.update(existing.stripe_subscription_id, {
      cancel_at_period_end: true,
    });

    await pool.query(
      'UPDATE user_subscriptions SET cancel_at_period_end = 1 WHERE user_id = ?',
      [req.user.id]
    );

    res.status(200).json({
      message: 'Subscription will cancel at the end of the current billing period.',
      cancel_at_period_end: Boolean(updatedSub.cancel_at_period_end),
      current_period_end: toMysqlDatetime(updatedSub.current_period_end),
    });
  } catch (error) {
    console.error('Error canceling subscription:', error);
    res.status(500).json({ error: error.message || 'Failed to cancel subscription' });
  }
};

exports.handleStripeWebhook = async (req, res) => {
  const sig = req.headers['stripe-webhook-signature'] || req.headers['stripe-signature'];
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  let event;
  try {
    const stripe = getStripeClient();
    if (webhookSecret && sig) {
      event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } else if (process.env.NODE_ENV !== 'production') {
      event = Buffer.isBuffer(req.body) ? JSON.parse(req.body.toString('utf8')) : req.body;
    } else {
      return res.status(400).json({ error: 'Missing Stripe webhook signature or secret' });
    }
  } catch (err) {
    console.error('Stripe webhook signature verification failed:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const userId = session.metadata?.userId;
        if (userId && session.mode === 'subscription') {
          const stripe = getStripeClient();
          const stripeSub = session.subscription
            ? await stripe.subscriptions.retrieve(session.subscription)
            : null;
          const period = getSubscriptionPeriod(stripeSub);
          await upsertUserSubscription({
            userId: Number(userId),
            planId: session.metadata?.planId || 'personal-pro',
            interval: session.metadata?.billingInterval || 'monthly',
            status: stripeSub?.status || 'active',
            stripeCustomerId: session.customer,
            stripeSubscriptionId: stripeSub?.id || session.subscription,
            stripePriceId: stripeSub?.items?.data?.[0]?.price?.id || null,
            periodStart: period.start,
            periodEnd: period.end,
            cancelAtPeriodEnd: Boolean(stripeSub?.cancel_at_period_end),
          });
        }
        break;
      }

      case 'invoice.paid': {
        const invoice = event.data.object;
        const customerId = invoice.customer;
        const [subRows] = await pool.query(
          'SELECT id, user_id, plan_id, billing_interval FROM user_subscriptions WHERE stripe_customer_id = ? LIMIT 1',
          [customerId]
        );
        if (subRows.length > 0) {
          const sub = subRows[0];
          const linePeriod = invoice.lines?.data?.[0]?.period;
          await pool.query(
            `UPDATE user_subscriptions
             SET status = 'active',
                 current_period_start = COALESCE(?, current_period_start),
                 current_period_end = COALESCE(?, current_period_end)
             WHERE id = ?`,
            [toMysqlDatetime(linePeriod?.start), toMysqlDatetime(linePeriod?.end), sub.id]
          );

          await pool.query(
            `INSERT IGNORE INTO plan_payments (
              user_id, user_subscription_id, plan_id, billing_interval,
              stripe_invoice_id, stripe_payment_intent_id,
              amount, currency, payment_type, status, paid_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'subscription', 'paid', NOW())`,
            [
              sub.user_id,
              sub.id,
              sub.plan_id,
              sub.billing_interval,
              invoice.id,
              invoice.payment_intent || null,
              Number(invoice.amount_paid || 0) / 100,
              invoice.currency || 'usd',
            ]
          );
        }
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = event.data.object;
        await pool.query(
          `UPDATE user_subscriptions SET status = 'past_due' WHERE stripe_customer_id = ?`,
          [invoice.customer]
        );
        break;
      }

      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const stripeSub = event.data.object;
        const priceId = stripeSub.items?.data?.[0]?.price?.id;
        const resolved = resolvePlanByPriceId(priceId);
        const period = getSubscriptionPeriod(stripeSub);
        const planId =
          event.type === 'customer.subscription.deleted'
            ? 'free'
            : stripeSub.metadata?.planId || resolved?.planId;
        const interval = stripeSub.metadata?.billingInterval || resolved?.interval;

        await pool.query(
          `UPDATE user_subscriptions
           SET status = ?,
               plan_id = COALESCE(?, plan_id),
               billing_interval = COALESCE(?, billing_interval),
               stripe_price_id = COALESCE(?, stripe_price_id),
               current_period_start = COALESCE(?, current_period_start),
               current_period_end = COALESCE(?, current_period_end),
               cancel_at_period_end = ?
           WHERE stripe_subscription_id = ? OR stripe_customer_id = ?`,
          [
            event.type === 'customer.subscription.deleted' ? 'canceled' : stripeSub.status,
            planId || null,
            interval || null,
            priceId || null,
            period.start,
            period.end,
            stripeSub.cancel_at_period_end ? 1 : 0,
            stripeSub.id,
            stripeSub.customer,
          ]
        );
        break;
      }

      default:
        break;
    }

    res.status(200).json({ received: true });
  } catch (error) {
    console.error('Error processing Stripe webhook:', error);
    res.status(500).json({ error: 'Webhook processing failed' });
  }
};
