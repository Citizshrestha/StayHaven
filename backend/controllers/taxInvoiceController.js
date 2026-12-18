import mongoose from 'mongoose';
import { Booking } from '../models/booking.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { Company } from '../models/company.schema.js';
import { TaxInvoice } from '../models/taxInvoice.schema.js';
import { getReceptionScope, scopeFilter, inScope, escapeRegex } from './receptionScope.js';
import {
  buildStayBill, issueStayInvoice, issueRestaurantInvoice, cancelTaxInvoice, recordPrint, parseBillTo,
  invoiceView, folioView, salesBookCsv, taxDetailsView,
} from '../services/taxInvoice.js';
import { toBs, bsMonthRange, BS_MONTHS } from '../utils/nepaliCalendar.js';

// The stay's bill at the front desk: the guest folio before check-out, the
// tax invoice after it, and the month's invoices for the accountant.

const isId = (id) => mongoose.isValidObjectId(id);
const statusOf = (err) => (Number.isInteger(err?.statusCode) ? err.statusCode : Number.isInteger(err?.status) ? err.status : 500);
const fail = (res, err, fallback) => {
  const status = statusOf(err);
  if (status >= 500) console.error('[tax-invoice]', fallback, err?.message);
  return res.status(status).json({ success: false, message: status >= 500 ? fallback : err.message });
};

const scopedBooking = async (req) => {
  const { bookingId } = req.params;
  if (!isId(bookingId)) return null;
  const booking = await Booking.findById(bookingId).populate('room', 'roomNumber roomName type').lean();
  return booking && inScope(req, booking.hotel) ? booking : null;
};

// @route GET /api/v1/reception/bookings/:bookingId/bill
export const getStayBill = async (req, res) => {
  try {
    const booking = await scopedBooking(req);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    const [hotel, company] = await Promise.all([
      Hotel.findById(booking.hotel).lean(),
      Company.findById(booking.company).select('name legalName taxId settings.timezone').lean(),
    ]);
    const [bill, issued, cancelled] = await Promise.all([
      buildStayBill(booking, { hotel, company }),
      TaxInvoice.findOne({ booking: booking._id, status: 'issued' }).lean(),
      TaxInvoice.find({ booking: booking._id, status: 'cancelled' }).select('number issuedAt cancelledAt cancelReason cancelledByName').sort({ issuedAt: 1 }).lean(),
    ]);
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: {
        bookingStatus: booking.status,
        folio: folioView(bill, booking),
        taxInvoice: invoiceView(issued),
        cancelled: cancelled.map((c) => ({ _id: String(c._id), number: c.number, issuedAt: c.issuedAt, cancelledAt: c.cancelledAt, cancelReason: c.cancelReason, cancelledByName: c.cancelledByName || '' })),
        canIssue: booking.status === 'Checked-Out' && !issued,
        billTo: { name: booking.billTo?.name || '', address: booking.billTo?.address || '', pan: booking.billTo?.pan || '' },
        sellerMissing: taxDetailsView(hotel, company).missing,
      },
    });
  } catch (err) {
    fail(res, err, 'Could not load the bill. Try again.');
  }
};

// @route POST /api/v1/reception/bookings/:bookingId/tax-invoice
// Issues the stay's tax invoice (after check-out), or returns the one issued.
export const issueTaxInvoice = async (req, res) => {
  try {
    const booking = await scopedBooking(req);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    const { invoice, created } = await issueStayInvoice(booking._id, { actor: req.user });
    res.status(created ? 201 : 200).json({
      success: true,
      message: created ? `Tax invoice ${invoice.number} issued.` : `Tax invoice ${invoice.number} was already issued.`,
      data: invoiceView(invoice.toObject ? invoice.toObject() : invoice),
    });
  } catch (err) {
    fail(res, err, 'Could not issue the tax invoice. Try again.');
  }
};

export const issueReceiptInvoice = async (req, res) => {
  try {
    const hotelId = getReceptionScope(req).hotel;
    if (!hotelId) return res.status(400).json({ success: false, message: 'Select one hotel first.' });
    const receiptNumber = req.body?.receiptNumber;
    if (!Number.isSafeInteger(receiptNumber) || receiptNumber < 1) {
      return res.status(400).json({ success: false, message: 'Enter a valid restaurant receipt number.' });
    }
    const { billTo, error } = parseBillTo(req.body);
    if (error) return res.status(400).json({ success: false, message: error });
    const { invoice, created } = await issueRestaurantInvoice({
      hotelId, receiptNumber, buyer: billTo.name ? billTo : { name: 'Walk-in customer' }, actor: req.user,
    });
    res.status(created ? 201 : 200).json({ success: true, created, data: invoiceView(invoice.toObject()) });
  } catch (err) {
    fail(res, err, 'Could not issue the restaurant invoice.');
  }
};

// @route PUT /api/v1/reception/bookings/:bookingId/bill-to  { name, address, pan }
// Who the tax invoice is made out to. Empty name = the guest.
export const saveBillTo = async (req, res) => {
  try {
    const booking = await scopedBooking(req);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    const { billTo, error } = parseBillTo(req.body || {});
    if (error) return res.status(400).json({ success: false, message: error });
    const issued = await TaxInvoice.findOne({ booking: booking._id, status: 'issued' }).select('number').lean();
    if (issued) {
      return res.status(409).json({ success: false, message: `Tax invoice ${issued.number} is already issued. A manager can cancel it, and the new invoice will use these details.` });
    }
    const update = billTo.name ? { $set: { billTo } } : { $unset: { billTo: 1 } };
    await Booking.updateOne({ _id: booking._id }, update);
    res.json({ success: true, message: billTo.name ? `The invoice will be made out to ${billTo.name}.` : 'The invoice will be made out to the guest.', data: billTo });
  } catch (err) {
    fail(res, err, 'Could not save the bill-to details. Try again.');
  }
};

// Which BS month a list is for: ?bsYear=2083&bsMonth=8, else this month.
const monthOf = (req) => {
  const year = Number(req.query.bsYear);
  const month = Number(req.query.bsMonth);
  if (Number.isInteger(year) && Number.isInteger(month) && month >= 1 && month <= 12) return { year, month };
  const today = toBs(new Date(), getReceptionScope(req).timezone);
  return { year: today.year, month: today.month };
};

const listFilter = (req, month) => {
  const filter = { ...scopeFilter(req), 'issuedBs.year': month.year, 'issuedBs.month': month.month };
  if (req.query.status === 'issued' || req.query.status === 'cancelled') filter.status = req.query.status;
  const q = String(req.query.search || '').trim();
  if (q) {
    const rx = new RegExp(escapeRegex(q), 'i');
    filter.$or = [{ number: rx }, { 'buyer.name': rx }, { 'buyer.pan': rx }, { 'stay.bookingRef': rx }];
    if (/^#?\d{1,15}$/.test(q)) filter.$or.push({ receiptNumber: Number(q.replace('#', '')) });
  }
  return filter;
};

// @route GET /api/v1/reception/tax-invoices?bsYear=&bsMonth=&status=&search=
export const listTaxInvoices = async (req, res) => {
  try {
    const month = monthOf(req);
    try { bsMonthRange(month.year, month.month); } catch (e) { return res.status(400).json({ success: false, message: e.message }); }
    const rows = await TaxInvoice.find(listFilter(req, month))
      .select('number fiscalYear serial title issuedAt issuedDateBs issuedByName buyer stay totals paid balance status cancelReason cancelledAt cancelledByName replacesNumber printCount booking hotel creditNote diningSession receiptNumber')
      .sort({ hotel: 1, fiscalYear: 1, serial: 1 }).limit(2000).lean();
    const live = rows.filter((r) => r.status === 'issued');
    const sum = (key) => Math.round(live.reduce((s, r) => s + (Number(r.totals?.[key]) || 0), 0) * 100) / 100;
    const cancelled = rows.filter((r) => r.status === 'cancelled');
    const sourceKey = (r) => r.booking ? 'stay:' + r.booking : 'receipt:' + r.diningSession;
    const replacements = cancelled.length ? await TaxInvoice.find({
      ...scopeFilter(req), status: 'issued', $or: ['booking', 'diningSession'].map((field) => ({
        [field]: { $in: cancelled.map((r) => r[field]).filter(Boolean) },
      })),
    }).select('booking diningSession').lean() : [];
    const replaced = new Set(replacements.map(sourceKey));
    // Hotels in view whose invoices lack a required seller detail.
    const scope = getReceptionScope(req);
    const [hotels, companies] = await Promise.all([
      Hotel.find({ _id: { $in: scope.hotelIds } }).select('name company location taxInvoice').lean(),
      Company.find({ _id: req.user?.company?._id || req.user?.company }).select('name legalName taxId').lean(),
    ]);
    const setupNeeded = hotels
      .map((h) => ({ hotel: String(h._id), hotelName: h.name, missing: taxDetailsView(h, companies.find((c) => String(c._id) === String(h.company))).missing }))
      .filter((h) => h.missing.length);
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: {
        month: { ...month, label: `${BS_MONTHS[month.month - 1]} ${month.year}` },
        invoices: rows.map((r) => ({
          _id: String(r._id), number: r.number, title: r.title, issuedAt: r.issuedAt, issuedDateBs: r.issuedDateBs, issuedByName: r.issuedByName || '',
          buyer: r.buyer, bookingRef: r.stay?.bookingRef || '', roomNumber: r.stay?.roomNumber || '', booking: r.booking ? String(r.booking) : null,
          receiptNumber: r.receiptNumber || null, hotelId: String(r.hotel),
          totals: r.totals, paid: r.paid, balance: r.balance, status: r.status, cancelReason: r.cancelReason || '',
          creditNumber: r.creditNote?.number || '',
          cancelledAt: r.cancelledAt || null, cancelledByName: r.cancelledByName || '', replacesNumber: r.replacesNumber || '', printCount: r.printCount || 0,
          replaced: r.status === 'cancelled' ? replaced.has(sourceKey(r)) : undefined,
        })),
        setupNeeded,
        summary: { issued: live.length, cancelled: rows.length - live.length, taxable: sum('taxable'), nonTaxable: sum('nonTaxable'), vat: sum('vat'), total: sum('total') },
      },
    });
  } catch (err) {
    fail(res, err, 'Could not load the invoices. Try again.');
  }
};

// @route GET /api/v1/reception/tax-invoices/sales-book?bsYear=&bsMonth=
export const exportSalesBook = async (req, res) => {
  try {
    const month = monthOf(req);
    try { bsMonthRange(month.year, month.month); } catch (e) { return res.status(400).json({ success: false, message: e.message }); }
    const rows = await TaxInvoice.find({ ...scopeFilter(req), 'issuedBs.year': month.year, 'issuedBs.month': month.month })
      .select('number issuedAt issuedDateBs buyer totals status cancelReason replacesNumber hotel fiscalYear serial creditNote')
      .sort({ hotel: 1, fiscalYear: 1, serial: 1 }).lean();
    const credits = await TaxInvoice.find({ ...scopeFilter(req), 'creditNote.year': month.year, 'creditNote.month': month.month })
      .select('number buyer totals cancelReason creditNote').sort({ hotel: 1, cancelledAt: 1 }).lean();
    const name = `sales-book-${month.year}-${String(month.month).padStart(2, '0')}-${BS_MONTHS[month.month - 1].toLowerCase()}.csv`;
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${name}"`);
    res.set('Cache-Control', 'no-store');
    // BOM so Excel opens the file as UTF-8.
    res.send(`\uFEFF${salesBookCsv(rows, credits)}\r\n`);
  } catch (err) {
    fail(res, err, 'Could not export the sales book. Try again.');
  }
};

// @route POST /api/v1/reception/tax-invoices/:invoiceId/print
// Records the print and returns the invoice to print, with which copy it is.
export const printTaxInvoice = async (req, res) => {
  try {
    const credit = req.body?.creditNote === true;
    const { invoice, copy } = await recordPrint(req.params.invoiceId, { actor: req.user, inScope: (h) => inScope(req, h), credit });
    const data = invoiceView(invoice, { copy });
    if (credit) Object.assign(data, invoice.creditNote, {
      kind: 'credit-note', title: 'CREDIT NOTE', originalNumber: invoice.number,
      originalDate: invoice.issuedDateBs, issuedByName: invoice.cancelledByName,
      printCount: invoice.creditPrintCount, replacesNumber: '',
    });
    res.json({ success: true, data });
  } catch (err) {
    fail(res, err, 'Could not print the invoice. Try again.');
  }
};

// @route POST /api/v1/reception/tax-invoices/:invoiceId/cancel  { reason }
export const cancelTaxInvoiceHandler = async (req, res) => {
  try {
    const invoice = await cancelTaxInvoice(req.params.invoiceId, { actor: req.user, reason: req.body?.reason, inScope: (h) => inScope(req, h) });
    res.json({ success: true, message: `Invoice ${invoice.number} cancelled. Credit note ${invoice.creditNote.number} issued.`, data: invoiceView(invoice.toObject()) });
  } catch (err) {
    fail(res, err, 'Could not cancel the invoice. Try again.');
  }
};
