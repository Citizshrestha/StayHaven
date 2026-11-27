import { User } from "../models/user.schema.js";
import { accountBlock, sendAccountBlock } from "../utils/accountStatus.js";
import { Role } from "../models/role.schema.js";
import { Hotel } from "../models/hotel.schema.js";
// import { Company } from "../models/company.schema.js";
import jwt from "jsonwebtoken";
import { asyncHandler } from "../utils/asyncHandler.js";
import {
  generateAccessToken,
  generateRefreshToken,
  generateSecureToken,
  hashToken,
  getRefreshTokenSecret,
  getAccessTokenSecret,
} from "../utils/tokenUtils.js";
import { accessTokenFrom, revokeAccessToken } from "../utils/tokenRevocation.js";
import { validatePasswordStrength } from "../utils/passwordValidation.js";
import { transporter } from "../config/nodemailer.js";
import { uploadToCloudinary } from "../middleware/upload.js";
import { STAFF_ROLES, staffHomeRoute } from "../utils/staffRoleRoutes.js";
import {
  authCookieBase,
  ACCESS_COOKIE_MAX_AGE,
  setScopedRefreshCookies,
  readScopedRefreshCookie,
  clearScopedRefreshCookies,
} from "../utils/cookies.js";
import { applyCanonicalRole, effectiveRole } from "../utils/roles.js";
import { getFrontendUrl } from "../utils/frontendUrl.js";
import { OAuth2Client } from "google-auth-library";
import {
  INVITE_TTL_MS,
  inviteEligibility,
  findInvite,
  describeInvite,
  sessionUser,
  convertGuestToStaff,
  markAccepted,
  hasGuestInvite,
  isPendingNewStaff,
} from "../services/staffInvites.js";

const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);
// import { JWT } from "google-auth-library";

// How long a just-rotated staff refresh token may still mint an access token
// (two tabs or two requests refreshing at the same moment).
const REFRESH_REUSE_GRACE_MS = 30 * 1000;

// Who may invite staff, and which roles each may invite. Receptionists invite
// the floor team (waiter, kitchen, housekeeping, maintenance) for their hotel.
const INVITE_MANAGERS = ["owner", "hoteladmin", "manager", "receptionist"];
const PROPERTY_SCOPED = ["hoteladmin", "manager", "receptionist"];
const invitableRolesFor = (actorRole) => ({
  owner: ["chief", "waiter", "receptionist", "housekeeping", "maintenance", "manager"],
  hoteladmin: ["chief", "waiter", "receptionist", "housekeeping", "maintenance", "manager"],
  manager: ["chief", "waiter", "receptionist", "housekeeping", "maintenance"],
  receptionist: ["chief", "waiter", "housekeeping", "maintenance"],
})[actorRole] || [];

const isAssignedToProperty = (user, propertyId) =>
  user.assignedProperties?.some((assigned) => String(assigned?._id || assigned) === String(propertyId));

const getStaffInviteEmailTemplate = ({
  staffName,
  managerName,
  propertyName,
  role,
  inviteLink,
  expiresIn,
}) => {
  // Names come from request bodies / profiles: escape everything interpolated
  // into the email HTML (the invite link is server-built).
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  staffName = esc(staffName);
  managerName = esc(managerName);
  propertyName = esc(propertyName);
  inviteLink = esc(inviteLink);
  expiresIn = esc(expiresIn);
  // Ensure role is displayed properly
  const roleDisplay = esc(role || "Staff Member");

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin: 0; padding: 0; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f0f4f8;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f0f4f8; padding: 40px 20px;">
        <tr>
          <td align="center">
            <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0, 0, 0, 0.1);">
              
              <!-- Header -->
              <tr>
                <td style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 40px 30px; text-align: center;">
                  <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">Welcome to ${propertyName}!</h1>
                  <p style="margin: 10px 0 0; color: rgba(255,255,255,0.9); font-size: 16px;">You've been invited to join our team</p>
                </td>
              </tr>
              
              <!-- Content -->
              <tr>
                <td style="padding: 40px 30px;">
                  <p style="margin: 0 0 20px; font-size: 16px; color: #374151;">Hi <strong style="color: #1f2937;">${staffName}</strong>,</p>
                  
                  <p style="margin: 0 0 25px; font-size: 16px; color: #374151; line-height: 1.6;">
                    <strong style="color: #667eea;">${managerName}</strong> has invited you to join 
                    <strong style="color: #1f2937;">${propertyName}</strong> as a 
                    <span style="display: inline-block; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 4px 12px; border-radius: 20px; font-size: 14px; font-weight: 600;">${roleDisplay}</span>
                  </p>
                  
                  <p style="margin: 0 0 30px; font-size: 16px; color: #374151;">Click the button below to set up your account and get started:</p>
                  
                  <!-- CTA Button -->
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                    <tr>
                      <td align="center">
                        <a href="${inviteLink}" style="display: inline-block; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: #ffffff; text-decoration: none; padding: 16px 40px; border-radius: 8px; font-size: 16px; font-weight: 600; box-shadow: 0 4px 15px rgba(102, 126, 234, 0.4);">Accept Invitation & Set Up Account</a>
                      </td>
                    </tr>
                  </table>
                  
                  <!-- Warning Box -->
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top: 30px;">
                    <tr>
                      <td style="background-color: #fef3c7; border-left: 4px solid #f59e0b; border-radius: 0 8px 8px 0; padding: 16px 20px;">
                        <p style="margin: 0; font-size: 14px; color: #92400e;">
                          <strong>⏰ Important:</strong> This invitation expires in <strong>${expiresIn}</strong>. Please complete your registration before then.
                        </p>
                      </td>
                    </tr>
                  </table>
                  
                  <p style="margin: 30px 0 0; font-size: 14px; color: #6b7280;">If you didn't expect this invitation, you can safely ignore this email.</p>
                </td>
              </tr>
              
              <!-- Footer -->
              <tr>
                <td style="background-color: #f9fafb; padding: 25px 30px; text-align: center; border-top: 1px solid #e5e7eb;">
                  <p style="margin: 0 0 5px; font-size: 14px; color: #374151; font-weight: 500;">Best regards,</p>
                  <p style="margin: 0; font-size: 14px; color: #667eea; font-weight: 600;">The ${propertyName} Team</p>
                  <p style="margin: 15px 0 0; font-size: 12px; color: #9ca3af;">This is an automated message. Please do not reply to this email.</p>
                </td>
              </tr>
              
            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `;
};

// Everything after the person proved who they are (password, Google or an
// accepted invitation): role, account and hotel checks, then the session.
const finishStaffLogin = async (req, res, user) => {
  // Check if user has a staff role
  // Use companyRole as fallback if role.name is not available
  const allowedRoles = STAFF_ROLES;
  applyCanonicalRole(user);
  const userRoleName = effectiveRole(user);

  // Make role check case-insensitive
  const isAllowedRole =
    userRoleName &&
    allowedRoles.some(
      (role) => role.toLowerCase() === userRoleName.toLowerCase()
    );

  // A deleted or suspended account hears that first, whatever its role.
  const block = accountBlock(user);
  if (block) return sendAccountBlock(res, block);

  if (!isAllowedRole) {
    // The password was right, so saying it's a guest account reveals nothing new.
    return res.status(403).json({
      success: false,
      code: "GUEST_ACCOUNT",
      message: "This is a guest account. Please sign in from the guest login page.",
      email: user.email,
    });
  }

  // Superadmin is a platform-level role overseeing every company/hotel —
  // it's never scoped to one company or property, so the checks below
  // (which exist for hotel staff) don't apply to it.
  const isSuperadmin = userRoleName?.toLowerCase() === "superadmin";

  // Check if user belongs to a company
  if (!isSuperadmin && !user.company) {
    return res.status(403).json({
      success: false,
      message: "No company assigned. Contact your administrator.",
    });
  }

  // Check if user has assigned properties (hotel). A new Hotel Owner may sign
  // in before StayHaven adds their hotel: their dashboard shows a welcome screen.
  const isOwner = userRoleName?.toLowerCase() === "owner";
  if (!isSuperadmin && !isOwner && (!user.assignedProperties || user.assignedProperties.length === 0)) {
    return res.status(403).json({
      success: false,
      message: "No property assigned. Contact your manager.",
    });
  }

  // Generate tokens
  const accessToken = generateAccessToken(user._id);
  const refreshToken = generateRefreshToken(user._id);

  // Cookie options for cross-origin compatibility
  const cookieOptions = authCookieBase();

  // Set access token cookie (24 hours for persistent sessions)
  res.cookie("accessToken", accessToken, {
    ...cookieOptions,
    maxAge: ACCESS_COOKIE_MAX_AGE,
  });

  // Set scoped staff refresh cookie (+ legacy fallback)
  setScopedRefreshCookies(res, "staff", refreshToken);

  // Save refresh token to database (for rotation)
  user.refreshToken = refreshToken;
  user.lastLoginAt = new Date(); // shown as "signed in" on superadmin screens
  await user.save();

  // Determine redirect path based on role (shared map, mirrored in the frontend)
  const redirectPath = staffHomeRoute(userRoleName) || "/staff/login";

  // Audit log successful login
  req.audit?.loginSuccess(user._id, user.email);

  return res.status(200).json({
    success: true,
    message: "Login successful",
    accessToken,
    user: {
      _id: user._id,
      fullname: user.fullname,
      username: user.username,
      email: user.email,
      profilePicture: user.profilePicture,
      role: userRoleName,
      // Superadmin has no company/property scope — both are legitimately
      // absent for that role, so this stays null-safe rather than assuming
      // every logged-in staff member belongs to exactly one hotel.
      company: user.company
        ? { _id: user.company._id, name: user.company.name }
        : null,
      assignedProperties: (user.assignedProperties || []).map((prop) => ({
        _id: prop._id,
        name: prop.name,
        address: prop.location?.address || '',
        city: prop.location?.city || '',
        phone: prop.contact?.phone || '',
        email: prop.contact?.email || '',
        website: prop.contact?.website || '',
      })),
      // Current active property (first one or selected)
      activeProperty: user.assignedProperties?.[0]
        ? {
          _id: user.assignedProperties[0]._id,
          name: user.assignedProperties[0].name,
          address: user.assignedProperties[0].location?.address || '',
          city: user.assignedProperties[0].location?.city || '',
          phone: user.assignedProperties[0].contact?.phone || '',
          email: user.assignedProperties[0].contact?.email || '',
          website: user.assignedProperties[0].contact?.website || '',
        }
        : null,
    },
    redirectPath,
  });
};

export const staffLogin = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  if (typeof email !== "string" || typeof password !== "string" || !email || !password) {
    return res.status(400).json({
      success: false,
      message: "Email and password are required",
    });
  }

  const identifier = String(email).trim().toLowerCase();

  // Find user with role (allow login via email or username)
  const user = await User.findOne({
    $or: [{ email: identifier }, { username: identifier }],
  })
    .populate("role")
    .populate("company")
    .populate("assignedProperties");

  if (!user) {
    req.audit?.loginFailure(identifier, "User not found");
    return res.status(401).json({
      success: false,
      message: "Invalid credentials",
    });
  }

  // Check if account is locked due to brute force
  if (user.isLocked) {
    const lockRemaining = Math.ceil((user.lockUntil - Date.now()) / 60000);
    req.audit?.accountLocked(user.email, `${lockRemaining} minutes remaining`);
    return res.status(423).json({
      success: false,
      message: `Account is temporarily locked due to too many failed login attempts. Please try again in ${lockRemaining} minute(s).`,
    });
  }

  // Check password
  const isMatch = await user.matchPassword(password);
  if (!isMatch) {
    // Increment failed login attempts
    await user.incrementLoginAttempts();
    req.audit?.loginFailure(user.email, "Invalid password");
    return res.status(401).json({
      success: false,
      message: "Invalid credentials",
    });
  }

  // Successful password match — reset any failed login attempts
  if (user.loginAttempts > 0) {
    await user.resetLoginAttempts();
  }

  return finishStaffLogin(req, res, user);
});

export const getStaffProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id)
    .populate("role")
    .populate("company")
    .populate("assignedProperties")
    .select("-password -resetOtp -resetOtpExpireAt");

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  return res.status(200).json({
    success: true,
    user: {
      _id: user._id,
      fullname: user.fullname,
      username: user.username,
      email: user.email,
      profilePicture: user.profilePicture,
      role: user.role?.name,
      company: user.company
        ? {
          _id: user.company._id,
          name: user.company.name,
        }
        : null,
      assignedProperties:
        user.assignedProperties?.map((prop) => ({
          _id: prop._id,
          name: prop.name,
        })) || [],
      isActive: user.isActive,
      createdAt: user.createdAt,
    },
  });
});

export const registerStaff = asyncHandler(async (req, res) => {
  const { fullname, username, email, password, role, propertyId } = req.body;

  // Validate required fields
  if (!fullname || !username || !email || !password || !role || !propertyId) {
    return res.status(400).json({
      success: false,
      message:
        "All fields are required: fullname, username, email, password, role, propertyId",
    });
  }

  if (typeof email !== "string" || typeof username !== "string" || typeof fullname !== "string" || typeof password !== "string") {
    return res.status(400).json({
      success: false,
      message: "Invalid input types",
    });
  }

  const passwordErrors = validatePasswordStrength(password);
  if (passwordErrors.length > 0) {
    return res.status(400).json({
      success: false,
      message: "Password does not meet strength requirements",
      errors: passwordErrors,
    });
  }

  // Check if registering user has permission (must be manager, admin, or owner)
  const allowedToRegister = ["manager", "hoteladmin", "owner"];
  if (!allowedToRegister.includes(req.user.role.name)) {
    return res.status(403).json({
      success: false,
      message: "Only managers, admins, or owners can register staff",
    });
  }

  // Validate role
  const allowedRoles = ["chief", "waiter", "receptionist"];
  if (!allowedRoles.includes(role)) {
    return res.status(400).json({
      success: false,
      message: `Invalid role. Allowed roles: ${allowedRoles.join(", ")}`,
    });
  }

  // Check if email already exists
  const existingUser = await User.findOne({ email: email.toLowerCase() });
  if (existingUser) {
    return res.status(400).json({
      success: false,
      message: "Email already registered",
    });
  }

  // Check if username already exists
  const existingUsername = await User.findOne({ username });
  if (existingUsername) {
    return res.status(400).json({
      success: false,
      message: "Username already taken",
    });
  }

  // Verify property exists and belongs to the same company (query-scoped for security)
  const property = await Hotel.findOne({
    _id: propertyId,
    company: req.user.company,
    deletedAt: null,
  });
  if (!property) {
    return res.status(404).json({
      success: false,
      message: "Property not found or access denied",
    });
  }
  if (["manager", "hoteladmin"].includes(req.user.role.name) && !isAssignedToProperty(req.user, property._id)) {
    return res.status(403).json({ success: false, message: "You are not assigned to this property" });
  }

  // Get or create the role
  let staffRole = await Role.findOne({ name: role });
  if (!staffRole) {
    staffRole = await Role.create({ name: role });
  }

  // Create new staff user
  const newStaff = await User.create({
    fullname,
    username,
    email: email.toLowerCase(),
    password,
    role: staffRole._id,
    company: req.user.company,
    companyRole: role,
    assignedProperties: [propertyId],
    isActive: true,
  });

  return res.status(201).json({
    success: true,
    message: `${role.charAt(0).toUpperCase() + role.slice(1)
      } staff registered successfully`,
    staff: {
      _id: newStaff._id,
      fullname: newStaff.fullname,
      username: newStaff.username,
      email: newStaff.email,
      role: role,
      assignedProperty: property.name,
    },
  });
});

export const getPropertyStaff = asyncHandler(async (req, res) => {
  const { propertyId } = req.params;

  // Check if user has permission
  const allowedRoles = ["manager", "hoteladmin", "owner"];
  if (!allowedRoles.includes(req.user.role.name)) {
    return res.status(403).json({
      success: false,
      message: "Access denied",
    });
  }

  // Verify property belongs to user's company (query-scoped for security)
  const property = await Hotel.findOne({
    _id: propertyId,
    company: req.user.company
  });
  if (!property) {
    return res.status(403).json({
      success: false,
      message: "Property not found or access denied",
    });
  }
  if (["manager", "hoteladmin"].includes(req.user.role.name) && !isAssignedToProperty(req.user, property._id)) {
    return res.status(403).json({ success: false, message: "You are not assigned to this property" });
  }

  // Get all staff assigned to this property
  const staff = await User.find({
    assignedProperties: propertyId,
    company: req.user.company,
    staffRemovedAt: null,
  })
    .populate("role")
    .select("-password -resetOtp -resetOtpExpireAt");

  return res.status(200).json({
    success: true,
    count: staff.length,
    staff: staff.map((s) => ({
      _id: s._id,
      fullname: s.fullname,
      username: s.username,
      email: s.email,
      role: s.role?.name,
      isActive: s.isActive,
      createdAt: s.createdAt,
    })),
  });
});

export const updateStaffStatus = asyncHandler(async (req, res) => {
  const { staffId } = req.params;
  const { isActive } = req.body;

  // Check if user has permission
  const allowedRoles = ["manager", "hoteladmin", "owner"];
  if (!allowedRoles.includes(req.user.role.name)) {
    return res.status(403).json({
      success: false,
      message: "Access denied",
    });
  }

  // Find staff member (query-scoped by company for security)
  const staff = await User.findOne({
    _id: staffId,
    company: req.user.company,
    staffRemovedAt: null,
  }).populate("role");
  if (!staff) {
    return res.status(404).json({
      success: false,
      message: "Staff member not found or access denied",
    });
  }

  if (['manager', 'hoteladmin'].includes(req.user.role.name) && !staff.assignedProperties?.some((property) => req.user.assignedProperties?.some((assigned) => String(assigned?._id || assigned) === String(property?._id || property)))) {
    return res.status(403).json({ success: false, message: 'You are not assigned to this property' });
  }

  // Update status
  staff.isActive = isActive;
  await staff.save();

  return res.status(200).json({
    success: true,
    message: `Staff ${isActive ? "activated" : "deactivated"} successfully`,
    staff: {
      _id: staff._id,
      fullname: staff.fullname,
      isActive: staff.isActive,
    },
  });
});

// Logout must revoke the server-side refresh token even when the access token
// has already expired (the usual case after a long idle shift), so identify the
// user from a correctly signed access token (expiry ignored) or the refresh cookie.
const identifyLogoutUser = (req) => {
  const header = req.headers.authorization;
  const bearer = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7) : null;
  const candidates = [
    [bearer || req.cookies?.accessToken, getAccessTokenSecret(), "access"],
    [readScopedRefreshCookie(req, "staff"), getRefreshTokenSecret(), "refresh"],
  ];
  for (const [token, secret, type] of candidates) {
    if (!token || !secret) continue;
    try {
      const decoded = jwt.verify(token, secret, { algorithms: ["HS256"], ignoreExpiration: type === "access" });
      if (decoded.type === type && typeof decoded.id === "string") return decoded.id;
    } catch {
      // Try the next credential.
    }
  }
  return null;
};

export const staffLogout = asyncHandler(async (req, res) => {
  const userId = req.user?._id || identifyLogoutUser(req);
  if (userId) {
    // Audit log logout
    req.audit?.logout(userId);
    // clear refresh token in db
    await User.findByIdAndUpdate(userId, {
      refreshToken: null,
    });
  }
  // The access token lasts 24 hours; end it now rather than when it expires.
  await revokeAccessToken(accessTokenFrom(req));

  // Cookie options matching login for proper clearing
  const cookieOptions = { ...authCookieBase(), expires: new Date(0) };

  clearScopedRefreshCookies(res, req, "staff");
  res.cookie("accessToken", "", cookieOptions);

  return res.status(200).json({
    success: true,
    message: "Logout successful",
  });
});

export const refreshAccessToken = asyncHandler(async (req, res) => {
  const refreshToken = readScopedRefreshCookie(req, "staff");

  if (!refreshToken) {
    return res.status(401).json({
      success: false,
      message: "No Refresh Token Provided",
    });
  }

  let decoded;
  try {
    const refreshSecret = getRefreshTokenSecret();
    if (!refreshSecret) {
      return res.status(500).json({
        success: false,
        message: "Refresh token secret is not configured",
      });
    }

    decoded = jwt.verify(refreshToken, refreshSecret, { algorithms: ["HS256"] });
  } catch {
    return res.status(401).json({
      success: false,
      message: "Invalid or Expired Refresh Token",
    });
  }

  // M-3: only a genuine refresh token may mint new tokens here.
  if (decoded.type !== "refresh") {
    return res.status(401).json({
      success: false,
      message: "Invalid Refresh Token. Please Login Again",
    });
  }

  const invalid = () => res.status(401).json({
    success: false,
    message: "Invalid Refresh Token. Please Login Again",
  });
  const user = await User.findById(decoded.id).select("+previousRefreshTokenHash +refreshRotatedAt");
  if (!user) return invalid();
  // The refresh token is genuine, so its owner may hear why it stopped working.
  const block = accountBlock(user);
  if (block) {
    await User.updateOne({ _id: user._id }, { $set: { refreshToken: null } });
    return sendAccountBlock(res, block);
  }

  const presentedHash = hashToken(refreshToken);
  const newAccessToken = generateAccessToken(user._id);
  const newRefreshToken = generateRefreshToken(user._id);
  // Atomic compare-and-swap: of two simultaneous requests carrying the same
  // cookie exactly one rotates; the other falls through to the grace check.
  const rotated = user.refreshToken === refreshToken && (await User.updateOne(
    { _id: user._id, refreshToken },
    { $set: { refreshToken: newRefreshToken, previousRefreshTokenHash: presentedHash, refreshRotatedAt: new Date() } }
  )).modifiedCount === 1;

  if (!rotated) {
    const latest = await User.findById(user._id).select("+previousRefreshTokenHash +refreshRotatedAt");
    const withinGrace = latest?.previousRefreshTokenHash === presentedHash && latest.refreshToken &&
      latest.refreshRotatedAt && Date.now() - latest.refreshRotatedAt.getTime() < REFRESH_REUSE_GRACE_MS;
    if (!withinGrace) {
      // Token reuse detected: revoke the whole session family for this user.
      await User.updateOne({ _id: user._id }, { $set: { refreshToken: null, previousRefreshTokenHash: null } });
      return invalid();
    }
    // A parallel tab rotated this token a moment ago and its response already
    // set the new cookie, so only a fresh access token is returned here.
    return res.status(200).json({
      success: true,
      message: "Tokens refresh successfully!",
      accessToken: newAccessToken,
    });
  }

  // Cookie options for cross-origin compatibility
  const cookieOptions = authCookieBase();

  // set new cookies
  res.cookie("accessToken", newAccessToken, {
    ...cookieOptions,
    maxAge: ACCESS_COOKIE_MAX_AGE,
  });

  setScopedRefreshCookies(res, "staff", newRefreshToken);

  // return success response with new accessToken
  return res.status(200).json({
    success: true,
    message: "Tokens refresh successfully!",
    accessToken: newAccessToken,
  });
});

export const inviteStaff = asyncHandler(async (req, res) => {
  const fullname = typeof req.body.fullname === 'string' ? req.body.fullname.trim() : '';
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const role = typeof req.body.role === 'string' ? req.body.role.trim().toLowerCase() : '';
  const { propertyId } = req.body;

  // validate if all data is provided
  if (fullname.length < 2 || fullname.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !role || !/^[a-f\d]{24}$/i.test(String(propertyId || ''))) {
    return res.status(400).json({
      success: false,
      message: "All fields are required",
    });
  }

  if (!req.user.role || !INVITE_MANAGERS.includes(req.user.role.name)) {
    return res.status(403).json({
      success: false,
      message: "Only owners, hotel admins, managers or receptionists can invite staff",
    });
  }

  // Which roles this person may invite.
  const allowedRoles = invitableRolesFor(req.user.role.name);
  if (!allowedRoles.includes(role)) {
    return res.status(400).json({
      success: false,
      message: `Invalid Role. Allowed ${allowedRoles.join(", ")}`,
    });
  }

  // check if property exists and belongs to the company (query-scoped for security)
  const property = await Hotel.findOne({
    _id: propertyId,
    company: req.user.company
  });
  if (!property) {
    return res.status(404).json({
      success: false,
      message: "Property not found or access denied",
    });
  }
  if (PROPERTY_SCOPED.includes(req.user.role.name) && !req.user.assignedProperties?.some((item) => String(item?._id || item) === String(property._id))) {
    return res.status(403).json({ success: false, message: 'You are not assigned to this property' });
  }
  // Who is this email? New person, an earlier invite or removed staff member of
  // this company, or an existing guest account (no current/upcoming stay).
  const existingUser = await User.findOne({ email }).populate("role", "name");
  const eligibility = await inviteEligibility(existingUser, { companyId: req.user.company?._id || req.user.company, propertyId: property._id });
  if (eligibility.status) {
    return res.status(eligibility.status).json({ success: false, code: eligibility.code, message: eligibility.message });
  }

  // generate secure invite token (valid 48 hours)
  const inviteToken = generateSecureToken();
  const hashedToken = hashToken(inviteToken);
  const inviteExpires = new Date(Date.now() + INVITE_TTL_MS);

  // get or create role
  let staffRole = await Role.findOne({ name: role });
  if (!staffRole) {
    staffRole = await Role.create({ name: role });
  }

  let newStaff;
  if (eligibility.kind === "guest") {
    // The guest account stays a guest until they accept.
    newStaff = eligibility.user;
    newStaff.inviteToken = hashedToken;
    newStaff.inviteTokenExpireAt = inviteExpires;
    newStaff.staffInvite = { role, company: req.user.company?._id || req.user.company, property: property._id, invitedBy: req.user._id, invitedAt: new Date() };
    await newStaff.save();
  } else if (eligibility.kind === "reinvite") {
    // An expired invitation, or someone removed from the team earlier.
    newStaff = eligibility.user;
    newStaff.fullname = fullname;
    newStaff.role = staffRole._id;
    newStaff.companyRole = role;
    newStaff.inviteToken = hashedToken;
    newStaff.inviteTokenExpireAt = inviteExpires;
    newStaff.invitedAt = new Date();
    newStaff.createdBy = req.user._id;
    newStaff.assignedProperties = [property._id];
    newStaff.isActive = false;
    newStaff.accountStatus = "invited";
    newStaff.onboardedAt = null;
    newStaff.staffRemovedAt = null;
    newStaff.refreshToken = null;
    await newStaff.save();
  } else {
    newStaff = await User.create({
      fullname,
      username: email.split("@")[0] + "_" + Date.now(), //temp username
      email,
      password: generateSecureToken(),
      role: staffRole._id,
      companyRole: role,
      company: req.user.company,
      assignedProperties: [property._id],
      isActive: false, // can't sign in until they accept
      accountStatus: "invited",
      inviteToken: hashedToken,
      inviteTokenExpireAt: inviteExpires,
      invitedAt: new Date(),
      createdBy: req.user._id,
    });
  }

  // build invite link
  const frontendUrl = getFrontendUrl();
  const inviteLink = `${frontendUrl}/staff/onboard?token=${inviteToken}`;

  // send invite email
  const managerName = req.user.fullname || "Your Manager";
  const roleCapitalized = role.charAt(0).toUpperCase() + role.slice(1);

  const emailTemplate = getStaffInviteEmailTemplate({
    staffName: eligibility.kind === "guest" ? newStaff.fullname : fullname,
    managerName: managerName,
    propertyName: property.name,
    role: roleCapitalized,
    inviteLink: inviteLink,
    expiresIn: "48 hours",
  });

  let emailDelivered = true;
  try {
    await transporter.sendMail({
      from: `"${property.name} via StayHaven" <${process.env.SENDER_EMAIL}>`,
      replyTo: property.contact?.email || process.env.SENDER_EMAIL,
      to: email,
      subject: `You're Invited to Join as ${role.charAt(0).toUpperCase() + role.slice(1)
        } at ${property.name}`,
      html: emailTemplate,
    });
  } catch (emailError) {
    emailDelivered = false;
    console.error("Failed to send invite email:", emailError);
  }

  return res.status(200).json({
    success: true,
    message: emailDelivered ? `Invitation sent to ${email}` : 'Invitation created but email delivery failed. Fix email configuration and resend the invitation.',
    emailDelivered,
    staff: {
      _id: newStaff._id,
      fullname: newStaff.fullname,
      email: newStaff.email,
      role: role,
      propertyName: property.name,
      accountStatus: "invited",
      invitedAt: newStaff.staffInvite?.invitedAt || newStaff.invitedAt,
      existingAccount: eligibility.kind === "guest",
    },
  });
});

const sendInviteError = (res, error) =>
  res.status(error.status).json({ success: false, code: error.code, expired: error.expired === true, message: error.message });

// Re-read the accepted account the way the staff login needs it.
const loadForLogin = (id) => User.findById(id).populate("role").populate("company").populate("assignedProperties");

// Shown on the invitation page: what the invitation is for, and who (if anyone)
// is signed in on this device, so the page can offer one-click accept.
export const verifyInviteToken = asyncHandler(async (req, res) => {
  const invite = await findInvite(req.params.token);
  if (invite.error) return sendInviteError(res, invite.error);
  const viewer = await sessionUser(req);
  return res.status(200).json({
    success: true,
    invite: describeInvite(invite),
    viewer: viewer
      ? { email: viewer.email, fullname: viewer.fullname, isInvitee: String(viewer._id) === String(invite.user._id) }
      : null,
  });
});

// A new person accepts with a password (and may correct their name).
export const completeOnBoarding = asyncHandler(async (req, res) => {
  const { token, password } = req.body;
  if (typeof password !== "string" || !password) {
    return res.status(400).json({ success: false, message: "Choose a password for your account" });
  }
  const invite = await findInvite(token);
  if (invite.error) return sendInviteError(res, invite.error);
  if (invite.kind !== "new") {
    return res.status(409).json({ success: false, code: "EXISTING_ACCOUNT", message: "This email already has a StayHaven account. Sign in with it to accept." });
  }
  const passwordErrors = validatePasswordStrength(password);
  if (passwordErrors.length > 0) {
    return res.status(400).json({ success: false, message: passwordErrors[0] || "Password does not meet strength requirement", errors: passwordErrors });
  }
  const user = invite.user;
  const fullname = typeof req.body.fullname === "string" ? req.body.fullname.trim() : "";
  if (fullname) {
    if (fullname.length < 2 || fullname.length > 120) return res.status(400).json({ success: false, message: "Enter your full name (2 to 120 characters)" });
    user.fullname = fullname;
  }
  user.password = password;
  markAccepted(user);
  await user.save();
  req.audit?.loginSuccess?.(user._id, user.email);
  return finishStaffLogin(req, res, await loadForLogin(user._id));
});

// Accept with Google: the Google account must be the invited email.
export const completeOnBoardingWithGoogle = asyncHandler(async (req, res) => {
  const { token, credential } = req.body;
  if (typeof credential !== "string" || !credential) return res.status(400).json({ success: false, message: "Google sign-in did not complete. Please try again." });
  if (!process.env.GOOGLE_CLIENT_ID) return res.status(503).json({ success: false, message: "Google sign-in is not set up on this server." });
  const invite = await findInvite(token);
  if (invite.error) return sendInviteError(res, invite.error);
  let payload;
  try {
    payload = (await googleClient.verifyIdToken({ idToken: credential, audience: process.env.GOOGLE_CLIENT_ID })).getPayload();
  } catch {
    return res.status(401).json({ success: false, message: "Google sign-in failed. Please try again." });
  }
  if (!payload?.email || payload.email_verified !== true) return res.status(400).json({ success: false, message: "Google did not confirm this email address." });
  const user = invite.user;
  if (payload.email.toLowerCase() !== user.email) {
    return res.status(403).json({ success: false, code: "WRONG_GOOGLE_ACCOUNT", message: `This invitation is for ${user.email}. Choose that Google account, or set a password instead.` });
  }
  if (invite.kind === "guest") {
    const blocked = await convertGuestToStaff(user);
    if (blocked) return sendInviteError(res, blocked);
  }
  user.googleId = payload.sub;
  user.isGoogleUser = true;
  if (payload.picture && !user.profilePicture) user.profilePicture = payload.picture;
  markAccepted(user);
  await user.save();
  return finishStaffLogin(req, res, await loadForLogin(user._id));
});

// An existing guest accepts: signed in on this device as that account, or
// with that account's password.
export const acceptInviteAsExistingUser = asyncHandler(async (req, res) => {
  const invite = await findInvite(req.body?.token);
  if (invite.error) return sendInviteError(res, invite.error);
  if (invite.kind !== "guest") {
    return res.status(409).json({ success: false, code: "NEW_ACCOUNT", message: "Set a password or use Google to set up this account." });
  }
  const user = await User.findById(invite.user._id).populate("staffInvite.invitedBy", "_id");
  const viewer = await sessionUser(req);
  const signedInAsInvitee = viewer && String(viewer._id) === String(user._id);
  if (!signedInAsInvitee) {
    if (viewer) {
      return res.status(403).json({ success: false, code: "WRONG_ACCOUNT", message: `You're signed in as ${viewer.email}, but this invitation is for ${user.email}. Sign out first.` });
    }
    const password = typeof req.body.password === "string" ? req.body.password : "";
    if (!password) return res.status(400).json({ success: false, message: "Enter your StayHaven password" });
    if (user.isLocked) {
      return res.status(423).json({ success: false, message: "Too many wrong passwords. Try again later or reset your password." });
    }
    if (!(await user.matchPassword(password))) {
      await user.incrementLoginAttempts?.();
      return res.status(401).json({ success: false, message: "That password is not right for this account." });
    }
    if (user.loginAttempts > 0) await user.resetLoginAttempts?.();
  }
  const blocked = await convertGuestToStaff(user);
  if (blocked) return sendInviteError(res, blocked);
  markAccepted(user);
  await user.save();
  return finishStaffLogin(req, res, await loadForLogin(user._id));
});

// Staff sign-in with Google (for staff who accepted with Google).
export const staffGoogleLogin = asyncHandler(async (req, res) => {
  const { credential } = req.body;
  if (typeof credential !== "string" || !credential) return res.status(400).json({ success: false, message: "Google sign-in did not complete. Please try again." });
  if (!process.env.GOOGLE_CLIENT_ID) return res.status(503).json({ success: false, message: "Google sign-in is not set up on this server." });
  let payload;
  try {
    payload = (await googleClient.verifyIdToken({ idToken: credential, audience: process.env.GOOGLE_CLIENT_ID })).getPayload();
  } catch {
    return res.status(401).json({ success: false, message: "Google sign-in failed. Please try again." });
  }
  if (!payload?.email || payload.email_verified !== true) return res.status(400).json({ success: false, message: "Google did not confirm this email address." });
  const user = await loadForLogin((await User.findOne({ email: payload.email.toLowerCase() }).select("_id"))?._id);
  if (!user) {
    return res.status(404).json({ success: false, code: "NO_STAFF_ACCOUNT", message: "There's no staff account for this Google email. Staff accounts are created from an invitation email." });
  }
  if (user.isLocked) {
    const minutes = Math.ceil((user.lockUntil - Date.now()) / 60000);
    return res.status(423).json({ success: false, message: `Account is temporarily locked. Try again in ${minutes} minute(s).` });
  }
  if (!user.googleId) { user.googleId = payload.sub; user.isGoogleUser = true; }
  return finishStaffLogin(req, res, user);
});

const companyIdOf = (user) => user.company?._id || user.company;

// A pending invitation this person may manage: an invited staff account of
// their company, or an invitation from their company to a guest account.
// Returns { invite, kind, property, role } or sends the error and returns null.
async function managedInvite(req, res) {
  const { staffId } = req.params;
  if (!/^[a-f\d]{24}$/i.test(String(staffId || ""))) {
    res.status(400).json({ success: false, message: "Invalid invitation" });
    return null;
  }
  const company = companyIdOf(req.user);
  const invite = await User.findOne({
    _id: staffId,
    $or: [{ company, staffRemovedAt: null }, { "staffInvite.company": company }],
  })
    .populate("assignedProperties", "name contact")
    .populate("staffInvite.property", "name contact")
    .populate("role", "name");
  const kind = isPendingNewStaff(invite) ? "new" : hasGuestInvite(invite) && String(invite.staffInvite.company) === String(company) ? "guest" : null;
  if (!invite || !kind) {
    if (invite && !kind) res.status(400).json({ success: false, message: "This person has already accepted their invitation" });
    else res.status(404).json({ success: false, message: "Invitation not found or access denied" });
    return null;
  }
  const property = kind === "new" ? invite.assignedProperties?.[0] : invite.staffInvite.property;
  const role = kind === "new" ? invite.companyRole : invite.staffInvite.role;
  const actor = req.user.role.name;
  if (PROPERTY_SCOPED.includes(actor) && actor !== "hoteladmin" && (!invitableRolesFor(actor).includes(role) || !isAssignedToProperty(req.user, property?._id || property))) {
    res.status(403).json({ success: false, message: "You are not assigned to this property" });
    return null;
  }
  return { invite, kind, property, role };
}

//  Resend an invitation (a new link; the old one stops working)
export const resendInvite = asyncHandler(async (req, res) => {
  if (!req.user.role || !INVITE_MANAGERS.includes(req.user.role.name)) {
    return res.status(403).json({ success: false, message: "Not authorized to resend invites" });
  }
  const found = await managedInvite(req, res);
  if (!found) return;
  const { invite: staff, kind, property, role } = found;

  const newToken = generateSecureToken();
  staff.inviteToken = hashToken(newToken);
  staff.inviteTokenExpireAt = new Date(Date.now() + INVITE_TTL_MS);
  if (kind === "guest") staff.staffInvite.invitedAt = new Date();
  else staff.invitedAt = new Date();
  await staff.save();

  const inviteLink = `${getFrontendUrl()}/staff/onboard?token=${newToken}`;
  const roleLabel = role ? role.charAt(0).toUpperCase() + role.slice(1) : "Staff";
  const emailTemplate = getStaffInviteEmailTemplate({
    staffName: staff.fullname,
    managerName: req.user.fullname || "Your Manager",
    propertyName: property?.name || "Property",
    role: roleLabel,
    inviteLink,
    expiresIn: "48 hours",
  });

  let emailDelivered = true;
  try {
    await transporter.sendMail({
      from: `"${property?.name || "StayHaven"} via StayHaven" <${process.env.SENDER_EMAIL}>`,
      replyTo: property?.contact?.email || process.env.SENDER_EMAIL,
      to: staff.email,
      subject: `[Reminder] You're invited to join ${property?.name || "the team"} as ${roleLabel}`,
      html: emailTemplate,
    });
  } catch (emailError) {
    emailDelivered = false;
    console.error("Failed to resend invite email:", emailError);
  }

  return res.status(200).json({
    success: true,
    message: emailDelivered ? `New invite sent to ${staff.email}` : 'Invitation refreshed, but email delivery failed. Fix email configuration and resend again.',
    emailDelivered,
    staff: { _id: staff._id, fullname: staff.fullname, email: staff.email, invitedAt: kind === "guest" ? staff.staffInvite.invitedAt : staff.invitedAt },
  });
});

//  Get all pending invitations for the manager's company
export const getPendingInvites = asyncHandler(async (req, res) => {
  if (!req.user.role || !INVITE_MANAGERS.includes(req.user.role.name)) {
    return res.status(403).json({ success: false, message: "Not authorized" });
  }
  const company = companyIdOf(req.user);
  // Managers and receptionists see invites for their own hotels and the roles they may invite.
  const isManager = ["manager", "receptionist"].includes(req.user.role.name);
  const WORKER_ROLES = invitableRolesFor(req.user.role.name);
  const mine = req.user.assignedProperties || [];
  const [newInvites, guestInvites] = await Promise.all([
    User.find({
      company,
      accountStatus: "invited",
      isActive: false,
      onboardedAt: null,
      staffRemovedAt: null,
      ...(isManager ? { assignedProperties: { $in: mine }, companyRole: { $in: WORKER_ROLES } } : {}),
    })
      .populate("assignedProperties", "name")
      .populate("createdBy", "fullname")
      .select("fullname email companyRole assignedProperties invitedAt inviteTokenExpireAt createdBy")
      .lean(),
    User.find({
      "staffInvite.company": company,
      inviteToken: { $type: "string" },
      ...(isManager ? { "staffInvite.property": { $in: mine }, "staffInvite.role": { $in: WORKER_ROLES } } : {}),
    })
      .populate("staffInvite.property", "name")
      .populate("staffInvite.invitedBy", "fullname")
      .select("fullname email staffInvite inviteTokenExpireAt")
      .lean(),
  ]);
  const now = new Date();
  const invites = [
    ...newInvites.map((invite) => ({
      _id: invite._id,
      fullname: invite.fullname,
      email: invite.email,
      role: invite.companyRole,
      assignedProperties: invite.assignedProperties,
      invitedAt: invite.invitedAt,
      expiresAt: invite.inviteTokenExpireAt,
      isExpired: !invite.inviteTokenExpireAt || invite.inviteTokenExpireAt < now,
      invitedBy: invite.createdBy?.fullname || "Unknown",
      existingAccount: false,
    })),
    ...guestInvites.map((invite) => ({
      _id: invite._id,
      fullname: invite.fullname,
      email: invite.email,
      role: invite.staffInvite.role,
      assignedProperties: invite.staffInvite.property ? [invite.staffInvite.property] : [],
      invitedAt: invite.staffInvite.invitedAt,
      expiresAt: invite.inviteTokenExpireAt,
      isExpired: !invite.inviteTokenExpireAt || invite.inviteTokenExpireAt < now,
      invitedBy: invite.staffInvite.invitedBy?.fullname || "Unknown",
      existingAccount: true,
    })),
  ].sort((a, b) => new Date(b.invitedAt || 0) - new Date(a.invitedAt || 0));
  return res.status(200).json({ success: true, count: invites.length, invites });
});

// Cancel a pending invitation. An invited staff account is deleted; a guest
// account just loses the invitation.
export const deleteInvite = asyncHandler(async (req, res) => {
  if (!req.user.role || !INVITE_MANAGERS.includes(req.user.role.name)) {
    return res.status(403).json({ success: false, message: "Not authorized to delete invite" });
  }
  const found = await managedInvite(req, res);
  if (!found) return;
  if (found.kind === "guest") {
    await cancelGuestInvite(found.invite);
  } else {
    await User.findByIdAndDelete(found.invite._id);
  }
  res.status(200).json({ success: true, message: "Invite deleted successfully" });
});

export const cancelGuestInvite = async (user) => {
  user.inviteToken = null;
  user.inviteTokenExpireAt = null;
  user.staffInvite = undefined;
  await user.save();
};

export const changePassword = asyncHandler(async (req, res) => {
  // extracting currentpassword and password from frontend request body
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    return res.status(400).json({
      success: false,
      message: "Current Password and New Password are required",
    });
  }

  // find logged-in user
  const user = req.user._id;
  const currentUser = await User.findById(user).select("+password");

  if (!currentUser) {
    return res.status(404).json({
      success: false,
      message: "User not found!",
    });
  }

  const isMatch = await currentUser.matchPassword(currentPassword);

  if (!isMatch) {
    return res.status(401).json({
      success: false,
      message: "Current Password is incorrect",
    });
  }

  // Check if new password is same as current password
  if (currentPassword === newPassword) {
    return res.status(400).json({
      success: false,
      message: "New password cannot be the same as current password",
    });
  }

  // Validate password strength
  const passErrs = validatePasswordStrength(newPassword);

  if (passErrs.length > 0) {
    return res.status(400).json({
      success: false,
      message: "Password does not meet strength requirements",
      errors: passErrs,
    });
  }

  currentUser.password = newPassword;

  // Invalidate all existing refresh tokens for security
  // Forces re-login on other devices after password change
  currentUser.refreshToken = null;

  await currentUser.save();

  // Audit log password change
  req.audit?.passwordChanged(currentUser._id);

  return res.status(200).json({
    success: true,
    message: "Password Changed Successfully.",
  });
});

/**
 * Emails a staff member a one-hour link to set a new password
 * (/staff/reset-password/:token). Used by "Forgot password" and by the
 * superadmin's "Reset password". Returns true when the email was handed to
 * the mail server; the token is saved either way.
 */
export async function sendStaffResetLink(user) {
  // generate a secure random token
  const resetToken = generateSecureToken();

  // Hashing the token before storing in db
  const hashedToken = hashToken(resetToken);

  //token expires in 1 hr shorter than invite(for security purpose)
  const resetExpires = new Date(Date.now() + 60 * 60 * 1000);

  // Save hashed token and expiry to user document
  user.resetOtp = hashedToken;
  user.resetOtpExpireAt = resetExpires;
  // Only the token fields changed; an older profile missing a newer required
  // field must not stop the email.
  await user.save({ validateModifiedOnly: true });

  // build reset link and send email
  const frontendUrl = getFrontendUrl();

  const resetLink = `${frontendUrl}/staff/reset-password/${resetToken}`;

  // Get property name for email branding (escape HTML before interpolating)
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rawPropertyName = user.assignedProperties?.[0]?.name || "StayHaven";
  const propertyName = esc(rawPropertyName);
  const safeFullname = esc(user.fullname || user.username || "Staff Member");
  const safeResetLink = esc(resetLink);

  const emailHtml = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
    </head>
    <body style="margin: 0; padding: 0; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f0f4f8;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f0f4f8; padding: 40px 20px;">
        <tr>
          <td align="center">
            <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="background-color: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 4px 20px rgba(0, 0, 0, 0.1);">
              
              <!-- Header -->
              <tr>
                <td style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 40px 30px; text-align: center;">
                  <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">🔐 Password Reset</h1>
                  <p style="margin: 10px 0 0; color: rgba(255,255,255,0.9); font-size: 16px;">Reset your account password</p>
                </td>
              </tr>
              
              <!-- Content -->
              <tr>
                <td style="padding: 40px 30px;">
                  <p style="margin: 0 0 20px; font-size: 16px; color: #374151;">Hi <strong style="color: #1f2937;">${safeFullname}</strong>,</p>
                  
                  <p style="margin: 0 0 25px; font-size: 16px; color: #374151; line-height: 1.6;">
                    We received a request to reset your password for your staff account at 
                    <strong style="color: #667eea;">${propertyName}</strong>.
                  </p>
                  
                  <p style="margin: 0 0 30px; font-size: 16px; color: #374151;">Click the button below to set a new password:</p>
                  
                  <!-- CTA Button -->
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                    <tr>
                      <td align="center">
                        <a href="${safeResetLink}" style="display: inline-block; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: #ffffff; text-decoration: none; padding: 16px 40px; border-radius: 8px; font-size: 16px; font-weight: 600; box-shadow: 0 4px 15px rgba(102, 126, 234, 0.4);">Reset Password</a>
                      </td>
                    </tr>
                  </table>
                  
                  <!-- Warning Box -->
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top: 30px;">
                    <tr>
                      <td style="background-color: #fef3c7; border-left: 4px solid #f59e0b; border-radius: 0 8px 8px 0; padding: 16px 20px;">
                        <p style="margin: 0; font-size: 14px; color: #92400e;">
                          <strong>⏰ Important:</strong> This link expires in <strong>1 hour</strong>. If you didn't request this, please ignore this email.
                        </p>
                      </td>
                    </tr>
                  </table>
                  
                  <p style="margin: 30px 0 0; font-size: 14px; color: #6b7280;">If you're having trouble clicking the button, copy and paste this URL into your browser:</p>
                  <p style="margin: 10px 0 0; font-size: 12px; color: #9ca3af; word-break: break-all;">${safeResetLink}</p>
                </td>
              </tr>
              
              <!-- Footer -->
              <tr>
                <td style="background-color: #f9fafb; padding: 25px 30px; text-align: center; border-top: 1px solid #e5e7eb;">
                  <p style="margin: 0 0 5px; font-size: 14px; color: #374151; font-weight: 500;">Best regards,</p>
                  <p style="margin: 0; font-size: 14px; color: #667eea; font-weight: 600;">The ${propertyName} Team</p>
                  <p style="margin: 15px 0 0; font-size: 12px; color: #9ca3af;">This is an automated message. Please do not reply to this email.</p>
                </td>
              </tr>
              
            </table>
          </td>
        </tr>
      </table>
    </body>
    </html>
  `;

  try {
    const cleanHeaderName = String(rawPropertyName).replace(/["\r\n]/g, "").slice(0, 80) || "StayHaven";
    await transporter.sendMail({
      from: `"${cleanHeaderName}" <${process.env.SENDER_EMAIL}>`,
      to: user.email,
      subject: "Password Reset Request",
      html: emailHtml,
    });
    return true;
  } catch (emailError) {
    console.error("Failed to send reset email:", emailError?.message);
    return false;
  }
}

export const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;

  if (typeof email !== "string" || !email.trim()) {
    return res.status(400).json({
      success: false,
      message: "Email is required!",
    });
  }

  const user = await User.findOne({ email: email.toLowerCase().trim() })
    .populate("role")
    .populate("assignedProperties", "name");

  const userRole = String(user?.role?.name || user?.companyRole || "").toLowerCase();

  // Always return a generic 200 response to prevent staff email/role enumeration.
  // Deleted, suspended or deactivated staff can't sign in, so no link is sent.
  if (!user || !userRole || !STAFF_ROLES.includes(userRole) || accountBlock(user)) {
    return res.status(200).json({
      success: true,
      message: "If this email exists, a reset link has been sent",
    });
  }

  // Audit log password reset request
  req.audit?.passwordResetRequested(user.email);
  await sendStaffResetLink(user);

  return res.status(200).json({
    success: true,
    message: "If this email exists, a reset link has been sent",
  });
});

// Reset Password - Complete the password reset with token
// Finds the staff account a reset link belongs to (unexpired, not deleted).
const findByResetToken = (token) => User.findOne({
  resetOtp: hashToken(token),
  resetOtpExpireAt: { $gt: new Date() },
  isDeleted: { $ne: true },
});
const isTokenShape = (token) => typeof token === "string" && /^[a-f0-9]{64}$/i.test(token);

// @desc    Is this reset link still usable? Lets the page show "expired" before
//          the person types a new password.
// @route   POST /api/v1/staff/reset-password/check   body: { token }
// @access  Public (the token is the proof)
export const checkResetToken = asyncHandler(async (req, res) => {
  const { token } = req.body || {};
  const user = isTokenShape(token) ? await findByResetToken(token) : null;
  if (!user) {
    return res.status(200).json({ success: true, valid: false, message: "This reset link has expired or was already used." });
  }
  const block = accountBlock(user);
  if (block) return res.status(200).json({ success: true, valid: false, code: block.code, message: block.message });
  return res.status(200).json({ success: true, valid: true, email: user.email, expiresAt: user.resetOtpExpireAt });
});

export const resetPassword = asyncHandler(async (req, res) => {
  const { token, newPassword } = req.body || {};

  if (!isTokenShape(token) || typeof newPassword !== "string" || !newPassword) {
    return res.status(400).json({
      success: false,
      message: "This reset link is not valid. Request a new link.",
    });
  }

  const passwordErrors = validatePasswordStrength(newPassword);
  if (passwordErrors.length > 0) {
    return res.status(400).json({
      success: false,
      message: "Password does not meet strength requirements",
      errors: passwordErrors,
    });
  }

  const user = await findByResetToken(token);
  if (!user) {
    return res.status(400).json({
      success: false,
      code: "RESET_LINK_EXPIRED",
      message: "This reset link has expired or was already used. Request a new link.",
    });
  }

  // A suspended or deactivated account could not sign in with the new password either.
  const block = accountBlock(user);
  if (block) return sendAccountBlock(res, block);

  if (await user.matchPassword(newPassword)) {
    return res.status(400).json({
      success: false,
      message: "Choose a password you have not used for this account before.",
    });
  }

  // Set new password - pre-save hook will hash it
  user.password = newPassword;
  // Single use: clear the link. Sign out every old session. Clear any lockout.
  user.resetOtp = null;
  user.resetOtpExpireAt = null;
  user.refreshToken = null;
  user.loginAttempts = 0;
  user.lockUntil = undefined;
  await user.save({ validateModifiedOnly: true });

  req.audit?.passwordResetCompleted(user._id);

  return res.status(200).json({
    success: true,
    email: user.email,
    message: "Password reset successfully. You can now login with your new password.",
  });
});

// update profilePic
export const updateProfilePicture = asyncHandler(async (req, res) => {
  if (!req.file) {
    return res.status(400).json({
      success: false,
      message: "No image file provided",
    });
  }

  try {
    // Get staff details for folder structure: StayHaven/{role}/profile-pic/{fullname}
    const staffDetails = {
      role: req.user.companyRole || req.user.role?.name || 'staff',
      fullname: req.user.fullname || 'unknown',
    };

    // upload to cloudinary with staff-specific folder structure
    const result = await uploadToCloudinary(
      req.file.buffer,
      staffDetails
    );

    // update user's profilePicture in db
    const user = await User.findByIdAndUpdate(
      req.user._id,
      { profilePicture: result.secure_url },
      { new: true }
    ).select("-password -resetOtp -resetOtpExpireAt -inviteToken");

    res.status(200).json({
      success: true,
      message: "Profile Picture Updated Successfully",
      profilePicture: result.secure_url,
      user: {
        _id: user._id,
        fullname: user.fullname,
        username: user.username,
        email: user.email,
        profilePicture: user.profilePicture,
        contact: user.contact,
        role: user.companyRole || req.user.role?.name,
      },
    });
  } catch (err) {
    console.error("Cloudinary upload error:", err);
    res.status(500).json({
      success: false,
      message: "Failed to upload image",
    });
  }
});

// Update staff profile info (name, contact, username)
export const updateStaffProfile = asyncHandler(async (req, res) => {
  const { fullname, contact, username } = req.body || {};

  if (!fullname && contact === undefined && !username) {
    return res.status(400).json({
      success: false,
      message: "At least one field (fullname, contact, username) is required",
    });
  }

  if (
    (fullname !== undefined && (typeof fullname !== "string" || fullname.trim().length > 100)) ||
    (contact !== undefined && (typeof contact !== "string" || contact.trim().length > 40)) ||
    (username !== undefined && (typeof username !== "string" || username.trim().length < 3 || username.trim().length > 50))
  ) {
    return res.status(400).json({
      success: false,
      message: "Invalid profile field format",
    });
  }

  // If username is being changed, check uniqueness
  if (username) {
    const existingUser = await User.findOne({
      username: username.toLowerCase(),
      _id: { $ne: req.user._id },
    });
    if (existingUser) {
      return res.status(400).json({
        success: false,
        message: "Username is already taken",
      });
    }
  }

  // Get the current user BEFORE update to check if fullname is changing
  const currentUser = await User.findById(req.user._id);
  const oldFullname = currentUser?.fullname;
  const isFullnameChanging = fullname && fullname.trim() !== oldFullname;

  const updateData = {};
  if (fullname) updateData.fullname = fullname.trim();
  if (contact !== undefined) updateData.contact = contact.trim();
  if (username) updateData.username = username.toLowerCase().trim();

  // If fullname is changing and user has a profile picture, move it in Cloudinary
  if (isFullnameChanging && currentUser?.profilePicture) {
    try {
      const { default: cloudinary } = await import("../config/cloudinary.js");
      const role = req.user.companyRole || req.user.role?.name || 'staff';

      // Extract the public_id from the existing Cloudinary URL
      // URL format: https://res.cloudinary.com/{cloud}/image/upload/v123/folder/file.ext
      const urlParts = currentUser.profilePicture.split('/upload/');
      if (urlParts.length === 2) {
        const pathAfterUpload = urlParts[1]; // e.g. "v123/StayHaven/receptionist/profile-pic/Old_Name/file.ext"
        // Remove version prefix and file extension to get public_id
        const withoutVersion = pathAfterUpload.replace(/^v\d+\//, '');
        const oldPublicId = withoutVersion.replace(/\.[^/.]+$/, ''); // remove extension

        // Build new folder path
        const sanitizedNewName = fullname.trim()
          .replace(/[^a-zA-Z0-9\s_-]/g, '')
          .replace(/\s+/g, '_')
          .replace(/_+/g, '_')
          .trim();
        const sanitizedRole = role.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
        const newFolder = `StayHaven/${sanitizedRole}/profile-pic/${sanitizedNewName}`;
        const fileName = oldPublicId.split('/').pop(); // get just the filename
        const newPublicId = `${newFolder}/${fileName}`;

        // Rename (move) the image in Cloudinary
        await cloudinary.uploader.rename(oldPublicId, newPublicId, { overwrite: true });

        // Update the profile picture URL with the new path
        const newUrl = currentUser.profilePicture.replace(
          /\/upload\/v\d+\/.+$/,
          `/upload/v${Date.now()}/${newPublicId}.${currentUser.profilePicture.split('.').pop()}`
        );
        updateData.profilePicture = newUrl;
      }
    } catch (renameErr) {
      // If rename fails, log it but don't block the profile update
      console.warn("Cloudinary rename failed (non-blocking):", renameErr.message);
      // The old URL still works, so we don't need to roll back
    }
  }

  const user = await User.findByIdAndUpdate(
    req.user._id,
    updateData,
    { new: true, runValidators: true }
  )
    .populate("role")
    .populate("company")
    .populate("assignedProperties")
    .select("-password -resetOtp -resetOtpExpireAt -inviteToken");

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  return res.status(200).json({
    success: true,
    message: "Profile updated successfully",
    user: {
      _id: user._id,
      fullname: user.fullname,
      username: user.username,
      email: user.email,
      profilePicture: user.profilePicture,
      contact: user.contact,
      role: user.role?.name || user.companyRole,
      company: user.company ? { _id: user.company._id, name: user.company.name } : null,
      assignedProperties:
        user.assignedProperties?.map((prop) => ({
          _id: prop._id,
          name: prop.name,
        })) || [],
      isActive: user.isActive,
      createdAt: user.createdAt,
    },
  });
});

// @desc    The hotel a staff member works at, as shown at the top of their
//          dashboard: name, city and the logo the hotel admin uploaded.
// @route   GET /api/v1/staff/hotel-brand?hotel=<id>
// @access  Staff assigned to that hotel (or its owner)
export const getStaffHotelBrand = asyncHandler(async (req, res) => {
  const user = req.user;
  const assigned = (user.assignedProperties || []).map((p) => String(p?._id || p));
  const companyId = user.company?._id || user.company || null;
  const wanted = typeof req.query.hotel === "string" && /^[a-f\d]{24}$/i.test(req.query.hotel) ? req.query.hotel : null;
  let filter;
  if (wanted && assigned.includes(wanted)) filter = { _id: wanted };
  // Owners and hotel admins are not always "assigned": their own company's hotel.
  else if (wanted && companyId) filter = { _id: wanted, company: companyId };
  else if (assigned.length) filter = { _id: assigned[0] };
  else if (companyId) filter = { company: companyId };
  else return res.json({ success: true, data: null });
  filter.deletedAt = null;
  const hotel = await Hotel.findOne(filter).select("name logo location.city").lean();
  res.set("Cache-Control", "private, max-age=60");
  res.json({ success: true, data: hotel ? { _id: hotel._id, name: hotel.name, logo: hotel.logo || "", city: hotel.location?.city || "" } : null });
});
