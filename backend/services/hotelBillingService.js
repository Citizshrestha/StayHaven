// StayHaven's monthly bill to each hotel.
//
// On the 1st (Nepal time) every listed hotel gets a bill for the month before:
//  - the commission rate (or the hotel's own rate) on the room price of each
//    stay StayHaven brought in. Guests pay hotels directly (the hotel's own
//    Khalti/eSewa, bank transfer, QR, cash), so StayHaven bills its share.
//    Late cancellations count for the money the hotel kept. Old test
//    bookings paid online to StayHaven's own account are left out.
//  - an optional flat listing fee, pro-rated for the days the hotel was listed
//  - 13% VAT on StayHaven's charges
// The hotel pays StayHaven's bank account within the due days and tells us
// the reference; a superadmin confirms it. Generation is idempotent.
import mongoose from 'mongoose';
import { HotelBill } from '../models/hotelBill.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { Booking } from '../models/booking.schema.js';
import { Refund } from '../models/refund.model.js';
import { paidForBooking } from '../utils/cancellationPolicy.js';
import { User } from '../models/user.schema.js';
import { PlatformSettings } from '../models/platformSettings.model.js';
import { AppError } from '../middleware/errorHandler.js';
import { createLogger } from '../utils/logger.js';
import { escapeHtml } from '../utils/html.js';
import {
  commissionPricer, isCollectedByStayHaven, COMMISSION_VAT_RATE, COMMISSION_BOOKING_FIELDS,
} from './platformFinance.js';
import { emailConfigured } from '../config/nodemailer.js';

const logger = createLogger('HotelBilling');
const DAY = 86400000;
const NPT_OFFSET = 345 * 60000; // Asia/Kathmandu is UTC+05:45, no daylight saving
const LIVE = ['due', 'payment_submitted', 'paid', 'no_charge'];

// ── Periods (calendar months in Nepal time) ──────────────────────────────
export const isPeriodKey = (key) => typeof key === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(key);
export const periodBounds = (key) => {
  const [y, m] = key.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1) - NPT_OFFSET);
  const end = new Date(Date.UTC(y, m, 1) - NPT_OFFSET);
  return { start, end, daysInMonth: Math.round((end - start) / DAY) };
};
export const previousPeriodKey = (now = new Date()) => {
  const local = new Date(now.getTime() + NPT_OFFSET);
  const d = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
export const periodLabel = (key) => {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};
const nptDate = (d) => new Date(new Date(d).getTime() + NPT_OFFSET).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const rupees = (paisa) => `Rs ${(paisa / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const getBillingSettings = async () => {
  const s = await PlatformSettings.findById('singleton').select('hotelBilling membershipBankAccount').lean();
  const b = s?.hotelBilling || {};
  const a = s?.membershipBankAccount || {};
  return {
    listingFeePaisa: Number.isSafeInteger(b.listingFeePaisa) && b.listingFeePaisa >= 0 ? b.listingFeePaisa : 0,
    dueDays: Number.isInteger(b.dueDays) && b.dueDays >= 1 ? b.dueDays : 15,
    lastGeneratedPeriod: b.lastGeneratedPeriod || '',
    payTo: a.enabled === true && a.accountName && a.bankName && a.accountNumber
      ? { accountName: a.accountName, bankName: a.bankName, accountNumber: a.accountNumber, branch: a.branch || '' }
      : null,
  };
};

// ── Building one bill ────────────────────────────────────────────────────
const billNumber = (hotelId, key, n = 1) => `SHB-${key.replace('-', '')}-${String(hotelId).slice(-6).toUpperCase()}${n > 1 ? `-${n}` : ''}`;

// Stays StayHaven brought in that the guest paid to the hotel directly:
//  - completed stays that checked out in the period
//  - bookings cancelled in the period too late for a full refund (the hotel
//    kept part of the money). Commission is only on what the hotel kept.
// The public booking flow (including mobile browsers) records 'web'. The
// front desk records 'admin'; a hotel's own channels are separate sources.
const websiteStays = (hotelIds, period) => ({
  ...(hotelIds && { hotel: { $in: hotelIds } }),
  bookingSource: 'web',
  $or: [
    { status: period ? 'Checked-Out' : { $in: ['Confirmed', 'Checked-In', 'Checked-Out'] },
      paymentStatus: 'paid', ...(period && { checkOut: period }) },
    { status: 'Cancelled', paymentStatus: { $in: ['paid', 'partial'] }, cancelledAt: period || { $type: 'date' } },
  ],
});

const retainedStays = async (rows) => {
  const direct = rows.filter((b) => !isCollectedByStayHaven(b));
  if (!direct.length) return [];
  // Allocated payouts already reduced paidAmount. Older payouts and amounts
  // still due must be deducted here, exactly once.
  const refunds = await Refund.aggregate([
    { $match: { booking: { $in: direct.map((b) => b._id) }, status: { $ne: 'rejected' },
      $nor: [{ status: 'processed', 'allocations.0': { $exists: true } }] } },
    { $group: { _id: '$booking', total: { $sum: '$amount' } } },
  ]);
  const refunded = new Map(refunds.map((r) => [String(r._id), Math.round(r.total * 100)]));
  return direct.map((b) => {
    const paidPaisa = Math.round(paidForBooking(b) * 100);
    const keptPaisa = Math.max(0, paidPaisa - (refunded.get(String(b._id)) || 0));
    return { ...b, keptPaisa };
  }).filter((b) => b.keptPaisa > 0);
};

const stayCommission = (b, pricer) => {
  const full = pricer.line(b);
  const share = b.keptPaisa === undefined || !full.grossPaisa ? 1 : Math.min(1, b.keptPaisa / full.grossPaisa);
  const basePaisa = Math.round(full.basePaisa * share);
  return { basePaisa, rate: full.rate, commissionPaisa: Math.round((basePaisa * full.rate) / 100) };
};

export async function estimateWebsiteCommission(hotelId, now = new Date()) {
  const [rows, pricer] = await Promise.all([
    Booking.aggregate([
      { $match: websiteStays(hotelId ? [hotelId] : null) },
      { $lookup: {
        from: HotelBill.collection.name, localField: '_id', foreignField: 'lines.booking',
        pipeline: [{ $match: { status: { $in: LIVE } } }, { $project: { _id: 1 } }, { $limit: 1 }],
        as: 'issuedBills',
      } },
      { $match: { 'issuedBills.0': { $exists: false } } },
      { $project: Object.fromEntries(`${COMMISSION_BOOKING_FIELDS} paymentStatus paidAmount`.split(' ').map((field) => [field, 1])) },
    ]),
    commissionPricer(now),
  ]);
  const stays = await retainedStays(rows);
  let roomPaisa = 0, commissionPaisa = 0;
  for (const booking of stays) {
    const line = stayCommission(booking, pricer);
    roomPaisa += line.basePaisa;
    commissionPaisa += line.commissionPaisa;
  }
  return { unbilled: { count: stays.length, roomAmount: roomPaisa / 100, amount: commissionPaisa / 100 }, rate: pricer.rateFor(hotelId) };
}

export function computeBill({ hotel, key, stays, pricer, settings, now = new Date() }) {
  const { start, end, daysInMonth } = periodBounds(key);
  const lines = stays.map((b) => {
    const l = stayCommission(b, pricer);
    return {
      kind: b.status === 'Cancelled' ? 'late_cancellation' : 'stay',
      keptPaisa: b.keptPaisa,
      booking: b._id,
      reference: b.confirmationCode || b.bookingId || String(b._id).slice(-8),
      guestName: b.guestInfo?.name || b.user?.fullname || 'Guest',
      checkIn: b.checkIn,
      checkOut: b.checkOut,
      paymentMethod: b.paymentMethod || '',
      roomChargePaisa: l.basePaisa,
      ratePercent: l.rate,
      commissionPaisa: l.commissionPaisa,
    };
  });
  const commissionPaisa = lines.reduce((s, l) => s + l.commissionPaisa, 0);

  // Listing fee, pro-rated from the day the hotel was approved.
  const monthly = Number.isSafeInteger(hotel.listingFeePaisa) && hotel.listingFeePaisa >= 0 ? hotel.listingFeePaisa : settings.listingFeePaisa;
  let listedDays = 0;
  if (hotel.status === 'approved' && hotel.isActive !== false) {
    const from = Math.max(start.getTime(), new Date(hotel.approvedAt || hotel.createdAt || start).getTime());
    listedDays = Math.max(0, Math.min(daysInMonth, Math.ceil((end.getTime() - from) / DAY)));
  }
  const listingFeePaisa = Math.round((monthly * listedDays) / daysInMonth);
  const vatPaisa = Math.round(((commissionPaisa + listingFeePaisa) * COMMISSION_VAT_RATE) / 100);
  const totalPaisa = commissionPaisa + listingFeePaisa + vatPaisa;
  return {
    hotel: hotel._id,
    company: hotel.company,
    hotelName: hotel.name,
    periodKey: key,
    periodStart: start,
    periodEnd: end,
    lines,
    commissionPaisa,
    listingFeePaisa,
    listingFeeMonthlyPaisa: monthly,
    listedDays,
    daysInMonth,
    vatRate: COMMISSION_VAT_RATE,
    vatPaisa,
    totalPaisa,
    status: totalPaisa > 0 ? 'due' : 'no_charge',
    issuedAt: now,
    dueAt: new Date(now.getTime() + settings.dueDays * DAY),
    email: { attempts: 0, nextAttemptAt: now },
  };
}

async function prepareBills(key, now, hotelId) {
  if (!isPeriodKey(key)) throw new AppError('Choose a valid month', 400);
  const { start, end } = periodBounds(key);
  if (end.getTime() > now.getTime()) throw new AppError('A month can be billed only after it has ended', 400);
  const [settings, pricer] = await Promise.all([getBillingSettings(), commissionPricer(new Date(end.getTime() - 1))]);
  const scope = hotelId ? [new mongoose.Types.ObjectId(String(hotelId))] : null;
  const rows = await Booking.find(websiteStays(scope, { $gte: start, $lt: end }))
    .select(`${COMMISSION_BOOKING_FIELDS} confirmationCode bookingId checkIn checkOut status paymentStatus paidAmount guestInfo user`)
    .populate('user', 'fullname').sort({ checkOut: 1 }).lean();
  const stays = await retainedStays(rows);
  const staysByHotel = new Map();
  for (const b of stays) {
    const k = String(b.hotel);
    if (!staysByHotel.has(k)) staysByHotel.set(k, []);
    staysByHotel.get(k).push(b);
  }
  const hotels = await Hotel.find({
    ...(scope && { _id: { $in: scope } }),
    $or: [
      { status: 'approved', $or: [{ approvedAt: { $lt: end } }, { approvedAt: { $exists: false }, createdAt: { $lt: end } }, { approvedAt: null, createdAt: { $lt: end } }] },
      { _id: { $in: [...staysByHotel.keys()].map((id) => new mongoose.Types.ObjectId(id)) } },
    ],
  }).select('name company status isActive approvedAt createdAt listingFeePaisa').lean();

  const build = (hotel) => computeBill({ hotel, key, stays: staysByHotel.get(String(hotel._id)) || [], pricer, settings, now });
  return { hotels, build };
}

async function issueBill(doc, session = null) {
  const replaced = await HotelBill.countDocuments({ hotel: doc.hotel, periodKey: doc.periodKey, status: 'void' }).session(session);
  const number = billNumber(doc.hotel, doc.periodKey, replaced + 1);
  const [bill] = await HotelBill.create([{ ...doc, number }], { session });
  return bill;
}

// A retry skips hotels already billed, including a partially completed month.
export async function generateBills(key, { now = new Date(), hotelId } = {}) {
  const { hotels, build } = await prepareBills(key, now, hotelId);
  const existing = new Set((await HotelBill.find({ periodKey: key, status: { $in: LIVE }, hotel: { $in: hotels.map((h) => h._id) } })
    .select('hotel').lean()).map((b) => String(b.hotel)));
  const result = { period: key, created: 0, skipped: 0, due: 0, noCharge: 0 };
  for (const hotel of hotels) {
    if (existing.has(String(hotel._id))) { result.skipped += 1; continue; }
    try {
      const doc = await issueBill(build(hotel));
      result.created += 1;
      if (doc.status === 'due') result.due += 1; else result.noCharge += 1;
    } catch (err) {
      if (err?.code !== 11000 || !await HotelBill.exists({ hotel: hotel._id, periodKey: key, status: { $in: LIVE } })) throw err;
      result.skipped += 1; // another server made it at the same moment
    }
  }
  logger.info('Hotel bills generated', result);
  return result;
}

// Replaces a bill that has not been paid with a fresh calculation (for a
// stay that was corrected after the bill went out). The old bill is voided.
export async function recalculateBill(billId, user, now = new Date()) {
  const old = await HotelBill.findById(billId);
  if (!old) throw new AppError('Bill not found', 404);
  if (!['due', 'no_charge'].includes(old.status)) throw new AppError('Only an unpaid bill with no payment pending can be recalculated', 409);
  const { hotels, build } = await prepareBills(old.periodKey, now, old.hotel);
  if (!hotels.length) throw new AppError('No replacement is available. The original bill is unchanged.', 409);
  const replacement = { ...build(hotels[0]), replaces: old._id };
  // Release the unique live slot and insert its successor in the same commit.
  const bill = await mongoose.connection.transaction(async session => {
    const voided = await HotelBill.updateOne({ _id: old._id, status: old.status },
      { $set: { status: 'void', voidedAt: now, voidedBy: user._id, voidReason: 'Recalculated' } }, { session });
    if (!voided.matchedCount) throw new AppError('This bill changed just now. Reload and try again', 409);
    return issueBill(replacement, session);
  });
  const result = { period: old.periodKey, created: 1, skipped: 0, due: Number(bill.status === 'due'), noCharge: Number(bill.status === 'no_charge') };
  return { result, bill };
}

// ── People to tell ───────────────────────────────────────────────────────
const recipientsFor = async (bill) => {
  const hotel = await Hotel.findById(bill.hotel).select('owner company contact.email').lean();
  if (!hotel) return { emails: [], userIds: [] };
  const users = await User.find({
    isActive: { $ne: false },
    $or: [
      { _id: hotel.owner },
      ...(hotel.company ? [{ company: hotel.company, companyRole: 'owner' }] : []),
      ...(hotel.company ? [{ company: hotel.company, companyRole: { $in: ['hoteladmin', 'admin'] }, assignedProperties: hotel._id }] : []),
    ],
  }).select('_id email').lean();
  const emails = [...new Set([...users.map((u) => u.email), hotel.contact?.email]
    .filter((e) => typeof e === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)).map((e) => e.trim().toLowerCase()))];
  return { emails, userIds: users.map((u) => u._id) };
};

const smtpReady = () => emailConfigured();
const appUrl = () => (process.env.CLIENT_URL || process.env.FRONTEND_URL || '').split(',')[0].trim().replace(/\/$/, '');

const notifyHotelStaff = async (bill, title, message) => {
  try {
    const { userIds } = await recipientsFor(bill);
    const { createNotificationInternal } = await import('../controllers/notificationController.js');
    await Promise.all(userIds.map((userId) => createNotificationInternal({
      userId, type: 'bill_received', title: title.slice(0, 100), message: message.slice(0, 500), priority: 'high',
      actionUrl: '/hoteladmin-dashboard#stayhaven-bills', payload: { billId: String(bill._id) },
    })));
  } catch { logger.warn('Hotel bill notification failed', { billId: String(bill._id) }); }
};

// Plain text and a simple HTML table; every value from the database is escaped.
export function billEmail(bill, settings, kind = 'issued') {
  const label = periodLabel(bill.periodKey);
  const due = nptDate(bill.dueAt);
  const subjects = {
    issued: bill.status === 'no_charge' ? `StayHaven statement for ${label}: nothing to pay` : `StayHaven bill for ${label}: ${rupees(bill.totalPaisa)} due ${due}`,
    before: `Reminder: StayHaven bill ${bill.number} is due on ${due}`,
    onDue: `StayHaven bill ${bill.number} is due today`,
    overdue: `Overdue: StayHaven bill ${bill.number}`,
    rejected: `We could not find your payment for StayHaven bill ${bill.number}`,
    paid: `Payment received for StayHaven bill ${bill.number}`,
  };
  const intro = {
    issued: bill.status === 'no_charge'
      ? `There is nothing to pay for ${label}. No stays booked through StayHaven were paid to your hotel directly, and there is no listing fee this month.`
      : `Here is your StayHaven bill for ${label}. Please pay ${rupees(bill.totalPaisa)} by ${due}.`,
    before: `A reminder that ${rupees(bill.totalPaisa)} is due on ${due}.`,
    onDue: `${rupees(bill.totalPaisa)} is due today.`,
    overdue: `${rupees(bill.totalPaisa)} was due on ${due} and has not been paid yet. Please pay as soon as you can, or reply if something on the bill is wrong.`,
    rejected: 'We checked our bank account and could not match the payment you told us about. Please check the reference and submit it again.',
    paid: `Thank you. We have received ${rupees(bill.totalPaisa)} for ${label}.`,
  }[kind];
  const rows = [
    ...bill.lines.map((l) => [`${l.reference} · ${l.guestName} · ${nptDate(l.checkIn)}–${nptDate(l.checkOut)} · ${l.kind === 'late_cancellation' ? `late cancellation, hotel kept ${rupees(l.keptPaisa || 0)}` : `paid by ${l.paymentMethod || 'direct'}`}`, `${rupees(l.roomChargePaisa)} × ${l.ratePercent}%`, rupees(l.commissionPaisa)]),
    ...(bill.listingFeePaisa > 0 ? [[`Listing fee (${bill.listedDays} of ${bill.daysInMonth} days)`, '', rupees(bill.listingFeePaisa)]] : []),
    [`VAT ${bill.vatRate}%`, '', rupees(bill.vatPaisa)],
    ['Total', '', rupees(bill.totalPaisa)],
  ];
  const payTo = settings.payTo;
  const showPay = ['issued', 'before', 'onDue', 'overdue', 'rejected'].includes(kind) && bill.status !== 'no_charge';
  const payText = !showPay ? '' : payTo
    ? `\nPay to: ${payTo.accountName}, ${payTo.bankName}${payTo.branch ? ` (${payTo.branch})` : ''}, account ${payTo.accountNumber}. Use ${bill.number} as the reference.\nThen open StayHaven Bills in your hotel dashboard and enter the transaction ID.\n`
    : '\nOpen StayHaven Bills in your hotel dashboard for payment details.\n';
  const link = appUrl() ? `${appUrl()}/hoteladmin-dashboard#stayhaven-bills` : '';
  const text = [`${bill.hotelName}`, `Bill ${bill.number}`, '', intro, '',
    ...(bill.lines.length ? ['Stays booked through StayHaven (guests paid the hotel):'] : []),
    ...rows.map((r) => `- ${r.filter(Boolean).join('  ')}`), payText, link].join('\n');
  const td = 'padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:13px';
  const html = `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111827;max-width:640px">
<p style="margin:0 0 4px;font-size:13px;color:#6b7280">${escapeHtml(bill.hotelName)} · Bill ${escapeHtml(bill.number)}</p>
<h2 style="margin:0 0 12px;font-size:20px">${escapeHtml(subjects[kind])}</h2>
<p style="font-size:14px">${escapeHtml(intro)}</p>
<table style="border-collapse:collapse;width:100%">${rows.map((r, i) => `<tr${i === rows.length - 1 ? ' style="font-weight:700"' : ''}><td style="${td}">${escapeHtml(r[0])}</td><td style="${td};color:#6b7280;white-space:nowrap">${escapeHtml(r[1])}</td><td style="${td};text-align:right;white-space:nowrap">${escapeHtml(r[2])}</td></tr>`).join('')}</table>
${showPay && payTo ? `<p style="font-size:14px;margin-top:16px"><strong>Pay to:</strong> ${escapeHtml(payTo.accountName)}, ${escapeHtml(payTo.bankName)}${payTo.branch ? ` (${escapeHtml(payTo.branch)})` : ''}<br>Account number: <strong>${escapeHtml(payTo.accountNumber)}</strong><br>Reference: <strong>${escapeHtml(bill.number)}</strong></p>` : ''}
${showPay ? '<p style="font-size:14px">After paying, open <strong>StayHaven Bills</strong> in your hotel dashboard and enter the transaction ID.</p>' : ''}
${link ? `<p><a href="${escapeHtml(link)}" style="color:#047857">Open StayHaven Bills</a></p>` : ''}
</div>`;
  return { subject: subjects[kind], text, html };
}

async function sendBillMail(bill, kind) {
  const { emails } = await recipientsFor(bill);
  if (!emails.length) throw new Error('The hotel has no email address');
  if (!smtpReady()) throw new Error('Email is not set up on the server');
  const settings = await getBillingSettings();
  const { subject, text, html } = billEmail(bill, settings, kind);
  const { sendEmail } = await import('../config/nodemailer.js');
  await sendEmail({ from: process.env.SENDER_EMAIL || process.env.SMTP_USER, to: emails.join(', '), subject, text, html,
    messageId: `<bill-${bill._id}-${kind}-${Date.now()}@stayhaven>` });
}

// Sends the bill itself. A short lease stops two servers sending it twice.
export async function deliverBill(billId, now = new Date()) {
  const bill = await HotelBill.findOneAndUpdate(
    { _id: billId, status: { $ne: 'void' }, 'email.sentAt': null, $or: [{ 'email.lockedUntil': null }, { 'email.lockedUntil': { $lte: now } }] },
    { $set: { 'email.lockedUntil': new Date(now.getTime() + 5 * 60000) }, $inc: { 'email.attempts': 1 } },
    { new: true },
  );
  if (!bill) return { sent: false, reason: 'already sent or in progress' };
  try {
    await sendBillMail(bill, 'issued');
    await HotelBill.updateOne({ _id: bill._id }, { $set: { 'email.sentAt': new Date(), 'email.lockedUntil': null, 'email.lastError': null, 'email.nextAttemptAt': null } });
    return { sent: true };
  } catch (err) {
    // Back off: 15 min, 1 h, 6 h, then daily.
    const wait = [15, 60, 360][bill.email.attempts - 1] ?? 1440;
    await HotelBill.updateOne({ _id: bill._id }, { $set: { 'email.lockedUntil': null, 'email.lastError': String(err.message || err).slice(0, 200), 'email.nextAttemptAt': new Date(now.getTime() + wait * 60000) } });
    return { sent: false, reason: err.message };
  }
}

// Marks a resend: clears sentAt so the next delivery sends it again.
export async function resendBill(billId) {
  const bill = await HotelBill.findOneAndUpdate({ _id: billId, status: { $ne: 'void' } },
    { $set: { 'email.sentAt': null, 'email.nextAttemptAt': new Date(), 'email.lockedUntil': null } }, { new: true });
  if (!bill) throw new AppError('Bill not found', 404);
  return deliverBill(bill._id);
}

const REMINDERS = [
  { field: 'beforeDueAt', kind: 'before', when: (b, now) => now >= b.dueAt.getTime() - 3 * DAY && now < b.dueAt.getTime() },
  { field: 'onDueAt', kind: 'onDue', when: (b, now) => now >= b.dueAt.getTime() && now < b.dueAt.getTime() + DAY },
  { field: 'overdueAt', kind: 'overdue', when: (b, now) => now >= b.dueAt.getTime() + DAY },
];

// Reminders go once each. A late run skips the reminders whose moment passed.
export async function sendReminders(now = new Date(), limit = 20) {
  const t = now.getTime();
  const bills = await HotelBill.find({ status: 'due', dueAt: { $lte: new Date(t + 3 * DAY) }, 'email.sentAt': { $ne: null },
    $or: REMINDERS.map((r) => ({ [`reminders.${r.field}`]: null })) }).limit(limit);
  let sent = 0;
  for (const bill of bills) {
    const step = REMINDERS.find((r) => !bill.reminders?.[r.field] && r.when(bill, t));
    if (!step) continue;
    const earlier = REMINDERS.slice(0, REMINDERS.indexOf(step)).filter((r) => !bill.reminders?.[r.field]);
    const set = { [`reminders.${step.field}`]: now, ...Object.fromEntries(earlier.map((r) => [`reminders.${r.field}`, now])) };
    const claimed = await HotelBill.findOneAndUpdate({ _id: bill._id, status: 'due', [`reminders.${step.field}`]: null }, { $set: set }, { new: true });
    if (!claimed) continue;
    const { subject } = billEmail(claimed, await getBillingSettings(), step.kind);
    await notifyHotelStaff(claimed, subject, `Bill ${claimed.number}: ${rupees(claimed.totalPaisa)}, due ${nptDate(claimed.dueAt)}.`);
    if (step.kind === 'overdue') {
      const { notifySuperadmins } = await import('../controllers/notificationController.js');
      await notifySuperadmins({ type: 'payment_failed', title: `Overdue hotel bill: ${claimed.hotelName}`.slice(0, 100),
        message: `${claimed.number} for ${periodLabel(claimed.periodKey)}: ${rupees(claimed.totalPaisa)} was due on ${nptDate(claimed.dueAt)}.`,
        priority: 'high', actionUrl: '/hotel-billing' }).catch(() => {});
    }
    try { await sendBillMail(claimed, step.kind); sent += 1; }
    catch (err) { logger.warn('Bill reminder email not sent', { billId: String(claimed._id), reason: err.message }); }
  }
  return sent;
}

// Runs from the background worker every minute; cheap when there is nothing to do.
export async function hotelBillingTick(now = new Date()) {
  if (mongoose.connection.readyState !== 1) return;
  const key = previousPeriodKey(now);
  const settings = await getBillingSettings();
  if (!settings.lastGeneratedPeriod) {
    // First run on this database: start with the current month instead of
    // surprising hotels with a bill for a month before billing existed.
    await PlatformSettings.updateOne({ _id: 'singleton' }, { $set: { 'hotelBilling.lastGeneratedPeriod': key } }, { upsert: true });
    logger.info('Hotel billing starts; the first automatic bills cover the current month', { skipped: key });
  } else {
    let last = settings.lastGeneratedPeriod;
    if (!isPeriodKey(last)) throw new Error('Invalid hotel billing checkpoint');
    while (last < key) {
      const [year, month] = last.split('-').map(Number);
      const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7);
      await generateBills(next, { now });
      // A concurrent worker may already have advanced beyond this month.
      const saved = await PlatformSettings.updateOne({ _id: 'singleton', 'hotelBilling.lastGeneratedPeriod': last },
        { $set: { 'hotelBilling.lastGeneratedPeriod': next } });
      if (!saved.matchedCount) break;
      last = next;
    }
  }
  const pending = await HotelBill.find({ status: { $ne: 'void' }, 'email.sentAt': null, 'email.nextAttemptAt': { $lte: now } })
    .select('_id').sort({ 'email.nextAttemptAt': 1 }).limit(20).lean();
  for (const b of pending) await deliverBill(b._id, now);
  await sendReminders(now);
}

// ── Payments ─────────────────────────────────────────────────────────────
const PAY_METHODS = ['bank-transfer', 'qr', 'cash', 'other'];
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[<>]/g, '').trim().slice(0, max) : '');

// The hotel says it has paid: the bill waits for a superadmin to confirm.
export async function submitHotelPayment(bill, user, body, now = new Date()) {
  const method = PAY_METHODS.includes(body?.method) ? body.method : null;
  const reference = clean(body?.reference, 60);
  const note = clean(body?.note, 300);
  if (!method) throw new AppError('Choose how you paid', 400);
  if (!/^[A-Za-z0-9][A-Za-z0-9 ._/-]{3,59}$/.test(reference)) throw new AppError('Enter the transaction ID from your receipt (at least 4 characters)', 400);
  const updated = await HotelBill.findOneAndUpdate({ _id: bill._id, status: 'due' },
    { $set: { status: 'payment_submitted', payment: { method, reference, note, submittedAt: now, submittedBy: user._id } } }, { new: true });
  if (!updated) {
    const current = await HotelBill.findById(bill._id).select('status').lean();
    throw new AppError(current?.status === 'payment_submitted' ? 'A payment for this bill is already waiting for StayHaven to confirm'
      : current?.status === 'paid' ? 'This bill is already paid' : 'This bill can no longer be paid', 409);
  }
  const { notifySuperadmins } = await import('../controllers/notificationController.js');
  await notifySuperadmins({ type: 'payment_received', title: `Hotel bill payment to check: ${updated.hotelName}`.slice(0, 100),
    message: `${updated.number}: ${rupees(updated.totalPaisa)} by ${method}, reference ${reference}.`, priority: 'medium', actionUrl: '/hotel-billing' }).catch(() => {});
  return updated;
}

export async function confirmPayment(billId, user, body = {}, now = new Date()) {
  const bill = await HotelBill.findById(billId);
  if (!bill) throw new AppError('Bill not found', 404);
  if (!['due', 'payment_submitted'].includes(bill.status)) throw new AppError(bill.status === 'paid' ? 'This bill is already paid' : 'This bill cannot be marked paid', 409);
  const set = { status: 'paid', 'payment.confirmedAt': now, 'payment.confirmedBy': user._id };
  if (bill.status === 'due') {
    // Paid without the hotel telling us first (e.g. seen on the bank statement).
    const method = PAY_METHODS.includes(body.method) ? body.method : 'bank-transfer';
    const reference = clean(body.reference, 60);
    if (reference.length < 4) throw new AppError('Enter the transaction ID you see on the bank statement', 400);
    Object.assign(set, { 'payment.method': method, 'payment.reference': reference, 'payment.note': clean(body.note, 300) });
  }
  const updated = await HotelBill.findOneAndUpdate({ _id: bill._id, status: bill.status }, { $set: set }, { new: true });
  if (!updated) throw new AppError('This bill changed just now. Reload and try again', 409);
  await notifyHotelStaff(updated, `StayHaven bill ${updated.number} paid`, `We received ${rupees(updated.totalPaisa)} for ${periodLabel(updated.periodKey)}. Thank you.`);
  sendBillMail(updated, 'paid').catch((err) => logger.warn('Paid receipt email not sent', { billId: String(updated._id), reason: err.message }));
  return { before: bill.toObject(), bill: updated };
}

export async function rejectPayment(billId, user, reason, now = new Date()) {
  const why = clean(reason, 300);
  if (why.length < 5) throw new AppError('Tell the hotel what was wrong (at least 5 characters)', 400);
  const bill = await HotelBill.findById(billId);
  if (!bill) throw new AppError('Bill not found', 404);
  if (bill.status !== 'payment_submitted') throw new AppError('Only a payment waiting for confirmation can be sent back', 409);
  const updated = await HotelBill.findOneAndUpdate({ _id: bill._id, status: 'payment_submitted' }, {
    $set: { status: 'due', payment: {} },
    $push: { rejections: { at: now, by: user._id, reference: bill.payment?.reference, reason: why } },
  }, { new: true });
  if (!updated) throw new AppError('This bill changed just now. Reload and try again', 409);
  await notifyHotelStaff(updated, `Payment not found for ${updated.number}`, why);
  sendBillMail(updated, 'rejected').catch((err) => logger.warn('Payment-not-found email not sent', { billId: String(updated._id), reason: err.message }));
  return { before: bill.toObject(), bill: updated };
}

export async function voidBill(billId, user, reason, now = new Date()) {
  const why = clean(reason, 300);
  if (why.length < 5) throw new AppError('Give a reason for cancelling this bill (at least 5 characters)', 400);
  const bill = await HotelBill.findById(billId);
  if (!bill) throw new AppError('Bill not found', 404);
  if (!['due', 'payment_submitted', 'no_charge'].includes(bill.status)) throw new AppError(bill.status === 'paid' ? 'A paid bill cannot be cancelled' : 'This bill is already cancelled', 409);
  const updated = await HotelBill.findOneAndUpdate({ _id: bill._id, status: bill.status },
    { $set: { status: 'void', voidedAt: now, voidedBy: user._id, voidReason: why } }, { new: true });
  if (!updated) throw new AppError('This bill changed just now. Reload and try again', 409);
  return { before: bill.toObject(), bill: updated };
}

// Shape sent to screens (both superadmin and hotel).
export const billView = (b, { now = new Date() } = {}) => ({
  _id: b._id,
  number: b.number,
  hotel: b.hotel?._id ? { _id: b.hotel._id, name: b.hotel.name } : { _id: b.hotel, name: b.hotelName },
  hotelName: b.hotelName,
  periodKey: b.periodKey,
  periodLabel: periodLabel(b.periodKey),
  lines: (b.lines || []).map((l) => ({
    booking: l.booking, reference: l.reference, guestName: l.guestName, checkIn: l.checkIn, checkOut: l.checkOut,
    paymentMethod: l.paymentMethod, roomCharge: l.roomChargePaisa / 100, ratePercent: l.ratePercent, commission: l.commissionPaisa / 100,
    kind: l.kind || 'stay', kept: l.keptPaisa != null ? l.keptPaisa / 100 : null,
  })),
  commission: b.commissionPaisa / 100,
  listingFee: b.listingFeePaisa / 100,
  listingFeeMonthly: b.listingFeeMonthlyPaisa / 100,
  listedDays: b.listedDays,
  daysInMonth: b.daysInMonth,
  vatRate: b.vatRate,
  vat: b.vatPaisa / 100,
  total: b.totalPaisa / 100,
  status: b.status,
  overdue: b.status === 'due' && new Date(b.dueAt).getTime() < now.getTime(),
  issuedAt: b.issuedAt,
  dueAt: b.dueAt,
  email: { sentAt: b.email?.sentAt || null, lastError: b.email?.sentAt ? null : b.email?.lastError || null, attempts: b.email?.attempts || 0 },
  payment: b.payment?.method ? b.payment : null,
  rejections: b.rejections || [],
  voidReason: b.voidReason || null,
  createdAt: b.createdAt,
});
