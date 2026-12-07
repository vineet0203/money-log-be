const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { Configuration, PlaidApi, PlaidEnvironments } = require("plaid");
const { pool } = require("../config/db");
const { syncTransactionsForItem, syncLiabilitiesForItem } = require("../services/plaidServices");

const plaidConfig = new Configuration({
  basePath: PlaidEnvironments[process.env.PLAID_ENV || "sandbox"],
  baseOptions: {
    headers: {
      "PLAID-CLIENT-ID": process.env.PLAID_CLIENT_ID,
      "PLAID-SECRET": process.env.PLAID_SECRET,
    },
  },
});
const plaidClient = new PlaidApi(plaidConfig);
const keyCache = new Map();

/**
 * Verifies Plaid webhook ES256 JWT signature (`Plaid-Verification`) and SHA-256 body hash.
 */
async function verifyPlaidWebhookSignature(req) {
  const signedJwt = req.headers["plaid-verification"];

  if (!signedJwt) {
    if (process.env.NODE_ENV === "development" && process.env.ALLOW_UNSIGNED_PLAID_WEBHOOKS === "true") {
      return true;
    }
    return false;
  }

  const decoded = jwt.decode(signedJwt, { complete: true });
  const header = decoded?.header;
  if (!header || header.alg !== "ES256" || !header.kid) {
    return false;
  }

  let publicKey = keyCache.get(header.kid);
  if (!publicKey) {
    const keyRes = await plaidClient.webhookVerificationKeyGet({ key_id: header.kid });
    const jwk = keyRes.data?.key;
    if (!jwk || jwk.expired_at) {
      return false;
    }
    publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
    keyCache.set(header.kid, publicKey);
  }

  const verifiedPayload = jwt.verify(signedJwt, publicKey, {
    algorithms: ["ES256"],
    maxAge: "5m",
  });

  if (!verifiedPayload?.request_body_sha256 || !req.rawBody) {
    return false;
  }

  const computedHash = crypto
    .createHash("sha256")
    .update(req.rawBody)
    .digest("hex");

  const expectedBuf = Buffer.from(String(verifiedPayload.request_body_sha256), "utf8");
  const computedBuf = Buffer.from(computedHash, "utf8");
  return expectedBuf.length === computedBuf.length && crypto.timingSafeEqual(expectedBuf, computedBuf);
}

exports.handlePlaidWebhook = async (req, res) => {
  try {
    const isVerified = await verifyPlaidWebhookSignature(req);
    if (!isVerified) {
      return res.status(401).json({ error: "Invalid or missing Plaid webhook signature" });
    }
  } catch (sigErr) {
    console.error("Plaid webhook signature verification failed:", sigErr.message);
    return res.status(401).json({ error: "Invalid Plaid webhook signature" });
  }

  const payload = req.body || {};
  const { webhook_type, webhook_code, item_id, asset_report_id } = payload;

  console.log("🔔 Plaid webhook:", webhook_type, webhook_code, item_id || asset_report_id);

  // Respond immediately — Plaid must get 200 fast, never make it wait on sync work
  res.status(200).json({ received: true });

  try {
    switch (webhook_type) {
      case 'TRANSACTIONS': {
        if (webhook_code !== 'SYNC_UPDATES_AVAILABLE') break;
        const [rows] = await pool.query(
          "SELECT id, access_token, transaction_cursor, user_id FROM plaid_items WHERE item_id = ?",
          [item_id]
        );
        if (rows.length === 0) {
          console.warn(`Webhook for unknown item_id: ${item_id}`);
          break;
        }
        await syncTransactionsForItem(rows[0]);
        break;
      }

      case 'LIABILITIES': {
        if (webhook_code !== 'DEFAULT_UPDATE') break;
        const [rows] = await pool.query(
          "SELECT id, access_token, user_id FROM plaid_items WHERE item_id = ?",
          [item_id]
        );
        if (rows.length === 0) {
          console.warn(`Webhook for unknown item_id: ${item_id}`);
          break;
        }
        await syncLiabilitiesForItem(rows[0]);
        break;
      }

      case 'ASSETS': {
        if (webhook_code === 'PRODUCT_READY') {
          await pool.query(
            "UPDATE asset_reports SET status = 'ready', ready_at = NOW() WHERE asset_report_id = ?",
            [asset_report_id]
          );
        } else if (webhook_code === 'ERROR') {
          await pool.query(
            "UPDATE asset_reports SET status = 'error' WHERE asset_report_id = ?",
            [asset_report_id]
          );
        }
        break;
      }

      case 'ITEM': {
        if (webhook_code === 'ERROR' && payload.error && payload.error.error_code === 'ITEM_LOGIN_REQUIRED') {
          await pool.query(
            "UPDATE plaid_items SET status = 'login_required' WHERE item_id = ?",
            [item_id]
          );
          console.warn(`Item ${item_id} requires re-authentication.`);
        }
        break;
      }

      default:
        break;
    }
  } catch (err) {
    // Response already sent — just log; don't let this crash the process
    console.error("Error processing webhook payload:", err.response?.data || err.message);
  }
};
