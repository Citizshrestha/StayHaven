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
router.post('/', isAuthenticated, authorize('owner', 'hoteladmin'), writeOperationLimiter, createCompany);
router.get('/me', isAuthenticated, authorize('owner', 'hoteladmin'), getMyCompany);
router.get('/:id', isAuthenticated, authorize('owner', 'hoteladmin'), getCompany);
router.put('/:id', isAuthenticated, authorize('owner', 'hoteladmin'), writeOperationLimiter, updateCompany);
router.get('/:id/properties', isAuthenticated, authorize('owner', 'hoteladmin'), getCompanyProperties);
router.get('/:id/users', isAuthenticated, authorize('owner', 'hoteladmin'), getCompanyUsers);

export default router;
