import express from 'express';
import { protect, authorize } from '../middleware/authMiddleware.js';
import { contactFormLimiter, writeOperationLimiter } from '../middleware/rateLimiter.js';
import { csrfProtection } from '../middleware/csrf.js';
import { sanitizeAll } from '../middleware/sanitization.js';
import {
  submitFeedback,
  getAllFeedback,
  updateFeedbackStatus,
} from '../controllers/feedbackController.js';

const router = express.Router();

// Apply sanitization to all routes
router.use(sanitizeAll());

// PUBLIC ROUTE - Submit feedback (rate limited)
router.post('/', contactFormLimiter, submitFeedback);

// ADMIN ROUTES - Manage feedback
router.get(
  '/',
  protect,
  authorize('superadmin'),
  getAllFeedback
);

router.patch(
  '/:id/status',
  protect,
  authorize('superadmin'),
  csrfProtection,
  writeOperationLimiter,
  updateFeedbackStatus
);

export default router;
