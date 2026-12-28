const { formatDate } = require('../utils/date');

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeMediaUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('/uploads/') ||
    trimmed.startsWith('data:image/')
  ) {
    return trimmed;
  }
  return '';
}

function formatReceiptDateTime(value) {
  if (!value) return formatDate(new Date());
  const datePart = formatDate(value, '');
  const d = new Date(value);
  if (!isNaN(d.getTime()) && String(value).includes(':')) {
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${datePart} ${hh}:${mm}`;
  }
  return datePart || String(value);
}

/**
 * Renders a self-contained HTML receipt matching the PosReceipt UI across Web & Mobile.
 */
function renderPosReceiptHtml({ data = {}, settings = {}, paperWidth = '80mm' }) {
  const safePaperWidth = paperWidth === '58mm' ? '58mm' : '80mm';
  const maxWidthPx = safePaperWidth === '58mm' ? 300 : 420;
  const currencySymbol = escapeHtml(settings.currencySymbol || '$');

  const storeLogoUrl = sanitizeMediaUrl(settings.storeLogoUrl);
  const upiQrUrl = sanitizeMediaUrl(settings.upiQrImageUrl);

  const fullAddress = [
    settings.addressLine1,
    settings.addressLine2,
    [settings.city, settings.state, settings.postalCode].filter(Boolean).join(', '),
  ]
    .filter(Boolean)
    .join(', ');

  const displayDate = formatReceiptDateTime(data.date);
  const showCashier = settings.showCashierName !== false;
  const showCustomer = settings.showCustomerInfo !== false;
  const showTaxBreakdown = settings.showTaxBreakdown !== false;
  const showUpiQr = settings.showUpiQrOnReceipt !== false && Boolean(settings.upiId);

  const items = Array.isArray(data.items) ? data.items : [];
  const taxesList =
    Array.isArray(data.taxes) && data.taxes.length > 0
      ? data.taxes
      : Array.isArray(settings.taxes) && settings.taxes.length > 0
      ? settings.taxes
      : [];

  const subtotal = Number(data.subtotal || 0);
  const discountTotal = Number(data.discountTotal || 0);
  const taxTotal = Number(data.taxTotal || 0);
  const grandTotal = Number(data.grandTotal || 0);

  const barcodeWidths = [2, 1, 3, 1, 2, 4, 1, 3, 2, 1, 4, 2, 3, 1, 2, 4, 1, 3, 2, 1, 3];

  const itemsHtml =
    items.length === 0
      ? `<div class="empty-items">No items in current ticket</div>`
      : items
          .map((item, idx) => {
            const qty = Number(item.qty ?? item.quantity ?? 0);
            const price = Number(item.price ?? item.unit_price ?? 0);
            const total = Number(item.total ?? item.total_amount ?? price * qty);
            const variant =
              item.variantTitle &&
              item.variantTitle !== 'Default' &&
              item.variantTitle !== 'Standard'
                ? ` <span class="variant">(${escapeHtml(item.variantTitle)})</span>`
                : '';
            const barcode = item.barcode
              ? `<span class="no-print"> &bull; ${escapeHtml(item.barcode)}</span>`
              : '';
            return `
              <div class="item-row">
                <div class="col-idx">${idx + 1}</div>
                <div class="col-item">
                  <div class="item-name">${escapeHtml(item.name || item.item_name || '')}${variant}</div>
                  <div class="item-sub">@ ${currencySymbol}${price.toFixed(2)}${barcode}</div>
                </div>
                <div class="col-qty">${qty}</div>
                <div class="col-total">${currencySymbol}${total.toFixed(2)}</div>
              </div>
            `;
          })
          .join('');

  const taxRowsHtml = !showTaxBreakdown
    ? ''
    : taxesList.length > 0
    ? taxesList
        .map((t) => {
          const rate = Number(t.percentage) || 0;
          const amount =
            t.amount !== undefined ? Number(t.amount) : (subtotal * rate) / 100;
          return `
            <div class="calc-row tax-row">
              <span>${escapeHtml(t.name || 'Tax')} (${rate}%):</span>
              <span>${currencySymbol}${amount.toFixed(2)}</span>
            </div>
          `;
        })
        .join('')
    : taxTotal > 0
    ? `
      <div class="calc-row tax-row">
        <span>Tax:</span>
        <span>${currencySymbol}${taxTotal.toFixed(2)}</span>
      </div>
    `
    : '';

  const barcodeHtml = barcodeWidths
    .map((w) => `<div class="bar" style="width:${w}px"></div>`)
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Receipt ${escapeHtml(data.orderNumber || '')}</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;
      background: transparent;
      color: #001c38;
      line-height: 1.4;
      -webkit-font-smoothing: antialiased;
      display: flex;
      justify-content: center;
      padding: 4px;
    }
    .receipt {
      width: 100%;
      max-width: ${maxWidthPx}px;
      background: #ffffff;
      border: 1px solid rgba(226, 232, 240, 0.95);
      border-radius: 16px;
      padding: 20px;
      font-size: ${safePaperWidth === '58mm' ? '10px' : '11px'};
      line-height: 1.4;
      box-shadow: 0 4px 20px -2px rgba(0,0,0,0.06), 0 2px 6px -1px rgba(0,0,0,0.04);
    }
    .header { text-align: center; margin-bottom: 12px; }
    .logo-wrap { display: flex; justify-content: center; align-items: center; margin-bottom: 8px; }
    .logo-img { max-height: 48px; max-width: 160px; object-fit: contain; border-radius: 4px; }
    .logo-initial {
      width: 40px; height: 40px;
      border-top: 2px solid #f59e0b;
      border-bottom: 2px solid #f59e0b;
      background: rgba(254, 243, 199, 0.35);
      display: flex; align-items: center; justify-content: center;
      font-family: Georgia, serif; font-size: 22px; font-weight: 700; color: #001c38;
    }
    .store-name { font-size: 16px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; line-height: 1.25; }
    .store-tagline { font-size: 10px; letter-spacing: 0.1em; color: #d97706; text-transform: uppercase; font-weight: 600; margin-top: 2px; }
    .store-contact { margin-top: 8px; font-size: 10px; color: #475569; line-height: 1.4; }
    .store-tax { font-weight: 600; color: #334155; }
    .header-note { display: flex; align-items: center; justify-content: center; gap: 8px; font-size: 9.5px; color: #d97706; margin: 8px 0; }
    .header-note-line { width: 32px; height: 1px; background: #fde68a; }
    .doc-badge {
      display: inline-block; margin-top: 8px; padding: 4px 12px; line-height: 14px;
      border: 1px solid #cbd5e1; background: rgba(248, 250, 252, 0.9);
      font-weight: 700; text-transform: uppercase; letter-spacing: 0.1em; font-size: 11px;
    }
    .meta {
      border-top: 1px dashed #cbd5e1;
      border-bottom: 1px dashed #cbd5e1;
      padding: 8px 0;
      margin-bottom: 12px;
      font-size: 10px;
    }
    .meta-row { display: flex; justify-content: space-between; align-items: flex-start; padding: 2px 0; gap: 8px; line-height: 14px; }
    .meta-label { color: #64748b; }
    .meta-val { color: #1e293b; font-weight: 600; text-align: right; word-break: break-word; }
    .customer-block { margin-top: 6px; padding-top: 6px; border-top: 1px solid rgba(241, 245, 249, 0.95); }
    .table-head {
      display: grid;
      grid-template-columns: 22px 1fr 44px 68px;
      background: rgba(241, 245, 249, 0.9);
      align-items: center;
      padding: 6px 2px;
      line-height: 14px;
      font-weight: 700;
      font-size: 10px;
      text-transform: uppercase;
      color: #334155;
      border-radius: 3px;
      margin-bottom: 6px;
    }
    .col-qty { text-align: center; font-weight: 700; color: #334155; }
    .col-total { text-align: right; font-weight: 700; color: #0f172a; }
    .col-idx { color: #94a3b8; font-size: 10px; }
    .item-row {
      display: grid;
      grid-template-columns: 22px 1fr 44px 68px;
      align-items: start;
      padding: 6px 2px;
      line-height: 1.35;
      border-bottom: 1px solid #f1f5f9;
      font-size: 10.5px;
    }
    .item-row:last-child { border-bottom: none; }
    .item-name { font-weight: 600; color: #1e293b; line-height: 1.25; }
    .variant { color: #64748b; font-weight: 400; }
    .item-sub { font-size: 9px; line-height: 12px; color: #94a3b8; margin-top: 2px; }
    .empty-items { padding: 24px 0; text-align: center; color: #94a3b8; font-style: italic; font-size: 11px; }
    .totals { border-top: 1px dashed #cbd5e1; padding-top: 8px; margin-top: 10px; margin-bottom: 12px; font-size: 10.5px; }
    .calc-row { display: flex; justify-content: space-between; align-items: center; padding: 2px 0; line-height: 14px; color: #475569; }
    .discount-row { color: #059669; }
    .tax-row { color: #64748b; font-size: 10px; }
    .grand-total {
      display: flex; justify-content: space-between; align-items: center;
      font-size: 13px; font-weight: 700; color: #0f172a; line-height: 20px;
      padding-top: 8px; margin-top: 8px; border-top: 1px solid #cbd5e1;
    }
    .grand-amount { font-size: 14px; color: #001c38; font-weight: 700; }
    .tender-box {
      border-top: 1px dashed #cbd5e1;
      padding: 8px 0;
      margin-bottom: 12px;
      font-size: 10px;
    }
    .upi-box {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      padding: 10px;
      margin: 8px 0 12px;
    }
    .upi-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; line-height: 14px; }
    .upi-title { font-size: 11px; font-weight: 700; color: #0f172a; }
    .upi-badge { font-size: 8.5px; color: #94a3b8; text-transform: uppercase; }
    .upi-body { display: flex; align-items: center; gap: 10px; }
    .upi-qr { flex-shrink: 0; background: #fff; padding: 4px; border: 1px solid #e2e8f0; border-radius: 4px; width: 64px; height: 64px; display: flex; align-items: center; justify-content: center; }
    .upi-qr img { width: 56px; height: 56px; object-fit: contain; }
    .upi-info { flex: 1; min-width: 0; font-size: 9px; line-height: 13px; }
    .upi-payee { font-weight: 600; color: #1e293b; margin-bottom: 4px; }
    .upi-id { background: #fff; border: 1px solid #e2e8f0; padding: 3px 6px; line-height: 13px; border-radius: 4px; text-align: center; font-weight: 500; color: #334155; word-break: break-all; }
    .upi-apps { font-size: 8px; line-height: 12px; color: #64748b; text-align: center; margin-top: 4px; }
    .footer { text-align: center; padding-top: 8px; border-top: 1px dashed #cbd5e1; font-size: 10px; }
    .flourish { color: #f59e0b; font-size: 14px; line-height: 1; margin-bottom: 3px; }
    .footer-note { font-weight: 700; color: #1e293b; line-height: 1.35; }
    .return-policy { font-size: 8.5px; color: #64748b; font-style: italic; margin-top: 3px; line-height: 1.35; }
    .barcode-wrap { padding-top: 8px; display: flex; flex-direction: column; align-items: center; }
    .barcode { display: flex; gap: 2px; height: 24px; align-items: center; }
    .bar { background: #1e293b; height: 100%; }
    .barcode-text { font-size: 8px; line-height: 12px; letter-spacing: 0.14em; color: #94a3b8; margin-top: 4px; }
    @media print {
      @page { size: ${safePaperWidth} auto; margin: 0mm; }
      body { padding: 2mm 1mm; background: #fff; }
      .receipt { width: 100%; max-width: ${safePaperWidth}; border: none; box-shadow: none; padding: 4px; border-radius: 0; }
      .no-print { display: none !important; }
    }
  </style>
</head>
<body>
  <div class="receipt">
    <div class="header">
      <div class="logo-wrap">
        ${
          storeLogoUrl
            ? `<img class="logo-img" src="${escapeHtml(storeLogoUrl)}" alt="Store Logo" />`
            : `<div class="logo-initial">${escapeHtml(settings.storeLogoInitial || 'M')}</div>`
        }
      </div>
      <div class="store-name">${escapeHtml(settings.storeName || 'moneylog POS')}</div>
      ${settings.storeTagline ? `<div class="store-tagline">${escapeHtml(settings.storeTagline)}</div>` : ''}
      <div class="store-contact">
        ${fullAddress ? `<div>${escapeHtml(fullAddress)}</div>` : ''}
        ${
          settings.phone || settings.email
            ? `<div>${[settings.phone ? `Tel: ${escapeHtml(settings.phone)}` : '', settings.email ? escapeHtml(settings.email) : ''].filter(Boolean).join(' &bull; ')}</div>`
            : ''
        }
        ${settings.gstTaxNumber ? `<div class="store-tax">Tax / GST: ${escapeHtml(settings.gstTaxNumber)}</div>` : ''}
      </div>
      ${
        settings.receiptHeaderNote
          ? `<div class="header-note"><div class="header-note-line"></div><span><i>${escapeHtml(settings.receiptHeaderNote)}</i></span><div class="header-note-line"></div></div>`
          : ''
      }
      <div class="doc-badge">${escapeHtml(data.title || 'Tax Invoice / Receipt')}</div>
    </div>

    <div class="meta">
      <div class="meta-row">
        <span class="meta-label">Invoice #:</span>
        <span class="meta-val">${escapeHtml(data.orderNumber || '#DRAFT-SALE')}</span>
      </div>
      <div class="meta-row">
        <span class="meta-label">Register:</span>
        <span class="meta-val">${escapeHtml(data.registerLabel || 'Terminal #01')}</span>
      </div>
      <div class="meta-row">
        <span class="meta-label">Date &amp; Time:</span>
        <span class="meta-val">${escapeHtml(displayDate)}</span>
      </div>
      ${
        showCashier
          ? `<div class="meta-row"><span class="meta-label">Cashier:</span><span class="meta-val">${escapeHtml(data.cashierName || settings.cashierName || 'Store Staff')}</span></div>`
          : ''
      }
      ${
        showCustomer
          ? `<div class="customer-block">
              <div class="meta-row"><span class="meta-label">Customer:</span><span class="meta-val">${escapeHtml(data.customerName || 'Walk-in Customer')}</span></div>
              ${data.customerPhone ? `<div class="meta-row"><span class="meta-label">Phone:</span><span class="meta-val">${escapeHtml(data.customerPhone)}</span></div>` : ''}
              ${data.customerEmail ? `<div class="meta-row"><span class="meta-label">Email:</span><span class="meta-val">${escapeHtml(data.customerEmail)}</span></div>` : ''}
            </div>`
          : ''
      }
    </div>

    <div class="table-head">
      <div>#</div>
      <div>Item</div>
      <div style="text-align:center">Qty</div>
      <div style="text-align:right">Total</div>
    </div>
    ${itemsHtml}

    <div class="totals">
      <div class="calc-row">
        <span>Subtotal:</span>
        <span>${currencySymbol}${subtotal.toFixed(2)}</span>
      </div>
      ${
        discountTotal > 0
          ? `<div class="calc-row discount-row"><span>Discount Total:</span><span>-${currencySymbol}${discountTotal.toFixed(2)}</span></div>`
          : ''
      }
      ${taxRowsHtml}
      <div class="grand-total">
        <span>TOTAL AMOUNT:</span>
        <span class="grand-amount">${currencySymbol}${grandTotal.toFixed(2)}</span>
      </div>
    </div>

    ${
      data.paymentMode
        ? `<div class="tender-box">
            <div class="meta-row"><span class="meta-label">Tender Mode:</span><span class="meta-val">${escapeHtml(data.paymentMode)}</span></div>
            ${data.paymentReference ? `<div class="meta-row"><span class="meta-label">Reference:</span><span class="meta-val">${escapeHtml(data.paymentReference)}</span></div>` : ''}
          </div>`
        : ''
    }

    ${
      showUpiQr
        ? `<div class="upi-box">
            <div class="upi-head">
              <div class="upi-title"><i>PAY</i> Scan &amp; Pay</div>
              <div class="upi-badge">Instant Payment</div>
            </div>
            <div class="upi-body">
              <div class="upi-qr">
                ${
                  upiQrUrl
                    ? `<img src="${escapeHtml(upiQrUrl)}" alt="Payment QR" />`
                    : `<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="#0f172a" stroke-width="1.6"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 19h2M19 14h2"/></svg>`
                }
              </div>
              <div class="upi-info">
                <div class="upi-payee">${escapeHtml(settings.upiPayeeName || settings.storeName || 'Store Payment')}</div>
                <div class="upi-id">${escapeHtml(settings.upiId)}</div>
                <div class="upi-apps">Apple Pay &bull; Google Pay &bull; Zelle &bull; Interac</div>
              </div>
            </div>
          </div>`
        : ''
    }

    <div class="footer">
      <div class="flourish">&#10086;</div>
      <div class="footer-note">${escapeHtml(settings.receiptFooterNote || 'Thank you for your purchase!')}</div>
      ${settings.returnPolicy ? `<div class="return-policy">${escapeHtml(settings.returnPolicy)}</div>` : ''}
      <div class="barcode-wrap">
        <div class="barcode">${barcodeHtml}</div>
        <div class="barcode-text">* ${escapeHtml(data.orderNumber || 'INV-10001')} *</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

module.exports = {
  renderPosReceiptHtml,
};
