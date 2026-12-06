// Sending a guest the bill for their stay: the room charge as an invoice they
// can pay in the app (Billing → Pay now), plus a notice in their bell and/or
// an email. Room-service bills already show in the guest's Billing on their
// own, so the notice states the stay's whole balance (room + room service).

import crypto from 'crypto';
import mongoose from 'mongoose';
import { Booking } from '../models/booking.schema.js';
import { Invoice } from '../models/invoice.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { User } from '../models/user.schema.js';
import { AppError } from '../middleware/errorHandler.js';
import { stayBalance } from './stayCheckout.js';
import { ensureBookingGuest } from './guestRecords.js';
import { createNotificationInternal } from '../controllers/notificationController.js';
import { emitToUser } from '../config/socket.js';
import { sendEmail } from '../config/nodemailer.js';
import { escapeHtml } from '../utils/html.js';

// Stays a bill can be sent for. Pending bookings are still being paid online.
export const BILLABLE_STATUSES = ['Confirmed', 'Checked-In', 'Checked-Out'];

const money = (n) => `Rs ${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * The room invoice for a stay, created (pending, for what is still owed) when
 * the stay has none yet. Returns the invoice, or null if nothing is owed and
 * there is no invoice.
 */
export async function ensureStayInvoice(booking) {
  const existing = await Invoice.findOne({ booking: booking._id, status: { $ne: 'refunded' } }).sort({ issuedAt: -1 });
  if (existing) return existing;

  const total = r2(booking.totalAmount);
  const paid = r2(booking.paidAmount);
  const balance = r2(Math.max(0, total - paid));
  if (balance <= 0) return null;

  const guestId = await ensureBookingGuest(booking);
  if (!guestId) throw new AppError('This booking has no guest record, so no bill can be made for it.', 409);
  const quote = booking.priceBreakdown?.totalPaisa != null ? booking.priceBreakdown : null;
  const created = await Invoice.create({
    invoiceId: `INV-${crypto.randomUUID()}`,
    hotel: booking.hotel?._id || booking.hotel,
    company: booking.company,
    booking: booking._id,
    guest: guestId,
    bookingRef: booking.bookingId,
    guestName: booking.guestInfo?.name || 'Guest',
    room: { type: booking.room?.type || booking.room?.roomName, number: booking.room?.roomNumber },
    checkIn: booking.checkIn,
    checkOut: booking.checkOut,
    nights: booking.durationNights,
    charges: {
      room: quote ? quote.subtotalPaisa / 100 : total,
      discount: quote ? (quote.discountPaisa || 0) / 100 : 0,
      extras: 0,
      taxRate: quote?.taxRate ?? 0,
      tax: quote ? quote.taxPaisa / 100 : 0,
      total,
    },
    paid,
    balance,
    status: paid > 0 ? 'partial' : 'pending',
  });
  // Two requests can both find no invoice and both create one. Every caller
  // keeps the oldest (lowest id) and the others remove their own copy, so a
  // stay always ends up with one bill before any payment is taken off it.
  const all = await Invoice.find({ booking: booking._id, status: { $ne: 'refunded' } }).select('_id').sort({ _id: 1 }).lean();
  if (all.length > 1 && String(all[0]._id) !== String(created._id)) {
    await Invoice.deleteOne({ _id: created._id, paid: created.paid, balance: created.balance });
    return Invoice.findById(all[0]._id);
  }
  return created;
}

/**
 * Sends the stay's bill. `channels` is any of 'app', 'email'.
 * Returns { sentTo: [...], invoice, balance }.
 */
export async function sendStayBill({ bookingId, scope, channels = ['app'], senderId }) {
  const booking = await Booking.findById(bookingId).populate('room', 'roomNumber roomName type');
  if (!booking || !scope(booking.hotel)) throw new AppError('Booking not found', 404);
  if (!BILLABLE_STATUSES.includes(booking.status)) {
    throw new AppError(booking.status === 'Pending' ? 'This booking is still waiting for its online payment.' : `A ${booking.status.toLowerCase()} booking has no bill to send.`, 409);
  }

  const balance = await stayBalance(booking);
  if (balance.total <= 0) throw new AppError('Nothing is owed for this stay, so there is no bill to send.', 409);
  const invoice = await ensureStayInvoice(booking);

  const hotel = await Hotel.findById(booking.hotel).select('name contact').lean();
  const hotelName = hotel?.name || 'the hotel';
  const room = booking.room?.roomNumber ? `Room ${booking.room.roomNumber}` : 'your room';
  const parts = [
    balance.room > 0 ? `room ${money(balance.room)}` : null,
    balance.roomService > 0 ? `room service ${money(balance.roomService)}` : null,
  ].filter(Boolean).join(' and ');

  const email = String(booking.guestInfo?.email || '').trim().toLowerCase();
  let userId = booking.user;
  if (!userId && email) userId = (await User.findOne({ email }).select('_id').lean())?._id;

  const want = new Set(channels);
  const sentTo = [];

  if (want.has('app')) {
    if (!userId) {
      if (!want.has('email')) throw new AppError('This guest has no StayHaven account, so the bill can only go by email.', 409);
    } else {
      await createNotificationInternal({
        userId,
        senderId,
        type: 'bill_received',
        priority: 'high',
        title: `Your bill from ${hotelName}`.slice(0, 100),
        message: `${money(balance.total)} due for ${room} (${parts}). Pay it in Billing.`.slice(0, 500),
        actionUrl: '/guest-dashboard/billing?status=pending',
        payload: { bookingId: String(booking._id), invoiceId: invoice ? String(invoice._id) : null, stage: 'stay_bill' },
      });
      emitToUser(String(userId), 'bill-received', { bookingId: String(booking._id), total: balance.total });
      sentTo.push('app');
    }
  }

  if (want.has('email')) {
    if (!email) throw new AppError('This booking has no email address.', 409);
    const rows = [
      balance.room > 0 ? ['Room', money(balance.room)] : null,
      balance.roomService > 0 ? ['Room service', money(balance.roomService)] : null,
      ['Total due', money(balance.total)],
    ].filter(Boolean);
    const appUrl = (process.env.CLIENT_URL || process.env.FRONTEND_URL || '').split(',')[0].trim().replace(/\/$/, '');
    const text = [
      `Hello ${booking.guestInfo?.name || ''},`.trim(),
      '',
      `Here is your bill from ${hotelName} for ${room}${booking.bookingId ? ` (booking ${booking.bookingId})` : ''}.`,
      ...rows.map(([k, v]) => `${k}: ${v}`),
      '',
      appUrl ? `Pay in your guest portal: ${appUrl}/guest-dashboard/billing` : 'You can pay at the front desk or in your StayHaven guest portal.',
    ].join('\n');
    const html = `<div style="font-family:Inter,Arial,sans-serif;color:#0f172a;line-height:1.6;max-width:520px">
<p>Hello ${escapeHtml(booking.guestInfo?.name || '')},</p>
<p>Here is your bill from <strong>${escapeHtml(hotelName)}</strong> for ${escapeHtml(room)}${booking.bookingId ? ` (booking ${escapeHtml(booking.bookingId)})` : ''}.</p>
<table style="border-collapse:collapse;width:100%;margin:12px 0">${rows.map(([k, v], i) => `<tr><td style="padding:8px 0;border-top:1px solid #e2e8f0;${i === rows.length - 1 ? 'font-weight:700' : ''}">${escapeHtml(k)}</td><td style="padding:8px 0;border-top:1px solid #e2e8f0;text-align:right;${i === rows.length - 1 ? 'font-weight:700' : ''}">${escapeHtml(v)}</td></tr>`).join('')}</table>
<p>${appUrl ? `<a href="${escapeHtml(appUrl)}/guest-dashboard/billing" style="color:#0d9488;font-weight:600">Pay in your guest portal</a> or at the front desk.` : 'You can pay at the front desk or in your StayHaven guest portal.'}</p>
</div>`;
    const result = await sendEmail({ to: email, subject: `Your bill from ${hotelName}`, text, html });
    if (!result?.success) throw new AppError(sentTo.length ? 'The bill reached the guest app, but the email could not be sent.' : 'The email could not be sent. Try again.', 502);
    sentTo.push('email');
  }

  return { sentTo, invoice, balance };
}

// Ways a guest pays at the desk, and how each reads on the invoice.
export const DESK_METHODS = {
  cash: 'Cash',
  card: 'Credit Card',
  esewa: 'Online Payment',
  khalti: 'Online Payment',
  'bank-transfer': 'Bank Transfer',
};
const METHOD_LABEL = { cash: 'cash', card: 'card', esewa: 'eSewa', khalti: 'Khalti', 'bank-transfer': 'bank transfer' };

/**
 * Records money the guest paid the hotel at the desk for the room. Up to what
 * the room still owes (room service is paid on its own bill). Updates the
 * stay's invoice (created if needed), the booking and the payments ledger,
 * then tells the guest in their app.
 */
/**
 * The payment already recorded under this operation key, as recordDeskPayment
 * returns it, or null. A key reused for a different payment is refused.
 */
async function replayDeskPayment({ operationKey, bookingId, value }) {
  const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
  const txn = await PaymentTransaction.findOne({ operationKey });
  if (!txn) return null;
  if (String(txn.booking) !== String(bookingId) || r2(txn.amount) !== value) {
    throw new AppError('This payment was already recorded with different details. Refresh and try again.', 409);
  }
  const invoice = await Invoice.findById(txn.invoice);
  const balance = Math.max(0, r2(invoice?.balance));
  return { invoice, transaction: txn, fullyPaid: balance <= 0, roomBalance: balance, replayed: true };
}

/**
 * Records a room payment taken at the desk. The invoice, the booking and the
 * ledger row are written in one transaction: all of them or none. With an
 * operationKey, a retry of the same payment (double click, lost response,
 * restart, another server) returns the payment already recorded instead of
 * taking it twice.
 */
export async function recordDeskPayment({ bookingId, scope, amount, method, reference, staff, operationKey = null }) {
  const value = r2(amount);
  if (!(value > 0)) throw new AppError('Enter the amount received.', 400);
  if (!DESK_METHODS[method]) throw new AppError('Choose how the guest paid.', 400);
  const ref = String(reference || '').trim().slice(0, 100);
  const opKey = operationKey ? String(operationKey).slice(0, 300) : null;

  if (opKey) {
    const done = await replayDeskPayment({ operationKey: opKey, bookingId, value });
    if (done) {
      if (!scope(done.invoice?.hotel)) throw new AppError('Booking not found', 404);
      return done;
    }
  }

  const booking = await Booking.findById(bookingId).populate('room', 'roomNumber roomName type');
  if (!booking || !scope(booking.hotel)) throw new AppError('Booking not found', 404);
  if (!BILLABLE_STATUSES.includes(booking.status)) {
    throw new AppError(booking.status === 'Pending' ? 'This booking is still waiting for its online payment.' : `A ${booking.status.toLowerCase()} booking can't take a payment.`, 409);
  }

  const invoice = await ensureStayInvoice(booking);
  if (!invoice || r2(invoice.balance) <= 0) throw new AppError('The room is already paid.', 409);
  if (value > r2(invoice.balance)) throw new AppError(`That's more than the room still owes (${money(invoice.balance)}).`, 400);

  const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
  let updated;
  let txn;
  let fullyPaid;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      // Take the money off the invoice only if it still owes at least this
      // much, so two clicks or two desks can't overpay it.
      updated = await Invoice.findOneAndUpdate(
        { _id: invoice._id, balance: { $gte: value } },
        { $inc: { paid: value, balance: -value } },
        { new: true, session },
      );
      if (!updated) throw new AppError('The balance changed meanwhile. Check it and try again.', 409);
      fullyPaid = r2(updated.balance) <= 0;
      updated.balance = Math.max(0, r2(updated.balance));
      updated.status = fullyPaid ? 'paid' : 'partial';
      if (fullyPaid) updated.paidAt = new Date();
      updated.paymentMethod = DESK_METHODS[method];
      await updated.save({ session, validateBeforeSave: false });

      const current = await Booking.findById(booking._id).select('paidAmount totalAmount').session(session).lean();
      const paidAmount = r2((Number(current?.paidAmount) || 0) + value);
      await Booking.updateOne({ _id: booking._id }, {
        $set: { paidAmount, paymentStatus: fullyPaid || paidAmount >= r2(current?.totalAmount) ? 'paid' : 'partial', ...(fullyPaid ? { paidAt: new Date() } : {}) },
      }, { session });

      [txn] = await PaymentTransaction.create([{
        hotel: booking.hotel, company: booking.company, booking: booking._id, invoice: updated._id, guest: updated.guest,
        type: 'capture', amount: value, method, reference: ref || `DESK-${Date.now()}`, status: 'captured', collectedBy: 'hotel',
        processedBy: staff?._id, processedByName: staff?.fullname,
        ...(opKey ? { operationKey: opKey } : {}),
      }], { session });
    });
  } catch (err) {
    // The same payment committed at the same moment by another request: return that one.
    if (opKey && err?.code === 11000 && /operationKey/.test(String(err?.message))) {
      const done = await replayDeskPayment({ operationKey: opKey, bookingId, value });
      if (done) return done;
    }
    throw err;
  } finally {
    await session.endSession();
  }

  const hotel = await Hotel.findById(booking.hotel).select('name').lean();
  const email = String(booking.guestInfo?.email || '').trim().toLowerCase();
  let userId = booking.user;
  if (!userId && email) userId = (await User.findOne({ email }).select('_id').lean())?._id;
  if (userId) {
    await createNotificationInternal({
      userId,
      senderId: staff?._id,
      type: 'payment_received',
      title: `Payment received by ${hotel?.name || 'the hotel'}`.slice(0, 100),
      message: `${money(value)} by ${METHOD_LABEL[method]} for ${booking.room?.roomNumber ? `Room ${booking.room.roomNumber}` : 'your room'}. ${fullyPaid ? 'Your room is fully paid.' : `Still due for the room: ${money(updated.balance)}.`}`,
      actionUrl: '/guest-dashboard/billing',
      payload: { bookingId: String(booking._id), invoiceId: String(updated._id), stage: `desk_payment_${txn._id}` },
    }).catch(() => {});
    emitToUser(String(userId), 'payment-confirmed', { bookingId: String(booking._id), amount: value });
  }

  return { invoice: updated, transaction: txn, fullyPaid, roomBalance: updated.balance };
}
