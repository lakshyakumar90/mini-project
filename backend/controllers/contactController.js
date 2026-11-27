const nodemailer = require('nodemailer');
const validator = require('validator');
const { escapeHtml } = require('../utils/sanitize');

// @desc    Submit contact / issue / suggestion form
// @route   POST /api/contact
// @access  Public
const submitContactForm = async (req, res) => {
  try {
    const { name, email, type, subject, message } = req.body || {};

    if (!name || !email || !message) {
      return res.status(400).json({
        success: false,
        message: 'Please provide name, email, and message.'
      });
    }

    const cleanName = String(name).trim();
    const cleanEmail = String(email).trim();
    const cleanMessage = String(message).trim();

    if (!validator.isEmail(cleanEmail)) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid email address.'
      });
    }

    if (cleanName.length > 100 || cleanMessage.length > 5000) {
      return res.status(400).json({
        success: false,
        message: 'Input exceeds maximum allowed length.'
      });
    }

    const emailUser = process.env.EMAIL_USER || process.env.GMAIL_USER;
    const emailPass = process.env.EMAIL_PASS || process.env.GMAIL_APP_PASSWORD;
    const emailReceiver = process.env.EMAIL_RECEIVER || emailUser || 'devtinder93@gmail.com';

    if (!emailUser || !emailPass) {
      if (process.env.NODE_ENV !== 'test') {
        console.warn('⚠️ Nodemailer credentials missing in environment variables (EMAIL_USER/EMAIL_PASS).');
      }
      return res.status(503).json({
        success: false,
        message: 'Email service is not configured on the server yet.'
      });
    }

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: emailUser,
        pass: emailPass
      }
    });

    const category = String(type || subject || 'General Inquiry').trim().slice(0, 80);
    const safeName = escapeHtml(cleanName);
    const safeEmail = escapeHtml(cleanEmail);
    const safeCategory = escapeHtml(category);
    const safeMessage = escapeHtml(cleanMessage);

    const adminMailOptions = {
      from: `"${cleanName.replace(/[\r\n"]/g, '')}" <${emailUser}>`,
      replyTo: cleanEmail,
      to: emailReceiver,
      subject: `[DevConnect ${category.replace(/[\r\n]/g, '')}] Submission from ${cleanName.replace(/[\r\n]/g, '')}`,
      html: `
        <div style="font-family: 'Inter', system-ui, -apple-system, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e5e5; border-radius: 12px; padding: 24px; background: #ffffff; color: #171717;">
          <div style="border-bottom: 1px solid #e5e5e5; padding-bottom: 12px; margin-bottom: 20px;">
            <span style="display: inline-block; background-color: #2563eb; color: #ffffff; padding: 4px 10px; border-radius: 9999px; font-size: 12px; font-weight: 600;">DevConnect Submission</span>
            <h2 style="font-size: 20px; font-weight: 600; margin: 12px 0 4px 0; color: #0a0a0a;">New ${safeCategory} Received</h2>
          </div>
          <div style="margin-bottom: 20px; font-size: 14px; line-height: 1.6;">
            <p style="margin: 4px 0;"><strong>Name:</strong> ${safeName}</p>
            <p style="margin: 4px 0;"><strong>Email:</strong> <a href="mailto:${safeEmail}" style="color: #2563eb; text-decoration: none;">${safeEmail}</a></p>
            <p style="margin: 4px 0;"><strong>Category:</strong> ${safeCategory}</p>
          </div>
          <div style="background-color: #f5f5f5; border: 1px solid #e5e5e5; border-radius: 8px; padding: 16px; margin-bottom: 24px;">
            <p style="font-size: 12px; font-weight: 600; color: #737373; text-transform: uppercase; margin: 0 0 8px 0;">Message Content</p>
            <p style="font-size: 14px; color: #171717; margin: 0; white-space: pre-wrap; line-height: 1.5;">${safeMessage}</p>
          </div>
          <div style="font-size: 12px; color: #737373; border-top: 1px solid #e5e5e5; padding-top: 12px;">
            Submitted via DevConnect Contact Form on ${new Date().toUTCString()}
          </div>
        </div>
      `
    };

    const userMailOptions = {
      from: `"DevConnect Team" <${emailUser}>`,
      to: cleanEmail,
      subject: `We received your ${category.toLowerCase().replace(/[\r\n]/g, '')} — DevConnect`,
      html: `
        <div style="font-family: 'Inter', system-ui, -apple-system, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e5e5; border-radius: 12px; padding: 24px; background: #ffffff; color: #171717;">
          <div style="border-bottom: 1px solid #e5e5e5; padding-bottom: 12px; margin-bottom: 20px;">
            <h2 style="font-size: 20px; font-weight: 600; margin: 0; color: #0a0a0a;">Thank you for reaching out, ${safeName}!</h2>
          </div>
          <p style="font-size: 14px; line-height: 1.6; color: #404040;">
            We have successfully received your <strong>${safeCategory.toLowerCase()}</strong> and our team has been notified.
          </p>
          <div style="background-color: #f5f5f5; border: 1px solid #e5e5e5; border-radius: 8px; padding: 16px; margin: 20px 0;">
            <p style="font-size: 12px; font-weight: 600; color: #737373; margin: 0 0 6px 0;">Your Summary:</p>
            <p style="font-size: 13px; color: #171717; margin: 0; white-space: pre-wrap;">"${safeMessage}"</p>
          </div>
          <div style="margin-top: 28px; font-size: 12px; color: #737373; border-top: 1px solid #e5e5e5; padding-top: 12px;">
            Happy building,<br><strong>The DevConnect Team</strong>
          </div>
        </div>
      `
    };

    await transporter.sendMail(adminMailOptions);
    await transporter.sendMail(userMailOptions);

    return res.status(200).json({
      success: true,
      message: 'Your message has been sent successfully! Check your inbox for confirmation.'
    });
  } catch (error) {
    console.error('Nodemailer Error:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to send email due to a server error.'
    });
  }
};

module.exports = {
  submitContactForm
};
