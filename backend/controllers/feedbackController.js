import mongoose from 'mongoose';
import Feedback from '../models/feedback.schema.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { createLogger } from '../utils/logger.js';
import { parsePaging, escapeRegex } from '../utils/searchQuery.js';
import { escapeHtml } from '../utils/html.js';
import { FooterContent } from '../models/FooterContent.model.js';
import { notifySuperadmins } from './notificationController.js';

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

const EMAIL_RX = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[A-Za-z]{2,}$/;
const PHONE_RX = /^\+?[\d\s\-()]{7,30}$/;
// Drops control characters (keeps line breaks in the message body).
const clean = (v, keepNewlines = false) =>
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  String(v).replace(keepNewlines ? /[\u0000-\u0009\u000B-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g, '').trim();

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

const notifyInbox = (message) => {
  const isContact = message.source === 'contact';
  const about = message.subject || message.feedback;
  return notifySuperadmins({
    type: 'message',
    title: isContact ? 'New Contact us message' : 'New feedback',
    message: `${message.fullName}: ${oneLine(about).slice(0, 90)}${oneLine(about).length > 90 ? '…' : ''}`,
    priority: isContact ? 'high' : 'medium',
    actionUrl: '/messages',
    payload: { messageId: String(message._id), source: message.source },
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

  // Hidden "website" field: people never see it, spam bots fill it in. Answer as
  // if it worked so the bot learns nothing, but save and send nothing.
  if (typeof req.body?.website === 'string' && req.body.website.trim()) {
    logger.warn('Contact form honeypot filled; message dropped', { ip: req.ip });
    return res.status(201).json({ success: true, message: 'Thank you for your feedback! We appreciate your input.' });
  }

  // Validate required fields (blank-after-trim counts as missing)
  const blank = (v) => typeof v !== 'string' || !v.trim();
  if (blank(fullName) || blank(phoneNo) || blank(feedback) || (source === 'contact' && blank(email))) {
    return res.status(400).json({
      success: false,
      message: source === 'contact'
        ? 'Name, email, phone number and message are required'
        : 'Full name, phone number, and feedback message are required',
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

  // These values end up in mailto:/tel: links and the email reply-to, so they must
  // be a real address and a real number, not just any text.
  if (typeof email === 'string' && email.trim() && !EMAIL_RX.test(email.trim())) {
    return res.status(400).json({ success: false, message: 'Enter a valid email address' });
  }
  if (!PHONE_RX.test(phoneNo.trim()) || phoneNo.replace(/\D/g, '').length < 7) {
    return res.status(400).json({ success: false, message: 'Enter a valid phone number' });
  }

  // Get IP address for tracking
  const ipAddress = req.ip || req.connection?.remoteAddress;

  // Create feedback entry
  const newFeedback = await Feedback.create({
    fullName: clean(fullName),
    phoneNo: phoneNo.trim(),
    email: typeof email === 'string' && email.trim() ? email.trim() : undefined,
    address: typeof address === 'string' && address.trim() ? address.trim() : undefined,
    feedback: clean(feedback, true),
    source,
    subject: typeof subject === 'string' && subject.trim() ? clean(subject) : undefined,
    ipAddress,
  });

  // Bell + live socket alert for every superadmin. Saved first, so a failure here
  // never fails the form.
  notifyInbox(newFeedback).catch((err) => logger.warn('Inbox notification not sent', { error: err.message }));

  // Tell the support mailbox. The message is already saved, so a mail problem must
  // never turn into an error for the visitor.
  if (source === 'contact') {
    emailSupport(newFeedback).catch((err) => logger.warn('Contact message e-mail not sent', { error: err.message }));
  }

  logger.info('Feedback submitted', {
    feedbackId: newFeedback._id,
    source,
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

const REPLY_MAX = 5000;

/**
 * Reply to a Contact us / Feedback message by e-mail, from the superadmin inbox.
 * The reply is only saved once the e-mail has actually been accepted for
 * delivery, so the history never shows an answer the visitor did not get.
 *
 * @route POST /api/v1/superadmin/messages/:id/reply
 * body: { body: string, resolve?: boolean }
 */
export const replyToMessage = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ success: false, message: 'Message not found' });
  }
  const raw = req.body?.body;
  if (typeof raw !== 'string' || !raw.trim()) {
    return res.status(400).json({ success: false, message: 'Write a reply first' });
  }
  const body = clean(raw, true);
  if (!body) return res.status(400).json({ success: false, message: 'Write a reply first' });
  if (body.length > REPLY_MAX) {
    return res.status(400).json({ success: false, message: `Keep the reply under ${REPLY_MAX} characters` });
  }

  const message = await Feedback.findById(req.params.id);
  if (!message) return res.status(404).json({ success: false, message: 'Message not found' });
  if (!message.email || !EMAIL_RX.test(message.email)) {
    return res.status(422).json({ success: false, message: 'This visitor left no email address. Call them on the phone number instead.' });
  }

  const { sendEmail, emailConfigured } = await import('../config/nodemailer.js');
  if (!emailConfigured()) {
    return res.status(503).json({ success: false, message: 'Email is not set up yet. Add the email service in System Configuration first.' });
  }

  const supportAddress = await getSupportRecipient();
  const topic = oneLine(message.subject || (message.source === 'contact' ? 'your message' : 'your feedback')).slice(0, 120);
  const sentAt = new Date();
  const quoted = escapeHtml(message.feedback).replace(/\n/g, '<br />');

  try {
    await sendEmail({
      from: process.env.SENDER_EMAIL || process.env.SMTP_USER,
      to: message.email,
      // Their answer goes to the support mailbox, not the no-reply sender.
      ...(supportAddress ? { replyTo: supportAddress } : {}),
      subject: `Re: ${topic}`,
      html: `<div style="font-family:Inter,Arial,sans-serif;line-height:1.6;color:#0f172a">
        <p>Hi ${escapeHtml(oneLine(message.fullName))},</p>
        <p style="white-space:pre-wrap">${escapeHtml(body).replace(/\n/g, '<br />')}</p>
        <p>— StayHaven support</p>
        <hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0" />
        <p style="color:#64748b;font-size:13px;margin:0 0 4px">You wrote on ${message.createdAt.toDateString()}:</p>
        <blockquote style="margin:0;padding-left:12px;border-left:3px solid #e2e8f0;color:#64748b;font-size:13px">${quoted}</blockquote>
      </div>`,
      text: `Hi ${oneLine(message.fullName)},\n\n${body}\n\n— StayHaven support\n\n---\nYou wrote:\n${message.feedback}\n`,
    });
  } catch (err) {
    logger.warn('Reply e-mail not sent', { feedbackId: String(message._id), error: err.message });
    return res.status(502).json({ success: false, message: 'The email could not be sent, so the reply was not saved. Please try again.' });
  }

  message.replies.push({
    body,
    sentBy: req.user?._id,
    sentByName: oneLine(req.user?.fullname || req.user?.username || 'Superadmin').slice(0, 100),
    sentAt,
  });
  if (req.body?.resolve === true) message.status = 'resolved';
  else if (message.status === 'pending') message.status = 'reviewed';
  await message.save();

  logger.info('Message replied', { feedbackId: String(message._id), resolved: message.status === 'resolved' });
  const data = message.toObject();
  delete data.ipAddress;
  return res.status(200).json({ success: true, message: 'Reply sent', data });
});
