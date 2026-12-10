const crypto = require('crypto');

/**
 * Compact, stateless signed tokens for public receipt links.
 * Format: base64url("orderId.userId.expUnix") + "." + base64url(hmac[0..16])
 * No DB table needed; the link is unguessable and expires.
 */

const TTL_DAYS = Number(process.env.RECEIPT_LINK_TTL_DAYS || 90);

function getSecret() {
  const secret = process.env.RECEIPT_SHARE_SECRET || process.env.JWT_ACCESS_SECRET;
  if (!secret) throw new Error('RECEIPT_SHARE_SECRET (or JWT_ACCESS_SECRET) is not configured');
  return secret;
}

function sign(payload) {
  return crypto.createHmac('sha256', getSecret()).update(payload).digest().subarray(0, 16).toString('base64url');
}

function createReceiptToken(orderId, userId, ttlDays = TTL_DAYS) {
  const exp = Math.floor(Date.now() / 1000) + Math.round(ttlDays * 86400);
  const payload = `${orderId}.${userId}.${exp}`;
  return `${Buffer.from(payload).toString('base64url')}.${sign(payload)}`;
}

/** Returns { orderId, userId } or null when invalid/expired. */
function verifyReceiptToken(token) {
  if (typeof token !== 'string' || token.length > 200) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return null;

  const payload = Buffer.from(encoded, 'base64url').toString('utf8');
  const expected = sign(payload);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  const [orderId, userId, exp] = payload.split('.').map((n) => parseInt(n, 10));
  if (!orderId || !userId || !exp || exp < Date.now() / 1000) return null;
  return { orderId, userId };
}

module.exports = { createReceiptToken, verifyReceiptToken };
