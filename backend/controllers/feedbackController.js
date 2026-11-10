import mongoose from 'mongoose';
import Feedback from '../models/feedback.schema.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { createLogger } from '../utils/logger.js';
import { parsePaging } from '../utils/searchQuery.js';

const logger = createLogger('FeedbackController');
const ALLOWED_FEEDBACK_STATUSES = ['pending', 'reviewed', 'resolved'];

/**
 * Submit Feedback
 *
 * Public endpoint for users to submit feedback
 *
 * @route POST /api/v1/feedback
 * @access Public
 */
export const submitFeedback = asyncHandler(async (req, res) => {
  const { fullName, phoneNo, email, address, feedback } = req.body || {};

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
    (address !== undefined && address !== null && (typeof address !== 'string' || address.trim().length > 300))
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
    ipAddress,
  });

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
