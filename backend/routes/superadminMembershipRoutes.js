import { Router } from 'express';
import { protect, authorize } from '../middleware/authMiddleware.js';
import { csrfProtection } from '../middleware/csrf.js';
import { adminList, adminProof, adminApprove, adminReject, adminCancel, adminExtend, adminResolve, getBankAccount, saveBankAccount } from '../controllers/membershipController.js';

const router = Router();
router.use(protect, authorize('superadmin'));
router.get('/', adminList);
router.get('/bank-account', getBankAccount);
router.get('/:id/proof', adminProof);
router.put('/bank-account', csrfProtection, saveBankAccount);
router.post('/:id/approve', csrfProtection, adminApprove);
router.post('/:id/reject', csrfProtection, adminReject);
router.post('/:id/cancel', csrfProtection, adminCancel);
router.post('/:id/extend', csrfProtection, adminExtend);
router.post('/:id/resolve', csrfProtection, adminResolve);
export default router;
