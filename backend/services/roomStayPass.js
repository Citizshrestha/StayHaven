/**
 * Room stay pass — proves a phone belongs to the guest who is checked in to a
 * room before it can use that room's QR (service requests, room-service
 * orders charged to the room bill).
 *
 * The room QR is a sticker that never changes, so the QR alone proves
 * nothing: a past guest who kept the link, or anyone who photographed it,
 * could otherwise raise requests or order food onto the next guest's bill.
 *
 * A phone gets a pass in one of two ways:
 *   - the guest is signed in to StayHaven as the account the stay is booked to
 *   - the guest types the phone number, email or booking code on the booking
 *
 * The pass is a signed token bound to one booking and one room. It is checked
 * against the database on every use, so it stops working the moment the
 * guest checks out, the stay moves to another room, or a new guest checks in.
 */

import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { Booking } from "../models/booking.schema.js";
import { Guest } from "../models/guest.schema.js";
import { User } from "../models/user.schema.js";
import { getAccessTokenSecret } from "../utils/tokenUtils.js";
import { effectiveRole } from "../utils/roles.js";
import { isAccessTokenRevoked } from "../utils/tokenRevocation.js";
import { accountBlock } from "../utils/accountStatus.js";

export const STAY_PASS_HEADER = "x-stay-pass";
const PASS_TYPE = "room_stay";
const PASS_AUDIENCE = "stayhaven:room-qr";
const MIN_TTL_S = 60 * 60; // 1 hour
const MAX_TTL_S = 30 * 24 * 60 * 60; // 30 days
const CHECKOUT_GRACE_S = 12 * 60 * 60; // a late checkout still works

export class StayPassError extends Error {
  constructor(status, code, message) {
    super(message);
    this.statusCode = status;
    this.code = code;
  }
}

const secret = () => {
  const s = getAccessTokenSecret();
  if (!s) throw new Error("JWT access secret is not configured");
  return s;
};

const digitsOf = (value) => String(value || "").replace(/\D/g, "");
// "#BK-40AB…", "bk-40ab…" and "BK-40AB…" are the same booking code.
const codeKey = (value) => String(value || "").trim().replace(/^#/, "").toUpperCase();
const firstName = (name) => String(name || "").trim().split(/\s+/)[0] || null;

/** The checked-in stay in this room right now, with the guest's contact details. */
export const findCheckedInStay = async (roomId, hotelId) => {
  const booking = await Booking.findOne({ room: roomId, hotel: hotelId, status: "Checked-In" })
    .sort({ checkIn: -1 })
    .select("_id room hotel user guest guestInfo checkOut confirmationCode bookingId status")
    .lean();
  if (!booking) return null;
  const [guest, user] = await Promise.all([
    booking.guest ? Guest.findById(booking.guest).select("fullName email phone").lean() : null,
    booking.user ? User.findById(booking.user).select("fullname email contact companyRole role").populate("role", "name").lean() : null,
  ]);
  return { booking, guest, user };
};

/** A name the page can greet the guest with (first name only). */
export const stayGreeting = (stay) => firstName(stay?.booking?.guestInfo?.name || stay?.guest?.fullName);

const isGuestAccount = (user) => {
  const role = effectiveRole(user);
  return !role || role === "guest";
};

/** The contact details that identify the guest on this stay. */
const stayContacts = (stay) => {
  const { booking, guest, user } = stay;
  const emails = new Set();
  const phones = new Set();
  const codes = new Set();
  for (const e of [booking.guestInfo?.email, guest?.email, isGuestAccount(user) ? user?.email : null]) {
    if (e) emails.add(String(e).trim().toLowerCase());
  }
  for (const p of [booking.guestInfo?.phone, guest?.phone, isGuestAccount(user) ? user?.contact : null]) {
    const d = digitsOf(p);
    if (d.length >= 7) phones.add(d.slice(-10));
  }
  for (const c of [booking.confirmationCode, booking.bookingId]) {
    if (c) codes.add(codeKey(c));
  }
  return { emails, phones, codes };
};

/** True when what the guest typed is the phone, email or booking code on the stay. */
export const proofMatchesStay = (stay, proof) => {
  if (typeof proof !== "string") return false;
  const raw = proof.trim();
  if (raw.length < 4 || raw.length > 120) return false;
  const { emails, phones, codes } = stayContacts(stay);
  if (raw.includes("@")) return emails.has(raw.toLowerCase());
  if (codes.has(codeKey(raw))) return true;
  const d = digitsOf(raw);
  // A phone needs at least 7 digits and must be the whole input, not a fragment
  // of a longer string. Compared on the last 10 digits so "+977 98..." and
  // "98..." are the same number.
  if (d.length >= 7 && d.length >= raw.replace(/[\s()+-]/g, "").length) {
    return phones.has(d.slice(-10));
  }
  return false;
};

/** True when the signed-in user is the guest this stay is booked to. */
export const userOwnsStay = (stay, user) => {
  if (!user || !isGuestAccount(user)) return false;
  if (stay.booking.user && String(stay.booking.user) === String(user._id)) return true;
  const email = String(user.email || "").trim().toLowerCase();
  return Boolean(email) && stayContacts(stay).emails.has(email);
};

export const issueStayPass = (stay) => {
  const { booking } = stay;
  const now = Math.floor(Date.now() / 1000);
  const checkoutAt = Math.floor(new Date(booking.checkOut).getTime() / 1000) + CHECKOUT_GRACE_S;
  const ttl = Math.min(MAX_TTL_S, Math.max(MIN_TTL_S, checkoutAt - now));
  const token = jwt.sign(
    { type: PASS_TYPE, b: String(booking._id), r: String(booking.room), h: String(booking.hotel) },
    secret(),
    { algorithm: "HS256", audience: PASS_AUDIENCE, expiresIn: ttl },
  );
  return { stayPass: token, expiresAt: new Date((now + ttl) * 1000).toISOString(), guestName: stayGreeting(stay) };
};

/** Reads the pass from the request (header). */
export const readStayPass = (req) => {
  const h = req.get?.(STAY_PASS_HEADER) ?? req.headers?.[STAY_PASS_HEADER];
  return typeof h === "string" && h.length < 2048 ? h : null;
};

/**
 * Returns the booking the pass belongs to, if it is still the checked-in stay
 * in this room. Throws StayPassError (403) otherwise.
 */
export const requireStayPass = async (req, { roomId, hotelId }) => {
  const pass = readStayPass(req);
  const refuse = (message = "Confirm your stay to use room services.") => {
    throw new StayPassError(403, "STAY_VERIFICATION_REQUIRED", message);
  };
  if (!pass) refuse();
  let claims;
  try {
    claims = jwt.verify(pass, secret(), { algorithms: ["HS256"], audience: PASS_AUDIENCE });
  } catch {
    refuse("Your room access has expired. Confirm your stay again.");
  }
  if (claims?.type !== PASS_TYPE || !mongoose.isValidObjectId(claims.b)) refuse();
  if (String(claims.r) !== String(roomId) || String(claims.h) !== String(hotelId)) refuse();
  const booking = await Booking.findOne({ _id: claims.b, room: roomId, hotel: hotelId, status: "Checked-In" })
    .select("_id guest guestInfo user room hotel checkIn")
    .lean();
  if (!booking) refuse("This stay has ended. Please contact the front desk.");
  return booking;
};

/** Like requireStayPass but returns null instead of throwing. */
export const checkStayPass = async (req, where) => {
  try {
    return await requireStayPass(req, where);
  } catch (err) {
    if (err instanceof StayPassError) return null;
    throw err;
  }
};

/**
 * The signed-in user, when the request carries a valid access token (Bearer or
 * cookie). Never fails the request: a missing or bad token just means "not
 * signed in" here.
 */
export const optionalUser = async (req) => {
  let token = null;
  const auth = req.headers?.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) token = auth.slice(7);
  else if (req.cookies?.accessToken) token = req.cookies.accessToken;
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, secret(), { algorithms: ["HS256"] });
    if (decoded?.type !== "access" || !mongoose.isValidObjectId(decoded.id)) return null;
    if (await isAccessTokenRevoked(token)) return null;
    const user = await User.findById(decoded.id)
      .select("email companyRole role isActive isDeleted deletedBy accountStatus onboardedAt passwordChangedAt")
      .populate("role", "name")
      .lean();
    if (!user || accountBlock(user)) return null;
    if (user.passwordChangedAt && decoded.iat < Math.floor(new Date(user.passwordChangedAt).getTime() / 1000)) return null;
    return user;
  } catch {
    return null;
  }
};

/** Sends a StayPassError as JSON; rethrows anything else. */
export const sendStayPassError = (res, err) => {
  if (!(err instanceof StayPassError)) throw err;
  return res.status(err.statusCode).json({ success: false, code: err.code, message: err.message });
};
