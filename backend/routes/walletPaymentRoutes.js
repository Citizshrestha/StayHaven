import { Router } from 'express';
import { walletLimiter, proofLimiter } from '../middleware/rateLimiter.js';
import { protect } from '../middleware/authMiddleware.js';
import { csrfProtection } from '../middleware/csrf.js';
import { walletConfig, walletStatus, verifyWalletStatus } from '../controllers/walletPaymentController.js';
import { imageUpload } from '../middleware/upload.js';
import { storeProof } from '../services/paymentProof.js';
import { asyncHandler } from '../middleware/errorHandler.js';

const singleProof = imageUpload('proof');
const uploadProof = asyncHandler(async (req, res) => {
  if (!req.file?.buffer) return res.status(400).json({ success: false, message: 'Choose a screenshot to attach' });
  const data = await storeProof({ userId: req.user._id, buffer: req.file.buffer });
  res.status(201).json({ success: true, data });
});

const router = Router();
router.get('/config', walletConfig);
router.use(protect);
// Verification has its own limit; checkout's 5/hour policy must not block polling.
router.use(walletLimiter);
router.get('/:id', walletStatus);
router.post('/:id/verify', csrfProtection, verifyWalletStatus);
router.post('/proof', csrfProtection, proofLimiter, singleProof, uploadProof);
export default router;
