import express from 'express';
import { protect, authorize } from '../middleware/authMiddleware.js';
import { csrfProtection } from '../middleware/csrf.js';
import { writeOperationLimiter } from '../middleware/rateLimiter.js';
import { sanitizeAll } from '../middleware/sanitization.js';
import { listMessages, updateFeedbackStatus, deleteMessage, replyToMessage } from '../controllers/feedbackController.js';

// Superadmin inbox for the Contact us and Feedback forms.
const router = express.Router();

router.use(sanitizeAll());
router.use(protect);
router.use(authorize('superadmin'));

router.get('/', listMessages);
router.patch('/:id/status', csrfProtection, writeOperationLimiter, updateFeedbackStatus);
router.delete('/:id', csrfProtection, writeOperationLimiter, deleteMessage);
router.post('/:id/reply', csrfProtection, writeOperationLimiter, replyToMessage);

export default router;
