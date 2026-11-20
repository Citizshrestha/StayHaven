import mongoose from 'mongoose';
import Feedback from '../models/feedback.schema.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { createLogger } from '../utils/logger.js';
import { parsePaging, escapeRegex } from '../utils/searchQuery.js';
import { escapeHtml } from '../utils/html.js';
import { FooterContent } from '../models/FooterContent.model.js';

const logger = createLogger('FeedbackController');
const ALLOWED_FEEDBACK_STATUSES = ['pending', 'reviewed', 'resolved'];
const SOURCES = ['contact', 'feedback'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Addresses nobody can receive mail on (the placeholder shown until the real one is entered).
const PLACEHOLDER_EMAIL_RE = /@(?:.+\.)?(?:example\.(?:com|org|net)|example|test|invalid|localhost)$/i;

/**
 * Where contact messages are e-mailed: the address on the Contact page (Content →
 * Footer & contact), else SUPPORT_EMAIL. A placeholder such as support@example.com
 * is skipped, so nothing is sent to an address that cannot receive it; the message
 * is still in the superadmin inbox.
 */
export const getSupportRecipient = async () => {
  const footer = await FooterContent.findOne({ isActive: { $ne: false }, status: 'published' })
    .sort({ updatedAt: -1 })
    .select('contactInfo.email')
    .lean();
  const candidates = [footer?.contactInfo?.email, process.env.SUPPORT_EMAIL]
    .map((v) => (typeof v === 'string' ? v.trim() : ''));
  return candidates.find((e) => e && EMAIL_RE.test(e) && !PLACEHOLDER_EMAIL_RE.test(e)) || null;
};

const oneLine = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();

const emailSupport = async (message) => {
  const to = await getSupportRecipient();
  if (!to) return;
  const { sendEmail, emailConfigured } = await import('../config/nodemailer.js');
  if (!emailConfigured()) return;
  const row = (label, value) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#64748b;white-space:nowrap;vertical-align:top">${label}</td><td style="padding:4px 0">${escapeHtml(value || '—')}</td></tr>`;
  await sendEmail({
    from: process.env.SENDER_EMAIL || process.env.SMTP_USER,
    to,
    // The visitor can answer straight from the mailbox.
    ...(message.email ? { replyTo: message.email } : {}),
    subject: `Contact message: ${oneLine(message.subject || 'No subject').slice(0, 120)}`,
    html: `<div style="font-family:Inter,Arial,sans-serif;line-height:1.6;color:#0f172a">
      <p><strong>New message from the Contact us form</strong></p>
      <table style="border-collapse:collapse">${row('Name', message.fullName)}${row('Email', message.email)}${row('Phone', message.phoneNo)}${row('Subject', message.subject)}</table>
      <p style="white-space:pre-wrap;margin-top:12px">${escapeHtml(message.feedback).replace(/\n/g, '<br />')}</p>
      <p style="color:#64748b;font-size:13px">It is also in the superadmin dashboard under Messages.</p>
    </div>`,
    text: `New message from the Contact us form\n\nName: ${message.fullName}\nEmail: ${message.email || '-'}\nPhone: ${message.phoneNo}\nSubject: ${message.subject || '-'}\n\n${message.feedback}\n`,
  });
};

/**
 * Submit Feedback
 *
 * Public endpoint for users to submit feedback
 *
 * @route POST /api/v1/feedback
 * @access Public
 */
export const submitFeedback = asyncHandler(async (req, res) => {
  const { fullName, phoneNo, email, address, feedback, subject } = req.body || {};
  const source = SOURCES.includes(req.body?.source) ? req.body.source : 'feedback';

  // Validate required fields
  if (!fullName || !phoneNo || !feedback) {
    return res.status(400).json({
      success: false,
      message: 'Full name, phone number, and feedback message are required',
    });
  }

  if (
    typeof fullName !== 'string' || fullName.trim().length > 100 ||
    typeof phoneNo !== 'string' || phoneNo.trim().length > 30 ||
    typeof feedback !== 'string' || feedback.trim().length > 2000 ||
    (email !== undefined && email !== null && (typeof email !== 'string' || email.trim().length > 254)) ||
    (address !== undefined && address !== null && (typeof address !== 'string' || address.trim().length > 300)) ||
    (subject !== undefined && subject !== null && (typeof subject !== 'string' || subject.trim().length > 150))
  ) {
    return res.status(400).json({
      success: false,
      message: 'Invalid feedback field format or length',
    });
  }

  // Get IP address for tracking
  const ipAddress = req.ip || req.connection?.remoteAddress;

  // Create feedback entry
  const newFeedback = await Feedback.create({
    fullName: fullName.trim(),
    phoneNo: phoneNo.trim(),
    email: typeof email === 'string' && email.trim() ? email.trim() : undefined,
    address: typeof address === 'string' && address.trim() ? address.trim() : undefined,
    feedback: feedback.trim(),
    source,
    subject: typeof subject === 'string' && subject.trim() ? subject.trim() : undefined,
    ipAddress,
  });

  // Tell the support mailbox. The message is already saved, so a mail problem must
  // never turn into an error for the visitor.
  if (source === 'contact') {
    emailSupport(newFeedback).catch((err) => logger.warn('Contact message e-mail not sent', { error: err.message }));
  }

  logger.info('Feedback submitted', {
    feedbackId: newFeedback._id,
    fullName: newFeedback.fullName,
    phoneNo: newFeedback.phoneNo,
  });

  return res.status(201).json({
    success: true,
    message: 'Thank you for your feedback! We appreciate your input.',
    data: {
      id: newFeedback._id,
      submittedAt: newFeedback.createdAt,
    },
  });
});

/**
 * Get All Feedback
 *
 * Admin endpoint to view all feedback submissions
 *
 * @route GET /api/v1/feedback
 * @access Private (Admin/Owner)
 */
export const getAllFeedback = asyncHandler(async (req, res) => {
  const { status } = req.query;
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 20, maxLimit: 100 });

  const filter = {};
  if (typeof status === 'string' && ALLOWED_FEEDBACK_STATUSES.includes(status)) {
    filter.status = status;
  }

  const [feedbacks, total] = await Promise.all([
    Feedback.find(filter)
      .select('-ipAddress')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
    Feedback.countDocuments(filter),
  ]);

  return res.status(200).json({
    success: true,
    data: feedbacks,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit),
    },
  });
});

/**
 * Update Feedback Status
 *
 * Admin endpoint to update feedback status
 *
 * @route PATCH /api/v1/feedback/:id/status
 * @access Private (Admin/Owner)
 */
export const updateFeedbackStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { status } = req.body || {};

  if (!mongoose.isValidObjectId(id)) {
    return res.status(404).json({
      success: false,
      message: 'Feedback not found',
    });
  }

  if (!ALLOWED_FEEDBACK_STATUSES.includes(status)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid status. Must be pending, reviewed, or resolved',
    });
  }

  const feedback = await Feedback.findByIdAndUpdate(
    id,
    { status },
    { new: true, runValidators: true }
  ).select('-ipAddress');

  if (!feedback) {
    return res.status(404).json({
      success: false,
      message: 'Feedback not found',
    });
  }

  logger.info('Feedback status updated', {
    feedbackId: id,
    newStatus: status,
  });

  return res.status(200).json({
    success: true,
    message: 'Feedback status updated successfully',
    data: feedback,
  });
});

/**
 * Messages inbox (superadmin): Contact us and Feedback submissions.
 *
 * @route GET /api/v1/superadmin/messages
 */
export const listMessages = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 20, maxLimit: 100 });
  const filter = {};
  if (ALLOWED_FEEDBACK_STATUSES.includes(req.query.status)) filter.status = req.query.status;
  if (SOURCES.includes(req.query.source)) filter.source = req.query.source;
  const q = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
  if (q) {
    const rx = { $regex: escapeRegex(q), $options: 'i' };
    filter.$or = [{ fullName: rx }, { email: rx }, { phoneNo: rx }, { subject: rx }, { feedback: rx }];
  }

  const [items, total, pending, contact, feedback] = await Promise.all([
    Feedback.find(filter).select('-ipAddress').sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Feedback.countDocuments(filter),
    Feedback.countDocuments({ status: 'pending' }),
    Feedback.countDocuments({ source: 'contact' }),
    Feedback.countDocuments({ source: { $ne: 'contact' } }),
  ]);
  return res.status(200).json({
    success: true,
    data: items,
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    summary: { pending, contact, feedback },
  });
});

/**
 * @route DELETE /api/v1/superadmin/messages/:id
 */
export const deleteMessage = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ success: false, message: 'Message not found' });
  }
  const deleted = await Feedback.findByIdAndDelete(req.params.id);
  if (!deleted) return res.status(404).json({ success: false, message: 'Message not found' });
  logger.info('Message deleted', { feedbackId: req.params.id });
  return res.status(200).json({ success: true, message: 'Message deleted' });
});
