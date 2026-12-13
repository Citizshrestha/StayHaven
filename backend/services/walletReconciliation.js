import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { WalletPaymentAttempt as Attempt } from '../models/walletPaymentAttempt.schema.js';
import { MembershipPurchase } from '../models/membershipPurchase.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { createNotificationInternal, findSuperadminRecipients } from '../controllers/notificationController.js';
import { reconcilePayment } from './walletPaymentService.js';
import { expireDueMemberships, sendMembershipConfirmation } from './membershipService.js';
import { hotelBillingTick } from './hotelBillingService.js';
import { guestReminderTick } from './guestReminders.js';
import { retryPendingAudits } from '../middleware/auditLogger.js';
import { releaseExpiredHolds } from './bookingHolds.js';
import { sendBookingConfirmationEmail } from './bookingConfirmationService.js';
import { announceNewBooking, findDeskRecipients, notifyDesk, deskMoney } from './bookingAlerts.js';
import { Order } from '../models/order.schema.js';
import { Invoice } from '../models/invoice.schema.js';
import { DiningSession } from '../models/diningSession.schema.js';
import { createLogger } from '../utils/logger.js';
import { releaseOverdueStays } from './overdueStays.js';
import { emailConfigured } from '../config/nodemailer.js';

const logger = createLogger('WalletReconciliation');
const REVIEW_AFTER_MS = 48 * 3600000;
const UNCONFIRMED = 'verification_unresolved_after_48h';
const unresolved = ['initiated', 'pending'];

async function queueUnconfirmedReview(attempt) {
  // A callback can settle the payment during the lookup. Never overwrite its result
  // or release the active target while the provider outcome is unknown.
  const changed = await mongoose.connection.transaction(async session => {
    const result = await Attempt.updateOne(
      { _id: attempt._id, status: { $in: unresolved } },
      { $set: { status: 'review', reviewReason: UNCONFIRMED, notificationPending: true }, $unset: { nextCheckAt: 1 } },
      { session },
    );
    if (!result.modifiedCount) return false;
    if (attempt.targetType === 'membership') {
      await MembershipPurchase.updateOne(
        { _id: attempt.targetId, paymentAttempt: attempt._id, status: 'pending_payment' },
        { $set: { status: 'review', reviewReason: UNCONFIRMED, paymentReference: attempt.providerReference } },
        { session },
      );
    }
    return true;
  });
  if (changed) logger.warn('Wallet payment needs merchant reconciliation', { attemptId: String(attempt._id) });
}

// Durable attempts are the queue. A conditional lease also works with multiple servers.
export async function reconcileWalletBatch() {
  if (mongoose.connection.readyState !== 1) return;
  for (let i = 0; i < 20; i++) {
    const attempt = await Attempt.findOneAndUpdate({
      status: { $in: unresolved }, nextCheckAt: { $lte: new Date() },
    }, { $set: { nextCheckAt: new Date(Date.now() + 5 * 60000) } }, { new: true, sort: { nextCheckAt: 1 } });
    if (!attempt) break;
    try {
      const result = await reconcilePayment(String(attempt._id));
      if (!unresolved.includes(result.status)) continue;
    } catch {
      logger.warn('Wallet verification unavailable', { attemptId: String(attempt._id) });
    }
    // The same deadline applies to inconclusive replies and provider outages.
    if (Date.now() - attempt.createdAt.getTime() >= REVIEW_AFTER_MS) {
      await queueUnconfirmedReview(attempt);
    }
  }
  await deliverWalletNotifications();
  try { await expireDueMemberships(); } catch { logger.warn('Membership expiry sweep will retry'); }
  // Unpaid online bookings whose payment window ended give their dates back.
  try { await releaseExpiredHolds(); } catch { logger.warn('Booking hold sweep will retry'); }
}

const TARGET_WORDS = { booking: 'booking', order: 'food order', invoice: 'bill', tab: 'room service bill' };

async function notifyUnconfirmedPayment(attempt, channel) {
  const membership = attempt.targetType === 'membership';
  const hotel = membership ? null : await Hotel.findById(attempt.hotel).select('_id owner').lean();
  const recipients = membership
    ? (await findSuperadminRecipients()).map(admin => String(admin._id))
    : hotel && await findDeskRecipients(hotel);
  if (!recipients?.length) throw new Error('No staff available for wallet review');

  // Record each saved notice separately so a partial failure only retries missing recipients.
  const provider = attempt.gateway === 'khalti' ? 'Khalti' : 'eSewa';
  const results = await Promise.allSettled(recipients.map(userId => channel(`staff-review:${userId}`, async () => {
    const notice = await createNotificationInternal({
      userId, type: 'system', priority: 'high',
      title: `Unconfirmed ${provider} payment of ${deskMoney(attempt.amountPaisa / 100)}`,
      actionUrl: membership ? '/member-management' : undefined,
      message: `The ${provider} payment for this ${membership ? 'membership' : TARGET_WORDS[attempt.targetType]} is still unconfirmed after 48 hours. Check reference ${attempt.providerReference || attempt.merchantReference} with ${provider} before collecting or returning any money.`,
      payload: {
        paymentAttemptId: String(attempt._id), [`${attempt.targetType}Id`]: String(attempt.targetId),
        ...(hotel && { hotelId: String(hotel._id), view: 'billing' }),
      },
    });
    if (!notice) throw new Error('Wallet review notice was not saved');
  })));
  const failed = results.find(result => result.status === 'rejected');
  if (failed) throw failed.reason;
}

// A guest paid a bill, food order or room service tab online: the front desk
// sees it in the bell, not only as a live event they may have missed.
async function announceBillPayment(attempt) {
  let where = '';
  try {
    if (attempt.targetType === 'order') {
      const order = await Order.findById(attempt.targetId).select('orderNumber roomNumber tableNumber').lean();
      where = order ? `order #${order.orderNumber}${order.roomNumber ? ` (Room ${order.roomNumber})` : order.tableNumber ? ` (Table ${order.tableNumber})` : ''}` : '';
    } else if (attempt.targetType === 'invoice') {
      const invoice = await Invoice.findById(attempt.targetId).select('invoiceId guestName').lean();
      where = invoice ? `invoice ${invoice.invoiceId}${invoice.guestName ? ` (${invoice.guestName})` : ''}` : '';
    } else if (attempt.targetType === 'tab') {
      const tab = await DiningSession.findById(attempt.targetId).select('roomNumber tableNumber').lean();
      where = tab ? `room service bill${tab.roomNumber ? ` (Room ${tab.roomNumber})` : tab.tableNumber ? ` (Table ${tab.tableNumber})` : ''}` : '';
    }
  } catch { /* the notice still goes out without the detail */ }
  await notifyDesk(attempt.hotel, {
    type: 'payment_received',
    title: `Payment received: ${deskMoney(attempt.amountPaisa / 100)}`,
    message: `Paid by ${attempt.gateway === 'khalti' ? 'Khalti' : 'eSewa'} for ${where || `a ${TARGET_WORDS[attempt.targetType] || 'bill'}`}. The money went to your hotel's account.`,
    payload: { paymentAttemptId: String(attempt._id), [`${attempt.targetType}Id`]: String(attempt.targetId), view: attempt.targetType === 'order' ? 'orders' : 'billing' },
  });
}

// How long one worker may hold a notification before another can take it over.
export const NOTIFICATION_LEASE_MS = 2 * 60 * 1000;
const claimable = (now) => ({ $or: [{ notificationClaimUntil: { $exists: false } }, { notificationClaimUntil: null }, { notificationClaimUntil: { $lte: now } }] });

/**
 * Delivers payment and review notices with a retryable claim.
 *
 * The row stays notificationPending until every notice has gone out. A
 * worker claims it with an expiring lease; if the worker dies mid-way, the
 * next one takes over when the lease runs out. Each channel is recorded as it
 * is delivered, so a retry skips what already went. Delivery is at least once
 * per channel: a crash between sending one and recording it can repeat that
 * one notice (socket events carry the attempt id; emails a stable Message-ID).
 */
export async function deliverWalletNotification(attemptOrId) {
  const id = typeof attemptOrId === 'object' ? attemptOrId?._id : attemptOrId;
  if (!id) return false;
  const claimId = crypto.randomUUID();
  const now = new Date();
  const attempt = await Attempt.findOneAndUpdate(
    { _id: id, notificationPending: true, ...claimable(now) },
    { $set: { notificationClaimId: claimId, notificationClaimUntil: new Date(now.getTime() + NOTIFICATION_LEASE_MS) } },
    { new: true },
  );
  if (!attempt) return false;
  const sent = new Set(attempt.notificationsSent || []);
  // Runs one channel unless it already went; records it while the claim is still ours.
  const channel = async (name, send) => {
    const key = `${attempt.status}:${name}`;
    if (sent.has(key)) return;
    await send();
    const recorded = await Attempt.updateOne({ _id: attempt._id, notificationClaimId: claimId }, { $addToSet: { notificationsSent: key } });
    if (!recorded.matchedCount) throw new Error('notification claim lost');
    sent.add(key);
  };
  try {
    const { emitToHotel, emitToUser } = await import('../config/socket.js');
    const event = {
      paymentAttemptId: String(attempt._id),
      amount: attempt.amountPaisa / 100,
      paymentMethod: attempt.gateway,
      [`${attempt.targetType}Id`]: String(attempt.targetId),
      status: attempt.status,
    };
    if (attempt.status === 'review' && attempt.reviewReason === UNCONFIRMED) {
      await notifyUnconfirmedPayment(attempt, channel);
      if (attempt.hotel) await channel('hotel-socket', () => emitToHotel(String(attempt.hotel), 'payment-review-required', event));
      else await channel('guest-socket', () => emitToUser(String(attempt.user), 'payment-review-required', event));
    } else if (attempt.targetType === 'membership') {
      // StayHaven's own revenue: no hotel to tell, only the member.
      await channel('guest-socket', () => emitToUser(String(attempt.user), attempt.status === 'succeeded' ? 'payment-confirmed' : 'payment-review-required', event));
      if (attempt.status === 'succeeded') await channel('membership-email', () => sendMembershipConfirmation(attempt.targetId));
    } else if (attempt.status === 'succeeded') {
      // Stable attempt id lets subscribers deduplicate at-least-once events.
      await channel('guest-socket', () => emitToUser(String(attempt.user), 'payment-confirmed', event));
      await channel('hotel-socket', () => emitToHotel(String(attempt.hotel), attempt.targetType === 'booking' ? 'booking-confirmed' : 'payment-received', event));
      // The front desk hears about the new booking (once, even if this retries).
      if (attempt.targetType === 'booking') await channel('desk-booking', () => announceNewBooking(attempt.targetId, { stage: 'paid' }));
      if (attempt.targetType !== 'booking') await channel('desk-payment', () => announceBillPayment(attempt));
      if (attempt.targetType === 'booking' && emailConfigured()) {
        await channel('guest-email', () => sendBookingConfirmationEmail(attempt.targetId, {
          messageId: `<wallet-${attempt._id}@stayhaven>`,
        }));
      }
    } else {
      await channel('hotel-socket', () => emitToHotel(String(attempt.hotel), 'payment-review-required', event));
      await channel('desk-review', () => notifyDesk(attempt.hotel, {
        type: 'payment_failed', priority: 'high',
        title: `Payment needs checking: ${deskMoney(attempt.amountPaisa / 100)}`,
        message: `A ${attempt.gateway === 'khalti' ? 'Khalti' : 'eSewa'} payment for a ${TARGET_WORDS[attempt.targetType] || 'bill'} went through, but it no longer matches what is owed (already paid, cancelled or the room was taken). Check it in your ${attempt.gateway === 'khalti' ? 'Khalti' : 'eSewa'} account and refund the guest if needed.`,
        payload: { paymentAttemptId: String(attempt._id), [`${attempt.targetType}Id`]: String(attempt.targetId), view: 'billing' },
      }));
    }
    // Done: only the worker still holding the claim may mark it delivered.
    const done = await Attempt.updateOne(
      { _id: attempt._id, notificationClaimId: claimId },
      { $set: { notificationPending: false }, $unset: { notificationClaimId: 1, notificationClaimUntil: 1 } },
    );
    return done.matchedCount === 1;
  } catch (err) {
    // Let the next run retry now rather than after the lease (only if still ours).
    await Attempt.updateOne({ _id: attempt._id, notificationClaimId: claimId }, { $unset: { notificationClaimId: 1, notificationClaimUntil: 1 } }).catch(() => {});
    logger.warn('Wallet notification will retry', { attemptId: String(attempt._id), reason: err?.message });
    return false;
  }
}

export async function deliverWalletNotifications() {
  const pending = await Attempt.find({ notificationPending: true, ...claimable(new Date()) }).sort({ updatedAt: 1 }).select('_id').limit(20);
  for (const row of pending) {
    await deliverWalletNotification(row._id);
  }
}

export function startWalletReconciliation() {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await retryPendingAudits(); }
    catch { logger.error('Cannot read pending audits. Check MongoDB access and the pendingaudits backlog.'); }
    try { await reconcileWalletBatch(); }
    catch { logger.error('Wallet reconciliation batch failed; next interval will retry'); }
    // Monthly StayHaven bills to hotels: generation, emails and reminders.
    try { await hotelBillingTick(); }
    catch (err) { logger.error('Hotel billing run failed; next interval will retry', { reason: err?.message }); }
    // Stay reminder emails to guests (before arrival, check-out day, after the stay).
    try { await guestReminderTick(); }
    catch (err) { logger.error('Guest reminder run failed; next interval will retry', { reason: err?.message }); }
    // Stays still checked in after their check-out date: check out, free the room.
    try { await releaseOverdueStays(); }
    catch (err) { logger.error('Overdue stay release failed; next interval will retry', { reason: err?.message }); }
    finally { running = false; }
  }, 60000);
  timer.unref();
  return () => clearInterval(timer);
}
