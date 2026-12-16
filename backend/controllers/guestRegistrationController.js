import mongoose from 'mongoose';
import { Booking } from '../models/booking.schema.js';
import { RoomVisitor } from '../models/roomVisitor.schema.js';
import { ID_TYPES, ID_TYPE_LABELS } from '../models/stayGuest.schema.js';
import { getReceptionScope, scopeFilter, inScope } from './receptionScope.js';
import {
  stayRegistration, saveRegistration, registrationView, saveIdPhoto, readIdPhoto, removeIdPhoto,
  signInVisitor, signOutVisitor, visitorView, registerEntries, registerCsv, visitorsCsv,
  idPhotoRetentionDays, OVERRIDE_ROLES,
} from '../services/guestRegistration.js';
import { zonedMidnight, localDay } from '../utils/nepaliCalendar.js';
import { effectiveRole } from '../utils/roles.js';

// The guest register at the front desk: who is staying in each room (with
// photo ID), consent of adults sharing, children's guardians, room visitors,
// and the register for the police and FNMIS.

const statusOf = (err) => (Number.isInteger(err?.statusCode) ? err.statusCode : Number.isInteger(err?.status) ? err.status : 500);
const fail = (res, err, fallback) => {
  const status = statusOf(err);
  if (status >= 500) console.error('[guest-register]', fallback, err?.message);
  return res.status(status).json({ success: false, message: status >= 500 ? fallback : err.message, ...(typeof err.code === 'string' && status < 500 ? { code: err.code } : {}) });
};
const scoped = (req) => (hotel) => inScope(req, hotel);

const scopedBooking = async (req) => {
  const { bookingId } = req.params;
  if (!mongoose.isValidObjectId(bookingId)) return null;
  const booking = await Booking.findById(bookingId).populate('room', 'roomNumber roomName type maxGuests').populate('hotel', 'name location').lean();
  return booking && inScope(req, booking.hotel) ? booking : null;
};

const bookingSummary = (b) => ({
  _id: String(b._id),
  ref: b.confirmationCode || b.bookingId || '',
  status: b.status,
  guestName: b.guestInfo?.name || '',
  guestPhone: b.guestInfo?.phone || '',
  guestEmail: b.guestInfo?.email || '',
  roomNumber: b.room?.roomNumber ? String(b.room.roomNumber) : '',
  roomName: b.room?.roomName || b.room?.type || '',
  maxGuests: b.room?.maxGuests || null,
  checkIn: b.checkIn,
  checkOut: b.checkOut,
  checkedInAt: b.checkedInAt || null,
  checkedOutAt: b.checkedOutAt || null,
  adults: b.guests?.adults ?? 1,
  children: b.guests?.children ?? 0,
});

const hotelAddress = (loc = {}) => {
  const street = String(loc.address || '').trim();
  const city = String(loc.city || '').trim();
  return street && city && !street.toLowerCase().includes(city.toLowerCase()) ? `${street}, ${city}` : street || city;
};

const options = () => ({
  idTypes: ID_TYPES.map((value) => ({ value, label: ID_TYPE_LABELS[value] })),
  idPhotoRetentionDays: idPhotoRetentionDays(),
});

// @route GET /api/v1/reception/bookings/:bookingId/registration
export const getRegistration = async (req, res) => {
  try {
    const booking = await scopedBooking(req);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    const reg = await stayRegistration(booking._id);
    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: {
        booking: bookingSummary(booking),
        hotel: { name: booking.hotel?.name || '', address: hotelAddress(booking.hotel?.location) },
        ...registrationView(reg),
        canEdit: ['Pending', 'Confirmed', 'Checked-In'].includes(booking.status),
        canOverride: OVERRIDE_ROLES.includes(effectiveRole(req.user)),
        ...options(),
      },
    });
  } catch (err) {
    fail(res, err, 'Could not load the guest register. Try again.');
  }
};

// @route PUT /api/v1/reception/bookings/:bookingId/registration  { guests: [...] }
export const putRegistration = async (req, res) => {
  try {
    const booking = await scopedBooking(req);
    if (!booking) return res.status(404).json({ success: false, message: 'Booking not found' });
    const reg = await saveRegistration({ booking, input: req.body?.guests, actor: req.user });
    res.json({
      success: true,
      message: reg.status.complete ? 'Guest register saved. Everything needed for check-in is there.' : 'Guest register saved. Some details are still needed before check-in.',
      data: { ...registrationView(reg), booking: bookingSummary(await Booking.findById(booking._id).populate('room', 'roomNumber roomName type maxGuests').lean()) },
    });
  } catch (err) {
    fail(res, err, 'Could not save the guest register. Try again.');
  }
};

// @route PUT /api/v1/reception/stay-guests/:id/id-photo  (multipart: photo)
export const putIdPhoto = async (req, res) => {
  try {
    const guest = await saveIdPhoto({ stayGuestId: req.params.id, file: req.file, actor: req.user, inScope: scoped(req) });
    res.json({ success: true, message: 'ID photo saved.', data: { uploadedAt: guest.idPhoto.uploadedAt } });
  } catch (err) {
    fail(res, err, 'Could not save the ID photo. Try again.');
  }
};

// @route GET /api/v1/reception/stay-guests/:id/id-photo
export const getIdPhoto = async (req, res) => {
  try {
    const { mime, data } = await readIdPhoto({ stayGuestId: req.params.id, actor: req.user, inScope: scoped(req) });
    res.set('Content-Type', mime);
    res.set('Cache-Control', 'no-store, private');
    res.set('Content-Disposition', 'inline; filename="guest-id.jpg"');
    res.send(data);
  } catch (err) {
    fail(res, err, 'Could not open the ID photo. Try again.');
  }
};

// @route DELETE /api/v1/reception/stay-guests/:id/id-photo
export const deleteIdPhoto = async (req, res) => {
  try {
    await removeIdPhoto({ stayGuestId: req.params.id, actor: req.user, inScope: scoped(req) });
    res.json({ success: true, message: 'ID photo removed.' });
  } catch (err) {
    fail(res, err, 'Could not remove the ID photo. Try again.');
  }
};

// "2026-12-15" in the hotel's time zone → the instant that day starts.
const dayStart = (value, timeZone) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!m) return null;
  return zonedMidnight({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) }, timeZone);
};
const isoDay = ({ year, month, day }) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;

// ?from=YYYY-MM-DD&to=YYYY-MM-DD (both days included); today by default; at most 92 days.
const rangeOf = (req) => {
  const { timezone } = getReceptionScope(req);
  const today = isoDay(localDay(new Date(), timezone));
  const fromDay = req.query.from || today;
  const toDay = req.query.to || fromDay;
  const from = dayStart(fromDay, timezone);
  const toStart = dayStart(toDay, timezone);
  if (!from || !toStart || toStart < from) return { error: 'Choose a valid date range.' };
  const to = new Date(toStart.getTime() + 86400000);
  if (to - from > 92 * 86400000) return { error: 'Choose at most 92 days at a time.' };
  return { from, to, fromDay, toDay, timezone };
};

// @route GET /api/v1/reception/guest-register?from&to&foreign=1
export const listRegister = async (req, res) => {
  try {
    const range = rangeOf(req);
    if (range.error) return res.status(400).json({ success: false, message: range.error });
    const entries = await registerEntries({ hotelFilter: scopeFilter(req), from: range.from, to: range.to, foreign: req.query.foreign === '1' });
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: { from: range.fromDay, to: range.toDay, entries } });
  } catch (err) {
    fail(res, err, 'Could not load the register. Try again.');
  }
};

// @route GET /api/v1/reception/guest-register/export?from&to&foreign=1
export const exportRegister = async (req, res) => {
  try {
    const range = rangeOf(req);
    if (range.error) return res.status(400).json({ success: false, message: range.error });
    const foreign = req.query.foreign === '1';
    const entries = await registerEntries({ hotelFilter: scopeFilter(req), from: range.from, to: range.to, foreign });
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${foreign ? 'foreign-guests' : 'guest-register'}-${range.fromDay}-to-${range.toDay}.csv"`);
    res.set('Cache-Control', 'no-store');
    res.send(`\uFEFF${registerCsv(entries, range.timezone)}\r\n`);
  } catch (err) {
    fail(res, err, 'Could not export the register. Try again.');
  }
};

const visitorQuery = (req, range) => {
  const filter = scopeFilter(req);
  if (req.query.inside === '1') return { ...filter, outAt: null };
  return { ...filter, inAt: { $lt: range.to }, $or: [{ outAt: null }, { outAt: { $gte: range.from } }] };
};

// @route GET /api/v1/reception/visitors?inside=1 | ?from&to
export const listVisitors = async (req, res) => {
  try {
    const range = rangeOf(req);
    if (range.error) return res.status(400).json({ success: false, message: range.error });
    const rows = await RoomVisitor.find(visitorQuery(req, range)).sort({ inAt: -1 }).limit(1000).lean();
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: { from: range.fromDay, to: range.toDay, visitors: rows.map(visitorView) } });
  } catch (err) {
    fail(res, err, 'Could not load the visitors. Try again.');
  }
};

// @route GET /api/v1/reception/visitors/export?from&to
export const exportVisitors = async (req, res) => {
  try {
    const range = rangeOf(req);
    if (range.error) return res.status(400).json({ success: false, message: range.error });
    const rows = await RoomVisitor.find(visitorQuery(req, range)).sort({ inAt: 1 }).lean();
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="room-visitors-${range.fromDay}-to-${range.toDay}.csv"`);
    res.set('Cache-Control', 'no-store');
    res.send(`\uFEFF${visitorsCsv(rows.map(visitorView), range.timezone)}\r\n`);
  } catch (err) {
    fail(res, err, 'Could not export the visitors. Try again.');
  }
};

// @route POST /api/v1/reception/visitors  { bookingId, fullName, phone, idType, idNumber, address, purpose }
export const postVisitor = async (req, res) => {
  try {
    const visitor = await signInVisitor({ bookingId: req.body?.bookingId, body: req.body, actor: req.user, inScope: scoped(req) });
    res.status(201).json({ success: true, message: `${visitor.fullName} signed in to Room ${visitor.roomNumber}.`, data: visitorView(visitor) });
  } catch (err) {
    fail(res, err, 'Could not sign the visitor in. Try again.');
  }
};

// @route POST /api/v1/reception/visitors/:id/sign-out
export const postVisitorOut = async (req, res) => {
  try {
    const visitor = await signOutVisitor({ visitorId: req.params.id, actor: req.user, inScope: scoped(req) });
    res.json({ success: true, message: `${visitor.fullName} signed out.`, data: visitorView(visitor) });
  } catch (err) {
    fail(res, err, 'Could not sign the visitor out. Try again.');
  }
};
