import express from 'express';
import { submitBookingReceipt, createBookingWithPayment, getBookingDetails, generateBookingConfirmationPDF } from '../controllers/publicBookingController.js';
import { protect } from '../middleware/authMiddleware.js';
import { sanitizeAll } from '../middleware/sanitization.js';
import { bookingValidation } from '../middleware/validation.js';
import { apiLimiter, paymentLimiter } from '../middleware/rateLimiter.js';
import { csrfProtection } from '../middleware/csrf.js';
import { createWalletBookingHandler, ownBooking } from '../controllers/walletPaymentController.js';
import { isWallet } from '../services/walletPaymentService.js';

const router = express.Router();

/**
 * Public booking routes
 * Note: Booking creation requires authentication, but confirmation access is public
 */

// Apply rate limiting to all public booking routes
router.use(apiLimiter);

// Apply sanitization to all routes
router.use(sanitizeAll());

// Create booking with payment (REQUIRES AUTHENTICATION + CSRF)
// POST /api/public/bookings/create-with-payment
router.post('/create-with-payment', protect, csrfProtection, paymentLimiter, bookingValidation.create, (req, res, next) =>
  isWallet(req.body.paymentMethod) ? createWalletBookingHandler(req, res, next) : createBookingWithPayment(req, res, next));

router.post('/:bookingId/receipt', protect, csrfProtection, paymentLimiter, submitBookingReceipt);

// Get booking details by ID (for confirmation page - PUBLIC)
// GET /api/public/bookings/:bookingId
router.get('/:bookingId', protect, ownBooking, getBookingDetails);

// Download booking confirmation PDF (PUBLIC)
// GET /api/public/bookings/:bookingId/confirmation-pdf
router.get('/:bookingId/confirmation-pdf', protect, ownBooking, generateBookingConfirmationPDF);

export default router;
