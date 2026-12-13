import express from 'express';
import { validateCsrfToken, validateLogoutCsrf } from '../middleware/csrf.js';
import {
  loginUser,
  registerUser,
  logoutUser,
  isAuthenticated,
  getCurrentUser,
  sendResetPasswordOtp,
  verifyResetPasswordOtp,
  resetPassword,
  refreshAccessToken,
  checkUserExists,
  googleLogin,
  googleRegister,
  changePassword,
  sendSignupOtp,
  verifySignupOtp,
  deleteMyAccount
} from '../controllers/authController.js';
import { protect } from '../middleware/authMiddleware.js';
import {
  authLimiter,
  passwordResetLimiter,
  passwordResetVerifyLimiter,
  otpLimiter,
  signupLimiter,
  accountCheckLimiter,
  sensitiveOpLimiter,
} from "../middleware/rateLimiter.js";
import { sanitizeAll } from '../middleware/sanitization.js';

const router = express.Router();

// Apply sanitization to all routes
router.use(sanitizeAll());

// Public routes
// Used by the signup form; rate-limited because it reveals whether an email
// has an account (REQ-guest-1).
router.get('/check', accountCheckLimiter, checkUserExists);
router.post('/login', authLimiter, loginUser);
router.post("/register", signupLimiter, registerUser);
router.post('/google-login', authLimiter, googleLogin);
router.post('/google-register', authLimiter, googleRegister);
router.post('/sendResetPasswordOtp', passwordResetLimiter, sendResetPasswordOtp);
router.post('/refresh', validateCsrfToken, authLimiter, refreshAccessToken);

// Public signup OTP routes (no auth required)
router.post("/sendSignupOtp", otpLimiter, sendSignupOtp);
router.post("/verifySignupOtp", signupLimiter, verifySignupOtp);

// Public password reset routes (no auth required)
router.post('/verifyResetPasswordOtp', passwordResetVerifyLimiter, verifyResetPasswordOtp);
router.post('/resetPassword', passwordResetVerifyLimiter, resetPassword);

// Logout identifies the session itself (an expired access token or the refresh
// cookie is enough) so the server-side refresh token is always revoked.
router.post('/logout', validateLogoutCsrf, logoutUser);

// Protected routes
router.get('/me', protect, getCurrentUser);
router.post('/isAuth', protect, isAuthenticated); 
router.post('/change-password', protect, changePassword);
router.delete('/account', protect, sensitiveOpLimiter, deleteMyAccount);

export default router;

