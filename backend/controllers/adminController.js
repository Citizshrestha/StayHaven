import { User } from "../models/user.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { Booking } from "../models/booking.schema.js";
import { Company } from "../models/company.schema.js";
import { Role } from "../models/role.schema.js";
import { Notification } from "../models/notification.schema.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { searchRegex, parsePaging } from "../utils/searchQuery.js";
import { logAudit } from "../middleware/auditLogger.js";
import { sendStaffResetLink } from "./staffController.js";
import { STAFF_ROLES } from "../utils/staffRoleRoutes.js";
import { normalizeRole, effectiveRole } from "../utils/roles.js";
import { getCommissionRates } from "../services/platformFinance.js";
import { blockEmail } from "../services/blockedEmails.js";
import { shownEmail, shownUsername, findLiveStay } from "../services/accountIdentity.js";
import { randomBytes } from "crypto";
import { sendEmail, emailConfigured } from "../config/nodemailer.js";

import { isStorablePhotoUrl, STOCK_HOTEL_PHOTO } from "../utils/hotelPhotos.js";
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

// Which hotels each account belongs to, for User Management:
//  - staff (hotel admin, manager, reception, waiter, kitchen, ...): the hotels
//    they are assigned to
//  - owners: every hotel of their company (and any they own directly)
//  - guests and superadmins: none (a guest can book any hotel)
const hotelsForUsers = async (users) => {
  const list = Array.isArray(users) ? users : [users];
  const assignedIds = new Set();
  const companyIds = new Set();
  const ownerIds = [];
  for (const u of list) {
    (u.assignedProperties || []).forEach((h) => assignedIds.add(String(h?._id || h)));
    if (effectiveRole(u) === "owner") {
      ownerIds.push(u._id);
      if (u.company) companyIds.add(String(u.company?._id || u.company));
    }
  }
  const [assigned, owned] = await Promise.all([
    assignedIds.size ? Hotel.find({ _id: { $in: [...assignedIds] } }).select("name deletedAt company owner").lean() : [],
    companyIds.size || ownerIds.length
      ? Hotel.find({ deletedAt: null, $or: [{ company: { $in: [...companyIds] } }, { owner: { $in: ownerIds } }] }).select("name company owner").lean()
      : [],
  ]);
  const byId = new Map(assigned.map((h) => [String(h._id), h]));
  const view = (h) => ({ _id: h._id, name: h.name, deleted: Boolean(h.deletedAt) });
  return new Map(list.map((u) => {
    let hotels = (u.assignedProperties || []).map((h) => byId.get(String(h?._id || h))).filter(Boolean);
    if (effectiveRole(u) === "owner") {
      const company = u.company ? String(u.company?._id || u.company) : null;
      const mine = owned.filter((h) => (company && String(h.company) === company) || String(h.owner) === String(u._id));
      const seen = new Set(hotels.map((h) => String(h._id)));
      hotels = [...hotels, ...mine.filter((h) => !seen.has(String(h._id)))];
    }
    return [String(u._id), hotels.map(view)];
  }));
};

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

  // The Deleted tab lists soft-deleted accounts so they can be restored.
  const showDeleted = req.query.deleted === "true";
  const filters = [
    showDeleted ? { isDeleted: true } : { isDeleted: { $ne: true } },
    { _id: { $ne: req.user._id } }, // Exclude current admin from list
  ];

  const regex = searchRegex(search);
  if (regex) {
    filters.push({
      $or: [
        { fullname: regex },
        { username: regex },
        { email: regex },
        { deletedEmail: regex },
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
    .populate("deletedBy", "fullname email")
    .sort(showDeleted ? "-deletedAt" : sort)
    .skip(skip)
    .limit(limit);

  const total = await User.countDocuments(query);
  const hotelMap = await hotelsForUsers(users);
  // A person who deleted their own account has their email freed for a new
  // signup; the Deleted tab still shows the address it had.
  const rows = users.map((u) => ({ ...u.toObject(), email: shownEmail(u), username: shownUsername(u), hotels: hotelMap.get(String(u._id)) || [] }));

  // Whole-platform figures for the cards (not just this page of the list).
  const everyone = { isDeleted: { $ne: true }, _id: { $ne: req.user._id } };
  const since30 = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [all, active, suspended, newUsers, signedIn30, deleted] = await Promise.all([
    User.countDocuments(everyone),
    User.countDocuments({ ...everyone, isActive: { $ne: false } }),
    User.countDocuments({ ...everyone, isActive: false }),
    User.countDocuments({ ...everyone, createdAt: { $gte: since30 } }),
    User.countDocuments({ ...everyone, lastLoginAt: { $gte: since30 } }),
    User.countDocuments({ isDeleted: true, _id: { $ne: req.user._id } }),
  ]);

  res.status(200).json({
    success: true,
    count: users.length,
    total,
    totalPages: Math.ceil(total / limit),
    currentPage: page,
    users: rows,
    stats: { all, active, suspended, new30d: newUsers, signedIn30d: signedIn30, deleted },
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

  const hotels = (await hotelsForUsers([user])).get(String(user._id)) || [];

  res.status(200).json({
    success: true,
    data: {
      user,
      hotels,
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

  const [docs, total, { rateFor }] = await Promise.all([
    Hotel.find(query)
      .populate("owner", "fullname email")
      .populate("propertyManager", "fullname email")
      .sort(sort)
      .skip(skip)
      .limit(limit),
    Hotel.countDocuments(query),
    getCommissionRates(),
  ]);
  // The rate StayHaven actually charges each hotel (its own rule, else the
  // platform rate), so Hotel Management never has to guess one
  const hotels = docs.map((h) => ({ ...h.toJSON(), commissionRate: rateFor(h._id) }));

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

  // Photos are uploaded after the hotel exists (POST /hotels/:id/photos); until
  // then it shows a placeholder, which the first upload replaces.
  const photos = Array.isArray(images) ? images.filter(isStorablePhotoUrl) : [];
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
    images: photos.length ? photos : [STOCK_HOTEL_PHOTO],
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
const cleanText = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, max) : ""); // eslint-disable-line no-control-regex

// The business details a Hotel Owner's company needs. Returns { error } or the cleaned values.
const parseOwnerDetails = (body) => {
  const businessName = cleanText(body?.businessName, 120);
  const phone = cleanText(body?.phone, 30);
  const street = cleanText(body?.street, 200);
  const city = cleanText(body?.city, 100);
  const state = cleanText(body?.state, 100);
  const postalCode = cleanText(body?.postalCode, 20) || "00000";
  const country = cleanText(body?.country, 100) || "Nepal";

  if (businessName.length < 2) return { error: "Enter the business or hotel group name" };
  if (!/^\+?[\d\s\-()]{7,30}$/.test(phone) || phone.replace(/\D/g, "").length < 7) return { error: "Enter a valid phone number" };
  if (!street || !city || !state) return { error: "Enter the street address, city and province" };
  return { businessName, phone, street, city, state, postalCode, country };
};

const companyNameTaken = (name) => Company.exists({ name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") });

export const makeOwner = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res) || !ensureObjectId(res, req.params.id, "user id")) return;
  const invalid = (message) => res.status(400).json({ success: false, message });

  const details = parseOwnerDetails(req.body);
  if (details.error) return invalid(details.error);
  const { businessName, phone, street, city, state, postalCode, country } = details;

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
  if (await companyNameTaken(businessName)) {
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

// @desc    Bring a deleted account back
// @route   POST /api/v1/users/admin/:id/restore
// @access  Private (Superadmin)
// Deleting is a soft delete, so the account, bookings and history are all still
// there. Restoring makes the same account usable again with its old role and
// password; nothing is recreated.
export const restoreUser = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res) || !ensureObjectId(res, req.params.id, "user id")) return;
  const user = await User.findById(req.params.id).populate("role", "name");
  if (!user || !user.isDeleted) {
    return res.status(404).json({ success: false, message: "No deleted account found" });
  }
  const before = auditUser(user);
  // Their email was freed when they deleted the account themselves. If someone
  // (usually the same person) signed up with it since, it can't be given back.
  if (user.deletedEmail) {
    if (await User.exists({ email: user.deletedEmail, _id: { $ne: user._id } })) {
      return res.status(409).json({
        success: false,
        message: `${user.deletedEmail} is now used by a newer account, so this one can't be restored. The person is already signed up again.`,
      });
    }
    user.email = user.deletedEmail;
    user.username = user.deletedUsername && !(await User.exists({ username: user.deletedUsername, _id: { $ne: user._id } }))
      ? user.deletedUsername
      : await slugUsername(user.deletedEmail);
    user.deletedEmail = null;
    user.deletedUsername = null;
  }
  user.isDeleted = false;
  user.deletedAt = null;
  user.deletedBy = null;
  user.isActive = true;
  user.loginAttempts = 0;
  user.lockUntil = null;
  await user.save();
  await logAudit(req.user._id, "restore_user", "user", user._id, before, auditUser(user), req);
  res.status(200).json({
    success: true,
    message: `${user.fullname || user.email} has been restored and can sign in again`,
    data: { userId: user._id },
  });
});

// @desc    Delete an account that is already in the Deleted tab for good
// @route   DELETE /api/v1/users/admin/:id/permanent   { confirmEmail, mode }
// @access  Superadmin
// mode "remove" (default): the account is gone, but the email is free, so the
//   person can sign up again as a guest or be added as staff.
// mode "block": the same, and the email can never be used on StayHaven again.
// The account and its personal data (sign-in, notifications) are removed for
// good. Bookings, payments, orders, invoices and audit logs stay, because the
// hotels and StayHaven must keep financial records; the guest's name and
// contact on each booking are kept on the booking itself.
export const permanentlyDeleteUser = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res) || !ensureObjectId(res, req.params.id, "user id")) return;
  const user = await User.findById(req.params.id).populate("role", "name");
  if (!user) return res.status(404).json({ success: false, message: "User not found" });
  if (!user.isDeleted) {
    return res.status(409).json({ success: false, message: "Delete the account first. Permanent deletion is only for accounts in the Deleted tab." });
  }
  if (String(user._id) === String(req.user._id) || effectiveRole(user) === "superadmin") {
    return res.status(403).json({ success: false, message: "A superadmin account can’t be permanently deleted here" });
  }
  const mode = req.body?.mode ?? "remove";
  if (mode !== "remove" && mode !== "block") {
    return res.status(400).json({ success: false, message: "Choose Delete or Delete permanently" });
  }
  const realEmail = shownEmail(user);
  const confirm = typeof req.body?.confirmEmail === "string" ? req.body.confirmEmail.trim().toLowerCase() : "";
  if (!confirm || confirm !== String(realEmail || "").toLowerCase()) {
    return res.status(400).json({ success: false, message: "Type the account’s email address to confirm" });
  }

  // Things that would be left without an owner.
  const [ownsHotel, ownsCompany, currentStay] = await Promise.all([
    Hotel.exists({ owner: user._id, deletedAt: null }),
    Company.exists({ owner: user._id }),
    findLiveStay(user._id),
  ]);
  if (ownsHotel || ownsCompany) {
    return res.status(409).json({ success: false, message: "This account owns a hotel company. Give the hotels a new owner or delete them first." });
  }
  if (currentStay) {
    const day = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    return res.status(409).json({
      success: false,
      message: `This guest has a current or upcoming stay (${currentStay.bookingId || "booking"}, ${currentStay.status}, ${day(currentStay.checkIn)} to ${day(currentStay.checkOut)}). Cancel or finish it first.`,
    });
  }

  // Keep the guest's name and contact on their bookings before the account goes.
  await Booking.updateMany(
    { user: user._id, $or: [{ "guestInfo.name": { $in: [null, ""] } }, { guestInfo: { $exists: false } }] },
    { $set: { "guestInfo.name": user.fullname || shownUsername(user) || "Former guest", "guestInfo.email": realEmail, ...(user.contact ? { "guestInfo.phone": user.contact } : {}) } },
  );
  await Notification.deleteMany({ user: user._id }).catch(() => {});
  const before = auditUser(user);
  await User.deleteOne({ _id: user._id, isDeleted: true });
  if (mode === "block") {
    await blockEmail(realEmail, { blockedBy: req.user._id, fullname: user.fullname, role: effectiveRole(user) });
  }
  await logAudit(req.user._id, "permanently_delete_user", "user", user._id, before, { permanentlyDeleted: true, mode }, req);

  const who = user.fullname || realEmail;
  res.status(200).json({
    success: true,
    mode,
    message: mode === "block"
      ? `${who} has been permanently deleted. This email can't be used on StayHaven again.`
      : `${who} has been deleted. They can sign up again as a guest or be added as staff.`,
  });
});

const slugUsername = async (email) => {
  const base = (email.split("@")[0].toLowerCase().replace(/[^a-z0-9._-]/g, "").slice(0, 20)) || "user";
  for (let i = 0; i < 8; i++) {
    const candidate = i === 0 ? base : `${base}${randomBytes(2).toString("hex")}`;
    if (!(await User.exists({ username: candidate }))) return candidate;
  }
  return `${base}${randomBytes(4).toString("hex")}`;
};

// @desc    Create a guest or Hotel Owner account
// @route   POST /api/v1/users/admin
// @access  Private (Superadmin)
// The person chooses their own password: they get an email with a link to set
// it. No password is ever shown to the superadmin.
export const createUser = asyncHandler(async (req, res) => {
  if (!ensureSuperadmin(req, res)) return;
  const invalid = (message) => res.status(400).json({ success: false, message });

  const role = req.body?.role;
  if (role !== "guest" && role !== "owner") return invalid("Choose Guest or Hotel Owner");
  const fullname = cleanText(req.body?.fullname, 100);
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (fullname.length < 2) return invalid("Enter the person's full name");
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) return invalid("Enter a valid email address");

  let details = null;
  if (role === "owner") {
    details = parseOwnerDetails(req.body);
    if (details.error) return invalid(details.error);
    if (await companyNameTaken(details.businessName)) {
      return res.status(409).json({ success: false, message: "A company with this name already exists. Use a different name." });
    }
  }
  let contact = cleanText(req.body?.contact, 30);
  if (role === "owner") contact = details.phone;
  if (contact && (!/^\+?[\d\s\-()]{7,30}$/.test(contact) || contact.replace(/\D/g, "").length < 7)) return invalid("Enter a valid phone number");

  const existing = await User.findOne({ email }).select("isDeleted fullname");
  if (existing) {
    if (existing.isDeleted) {
      return res.status(409).json({
        success: false,
        code: "USER_DELETED",
        userId: existing._id,
        message: "A deleted account already uses this email. Restore it from the Deleted tab instead of creating a new one.",
      });
    }
    return res.status(409).json({ success: false, message: "An account with this email already exists" });
  }

  const roleDoc = await Role.findOne({ name: role === "owner" ? "owner" : "guest" }) || (role === "guest" ? await Role.create({ name: "guest" }) : null);
  if (!roleDoc) return res.status(500).json({ success: false, message: "The Owner role is missing. Run the role setup first." });

  let user;
  try {
    user = await User.create({
      fullname,
      username: await slugUsername(email),
      email,
      contact: contact || undefined,
      // Nobody knows this: the person sets their own through the email link.
      password: randomBytes(32).toString("hex"),
      role: roleDoc._id,
      ...(role === "owner" ? { companyRole: "owner" } : {}),
      createdBy: req.user._id,
    });
  } catch (err) {
    if (err?.code === 11000) return res.status(409).json({ success: false, message: "An account with this email already exists" });
    throw err;
  }

  let company = null;
  if (role === "owner") {
    try {
      company = await Company.create({
        name: details.businessName,
        legalName: details.businessName,
        type: "hotel",
        contact: { phone: details.phone, email },
        address: { street: details.street, city: details.city, state: details.state, country: details.country, postalCode: details.postalCode },
        owner: user._id,
      });
      user.company = company._id;
      await user.save();
    } catch (err) {
      if (company) await Company.deleteOne({ _id: company._id });
      await User.deleteOne({ _id: user._id }); // never leave a half-made owner
      if (err?.code === 11000) return res.status(409).json({ success: false, message: "A company with this name already exists. Use a different name." });
      throw err;
    }
  }

  await logAudit(req.user._id, "create_user", "user", user._id, null, { _id: user._id, email, fullname, role, company: company?._id }, req);

  // Tell the person and give them a link to choose a password.
  const frontendUrl = (process.env.FRONTEND_URL || process.env.CLIENT_URL || "").split(",")[0].trim().replace(/\/+$/, "");
  let emailSent = false;
  if (frontendUrl && emailConfigured()) {
    const link = role === "owner" ? `${frontendUrl}/staff/forgot-password` : `${frontendUrl}/forgot-password?email=${encodeURIComponent(email)}`;
    const what = role === "owner" ? `a Hotel Owner account for ${company.name}` : "an account";
    const where = role === "owner" ? "Open this link, enter your email, and we will send you a code to set your password:" : "Open this link and we will email you a 6-digit code to set your password:";
    try {
      await sendEmail({
        from: process.env.SENDER_EMAIL,
        to: email,
        subject: "Your StayHaven account is ready",
        text: `Hi ${fullname},\n\nStayHaven has created ${what} for you.\n\n${where}\n${link}\n\nIf you did not expect this, you can ignore this email.\n\nThe StayHaven team`,
      });
      emailSent = true;
    } catch (error) {
      console.error("[admin] new-user email failed:", error?.message);
    }
  }

  res.status(201).json({
    success: true,
    emailSent,
    message: emailSent
      ? `Account created. ${email} was emailed a link to set a password.`
      : `Account created, but the email could not be sent. Use "Send password reset email" on the user to try again.`,
    data: { userId: user._id, ...(company ? { company: { _id: company._id, name: company.name } } : {}) },
  });
});
