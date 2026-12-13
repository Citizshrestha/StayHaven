// Refunds the hotel itself owes guests. Guests pay hotels directly, so when a
// booking is cancelled the hotel sends the refund back (from its own Khalti,
// eSewa, bank or cash drawer) and records it here. StayHaven only sees them.
import mongoose from 'mongoose';
import { Refund } from '../models/refund.model.js';
import { postCancellationReturn } from '../services/paymentRefunds.js';
import { scopeFilter, inScope, clampInt } from './receptionScope.js';
import { logAudit } from '../middleware/auditLogger.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('HotelRefunds');
const OPEN = ['requested', 'under_review', 'approved'];
const METHODS = { khalti: 'Khalti', esewa: 'eSewa', 'bank-transfer': 'Bank transfer', cash: 'Cash' };
const fail = (res, status, message) => res.status(status).json({ success: false, message });

const view = (r) => ({
  id: String(r._id),
  amount: r.amount,
  needsReview: OPEN.includes(r.status) && !r.allocations?.length,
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

// @route GET /api/v1/reception/refunds?status=open|done&page=1&limit=50
export const listHotelRefunds = async (req, res) => {
  try {
    const done = req.query.status === 'done';
    const limit = clampInt(req.query.limit, 50, 1, 100);
    const scope = { ...scopeFilter(req), payer: 'hotel' };
    const open = { ...scope, status: { $in: OPEN } };
    const filter = done ? { ...scope, status: { $in: ['processed', 'rejected'] } } : open;
    const [[summary], doneCount] = await Promise.all([
      Refund.aggregate([
        { $match: open },
        { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$amount' } } },
      ]),
      done ? Refund.countDocuments(filter) : null,
    ]);
    const toReturnCount = summary?.count ?? 0;
    const total = done ? doneCount : toReturnCount;
    const page = clampInt(req.query.page, 1, 1, Math.max(1, Math.ceil(total / limit)));
    const rows = await Refund.find(filter)
      .populate('booking', 'bookingId confirmationCode checkIn checkOut paymentMethod guestInfo')
      .populate('guest', 'fullname email contact')
      .populate('hotel', 'name')
      .sort(done ? { processedAt: -1, _id: -1 } : { requestedAt: 1, _id: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: rows.map(view),
      page, limit, total,
      summary: { toReturnCount, toReturnAmount: Math.round((summary?.amount ?? 0) * 100) / 100 },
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

  let updated;
  try {
    updated = await mongoose.connection.transaction(async session => {
      const current = await Refund.findOne({ _id: id, hotel: refund.hotel, status: { $in: OPEN }, payer: 'hotel' }).session(session);
      if (!current) return null;
      current.set({ processedAt: new Date(), processedBy: req.user._id, refundMethod: method, refundReference: reference || undefined });
      await postCancellationReturn(current, req.user, session);
      current.status = 'processed';
      return current.save({ session });
    });
  } catch (error) {
    if (error.statusCode === 409) return fail(res, 409, error.message);
    throw error;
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
