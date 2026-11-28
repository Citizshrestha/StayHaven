import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { protect } from '../middleware/authMiddleware.js';
import { csrfProtection } from '../middleware/csrf.js';
import { walletConfig, walletStatus, verifyWalletStatus } from '../controllers/walletPaymentController.js';
import { upload } from '../middleware/upload.js';
import { storeProof } from '../services/paymentProof.js';
import { asyncHandler } from '../middleware/errorHandler.js';

// A screenshot of a bank-transfer / QR payment, attached when the guest
// sends their payment details. Runs multer and turns its errors into a 400.
const singleProof = (req, res, next) => upload.single('proof')(req, res, (err) => {
  if (!err) return next();
  const message = err.code === 'LIMIT_FILE_SIZE' ? 'The screenshot must be 5 MB or smaller' : err.message || 'Invalid image';
  return res.status(400).json({ success: false, message });
});
const uploadProof = asyncHandler(async (req, res) => {
  if (!req.file?.buffer) return res.status(400).json({ success: false, message: 'Choose a screenshot to attach' });
  const data = await storeProof({ userId: req.user._id, buffer: req.file.buffer });
  res.status(201).json({ success: true, data });
});

const router = Router();
router.get('/config', walletConfig);
router.use(protect);
// Verification has its own limit; checkout's 5/hour policy must not block polling.
router.use(rateLimit({ windowMs: 60000, limit: 60, standardHeaders: true, legacyHeaders: false }));
router.get('/:id', walletStatus);
router.post('/:id/verify', csrfProtection, verifyWalletStatus);
router.post('/proof', csrfProtection, rateLimit({ windowMs: 3600000, limit: 20, standardHeaders: true, legacyHeaders: false }), singleProof, uploadProof);
export default router;
