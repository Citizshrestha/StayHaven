import express from 'express';
import {
  createHotel,
  getAllHotels,
  getHotelById,
  getMyHotels,
  updateHotel,
  deleteHotel,
  getHotelStatistics,
  updateHotelStatus,
  toggleFeatured,
  setHotelVisibility,
  getHotelAvailability,
  getHotelReviews,
  getBankTransferDetails,
} from '../controllers/hotelController.js';
import { createAdminHotel, getAdminHotelById, getAdminHotels, getAdminHotelStats } from '../controllers/adminController.js';
import { protect, authorize } from '../middleware/authMiddleware.js';
import { writeOperationLimiter } from '../middleware/rateLimiter.js';
import { sanitizeAll } from '../middleware/sanitization.js';
import multer from 'multer';
import { csrfProtection } from '../middleware/csrf.js';
import { getPaymentSettings, saveBankAccount, saveQr, deleteQr } from '../controllers/hotelPaymentSettingsController.js';
import { QR_MAX_BYTES } from '../utils/hotelPayments.js';
import { hotelListBills, hotelGetBill, hotelSubmitPayment } from '../controllers/hotelBillingController.js';
import { getManagedHotels, updateHotelBranding, uploadHotelLogo, removeHotelLogo, LOGO_MAX_BYTES } from '../controllers/hotelBrandingController.js';

const router = express.Router();

// Apply sanitization to all routes
router.use(sanitizeAll());

// Public routes
router.get('/', getAllHotels);
router.get('/admin/all', protect, authorize('hoteladmin'), getAdminHotels);
router.get('/admin/stats', protect, authorize('hoteladmin'), getAdminHotelStats);
router.post('/admin', protect, authorize('hoteladmin'), writeOperationLimiter, createAdminHotel);
router.get('/admin/:id', protect, authorize('hoteladmin'), getAdminHotelById);
// Hotels the signed-in owner / hotel admin / manager runs (name + logo for the sidebar).
router.get('/managed', protect, authorize('owner', 'hoteladmin', 'manager'), getManagedHotels);
router.get('/:id', getHotelById);
router.get('/:id/availability', getHotelAvailability);
router.get('/:id/reviews', getHotelReviews);
// Bank transfer instructions are shown only to a signed-in guest who is paying
router.get('/:id/bank-transfer-details', protect, getBankTransferDetails);

// Protected routes - Hotel Owners
router.post('/', protect, authorize('owner', 'hoteladmin'), writeOperationLimiter, createHotel);
router.get('/owner/my-hotels', protect, authorize('owner', 'hoteladmin'), getMyHotels);
router.put('/:id', protect, authorize('owner', 'hoteladmin'), writeOperationLimiter, updateHotel);
router.delete('/:id', protect, authorize('owner'), writeOperationLimiter, deleteHotel);
router.get('/:id/statistics', protect, authorize('owner', 'hoteladmin'), getHotelStatistics);

// Where guests pay the hotel directly: bank account and the hotel's own QR codes.
const qrUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: QR_MAX_BYTES, files: 1 },
  fileFilter: (req, file, cb) => (['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(file.mimetype)
    ? cb(null, true)
    : cb(Object.assign(new Error('Only PNG, JPEG or WEBP images are allowed'), { status: 400 }), false)),
});
const singleQrImage = (req, res, next) => qrUpload.single('image')(req, res, (err) => {
  if (!err) return next();
  const message = err.code === 'LIMIT_FILE_SIZE'
    ? `QR image must be ${Math.round(QR_MAX_BYTES / 1024)} KB or smaller`
    : err.message || 'Invalid image upload';
  return res.status(400).json({ success: false, message });
});
const paymentStaff = [protect, authorize('owner', 'hoteladmin')];
router.get('/:id/payment-settings', ...paymentStaff, getPaymentSettings);
router.put('/:id/payment-settings/bank-account', ...paymentStaff, csrfProtection, writeOperationLimiter, saveBankAccount);
router.put('/:id/payment-settings/qr/:provider', ...paymentStaff, csrfProtection, writeOperationLimiter, singleQrImage, saveQr);
router.delete('/:id/payment-settings/qr/:provider', ...paymentStaff, csrfProtection, writeOperationLimiter, deleteQr);

// Hotel name and logo (Hotel Settings, and the superadmin's Hotel Management).
const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: LOGO_MAX_BYTES, files: 1 },
  fileFilter: (req, file, cb) => (['image/png', 'image/jpeg', 'image/jpg', 'image/webp'].includes(file.mimetype)
    ? cb(null, true)
    : cb(Object.assign(new Error('The logo must be a PNG, JPEG or WEBP image'), { status: 400 }), false)),
});
const singleLogo = (req, res, next) => logoUpload.single('logo')(req, res, (err) => {
  if (!err) return next();
  const message = err.code === 'LIMIT_FILE_SIZE'
    ? `The logo must be ${Math.round(LOGO_MAX_BYTES / (1024 * 1024))} MB or smaller`
    : err.message || 'Invalid image upload';
  return res.status(400).json({ success: false, message });
});
router.patch('/:id/branding', ...paymentStaff, csrfProtection, writeOperationLimiter, updateHotelBranding);
router.put('/:id/logo', ...paymentStaff, csrfProtection, writeOperationLimiter, singleLogo, uploadHotelLogo);
router.delete('/:id/logo', ...paymentStaff, csrfProtection, writeOperationLimiter, removeHotelLogo);

// StayHaven's monthly bills to this hotel.
router.get('/:id/stayhaven-bills', ...paymentStaff, hotelListBills);
router.get('/:id/stayhaven-bills/:billId', ...paymentStaff, hotelGetBill);
router.post('/:id/stayhaven-bills/:billId/payment', ...paymentStaff, csrfProtection, writeOperationLimiter, hotelSubmitPayment);

// Admin only routes
// Platform moderation is superadmin-only: `admin` is a company-level role and
// must not approve, reject or feature another company's hotel (REQ-superadmin-1).
router.patch('/:id/status', protect, authorize('superadmin'), writeOperationLimiter, updateHotelStatus);
router.patch('/:id/approve', protect, authorize('superadmin'), writeOperationLimiter, (req, res, next) => {
  req.body.status = 'approved';
  return updateHotelStatus(req, res, next);
});
router.patch('/:id/reject', protect, authorize('superadmin'), writeOperationLimiter, (req, res, next) => {
  req.body.status = 'rejected';
  return updateHotelStatus(req, res, next);
});
router.patch('/:id/visibility', protect, authorize('superadmin'), writeOperationLimiter, setHotelVisibility);
router.patch('/:id/featured', protect, authorize('superadmin'), writeOperationLimiter, toggleFeatured);

export default router;
