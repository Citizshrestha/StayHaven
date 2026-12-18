// One bill per stay: the room and every room-service bill of the stay, with
// VAT shown on its own. Before check-out it prints as the guest folio (not a
// tax invoice). At check-out it is issued once as the tax invoice, with the
// next number of the hotel's series for the fiscal year (see
// models/taxInvoice.schema.js for what an issued invoice may still change).

import mongoose from 'mongoose';
import { Booking } from '../models/booking.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { Company } from '../models/company.schema.js';
import { Guest } from '../models/guest.schema.js';
import { Invoice } from '../models/invoice.schema.js';
import { DiningSession } from '../models/diningSession.schema.js';
import { Order } from '../models/order.schema.js';
import { PaymentTransaction } from '../models/paymentTransaction.schema.js';
import { ActivityLog } from '../models/activityLog.schema.js';
import { TaxInvoice, TaxInvoiceCounter } from '../models/taxInvoice.schema.js';
import { AppError } from '../middleware/errorHandler.js';
import { computeTotals, round2 } from './diningBilling.js';
import { getBookingTaxRate } from './bookingTax.js';
import { stayNights } from '../utils/stayNights.js';
import { amountInWords } from '../utils/amountInWords.js';
import { toBs, fiscalYearOf, formatBs, DEFAULT_TIME_ZONE } from '../utils/nepaliCalendar.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('TaxInvoice');

// ── Tax details (Billing settings) ───────────────────────────────────────────

/** A PAN is 9 digits. "PAN-601234567" and "601 234 567" are read as 601234567. */
export const cleanPan = (value) => String(value ?? '').replace(/\D/g, '');
export const isValidPan = (value) => /^\d{9}$/.test(String(value ?? ''));
const cleanText = (value, max) => (typeof value === 'string' ? value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '');
export const cleanPrefix = (value) => String(value ?? '').trim().toUpperCase();

/** Checks the Billing settings form. Returns { details } or { error }. */
export function parseTaxDetails(body = {}) {
  const legalName = cleanText(body.legalName, 200);
  const address = cleanText(body.address, 300);
  const rawPan = String(body.pan ?? '').trim();
  const pan = cleanPan(rawPan);
  const prefix = cleanPrefix(body.prefix);
  if (rawPan && !isValidPan(pan)) return { error: 'A PAN has 9 digits.' };
  if (prefix && !/^[A-Z0-9]{1,10}$/.test(prefix)) return { error: 'The invoice prefix can only use letters and numbers (up to 10).' };
  if (!legalName) return { error: 'Enter the registered business name.' };
  if (!pan) return { error: 'Enter the PAN.' };
  if (!address) return { error: 'Enter the address to print on invoices.' };
  return { details: { legalName, pan, address, prefix } };
}

// "Chaksibari Marg, Thamel" + "Kathmandu"; the city is left out when the street address already names it.
const hotelAddress = (hotel) => {
  const street = String(hotel?.location?.address || '').trim();
  const city = String(hotel?.location?.city || '').trim();
  if (!city || street.toLowerCase().split(/[\s,]+/).includes(city.toLowerCase())) return street;
  return [street, city].filter(Boolean).join(', ');
};

/**
 * The seller printed on the invoice: the hotel's own tax details, falling back
 * to the company's legal name and PAN and the hotel's address.
 */
export function sellerFor(hotel, company) {
  const own = hotel?.taxInvoice || {};
  const companyPan = cleanPan(company?.taxId);
  return {
    name: hotel?.name || company?.name || 'Hotel',
    legalName: own.legalName || company?.legalName || hotel?.name || '',
    address: own.address || hotelAddress(hotel),
    pan: isValidPan(own.pan) ? own.pan : (isValidPan(companyPan) ? companyPan : ''),
    phone: hotel?.contact?.phone || '',
    email: hotel?.contact?.email || '',
  };
}

/**
 * The prefix in front of the hotel's invoice numbers. Hotels sharing one PAN
 * must not issue the same number, so only the oldest hotel of a shared PAN may
 * go without a prefix: any other hotel with no prefix of its own gets an
 * automatic one from its id ("H14CC") until an admin sets one.
 */
export async function invoicePrefixFor(hotel, company) {
  const own = cleanPrefix(hotel?.taxInvoice?.prefix);
  if (/^[A-Z0-9]{1,10}$/.test(own)) return own;
  const pan = sellerFor(hotel, company).pan;
  if (!pan || !hotel?.company) return '';
  // Deleted hotels count too: their invoices keep their numbers.
  const siblings = await Hotel.find({ company: hotel.company, _id: { $ne: hotel._id } }).select('name location taxInvoice').lean();
  const samePan = siblings.filter((h) => sellerFor(h, company).pan === pan);
  if (!samePan.some((h) => String(h._id) < String(hotel._id))) return '';
  const id = String(hotel._id).toUpperCase();
  const short = `H${id.slice(-4)}`;
  const taken = new Set(samePan.flatMap((h) => [cleanPrefix(h.taxInvoice?.prefix), `H${String(h._id).toUpperCase().slice(-4)}`]));
  return taken.has(short) ? `H${id.slice(-8)}` : short;
}

/** What the Billing settings card shows: the saved details, and what prints today. */
export function taxDetailsView(hotel, company, { prefixInUse = null } = {}) {
  const own = hotel?.taxInvoice || {};
  const seller = sellerFor(hotel, company);
  return {
    saved: Boolean(own.updatedAt),
    legalName: own.legalName || '',
    pan: own.pan || '',
    address: own.address || '',
    prefix: own.prefix || '',
    updatedAt: own.updatedAt || null,
    effective: { legalName: seller.legalName, pan: seller.pan, address: seller.address, prefix: prefixInUse ?? cleanPrefix(own.prefix) },
    defaults: { legalName: company?.legalName || hotel?.name || '', pan: isValidPan(cleanPan(company?.taxId)) ? cleanPan(company?.taxId) : '', address: hotelAddress(hotel) },
    missing: [!seller.pan && 'PAN', !seller.legalName && 'registered name', !seller.address && 'address'].filter(Boolean),
  };
}

/** Bill-to details from the desk. Returns { billTo } (fields may be empty) or { error }. */
export function parseBillTo(body = {}) {
  const name = cleanText(body.name, 200);
  const address = cleanText(body.address, 300);
  const rawPan = String(body.pan ?? '').trim();
  const pan = cleanPan(rawPan);
  if (rawPan && !isValidPan(pan)) return { error: "The buyer's PAN has 9 digits." };
  if ((pan || address) && !name) return { error: 'Enter the name the invoice is made out to.' };
  return { billTo: { name, address, pan } };
}

// ── The stay's bill ──────────────────────────────────────────────────────────

const METHOD_LABELS = {
  cash: 'Cash', card: 'Card', 'credit-card': 'Card', 'debit-card': 'Card', 'Credit Card': 'Card', 'Debit Card': 'Card',
  'bank-transfer': 'Bank transfer', bank: 'Bank transfer', 'Bank Transfer': 'Bank transfer',
  khalti: 'Khalti', 'khalti-mock': 'Khalti', esewa: 'eSewa', 'esewa-mock': 'eSewa',
  upi: 'UPI', UPI: 'UPI', online: 'Online', 'Online Payment': 'Online', Cash: 'Cash',
};
const methodLabel = (m) => METHOD_LABELS[m] || (m ? String(m) : 'Other');
const MONEY_IN = ['captured', 'settled', 'refund-requested', 'refund-approved', 'refund-failed', 'refund-uncertain', 'refund-review', 'refunded', 'disputed', 'resolved'];

const money = (n) => round2(n);
const idOf = (v) => (v && typeof v === 'object' && v._id ? v._id : v);

/** Room charge split into list price, discount, taxable amount and VAT. */
async function roomCharge(booking, roomInvoices) {
  const total = money(booking.totalAmount);
  const nights = booking.durationNights || stayNights(booking.checkIn, booking.checkOut) || 1;
  const q = booking.priceBreakdown;
  let taxable;
  let vat;
  let rate;
  let discount = 0;
  let discountPercent = null;
  if (q?.totalPaisa != null && Math.round(total * 100) === Math.round(q.totalPaisa)) {
    taxable = q.subtotalPaisa / 100;
    vat = q.taxPaisa / 100;
    rate = Number(q.taxRate) || 0;
    if (q.discountPaisa > 0 && q.listPricePaisa != null && q.listPricePaisa - q.discountPaisa === q.subtotalPaisa) {
      discount = q.discountPaisa / 100;
      discountPercent = q.discountPercent ?? null;
    }
  } else {
    // Older stays: the stored room invoice's split, or the booking tax rate.
    const inv = roomInvoices.find((i) => i.status !== 'refunded' && Math.abs((Number(i.charges?.total) || 0) - total) < 0.01 && Number(i.charges?.taxRate) > 0);
    rate = inv ? Number(inv.charges.taxRate) : (q?.taxRate ?? await getBookingTaxRate().catch(() => 13));
    taxable = money(total / (1 + rate / 100));
    vat = money(total - taxable);
  }
  const listPrice = money(taxable + discount);
  return { total, taxable: money(taxable), vat: money(vat), rate, discount: money(discount), discountPercent, listPrice, nights, nightly: money(listPrice / nights) };
}

/** Room-service bills of the stay, with their orders and computed totals. */
async function roomServiceBills(booking, dbSession) {
  const sessions = await DiningSession.find({ booking: booking._id, type: 'roomService', status: { $in: ['open', 'closed'] } })
    .sort({ openedAt: 1 }).session(dbSession || null).lean();
  const out = [];
  for (const s of sessions) {
    const orders = await Order.find({ session: s._id }).select('status items createdAt').sort({ createdAt: 1 }).session(dbSession || null).lean();
    const totals = computeTotals({ orders, charges: s.charges, discount: s.discount, payments: s.payments, refunds: s.refunds });
    if (totals.total <= 0 && totals.paid <= 0) continue;
    out.push({ session: s, orders: orders.filter((o) => o.status !== 'cancelled'), totals });
  }
  return out;
}

/**
 * Everything on the stay's bill, computed now: lines, discounts, VAT per rate,
 * totals, payments, paid and balance. Used for the guest folio before
 * check-out and as the content of the tax invoice at issue.
 */
export async function buildStayBill(booking, { hotel, company, dbSession = null } = {}) {
  hotel = hotel || await Hotel.findById(idOf(booking.hotel)).lean();
  company = company || await Company.findById(booking.company).select('name legalName taxId settings.timezone').lean();
  const room = booking.room && typeof booking.room === 'object' && booking.room.roomNumber !== undefined ? booking.room : null;
  const roomInvoices = await Invoice.find({ booking: booking._id }).session(dbSession || null).lean();
  const rc = await roomCharge(booking, roomInvoices);
  const rsBills = await roomServiceBills(booking, dbSession);

  const lines = [];
  const discounts = [];
  const vatByRate = new Map();
  const addVat = (rate, taxable, vat) => {
    const row = vatByRate.get(rate) || { rate, taxable: 0, vat: 0 };
    row.taxable = money(row.taxable + taxable);
    row.vat = money(row.vat + vat);
    vatByRate.set(rate, row);
  };

  const roomName = room?.roomName || room?.type || 'Room';
  lines.push({
    kind: 'room',
    description: `Accommodation: ${roomName}${room?.roomNumber ? `, Room ${room.roomNumber}` : ''}`,
    quantity: rc.nights,
    unit: rc.nights === 1 ? 'night' : 'nights',
    rate: rc.nightly,
    amount: rc.listPrice,
    vatRate: rc.rate,
  });
  if (rc.discount > 0) discounts.push({ description: `Member discount${rc.discountPercent ? ` (${rc.discountPercent}%)` : ''} on the room`, amount: rc.discount });
  addVat(rc.rate, rc.taxable, rc.vat);

  let nonTaxable = 0;
  const serviceByRate = new Map();
  for (const { session, orders, totals } of rsBills) {
    const rate = Number(session.charges?.taxRate) || 0;
    // Same dish at the same price within one bill is one line.
    const items = new Map();
    for (const order of orders) {
      for (const item of order.items || []) {
        const price = money(item.price);
        const key = `${item.name}\u0000${price}`;
        const row = items.get(key) || { name: item.name, price, quantity: 0 };
        row.quantity += Number(item.quantity) || 0;
        items.set(key, row);
      }
    }
    for (const row of items.values()) {
      lines.push({ kind: 'roomService', description: `Room service: ${row.name}`, quantity: row.quantity, unit: 'item', rate: row.price, amount: money(row.price * row.quantity), vatRate: rate });
    }
    if (totals.discount > 0) discounts.push({ description: session.discount?.reason ? `Room service discount (${String(session.discount.reason).slice(0, 80)})` : 'Room service discount', amount: totals.discount });
    if (totals.serviceCharge > 0) {
      const scRate = Number(session.charges?.serviceChargeRate) || 0;
      const taxed = session.charges?.taxOnServiceCharge !== false;
      const key = `${scRate}:${taxed}:${rate}`;
      const row = serviceByRate.get(key) || { scRate, taxed, rate, amount: 0 };
      row.amount = money(row.amount + totals.serviceCharge);
      serviceByRate.set(key, row);
      if (!taxed) nonTaxable = money(nonTaxable + totals.serviceCharge);
    }
    const base = money(totals.subtotal - totals.discount + (session.charges?.taxOnServiceCharge !== false ? totals.serviceCharge : 0));
    addVat(rate, base, totals.tax);
  }
  for (const row of serviceByRate.values()) {
    lines.push({ kind: 'serviceCharge', description: `Service charge ${row.scRate}% on room service${row.taxed ? '' : ' (no VAT)'}`, quantity: 1, unit: '', rate: row.amount, amount: row.amount, vatRate: row.taxed ? row.rate : 0 });
  }

  const vat = [...vatByRate.values()].filter((v) => v.taxable > 0 || v.vat > 0);
  const gross = money(lines.reduce((s, l) => s + l.amount, 0));
  const discount = money(discounts.reduce((s, d) => s + d.amount, 0));
  // Sales at a 0% rate are not taxable sales.
  const zeroRated = vat.filter((v) => !(v.rate > 0)).reduce((s, v) => s + v.taxable, 0);
  const taxable = money(vat.filter((v) => v.rate > 0).reduce((s, v) => s + v.taxable, 0));
  const vatTotal = money(vat.reduce((s, v) => s + v.vat, 0));
  nonTaxable = money(nonTaxable + zeroRated);
  const total = money(rc.total + rsBills.reduce((s, b) => s + b.totals.total, 0));

  // Money received: the room as check-out sees it (invoice balances, else the booking), room service from its bills.
  let roomBalance;
  if (roomInvoices.length) roomBalance = roomInvoices.reduce((s, inv) => s + (inv.status === 'cancelled' ? 0 : Math.max(0, Number(inv.balance) || 0)), 0);
  else roomBalance = booking.paymentStatus === 'paid' ? 0 : Math.max(0, rc.total - (Number(booking.paidAmount) || 0));
  const roomPaid = money(Math.max(0, rc.total - roomBalance));
  const rsPaid = money(rsBills.reduce((s, b) => s + (b.totals.paid - b.totals.refunded), 0));
  const paid = money(roomPaid + rsPaid);

  // Paid by method, less money handed back.
  const methods = new Map();
  const addMethod = (method, amount) => methods.set(methodLabel(method), money((methods.get(methodLabel(method)) || 0) + amount));
  const roomMoney = await PaymentTransaction.find({
    booking: booking._id, diningSession: null, order: null,
    $or: [{ type: 'capture', status: { $in: MONEY_IN } }, { type: 'refund', status: 'refunded' }],
  }).select('type method amount refundOf').session(dbSession || null).lean();
  const captureMethod = new Map(roomMoney.filter((t) => t.type === 'capture').map((t) => [String(t._id), t.method]));
  for (const t of roomMoney) {
    if (t.type === 'capture') addMethod(t.method, Number(t.amount) || 0);
    else addMethod(captureMethod.get(String(t.refundOf)) || t.method, -(Number(t.amount) || 0));
  }
  if (!roomMoney.some((t) => t.type === 'capture') && roomPaid > 0) addMethod(booking.paymentMethod, roomPaid);
  for (const { session } of rsBills) {
    const byPayment = new Map((session.payments || []).map((p) => [String(p._id), p.method]));
    for (const p of session.payments || []) addMethod(p.method, Number(p.amount) || 0);
    for (const r of session.refunds || []) addMethod(byPayment.get(String(r.payment)) || r.method, -(Number(r.amount) || 0));
  }

  return {
    seller: sellerFor(hotel, company),
    stay: {
      bookingRef: booking.confirmationCode || booking.bookingId || String(booking._id),
      roomNumber: room?.roomNumber ? String(room.roomNumber) : '',
      roomType: roomName,
      checkIn: booking.checkIn,
      checkOut: booking.checkOut,
      nights: rc.nights,
      adults: booking.guests?.adults ?? null,
      children: booking.guests?.children ?? null,
    },
    lines,
    discounts,
    vat,
    totals: { gross, discount, taxable, nonTaxable, vat: vatTotal, total, inWords: amountInWords(total) },
    payments: [...methods.entries()].filter(([, amount]) => Math.abs(amount) >= 0.01).map(([method, amount]) => ({ method, amount })),
    paid,
    balance: money(total - paid),
    sources: { roomInvoices: roomInvoices.map((i) => i._id), diningSessions: rsBills.map((b) => b.session._id) },
  };
}

/** Who the invoice is made out to: the desk's bill-to details, else the guest. */
async function buyerFor(booking, dbSession) {
  const billTo = booking.billTo || {};
  if (billTo.name) return { name: billTo.name, address: billTo.address || '', pan: isValidPan(billTo.pan) ? billTo.pan : '' };
  const guest = booking.guest ? await Guest.findById(idOf(booking.guest)).select('fullName country phone').session(dbSession || null).lean() : null;
  return {
    name: booking.guestInfo?.name || guest?.fullName || 'Guest',
    address: guest?.country || '',
    pan: '',
  };
}

const actorName = (actor) => actor?.fullname || actor?.name || actor?.username || '';

// ── Issue, cancel, print ─────────────────────────────────────────────────────

/**
 * Issues the stay's tax invoice, or returns the one already issued.
 * Only a checked-out stay gets one. Returns { invoice, created }.
 */
export async function issueStayInvoice(bookingId, { actor = null, now = null } = {}) {
  const already = await TaxInvoice.findOne({ booking: bookingId, status: 'issued' });
  if (already) return { invoice: already, created: false };

  const booking = await Booking.findById(bookingId).populate('room', 'roomNumber roomName type').lean();
  if (!booking) throw new AppError('Booking not found', 404);
  if (booking.status !== 'Checked-Out') {
    throw new AppError('The tax invoice is issued at check-out. Until then, print the guest folio.', 409);
  }
  const [hotel, company] = await Promise.all([
    Hotel.findById(booking.hotel).lean(),
    Company.findById(booking.company).select('name legalName taxId settings.timezone').lean(),
  ]);
  if (!hotel) throw new AppError('Hotel not found', 404);

  const bill = await buildStayBill(booking, { hotel, company });
  const buyer = await buyerFor(booking);
  return persistInvoice({ source: { booking: booking._id }, companyId: booking.company,
    guest: idOf(booking.guest), hotel, company, bill, buyer, actor, now });
}

// Closed walk-in receipts have their own source and share the hotel's invoice series.
export async function issueRestaurantInvoice({ hotelId, receiptNumber, buyer, actor }) {
  const session = await DiningSession.findOne({
    hotel: hotelId, receiptNumber, status: 'closed', type: { $in: ['dineIn', 'takeaway'] }, booking: null,
  }).lean();
  if (!session) throw new AppError('Closed restaurant receipt not found at this hotel.', 404);
  const source = { diningSession: session._id };
  const existing = await TaxInvoice.findOne({ ...source, status: 'issued' });
  if (existing) return { invoice: existing, created: false };

  const hotel = await Hotel.findById(hotelId).lean();
  if (!hotel || (session.company && String(session.company) !== String(hotel.company))) {
    throw new AppError('Hotel not found.', 404);
  }
  const company = await Company.findById(hotel.company).select('name legalName taxId settings.timezone').lean();
  const missing = taxDetailsView(hotel, company).missing;
  if (missing.length) throw new AppError('Complete the hotel tax settings first: ' + missing.join(', '), 409);
  const orders = await Order.find({ session: session._id, hotel: hotelId, status: { $ne: 'cancelled' } })
    .select('items status').sort({ createdAt: 1 }).lean();
  const t = computeTotals({ orders, charges: session.charges, discount: session.discount,
    payments: session.payments, refunds: session.refunds });
  if (t.total <= 0 || t.balance !== 0 || ['subtotal', 'discount', 'serviceCharge', 'tax', 'total']
    .some((key) => session.totals?.[key] !== t[key])) {
    throw new AppError('Check the receipt totals and any refunds before invoicing.', 409);
  }
  const rate = session.charges?.taxRate || 0;
  const serviceTaxed = session.charges?.taxOnServiceCharge !== false;
  const taxable = rate ? money(t.subtotal - t.discount + (serviceTaxed ? t.serviceCharge : 0)) : 0;
  const nonTaxable = money(t.total - taxable - t.tax);
  const lines = orders.flatMap((o) => o.items.map((item) => ({
    kind: 'restaurant', description: item.name, quantity: item.quantity, unit: 'item',
    rate: item.price, amount: money(item.price * item.quantity), vatRate: rate,
  })));
  if (t.serviceCharge) lines.push({ kind: 'serviceCharge', description: 'Restaurant service charge',
    quantity: 1, rate: t.serviceCharge, amount: t.serviceCharge, vatRate: serviceTaxed ? rate : 0 });
  const bill = {
    receiptNumber, seller: sellerFor(hotel, company), lines,
    discounts: t.discount ? [{ description: 'Restaurant discount', amount: t.discount }] : [],
    vat: rate ? [{ rate, taxable, vat: t.tax }] : [],
    totals: { gross: money(t.subtotal + t.serviceCharge), discount: t.discount, taxable, nonTaxable,
      vat: t.tax, total: t.total, inWords: amountInWords(t.total) },
    payments: [...session.payments, ...session.refunds.map((r) => ({ method: r.method, amount: -r.amount }))]
      .map((p) => ({ method: methodLabel(p.method), amount: p.amount })),
    paid: money(t.paid - t.refunded), balance: 0, sources: { diningSessions: [session._id] },
  };
  return persistInvoice({ source, companyId: hotel.company, hotel, company, bill, buyer, actor });
}

async function persistInvoice({ source, companyId, guest, hotel, company, bill, buyer, actor, now }) {
  const issuedAt = now ? new Date(now) : new Date();
  const bs = toBs(issuedAt, company?.settings?.timezone || DEFAULT_TIME_ZONE);
  const fiscalYear = fiscalYearOf(bs).label;
  const prefix = await invoicePrefixFor(hotel, company);

  // The counter exists before the transaction, so two first invoices of a
  // year don't both try to create it.
  await TaxInvoiceCounter.updateOne({ hotel: hotel._id, fiscalYear }, { $setOnInsert: { seq: 0 } }, { upsert: true })
    .catch((err) => { if (err?.code !== 11000) throw err; });

  const dbSession = await mongoose.startSession();
  let invoice = null;
  let created = false;
  try {
    await dbSession.withTransaction(async () => {
      invoice = await TaxInvoice.findOne({ ...source, status: 'issued' }).session(dbSession);
      created = false;
      if (invoice) return;
      const replaced = await TaxInvoice.findOne({ ...source, status: 'cancelled' })
        .sort({ cancelledAt: -1 }).select('number').session(dbSession).lean();
      const counter = await TaxInvoiceCounter.findOneAndUpdate({ hotel: hotel._id, fiscalYear }, { $inc: { seq: 1 } }, { returnDocument: 'after', session: dbSession });
      const serial = counter.seq;
      [invoice] = await TaxInvoice.create([{
        hotel: hotel._id,
        company: companyId,
        ...source,
        receiptNumber: bill.receiptNumber,
        guest: guest || undefined,
        number: `${prefix ? `${prefix}-` : ''}${fiscalYear}-${String(serial).padStart(4, '0')}`,
        fiscalYear,
        serial,
        prefix,
        title: bill.totals.vat > 0 ? 'TAX INVOICE' : 'INVOICE',
        issuedAt,
        issuedBs: bs,
        issuedDateBs: formatBs(bs),
        issuedBy: actor?._id,
        issuedByName: actorName(actor) || (actor ? '' : 'StayHaven (automatic check-out)'),
        seller: bill.seller,
        buyer,
        stay: bill.stay,
        lines: bill.lines,
        discounts: bill.discounts,
        vat: bill.vat,
        totals: bill.totals,
        payments: bill.payments,
        paid: bill.paid,
        balance: bill.balance,
        sources: bill.sources,
        replaces: replaced?._id,
        replacesNumber: replaced?.number,
      }], { session: dbSession });
      created = true;
    });
  } catch (err) {
    if (err?.code === 11000) {
      const winner = await TaxInvoice.findOne({ ...source, status: 'issued' });
      if (winner) return { invoice: winner, created: false };
    }
    throw err;
  } finally {
    await dbSession.endSession();
  }

  if (created) {
    await ActivityLog.create({
      hotel: hotel._id, company: companyId,
      entityType: 'invoice', entityId: invoice.number,
      action: 'tax-invoice-issued',
      description: `Tax invoice ${invoice.number} issued to ${buyer.name} for Rs ${invoice.totals.total.toFixed(2)}${invoice.replacesNumber ? ` (replaces ${invoice.replacesNumber})` : ''}`,
      icon: 'FileText', color: '#0ea5e9',
      actor: actor?._id, actorName: actorName(actor) || 'StayHaven',
    }).catch(() => {});
  }
  return { invoice, created };
}

/**
 * Called after any check-out commits. Never throws: a stay that couldn't get
 * its invoice here gets it from the desk's "Issue tax invoice" button.
 */
export async function issueAfterCheckOut(bookingId, actor = null) {
  try {
    return (await issueStayInvoice(bookingId, { actor })).invoice;
  } catch (err) {
    logger.warn('Tax invoice not issued at check-out', { bookingId: String(bookingId), reason: err?.message });
    return null;
  }
}

export async function cancelTaxInvoice(invoiceId, { actor, reason, inScope = () => true }) {
  const note = typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim() : '';
  if (note.length < 5 || note.length > 300) throw new AppError('Give a reason (5 to 300 characters) for cancelling the invoice.', 400);
  const current = mongoose.isValidObjectId(invoiceId) ? await TaxInvoice.findById(invoiceId).select('hotel status number prefix').lean() : null;
  if (!current || !inScope(current.hotel)) throw new AppError('Invoice not found', 404);
  if (current.status === 'cancelled') throw new AppError(`Invoice ${current.number} is already cancelled.`, 409);
  const issuedAt = new Date();
  const bs = toBs(issuedAt, DEFAULT_TIME_ZONE);
  const fiscalYear = fiscalYearOf(bs).label;
  const series = { hotel: current.hotel, fiscalYear: 'CN-' + fiscalYear };
  await TaxInvoiceCounter.updateOne(series, { $setOnInsert: { seq: 0 } }, { upsert: true })
    .catch(err => { if (err?.code !== 11000) throw err; });
  const invoice = await mongoose.connection.transaction(async session => {
    const counter = await TaxInvoiceCounter.findOneAndUpdate(series, { $inc: { seq: 1 } }, { returnDocument: 'after', session });
    const number = `CN-${current.prefix ? current.prefix + '-' : ''}${fiscalYear}-${String(counter.seq).padStart(4, '0')}`;
    const creditNote = { number, fiscalYear, issuedAt, issuedDateBs: formatBs(bs), year: bs.year, month: bs.month };
    const saved = await TaxInvoice.findOneAndUpdate(
      { _id: current._id, status: 'issued' },
      { $set: { status: 'cancelled', cancelledAt: issuedAt, cancelledBy: actor?._id, cancelledByName: actorName(actor), cancelReason: note, creditNote } },
      { returnDocument: 'after', session },
    );
    if (!saved) throw new AppError(`Invoice ${current.number} is already cancelled.`, 409);
    return saved;
  });
  await ActivityLog.create({
    hotel: invoice.hotel, company: invoice.company,
    entityType: 'invoice', entityId: invoice.number,
    action: 'tax-invoice-cancelled',
    description: `Tax invoice ${invoice.number} cancelled. Reason: ${note}`,
    icon: 'XCircle', color: '#ef4444',
    actor: actor?._id, actorName: actorName(actor),
  }).catch(() => {});
  return invoice;
}

/**
 * Records one print. The first print is the original; every later one is
 * "Copy of Original – n". Returns { invoice, copy } (copy 0 = original).
 */
export async function recordPrint(invoiceId, { actor, inScope = () => true, credit = false }) {
  const current = mongoose.isValidObjectId(invoiceId) ? await TaxInvoice.findById(invoiceId).select('hotel').lean() : null;
  if (!current || !inScope(current.hotel)) throw new AppError('Invoice not found', 404);
  const invoice = await TaxInvoice.findOneAndUpdate(
    { _id: current._id, ...(credit ? { status: 'cancelled', 'creditNote.number': { $exists: true } } : {}) },
    { $inc: { [credit ? 'creditPrintCount' : 'printCount']: 1 }, $push: { [credit ? 'creditPrints' : 'prints']: { at: new Date(), by: actor?._id, byName: actorName(actor) } } },
    { returnDocument: 'after' },
  ).lean();
  if (!invoice) throw new AppError('Document not found', 404);
  return { invoice, copy: (credit ? invoice.creditPrintCount : invoice.printCount) - 1 };
}

// ── API shapes ───────────────────────────────────────────────────────────────

export function invoiceView(inv, { copy = null } = {}) {
  if (!inv) return null;
  return {
    _id: String(inv._id),
    kind: 'tax-invoice',
    title: inv.title,
    number: inv.number,
    fiscalYear: inv.fiscalYear,
    serial: inv.serial,
    issuedAt: inv.issuedAt,
    issuedDateBs: inv.issuedDateBs,
    issuedByName: inv.issuedByName || '',
    seller: inv.seller,
    buyer: inv.buyer,
    stay: inv.stay,
    lines: inv.lines,
    discounts: inv.discounts,
    vat: inv.vat,
    totals: inv.totals,
    payments: inv.payments,
    paid: inv.paid,
    balance: inv.balance,
    status: inv.status,
    cancelledAt: inv.cancelledAt || null,
    cancelledByName: inv.cancelledByName || '',
    cancelReason: inv.cancelReason || '',
    creditNote: inv.creditNote?.number ? inv.creditNote : null,
    replacesNumber: inv.replacesNumber || '',
    printCount: inv.printCount || 0,
    booking: inv.booking ? String(inv.booking) : null,
    receiptNumber: inv.receiptNumber || null,
    ...(copy !== null ? { copy } : {}),
  };
}

export function folioView(bill, booking) {
  return {
    kind: 'folio',
    title: 'GUEST FOLIO',
    seller: bill.seller,
    stay: bill.stay,
    buyer: booking.billTo?.name ? { name: booking.billTo.name, address: booking.billTo.address || '', pan: booking.billTo.pan || '' } : { name: booking.guestInfo?.name || 'Guest', address: '', pan: '' },
    lines: bill.lines,
    discounts: bill.discounts,
    vat: bill.vat,
    totals: bill.totals,
    payments: bill.payments,
    paid: bill.paid,
    balance: bill.balance,
    printedAt: new Date(),
    booking: String(booking._id),
  };
}

// ── Sales book ───────────────────────────────────────────────────────────────

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Post the original sale and the full credit in their own accounting months. */
export function salesBookCsv(invoices, credits = []) {
  const header = ['Date (BS)', 'Date (AD)', 'Invoice no.', 'Buyer name', 'Buyer PAN', 'Total sales', 'Non-taxable sales', 'Taxable sales', 'VAT', 'Status', 'Note'];
  const rows = invoices.map((inv) => {
    const live = inv.status === 'issued' || Boolean(inv.creditNote?.number);
    const t = inv.totals || {};
    return [
      inv.issuedDateBs,
      new Date(inv.issuedAt).toLocaleDateString('en-CA', { timeZone: DEFAULT_TIME_ZONE }),
      inv.number,
      inv.buyer?.name || '',
      inv.buyer?.pan || '',
      (live ? t.total : 0).toFixed(2),
      (live ? t.nonTaxable : 0).toFixed(2),
      (live ? t.taxable : 0).toFixed(2),
      (live ? t.vat : 0).toFixed(2),
      live ? 'Issued' : 'Cancelled',
      live ? (inv.replacesNumber ? `Replaces ${inv.replacesNumber}` : '') : `Cancelled: ${inv.cancelReason || ''}`,
    ];
  });
  const csv = [header, ...rows].map((r) => r.map(csvCell).join(','));
  for (const inv of credits) {
    const cn = inv.creditNote;
    csv.push([
      ...[cn.issuedDateBs, new Date(cn.issuedAt).toLocaleDateString('en-CA', { timeZone: DEFAULT_TIME_ZONE }),
        cn.number, inv.buyer?.name || '', inv.buyer?.pan || ''].map(csvCell),
      ...['total', 'nonTaxable', 'taxable', 'vat'].map(k => (-inv.totals[k]).toFixed(2)),
      'Credit note', csvCell(`Reverses ${inv.number}: ${inv.cancelReason}`),
    ].join(','));
  }
  return csv.join('\r\n');
}
