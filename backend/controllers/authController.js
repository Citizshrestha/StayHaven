import { User } from "../models/user.schema.js";
import { checkLoginPassword, clearStaffLocks } from "../services/staffLoginAttempts.js";
import { Role } from "../models/role.schema.js";
import { OTP } from "../models/otp.schema.js";
import jwt from "jsonwebtoken";
import { asyncHandler } from "../utils/asyncHandler.js";
import { sendEmail } from "../config/nodemailer.js";
import {
  generateAccessToken,
  generateRefreshToken,
  generateOTP,
  getAccessTokenSecret,
  getRefreshTokenSecret,
  generateSecureToken,
  hashToken,
} from "../utils/tokenUtils.js";
import { accessTokenFrom, revokeAccessToken } from "../utils/tokenRevocation.js";
import { validatePasswordStrength } from "../utils/passwordValidation.js";
import crypto from "crypto";
import { OAuth2Client } from "google-auth-library";
import mongoose from "mongoose";
import {
  authCookieBase,
  setScopedRefreshCookies,
  readScopedRefreshCookie,
  clearScopedRefreshCookies,
} from "../utils/cookies.js";
import { currentLegalVersions } from "./content/pages.controller.js";
import { Hotel } from "../models/hotel.schema.js";
import { Company } from "../models/company.schema.js";
import { logAudit } from "../middleware/auditLogger.js";
import { accountBlock, staffAccountBlock, sendAccountBlock } from "../utils/accountStatus.js";
import { effectiveRole } from "../utils/roles.js";
import { assertEmailAllowed } from "../services/blockedEmails.js";
import { hasLiveStay, releaseAccountIdentity } from "../services/accountIdentity.js";
import { shareGuestPhoto } from "../services/guestRecords.js";

import { getFrontendUrl } from "../utils/frontendUrl.js";
// Signing up means agreeing to the Terms of Service and Privacy Policy. The
// versions live at that moment are stored on the account.
const TERMS_REQUIRED = { success: false, message: "Please agree to the Terms of Service and Privacy Policy." };
const legalAcceptanceNow = async () => {
  const v = await currentLegalVersions();
  return { termsVersion: v.terms, privacyVersion: v.privacy, acceptedAt: new Date() };
};

const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
const validId = value => typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);
const normalizeEmail = value => typeof value === 'string' ? value.toLowerCase().trim() : '';
// The reset pages send the email (they never learn the account id, so the
// first step can't reveal whether an account exists). Older clients send userId.
const findResetUser = async (body) => {
  const email = normalizeEmail(body?.email);
  if (email) return User.findOne({ email });
  return validId(body?.userId) ? User.findById(body.userId) : null;
};
const unavailable = user => !user || user.isActive === false || user.isDeleted || user.accountStatus === 'deactivated';

// @route GET /api/auth/check
export const checkUserExists = asyncHandler(async (req, res) => {
  const email = normalizeEmail(req.query.email);
  if (!email) {
    return res.status(400).json({
      success: false,
      message: "Email is required",
    });
  }
  const user = await User.findOne({ email });
  res.json({
    success: true,
    exists: !!user,
  });
});

// @route POST /api/auth/login
export const loginUser = asyncHandler(async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.toLowerCase().trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";

  // Single generic failure response for "no such user" and "wrong password"
  // (M-1: prevents using login as an email-enumeration oracle).
  const invalidCredentials = () =>
    res.status(401).json({ success: false, message: "Invalid email or password." });

  if (!email || !password) return invalidCredentials();

  const user = await User.findOne({ email }).populate('role');
  if (!user) {
    return invalidCredentials();
  }

  const result = await checkLoginPassword(req, user, password);
  if (result === "locked") {
    return res.status(423).json({
      success: false,
      message: "Too many failed login attempts. This account is temporarily locked — please try again later.",
    });
  }

  if (result !== "ok") return invalidCredentials();

  // M-2: reject deactivated/suspended accounts even with a correct password.
  const block = accountBlock(user) || staffAccountBlock(user);
  if (block) return sendAccountBlock(res, block);

  const accessToken = generateAccessToken(user._id);
  const refreshToken = generateRefreshToken(user._id);
    user.refreshToken = refreshToken;
    user.lastLoginAt = new Date(); // shown as "signed in" on superadmin screens
    await user.save();

  setScopedRefreshCookies(res, "guest", refreshToken);

  return res.status(200).json({
    success: true,
    message: "Login successful",
    accessToken,
    _id: user._id,
    username: user.username,
    email: user.email,
    role: user.role?.name || 'guest',
    profilePicture: user.profilePicture,
  });
});

// @route POST /api/auth/google-login
export const googleLogin = asyncHandler(async (req, res) => {
  const { credential } = req.body;

  if (!credential || typeof credential !== "string") {
    return res.status(400).json({
      success: false,
      message: "Google credential is required",
    });
  }

  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(503).json({
      success: false,
      message: "Google authentication is not configured",
    });
  }

  let payload;
  try {
    const ticket = await client.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    payload = ticket.getPayload();
  } catch (error) {
    console.error("Google token verification failed:", error);
    return res.status(401).json({
      success: false,
      message: "Invalid Google authentication. Please try again.",
    });
  }

  if (!payload || !payload.email || payload.email_verified !== true) {
    return res.status(400).json({
      success: false,
      message: "Invalid Google token payload",
    });
  }

  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      success: false,
      message: "Database is currently disconnected. Please whitelist your IP in MongoDB Atlas.",
    });
  }

  try {
    let user = await User.findOne({ email: payload.email }).populate('role');

    if (!user) {
      // User doesn't exist - return user info for confirmation
      return res.status(200).json({
        success: false,
        needsRegistration: true,
        userInfo: {
          name: payload.name,
          email: payload.email,
          picture: payload.picture,
          given_name: payload.given_name,
          family_name: payload.family_name
        },
        message: "Account not found. Please confirm registration.",
      });
    }

    const block = accountBlock(user) || staffAccountBlock(user);
    if (block) {
      // Google has verified this email, so the staff login can be pre-filled with it.
      if (block.code === 'STAFF_ACCOUNT') return res.status(403).json({ success: false, code: block.code, message: block.message, email: user.email });
      return sendAccountBlock(res, block);
    }
    if (user.lockUntil && user.lockUntil > Date.now()) {
      const remainingMinutes = Math.ceil((user.lockUntil - Date.now()) / (60 * 1000));
      return res.status(423).json({
        success: false,
        message: `Account is temporarily locked. Try again in ${remainingMinutes} minute(s).`,
      });
    }

    // Link the Google account, and use the Google photo only when the person
    // has none: a photo they uploaded themselves is never replaced at sign-in.
    const linkGoogle = !user.googleId || !user.isGoogleUser;
    const useGooglePhoto = Boolean(payload.picture && !user.profilePicture);
    if (linkGoogle || useGooglePhoto) {
      if (useGooglePhoto) user.profilePicture = payload.picture;
      user.googleId = payload.sub;
      user.isGoogleUser = true;
      await user.save();
      if (useGooglePhoto) shareGuestPhoto(user._id).catch(() => {});
    }

    const accessToken = generateAccessToken(user._id);
    const refreshToken = generateRefreshToken(user._id);
    user.refreshToken = refreshToken;
    user.lastLoginAt = new Date(); // shown as "signed in" on superadmin screens
    await user.save();

    setScopedRefreshCookies(res, "guest", refreshToken);

    return res.status(200).json({
      success: true,
      message: "Login successful",
      accessToken,
      _id: user._id,
      fullname: user.fullname,
      username: user.username,
      email: user.email,
      role: user.role?.name || 'guest',
      profilePicture: user.profilePicture,
    });
  } catch (error) {
    console.error("Google login error:", error);
    if (error.name === 'MongooseError' || error.name === 'MongoServerError' || mongoose.connection.readyState !== 1) {
      return res.status(503).json({
        success: false,
        message: "Database is currently disconnected. Please whitelist your IP in MongoDB Atlas.",
      });
    }
    return res.status(500).json({
      success: false,
      message: error.message || "Failed to process Google login.",
    });
  }
});

// @route POST /api/auth/register
export const registerUser = asyncHandler(async (req, res) => {
  const { fullname, username, password, profilePicture } = req.body;
  const email = normalizeEmail(req.body.email);

  // Validate required fields
  if (![fullname, username, email, password].every(value => typeof value === "string" && value.length > 0)) {
    return res.status(400).json({
      success: false,
      message: "Full name, username, email, and password are required",
    });
  }
  if (req.body.acceptTerms !== true) return res.status(400).json(TERMS_REQUIRED);

  const passwordErrors = validatePasswordStrength(password);
  if (passwordErrors.length > 0) {
    return res.status(400).json({
      success: false,
      message: passwordErrors.join("; "),
    });
  }

  // Check if user already exists
  const userExists = await User.findOne({ email });
  if (userExists) {
    return res.status(400).json({
      success: false,
      message: "This email is already registered. Please log in.",
    });
  }

  try {
    // Get or create guest role
    let guestRole = await Role.findOne({ name: 'guest' });
    if (!guestRole) {
      guestRole = await Role.create({ name: 'guest' });
    }

    const userData = { 
      fullname, 
      username, 
      email, 
      password,
      role: guestRole._id,
      legalAcceptance: await legalAcceptanceNow(),
    };
    
    // Add profilePicture if provided
    if (profilePicture) {
      userData.profilePicture = profilePicture;
    }
    
    const user = await User.create(userData);

    const mailOptions = {
      from: process.env.SENDER_EMAIL,
      to: email,
      subject: `🎉 Welcome to StayHaven, ${username}! 🚀`,
      text: `
Hello ${username} 🌟,

Welcome to StayHaven! We're excited to have you here. 🎈
Your account has been successfully created with the email: ${email}.

Start exploring now: ${getFrontendUrl()}/

If you need any assistance, reach out to us at ${process.env.SUPPORT_EMAIL}. 💌

Cheers,
The StayHaven Team 🌱
      `,
    };

    let emailResult = { success: true, message: "Email sent successfully" };
    try {
      emailResult = await sendEmail(mailOptions);
      if (!emailResult.success) {
        console.warn("⚠️ Welcome email failed to send, but user was created");
      }
    } catch (error) {
      console.warn("⚠️ Welcome email failed to send:", error.message);
      // Don't fail registration if welcome email fails—user is already created
    }

    const accessToken = generateAccessToken(user._id);
    const refreshToken = generateRefreshToken(user._id);
    user.refreshToken = refreshToken;
    user.lastLoginAt = new Date(); // shown as "signed in" on superadmin screens
    await user.save();

    setScopedRefreshCookies(res, "guest", refreshToken);
    return res.status(201).json({
      success: true,
      message: "User registered successfully",
      emailStatus: emailResult.message,
      user: {
        id: user._id,
        fullname: user.fullname,
        username: user.username,
        email: user.email,
      },
      tokens: {
        accessToken,
      },
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({
        success: false,
        message: "This email is already registered. Please log in.",
      });
    }
    console.error("Registration error:", error);
    throw error;
  }
});

// @route POST /api/auth/sendSignupOtp
export const sendSignupOtp = asyncHandler(async (req, res) => {
  if (!req.body || Object.keys(req.body).length === 0) {
    return res.status(400).json({
      success: false,
      message: "Request body is empty or invalid. Please check again.",
    });
  }

  const email = normalizeEmail(req.body.email);
  const signupFormData = req.body.signupFormData;

  if (!email) {
    return res.status(400).json({
      success: false,
      message: "Email is required.",
    });
  }

  if (!signupFormData) {
    return res.status(400).json({
      success: false,
      message: "Signup form data is required.",
    });
  }

  if (!signupFormData.password) {
    return res.status(400).json({
      success: false,
      message: "Password is required in signup form data.",
    });
  }
  if (signupFormData.acceptTerms !== true) return res.status(400).json(TERMS_REQUIRED);

  const signupPasswordErrors = validatePasswordStrength(signupFormData.password);
  if (signupPasswordErrors.length > 0) {
    return res.status(400).json({
      success: false,
      message: signupPasswordErrors.join("; "),
    });
  }

  // Check if user already exists and is verified
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    return res.status(400).json({
      success: false,
      message: "This email is already registered. Please log in.",
    });
  }
  await assertEmailAllowed(email); // no code is emailed to a permanently deleted address

  // Generate OTP
  const otp = generateOTP();

  // Development: Log OTP to console so you can test without email working
  if (process.env.NODE_ENV === 'development') {
    console.log(`\n🔐 SIGNUP OTP for ${email}: ${otp}\n`);
  }

  // Invalidate any existing OTPs for this email
  await OTP.invalidateExisting(email, "signup");

  // Store OTP in MongoDB with hashed password
  await OTP.create({
    email,
    otp,
    type: "signup",
    signupFormData: {
      fullName: signupFormData.fullName || signupFormData.fullname,
      fullname: signupFormData.fullname || signupFormData.fullName,
      username: signupFormData.username,
      password: signupFormData.password, // Will be hashed by pre-save hook
      ...(await legalAcceptanceNow()),
    },
    expiresAt: new Date(Date.now() + 15 * 60 * 1000), // 15 minutes
  });

  const mailOptions = {
    from: process.env.SENDER_EMAIL,
    to: email,
    subject: `🔐 StayHaven Signup OTP - Verify Your Email 🛡️`,
    text: `
Hello ${signupFormData.fullName || signupFormData.fullname} 👋,

Welcome to StayHaven! 🎉

Your OTP for email verification is: ${otp}

This OTP is valid for the next 15 minutes. ⏰
If you didn't request this registration, please ignore this email.

Best regards,
The StayHaven Team 🌟
    `,
  };

  try {
    await sendEmail(mailOptions);

    return res.status(200).json({
      success: true,
      message: "OTP sent to your email successfully.",
      userId: email, // Return email as identifier
    });
  } catch (error) {
    console.error("❌ Failed to send OTP email:", error.message);


    if (process.env.NODE_ENV === "development") {
      return res.status(200).json({
        success: true,
        emailDelivered: false,
        message:
          "Email delivery failed. Read your OTP from the backend server console (development only).",
        userId: email,
      });
    }

    // Production: drop the pending OTP so no unusable record is left behind.
    await OTP.invalidateExisting(email, "signup");
    return res.status(500).json({
      success: false,
      message: "Failed to send OTP email. Please check your email address and try again.",
    });
  }
});

// @route POST /api/auth/verifySignupOtp
export const verifySignupOtp = asyncHandler(async (req, res) => {
  const { userId, otp } = req.body; // userId is actually email

  if (typeof userId !== "string" || typeof otp !== "string" || !/^\d{6}$/.test(otp)) {
    return res.status(400).json({
      success: false,
      message: "Email and OTP are required",
    });
  }

  const email = userId.toLowerCase().trim();

  // Find valid OTP in database
  const otpRecord = await OTP.findValidOTP(email, otp, "signup");

  if (!otpRecord) {
    return res.status(404).json({
      success: false,
      message: "OTP expired or not found. Please request a new OTP.",
    });
  }

  // Check if max attempts exceeded (5 attempts)
  if (otpRecord.attempts >= 5) {
    await OTP.deleteOne({ _id: otpRecord._id });
    return res.status(400).json({
      success: false,
      message: "Too many failed attempts. Please request a new OTP.",
    });
  }

  // Check if OTP matches
  if (otpRecord.otp !== otp) {
    await otpRecord.incrementAttempts();
    return res.status(400).json({
      success: false,
      message: "Invalid OTP. Please try again.",
    });
  }

  // Claim the code atomically so concurrent verifications cannot reuse it.
  const claimedSignup = await OTP.findOneAndUpdate({ _id: otpRecord._id, isVerified: false, attempts: { $lt: 5 }, expiresAt: { $gt: new Date() } }, { $set: { isVerified: true, verifiedAt: new Date() } });
  if (!claimedSignup) return res.status(400).json({ success: false, message: 'OTP already used. Request a new code.' });
  const { signupFormData } = otpRecord;

  try {
    // Check if user already exists
    const existingUser = await User.findOne({ email: userId });
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: "This email is already registered. Please log in.",
      });
    }

    // Get or create guest role
    let guestRole = await Role.findOne({ name: 'guest' });
    if (!guestRole) {
      guestRole = await Role.create({ name: 'guest' });
    }

    // Create new user
    const newUser = new User({
      fullname: signupFormData.fullName || signupFormData.fullname,
      username: signupFormData.username,
      email,
      password: signupFormData.password, // Already hashed from OTP record
      role: guestRole._id,
      legalAcceptance: {
        termsVersion: signupFormData.termsVersion ?? null,
        privacyVersion: signupFormData.privacyVersion ?? null,
        acceptedAt: signupFormData.acceptedAt ?? null,
      },
    });

    newUser.$locals.passwordAlreadyHashed = true;
    await newUser.save();

    // Clean up OTP record from database
    await OTP.deleteOne({ _id: otpRecord._id });

    return res.status(200).json({
      success: true,
      message: "Registration successful! You can now log in.",
    });

  } catch (error) {
    console.error("❌ Error creating user:", error);
    await OTP.deleteOne({ _id: otpRecord._id });

    if (error.code === 11000) {
      return res.status(400).json({
        success: false,
        message: "Email or username already exists. Please try with different credentials.",
      });
    }

    return res.status(500).json({
      success: false,
      message: "Failed to create user account. Please try again.",
    });
  }
});

// @route POST /api/auth/sendResetPasswordOtp
export const sendResetPasswordOtp = asyncHandler(async (req, res) => {
  if (!req.body || Object.keys(req.body).length === 0) {
    return res.status(400).json({
      success: false,
      message: "Request body is empty or invalid. Please check again.",
    });
  }

  const email = normalizeEmail(req.body.email);

  if (!email) {
    return res.status(400).json({
      success: false,
      message: "Email is required.",
    });
  }

  // Generic response whether or not the account exists (M-1: no enumeration).
  const genericResponse = {
    success: true,
    message: "If an account with this email exists, an OTP has been sent.",
  };

  const user = await User.findOne({ email });
  // Deleted, suspended or deactivated accounts can't sign in, so a new password
  // wouldn't help; they get the same answer as an unknown address.
  if (!user || accountBlock(user)) {
    return res.status(200).json(genericResponse);
  }

  const otp = generateOTP();

  // Development: Log OTP to console
  if (process.env.NODE_ENV === 'development') {
    console.log(`\n🔐 PASSWORD RESET OTP for ${email}: ${otp}\n`);
  }

  // Reuse the shared OTP collection (already used by signup) instead of the
  // ad-hoc user.resetOtp/resetOtpExpireAt fields, which are also written by
  // the staff and admin reset flows and can clobber each other (C-1 fix).
  await OTP.invalidateExisting(email, "password-reset");
  await OTP.create({
    email,
    otp,
    type: "password-reset",
    expiresAt: new Date(Date.now() + 15 * 60 * 1000), // 15 minutes
  });

  const mailOptions = {
    from: process.env.SENDER_EMAIL,
    to: user.email,
    subject: `🔒 StayHaven Password Reset OTP 🔑`,
    text: `
Hi ${user.username} 👋,

We received a request to reset your StayHaven password. 🔐
Please use the OTP below to proceed:

🔢 OTP: ${otp}

This OTP is valid for the next 15 minutes. ⏰
If you didn't request a password reset, please contact us at ${process.env.SUPPORT_EMAIL}. 🚨

Stay secure,
The StayHaven Team 🚀
    `,
  };

  try {
    await sendEmail(mailOptions);
  } catch (error) {
    console.error("❌ Failed to send password reset OTP:", error.message);

    // Same development fallback as signup: the OTP is already on the server
    // console, so let local testing continue rather than discarding it. The OTP
    // itself is never included in the response.
    if (process.env.NODE_ENV === "development") {
      return res.status(200).json({
        ...genericResponse,
        emailDelivered: false,
        message:
          "Email delivery failed. Read your OTP from the backend server console (development only).",
      });
    }

    await OTP.invalidateExisting(email, "password-reset");
    return res.status(500).json({
      success: false,
      message: "Failed to send OTP email. Please check your email address and try again.",
    });
  }

  // Same answer as for an unknown address: the next steps use the email, so
  // the response never reveals whether an account exists.
  return res.status(200).json(genericResponse);
});

// @route POST /api/auth/verifyResetPasswordOtp
export const verifyResetPasswordOtp = asyncHandler(async (req, res) => {
  const { otp } = req.body;
  const hasWho = Boolean(normalizeEmail(req.body?.email)) || validId(req.body?.userId);
  if (!hasWho || typeof otp !== "string" || !/^\d{6}$/.test(otp.trim())) {
    return res.status(400).json({
      success: false,
      message: "Enter the 6-digit code from the email.",
    });
  }

  const user = await findResetUser(req.body);
  // An unknown address gets the same answer as an expired code.
  if (!user) {
    return res.status(400).json({
      success: false,
      message: "This code has expired or was never sent. Request a new code.",
    });
  }

  const otpRecord = await OTP.findOne({
    email: user.email,
    type: "password-reset",
    isVerified: false,
    expiresAt: { $gt: new Date() },
  });

  if (!otpRecord) {
    return res.status(400).json({
      success: false,
      message: "This code has expired or was never sent. Request a new code.",
    });
  }

  // H-2: attempt lockout, same cap as the signup OTP flow.
  if (otpRecord.attempts >= 5) {
    await OTP.deleteOne({ _id: otpRecord._id });
    return res.status(400).json({
      success: false,
      message: "Too many wrong codes. Request a new code.",
    });
  }

  if (otpRecord.otp !== otp.trim()) {
    await otpRecord.incrementAttempts();
    // incrementAttempts updates this record too; 5 wrong codes use it up.
    const left = Math.max(0, 5 - (otpRecord.attempts || 0));
    return res.status(400).json({
      success: false,
      message: left > 0
        ? `That code is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.`
        : "That code is not right. Request a new code.",
    });
  }

  const resetToken = generateSecureToken();
  const claimed = await OTP.findOneAndUpdate(
    { _id: otpRecord._id, isVerified: false, attempts: { $lt: 5 }, expiresAt: { $gt: new Date() } },
    { $set: { isVerified: true, verifiedAt: new Date(), resetTokenHash: hashToken(resetToken) } }
  );
  if (!claimed) return res.status(400).json({ success: false, message: 'This code was already used. Request a new code.' });
  return res.status(200).json({ success: true, resetToken, message: 'Code confirmed. Choose a new password.' });
});

// @route POST /api/auth/resetPassword
export const resetPassword = asyncHandler(async (req, res) => {
  const { newPassword, resetToken } = req.body;
  const hasWho = Boolean(normalizeEmail(req.body?.email)) || validId(req.body?.userId);

  if (!hasWho || typeof newPassword !== "string" || typeof resetToken !== "string" || !/^[a-f0-9]{64}$/.test(resetToken)) {
    return res.status(400).json({
      success: false,
      message: "Your reset session is missing. Start again from Forgot password.",
    });
  }

  const resetPasswordErrors = validatePasswordStrength(newPassword);
  if (resetPasswordErrors.length > 0) {
    return res.status(400).json({
      success: false,
      message: resetPasswordErrors.join("; "),
      errors: resetPasswordErrors,
    });
  }

  const user = await findResetUser(req.body);

  if (!user) {
    return res.status(400).json({
      success: false,
      message: "Please verify your OTP before resetting your password.",
    });
  }

  // C-1: require a verified, unexpired, single-use OTP record — this is the
  // proof that verifyResetPasswordOtp actually ran and succeeded. Without
  // this check, anyone who knows a userId could reset any password.
  const verifiedOtp = await OTP.findOne({
    email: user.email,
    type: "password-reset",
    isVerified: true,
    resetTokenHash: hashToken(resetToken),
    expiresAt: { $gt: new Date() },
  });

  if (!verifiedOtp) {
    return res.status(400).json({
      success: false,
      message: "Please verify your OTP before resetting your password.",
    });
  }

  const isSamePassword = await user.matchPassword(newPassword);
  if (isSamePassword) {
    return res.status(400).json({
      success: false,
      message: "New password cannot be the same as the old password.",
    });
  }

  const consumed = await OTP.findOneAndDelete({ _id: verifiedOtp._id, resetTokenHash: hashToken(resetToken), expiresAt: { $gt: new Date() } });
  if (!consumed) return res.status(400).json({ success: false, message: 'Reset token expired or already used.' });
  user.password = newPassword;
  // A forgotten password often follows a lockout; the new password lets them straight in.
  user.loginAttempts = 0;
  user.lockUntil = undefined;
  await user.save();
  await clearStaffLocks(user._id);

  return res.status(200).json({
    success: true,
    email: user.email,
    message: "Password reset successfully.",
  });
});

// @route GET /api/auth/me
export const getCurrentUser = asyncHandler(async (req, res) => {
  try {
    const user = await User.findById(req.user._id).populate('role').select('-password -resetOtp -resetOtpExpireAt');
    
    if (!user) {
      return res.status(404).json({
        success: false,
        message: "User not found"
      });
    }

    return res.status(200).json({
      success: true,
      _id: user._id,
      fullname: user.fullname,
      username: user.username,
      email: user.email,
      profilePicture: user.profilePicture,
      role: user.role?.name || 'guest',
      contact: user.contact,
      roomNumber: user.roomNumber,
      isActive: user.isActive,
      createdAt: user.createdAt,
    });
  } catch (error) {
    console.error("Get current user error:", error);
    return res.status(500).json({ 
      success: false, 
      message: "Failed to fetch user data" 
    });
  }
});

// @route POST /api/auth/isAuth
export const isAuthenticated = asyncHandler(async (req, res) => {
  try {
    return res.status(200).json({ success: true, message: "User is Authenticated" });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// Identify the guest during logout even when the access token has already
// expired (valid-signature access token or scoped refresh cookie is enough).
const identifyGuestLogoutUser = (req) => {
  const header = req.headers?.authorization;
  const bearer = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : null;
  const candidates = [
    [bearer, getAccessTokenSecret(), "access"],
    [readScopedRefreshCookie(req, "guest"), getRefreshTokenSecret(), "refresh"],
  ];
  for (const [token, secret, type] of candidates) {
    if (!token || !secret) continue;
    try {
      const decoded = jwt.verify(token, secret, { algorithms: ["HS256"], ignoreExpiration: type === "access" });
      if (decoded.type === type && typeof decoded.id === "string") return decoded.id;
    } catch {
      // Try next credential.
    }
  }
  return null;
};

// @route POST /api/auth/logout
export const logoutUser = asyncHandler(async (req, res) => {
  try {
    const userId = req.user?._id || identifyGuestLogoutUser(req);
    if (userId) {
      await User.updateOne({ _id: userId }, { $set: { refreshToken: null } });
    }
    // The access token lasts 24 hours; end it now rather than when it expires.
    // The legacy access cookie is a staff credential. Guest logout revokes only its bearer.
    if (req.headers.authorization?.startsWith("Bearer ")) await revokeAccessToken(accessTokenFrom(req));
    // Clear guest refresh cookie without disrupting a concurrent staff session
    clearScopedRefreshCookies(res, req, "guest");

    return res.status(200).json({
      success: true,
      message: "Logout successful",
    });
  } catch (error) {
    console.error("Error during logout:", error);
    clearScopedRefreshCookies(res, req, "guest");
    // Still return success even if status update fails
    return res.status(200).json({
      success: true,
      message: "Logout successful",
    });
  }
});

// @route POST /api/auth/refresh
export const refreshAccessToken = asyncHandler(async (req, res) => {
  const token = readScopedRefreshCookie(req, "guest");

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "No refresh token provided",
    });
  }

  try {
    const refreshSecret = getRefreshTokenSecret();
    if (!refreshSecret) {
      return res.status(500).json({
        success: false,
        message: "Refresh token secret is not configured",
      });
    }

    const decoded = jwt.verify(token, refreshSecret, { algorithms: ["HS256"] });

    // M-3: only a genuine refresh token may mint a new access token.
    if (decoded.type !== "refresh") {
      return res.status(401).json({
        success: false,
        message: "Invalid refresh token.",
      });
    }

    const user = await User.findById(decoded.id).populate('role');
    if (staffAccountBlock(user)) return res.status(401).json({ success: false, message: 'Use staff sign-in.' });

    // The refresh token is genuine, so its owner may hear why it stopped working.
    const block = accountBlock(user);
    if (block) return sendAccountBlock(res, block);
    if (unavailable(user) || user.refreshToken !== token) {
      return res.status(401).json({
        success: false,
        message: "Invalid or expired refresh token. Please sign in again.",
      });
    }

    const nextRefreshToken = generateRefreshToken(user._id);
    const rotated = await User.updateOne(
      { _id: user._id, refreshToken: token, isActive: { $ne: false }, isDeleted: { $ne: true }, accountStatus: { $ne: 'deactivated' } },
      { $set: { refreshToken: nextRefreshToken } }
    );
    if (rotated.modifiedCount !== 1) {
      return res.status(401).json({ success: false, message: 'Refresh token already used. Please sign in again.' });
    }
    setScopedRefreshCookies(res, "guest", nextRefreshToken);
    const newAccessToken = generateAccessToken(user._id);

    return res.status(200).json({
      success: true,
      accessToken: newAccessToken,
    });
  } catch {
    return res.status(401).json({
      success: false,
      message: "Invalid refresh token.",
    });
  }
});

// @route POST /api/auth/change-password
export const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (typeof currentPassword !== "string" || typeof newPassword !== "string" || !currentPassword || !newPassword) {
    return res.status(400).json({
      success: false,
      message: "Current and new passwords are required",
    });
  }

  const user = await User.findById(req.user._id);

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  // Verify current password
  const isMatch = await user.matchPassword(currentPassword);
  if (!isMatch) {
    return res.status(401).json({
      success: false,
      message: "Current password is incorrect",
    });
  }

  // Prevent re-using the same password
  const isSameAsCurrent = await user.matchPassword(newPassword);
  if (isSameAsCurrent) {
    return res.status(400).json({
      success: false,
      message: "New password must be different from current password",
    });
  }

  // Validate new password using model helper (optional stricter rules)
  if (typeof user.validatePassword === 'function') {
    const { isValid, errors } = user.validatePassword(newPassword);
    if (!isValid) {
      return res.status(400).json({
        success: false,
        message: errors.join("; ") || "New password validation failed",
      });
    }
  } else {
    const fallbackErrors = validatePasswordStrength(newPassword);
    if (fallbackErrors.length > 0) {
      return res.status(400).json({
        success: false,
        message: fallbackErrors.join("; "),
      });
    }
  }

  // Update password
  user.password = newPassword;
  await user.save();

  return res.status(200).json({
    success: true,
    message: "Password changed successfully",
  });
});

// @route POST /api/auth/google-register
export const googleRegister = asyncHandler(async (req, res) => {
  const { credential } = req.body;

  if (!credential || typeof credential !== "string") {
    return res.status(400).json({
      success: false,
      message: "Google credential is required",
    });
  }
  if (req.body.acceptTerms !== true) return res.status(400).json(TERMS_REQUIRED);

  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(503).json({
      success: false,
      message: "Google authentication is not configured",
    });
  }

  try {
    const ticket = await client.verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();

    if (!payload || !payload.email || payload.email_verified !== true) {
      return res.status(400).json({
        success: false,
        message: "Invalid Google token payload",
      });
    }

    // Check if user already exists
    const existingUser = await User.findOne({ email: payload.email });
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: "Account already exists. Please login instead.",
      });
    }

    // Get or create guest role
    let guestRole = await Role.findOne({ name: 'guest' });
    if (!guestRole) {
      guestRole = await Role.create({ name: 'guest' });
    }

    // Create new user with Google info
    const userData = {
      fullname: payload.name,
      username: payload.email.split('@')[0], // Use email prefix as username
      email: payload.email,
      password: crypto.randomBytes(32).toString('hex'), // Generate random password
      profilePicture: payload.picture,
      isGoogleUser: true,
      role: guestRole._id,
      legalAcceptance: await legalAcceptanceNow(),
    };

    const user = await User.create(userData);

    // Send welcome email
    const mailOptions = {
      from: process.env.SENDER_EMAIL,
      to: payload.email,
      subject: `🎉 Welcome to StayHaven, ${payload.given_name || payload.name}! 🚀`,
      text: `
Hello ${payload.given_name || payload.name} 🌟,

Welcome to StayHaven! We're excited to have you here. 🎈
Your account has been successfully created with Google Sign-In.

Email: ${payload.email}

Start exploring now: ${getFrontendUrl()}/

If you need any assistance, reach out to us at ${process.env.SUPPORT_EMAIL}. 💌

Cheers,
The StayHaven Team 🌱
      `,
    };

    try {
      await sendEmail(mailOptions);
    } catch (emailError) {
      console.error("Failed to send welcome email:", emailError);
    }

    const accessToken = generateAccessToken(user._id);
    const refreshToken = generateRefreshToken(user._id);
    user.refreshToken = refreshToken;
    user.lastLoginAt = new Date(); // shown as "signed in" on superadmin screens
    await user.save();

    setScopedRefreshCookies(res, "guest", refreshToken);

    return res.status(201).json({
      success: true,
      message: "Registration successful with Google",
      accessToken,
      _id: user._id,
      username: user.username,
      email: user.email,
      role: 'guest',
      profilePicture: user.profilePicture,
    });
  } catch (error) {
    console.error("Google registration error:", error);
    return res.status(500).json({
      success: false,
      message: "Google registration failed. Please try again.",
    });
  }
});

// Legacy register function for compatibility
export const register = registerUser;

// @route DELETE /api/v1/auth/account
// Any signed-in person (guest, hotel staff, owner, superadmin) deletes their
// own account. Same soft delete as the superadmin's: history (bookings,
// orders, audit) is kept, the account can no longer sign in, and every
// session is revoked. The email and username are freed, so the person can
// sign up again on their own, as a new account, whenever they like.
export const deleteMyAccount = asyncHandler(async (req, res) => {
  const confirm = typeof req.body?.confirm === "string" ? req.body.confirm.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (confirm !== "DELETE") {
    return res.status(400).json({ success: false, message: 'Type DELETE to confirm.' });
  }

  const user = await User.findById(req.user._id).populate("role", "name");
  if (!user || user.isDeleted) return res.status(404).json({ success: false, message: "Account not found." });

  // Google accounts have no password the person knows; typing DELETE is the confirmation.
  if (!user.isGoogleUser && !(await user.matchPassword(password))) {
    return res.status(401).json({ success: false, message: "Your password is incorrect." });
  }

  const role = effectiveRole(user);
  if (role === "superadmin") {
    const superRole = await Role.findOne({ name: "superadmin" });
    const others = await User.countDocuments({ _id: { $ne: user._id }, role: superRole?._id, isActive: { $ne: false }, isDeleted: { $ne: true } });
    if (others < 1) {
      return res.status(409).json({ success: false, message: "You are the only StayHaven Admin. Make someone else a superadmin before deleting your account." });
    }
  }

  // An owner's hotels would be left with no one in charge.
  const ownedCompanies = await Company.find({ owner: user._id }).select("_id").lean();
  const liveHotels = await Hotel.countDocuments({
    deletedAt: null,
    $or: [{ owner: user._id }, { company: { $in: ownedCompanies.map((c) => c._id) } }],
  });
  if (liveHotels > 0) {
    return res.status(409).json({
      success: false,
      message: `You own ${liveHotels} hotel${liveHotels === 1 ? "" : "s"} on StayHaven. Contact StayHaven support to close or transfer ${liveHotels === 1 ? "it" : "them"} before deleting your account.`,
    });
  }

  // A stay in progress or still to come would be left with nobody able to see it.
  if (await hasLiveStay(user._id)) {
    return res.status(409).json({
      success: false,
      message: "You have a current or upcoming stay. Cancel it or wait until it ends before deleting your account.",
    });
  }

  const before = { _id: user._id, email: user.email, fullname: user.fullname, role, isActive: user.isActive, isDeleted: user.isDeleted };
  user.isDeleted = true;
  user.deletedAt = new Date();
  user.deletedBy = user._id;
  user.isActive = false;
  user.passwordChangedAt = new Date();
  user.refreshToken = null;
  await user.save();
  await releaseAccountIdentity(user);
  await logAudit(user._id, "delete_own_account", "user", user._id, before, { ...before, isActive: false, isDeleted: true }, req);

  const expired = { ...authCookieBase(), expires: new Date(0) };
  res.cookie("refreshToken", "", expired);
  res.cookie("guestRefreshToken", "", expired);
  res.cookie("staffRefreshToken", "", expired);
  res.cookie("accessToken", "", expired);
  return res.status(200).json({ success: true, message: "Your account has been deleted." });
});
