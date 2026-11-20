import mongoose from 'mongoose';
import { Booking } from '../models/booking.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { User } from '../models/user.schema.js';
import { GuestReminder, REMINDER_KINDS, REMINDER_STATUSES } from '../models/guestReminder.model.js';
import { ActivityLog } from '../models/activityLog.schema.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../middleware/errorHandler.js';
import { effectiveRole } from '../utils/roles.js';
import { getReceptionScope, scopeFilter, inScope, clampInt } from './receptionScope.js';
import {
  plannedReminders, deliverReminder, settingsOf, guestEmailOf, remindersAllowed, setRemindersAllowed,
  emailFromToken, maskEmail, manualKindAllowed, smtpReady, KIND_LABEL, KIND_SETTING,
} from '../services/guestReminders.js';

// Reception → Guest emails: what goes out automatically, what was sent, and
// each hotel's settings. Plus the public "stop these emails" link and the
// guest's own switch in the guest dashboard.

const SETTINGS_ROLES = ['manager', 'hoteladmin', 'owner'];
const RESEND_GAP_MS = 10 * 60 * 1000;
const isId = (id) => mongoose.isValidObjectId(id);

const refOf = (b) => b?.confirmationCode || b?.bookingId || (b?._id ? String(b._id).slice(-8).toUpperCase() : '');

const reminderView = (r) => ({
  _id: r._id,
  kind: r.kind,
  kindLabel: KIND_LABEL[r.kind],
  status: r.status,
  reason: r.reason || '',
  lastError: r.lastError || '',
  email: r.email,
  guestName: r.guestName || r.booking?.guestInfo?.name || '',
  dueAt: r.dueAt,
  sentAt: r.sentAt,
  nextAttemptAt: r.status === 'pending' ? r.nextAttemptAt : null,
  attempts: r.attempts,
  sendCount: r.sendCount,
  sentByName: r.sentByName || '',
  updatedAt: r.updatedAt,
  hotelName: r.hotel?.name || '',
  booking: r.booking ? { _id: r.booking._id, ref: refOf(r.booking), checkIn: r.booking.checkIn, checkOut: r.booking.checkOut, status: r.booking.status } : null,
});

// GET /reception/guest-emails?status=&kind=&page=&limit=
export const getGuestEmails = asyncHandler(async (req, res) => {
  const scope = getReceptionScope(req);
  const filter = scopeFilter(req);
  const now = new Date();
  const page = clampInt(req.query.page, 1, 1, 10000);
  const limit = clampInt(req.query.limit, 20, 5, 50);
  const history = { ...filter };
  if (REMINDER_STATUSES.includes(req.query.status)) history.status = req.query.status;
  if (REMINDER_KINDS.includes(req.query.kind)) history.kind = req.query.kind;

  const [plans, items, total, counts, hotels] = await Promise.all([
    plannedReminders({ now, hotelFilter: filter, horizonMs: 2 * 24 * 3600 * 1000, limit: 100 }),
    GuestReminder.find(history).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit)
      .populate('booking', 'confirmationCode bookingId checkIn checkOut status guestInfo').populate('hotel', 'name').lean(),
    GuestReminder.countDocuments(history),
    GuestReminder.aggregate([
      { $match: { ...filter, updatedAt: { $gte: new Date(now.getTime() - 7 * 24 * 3600 * 1000) } } },
      { $group: { _id: '$status', n: { $sum: 1 } } },
    ]),
    Hotel.find({ _id: { $in: scope.hotelIds } }).select('name guestReminders').sort({ name: 1 }).lean(),
  ]);

  // What the coming 48 hours look like, with anything that will stop an email.
  const upcoming = [];
  for (const p of plans) {
    const email = guestEmailOf(p.booking);
    let warning = '';
    if (!email) warning = 'No email address on the booking';
    else if (p.kind === 'arrival' && new Date(p.booking.createdAt) >= p.dueAt) warning = 'Booked after the reminder time, so it will be skipped';
    else if (!(await remindersAllowed(email))) warning = 'The guest turned off stay emails';
    upcoming.push({
      kind: p.kind, kindLabel: KIND_LABEL[p.kind], dueAt: p.dueAt, overdue: p.dueAt <= now, warning,
      email, guestName: p.booking.guestInfo?.name || p.booking.guest?.fullName || p.booking.user?.fullname || 'Guest',
      hotelName: p.hotel.name, booking: { _id: p.booking._id, ref: refOf(p.booking), checkIn: p.booking.checkIn, checkOut: p.booking.checkOut, status: p.booking.status },
    });
  }

  const last7 = Object.fromEntries(REMINDER_STATUSES.map((s) => [s, 0]));
  counts.forEach((c) => { last7[c._id] = c.n; });

  res.json({
    success: true,
    data: {
      emailReady: smtpReady(),
      canEdit: SETTINGS_ROLES.includes(effectiveRole(req.user)),
      settings: hotels.map((h) => ({ hotelId: h._id, hotelName: h.name, ...settingsOf(h) })),
      upcoming,
      last7,
      items: items.map(reminderView),
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
    },
  });
});

const cleanSetting = (raw, label) => {
  if (!raw || typeof raw !== 'object') throw new AppError(`Missing settings for "${label}".`, 400);
  const hour = Number(raw.hour);
  if (!Number.isInteger(hour) || hour < 6 || hour > 21) throw new AppError(`"${label}" must go out between 6 am and 9 pm.`, 400);
  return { enabled: raw.enabled === true, hour };
};

// PUT /reception/guest-emails/settings { hotelId, arrival, checkout, afterStay }
export const updateGuestEmailSettings = asyncHandler(async (req, res) => {
  if (!SETTINGS_ROLES.includes(effectiveRole(req.user))) {
    throw new AppError('Only a manager, hotel admin or owner can change these settings.', 403);
  }
  const { hotelId } = req.body || {};
  if (!isId(hotelId) || !inScope(req, hotelId)) throw new AppError('Hotel not found.', 404);
  const next = {
    arrival: cleanSetting(req.body.arrival, KIND_LABEL.arrival),
    checkout: cleanSetting(req.body.checkout, KIND_LABEL.checkout),
    afterStay: cleanSetting(req.body.afterStay, KIND_LABEL.after_stay),
  };
  const before = await Hotel.findById(hotelId).select('name guestReminders company').lean();
  if (!before) throw new AppError('Hotel not found.', 404);
  await Hotel.updateOne({ _id: hotelId }, { $set: { guestReminders: next } }, { runValidators: true });

  const off = REMINDER_KINDS.filter((k) => !next[KIND_SETTING[k]].enabled).map((k) => KIND_LABEL[k].toLowerCase());
  await ActivityLog.create({
    hotel: hotelId, company: before.company, entityType: 'communication', entityId: String(hotelId),
    action: 'guest-email-settings-updated',
    description: `Guest email settings changed${off.length ? ` (off: ${off.join(', ')})` : ''}`,
    icon: 'Mail', color: '#0f766e', actor: req.user._id, actorName: req.user.fullname,
  }).catch(() => {});
  res.json({ success: true, message: 'Guest email settings saved', data: { hotelId, hotelName: before.name, ...next } });
});

// POST /reception/guest-emails/send { bookingId, kind } — send (or send again) now.
export const sendGuestEmailNow = asyncHandler(async (req, res) => {
  const { bookingId, kind } = req.body || {};
  if (!isId(bookingId)) throw new AppError('Booking not found.', 404);
  const booking = await Booking.findOne({ _id: bookingId, ...scopeFilter(req) })
    .populate('guest', 'fullName email').populate('user', 'fullname email').lean();
  if (!booking) throw new AppError('Booking not found.', 404);
  manualKindAllowed(kind, booking);
  const email = guestEmailOf(booking);
  if (!email) throw new AppError('This booking has no email address. Add one to the booking first.', 409);
  if (!(await remindersAllowed(email))) throw new AppError('The guest turned off stay emails, so this one is not sent.', 409);
  if (!smtpReady()) throw new AppError('Email is not set up on the server yet. Ask the administrator to set up email.', 503);

  const now = new Date();
  const existing = await GuestReminder.findOne({ booking: booking._id, kind }).lean();
  if (existing?.status === 'pending' && existing.lockedUntil && existing.lockedUntil > now) {
    throw new AppError('This email is being sent right now.', 409);
  }
  if (existing?.sentAt && now - existing.sentAt < RESEND_GAP_MS) {
    const mins = Math.max(1, Math.round((now - existing.sentAt) / 60000));
    throw new AppError(`This email was sent ${mins} minute${mins === 1 ? '' : 's'} ago. Wait a few minutes before sending it again.`, 429);
  }

  const doc = await GuestReminder.findOneAndUpdate(
    { booking: booking._id, kind },
    {
      $set: {
        status: 'pending', attempts: 0, nextAttemptAt: now, lockedUntil: null, lastError: '', reason: '',
        email, guestName: booking.guestInfo?.name || booking.guest?.fullName || booking.user?.fullname || '',
        sentBy: req.user._id, sentByName: req.user.fullname || '',
      },
      $setOnInsert: { hotel: booking.hotel, company: booking.company, dueAt: now },
    },
    { upsert: true, new: true },
  );
  const result = await deliverReminder(doc._id, now);
  const fresh = await GuestReminder.findById(doc._id).populate('booking', 'confirmationCode bookingId checkIn checkOut status guestInfo').populate('hotel', 'name').lean();
  if (!result.sent) {
    throw Object.assign(new AppError(`The email could not be sent: ${result.reason}. It will be tried again automatically.`, 502), { data: reminderView(fresh) });
  }
  await ActivityLog.create({
    hotel: booking.hotel, company: booking.company, entityType: 'communication', entityId: refOf(booking),
    action: 'guest-email-sent', description: `${KIND_LABEL[kind]} email sent to ${fresh.guestName || 'the guest'}`,
    icon: 'Mail', color: '#0f766e', actor: req.user._id, actorName: req.user.fullname,
  }).catch(() => {});
  res.json({ success: true, message: `Email sent to ${email}`, data: reminderView(fresh) });
});

/* ── Public: the link in every email ─────────────────────────────────── */

const emailOrFail = (token) => {
  const email = emailFromToken(token);
  if (!email) throw new AppError('This link is not valid. Use the link from your most recent email.', 400);
  return email;
};

// GET /api/v1/stay-emails/preferences?token=
export const getEmailPreferences = asyncHandler(async (req, res) => {
  const email = emailOrFail(req.query.token);
  res.json({ success: true, data: { email: maskEmail(email), stayReminders: await remindersAllowed(email) } });
});

// POST /api/v1/stay-emails/preferences { token, stayReminders }
export const setEmailPreferences = asyncHandler(async (req, res) => {
  const email = emailOrFail(req.body?.token);
  if (typeof req.body?.stayReminders !== 'boolean') throw new AppError('Say whether to send stay emails.', 400);
  await setRemindersAllowed(email, req.body.stayReminders, 'email-link');
  res.json({
    success: true,
    message: req.body.stayReminders ? 'Stay emails are on again.' : 'You will not get stay emails any more.',
    data: { email: maskEmail(email), stayReminders: req.body.stayReminders },
  });
});

/* ── Guest dashboard: Settings → Emails ──────────────────────────────── */

// GET /guest/portal/email-preferences
export const getMyEmailPreferences = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).select('email').lean();
  res.json({ success: true, data: { email: user?.email || '', stayReminders: user?.email ? await remindersAllowed(user.email) : true } });
});

// PUT /guest/portal/email-preferences { stayReminders }
export const setMyEmailPreferences = asyncHandler(async (req, res) => {
  if (typeof req.body?.stayReminders !== 'boolean') throw new AppError('Say whether to send stay emails.', 400);
  const user = await User.findById(req.user._id).select('email').lean();
  if (!user?.email) throw new AppError('Your account has no email address.', 409);
  await setRemindersAllowed(user.email, req.body.stayReminders, 'guest-settings');
  res.json({ success: true, message: req.body.stayReminders ? 'Stay emails are on' : 'Stay emails are off', data: { email: user.email, stayReminders: req.body.stayReminders } });
});
