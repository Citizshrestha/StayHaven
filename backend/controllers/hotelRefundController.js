// Refunds the hotel itself owes guests. Guests pay hotels directly, so when a
// booking is cancelled the hotel sends the refund back (from its own Khalti,
// eSewa, bank or cash drawer) and records it here. StayHaven only sees them.
import crypto from 'crypto';
import mongoose from 'mongoose';
import { Refund } from '../models/refund.model.js';
import { Booking } from '../models/booking.schema.js';
import { PaymentTransaction } from '../models/paymentTransaction.schema.js';
import { scopeFilter, inScope, getReceptionScope, clampInt } from './receptionScope.js';
import { logAudit } from '../middleware/auditLogger.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('HotelRefunds');
const OPEN = ['requested', 'under_review', 'approved'];
const METHODS = { khalti: 'Khalti', esewa: 'eSewa', 'bank-transfer': 'Bank transfer', cash: 'Cash' };
const fail = (res, status, message) => res.status(status).json({ success: false, message });

const view = (r) => ({
  id: String(r._id),
  amount: r.amount,
  currency: r.currency || 'NPR',
  status: OPEN.includes(r.status) ? 'to_return' : r.status === 'processed' ? 'returned' : r.status,
  reason: r.reason,
  reasonDetail: r.reasonDetail || '',
  requestedAt: r.requestedAt || r.createdAt,
  returnedAt: r.status === 'processed' ? r.processedAt : null,
  refundMethod: r.refundMethod || null,
  refundReference: r.refundReference || '',
  hotel: r.hotel?.name ? { id: String(r.hotel._id), name: r.hotel.name } : { id: String(r.hotel) },
  booking: r.booking ? {
    id: String(r.booking._id),
    reference: r.booking.confirmationCode || r.booking.bookingId || '',
    checkIn: r.booking.checkIn,
    checkOut: r.booking.checkOut,
    paidWith: r.booking.paymentMethod || '',
  } : null,
  guest: {
    name: r.booking?.guestInfo?.name || r.guest?.fullname || 'Guest',
    email: r.booking?.guestInfo?.email || r.guest?.email || '',
    phone: r.booking?.guestInfo?.phone || r.guest?.contact || '',
  },
});

// @route GET /api/v1/reception/refunds?status=open|done
export const listHotelRefunds = async (req, res) => {
  try {
    const done = req.query.status === 'done';
    const limit = clampInt(req.query.limit, 50, 1, 100);
    const filter = { ...scopeFilter(req), payer: 'hotel', status: done ? { $in: ['processed', 'rejected'] } : { $in: OPEN } };
    const [rows, openRows] = await Promise.all([
      Refund.find(filter)
        .populate('booking', 'bookingId confirmationCode checkIn checkOut paymentMethod guestInfo')
        .populate('guest', 'fullname email contact')
        .populate('hotel', 'name')
        .sort(done ? { processedAt: -1 } : { requestedAt: 1 })
        .limit(limit)
        .lean(),
      Refund.find({ ...scopeFilter(req), payer: 'hotel', status: { $in: OPEN } }).select('amount').lean(),
    ]);
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: rows.map(view),
      summary: { toReturnCount: openRows.length, toReturnAmount: Math.round(openRows.reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100) / 100 },
    });
  } catch (err) {
    logger.error('List refunds failed', { reason: err.message });
    fail(res, 500, 'Could not load refunds');
  }
};

// @route POST /api/v1/reception/refunds/:id/returned  { method, reference }
export const markRefundReturned = async (req, res) => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) return fail(res, 400, 'Invalid refund');
  const method = req.body?.method;
  if (!Object.hasOwn(METHODS, method || '')) return fail(res, 400, 'Choose how you sent the money back');
  const reference = typeof req.body?.reference === 'string' ? req.body.reference.replace(/[<>]/g, '').trim() : '';
  if (method !== 'cash' && (reference.length < 3 || reference.length > 100)) {
    return fail(res, 400, 'Enter the transaction ID or receipt number of the refund (3–100 characters)');
  }
  if (reference.length > 100) return fail(res, 400, 'Reference is too long');

  const refund = await Refund.findById(id).lean();
  if (!refund || refund.payer !== 'hotel' || !inScope(req, refund.hotel)) return fail(res, 404, 'Refund not found');
  if (!OPEN.includes(refund.status)) return fail(res, 409, 'This refund is already marked as returned');

  const scope = getReceptionScope(req);
  const session = await mongoose.startSession();
  let updated;
  try {
    await session.withTransaction(async () => {
      const now = new Date();
      updated = await Refund.findOneAndUpdate(
        { _id: id, status: { $in: OPEN }, payer: 'hotel' },
        { $set: { status: 'processed', processedAt: now, processedBy: req.user._id, refundMethod: method, refundReference: reference || undefined } },
        { new: true, session },
      );
      if (!updated) return;
      const booking = await Booking.findById(refund.booking).select('hotel company guest totalAmount paidAmount paymentStatus').session(session);
      await PaymentTransaction.create([{
        transactionId: `TXN-${crypto.randomUUID()}`,
        hotel: refund.hotel, company: booking?.company || scope.company, booking: refund.booking, guest: booking?.guest,
        type: 'refund', amount: refund.amount, currency: refund.currency || 'NPR',
        method: method === 'bank-transfer' ? 'bank-transfer' : method, collectedBy: 'hotel',
        reference: reference || undefined, status: 'refunded', processedBy: req.user._id,
        notes: `Refund returned to the guest by the hotel (${METHODS[method]})`,
      }], { session });
      // A full refund leaves nothing paid on the booking.
      if (booking && booking.paymentStatus === 'paid' && Math.round(refund.amount * 100) >= Math.round((Number(booking.totalAmount) || 0) * 100)) {
        await Booking.updateOne({ _id: booking._id }, { $set: { paymentStatus: 'refunded' } }, { session });
      }
    });
  } finally {
    await session.endSession();
  }
  if (!updated) return fail(res, 409, 'Someone marked this refund at the same moment. Reload to see it.');
  await logAudit(req.user._id, 'hotel_refund_returned', 'refund', updated._id, { status: refund.status }, { status: 'processed', method, reference }, req);

  if (refund.guest) {
    try {
      const { createNotificationInternal } = await import('./notificationController.js');
      await createNotificationInternal({
        userId: refund.guest, type: 'payment_received', priority: 'medium',
        title: 'Your refund has been sent',
        message: `The hotel sent back Rs ${Number(refund.amount).toLocaleString('en-IN')} by ${METHODS[method]}${reference ? ` (reference ${reference})` : ''}.`.slice(0, 500),
        actionUrl: '/guest-dashboard/bookings',
      });
    } catch { /* the refund stands even if the notice fails */ }
  }
  res.json({ success: true, message: 'Refund marked as returned', data: view({ ...updated.toObject(), booking: null }) });
};
