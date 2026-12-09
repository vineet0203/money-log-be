const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const { pool } = require('../config/db');

dayjs.extend(utc);
dayjs.extend(timezone);

/**
 * Normalizes any Date or string to 'YYYY-MM-DD'
 */
function toDateString(d) {
  if (!d) return null;
  if (d instanceof Date) {
    return isNaN(d.getTime()) ? null : d.toISOString().split('T')[0];
  }
  const str = String(d).trim().split('T')[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
  return str;
}

/**
 * Calculates the next due date following `currentDateStr` according to rule recurrence rules.
 * Handles end-of-month clamping (e.g. 31st clamped to 28/29/30).
 *
 * @param {string} currentDateStr - 'YYYY-MM-DD'
 * @param {object} rule - { frequency, interval_count, by_month_day, by_weekday }
 * @returns {string} nextDateStr - 'YYYY-MM-DD'
 */
function computeNextDate(currentDateStr, rule = {}) {
  const normalized = toDateString(currentDateStr);
  if (!normalized) {
    throw new Error('Invalid date provided for recurrence calculation');
  }
  const [y, m, d] = normalized.split('-').map(Number);
  const checkDt = new Date(Date.UTC(y, m - 1, d));
  if (checkDt.getUTCFullYear() !== y || checkDt.getUTCMonth() !== m - 1 || checkDt.getUTCDate() !== d) {
    throw new Error('Invalid calendar date provided for recurrence calculation');
  }
  const interval = Math.max(1, parseInt(rule.interval_count, 10) || 1);
  const freq = (rule.frequency || 'monthly').toLowerCase();

  let targetYear = y;
  let targetMonth = m; // 1-12
  let targetDay = d;

  switch (freq) {
    case 'daily': {
      const dt = new Date(Date.UTC(y, m - 1, d));
      dt.setUTCDate(dt.getUTCDate() + interval);
      return dt.toISOString().split('T')[0];
    }

    case 'weekly': {
      const dt = new Date(Date.UTC(y, m - 1, d));
      dt.setUTCDate(dt.getUTCDate() + (7 * interval));
      return dt.toISOString().split('T')[0];
    }

    case 'biweekly': {
      const dt = new Date(Date.UTC(y, m - 1, d));
      dt.setUTCDate(dt.getUTCDate() + (14 * interval));
      return dt.toISOString().split('T')[0];
    }

    case 'monthly': {
      targetMonth += interval;
      while (targetMonth > 12) {
        targetMonth -= 12;
        targetYear += 1;
      }
      break;
    }

    case 'quarterly': {
      targetMonth += (3 * interval);
      while (targetMonth > 12) {
        targetMonth -= 12;
        targetYear += 1;
      }
      break;
    }

    case 'half_yearly': {
      targetMonth += (6 * interval);
      while (targetMonth > 12) {
        targetMonth -= 12;
        targetYear += 1;
      }
      break;
    }

    case 'yearly': {
      targetYear += interval;
      break;
    }

    case 'custom':
    default: {
      // Defaults to monthly stepping
      targetMonth += interval;
      while (targetMonth > 12) {
        targetMonth -= 12;
        targetYear += 1;
      }
      break;
    }
  }

  // Anchor day preference or original start day
  const anchorDay = rule.by_month_day !== undefined && rule.by_month_day !== null && rule.by_month_day > 0
    ? rule.by_month_day
    : d;

  // Clamp day to max days in target month
  const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const clampedDay = Math.min(anchorDay, daysInTargetMonth);

  const mm = String(targetMonth).padStart(2, '0');
  const dd = String(clampedDay).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
}

/**
 * Preview the next N dates for a recurrence rule without saving to DB (§2.5)
 */
function previewNextDates(rule, count = 3, userTimezone = 'UTC') {
  const result = [];
  const maxCount = Math.min(24, Math.max(1, count));

  let startStr = toDateString(rule.start_date) || dayjs().tz(userTimezone).format('YYYY-MM-DD');
  let cur = startStr;

  let totalLimit = rule.end_mode === 'after_n' && rule.occurrences_total ? rule.occurrences_total : Infinity;
  let endDate = rule.end_mode === 'on_date' && rule.end_date ? toDateString(rule.end_date) : null;

  // The start date is occurrence #1 if it's in the future or today
  let occurrencesCount = 0;

  while (result.length < maxCount && occurrencesCount < totalLimit) {
    if (endDate && cur > endDate) {
      break;
    }

    result.push(cur);
    occurrencesCount++;

    if (occurrencesCount >= totalLimit) {
      break;
    }

    cur = computeNextDate(cur, rule);
  }

  return result;
}

/**
 * Generates and materializes occurrences for a single subscription up to horizon.
 * Horizon: max(90 days ahead, next 3 occurrences).
 *
 * @param {object} subscription - The subscription row
 * @param {number} horizonDays - default 90
 * @param {number} minOccurrences - default 3
 * @param {object} db - pool or active transaction connection
 * @param {string|null} userTimezone - IANA timezone for accurate local-midnight boundaries
 */
async function materializeOccurrencesForSubscription(subscription, horizonDays = 90, minOccurrences = 3, db = pool, userTimezone = null) {
  if (subscription.status !== 'active') {
    return { created: 0, generatedThrough: subscription.generated_through };
  }

  const userId = subscription.user_id;
  const subId = subscription.id;

  // 1. Fetch existing occurrences count & last due_date
  const [existingRows] = await db.query(
    'SELECT due_date, status FROM recurring_occurrences WHERE recurring_id = ? ORDER BY due_date ASC',
    [subId]
  );

  const existingTotalCount = existingRows.length;
  const lastExistingDate = existingRows.length > 0 ? toDateString(existingRows[existingRows.length - 1].due_date) : null;

  // Evaluate horizon in the user's configured timezone (fallback UTC)
  const tz = userTimezone || subscription.timezone || 'UTC';
  let nowInTz;
  try {
    nowInTz = dayjs().tz(tz);
  } catch {
    nowInTz = dayjs().utc();
  }
  const todayStr = nowInTz.format('YYYY-MM-DD');
  const horizonDate = nowInTz.add(horizonDays, 'day').format('YYYY-MM-DD');

  const endMode = subscription.end_mode || 'never';
  const endDate = endMode === 'on_date' && subscription.end_date ? toDateString(subscription.end_date) : null;
  const totalAllowed = endMode === 'after_n' && subscription.occurrences_total ? subscription.occurrences_total : Infinity;

  // Count existing future pending occurrences (due_date >= today and status in ('due', 'missed'))
  const existingFuturePendingCount = existingRows.filter(
    r => toDateString(r.due_date) >= todayStr && (r.status === 'due' || r.status === 'missed')
  ).length;

  let currentDate = '';
  if (lastExistingDate) {
    currentDate = computeNextDate(lastExistingDate, subscription);
  } else {
    // Start with start_date so Occurrence #1 is materialized on the selected start date
    currentDate = toDateString(subscription.start_date) || toDateString(subscription.next_billing_date) || todayStr;
  }

  const toInsert = [];
  let currentTotalCount = existingTotalCount;

  while (
    (currentDate <= horizonDate || (existingFuturePendingCount + toInsert.length) < minOccurrences) &&
    currentTotalCount < totalAllowed
  ) {
    if (endDate && currentDate > endDate) {
      break;
    }

    toInsert.push(currentDate);
    currentTotalCount++;

    if (currentTotalCount >= totalAllowed) {
      break;
    }

    currentDate = computeNextDate(currentDate, subscription);
  }

  if (toInsert.length > 0) {
    const values = toInsert.map(due => [
      userId,
      subId,
      due,
      subscription.amount,
      'due'
    ]);

    await db.query(
      `INSERT IGNORE INTO recurring_occurrences (user_id, recurring_id, due_date, amount, status)
       VALUES ?`,
      [values]
    );
  }

  // Update generated_through and next_billing_date derived compatibility column
  const [allOccs] = await db.query(
    'SELECT due_date, status FROM recurring_occurrences WHERE recurring_id = ? ORDER BY due_date ASC',
    [subId]
  );

  const latestDate = allOccs.length > 0 ? toDateString(allOccs[allOccs.length - 1].due_date) : null;
  const earliestPending = allOccs.find(o => o.status === 'due' || o.status === 'missed');
  const nextBilling = earliestPending ? toDateString(earliestPending.due_date) : null;

  await db.query(
    'UPDATE subscriptions SET generated_through = ?, next_billing_date = ? WHERE id = ?',
    [latestDate, nextBilling, subId]
  );

  return {
    created: toInsert.length,
    generatedThrough: latestDate,
    nextBillingDate: nextBilling
  };
}

async function autoPostDueOccurrence(sub, occId) {
  const txConn = await pool.getConnection();
  try {
    await txConn.beginTransaction();

    const [lockedOccs] = await txConn.query(
      `SELECT * FROM recurring_occurrences
       WHERE id = ? AND recurring_id = ? AND status = 'due'
       FOR UPDATE`,
      [occId, sub.id]
    );

    if (lockedOccs.length === 0) {
      await txConn.rollback();
      return;
    }

    const occ = lockedOccs[0];
    const [txResult] = await txConn.query(
      `INSERT INTO transactions (user_id, subscription_id, title, subtitle, amount, type, date, category_id, description)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sub.user_id,
        sub.id,
        sub.name,
        'Subscription auto-post',
        occ.amount,
        sub.type || 'expense',
        occ.due_date,
        sub.category_id,
        `Auto-posted occurrence for ${sub.name} on ${toDateString(occ.due_date) || occ.due_date}`,
      ]
    );

    const [occUpd] = await txConn.query(
      `UPDATE recurring_occurrences
       SET status = 'paid', transaction_id = ?, paid_at = NOW()
       WHERE id = ? AND status = 'due'`,
      [txResult.insertId, occ.id]
    );

    if (occUpd.affectedRows === 0) {
      await txConn.rollback();
      return;
    }

    await txConn.commit();
    console.log(`[Recurring Engine] Auto-posted tx ${txResult.insertId} for rule #${sub.id} on ${occ.due_date}`);
  } catch (txErr) {
    try {
      await txConn.rollback();
    } catch (_) {
      // ignore rollback failure
    }
    console.error(`[Recurring Engine] Failed to auto-post occurrence #${occId}:`, txErr);
  } finally {
    txConn.release();
  }
}

/**
 * Hourly Cron Worker for Recurring Transactions Engine (§2.2, §2.3)
 * 1. Materializes occurrences up to 90 days for all active subscriptions.
 * 2. Auto-posts transactions for auto_post=1 subscriptions whose occurrence is due.
 * 3. Marks past-due occurrences (due_date < today) as missed for catch-up.
 */
async function processRecurringJob() {
  console.log('[Recurring Engine] Running recurring engine worker cycle...');
  const connection = await pool.getConnection();

  try {
    // Fetch all active subscriptions for active non-deleted users with user timezone
    const [subscriptions] = await connection.query(`
      SELECT s.*, u.timezone, u.name as user_name
      FROM subscriptions s
      JOIN users u ON s.user_id = u.id
      WHERE s.status = 'active'
        AND u.is_deleted = 0
        AND u.is_active = 1
    `);

    console.log(`[Recurring Engine] Processing ${subscriptions.length} active recurring rules...`);

    for (const sub of subscriptions) {
      const userTz = sub.timezone || 'UTC';
      let userToday;
      try {
        userToday = dayjs().tz(userTz).format('YYYY-MM-DD');
      } catch {
        userToday = dayjs().utc().format('YYYY-MM-DD');
      }

      // 1. Materialize occurrences up to horizon using user's timezone
      try {
        await materializeOccurrencesForSubscription(sub, 90, 3, connection, userTz);
      } catch (err) {
        console.error(`[Recurring Engine] Error materializing for subscription ${sub.id}:`, err);
      }

      // 2. Auto-Post: Isolate each transaction on its own locked connection
      if (sub.auto_post) {
        const [dueOccs] = await connection.query(
          `SELECT id FROM recurring_occurrences
           WHERE recurring_id = ? AND status = 'due' AND due_date <= ?
           ORDER BY due_date ASC`,
          [sub.id, userToday]
        );

        for (const occ of dueOccs) {
          await autoPostDueOccurrence(sub, occ.id);
        }
      }

      // 3. Catch-Up: Mark any remaining occurrences with due_date < userToday as missed
      await connection.query(
        `UPDATE recurring_occurrences 
         SET status = 'missed' 
         WHERE recurring_id = ? AND status = 'due' AND due_date < ?`,
        [sub.id, userToday]
      );

      // 4. Keep next_billing_date in sync with earliest due/missed occurrence
      const [earliestRows] = await connection.query(
        `SELECT due_date FROM recurring_occurrences 
         WHERE recurring_id = ? AND status IN ('due', 'missed') 
         ORDER BY due_date ASC LIMIT 1`,
        [sub.id]
      );

      if (earliestRows.length > 0) {
        await connection.query(
          'UPDATE subscriptions SET next_billing_date = ? WHERE id = ?',
          [toDateString(earliestRows[0].due_date), sub.id]
        );
      }
    }

    console.log('[Recurring Engine] Worker cycle completed successfully.');
  } catch (error) {
    console.error('[Recurring Engine] Cycle error:', error);
  } finally {
    connection.release();
  }
}

module.exports = {
  computeNextDate,
  previewNextDates,
  materializeOccurrencesForSubscription,
  processRecurringJob,
  toDateString,
};
