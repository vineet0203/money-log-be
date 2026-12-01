const { pool } = require('../config/db');
const { sendInquiryEmails } = require('../services/emailService');

exports.createInquiry = async (req, res) => {
  try {
    const {
      type = 'request_demo',
      firstName,
      lastName,
      workEmail,
      mobileNumber,
      scheduleDate,
      scheduleTime,
      address,
      message,
    } = req.body;

    const normalizedEmail = workEmail.trim().toLowerCase();
    const normalizedPhone = mobileNumber ? String(mobileNumber).trim() : null;

    // Prevent duplicate submissions with the same email or mobile number within 24 hours
    const dupQuery = `
      SELECT id FROM inquiries
      WHERE created_at >= (NOW() - INTERVAL 24 HOUR)
        AND (LOWER(email) = ?${normalizedPhone ? ' OR mobile_number = ?' : ''})
      LIMIT 1
    `;
    const dupParams = normalizedPhone ? [normalizedEmail, normalizedPhone] : [normalizedEmail];
    const [existing] = await pool.query(dupQuery, dupParams);

    if (existing.length > 0) {
      return res.status(429).json({
        error: 'We already got your request! Our team has your details and will reach out shortly.',
        alreadySubmitted: true,
      });
    }

    const [result] = await pool.query(
      `INSERT INTO inquiries
       (type, first_name, last_name, email, mobile_number, schedule_date, schedule_time, address, message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        type,
        firstName.trim(),
        lastName.trim(),
        workEmail.trim(),
        mobileNumber ? String(mobileNumber).trim() : null,
        scheduleDate ? String(scheduleDate).trim() : null,
        scheduleTime ? String(scheduleTime).trim() : null,
        address ? String(address).trim() : null,
        message ? String(message).trim() : null,
      ]
    );

    // Send notification to support@moneylog.com and welcome/confirmation email to requester
    sendInquiryEmails({
      type,
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: workEmail.trim(),
      mobileNumber: mobileNumber ? String(mobileNumber).trim() : null,
      scheduleDate: scheduleDate ? String(scheduleDate).trim() : null,
      scheduleTime: scheduleTime ? String(scheduleTime).trim() : null,
      address: address ? String(address).trim() : null,
      message: message ? String(message).trim() : null,
    }).catch((err) => {
      console.error('Error sending inquiry emails:', err);
    });

    res.status(201).json({
      message: 'Your request has been submitted successfully.',
      inquiry: {
        id: result.insertId,
        type,
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        email: workEmail.trim(),
        scheduleDate: scheduleDate || null,
        scheduleTime: scheduleTime || null,
      },
    });
  } catch (error) {
    console.error('Error creating inquiry:', error);
    res.status(500).json({ error: 'Failed to submit your request. Please try again.' });
  }
};
