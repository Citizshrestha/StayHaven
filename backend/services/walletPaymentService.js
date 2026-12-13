import { stayNights } from '../utils/stayNights.js';
import mongoose from 'mongoose';
import { ensureBookingGuest } from './guestRecords.js';
import crypto from 'node:crypto';
import { WalletPaymentAttempt as Attempt } from '../models/walletPaymentAttempt.schema.js';
import { Booking } from '../models/booking.schema.js';
import { Order } from '../models/order.schema.js';
import { Invoice } from '../models/invoice.schema.js';
import { Room } from '../models/room.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { Guest } from '../models/guest.schema.js';
import { PaymentTransaction } from '../models/paymentTransaction.schema.js';
import { ActivityLog } from '../models/activityLog.schema.js';
import { AppError } from '../middleware/errorHandler.js';
import { toPaisa, bookingQuote } from '../utils/paymentMoney.js';
import { getBookingTaxRate } from './bookingTax.js';
import { DiningSession } from '../models/diningSession.schema.js';
import { MembershipPurchase } from '../models/membershipPurchase.schema.js';
import { getMemberDiscount, findPurchasableTier, openPurchase, activatePurchase, closePurchase, sendMembershipConfirmation } from './membershipService.js';
import { findGuestRoomTab, liveTotals, applyTabPaymentInTransaction, settleTabAfterPayment } from './diningSessionService.js';
import { initiateKhaltiPayment, generateEsewaPaymentData, verifyKhaltiPayment, checkEsewaTransactionStatus, getPaymentGatewayConfig, gatewayEnvironment } from './paymentGatewayService.js';
import { accountForNewPayment, credentialsForAccount } from './hotelGatewayAccounts.js';
import { pickFreeRoom } from './roomAssignment.js';
import { createLogger } from '../utils/logger.js';
import { claimVerification, lookupWithLimit, markReview, nextCheck, owned, reviewAfter, reviewClaim, unconfirmed, unresolved } from './walletVerification.js';

const logger = createLogger('WalletPaymentService');
const same = (a, b) => String(a) === String(b);
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const environment = gateway => gatewayEnvironment(gateway) || 'production';
// Who received the money for an attempt. Attempts made before hotels had their
// own accounts went to StayHaven's merchant account.
export const collectorOf = attempt => attempt?.collector || (attempt?.gatewayAccount ? 'hotel' : 'stayhaven');
// Keys for an attempt: the hotel's own account it started with, else StayHaven's.
async function attemptCredentials(attempt) {
  if (!attempt.gatewayAccount && collectorOf(attempt) === 'stayhaven') return undefined;
  try { return await credentialsForAccount(attempt.gatewayAccount, attempt); }
  catch {
    logger.error('Hotel payment account keys unavailable', { attemptId: String(attempt._id) });
    throw new AppError('This hotel\'s payment account cannot be reached right now. Try again later or choose another way to pay.', 503);
  }
}
function walletCustomer({ name, email, phone } = {}) {
  const info = {};
  if (typeof name === 'string' && name.trim()) info.name = name.trim().slice(0, 254);
  if (typeof email === 'string' && email.trim()) info.email = email.trim().slice(0, 254);
  if (typeof phone === 'string' && phone.trim()) info.phone = phone.trim().slice(0, 254);
  return Object.keys(info).length ? info : undefined;
}
export const isWallet = method => ['esewa', 'khalti'].includes(method);
export function objectId(value) {
  if (typeof value !== 'string' || !/^[a-f\d]{24}$/i.test(value)) throw new AppError('Invalid payment resource identifier', 400);
  return value;
}
function walletOnly(gateway) {
  if (!isWallet(gateway)) throw new AppError('Unsupported wallet', 400);
}
function enabled(gateway) {
  if (!isWallet(gateway)) throw new AppError('Unsupported wallet', 400);
  if (!getPaymentGatewayConfig()[gateway]?.enabled) throw new AppError(`${gateway === 'esewa' ? 'eSewa' : 'Khalti'} payments are unavailable. Please choose another method.`, 503);
}
let indexSetup;
export async function ensureWalletIndexes() {
  // Enforce uniqueness even when deployment disables Mongoose autoIndex.
  // createIndex only adds these named indexes; it never drops historical indexes/data.
  if (!indexSetup) indexSetup = (async () => {
    await Attempt.createIndexes();
    await PaymentTransaction.collection.createIndex({ paymentAttempt: 1 }, {
      unique: true, partialFilterExpression: { paymentAttempt: { $type: 'objectId' } },
    });
  })().catch(error => { indexSetup = undefined; throw error; });
  return indexSetup;
}
function key(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,100}$/.test(value)) throw new AppError('A valid Idempotency-Key is required', 400);
  return value;
}
async function existingRequest(user, idempotencyKey, requestHash) {
  const existing = await Attempt.findOne({ user: user._id, idempotencyKey }).select('+checkout');
  if (existing && existing.requestHash !== requestHash) throw new AppError('This checkout key was already used for different payment details', 409);
  return existing;
}
function attemptData({ user, gateway, targetType, targetId, hotel, company, amountPaisa, idempotencyKey, requestHash, account }) {
  return {
    user: user._id, hotel, company, gateway, environment: account?.environment || environment(gateway), targetType, targetId,
    collector: 'hotel', gatewayAccount: account?._id,
    amountPaisa, idempotencyKey, requestHash, merchantReference: crypto.randomUUID(),
    activeTarget: `${targetType}:${targetId}`, expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  };
}
async function transaction(work) {
  const session = await mongoose.startSession();
  try { return await session.withTransaction(() => work(session)); }
  finally { await session.endSession(); }
}

// A guest's own unpaid Khalti / eSewa booking for the same room and dates.
// It holds the room for up to an hour so nobody else takes it while they pay,
// but it must not lock out the guest themselves when they give up on that
// checkout (eSewa down, tab closed) and try again.
// Matched on the whole hotel, not one room: the server may give the new
// booking a different room than the one the abandoned checkout was holding.
export const ownWalletHoldFilter = ({ userId, hotelId, start, end, now = new Date() }) => ({
  user: userId, hotel: hotelId, status: 'Pending', paymentStatus: 'unpaid',
  paymentMethod: { $in: ['khalti', 'esewa'] },
  checkIn: { $lt: end }, checkOut: { $gt: start }, paymentHoldExpiresAt: { $gt: now },
});

// Frees those holds before a new checkout. Each one is checked with Khalti /
// eSewa first, so a payment that actually went through is never thrown away.
// The old payment attempt itself stays open: if the guest still finishes it
// later, it lands on a cancelled booking and is flagged for review (refund)
// instead of being lost.
export const OWN_HOLD_GRACE_MS = 2 * 60 * 1000;

export async function releaseOwnWalletHolds({ userId, hotelId, start, end } = {}) {
  if (!userId || !mongoose.isValidObjectId(String(hotelId)) || !(start instanceof Date) || !(end instanceof Date) ||
      !Number.isFinite(+start) || !Number.isFinite(+end)) return 0;
  const holds = await Booking.find(ownWalletHoldFilter({ userId, hotelId, start, end })).select('_id createdAt').lean();
  // A checkout started moments ago is more likely a second tab or a double
  // click than one given up on, so it is left alone for a couple of minutes.
  const settled = holds.filter((hold) => !hold.createdAt || Date.now() - new Date(hold.createdAt) >= OWN_HOLD_GRACE_MS);
  if (holds.length && !settled.length) {
    throw Object.assign(new AppError('You started paying for a room here a moment ago. Finish that payment, or try again in 2 minutes.', 409), { code: 'OWN_CHECKOUT_OPEN' });
  }
  let released = 0;
  for (const hold of settled) {
    if (await Attempt.exists({ targetType: 'booking', targetId: hold._id, status: 'review' })) {
      throw new AppError('Your earlier payment needs review before another checkout.', 409);
    }
    const attempt = await Attempt.findOne({ targetType: 'booking', targetId: hold._id, status: { $in: unresolved } });
    if (attempt?.providerReference) {
      let checked;
      try { checked = await reconcilePayment(String(attempt._id)); } catch {
        throw new AppError('Your earlier payment for this room is still being checked. Try again in a few minutes, or look in My bookings before paying again.', 409);
      }
      if (['succeeded', 'review'].includes(checked.status)) {
        throw new AppError('You already paid for a room at this hotel for these dates. Find it in My bookings.', 409);
      }
    } else if (attempt?.initiationStartedAt) {
      throw new AppError('Your earlier payment is still being checked.', 409);
    } else if (attempt) {
      // Never reached Khalti / eSewa, so no money can be in flight.
      const releasedAttempt = await Attempt.updateOne({ _id: attempt._id, status: { $in: unresolved }, initiationStartedAt: null, providerReference: { $exists: false } },
        { $set: { status: 'failed', reviewReason: 'replaced_by_new_checkout' }, $unset: { activeTarget: 1 } });
      if (!releasedAttempt.modifiedCount) throw new AppError('Your earlier payment is still being checked.', 409);
    }
    const result = await Booking.updateOne({ _id: hold._id, status: 'Pending', paymentStatus: 'unpaid' },
      { $set: { status: 'Cancelled', cancellationReason: 'Guest started a new checkout', cancelledAt: new Date() } });
    released += result.modifiedCount || 0;
  }
  return released;
}

// eSewa refuses a payment form it has already received ("Duplicate
// transaction UUID"), so an eSewa checkout cannot be reopened the way a Khalti
// one can. Trying again first asks eSewa about the earlier one: if it was
// paid, that result is shown. Otherwise it is set aside and a new eSewa
// checkout is opened for the SAME booking or bill (same room, same price). A
// set-aside payment is still watched: if the guest finishes it after all, it
// confirms the booking, or is flagged for a refund if the new one paid too.
async function reopenable(attempt) {
  if (!attempt || attempt.gateway !== 'esewa' || !attempt.providerReference || !unresolved.includes(attempt.status)) return attempt;
  let checked;
  try { checked = await reconcilePayment(String(attempt._id)); } catch {
    throw new AppError('Your earlier eSewa payment is still being checked. Try again in a few minutes.', 409);
  }
  if (!unresolved.includes(checked.status)) return checked;
  const fresh = await transaction(async session => {
    const setAside = await Attempt.findOneAndUpdate(
      { _id: attempt._id, idempotencyKey: attempt.idempotencyKey, status: { $in: unresolved } },
      { $set: { idempotencyKey: `${attempt.idempotencyKey}:set-aside:${attempt._id}` }, $unset: { activeTarget: 1 } },
      { new: true, session },
    );
    if (!setAside) return null;
    const holdUntil = new Date(Date.now() + 60 * 60 * 1000);
    if (attempt.targetType === 'booking') {
      // Only a booking still waiting for this payment gets a new checkout.
      const kept = await Booking.updateOne({ _id: attempt.targetId, status: 'Pending', paymentStatus: 'unpaid' }, { $set: { paymentHoldExpiresAt: holdUntil } }, { session });
      if (!kept.matchedCount) return null;
    }
    const [created] = await Attempt.create([{
      user: attempt.user, hotel: attempt.hotel, company: attempt.company, gateway: attempt.gateway, environment: attempt.environment,
      targetType: attempt.targetType, targetId: attempt.targetId, collector: attempt.collector, gatewayAccount: attempt.gatewayAccount,
      amountPaisa: attempt.amountPaisa, idempotencyKey: attempt.idempotencyKey, requestHash: attempt.requestHash,
      merchantReference: crypto.randomUUID(), activeTarget: `${attempt.targetType}:${attempt.targetId}`, expiresAt: holdUntil,
    }], { session });
    return created;
  });
  return fresh;
}

// Books with `reserve`. Only if the hotel has no room left for those dates is
// the guest's own unpaid Khalti / eSewa hold released and the booking tried
// once more. Releasing it only then keeps a guest's second room (a group
// booking paid in two checkouts) safe whenever another room is free.
export async function withOwnHoldsReleased(scope, reserve) {
  try {
    return await reserve();
  } catch (error) {
    if (!['NO_ROOMS_FREE', 'ROOM_PRICE_CHANGED'].includes(error?.code)) throw error;
    if (!(await releaseOwnWalletHolds(scope))) throw error;
    return reserve();
  }
}

export async function createWalletBooking({ user, body, idempotencyKey }) {
  const gateway = body.paymentMethod;
  walletOnly(gateway);
  key(idempotencyKey);
  await ensureWalletIndexes();
  objectId(body.hotelId); objectId(body.roomId);
  const start = new Date(body.checkIn); const end = new Date(body.checkOut);
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  if (!Number.isFinite(+start) || !Number.isFinite(+end) || start < today || end <= start) throw new AppError('Invalid check-in/check-out dates', 400);
  const nights = stayNights(start, end);
  if (nights > 365) throw new AppError('Booking duration exceeds 365 nights', 400);
  const adults = body.guests?.adults ?? 2; const children = body.guests?.children ?? 0;
  if (!Number.isInteger(adults) || adults < 1 || adults > 10 || !Number.isInteger(children) || children < 0 || children > 8) throw new AppError('Invalid guest count', 400);
  const name = body.guestName || user.fullname || user.username;
  const email = body.guestEmail || user.email;
  const phone = body.guestPhone || user.phone || user.contact || user.phoneNumber || '';
  if (typeof name !== 'string' || name.trim().length < 2 || name.length > 100 || typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof phone !== 'string' || phone.length > 25) throw new AppError('Valid guest contact details are required', 400);
  if (body.specialRequests !== undefined && (typeof body.specialRequests !== 'string' || body.specialRequests.length > 500)) throw new AppError('Invalid special requests', 400);
  const details = { hotelId: body.hotelId, roomId: body.roomId, checkIn: start.toISOString(), checkOut: end.toISOString(), adults, children, name, email, phone, gateway, specialRequests: body.specialRequests || '' };
  const requestHash = hash(details);
  let attempt = await reopenable(await existingRequest(user, idempotencyKey, requestHash));
  if (!attempt) {
    // The money goes to the hotel's own Khalti / eSewa account.
    const { account } = await accountForNewPayment(body.hotelId, gateway);
    const taxRate = await getBookingTaxRate();
    const reserve = () => transaction(async session => {
      const hotel = await Hotel.findById(body.hotelId).session(session);
      if (!hotel || hotel.status !== 'approved' || hotel.isActive === false || !hotel.company) throw new AppError('Hotel is unavailable for booking', 409);
      const shown = await Room.findOne({ _id: body.roomId, hotel: hotel._id }).select('_id price maxGuests status').session(session).lean();
      if (!shown) throw new AppError('Room is unavailable', 409);
      if (adults + children > shown.maxGuests) throw new AppError('Guest count exceeds room capacity', 400);
      // The server picks the room: the one shown if still free, else another
      // free room at the same price or less (locked, so never double-booked).
      const room = await pickFreeRoom({ hotelId: hotel._id, preferredRoomId: shown._id, start, end, guestCount: adults + children, maxPrice: Number(shown.price), company: hotel.company, session });
      const memberDiscount = await getMemberDiscount(user._id, { session });
      const priceBreakdown = bookingQuote(room.price, nights, taxRate, memberDiscount?.percent || 0);
      const [booking] = await Booking.create([{
        bookingId: `BK-${crypto.randomUUID()}`, confirmationCode: `SH-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
        user: user._id, hotel: hotel._id, company: hotel.company, room: room._id,
        guestInfo: { name: name.trim(), email, phone }, checkIn: start, checkOut: end,
        guests: { adults, children }, totalAmount: priceBreakdown.totalPaisa / 100, priceBreakdown,
        currency: 'NPR', paymentMethod: gateway, specialRequests: details.specialRequests,
        paymentHoldExpiresAt: new Date(Date.now() + 60 * 60 * 1000),
      }], { session });
      const [record] = await Attempt.create([attemptData({ user, gateway, targetType: 'booking', targetId: booking._id, hotel: hotel._id, company: hotel.company, amountPaisa: priceBreakdown.totalPaisa, idempotencyKey, requestHash, account })], { session });
      return record;
    });
    try {
      attempt = await withOwnHoldsReleased({ userId: user._id, hotelId: body.hotelId, start, end }, reserve);
    } catch (error) {
      // Concurrent submissions may observe a room conflict after the first committed.
      attempt = await existingRequest(user, idempotencyKey, requestHash);
      if (!attempt) throw error;
    }
  }
  return initiateAttempt(attempt, walletCustomer({ name, email, phone }));
}

export async function initiateWalletTarget({ user, targetId, gateway, idempotencyKey }) {
  walletOnly(gateway); key(idempotencyKey); objectId(targetId);
  await ensureWalletIndexes();
  const requestHash = hash({ targetId, gateway });
  let attempt = await reopenable(await existingRequest(user, idempotencyKey, requestHash));
  if (!attempt) {
    try {
      attempt = await transaction(async session => {
        let targetType = 'order';
        let target = await Order.findOneAndUpdate({ _id: targetId, customerId: user._id }, { $inc: { paymentLockVersion: 1 } }, { new: true, session });
        if (!target) {
          targetType = 'invoice';
          const bookings = await Booking.find({ user: user._id }).select('_id').session(session);
          target = await Invoice.findOneAndUpdate({ _id: targetId, booking: { $in: bookings.map(b => b._id) } }, { $inc: { paymentLockVersion: 1 } }, { new: true, session });
        }
        let tabBalance = null;
        if (!target) {
          // A room-service bill of one of the guest's stays.
          targetType = 'tab';
          target = await findGuestRoomTab(user._id, targetId, session);
          if (target) {
            if (target.status !== 'open') throw new AppError('This room-service bill is already settled', 409);
            tabBalance = (await liveTotals(target, session)).totals.balance;
            if (!(tabBalance > 0)) throw new AppError('Nothing is due on this room-service bill', 409);
            if (await PaymentTransaction.exists({ diningSession: target._id, method: 'bank-transfer', status: 'pending' }).session(session)) {
              throw new AppError('A bank transfer for this bill is waiting for the hotel to verify it. Pay again only if the hotel rejects it.', 409);
            }
          }
        }
        if (!target) throw new AppError('Order/invoice not found', 404);
        if (targetType === 'order' && target.session) throw new AppError('This order is on your room-service bill. Pay the bill from Billing instead.', 409);
        if (target.paymentStatus === 'paid' || ['paid', 'cancelled', 'refunded'].includes(target.status)) throw new AppError('This item cannot accept another payment', 409);
        if (targetType === 'invoice' && await PaymentTransaction.exists({ invoice: target._id, method: 'bank-transfer', status: 'pending' }).session(session)) {
          throw new AppError('A bank transfer for this invoice is waiting for the hotel to verify it. Pay again only if the hotel rejects it.', 409);
        }
        const amountPaisa = toPaisa(targetType === 'order' ? target.totalPrice : targetType === 'tab' ? tabBalance.toFixed(2) : target.balance);
        const hotel = await Hotel.findById(target.hotel).select('company').session(session);
        if (!hotel?.company) throw new AppError('Hotel account is unavailable', 409);
        if (targetType === 'invoice' && !same(target.company, hotel.company)) throw new AppError('Invoice account is inconsistent', 409);
        const { account } = await accountForNewPayment(target.hotel, gateway);
        const [record] = await Attempt.create([attemptData({ user, gateway, targetType, targetId: target._id, hotel: target.hotel, company: hotel.company, amountPaisa, idempotencyKey, requestHash, account })], { session });
        return record;
      });
    } catch (error) {
      attempt = await existingRequest(user, idempotencyKey, requestHash);
      if (!attempt) {
        if (error.code === 11000) throw new AppError('A payment is already in progress for this item. Check its status before retrying.', 409);
        throw error;
      }
    }
  }
  return initiateAttempt(attempt, walletCustomer({
    name: user.fullname || user.username,
    email: user.email,
    phone: user.phone || user.contact || user.phoneNumber || '',
  }));
}

// A guest buys (or renews) a StayHaven membership with eSewa or Khalti. The
// money goes to StayHaven, so the attempt has no hotel or company.
export async function initiateMembershipWallet({ user, tierId, gateway, idempotencyKey }) {
  enabled(gateway); key(idempotencyKey); objectId(tierId);
  await ensureWalletIndexes();
  await MembershipPurchase.createIndexes();
  const requestHash = hash({ membership: tierId, gateway });
  let attempt = await existingRequest(user, idempotencyKey, requestHash);
  if (!attempt) {
    try {
      attempt = await transaction(async session => {
        const tier = await findPurchasableTier(tierId, session);
        const purchase = await openPurchase({ user, tier, method: gateway, session });
        const [record] = await Attempt.create([{
          user: user._id, gateway, environment: environment(gateway), targetType: 'membership', targetId: purchase._id, collector: 'stayhaven',
          amountPaisa: purchase.pricePaisa, idempotencyKey, requestHash, merchantReference: crypto.randomUUID(),
          activeTarget: `membership:${purchase._id}`, expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        }], { session });
        await MembershipPurchase.updateOne({ _id: purchase._id }, { $set: { paymentAttempt: record._id } }, { session });
        return record;
      });
    } catch (error) {
      attempt = await existingRequest(user, idempotencyKey, requestHash);
      if (!attempt) {
        if (error.code === 11000) throw new AppError('A membership payment is already in progress. Check its status before retrying.', 409);
        throw error;
      }
    }
  }
  return initiateAttempt(attempt, walletCustomer({
    name: user.fullname || user.username, email: user.email,
    phone: user.phone || user.contact || user.phoneNumber || '',
  }));
}

async function checkoutResult(attempt) {
  const booking = attempt.targetType === 'booking' ? await Booking.findById(attempt.targetId).select('bookingId confirmationCode') : null;
  return { success: true, paymentAttemptId: String(attempt._id), status: attempt.status, ...(booking ? { booking } : {}),
    ...(unresolved.includes(attempt.status) && attempt.expiresAt > new Date() && attempt.checkout ? attempt.checkout : { requiresRedirect: false, requiresStatusCheck: true }),
  };
}
async function initiateAttempt(attempt, customer) {
  if (attempt.checkout || !unresolved.includes(attempt.status)) return checkoutResult(attempt);
  // Open the hotel's keys first: if they can't be read, nothing reaches the gateway.
  const credentials = await attemptCredentials(attempt);
  // A crashed/timed-out initiate may already exist at the provider. Never repeat it blindly.
  const claimed = await Attempt.findOneAndUpdate({ _id: attempt._id, status: { $in: unresolved }, initiationStartedAt: { $exists: false } }, { $set: { initiationStartedAt: new Date() } }, { new: true });
  if (!claimed) return checkoutResult(await Attempt.findById(attempt._id).select('+checkout'));
  try {
    let checkout; let providerReference; let merchantProductCode; let expiresAt = claimed.expiresAt;
    if (claimed.gateway === 'khalti') {
      const data = await initiateKhaltiPayment({ amount: claimed.amountPaisa / 100, orderId: claimed.merchantReference, orderName: `StayHaven ${claimed.targetType}`, customer, credentials });
      providerReference = data.pidx;
      if (data.expiresAt && Number.isFinite(+new Date(data.expiresAt))) expiresAt = new Date(data.expiresAt);
      checkout = { requiresRedirect: true, redirectType: 'url', paymentUrl: data.paymentUrl, expiresAt };
    } else {
      const data = generateEsewaPaymentData({ amount: claimed.amountPaisa / 100, orderId: claimed.merchantReference, credentials });
      providerReference = data.transactionUuid;
      merchantProductCode = data.formData.product_code;
      checkout = { requiresRedirect: true, redirectType: 'form-post', formUrl: data.formUrl, formData: data.formData };
    }
    const result = await transaction(async session => {
      const updated = await Attempt.findOneAndUpdate({ _id: claimed._id, status: { $in: unresolved } }, { $unset: { verificationClaimId: 1 }, $set: { checkout, providerReference, merchantProductCode, expiresAt, status: 'pending', nextCheckAt: new Date(Date.now() + 60000) } }, { new: true, session }).select('+checkout');
      if (claimed.targetType === 'booking') await Booking.updateOne({ _id: claimed.targetId }, { $set: { paymentReference: providerReference, paymentHoldExpiresAt: expiresAt } }, { session });
      return updated;
    });
    return checkoutResult(result);
  } catch (error) {
    if (error.definitive === true) {
      await transaction(async session => {
        await Attempt.updateOne({ _id: claimed._id, status: { $in: unresolved } }, { $set: { status: 'failed', reviewReason: 'gateway_rejected_initiation' }, $unset: { activeTarget: 1 } }, { session });
        if (claimed.targetType === 'booking') await Booking.updateOne({ _id: claimed.targetId, status: 'Pending', paymentStatus: 'unpaid' }, { $set: { status: 'Cancelled', cancellationReason: 'Gateway rejected payment initiation', cancelledAt: new Date() } }, { session });
        if (claimed.targetType === 'membership') await closePurchase(claimed.targetId, 'failed', { session, reason: 'Gateway rejected payment initiation' });
      });
      return { success: true, paymentAttemptId: String(claimed._id), requiresStatusCheck: true, status: 'failed', message: 'The payment provider rejected checkout. No payment was confirmed.' };
    }
    // No false "failed" if the request reached the wallet but its response was lost.
    logger.warn('Wallet payment initiation unconfirmed', {
      attemptId: String(claimed._id), gateway: claimed.gateway, targetType: claimed.targetType,
    });
    await Attempt.updateOne({ _id: claimed._id, status: { $in: unresolved } }, { $unset: { verificationClaimId: 1 }, $set: { status: 'pending', reviewReason: 'initiation_unconfirmed', nextCheckAt: new Date(Date.now() + 60000) } });
    return { success: true, paymentAttemptId: String(claimed._id), requiresStatusCheck: true, status: 'pending', message: 'Payment initiation could not be confirmed. Check payment status before trying again.' };
  }
}

export async function getOwnedAttempt(attemptId, userId) {
  objectId(attemptId);
  const attempt = await Attempt.findOne({ _id: attemptId, user: userId });
  if (!attempt) throw new AppError('Payment not found', 404);
  return attempt;
}
export function publicAttempt(attempt) {
  return { id: String(attempt._id), status: attempt.status, gateway: attempt.gateway, targetType: attempt.targetType, targetId: String(attempt.targetId), amount: attempt.amountPaisa / 100, currency: attempt.currency, expiresAt: attempt.expiresAt };
}

export async function reconcilePayment(attemptId) {
  objectId(String(attemptId));
  const claimed = await claimVerification({ id: attemptId });
  if (claimed) return verifyClaim(claimed);
  const current = await Attempt.findById(attemptId);
  if (!current) throw new AppError('Payment not found', 404);
  // Reopening checkout requires an actual lookup, never treat contention as unpaid.
  if (unresolved.includes(current.status)) throw new AppError('Payment verification in progress', 409);
  return current;
}

export async function verifyClaim(attempt) {
  const { _id: id, verificationClaimId: token } = attempt;
  let failure;
  try {
    if (environment(attempt.gateway) !== attempt.environment) throw new AppError('Payment environment changed', 409);
    if (attempt.providerReference) {
      const credentials = await attemptCredentials(attempt);
      const verified = await lookupWithLimit(attempt, () => attempt.gateway === 'khalti'
        ? verifyKhaltiPayment(attempt.providerReference, {}, credentials)
        : checkEsewaTransactionStatus(attempt.providerReference, attempt.amountPaisa / 100, {}, credentials));
      return await finalizeVerifiedPayment(id, verified, token);
    }
    if (!attempt.initiationStartedAt && attempt.expiresAt < new Date()) {
      return await Attempt.findOneAndUpdate({ ...owned(id, token), initiationStartedAt: null, providerReference: null },
        { $set: { status: 'expired' }, $unset: { verificationClaimId: 1, activeTarget: 1, nextCheckAt: 1 } },
        { returnDocument: 'after' });
    }
  } catch (error) {
    failure = error;
  }
  if (failure?.code === 'GATEWAY_MISMATCH' || Date.now() - attempt.createdAt >= reviewAfter) {
    const reason = failure?.code === 'GATEWAY_MISMATCH' ? 'gateway_identity_or_amount_mismatch' : unconfirmed;
    const reviewed = await reviewClaim(id, token, reason);
    if (!reviewed) throw new AppError('Verification claim lost', 409);
    return reviewed;
  }
  const due = failure?.busy ? new Date(Date.now() + 1000) : nextCheck(attempt);
  const retry = Math.min(+attempt.createdAt + reviewAfter, Math.max(+due, Date.now() + (failure?.retryAfterMs || 0)));
  const result = await Attempt.findOneAndUpdate(owned(id, token), {
    $unset: { verificationClaimId: 1 },
    $set: { nextCheckAt: new Date(retry), lastCheckedAt: new Date() },
    ...(!failure?.busy && { $inc: { checkCount: 1 } }),
  }, { returnDocument: 'after' });
  if (failure) throw failure;
  return result || Attempt.findById(id);
}

// Only server-to-server lookup results may reach this function, never request bodies.
async function finalizeVerifiedPaymentInTransaction(attemptId, verification, claimId) {
  return transaction(async session => {
    const attempt = await Attempt.findById(attemptId).session(session);
    if (!attempt) throw new AppError('Payment not found', 404);
    if (!unresolved.includes(attempt.status)) return attempt;
    if (attempt.verificationClaimId !== claimId || (claimId && attempt.nextCheckAt <= new Date())) {
      throw new AppError('Verification claim lost', 409);
    }
    // Saving this same row inside the transaction fences a concurrent takeover.
    attempt.verificationClaimId = undefined;
    attempt.nextCheckAt = undefined;
    const complete = attempt.gateway === 'khalti' ? verification.status === 'Completed' : verification.status === 'COMPLETE';
    const terminal = { 'User canceled': 'cancelled', CANCELED: 'cancelled', Expired: 'expired', Refunded: 'refunded', FULL_REFUND: 'refunded' };
    const providerId = attempt.gateway === 'khalti' ? verification.pidx : verification.transactionUuid;
    const providerTransactionId = attempt.gateway === 'khalti' ? verification.transactionId : verification.refId;
    attempt.lastCheckedAt = new Date();
    const retryAt = nextCheck(attempt);
    attempt.checkCount += 1;
    if (!providerId || !same(providerId, attempt.providerReference) || toPaisa(verification.totalAmount) !== attempt.amountPaisa ||
        attempt.currency !== 'NPR' || (verification.currency !== undefined && verification.currency !== attempt.currency) ||
        (verification.merchantReference !== undefined && verification.merchantReference !== attempt.merchantReference) ||
        (attempt.gateway === 'esewa' && verification.productCode !== attempt.merchantProductCode) ||
        (complete && (!providerTransactionId || verification.refunded === true))) {
      return markReview(attempt, 'gateway_identity_or_amount_mismatch', session);
    }
    if (!complete) {
      // A replacement form could collect twice while eSewa cannot determine the outcome.
      if (verification.status === 'AMBIGUOUS') return markReview(attempt, 'gateway_ambiguous', session);
      if (['PARTIAL_REFUND', 'Partially Refunded'].includes(verification.status)) return markReview(attempt, 'partial_refund', session);
      attempt.status = terminal[verification.status] || 'pending';
      if (attempt.status === 'pending') {
        if (Date.now() - attempt.createdAt >= reviewAfter) return markReview(attempt, unconfirmed, session);
        attempt.nextCheckAt = retryAt;
      } else {
        attempt.activeTarget = undefined;
        if (attempt.targetType === 'booking') await Booking.updateOne({ _id: attempt.targetId, status: 'Pending', paymentStatus: 'unpaid' }, { $set: { status: 'Cancelled', cancellationReason: `Wallet payment ${attempt.status}`, cancelledAt: new Date() } }, { session });
        if (attempt.targetType === 'membership') await closePurchase(attempt.targetId, attempt.status === 'cancelled' ? 'cancelled' : 'failed', { session, reason: `Wallet payment ${attempt.status}` });
      }
      await attempt.save({ session });
      return attempt;
    }
    if (attempt.targetType === 'tab') return finalizeTabAttempt(attempt, providerTransactionId, session);
    if (attempt.targetType === 'membership') return finalizeMembershipAttempt(attempt, providerTransactionId, session);
    const model = { booking: Booking, order: Order, invoice: Invoice }[attempt.targetType];
    const target = await model.findOneAndUpdate({ _id: attempt.targetId }, { $inc: { paymentLockVersion: 1 } }, { new: true, session });
    if (!target || !same(target.hotel, attempt.hotel)) throw new AppError('Payment target is unavailable', 409);
    const expected = toPaisa(attempt.targetType === 'booking' ? target.totalAmount : attempt.targetType === 'order' ? target.totalPrice : target.balance, true);
    let reason = expected !== attempt.amountPaisa ? 'target_balance_changed' : null;
    if (['Cancelled', 'cancelled', 'refunded', 'Checked-Out', 'No-Show'].includes(target.status) || target.paymentStatus === 'paid' || target.status === 'paid') reason = 'target_no_longer_payable';
    if (attempt.targetType === 'booking' && !reason) {
      // Paid after the hold ran out and someone else took the room meanwhile:
      // move the booking to another free room at the price paid, instead of
      // refunding. Only when no room is free does it go to review.
      const nights = target.durationNights || stayNights(target.checkIn, target.checkOut);
      const quote = target.priceBreakdown || {};
      const paidNightly = (quote.listPricePaisa || quote.subtotalPaisa || 0) / nights / 100;
      try {
        const room = await pickFreeRoom({
          hotelId: target.hotel, preferredRoomId: target.room, start: target.checkIn, end: target.checkOut,
          guestCount: (target.guests?.adults || 1) + (target.guests?.children || 0), maxPrice: paidNightly,
          company: target.company, exclude: target._id, session,
        });
        if (!same(room._id, target.room)) target.room = room._id;
      } catch (error) {
        if (!['NO_ROOMS_FREE', 'ROOM_PRICE_CHANGED'].includes(error.code)) throw error;
        reason = 'room_unavailable_after_payment';
      }
    }
    attempt.providerTransactionId = String(providerTransactionId);
    attempt.verifiedAt = new Date();
    attempt.status = reason ? 'review' : 'succeeded';
    attempt.reviewReason = reason || undefined;
    // Review attempts keep their target lock until merchant resolution.
    if (!reason) attempt.activeTarget = undefined;
    let invoice = attempt.targetType === 'invoice' ? target : null;
    if (!reason && attempt.targetType === 'booking') {
      // A returning guest keeps one record per hotel, so their stays and spend add up.
      if (!target.guest) await ensureBookingGuest(target, { session });
      // Attempts created here always snapshot the quote before contacting the gateway.
      const quote = target.priceBreakdown;
      if (!quote || quote.totalPaisa !== attempt.amountPaisa) throw new AppError('Stored booking quote is unavailable', 409);
      invoice = await Invoice.findOne({ booking: target._id }).session(session);
      if (invoice) throw new AppError('Booking already has an invoice; merchant reconciliation is required', 409);
      [invoice] = await Invoice.create([{
        invoiceId: `INV-${crypto.randomUUID()}`, hotel: target.hotel, company: target.company, booking: target._id, guest: target.guest,
        bookingRef: target.bookingId, guestName: target.guestInfo.name, checkIn: target.checkIn, checkOut: target.checkOut, nights: target.durationNights,
        charges: { room: quote.subtotalPaisa / 100, discount: (quote.discountPaisa || 0) / 100, tax: quote.taxPaisa / 100, taxRate: quote.taxRate, extras: 0, total: attempt.amountPaisa / 100 },
        paid: attempt.amountPaisa / 100, balance: 0, status: 'paid', paidAt: new Date(), paymentMethod: 'Online Payment',
      }], { session });
      target.status = 'Confirmed';
    }
    if (!reason) {
      if (attempt.targetType === 'invoice') {
        const paid = (toPaisa(target.paid || 0, true) + attempt.amountPaisa) / 100;
        // Some legacy invoices predate the required Guest reference. A document
        // save would revalidate that unrelated historical field and roll back an
        // otherwise verified payment. The guarded atomic update changes payment
        // fields only and remains inside this transaction.
        await Invoice.updateOne(
          { _id: target._id },
          { $set: { paid, balance: 0, status: 'paid', paymentMethod: 'Online Payment', paidAt: new Date() } },
          { session },
        );
        target.paid = paid; target.balance = 0; target.status = 'paid'; target.paymentMethod = 'Online Payment';
      } else {
        target.paymentStatus = 'paid'; target.paymentMethod = attempt.gateway;
        if (attempt.targetType === 'booking') target.paymentCollector = collectorOf(attempt);
        target.paymentReference = attempt.providerReference; target.paidAmount = attempt.amountPaisa / 100;
        target.paidAt = new Date();
        await target.save({ session });
      }
    }
    await PaymentTransaction.create([{
      transactionId: `TXN-${crypto.randomUUID()}`, paymentAttempt: attempt._id,
      hotel: attempt.hotel, company: attempt.company,
      ...(attempt.targetType === 'booking' ? { booking: target._id } : attempt.targetType === 'order' ? { order: target._id } : { booking: target.booking }),
      ...(invoice ? { invoice: invoice._id } : {}), guest: target.guest,
      type: 'capture', amount: attempt.amountPaisa / 100, currency: 'NPR', method: attempt.gateway, collectedBy: collectorOf(attempt),
      reference: attempt.providerReference, status: reason ? 'disputed' : 'captured', processedBy: attempt.user,
      notes: reason ? `Verified charge requires merchant review: ${reason}` : 'Gateway lookup verified',
    }], { session });
    await ActivityLog.create([{
      hotel: attempt.hotel, company: attempt.company, entityType: 'payment', entityId: String(attempt._id),
      action: reason ? 'payment-review-required' : 'payment-verified',
      description: `${attempt.gateway} payment ${reason ? 'requires review' : 'verified'}: NPR ${attempt.amountPaisa / 100}`,
      actor: attempt.user,
    }], { session });
    attempt.notificationPending = true;
    await attempt.save({ session });
    return attempt;
  });
}

// A verified wallet charge for a membership: the plan starts now, or the
// purchase is held for a person to review (never silently dropped).
async function finalizeMembershipAttempt(attempt, providerTransactionId, session) {
  const purchase = await MembershipPurchase.findById(attempt.targetId).session(session);
  if (!purchase || !same(purchase.user, attempt.user)) throw new AppError('Payment target is unavailable', 409);
  let reason = purchase.pricePaisa !== attempt.amountPaisa ? 'target_balance_changed' : null;
  if (!reason) {
    const out = await activatePurchase(purchase._id, { session, reference: attempt.providerReference });
    if (!out.ok) reason = out.reason;
  }
  if (reason) {
    await MembershipPurchase.updateOne({ _id: purchase._id, status: { $in: ['pending_payment', 'awaiting_verification'] } },
      { $set: { status: 'review', reviewReason: reason, paymentReference: attempt.providerReference } }, { session });
  }
  attempt.providerTransactionId = String(providerTransactionId);
  attempt.verifiedAt = new Date();
  attempt.status = reason ? 'review' : 'succeeded';
  attempt.reviewReason = reason || undefined;
  if (!reason) attempt.activeTarget = undefined;
  attempt.notificationPending = true;
  await attempt.save({ session });
  return attempt;
}

// A verified wallet charge for a room-service bill: becomes one payment on the
// bill (or a review item if the bill closed or now owes less than was paid).
async function finalizeTabAttempt(attempt, providerTransactionId, session) {
  const tab = await DiningSession.findById(attempt.targetId).session(session);
  if (!tab || !same(tab.hotel, attempt.hotel)) throw new AppError('Payment target is unavailable', 409);
  let reason = tab.status !== 'open' ? 'target_no_longer_payable' : null;
  if (!reason) {
    const { totals } = await liveTotals(tab, session);
    if (toPaisa(Math.max(0, totals.balance).toFixed(2), true) < attempt.amountPaisa) reason = 'target_balance_changed';
  }
  const ledgerId = new mongoose.Types.ObjectId();
  if (!reason) {
    await applyTabPaymentInTransaction({
      tabId: tab._id, hotelId: attempt.hotel, method: attempt.gateway, amount: attempt.amountPaisa / 100,
      reference: attempt.providerReference, idempotencyKey: `wallet:${attempt._id}`, transactionId: ledgerId,
      receivedBy: attempt.user, receivedByName: `Guest (${attempt.gateway === 'khalti' ? 'Khalti' : 'eSewa'})`, dbSession: session,
    });
  }
  attempt.providerTransactionId = String(providerTransactionId);
  attempt.verifiedAt = new Date();
  attempt.status = reason ? 'review' : 'succeeded';
  attempt.reviewReason = reason || undefined;
  if (!reason) attempt.activeTarget = undefined;
  await PaymentTransaction.create([{
    _id: ledgerId, transactionId: `TXN-${crypto.randomUUID()}`, paymentAttempt: attempt._id,
    hotel: attempt.hotel, company: attempt.company, diningSession: tab._id,
    type: 'capture', amount: attempt.amountPaisa / 100, currency: 'NPR', method: attempt.gateway, collectedBy: collectorOf(attempt),
    reference: attempt.providerReference, status: reason ? 'disputed' : 'captured', processedBy: attempt.user,
    notes: reason ? `Verified room-service payment requires merchant review: ${reason}` : 'Room-service bill paid online (gateway lookup verified)',
  }], { session });
  await ActivityLog.create([{
    hotel: attempt.hotel, company: attempt.company, entityType: 'payment', entityId: String(attempt._id),
    action: reason ? 'payment-review-required' : 'payment-verified',
    description: `${attempt.gateway} room-service payment ${reason ? 'requires review' : 'verified'}: NPR ${attempt.amountPaisa / 100}`,
    actor: attempt.user,
  }], { session });
  attempt.notificationPending = true;
  await attempt.save({ session });
  return attempt;
}

export async function finalizeVerifiedPayment(attemptId, verification, claimId) {
  try {
    const result = await finalizeVerifiedPaymentInTransaction(attemptId, verification, claimId);
    if (result?.targetType === 'tab' && result.status === 'succeeded') {
      await settleTabAfterPayment(result.targetId, result.hotel, { fullname: 'Online payment' });
    }
    if (result?.targetType === 'membership' && result.status === 'succeeded') sendMembershipConfirmation(result.targetId);
    return result;
  } catch (error) {
    // A provider transaction may only settle one local payment. A duplicate-key
    // conflict means an external charge needs merchant reconciliation; retaining
    // it as pending would repeatedly retry an impossible capture.
    if (error?.code === 11000 && error.keyPattern?.providerTransactionId) {
      const reviewed = await reviewClaim(attemptId, claimId, 'duplicate_provider_transaction');
      if (reviewed) return reviewed;
    }
    throw error;
  }
}
