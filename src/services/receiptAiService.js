const {
  buildImageContentPart,
  buildPdfContentPart,
  generateJsonCompletion,
} = require('./aiService');
const { getNowDateAndTime, normalizeTimeTo24h } = require('./duplicateService');
const { US_CANADA_PAYMENT_METHODS } = require('../config/defaults');

/**
 * Extracts structured receipt details using the shared OpenAI service.
 */
async function extractReceiptWithAI({ filePath, mimeType, categories = [] }) {
  const categoryListText = categories
    .map((c) => `- id=${c.id}, name="${c.name}"`)
    .join('\n');

  const { date: todayStr, time: nowTimeStr } = getNowDateAndTime();

  const systemPrompt = `You are a precision financial receipt & invoice OCR parser for moneylog.
Carefully inspect the entire image/PDF and return ONLY a valid JSON object with this exact shape:
{
  "isReceipt": boolean (true ONLY if this is a genuine receipt, invoice, bill, payment confirmation, bank/card slip, or financial payout; false if blank, a photo of clothing/products/objects/people/scenery, or an unrelated document),
  "rejectionReason": "string | null (when isReceipt is false, a concise 1-sentence user-friendly explanation of why it was rejected, e.g. 'This image appears to be clothing rather than a receipt or payment document.'; null when isReceipt is true)",
  "merchantName": "string (store, vendor, or business name; concise, corrected only for obvious font artifacts)",
  "amount": number (final grand total paid at the bottom of the receipt; 0 if truly unreadable)",
  "receiptDate": "YYYY-MM-DD (use ${todayStr} ONLY if no date is visible anywhere)",
  "receiptTime": "HH:mm:ss in 24-hour format (e.g. 2:35 PM -> 14:35:00, 12:05 AM -> 00:05:00, 12:05 PM -> 12:05:00; use ${nowTimeStr} or null if no time is visible)",
  "type": "expense" | "income",
  "matchedCategoryId": number | null,
  "suggestedCategoryName": "string (concise category name when matchedCategoryId is null)",
  "suggestedCategoryColor": "string (hex color like #159A1D, #F97316, #3B82F6)",
  "paymentMethod": "string | null (e.g. Visa •••• 4821, Cash, Apple Pay, Online Card Payment)",
  "accountName": "string | null (payer / account / cardholder name if visible)",
  "transactionId": "string | null (transaction ID, receipt #, invoice #, or reference # if visible)",
  "subtotal": number | null,
  "taxAmount": number | null,
  "discountAmount": number | null,
  "lineItems": [{ "name": "string", "qty": number, "price": number }],
  "notes": "string | null",
  "confidence": {
    "level": "high" | "medium" | "low",
    "score": number (your honest 0-100 confidence in the extracted data based purely on image clarity, completeness, and consistency),
    "reason": "string (short 1-sentence explanation of why you gave this confidence, e.g. 'Clear digital receipt with all totals legible' or 'Blurry photo, missing date, and conflicting subtotal/total lines')"
  }
}

User's existing categories:
${categoryListText || '(none yet)'}

Extraction Rules:
0. DOCUMENT VALIDATION:
   - Set "isReceipt" to false and provide a clear "rejectionReason" if the image/PDF is blank, completely unreadable, or NOT a receipt, invoice, bill, or payment/payout document (for example: a photo of clothes, food, people, objects, screenshots of non-payment apps, or unrelated text).
   - If it IS a receipt/invoice/payment document (even if slightly blurry or cropped), set "isReceipt" to true and "rejectionReason" to null.
1. ACCURACY & GARBLED/BLURRY IMAGES:
   - Read every printed line carefully, especially the bottom totals section (SUBTOTAL, TAX/GST/HST, DISCOUNT, TOTAL / TOTAL PAID / AMOUNT DUE).
   - If the photo is blurry, cropped, occluded (e.g. finger covering text), or contains distorted/AI-generated/conflicting text (e.g. duplicate subtotals, misspelled words, letters inside prices like "$10.0M", or totals that don't match items):
     • Do NOT fabricate missing digits, dates, or payment methods.
     • Use the final bottom-most total line visible for "amount".
     • Lower "confidence.level" to "low" or "medium", lower "confidence.score", and clearly explain the issues in "confidence.reason" and "notes".
2. DATE & TIME FORMAT (US/Canada default):
   - For ambiguous numeric dates like 12/03/2026, ALWAYS interpret as MM/DD/YYYY (month/day/year -> 2026-12-03) unless the first number is > 12 or the receipt clearly indicates a non-US/Canada country/currency (e.g. UK, India, EU).
   - If a time is printed (12-hour with AM/PM OR 24-hour format), ALWAYS convert to 24-hour "HH:mm:ss" for "receiptTime" (e.g. "2:35 PM" -> "14:35:00", "12:05 AM" -> "00:05:00", "12:05 PM" -> "12:05:00", "09:15" -> "09:15:00").
   - If no date is visible, use "${todayStr}" and mention "No date visible on receipt" in "confidence.reason" or "notes".
   - If no time is visible, return null for "receiptTime".
3. CATEGORY:
   - Set "matchedCategoryId" ONLY to an existing category id above whose name fits the receipt (categories are shared across both expense and income).
   - Otherwise set "matchedCategoryId" to null and provide a clean "suggestedCategoryName" (e.g. "Groceries", "Fuel & Gas", "Dining Out", "Utilities", "Healthcare", "Travel", "Office Supplies").
4. TYPE & PAYMENT METHOD:
   - Default "type" to "expense" unless the document is clearly a payout, salary, invoice earned, or refund received.
   - For "paymentMethod", ALWAYS prioritize the actual tender/payment line (e.g. "Tender Mode", "Payment Mode", "Paid By", "Payment Method", "Cash", "Change Due", card last 4) over any QR/promotional "Scan & Pay", "Instant Payment", or "Accepted Payment Methods" footer box.
   - Prefer matching one of these standard names when applicable: ${US_CANADA_PAYMENT_METHODS.join(', ')}.
5. NOTES:
   - Include ANY other useful information printed on the receipt that isn't already covered by the structured fields above (for example: store phone/address, order/PO/invoice #, cashier, tip, shipping/delivery fee, promo code, loyalty points, return/warranty policy, card last 4 digits, or warnings about blurry/missing/conflicting text).
   - Format each extra detail cleanly as short "Label: value" lines separated by newlines (no walls of text).
   - Do NOT repeat Account, Txn ID, Subtotal, Tax/GST, Discount, Total, or Items in "notes" since those are formatted automatically from the structured fields.
6. CONFIDENCE (self-reported by you, NOT calculated):
   - "high" (80-100): Crisp image/PDF, clear merchant, date, and totals with no contradictions.
   - "medium" (50-79): Mostly readable, minor blur/crop, missing date or payment method, or slight ambiguity.
   - "low" (0-49): Heavily blurred, occluded, garbled/corrupted text, missing/contradictory totals, or likely altered/synthetic receipt.`;

  const isPdf = mimeType === 'application/pdf';
  const filePart = isPdf
    ? buildPdfContentPart(filePath, 'receipt.pdf')
    : await buildImageContentPart(filePath);

  const parsed = await generateJsonCompletion({
    systemPrompt,
    userContent: [
      { type: 'text', text: 'Parse this receipt and return the JSON object.' },
      filePart,
    ],
    model: process.env.OPENAI_RECEIPT_MODEL || process.env.OPENAI_MODEL || 'gpt-4o-mini',
    temperature: 0.1,
  });

  const normalizedType = parsed.type === 'income' ? 'income' : 'expense';
  const parsedAmount = Number(parsed.amount);
  const amount =
    Number.isFinite(parsedAmount) && parsedAmount >= 0
      ? Number(parsedAmount.toFixed(2))
      : 0;

  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(String(parsed.receiptDate || ''))
    ? String(parsed.receiptDate)
    : todayStr;
  const normalizedReceiptTime = normalizeTimeTo24h(parsed.receiptTime) || nowTimeStr;

  let matchedCategory = categories.find(
    (c) => Number(c.id) === Number(parsed.matchedCategoryId)
  );
  if (!matchedCategory && parsed.suggestedCategoryName) {
    const targetName = String(parsed.suggestedCategoryName).trim().toLowerCase();
    matchedCategory = categories.find(
      (c) => c.name.trim().toLowerCase() === targetName
    );
  }

  const matchedCategoryId = matchedCategory ? Number(matchedCategory.id) : null;
  const suggestedNewCategory =
    !matchedCategory && parsed.suggestedCategoryName
      ? {
          name: String(parsed.suggestedCategoryName).trim().slice(0, 100),
          type: normalizedType,
          color: /^#[0-9A-Fa-f]{6}$/.test(String(parsed.suggestedCategoryColor || ''))
            ? String(parsed.suggestedCategoryColor)
            : '#159A1D',
        }
      : null;

  const lineItems = Array.isArray(parsed.lineItems)
    ? parsed.lineItems.slice(0, 50).map((li) => ({
        name: String(li?.name || 'Item').slice(0, 150),
        qty: Number(li?.qty) > 0 ? Number(li.qty) : 1,
        price: Number.isFinite(Number(li?.price)) ? Number(Number(li.price).toFixed(2)) : 0,
      }))
    : [];

  const parsedSubtotal = Number(parsed.subtotal);
  const subtotal =
    parsed.subtotal !== null && parsed.subtotal !== undefined && Number.isFinite(parsedSubtotal)
      ? Number(parsedSubtotal.toFixed(2))
      : null;

  const parsedTax = Number(parsed.taxAmount);
  const taxAmount =
    parsed.taxAmount !== null && parsed.taxAmount !== undefined && Number.isFinite(parsedTax)
      ? Number(parsedTax.toFixed(2))
      : null;

  const parsedDiscount = Number(parsed.discountAmount);
  const discountAmount =
    parsed.discountAmount !== null &&
    parsed.discountAmount !== undefined &&
    Number.isFinite(parsedDiscount)
      ? Number(parsedDiscount.toFixed(2))
      : null;

  const sections = [];

  const metaLines = [];
  if (parsed.accountName) metaLines.push(`Account: ${String(parsed.accountName).trim()}`);
  if (parsed.transactionId) metaLines.push(`Txn ID: ${String(parsed.transactionId).trim()}`);
  if (metaLines.length > 0) sections.push(metaLines.join('\n'));

  const totalLines = [];
  if (subtotal !== null) totalLines.push(`Subtotal: $${subtotal.toFixed(2)}`);
  if (taxAmount !== null) totalLines.push(`Tax / GST: $${taxAmount.toFixed(2)}`);
  if (discountAmount !== null) totalLines.push(`Discount: $${discountAmount.toFixed(2)}`);
  if (totalLines.length > 0) {
    totalLines.push(`Total: $${amount.toFixed(2)}`);
    sections.push(totalLines.join('\n'));
  }

  if (lineItems.length > 0) {
    const itemLines = lineItems
      .slice(0, 8)
      .map((li) => `• ${li.name}${li.qty > 1 ? ` × ${li.qty}` : ''} — $${li.price.toFixed(2)}`);
    if (lineItems.length > 8) {
      itemLines.push(`• +${lineItems.length - 8} more item${lineItems.length - 8 === 1 ? '' : 's'}`);
    }
    sections.push(`Items:\n${itemLines.join('\n')}`);
  }

  if (parsed.notes && String(parsed.notes).trim()) {
    sections.push(String(parsed.notes).trim());
  }

  const finalNotes = sections.length > 0 ? sections.join('\n\n').slice(0, 1000) : null;

  const rawConf = parsed.confidence && typeof parsed.confidence === 'object' ? parsed.confidence : null;
  const confLevel =
    rawConf && (rawConf.level === 'high' || rawConf.level === 'medium' || rawConf.level === 'low')
      ? rawConf.level
      : null;
  const rawScore = rawConf ? Number(rawConf.score) : NaN;
  const confScore =
    Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : null;
  const confReason =
    rawConf && typeof rawConf.reason === 'string' && rawConf.reason.trim()
      ? rawConf.reason.trim().slice(0, 240)
      : null;
  const confidence = confLevel
    ? { level: confLevel, score: confScore, reason: confReason }
    : null;

  const isReceipt = parsed.isReceipt !== false;
  const rejectionReason =
    !isReceipt && parsed.rejectionReason && String(parsed.rejectionReason).trim()
      ? String(parsed.rejectionReason).trim().slice(0, 240)
      : !isReceipt
      ? 'This file does not appear to be a receipt, invoice, or payment document.'
      : null;

  return {
    isReceipt,
    rejectionReason,
    merchantName: String(parsed.merchantName || 'Scanned Receipt').trim().slice(0, 255),
    amount,
    receiptDate: validDate,
    receiptTime: normalizedReceiptTime,
    type: normalizedType,
    matchedCategoryId,
    suggestedNewCategory,
    paymentMethod: parsed.paymentMethod ? String(parsed.paymentMethod).trim().slice(0, 100) : null,
    taxAmount,
    lineItems,
    notes: finalNotes,
    confidence,
    rawAi: parsed,
  };
}

module.exports = {
  extractReceiptWithAI,
};
