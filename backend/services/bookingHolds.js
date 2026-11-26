import { Booking } from "../models/booking.schema.js";
import { PaymentTransaction } from "../models/paymentTransaction.schema.js";
import { WalletPaymentAttempt as Attempt } from "../models/walletPaymentAttempt.schema.js";
import { cancelStripePaymentIntent } from "./paymentGatewayService.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger("BookingHolds");

// A late gateway callback can still land a few minutes after a hold ends, so
// the background sweep waits this long before giving the dates back for good.
export const HOLD_SWEEP_GRACE_MS = 15 * 60 * 1000;
const UNRESOLVED_WALLET = ["initiated", "pending", "review"];

/**
 * Pending bookings whose money is already moving: a bank transfer waiting to be
 * checked, a wallet payment the gateway has not settled, or a part payment.
 * These are never released automatically, whatever their hold says.
 */
export async function bookingsWithMoneyInFlight(bookings) {
  const ids = bookings.map((b) => b._id);
  const busy = new Set(
    bookings.filter((b) => Number(b.paidAmount) > 0 || b.paymentStatus === "partial").map((b) => String(b._id)),
  );
  if (!ids.length) return busy;
  const [transfers, attempts] = await Promise.all([
    PaymentTransaction.find({ booking: { $in: ids }, status: "pending" }).select("booking").lean(),
    Attempt.find({
      targetType: "booking", targetId: { $in: ids }, status: { $in: UNRESOLVED_WALLET },
      $or: [{ providerReference: { $type: "string" } }, { status: "review" }],
    }).select("targetId").lean(),
  ]);
  transfers.forEach((t) => busy.add(String(t.booking)));
  attempts.forEach((a) => busy.add(String(a.targetId)));
  return busy;
}

/**
 * Cancels unpaid online bookings whose payment window ended without any money
 * arriving, so they stop counting as reservations everywhere (room deletion,
 * arrivals, "upcoming stay" checks, account deletion).
 */
export async function releaseExpiredHolds({ filter = {}, graceMs = HOLD_SWEEP_GRACE_MS, now = new Date(), limit = 200 } = {}) {
  const candidates = await Booking.find({
    ...filter,
    status: "Pending",
    paymentStatus: "unpaid",
    paymentHoldExpiresAt: { $lt: new Date(now.getTime() - graceMs) },
  }).select("_id paidAmount paymentStatus paymentReference").limit(limit).lean();
  if (!candidates.length) return 0;

  const busy = await bookingsWithMoneyInFlight(candidates);
  const release = [];
  for (const booking of candidates) {
    if (busy.has(String(booking._id))) continue;
    // An unconfirmed card checkout is closed at Stripe first. If Stripe refuses
    // (for example because the card was charged a moment ago), keep the booking
    // for the webhook to settle.
    if (/^pi_/.test(booking.paymentReference || "") && !(await cancelStripePaymentIntent(booking.paymentReference))) {
      if (process.env.STRIPE_SECRET_KEY) continue;
    }
    release.push(booking._id);
  }
  if (!release.length) return 0;
  const result = await Booking.updateMany(
    { _id: { $in: release }, status: "Pending", paymentStatus: "unpaid" },
    { $set: { status: "Cancelled", cancellationReason: "Payment not completed in time", cancelledAt: now } },
  );
  // Wallet attempts never sent to the gateway stop pointing at the booking.
  await Attempt.updateMany(
    { targetType: "booking", targetId: { $in: release }, status: "initiated", providerReference: { $exists: false } },
    { $set: { status: "expired" }, $unset: { activeTarget: 1 } },
  );
  if (result.modifiedCount) logger.info("Released unpaid booking holds", { count: result.modifiedCount });
  return result.modifiedCount || 0;
}

const minutesUntil = (date, now) => Math.max(1, Math.ceil((new Date(date) - now) / 60000));
const day = (d) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * Why a room cannot be deleted right now, or null when nothing depends on it.
 * Cancelled, checked-out, no-show and abandoned unpaid bookings never block.
 */
export async function roomDeletionBlocker(room, { now = new Date(), refreshWallet } = {}) {
  const label = room.roomNumber ? `Room ${room.roomNumber}` : "This room";

  // Ask the wallet gateway about payments that are still open, so a guest who
  // cancelled on the Khalti or eSewa page no longer holds the room.
  if (refreshWallet) {
    const pending = await Booking.find({ room: room._id, status: "Pending", paymentStatus: "unpaid" }).select("_id").lean();
    if (pending.length) {
      const attempts = await Attempt.find({
        targetType: "booking", targetId: { $in: pending.map((b) => b._id) },
        status: { $in: ["initiated", "pending"] },
      }).select("_id").lean();
      for (const attempt of attempts) {
        try { await refreshWallet(String(attempt._id)); } catch { /* gateway unreachable: judge on what we have */ }
      }
    }
  }
  await releaseExpiredHolds({ filter: { room: room._id }, graceMs: 0, now });

  const bookings = await Booking.find({ room: room._id, status: { $in: ["Pending", "Confirmed", "Checked-In"] } })
    .select("bookingId status checkIn checkOut paymentStatus paidAmount paymentHoldExpiresAt")
    .sort({ checkIn: 1 })
    .lean();
  if (!bookings.length) return null;

  const staying = bookings.filter((b) => b.status === "Checked-In");
  if (staying.length) {
    return { reason: "in_house", count: staying.length, message: `A guest is staying in ${label} right now. Check them out before deleting the room.` };
  }

  const pending = bookings.filter((b) => b.status === "Pending");
  const busy = await bookingsWithMoneyInFlight(pending);
  const liveHold = (b) => b.paymentHoldExpiresAt && new Date(b.paymentHoldExpiresAt) > now;

  const reserved = bookings.filter((b) => b.status === "Confirmed" || (b.status === "Pending" && !b.paymentHoldExpiresAt));
  if (reserved.length) {
    const next = reserved[0];
    return {
      reason: "reserved",
      count: reserved.length,
      message: `${label} has ${reserved.length} upcoming booking${reserved.length === 1 ? "" : "s"} (next ${day(next.checkIn)}–${day(next.checkOut)}). Cancel or move ${reserved.length === 1 ? "it" : "them"} to another room first.`,
    };
  }

  const verifying = pending.filter((b) => busy.has(String(b._id)) && !liveHold(b));
  const paying = pending.filter(liveHold);
  if (paying.length) {
    const ends = paying.reduce((max, b) => (new Date(b.paymentHoldExpiresAt) > max ? new Date(b.paymentHoldExpiresAt) : max), new Date(0));
    const mins = minutesUntil(ends, now);
    return {
      reason: "payment_in_progress",
      count: paying.length,
      holdEndsAt: ends.toISOString(),
      message: `A guest is paying for ${label} right now. If they don't finish, the room is released in about ${mins} minute${mins === 1 ? "" : "s"}; you can delete it then.`,
    };
  }
  if (verifying.length) {
    return {
      reason: "payment_verifying",
      count: verifying.length,
      message: `A payment for ${label} is still being checked. Approve or reject it under Billing & Payments, then delete the room.`,
    };
  }
  return null;
}
