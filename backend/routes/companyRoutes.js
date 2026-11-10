import express from 'express';
import {
    createCompany,
    getCompany,
    getMyCompany,
    updateCompany,
    getCompanyProperties,
    getCompanyUsers,
} from '../controllers/companyController.js';
import { isAuthenticated } from '../middleware/isAuthenticated.js';
import { authorize } from '../middleware/authMiddleware.js';
import { writeOperationLimiter } from '../middleware/rateLimiter.js';
import { sanitizeAll } from '../middleware/sanitization.js';

const router = express.Router();

// Apply sanitization to all routes
router.use(sanitizeAll());

// Company routes (Owner / Admin only)
router.post('/', isAuthenticated, authorize('owner', 'admin'), writeOperationLimiter, createCompany);
router.get('/me', isAuthenticated, authorize('owner', 'admin'), getMyCompany);
router.get('/:id', isAuthenticated, authorize('owner', 'admin'), getCompany);
router.put('/:id', isAuthenticated, authorize('owner', 'admin'), writeOperationLimiter, updateCompany);
router.get('/:id/properties', isAuthenticated, authorize('owner', 'admin'), getCompanyProperties);
router.get('/:id/users', isAuthenticated, authorize('owner', 'admin'), getCompanyUsers);

export default router;
