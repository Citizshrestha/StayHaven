import { User } from "../models/user.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { Booking } from "../models/booking.schema.js";
import { Company } from "../models/company.schema.js";
import { Role } from "../models/role.schema.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { searchRegex, parsePaging } from "../utils/searchQuery.js";
import { logAudit } from "../middleware/auditLogger.js";
import { sendStaffResetLink } from "./staffController.js";
import { STAFF_ROLES } from "../utils/staffRoleRoutes.js";
import { normalizeRole, effectiveRole } from "../utils/roles.js";
import { sendEmail } from "../config/nodemailer.js";

// These handlers manage EVERY tenant's users and hotels. The routers mount
// them behind authorize("admin"), but "admin" is a company-level role, so the
// platform-wide check lives here: only a superadmin may proceed.
const ensureSuperadmin = (req, res) => {
  if ((req.user?.role?.name || req.user?.companyRole) === "superadmin") return true;
  res.status(403).json({ success: false, message: "Super admin access required" });
  return false;
};

const ensureObjectId = (res, id, label = "id") => {
  if (typeof id === "string" && /^[0-9a-fA-F]{24}$/.test(id)) return true;
  res.status(400).json({ success: false, message: `Invalid ${label}` });
  return false;
};

// Sorting is limited to non-sensitive columns (sorting by password/resetOtp
// would leak their ordering).
const USER_SORTS = new Set(["createdAt", "-createdAt", "fullname", "-fullname", "email", "-email", "lastLoginAt", "-lastLoginAt"]);
const HOTEL_SORTS = new Set(["createdAt", "-createdAt", "name", "-name", "starRating", "-starRating", "status", "-status"]);
const COMPANY_ROLES = new Set(User.schema.path("companyRole").enumValues);
// Roles for accounts that don't belong to a hotel company.
const PLATFORM_ROLES = new Set(["guest", "superadmin"]);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

// Revokes the user's existing sessions: access tokens issued before now fail
// protect()'s passwordChangedAt check, and the refresh token is dropped.
const revokeSessions = (user) => {
  user.passwordChangedAt = new Date();
  user.refreshToken = null;
};

const auditUser = (user) => ({
  _id: user._id,
  email: user.email,
  fullname: user.fullname,
  role: user.role?.name || user.role,
  companyRole: user.companyRole,
  isActive: user.isActive,
  isDeleted: user.isDeleted,
});

const normalizeStatusFilter = (status) => {
  if (!status) return undefined;
  const normalized = String(status).toLowerCase();
  if (["active", "enabled", "true"].includes(normalized)) return true;
  if (["inactive", "disabled", "suspended", "false"].includes(normalized)) return false;
  return undefined;
};

// @desc    Get all users for superadmin/admin
// @route   GET /api/v1/users/admin/all
// @access  Private (Admin/Superadmin)
export const getAdminUsers = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res)) return;
  const { search, role, status } = req.query;
  const sort = USER_SORTS.has(req.query.sort) ? req.query.sort : "-createdAt";
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 20, maxLimit: 100 });

  const filters = [
    { isDeleted: { $ne: true } }, // Exclude soft-deleted users
    { _id: { $ne: req.user._id } }, // Exclude current admin from list
  ];

  const regex = searchRegex(search);
  if (regex) {
    filters.push({
      $or: [
        { fullname: regex },
        { username: regex },
        { email: regex },
        { contact: regex },
      ],
    });
  }

  if (typeof role === "string" && role && role !== "all") {
    // Legacy `admin` accounts are hotel admins: include them when filtering by hoteladmin.
    const names = role === "hoteladmin" ? ["hoteladmin", "admin"] : [role];
    const roleDocs = await Role.find({ name: { $in: names } }).select("_id");
    const roleConditions = [{ companyRole: { $in: names } }];
    if (roleDocs.length) {
      roleConditions.push({ role: { $in: roleDocs.map((r) => r._id) } });
    }
    filters.push({ $or: roleConditions });
  }

  const isActiveFilter = normalizeStatusFilter(status);
  if (typeof isActiveFilter === "boolean") {
    filters.push({ isActive: isActiveFilter });
  }

  const query = { $and: filters };

  const users = await User.find(query)
    .select("-password -refreshToken -resetOtp -resetOtpExpireAt -inviteToken -googleId")
    .populate("role", "name")
    .sort(sort)
    .skip(skip)
    .limit(limit);

  const total = await User.countDocuments(query);

  // Whole-platform figures for the cards (not just this page of the list).
  const everyone = { isDeleted: { $ne: true }, _id: { $ne: req.user._id } };
  const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [all, active, suspended, newUsers, signedIn30] = await Promise.all([
    User.countDocuments(everyone),
    User.countDocuments({ ...everyone, isActive: { $ne: false } }),
    User.countDocuments({ ...everyone, isActive: false }),
    User.countDocuments({ ...everyone, createdAt: { $gte: since30 } }),
    User.countDocuments({ ...everyone, lastLoginAt: { $gte: since30 } }),
  ]);

  res.status(200).json({
    success: true,
    count: users.length,
    total,
    totalPages: Math.ceil(total / limit),
    currentPage: page,
    users,
    stats: { all, active, suspended, new30d: newUsers, signedIn30d: signedIn30 },
  });
});

// @desc    Update user active status
// @route   PUT /api/v1/users/admin/:id/status
// @access  Private (Admin/Superadmin)
export const updateUserStatus = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res) || !ensureObjectId(res, req.params.id, "user id")) return;
  const { isActive } = req.body;

  if (typeof isActive !== "boolean") {
    return res.status(400).json({
      success: false,
      message: "isActive (boolean) is required",
    });
  }

  const user = await User.findById(req.params.id).populate("role", "name");

  if (!user) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  if (String(user._id) === String(req.user._id)) {
    return res.status(400).json({
      success: false,
      message: "You cannot update your own status",
    });
  }

  if (user.role?.name === "superadmin" && req.user?.role?.name !== "superadmin") {
    return res.status(403).json({
      success: false,
      message: "Cannot modify superadmin status",
    });
  }

  const before = auditUser(user);
  user.isActive = isActive;
  if (!isActive) user.refreshToken = null; // a suspended user can't silently refresh back in
  await user.save();
  await logAudit(req.user._id, isActive ? "activate_user" : "suspend_user", "user", user._id, before, auditUser(user), req);

  res.status(200).json({
    success: true,
    message: `User ${isActive ? "activated" : "suspended"} successfully`,
    user: {
      _id: user._id,
      fullname: user.fullname,
      email: user.email,
      isActive: user.isActive,
      role: user.role,
      companyRole: user.companyRole,
    },
  });
});

// @desc    Get single user by ID with stats
// @route   GET /api/v1/users/admin/:id
// @access  Private (Admin/Superadmin)
export const getUserById = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res) || !ensureObjectId(res, req.params.id, "user id")) return;
  const user = await User.findById(req.params.id)
    .select("-password -refreshToken -resetOtp -resetOtpExpireAt -inviteToken -googleId")
    .populate("role", "name")
    .populate("company", "name");

  if (!user || user.isDeleted) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  // If user doesn't have a role, assign guest role
  if (!user.role && !user.companyRole) {
    const guestRole = await Role.findOne({ name: "guest" });
    if (guestRole) {
      user.role = guestRole._id;
      await user.save();
      // Re-populate after save
      await user.populate("role", "name");
    }
  }

  // Booking stats for this user
  const [totalBookings, spendAgg] = await Promise.all([
    Booking.countDocuments({ user: user._id }),
    Booking.aggregate([
      { $match: { user: user._id, status: { $ne: "Cancelled" } } },
      { $group: { _id: null, total: { $sum: "$totalAmount" } } },
    ]),
  ]);
  const bookingStats = {
    totalBookings,
    totalSpent: spendAgg[0]?.total || 0,
  };

  res.status(200).json({
    success: true,
    data: {
      user,
      stats: bookingStats,
    },
  });
});

// @desc    Update user details
// @route   PATCH /api/v1/users/admin/:id
// @access  Private (Admin/Superadmin)
export const updateUser = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res) || !ensureObjectId(res, req.params.id, "user id")) return;
  // Only these fields are editable here; password, company, isDeleted,
  // permissions etc. in the body are ignored.
  const { fullname, email, contact, role, companyRole, isActive } = req.body;

  const invalid = (message) => res.status(400).json({ success: false, message });
  for (const [key, value] of Object.entries({ fullname, email, contact, role, companyRole })) {
    if (value !== undefined && value !== null && typeof value !== "string") return invalid(`${key} must be a string`);
  }
  if (isActive !== undefined && typeof isActive !== "boolean") return invalid("isActive must be true or false");
  if (fullname !== undefined && (!fullname || !fullname.trim() || fullname.trim().length > 100)) return invalid("Full name must be 1-100 characters");
  if (email !== undefined && (!email || !EMAIL_RE.test(email.trim()) || email.length > 254)) return invalid("Please enter a valid email");
  if (contact !== undefined && contact !== null && contact.trim() && !/^\+?[0-9][0-9 -]{5,18}$/.test(contact.trim())) {
    return invalid("Enter a valid phone number (digits, spaces or dashes, optional + at the start)");
  }

  const user = await User.findById(req.params.id).populate("role", "name");

  if (!user || user.isDeleted) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  if (String(user._id) === String(req.user._id)) {
    return res.status(400).json({
      success: false,
      message: "You cannot edit your own account from this interface",
    });
  }

  // If user doesn't have a role, assign guest role before updating
  if (!user.role && !user.companyRole) {
    const guestRole = await Role.findOne({ name: "guest" });
    if (guestRole) {
      user.role = guestRole._id;
    }
  }

  const before = auditUser(user);
  const previousRoleName = user.role?.name || null;
  const previousCompanyRole = user.companyRole || null;
  const previousActive = user.isActive;

  // One role per account. Accounts in a hotel company get a company role
  // (stored in both companyRole and role, which decides access); accounts
  // outside a company are guests or superadmins. `companyRole` is still
  // accepted from older screens and means the same as `role`.
  const requested = normalizeRole(String(role || companyRole || "").trim()) || null;
  let roleDoc = null;
  let nextCompanyRole;
  if (requested && requested !== effectiveRole(user)) {
    if (user.company) {
      if (!COMPANY_ROLES.has(requested) || requested === "admin") {
        return invalid("Hotel staff can only be given a hotel role. To make them a guest or superadmin, remove them from their company first.");
      }
      nextCompanyRole = requested;
    } else if (!PLATFORM_ROLES.has(requested)) {
      return invalid("This account isn't part of a hotel company, so it can only be a guest or a superadmin. Add hotel staff from the hotel's Staff page.");
    }
    roleDoc = await Role.findOne({ name: requested });
    if (!roleDoc) return invalid("Unknown role");
  }

  // Never leave the platform without an active superadmin.
  if (previousRoleName === "superadmin" && ((roleDoc && roleDoc.name !== "superadmin") || isActive === false)) {
    const superRole = await Role.findOne({ name: "superadmin" });
    const remaining = await User.countDocuments({ _id: { $ne: user._id }, role: superRole?._id, isActive: true, isDeleted: { $ne: true } });
    if (remaining < 1) return res.status(400).json({ success: false, message: "Cannot demote or deactivate the last superadmin" });
  }

  if (email !== undefined) {
    const normalizedEmail = email.trim().toLowerCase();
    if (normalizedEmail !== user.email && (await User.exists({ email: normalizedEmail, _id: { $ne: user._id } }))) {
      return res.status(409).json({ success: false, message: "Another account already uses this email" });
    }
    user.email = normalizedEmail;
  }
  if (fullname !== undefined) user.fullname = fullname.trim();
  if (contact !== undefined) user.contact = contact;
  if (isActive !== undefined) user.isActive = isActive;
  if (roleDoc) user.role = roleDoc._id;
  if (nextCompanyRole) user.companyRole = nextCompanyRole;

  // A role change or suspension must not leave old sessions with the old
  // privileges: revoke every existing access/refresh token.
  const privilegeChanged = (roleDoc && roleDoc.name !== previousRoleName) ||
    (nextCompanyRole && nextCompanyRole !== previousCompanyRole) ||
    (isActive === false && previousActive !== false);
  if (privilegeChanged) revokeSessions(user);

  await user.save();
  await user.populate("role", "name");
  await logAudit(req.user._id, "update_user", "user", user._id, before, auditUser(user), req);

  const updatedUser = await User.findById(user._id)
    .select("-password -refreshToken -resetOtp -resetOtpExpireAt -inviteToken -googleId")
    .populate("role", "name");

  res.status(200).json({
    success: true,
    message: "User updated successfully",
    data: updatedUser,
  });
});

// @desc    Soft delete user
// @route   DELETE /api/v1/users/admin/:id
// @access  Private (Admin/Superadmin)
export const deleteUser = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res) || !ensureObjectId(res, req.params.id, "user id")) return;
  const user = await User.findById(req.params.id).populate("role", "name");

  if (!user || user.isDeleted) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }

  if (String(user._id) === String(req.user._id)) {
    return res.status(400).json({
      success: false,
      message: "You cannot delete your own account",
    });
  }

  if (user.role?.name === "superadmin") {
    return res.status(403).json({
      success: false,
      message: "Cannot delete a superadmin account",
    });
  }

  const before = auditUser(user);
  // Soft delete
  user.isDeleted = true;
  user.deletedAt = new Date();
  user.deletedBy = req.user._id;
  user.isActive = false;
  revokeSessions(user);

  await user.save();
  await logAudit(req.user._id, "delete_user", "user", user._id, before, auditUser(user), req);

  res.status(200).json({
    success: true,
    message: "User deleted successfully",
  });
});

// @desc    Reset user password
// @route   POST /api/v1/users/admin/:id/reset-password
// @access  Private (Admin/Superadmin)
export const resetUserPassword = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res) || !ensureObjectId(res, req.params.id, "user id")) return;
  const user = await User.findById(req.params.id).populate("role").populate("assignedProperties", "name");

  if (!user || user.isDeleted) {
    return res.status(404).json({
      success: false,
      message: "User not found",
    });
  }
  if (!user.email) {
    return res.status(400).json({ success: false, message: "This account has no email address to send a reset link to" });
  }

  // The user sets the new password themselves; nothing secret is ever shown
  // to the superadmin. Staff get the one-hour reset link; guests get a link to
  // the guest "Forgot password" page, which emails them a code.
  const role = String(user.role?.name || user.companyRole || "").toLowerCase();
  let sent;
  if (STAFF_ROLES.includes(role)) {
    sent = await sendStaffResetLink(user);
  } else {
    const frontendUrl = (process.env.FRONTEND_URL || process.env.CLIENT_URL || "").replace(/\/+$/, "");
    if (!frontendUrl) {
      return res.status(500).json({ success: false, message: "FRONTEND_URL is not configured, so no reset link can be built" });
    }
    const link = `${frontendUrl}/forgot-password?email=${encodeURIComponent(user.email)}`;
    try {
      await sendEmail({
        from: process.env.SENDER_EMAIL,
        to: user.email,
        subject: "Reset your StayHaven password",
        text: `Hi ${user.fullname || user.username || "there"},\n\nOur support team has asked you to choose a new password for your StayHaven account.\n\nOpen this link and we will email you a 6-digit code to set it:\n${link}\n\nIf you did not expect this, you can ignore this email and keep using your current password.\n\nThe StayHaven team`,
      });
      sent = true;
    } catch (error) {
      console.error("[admin] reset email failed:", error?.message);
      sent = false;
    }
  }

  await logAudit(req.user._id, "reset_user_password", "user", user._id, null, { email: user.email, emailSent: sent }, req);

  if (!sent) {
    return res.status(502).json({
      success: false,
      message: "The reset email could not be sent. Check the email (SMTP) settings and try again.",
    });
  }
  res.status(200).json({
    success: true,
    message: `A password reset email was sent to ${user.email}`,
  });
});

// @desc    Get all hotels for superadmin/admin
// @route   GET /api/v1/hotels/admin/all
// @access  Private (Admin/Superadmin)
export const getAdminHotels = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res)) return;
  const { search, status, city, category, isActive } = req.query;
  const sort = HOTEL_SORTS.has(req.query.sort) ? req.query.sort : "-createdAt";
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 12, maxLimit: 100 });

  // Deleted hotels never show in Hotel Management.
  const filters = [{ deletedAt: null }];

  const regex = searchRegex(search);
  if (regex) {
    filters.push({
      $or: [
        { name: regex },
        { description: regex },
        { "location.city": regex },
      ],
    });
  }

  if (status === "active") {
    filters.push({ status: "approved", isActive: true });
  } else if (typeof status === "string" && status && status !== "all") {
    filters.push({ status });
  }

  const cityRegex = searchRegex(city);
  if (cityRegex) {
    filters.push({ "location.city": cityRegex });
  }

  if (typeof category === "string" && category && category !== "all") {
    filters.push({ category });
  }

  if (isActive !== undefined && isActive !== "") {
    const normalizedActive = normalizeStatusFilter(isActive);
    if (typeof normalizedActive === "boolean") {
      filters.push({ isActive: normalizedActive });
    }
  }

  const query = filters.length > 0 ? { $and: filters } : {};

  const hotels = await Hotel.find(query)
    .populate("owner", "fullname email")
    .populate("propertyManager", "fullname email")
    .sort(sort)
    .skip(skip)
    .limit(limit);

  const total = await Hotel.countDocuments(query);

  res.status(200).json({
    success: true,
    data: hotels,
    pagination: {
      total,
      totalPages: Math.ceil(total / limit),
      currentPage: page,
      limit,
    },
    count: hotels.length,
    total,
    totalPages: Math.ceil(total / limit),
    currentPage: page,
    hotels,
  });
});

// @desc    Get aggregate hotel stats for superadmin/admin
// @route   GET /api/v1/hotels/admin/stats
// @access  Private (Admin/Superadmin)
export const getAdminHotelStats = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res)) return;
  const [total, approved, active, pending] = await Promise.all([
    Hotel.countDocuments({ deletedAt: null }),
    Hotel.countDocuments({ status: "approved", deletedAt: null }),
    Hotel.countDocuments({ status: "approved", isActive: true, deletedAt: null }),
    Hotel.countDocuments({ status: "pending", deletedAt: null }),
  ]);

  res.status(200).json({
    success: true,
    data: { total, approved, active, pending },
    message: "Hotel stats fetched successfully",
  });
});

// @desc    Get one hotel with admin details
// @route   GET /api/v1/hotels/admin/:id
// @access  Private (Admin/Superadmin)
export const getAdminHotelById = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res) || !ensureObjectId(res, req.params.id, "hotel id")) return;
  const hotel = await Hotel.findById(req.params.id)
    .populate("owner", "fullname username email profilePicture")
    .populate("propertyManager", "fullname username email profilePicture");

  if (!hotel) {
    return res.status(404).json({
      success: false,
      message: "Hotel not found",
    });
  }

  // Check if user is owner or property manager of this hotel
  const isOwner = String(hotel.owner?._id) === String(req.user._id);
  const isPropertyManager = String(hotel.propertyManager?._id) === String(req.user._id);
  const hasFinancialAccess = isOwner || isPropertyManager;

  // Superadmins should NOT see financial data - only owners/managers
  // Financial data includes bookings and revenue information
  const responseData = {
    hotel,
  };

  // Only include financial data if user is owner or property manager
  if (hasFinancialAccess) {
    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const [recentBookings, monthRevenueAgg, totalRevenueAgg] = await Promise.all([
      Booking.find({ hotel: hotel._id })
        .sort("-createdAt")
        .limit(5)
        .select("guestInfo totalAmount currency status createdAt bookingId")
        .lean(),
      Booking.aggregate([
        { $match: { hotel: hotel._id, createdAt: { $gte: monthStart }, status: { $ne: "Cancelled" } } },
        { $group: { _id: null, revenue: { $sum: "$totalAmount" } } },
      ]),
      Booking.aggregate([
        { $match: { hotel: hotel._id, status: { $ne: "Cancelled" } } },
        { $group: { _id: null, revenue: { $sum: "$totalAmount" } } },
      ]),
    ]);

    responseData.recentBookings = recentBookings;
    responseData.revenue = {
      thisMonth: monthRevenueAgg[0]?.revenue || 0,
      total: totalRevenueAgg[0]?.revenue || hotel.totalRevenue || 0,
    };
  }

  res.status(200).json({
    success: true,
    data: responseData,
    message: "Hotel fetched successfully",
  });
});

// @desc    Create a hotel as superadmin/admin
// @route   POST /api/v1/hotels/admin
// @access  Private (Admin/Superadmin)
export const createAdminHotel = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res)) return;
  if (req.body?.owner !== undefined && !ensureObjectId(res, req.body.owner, "owner id")) return;
  if (req.body?.propertyManager && !ensureObjectId(res, req.body.propertyManager, "property manager id")) return;
  const {
    name,
    description,
    owner,
    propertyManager,
    location,
    category = "Hotel",
    starRating,
    priceRange,
    images,
    amenities = [],
    contact,
  } = req.body;

  if (!name || !description || !owner || !location?.city || !location?.address || !starRating || !priceRange?.min || !contact?.email || !contact?.phone) {
    return res.status(400).json({
      success: false,
      message: "Please provide hotel name, owner, description, location, rating, pricing, and contact details",
    });
  }

  const ownerUser = await User.findById(owner);
  if (!ownerUser) {
    return res.status(404).json({
      success: false,
      message: "Selected owner was not found",
    });
  }

  let company = ownerUser.company ? await Company.findById(ownerUser.company) : null;
  if (!company) {
    company = await Company.findOne({ owner: ownerUser._id });
  }

  if (!company) {
    return res.status(400).json({
      success: false,
      message: "Selected owner must have a company profile before a hotel can be created",
    });
  }

  const fallbackImage = "https://images.unsplash.com/photo-1566073771259-6a8506099945?auto=format&fit=crop&w=1200&q=80";
  const hotel = await Hotel.create({
    name,
    description,
    owner: ownerUser._id,
    company: company._id,
    propertyManager: propertyManager || ownerUser._id,
    location,
    category,
    starRating,
    priceRange,
    images: images?.length ? images : [fallbackImage],
    amenities,
    contact,
    status: "pending",
  });
  // The owner runs this hotel: list it on their account so the staff sign-in
  // (which needs an assigned property) and the hotel dashboard pick it up.
  await User.updateOne({ _id: ownerUser._id }, { $addToSet: { assignedProperties: hotel._id } });
  await logAudit(req.user._id, "create_hotel", "hotel", hotel._id, null, { name: hotel.name, owner: ownerUser._id, company: company._id }, req);

  res.status(201).json({
    success: true,
    data: hotel,
    hotel,
    message: "Hotel created successfully. Pending admin approval.",
  });
});

// @desc    Make an existing account a hotel owner: creates their company profile
//          and gives them the Owner role in one step, so they can be picked as
//          the owner in Add Hotel (which needs an owner with a company).
// @route   POST /api/v1/users/admin/:id/make-owner
// @access  Private (Superadmin)
export const makeOwner = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res) || !ensureObjectId(res, req.params.id, "user id")) return;
  const invalid = (message) => res.status(400).json({ success: false, message });
  const text = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, max) : ""); // eslint-disable-line no-control-regex

  const businessName = text(req.body?.businessName, 120);
  const phone = text(req.body?.phone, 30);
  const street = text(req.body?.street, 200);
  const city = text(req.body?.city, 100);
  const state = text(req.body?.state, 100);
  const postalCode = text(req.body?.postalCode, 20) || "00000";
  const country = text(req.body?.country, 100) || "Nepal";

  if (businessName.length < 2) return invalid("Enter the business or hotel group name");
  if (!/^\+?[\d\s\-()]{7,30}$/.test(phone) || phone.replace(/\D/g, "").length < 7) return invalid("Enter a valid phone number");
  if (!street || !city || !state) return invalid("Enter the street address, city and province");

  const user = await User.findById(req.params.id).populate("role", "name");
  if (!user || user.isDeleted) return res.status(404).json({ success: false, message: "User not found" });
  if (String(user._id) === String(req.user._id)) return invalid("You can't make your own account an owner");
  if (user.role?.name === "superadmin") {
    return invalid("A superadmin can't also be a hotel owner. Ask the owner to register their own account.");
  }
  if (user.company || (await Company.exists({ owner: user._id }))) {
    return res.status(409).json({ success: false, message: "This person already belongs to a hotel company" });
  }
  if (!user.email || !EMAIL_RE.test(user.email)) return invalid("This account needs a valid email address first");
  if (await Company.exists({ name: new RegExp(`^${businessName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") })) {
    return res.status(409).json({ success: false, message: "A company with this name already exists. Use a different name." });
  }
  const ownerRole = await Role.findOne({ name: "owner" });
  if (!ownerRole) return res.status(500).json({ success: false, message: "The Owner role is missing. Run the role setup first." });

  const before = auditUser(user);
  const company = await Company.create({
    name: businessName,
    legalName: businessName,
    type: "hotel",
    contact: { phone, email: user.email },
    address: { street, city, state, country, postalCode },
    owner: user._id,
  });

  try {
    user.company = company._id;
    user.companyRole = "owner";
    user.role = ownerRole._id;
    if (!user.contact) user.contact = phone;
    revokeSessions(user); // they sign in again with the new role
    await user.save();
  } catch (err) {
    await Company.deleteOne({ _id: company._id }); // never leave a company with no owner
    throw err;
  }

  await user.populate("role", "name");
  await logAudit(req.user._id, "make_owner", "user", user._id, before, { ...auditUser(user), company: company._id }, req);

  res.status(200).json({
    success: true,
    message: `${user.fullname || user.email} is now a hotel owner`,
    data: { userId: user._id, company: { _id: company._id, name: company.name } },
  });
});
