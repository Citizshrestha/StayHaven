import { Router } from 'express';
import { protect, authorize } from '../middleware/authMiddleware.js';
import { csrfProtection } from '../middleware/csrf.js';
import { paymentLimiter } from '../middleware/rateLimiter.js';
import { paymentOptions, myMembership, purchase, confirmCard, purchaseStatus } from '../controllers/membershipController.js';

// Guests buy and view their own membership. Plans themselves are public
// content at /api/v1/content/memberships.
const router = Router();
router.use(protect, authorize('guest'));
router.get('/payment-options', paymentOptions);
router.get('/me', myMembership);
router.get('/purchases/:id', purchaseStatus);
router.post('/purchase', csrfProtection, paymentLimiter, purchase);
router.post('/confirm-card', csrfProtection, paymentLimiter, confirmCard);
export default router;
