// Staff invitations.
//
// Two kinds of invitation share one link (/staff/onboard?token=...):
//  - a NEW person: an invited staff account is created now and the person sets
//    a password or uses Google when they accept;
//  - an EXISTING guest account: nothing about the account changes until the
//    guest accepts (signed in, with their password or with Google). Until then
//    the invitation waits in `staffInvite` and the account stays a guest.
// Note: guest accounts carry the schema default accountStatus "invited", so
// that status alone never means "pending staff invitation"; the role does.
import jwt from "jsonwebtoken";
import { User } from "../models/user.schema.js";
import { Booking } from "../models/booking.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { Role } from "../models/role.schema.js";
import { hashToken, getAccessTokenSecret } from "../utils/tokenUtils.js";
import { STAFF_ROLES } from "../utils/staffRoleRoutes.js";
import { effectiveRole } from "../utils/roles.js";

export const INVITE_TTL_MS = 48 * 60 * 60 * 1000;
export const INVITABLE_ROLES = ["chief", "waiter", "receptionist", "housekeeping", "maintenance", "manager"];

const idOf = (value) => String(value?._id || value || "");
export const isStaffAccount = (user) => STAFF_ROLES.includes(effectiveRole(user));

// An invited staff account created for a new person that hasn't been accepted yet.
export const isPendingNewStaff = (user) =>
  Boolean(user) && isStaffAccount(user) && user.accountStatus === "invited" && !user.onboardedAt && user.isActive === false;

// A guest account holding an invitation from a hotel.
export const hasGuestInvite = (user) => Boolean(user?.staffInvite?.role && user?.inviteToken);

const ACTIVE_STAY = ["Pending", "Confirmed", "Checked-In"];

// The guest's next stay that hasn't ended (booked, pending or checked in), or null.
export const currentOrUpcomingStay = (userId) =>
  Booking.findOne({ user: userId, status: { $in: ACTIVE_STAY }, checkOut: { $gte: new Date() } })
    .sort({ checkIn: 1 })
    .select("checkIn checkOut hotel status")
    .populate("hotel", "name")
    .lean();

const fmtDate = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kathmandu" });

export const stayMessage = (stay, forInvitee = false) => {
  const where = stay.hotel?.name ? ` at ${stay.hotel.name}` : "";
  const dates = `${fmtDate(stay.checkIn)} to ${fmtDate(stay.checkOut)}`;
  return forInvitee
    ? `You have a stay booked${where} (${dates}). You can accept this invitation after you check out.`
    : `This person has a stay booked${where} (${dates}). You can invite them after they check out.`;
};

/**
 * Can `email` be invited by this company to this hotel?
 * Returns { kind: 'new' } | { kind: 'reinvite', user } | { kind: 'guest', user }
 * or { status, code, message } when it can't.
 */
export async function inviteEligibility(existing, { companyId, propertyId }) {
  if (!existing) return { kind: "new" };
  if (existing.isDeleted) {
    return { status: 409, code: "ACCOUNT_DELETED", message: "This email belongs to a deleted StayHaven account. Contact StayHaven support before inviting it." };
  }
  const sameCompany = idOf(existing.company) === idOf(companyId);

  if (isStaffAccount(existing)) {
    const role = effectiveRole(existing);
    if (["superadmin", "owner", "hoteladmin"].includes(role) && !sameCompany) {
      return { status: 409, code: "STAFF_ELSEWHERE", message: "This email already belongs to a StayHaven management account and can't be invited." };
    }
    if (!sameCompany) {
      return { status: 409, code: "STAFF_ELSEWHERE", message: "This email already belongs to a staff member at another hotel." };
    }
    if (isPendingNewStaff(existing)) {
      const expired = !existing.inviteTokenExpireAt || existing.inviteTokenExpireAt < new Date();
      if (!expired) return { status: 409, code: "ALREADY_INVITED", message: "This person already has an invitation waiting. Use Resend on their card to send it again." };
      if (!existing.assignedProperties?.some((p) => idOf(p) === idOf(propertyId))) {
        return { status: 409, code: "INVITED_ELSEWHERE", message: "This email has an expired invitation for another of your hotels. Remove that invitation first." };
      }
      return { kind: "reinvite", user: existing };
    }
    // Removed from the team earlier: they can be invited back.
    if (existing.staffRemovedAt) return { kind: "reinvite", user: existing };
    return { status: 409, code: "ALREADY_STAFF", message: "This person is already on your team." };
  }

  // A guest account.
  if (existing.isActive === false) {
    return { status: 409, code: "ACCOUNT_SUSPENDED", message: "This StayHaven account is suspended, so it can't be invited." };
  }
  if (hasGuestInvite(existing) && existing.inviteTokenExpireAt > new Date()) {
    return idOf(existing.staffInvite.company) === idOf(companyId)
      ? { status: 409, code: "ALREADY_INVITED", message: "This person already has an invitation waiting. Use Resend on their card to send it again." }
      : { status: 409, code: "INVITED_ELSEWHERE", message: "This person has a pending invitation from another hotel." };
  }
  const stay = await currentOrUpcomingStay(existing._id);
  if (stay) return { status: 409, code: "GUEST_HAS_STAY", message: stayMessage(stay) };
  return { kind: "guest", user: existing };
}

/**
 * The invitation behind a link token, or { error } when it can't be used.
 * `kind` is 'new' (invited staff account) or 'guest' (existing guest account).
 */
export async function findInvite(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{32,128}$/i.test(token)) {
    return { error: { status: 400, code: "INVITE_INVALID", message: "This invitation link isn't valid. Check you opened the whole link from the email." } };
  }
  const user = await User.findOne({ inviteToken: hashToken(token), isDeleted: { $ne: true } })
    .populate("role", "name")
    .populate("company", "name")
    .populate("assignedProperties", "name deletedAt")
    .populate("staffInvite.property", "name deletedAt company")
    .populate("staffInvite.company", "name")
    .populate("staffInvite.invitedBy", "fullname");
  const kind = isPendingNewStaff(user) && !user.staffRemovedAt ? "new" : hasGuestInvite(user) ? "guest" : null;
  if (!kind) {
    return { error: { status: 410, code: "INVITE_USED", message: "This invitation was already used or cancelled. If you already set up your account, sign in from the staff login." } };
  }
  if (!user.inviteTokenExpireAt || user.inviteTokenExpireAt < new Date()) {
    return { error: { status: 410, code: "INVITE_EXPIRED", expired: true, message: "This invitation has expired. Ask your manager to send a new one." } };
  }
  const hotel = kind === "new" ? user.assignedProperties?.[0] : user.staffInvite.property;
  if (!hotel || hotel.deletedAt) {
    return { error: { status: 410, code: "INVITE_HOTEL_GONE", message: "The hotel for this invitation is no longer on StayHaven." } };
  }
  return { user, kind, hotel };
}

export const describeInvite = ({ user, kind, hotel }) => ({
  kind,
  fullname: user.fullname,
  email: user.email,
  role: kind === "new" ? effectiveRole(user) : user.staffInvite.role,
  hotel: { _id: hotel._id, name: hotel.name },
  company: kind === "new" ? user.company?.name : user.staffInvite.company?.name,
  invitedBy: kind === "guest" ? user.staffInvite.invitedBy?.fullname || null : null,
  expiresAt: user.inviteTokenExpireAt,
  usesGoogle: Boolean(user.isGoogleUser),
});

// The account behind a Bearer access token, if valid (no error when absent).
export async function sessionUser(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  try {
    const decoded = jwt.verify(header.slice(7), getAccessTokenSecret(), { algorithms: ["HS256"] });
    if (decoded.type !== "access") return null;
    const user = await User.findById(decoded.id).select("email fullname isDeleted isActive passwordChangedAt role companyRole").populate("role", "name");
    if (!user || user.isDeleted || user.isActive === false) return null;
    if (user.passwordChangedAt && decoded.iat < Math.floor(user.passwordChangedAt.getTime() / 1000)) return null;
    return user;
  } catch {
    return null;
  }
}

// Turn an invited guest account into the staff account the invitation describes.
export async function convertGuestToStaff(user) {
  const invite = user.staffInvite;
  const hotel = await Hotel.findOne({ _id: idOf(invite.property), company: idOf(invite.company), deletedAt: null }).select("_id");
  if (!hotel) return { status: 410, code: "INVITE_HOTEL_GONE", message: "The hotel for this invitation is no longer on StayHaven." };
  const stay = await currentOrUpcomingStay(user._id);
  if (stay) return { status: 409, code: "GUEST_HAS_STAY", message: stayMessage(stay, true) };
  let role = await Role.findOne({ name: invite.role });
  if (!role) role = await Role.create({ name: invite.role });
  user.role = role._id;
  user.companyRole = invite.role;
  user.company = idOf(invite.company);
  user.assignedProperties = [hotel._id];
  user.createdBy = invite.invitedBy?._id || invite.invitedBy || null;
  user.staffRemovedAt = null;
  return null;
}

// Common finishing touches when any invitation is accepted.
export function markAccepted(user) {
  user.inviteToken = null;
  user.inviteTokenExpireAt = null;
  user.staffInvite = undefined;
  user.accountStatus = "active";
  user.isActive = true;
  user.isEmailVerified = true;
  user.onboardedAt = new Date();
  // Any guest session on this account ends: it now signs in as staff.
  user.refreshToken = null;
}
