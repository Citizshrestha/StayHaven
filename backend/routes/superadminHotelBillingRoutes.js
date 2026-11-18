import { Router } from 'express';
import { protect, authorize } from '../middleware/authMiddleware.js';
import { csrfProtection } from '../middleware/csrf.js';
import { writeOperationLimiter } from '../middleware/rateLimiter.js';
import {
  adminListBills, adminGetBill, adminGetSettings, adminSaveSettings, adminListHotelFees, adminSetHotelFee,
  adminGenerate, adminConfirm, adminReject, adminVoid, adminResend, adminRecalculate,
} from '../controllers/hotelBillingController.js';

// StayHaven's monthly bills to hotels (superadmin).
const router = Router();
router.use(protect, authorize('superadmin'));
router.get('/', adminListBills);
router.get('/settings', adminGetSettings);
router.put('/settings', csrfProtection, writeOperationLimiter, adminSaveSettings);
router.get('/hotels', adminListHotelFees);
router.put('/hotels/:hotelId/listing-fee', csrfProtection, writeOperationLimiter, adminSetHotelFee);
router.post('/generate', csrfProtection, writeOperationLimiter, adminGenerate);
router.get('/:id', adminGetBill);
router.post('/:id/confirm', csrfProtection, writeOperationLimiter, adminConfirm);
router.post('/:id/reject', csrfProtection, writeOperationLimiter, adminReject);
router.post('/:id/void', csrfProtection, writeOperationLimiter, adminVoid);
router.post('/:id/resend', csrfProtection, writeOperationLimiter, adminResend);
router.post('/:id/recalculate', csrfProtection, writeOperationLimiter, adminRecalculate);
export default router;
