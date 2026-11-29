import mongoose from 'mongoose';
import { HotelBill } from '../models/hotelBill.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { PlatformSettings } from '../models/platformSettings.model.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../middleware/errorHandler.js';
import { logAudit } from '../middleware/auditLogger.js';
import { parsePaging, searchRegex } from '../utils/searchQuery.js';
import { getCommissionRate } from '../services/platformFinance.js';
import { hotelWriteFilter } from './hotelController.js';
import {
  billView, getBillingSettings, generateBills, deliverBill, resendBill, recalculateBill, estimateWebsiteCommission,
  confirmPayment, rejectPayment, voidBill, submitHotelPayment, isPeriodKey, previousPeriodKey, periodLabel,
} from '../services/hotelBillingService.js';

const NPT_OFFSET = 345 * 60000;
const validId = (id) => mongoose.isValidObjectId(id);
const findBill = async (id) => {
  if (!validId(id)) throw new AppError('Bill not found', 404);
  const bill = await HotelBill.findById(id).lean();
  if (!bill) throw new AppError('Bill not found', 404);
  return bill;
};
const audit = (req, action, id, before, after) => logAudit(req.user._id, action, 'hotelBill', id, before, after, req);
const rupeesToPaisa = (v, { max = 1000000 } = {}) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > max || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return null;
  return Math.round(n * 100);
};
const nextRunAt = (now = new Date()) => {
  const local = new Date(now.getTime() + NPT_OFFSET);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) - NPT_OFFSET);
};

// ── Superadmin ───────────────────────────────────────────────────────────

// @route GET /api/v1/superadmin/hotel-bills?status=&period=&search=&page=
export const adminListBills = asyncHandler(async (req, res) => {
  const now = new Date();
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 20, maxLimit: 100 });
  const query = {};
  const status = String(req.query.status || 'open');
  if (status === 'open') query.status = { $in: ['due', 'payment_submitted'] };
  else if (status === 'overdue') Object.assign(query, { status: 'due', dueAt: { $lt: now } });
  else if (['due', 'payment_submitted', 'paid', 'no_charge', 'void'].includes(status)) query.status = status;
  else if (status !== 'all') throw new AppError('Unknown status filter', 400);
  if (req.query.period) {
    if (!isPeriodKey(req.query.period)) throw new AppError('Choose a valid month', 400);
    query.periodKey = req.query.period;
  }
  const rx = searchRegex(req.query.search);
  if (rx) query.$or = [{ hotelName: rx }, { number: rx }, { 'payment.reference': rx }];

  const monthStart = new Date(Date.UTC(new Date(now.getTime() + NPT_OFFSET).getUTCFullYear(), new Date(now.getTime() + NPT_OFFSET).getUTCMonth(), 1) - NPT_OFFSET);
  const [rows, total, stats, estimate] = await Promise.all([
    HotelBill.find(query).sort(['open', 'overdue', 'due', 'payment_submitted'].includes(status) ? { dueAt: 1, _id: 1 } : { periodKey: -1, hotelName: 1, _id: 1 })
      .skip(skip).limit(limit).lean(),
    HotelBill.countDocuments(query),
    HotelBill.aggregate([{ $facet: {
      due: [{ $match: { status: 'due' } }, { $group: { _id: null, n: { $sum: 1 }, paisa: { $sum: '$totalPaisa' } } }],
      overdue: [{ $match: { status: 'due', dueAt: { $lt: now } } }, { $group: { _id: null, n: { $sum: 1 }, paisa: { $sum: '$totalPaisa' } } }],
      submitted: [{ $match: { status: 'payment_submitted' } }, { $group: { _id: null, n: { $sum: 1 }, paisa: { $sum: '$totalPaisa' } } }],
      collected: [{ $match: { status: 'paid', 'payment.confirmedAt': { $gte: monthStart } } }, { $group: { _id: null, n: { $sum: 1 }, paisa: { $sum: '$totalPaisa' } } }],
      unsent: [{ $match: { status: { $ne: 'void' }, 'email.sentAt': null } }, { $count: 'n' }],
    } }]),
    estimateWebsiteCommission(null, now),
  ]);
  const pick = (k) => ({ count: stats[0][k][0]?.n || 0, amount: (stats[0][k][0]?.paisa || 0) / 100 });
  res.json({
    success: true,
    data: rows.map((b) => billView(b, { now })),
    total, page, limit,
    summary: { unbilled: estimate.unbilled, due: pick('due'), overdue: pick('overdue'), submitted: pick('submitted'), collectedThisMonth: pick('collected'), emailsNotSent: stats[0].unsent[0]?.n || 0 },
  });
});

// @route GET /api/v1/superadmin/hotel-bills/:id
export const adminGetBill = asyncHandler(async (req, res) => {
  res.json({ success: true, data: billView(await findBill(req.params.id)) });
});

// @route GET /api/v1/superadmin/hotel-bills/settings
export const adminGetSettings = asyncHandler(async (req, res) => {
  const [s, rate] = await Promise.all([getBillingSettings(), getCommissionRate()]);
  res.json({ success: true, data: {
    listingFee: s.listingFeePaisa / 100, dueDays: s.dueDays, commissionRate: rate, payTo: s.payTo,
    lastBilledPeriod: s.lastGeneratedPeriod || null, lastBilledLabel: s.lastGeneratedPeriod ? periodLabel(s.lastGeneratedPeriod) : null,
    nextRunAt: nextRunAt(), suggestedPeriod: previousPeriodKey(),
  } });
});

// @route PUT /api/v1/superadmin/hotel-bills/settings
export const adminSaveSettings = asyncHandler(async (req, res) => {
  const fee = rupeesToPaisa(req.body?.listingFee);
  if (fee === null) throw new AppError('Listing fee must be between Rs 0 and Rs 10,00,000 with at most 2 decimals', 400);
  const dueDays = Number(req.body?.dueDays);
  if (!Number.isInteger(dueDays) || dueDays < 1 || dueDays > 60) throw new AppError('Days to pay must be a whole number from 1 to 60', 400);
  const before = await getBillingSettings();
  await PlatformSettings.updateOne({ _id: 'singleton' },
    { $set: { 'hotelBilling.listingFeePaisa': fee, 'hotelBilling.dueDays': dueDays, updatedBy: req.user._id } }, { upsert: true });
  await logAudit(req.user._id, 'hotel_billing_settings_update', 'platformSettings', 'singleton',
    { listingFee: before.listingFeePaisa / 100, dueDays: before.dueDays }, { listingFee: fee / 100, dueDays }, req);
  res.json({ success: true, message: 'Billing settings saved. They apply from the next bills.', data: { listingFee: fee / 100, dueDays } });
});

// @route GET /api/v1/superadmin/hotel-bills/hotels?search=&page=  (listing fee per hotel)
export const adminListHotelFees = asyncHandler(async (req, res) => {
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 20, maxLimit: 100 });
  const query = { status: 'approved' };
  const rx = searchRegex(req.query.search);
  if (rx) query.$or = [{ name: rx }, { 'location.city': rx }];
  if (req.query.custom === 'true') query.listingFeePaisa = { $ne: null };
  const [hotels, total, s] = await Promise.all([
    Hotel.find(query).select('name location.city listingFeePaisa approvedAt createdAt').sort({ name: 1 }).skip(skip).limit(limit).lean(),
    Hotel.countDocuments(query),
    getBillingSettings(),
  ]);
  res.json({ success: true, total, page, limit, defaultFee: s.listingFeePaisa / 100, data: hotels.map((h) => ({
    _id: h._id, name: h.name, city: h.location?.city || '', listedSince: h.approvedAt || h.createdAt,
    customFee: Number.isSafeInteger(h.listingFeePaisa) ? h.listingFeePaisa / 100 : null,
  })) });
});

// @route PUT /api/v1/superadmin/hotel-bills/hotels/:hotelId/listing-fee  { listingFee: number | null }
export const adminSetHotelFee = asyncHandler(async (req, res) => {
  if (!validId(req.params.hotelId)) throw new AppError('Hotel not found', 404);
  const raw = req.body?.listingFee;
  const fee = raw === null || raw === '' ? null : rupeesToPaisa(raw);
  if (fee === null && raw !== null && raw !== '') throw new AppError('Listing fee must be between Rs 0 and Rs 10,00,000 with at most 2 decimals', 400);
  const hotel = await Hotel.findById(req.params.hotelId).select('name listingFeePaisa');
  if (!hotel) throw new AppError('Hotel not found', 404);
  const before = { listingFee: Number.isSafeInteger(hotel.listingFeePaisa) ? hotel.listingFeePaisa / 100 : null };
  await Hotel.updateOne({ _id: hotel._id }, { $set: { listingFeePaisa: fee } });
  await logAudit(req.user._id, 'hotel_listing_fee_update', 'hotel', hotel._id, before, { listingFee: fee === null ? null : fee / 100 }, req);
  res.json({ success: true, message: fee === null ? `${hotel.name} now uses the default fee` : `${hotel.name}'s fee saved`, data: { _id: hotel._id, customFee: fee === null ? null : fee / 100 } });
});

// @route POST /api/v1/superadmin/hotel-bills/generate  { period: 'YYYY-MM' }
export const adminGenerate = asyncHandler(async (req, res) => {
  const period = req.body?.period;
  const result = await generateBills(period);
  if (result.created) {
    const fresh = await HotelBill.find({ periodKey: period, 'email.sentAt': null, status: { $ne: 'void' } }).select('_id').limit(200).lean();
    // Emails go out in the background; the worker retries any that fail.
    Promise.all(fresh.map((b) => deliverBill(b._id))).catch(() => {});
  }
  await logAudit(req.user._id, 'hotel_bills_generate', 'hotelBill', period, null, result, req);
  res.status(result.created ? 201 : 200).json({ success: true, message: result.created
    ? `${result.created} bill${result.created === 1 ? '' : 's'} created for ${periodLabel(period)} (${result.due} to pay, ${result.noCharge} with nothing due)`
    : `Every hotel already has a bill for ${periodLabel(period)}`, data: result });
});

const action = (fn, auditName) => asyncHandler(async (req, res) => {
  await findBill(req.params.id);
  const { before, bill } = await fn(req);
  await audit(req, auditName, bill._id, { status: before.status }, { status: bill.status, payment: bill.payment, reason: req.body?.reason });
  res.json({ success: true, data: billView(bill.toObject ? bill.toObject() : bill) });
});

export const adminConfirm = action((req) => confirmPayment(req.params.id, req.user, req.body || {}), 'hotel_bill_paid');
export const adminReject = action((req) => rejectPayment(req.params.id, req.user, req.body?.reason), 'hotel_bill_payment_rejected');
export const adminVoid = action((req) => voidBill(req.params.id, req.user, req.body?.reason), 'hotel_bill_void');

// @route POST /api/v1/superadmin/hotel-bills/:id/resend
export const adminResend = asyncHandler(async (req, res) => {
  const bill = await findBill(req.params.id);
  if (bill.status === 'void') throw new AppError('A cancelled bill cannot be sent', 409);
  const result = await resendBill(bill._id);
  await audit(req, 'hotel_bill_resend', bill._id, null, result);
  if (!result.sent) throw new AppError(`Email not sent: ${result.reason}. It will be retried automatically.`, 502);
  res.json({ success: true, message: 'Bill emailed to the hotel' });
});

// @route POST /api/v1/superadmin/hotel-bills/:id/recalculate
export const adminRecalculate = asyncHandler(async (req, res) => {
  const old = await findBill(req.params.id);
  const { bill } = await recalculateBill(old._id, req.user);
  await audit(req, 'hotel_bill_recalculate', old._id, { total: old.totalPaisa / 100 }, { replacement: bill?._id, total: bill ? bill.totalPaisa / 100 : null });
  if (bill) deliverBill(bill._id).catch(() => {});
  res.json({ success: true, message: bill ? `Recalculated: new bill ${bill.number}` : 'Recalculated: nothing to bill for this hotel now', data: bill ? billView(bill.toObject()) : null });
});

// ── Hotel (owner / hoteladmin) ───────────────────────────────────────────
const roleOf = (req) => req.user?.role?.name || req.user?.companyRole;
const editableHotel = async (req) => {
  if (!validId(req.params.id)) throw new AppError('Hotel not found or access denied', 404);
  const hotel = await Hotel.findOne(hotelWriteFilter(req, roleOf(req), { allowHotelAdmin: true })).select('_id name').lean();
  if (!hotel) throw new AppError('Hotel not found or access denied', 404);
  return hotel;
};

// @route GET /api/v1/hotels/:id/stayhaven-bills
export const hotelListBills = asyncHandler(async (req, res) => {
  const hotel = await editableHotel(req);
  const { page, limit, skip } = parsePaging(req.query, { defaultLimit: 12, maxLimit: 50 });
  const query = { hotel: hotel._id, status: req.query.include === 'void' ? { $exists: true } : { $ne: 'void' } };
  const now = new Date();
  const [rows, total, s, openRows, estimate] = await Promise.all([
    HotelBill.find(query).sort({ periodKey: -1, createdAt: -1 }).skip(skip).limit(limit).lean(),
    HotelBill.countDocuments(query),
    getBillingSettings(),
    HotelBill.find({ hotel: hotel._id, status: { $in: ['due', 'payment_submitted'] } }).select('status totalPaisa dueAt').lean(),
    estimateWebsiteCommission(hotel._id, now),
  ]);
  const owing = openRows.filter((b) => b.status === 'due');
  res.json({ success: true, total, page, limit,
    data: rows.map((b) => billView(b, { now })),
    summary: {
      unbilled: estimate.unbilled,
      owing: owing.reduce((sum, b) => sum + b.totalPaisa, 0) / 100,
      overdue: owing.some((b) => new Date(b.dueAt) < now),
      nextDueAt: owing.map((b) => b.dueAt).sort((a, b) => new Date(a) - new Date(b))[0] || null,
      awaitingConfirmation: openRows.filter((b) => b.status === 'payment_submitted').length,
    },
    payTo: s.payTo,
    terms: { listingFee: s.listingFeePaisa / 100, dueDays: s.dueDays, commissionRate: estimate.rate },
  });
});

// @route GET /api/v1/hotels/:id/stayhaven-bills/:billId
export const hotelGetBill = asyncHandler(async (req, res) => {
  const hotel = await editableHotel(req);
  const bill = await findBill(req.params.billId);
  if (String(bill.hotel) !== String(hotel._id)) throw new AppError('Bill not found', 404);
  res.json({ success: true, data: billView(bill), payTo: (await getBillingSettings()).payTo });
});

// @route POST /api/v1/hotels/:id/stayhaven-bills/:billId/payment  { method, reference, note }
export const hotelSubmitPayment = asyncHandler(async (req, res) => {
  const hotel = await editableHotel(req);
  const bill = await findBill(req.params.billId);
  if (String(bill.hotel) !== String(hotel._id)) throw new AppError('Bill not found', 404);
  const updated = await submitHotelPayment(bill, req.user, req.body);
  await logAudit(req.user._id, 'hotel_bill_payment_submitted', 'hotelBill', bill._id, { status: bill.status }, { status: updated.status, payment: updated.payment }, req);
  res.json({ success: true, message: 'Thanks. StayHaven will confirm your payment, usually within 1–2 working days.', data: billView(updated.toObject()) });
});
