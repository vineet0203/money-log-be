const { renderBaseLayout } = require('./baseLayout');

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTypeLabel(type) {
  return String(type || 'inquiry')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function renderInquiryAdminEmail({
  type = 'request_demo',
  firstName,
  lastName,
  email,
  mobileNumber,
  scheduleDate,
  scheduleTime,
  address,
  message,
}) {
  const fullName = `${firstName} ${lastName}`.trim();
  const typeLabel = formatTypeLabel(type);
  const subject = `New ${typeLabel} from ${fullName} | moneylog`;
  const previewText = `${fullName} (${email}) submitted a ${typeLabel.toLowerCase()} on moneylog.`;

  const contentHtml = `
    <h1 style="margin: 0 0 12px 0; font-size: 22px; font-weight: 800; color: #0F172A; letter-spacing: -0.02em;">
      New ${escapeHtml(typeLabel)}
    </h1>
    <p style="margin: 0 0 20px 0; font-size: 14px; color: #475569; line-height: 1.6;">
      A new <strong style="color: #0F172A;">${escapeHtml(typeLabel)}</strong> was submitted on <strong>moneylog</strong>. Details are below:
    </p>

    <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 12px; padding: 16px;">
      <tr>
        <td style="padding: 8px 12px; font-size: 13px; color: #64748B; width: 140px;">Form Type</td>
        <td style="padding: 8px 12px; font-size: 13px; font-weight: 700; color: #159A1D;">${escapeHtml(typeLabel)}</td>
      </tr>
      <tr>
        <td style="padding: 8px 12px; font-size: 13px; color: #64748B;">Name</td>
        <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #0F172A;">${escapeHtml(fullName)}</td>
      </tr>
      <tr>
        <td style="padding: 8px 12px; font-size: 13px; color: #64748B;">Work Email</td>
        <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #0F172A;">${escapeHtml(email)}</td>
      </tr>
      ${
        mobileNumber
          ? `<tr>
              <td style="padding: 8px 12px; font-size: 13px; color: #64748B;">Mobile Number</td>
              <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #0F172A;">${escapeHtml(mobileNumber)}</td>
            </tr>`
          : ''
      }
      ${
        scheduleDate
          ? `<tr>
              <td style="padding: 8px 12px; font-size: 13px; color: #64748B;">Schedule Date</td>
              <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #0F172A;">${escapeHtml(scheduleDate)}</td>
            </tr>`
          : ''
      }
      ${
        scheduleTime
          ? `<tr>
              <td style="padding: 8px 12px; font-size: 13px; color: #64748B;">Schedule Time</td>
              <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #0F172A;">${escapeHtml(scheduleTime)}</td>
            </tr>`
          : ''
      }
      ${
        address
          ? `<tr>
              <td style="padding: 8px 12px; font-size: 13px; color: #64748B; vertical-align: top;">Address</td>
              <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #0F172A;">${escapeHtml(address)}</td>
            </tr>`
          : ''
      }
      ${
        message
          ? `<tr>
              <td style="padding: 8px 12px; font-size: 13px; color: #64748B; vertical-align: top;">Message</td>
              <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #0F172A;">${escapeHtml(message)}</td>
            </tr>`
          : ''
      }
    </table>
  `;

  const text = [
    `New ${typeLabel} on moneylog`,
    `Type: ${type}`,
    `Name: ${fullName}`,
    `Email: ${email}`,
    mobileNumber ? `Mobile: ${mobileNumber}` : null,
    scheduleDate ? `Schedule Date: ${scheduleDate}` : null,
    scheduleTime ? `Schedule Time: ${scheduleTime}` : null,
    address ? `Address: ${address}` : null,
    message ? `Message: ${message}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    subject,
    text,
    html: renderBaseLayout({ title: subject, previewText, content: contentHtml }),
  };
}

function renderInquiryConfirmationEmail({
  type = 'request_demo',
  firstName,
  scheduleDate,
  scheduleTime,
}) {
  const isDemo = type === 'request_demo';
  const subject = isDemo
    ? 'Welcome to moneylog — Your Demo Request is Confirmed'
    : 'Thank you for contacting moneylog';
  const previewText = isDemo
    ? `Hi ${firstName}, we received your moneylog demo request.`
    : `Hi ${firstName}, we received your message on moneylog.`;

  const contentHtml = `
    <h1 style="margin: 0 0 12px 0; font-size: 22px; font-weight: 800; color: #0F172A; letter-spacing: -0.02em;">
      Welcome to moneylog!
    </h1>
    <p style="margin: 0 0 16px 0; font-size: 15px; color: #334155; line-height: 1.6;">
      Hi <strong style="color: #0F172A;">${escapeHtml(firstName)}</strong>,
    </p>
    <p style="margin: 0 0 18px 0; font-size: 15px; color: #334155; line-height: 1.6;">
      ${
        isDemo
          ? 'Thank you for requesting a demo with <strong>moneylog</strong>! Our team has received your request and will reach out shortly to confirm your walkthrough.'
          : 'Thank you for reaching out to <strong>moneylog</strong>! We have received your inquiry and our team will get back to you shortly.'
      }
    </p>

    ${
      isDemo && scheduleDate && scheduleTime
        ? `<div style="background-color: #F0FDF4; border: 1px solid #BBF7D0; border-radius: 12px; padding: 16px; margin-bottom: 18px;">
            <p style="margin: 0 0 4px 0; font-size: 12px; font-weight: 700; color: #159A1D; text-transform: uppercase; letter-spacing: 0.04em;">
              Requested Demo Slot
            </p>
            <p style="margin: 0; font-size: 15px; font-weight: 700; color: #0F172A;">
              ${escapeHtml(scheduleDate)} at ${escapeHtml(scheduleTime)} (Local Time)
            </p>
          </div>`
        : ''
    }

    <p style="margin: 0; font-size: 14px; color: #64748B; line-height: 1.6;">
      If you have any questions before we connect, simply reply to this email or write to us at <a href="mailto:support@moneylog.com" style="color: #159A1D; font-weight: 600; text-decoration: none;">support@moneylog.com</a>.
    </p>
  `;

  const text = isDemo
    ? `Hi ${firstName},\n\nWelcome to moneylog! Thank you for requesting a demo.${
        scheduleDate && scheduleTime
          ? ` We have noted your preferred slot: ${scheduleDate} at ${scheduleTime}.`
          : ''
      }\n\nOur team will reach out shortly.\n\nBest regards,\nmoneylog`
    : `Hi ${firstName},\n\nThank you for contacting moneylog! We have received your inquiry and will get back to you shortly.\n\nBest regards,\nmoneylog`;

  return {
    subject,
    text,
    html: renderBaseLayout({ title: subject, previewText, content: contentHtml }),
  };
}

module.exports = {
  renderInquiryAdminEmail,
  renderInquiryConfirmationEmail,
};
