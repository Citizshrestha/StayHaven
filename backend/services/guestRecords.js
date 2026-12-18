import crypto from "node:crypto";
import mongoose from "mongoose";
import { Guest } from "../models/guest.schema.js";
import { Booking } from "../models/booking.schema.js";
import { Invoice } from "../models/invoice.schema.js";
import { DiningSession } from "../models/diningSession.schema.js";
import { Order } from "../models/order.schema.js";
import { User } from "../models/user.schema.js";

const idOf = (v) => (v && v._id ? v._id : v);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const STAYED = ["Checked-In", "Checked-Out"];
const KEPT = ["Confirmed", "Checked-In", "Checked-Out"];

/**
 * The hotel's guest record for a booking. A returning guest (same email at the
 * same hotel) keeps one record, so repeat stays and spend add up in one place.
 * Safe to call repeatedly; it only links a booking that has no guest yet.
 */
export async function ensureBookingGuest(booking, { session = null, email: knownEmail } = {}) {
  if (!booking) return null;
  if (booking.guest) return idOf(booking.guest);

  let email = String(knownEmail || booking.guestInfo?.email || booking.user?.email || "").trim().toLowerCase();
  let name = booking.guestInfo?.name || booking.user?.fullname;
  let phone = booking.guestInfo?.phone || booking.user?.contact;
  if ((!email || !name) && booking.user && !booking.user.email) {
    const user = await User.findById(idOf(booking.user)).select("email fullname contact").session(session).lean();
    email = email || String(user?.email || "").toLowerCase();
    name = name || user?.fullname;
    phone = phone || user?.contact;
  }

  let guest = email
    ? await Guest.findOne({ hotel: idOf(booking.hotel), email }).session(session)
    : null;
  if (guest && guest.status !== "In-House" && booking.status !== "Cancelled") {
    // A returning guest's record now points at this stay (never while they are in house on another one).
    guest.currentBooking = booking._id;
    guest.status = booking.status === "Checked-In" ? "In-House" : "Reserved";
    await guest.save({ session });
  }
  if (!guest) {
    [guest] = await Guest.create([{
      hotel: idOf(booking.hotel),
      company: idOf(booking.company),
      guestId: `G-${crypto.randomUUID()}`,
      fullName: name || "Guest",
      email: email || undefined,
      phone: phone || undefined,
      status: booking.status === "Checked-In" ? "In-House" : "Reserved",
      currentBooking: booking._id,
    }], { session });
  }
  await Booking.updateOne({ _id: booking._id, $or: [{ guest: null }, { guest: { $exists: false } }] }, { $set: { guest: guest._id } }, { session });
  await Invoice.updateMany({ booking: booking._id, $or: [{ guest: null }, { guest: { $exists: false } }] }, { $set: { guest: guest._id } }, { session });
  booking.guest = guest._id;
  return guest._id;
}

// Money actually received for each booking: the invoice's paid amount (zero
// once refunded), or the booking's own record when it has no invoice.
async function paidPerBooking(bookings, scope = {}) {
  const ids = bookings.map((b) => b._id);
  const out = new Map();
  if (!ids.length) return out;
  const invoices = await Invoice.aggregate([
    { $match: { ...scope, booking: { $in: ids } } },
    { $group: { _id: "$booking", paid: { $sum: { $cond: [{ $eq: ["$status", "refunded"] }, 0, { $ifNull: ["$paid", 0] }] } } } },
  ]);
  const invoiced = new Map(invoices.map((r) => [String(r._id), r.paid]));
  for (const b of bookings) {
    const key = String(b._id);
    if (invoiced.has(key)) out.set(key, invoiced.get(key));
    else if (b.paymentStatus === "refunded") out.set(key, 0);
    else out.set(key, Number(b.paidAmount) || (b.paymentStatus === "paid" ? Number(b.totalAmount) || 0 : 0));
  }
  return out;
}

// Net money on food bills (payments less refunds), keyed by booking.
async function foodPerBooking(bookingIds, scope) {
  if (!bookingIds.length) return new Map();
  const rows = await DiningSession.aggregate([
    { $match: { ...scope, booking: { $in: bookingIds }, status: { $ne: "void" } } },
    { $group: { _id: "$booking", net: { $sum: { $subtract: [{ $sum: "$payments.amount" }, { $sum: "$refunds.amount" }] } } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), r.net]));
}

/** Real stays and spend for hotel guest records, from bookings, invoices and food bills. */
export async function liveGuestTotals(guestIds, scope = {}) {
  const totals = new Map();
  if (!guestIds.length) return totals;
  const bookings = await Booking.find({ ...scope, guest: { $in: guestIds } })
    .select("_id guest status paymentStatus paidAmount totalAmount").lean();
  const [paid, food] = await Promise.all([paidPerBooking(bookings, scope), foodPerBooking(bookings.map((b) => b._id), scope)]);
  for (const b of bookings) {
    const key = String(b.guest);
    const row = totals.get(key) || { stays: 0, spent: 0, hasRecords: true };
    if (STAYED.includes(b.status)) row.stays += 1;
    row.spent += (paid.get(String(b._id)) || 0) + (food.get(String(b._id)) || 0);
    totals.set(key, row);
  }
  for (const row of totals.values()) row.spent = round2(row.spent);
  return totals;
}

/** Bounded backfill for older bookings that never got a guest record. */
export async function linkMissingGuests(hotelScope) {
  if (!hotelScope.hotel && !hotelScope.company) return;

  const unlinked = await Booking.find({
    ...hotelScope,
    status: { $in: KEPT },
    guest: null, // matches missing fields too
  }).populate("user", "email fullname contact").limit(200);
  for (const booking of unlinked) {
    try { await ensureBookingGuest(booking); } catch { /* next request retries */ }
  }
}

/** Refresh stored totals for reports sorted or filtered by lifetime spending. */
export async function syncHotelGuests(filter) {
  const hotelScope = {};
  if (filter.hotel) hotelScope.hotel = filter.hotel;
  if (filter.company) hotelScope.company = filter.company;
  if (!hotelScope.hotel && !hotelScope.company) return;
  await linkMissingGuests(hotelScope);
  await fillGuestPhotos(hotelScope);

  const guests = await Guest.find(hotelScope).select("_id totalStays totalSpent").lean();
  const live = await liveGuestTotals(guests.map((g) => g._id), hotelScope);
  const ops = [];
  for (const g of guests) {
    const row = live.get(String(g._id));
    if (!row) continue;
    if ((g.totalStays || 0) !== row.stays || round2(g.totalSpent) !== row.spent) {
      ops.push({ updateOne: { filter: { _id: g._id }, update: { $set: { totalStays: row.stays, totalSpent: row.spent } } } });
    }
  }
  if (ops.length) await Guest.bulkWrite(ops, { ordered: false });
}

// A guest's photo lives on their StayHaven account (profilePicture). Each
// hotel's guest record keeps a copy (avatarUrl) so every reception screen,
// arrival card and chat shows it. Matched by email, like the account link.
const sameUrl = (a, b) => (a || null) === (b || null);

/** Copies account photos onto the hotel's guest records that are out of date. */
export async function fillGuestPhotos(hotelScope = {}) {
  if (!hotelScope.hotel && !hotelScope.company) return; // never the whole database
  const guests = await Guest.find({ ...hotelScope, email: { $nin: [null, ""] } }).select("_id email avatarUrl").lean();
  if (!guests.length) return;
  const emails = [...new Set(guests.map((g) => String(g.email).toLowerCase()))];
  const users = await User.find({ email: { $in: emails }, isDeleted: { $ne: true } }).select("email profilePicture").lean();
  const photoByEmail = new Map(users.map((u) => [String(u.email).toLowerCase(), u.profilePicture || null]));
  const ops = [];
  for (const g of guests) {
    const email = String(g.email).toLowerCase();
    if (!photoByEmail.has(email)) continue; // no account: leave whatever staff have
    const photo = photoByEmail.get(email);
    if (sameUrl(g.avatarUrl, photo)) continue;
    ops.push({ updateOne: { filter: { _id: g._id }, update: photo ? { $set: { avatarUrl: photo } } : { $unset: { avatarUrl: 1 } } } });
  }
  if (ops.length) await Guest.bulkWrite(ops, { ordered: false });
}

/**
 * After a guest changes their photo: updates their record at every hotel and
 * tells those hotels' staff screens straight away ("guest-photo").
 */
export async function shareGuestPhoto(userId) {
  const user = await User.findById(userId).select("email profilePicture").lean();
  if (!user?.email) return;
  const email = String(user.email).toLowerCase();
  const avatarUrl = user.profilePicture || null;
  const guests = await Guest.find({ email }).select("_id hotel avatarUrl").lean();
  const stale = guests.filter((g) => !sameUrl(g.avatarUrl, avatarUrl));
  if (stale.length) {
    await Guest.updateMany(
      { _id: { $in: stale.map((g) => g._id) } },
      avatarUrl ? { $set: { avatarUrl } } : { $unset: { avatarUrl: 1 } },
    );
  }
  const { emitToHotelStaff } = await import("../config/socket.js");
  for (const hotel of new Set(guests.map((g) => String(g.hotel)))) {
    emitToHotelStaff(hotel, "guest-photo", { userId: String(user._id), email, avatarUrl });
  }
}

/** Everything a guest account has paid across hotels: stays, food bills and older food orders. */
export async function userTotalSpent(userId) {
  const uid = new mongoose.Types.ObjectId(String(userId));
  const bookings = await Booking.find({ user: uid }).select("_id status paymentStatus paidAmount totalAmount").lean();
  const paid = await paidPerBooking(bookings);
  const bookingIds = bookings.map((b) => b._id);
  const [tabs, orders] = await Promise.all([
    DiningSession.aggregate([
      { $match: { status: { $ne: "void" }, $or: [{ guestUser: uid }, { booking: { $in: bookingIds } }] } },
      { $group: { _id: null, net: { $sum: { $subtract: [{ $sum: "$payments.amount" }, { $sum: "$refunds.amount" }] } } } },
    ]),
    Order.aggregate([
      { $match: { customerId: uid, paymentStatus: "paid", status: { $ne: "cancelled" }, $or: [{ session: null }, { session: { $exists: false } }] } },
      { $group: { _id: null, total: { $sum: { $ifNull: ["$totalPrice", 0] } } } },
    ]),
  ]);
  let sum = 0;
  for (const v of paid.values()) sum += v;
  sum += tabs[0]?.net || 0;
  sum += orders[0]?.total || 0;
  return round2(sum);
}

/** Re-stores stays and spend for the given guest records (after check-in, check-out or a payment). */
export async function refreshGuestTotals(guestIds) {
  const ids = [...new Set((guestIds || []).filter(Boolean).map((g) => String(idOf(g))))];
  if (!ids.length) return;
  const live = await liveGuestTotals(ids.map((id) => new mongoose.Types.ObjectId(id)));
  const ops = [...live.entries()].map(([id, row]) => ({
    updateOne: { filter: { _id: id }, update: { $set: { totalStays: row.stays, totalSpent: row.spent } } },
  }));
  if (ops.length) await Guest.bulkWrite(ops, { ordered: false });
}
