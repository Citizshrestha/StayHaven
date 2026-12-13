import { stayNights } from '../utils/stayNights.js';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { Booking } from '../models/booking.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { Company } from '../models/company.schema.js';
import { Review } from '../models/review.model.js';
import { GuestReminder, REMINDER_KINDS } from '../models/guestReminder.model.js';
import { EmailOptOut } from '../models/emailOptOut.model.js';
import { AppError } from '../middleware/errorHandler.js';
import { escapeHtml } from '../utils/html.js';
import { dayRange, DEFAULT_TIMEZONE } from '../controllers/receptionScope.js';
import { stayBalance } from './stayCheckout.js';
import { createLogger } from '../utils/logger.js';
import { emailConfigured } from '../config/nodemailer.js';

// Automatic emails to guests about their stay:
//   arrival     the day before check-in, at the hotel's chosen hour
//   checkout    the morning of check-out, while the guest is still in
//   after_stay  the day after leaving: thanks, and a link to review the stay
// Each hotel turns them on or off and picks the hour (Reception → Guest
// emails). Times are the hotel's local time. Guests can turn them off with
// the link in every email.

const logger = createLogger('guest-reminders');
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

export const KIND_SETTING = { arrival: 'arrival', checkout: 'checkout', after_stay: 'afterStay' };
export const KIND_LABEL = { arrival: 'Before arrival', checkout: 'Check-out day', after_stay: 'After the stay' };
const KIND_STATUSES = { arrival: ['Pending', 'Confirmed'], checkout: ['Checked-In'], after_stay: ['Checked-Out'] };
export const DEFAULT_SETTINGS = {
  arrival: { enabled: true, hour: 10 },
  checkout: { enabled: true, hour: 7 },
  afterStay: { enabled: true, hour: 11 },
};
const RETRY_MINUTES = [15, 60, 360];
const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;

export const smtpReady = () => emailConfigured();
const appUrl = () => (process.env.CLIENT_URL || process.env.FRONTEND_URL || '').split(',')[0].trim().replace(/\/$/, '');

export const settingsOf = (hotel) => {
  const s = hotel?.guestReminders || {};
  const one = (key) => ({
    enabled: s[key]?.enabled ?? DEFAULT_SETTINGS[key].enabled,
    hour: Number.isInteger(s[key]?.hour) ? s[key].hour : DEFAULT_SETTINGS[key].hour,
  });
  return { arrival: one('arrival'), checkout: one('checkout'), afterStay: one('afterStay') };
};

/** Start of the hotel-local day that `date` falls on, moved by `days`. */
const localDay = (date, tz, days = 0) => dayRange(tz, days, date).start;

/**
 * When a reminder is meant to go out, and until when it is still worth sending.
 * The window stays open a while so a server that was briefly off catches up.
 */
export const reminderWindow = (kind, booking, settings, tz) => {
  if (kind === 'arrival') {
    const day = localDay(new Date(booking.checkIn), tz);
    const dueAt = new Date(localDay(new Date(booking.checkIn), tz, -1).getTime() + settings.arrival.hour * HOUR);
    return { dueAt, until: new Date(day.getTime() + 10 * HOUR) };
  }
  if (kind === 'checkout') {
    const day = localDay(new Date(booking.checkOut), tz);
    return { dueAt: new Date(day.getTime() + settings.checkout.hour * HOUR), until: new Date(day.getTime() + 13 * HOUR) };
  }
  const day = localDay(new Date(booking.checkOut), tz, 1);
  const dueAt = new Date(day.getTime() + settings.afterStay.hour * HOUR);
  return { dueAt, until: new Date(dueAt.getTime() + 3 * DAY) };
};

export const guestEmailOf = (booking) =>
  String(booking.guestInfo?.email || booking.guest?.email || booking.user?.email || '').trim().toLowerCase();
const guestNameOf = (booking) =>
  String(booking.guestInfo?.name || booking.guest?.fullName || booking.user?.fullname || 'Guest').trim();

/* ── Opt-out links ─────────────────────────────────────────────────────── */

const tokenKey = () => crypto.createHash('sha256').update(`stay-email-preferences:${process.env.JWT_SECRET || ''}`).digest();
const sign = (email) => crypto.createHmac('sha256', tokenKey()).update(email).digest('hex').slice(0, 32);

/** A link token that proves the holder got an email at this address. */
export const preferenceToken = (email) => {
  const e = String(email).trim().toLowerCase();
  return `${Buffer.from(e).toString('base64url')}.${sign(e)}`;
};

export const emailFromToken = (token) => {
  if (typeof token !== 'string' || token.length > 400) return null;
  const [encoded, sig] = token.split('.');
  if (!encoded || !/^[a-f0-9]{32}$/.test(sig || '')) return null;
  let email;
  try { email = Buffer.from(encoded, 'base64url').toString('utf8'); } catch { return null; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  const expected = sign(email);
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? email : null;
};

export const remindersAllowed = async (email) => {
  const row = await EmailOptOut.findOne({ email: String(email).toLowerCase() }).select('stayReminders').lean();
  return !row || row.stayReminders !== false;
};

export const setRemindersAllowed = async (email, allowed, source) => {
  const e = String(email).trim().toLowerCase();
  await EmailOptOut.updateOne({ email: e }, { $set: { stayReminders: Boolean(allowed), source } }, { upsert: true });
  return { email: e, stayReminders: Boolean(allowed) };
};

/** "s***@example.com", shown on the public preferences page. */
export const maskEmail = (email) => {
  const [name, domain] = String(email).split('@');
  return `${name.slice(0, 1)}${'*'.repeat(Math.max(2, Math.min(6, name.length - 1)))}@${domain}`;
};

/* ── Email content ─────────────────────────────────────────────────────── */

const dateLabel = (date, tz) => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: tz }).format(new Date(date));
const rupees = (n) => `Rs ${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const nightsOf = (b) => b.durationNights || stayNights(b.checkIn, b.checkOut);

/** Builds subject, plain text and HTML for one reminder. Every guest- or hotel-typed value is escaped. */
export function reminderEmail(kind, { booking, hotel, tz, balance, canReview, email }) {
  const name = guestNameOf(booking);
  const first = name.split(/\s+/)[0] || 'there';
  const hotelName = hotel?.name || 'your hotel';
  const ref = booking.confirmationCode || booking.bookingId || String(booking._id).slice(-8).toUpperCase();
  const base = appUrl();
  const hasAccount = Boolean(booking.user);
  // The street address often already ends with the city.
  const street = hotel?.location?.address || '';
  const city = hotel?.location?.city || '';
  const address = city && !street.toLowerCase().includes(city.toLowerCase()) ? [street, city].filter(Boolean).join(', ') : street || city;
  const phone = hotel?.contact?.phone || '';
  const mapUrl = address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${hotelName}, ${address}`)}` : '';
  const prefsUrl = base ? `${base}/email-preferences?token=${preferenceToken(email)}` : '';
  const room = booking.room?.roomName || booking.room?.type || '';
  const guests = `${booking.guests?.adults || 1} adult${(booking.guests?.adults || 1) === 1 ? '' : 's'}${booking.guests?.children ? `, ${booking.guests.children} child${booking.guests.children === 1 ? '' : 'ren'}` : ''}`;

  let subject;
  let intro;
  const rows = [];
  const notes = [];
  let button = null;

  if (kind === 'arrival') {
    subject = `See you tomorrow at ${hotelName}`;
    intro = `Your stay at ${hotelName} starts tomorrow. Here are the details for your arrival.`;
    rows.push(['Booking', ref], ['Check-in', `${dateLabel(booking.checkIn, tz)}${hotel?.policies?.checkIn ? `, from ${hotel.policies.checkIn}` : ''}`],
      ['Check-out', `${dateLabel(booking.checkOut, tz)}${hotel?.policies?.checkOut ? `, by ${hotel.policies.checkOut}` : ''}`],
      ['Stay', `${nightsOf(booking)} night${nightsOf(booking) === 1 ? '' : 's'}, ${guests}`]);
    if (room) rows.push(['Room', room]);
    if (balance?.total > 0) rows.push(['Still to pay', rupees(balance.total)]);
    if (booking.status === 'Pending') notes.push('Your payment is still being checked. You will get a message when it is confirmed.');
    notes.push('Please bring a valid identity document (citizenship card or passport). The hotel needs it at check-in.');
    if (hasAccount && base) button = { label: 'View my booking', url: `${base}/guest-dashboard/bookings` };
  } else if (kind === 'checkout') {
    subject = `Check-out today at ${hotelName}${hotel?.policies?.checkOut ? `, by ${hotel.policies.checkOut}` : ''}`;
    intro = `We hope you enjoyed your stay. Today is your check-out day${hotel?.policies?.checkOut ? `: please leave the room by ${hotel.policies.checkOut}` : ''}.`;
    rows.push(['Booking', ref], ['Check-out', dateLabel(booking.checkOut, tz)]);
    if (balance?.total > 0) {
      if (balance.room > 0) rows.push(['Room still to pay', rupees(balance.room)]);
      if (balance.roomService > 0) rows.push(['Room service to pay', rupees(balance.roomService)]);
      rows.push(['Total to pay', rupees(balance.total)]);
      notes.push(hasAccount ? 'You can pay your bill now in your guest dashboard, or at the front desk when you leave.' : 'Please pay at the front desk before you leave.');
      if (hasAccount && base) button = { label: 'Pay my bill', url: `${base}/guest-dashboard/billing` };
    } else {
      rows.push(['To pay', 'Nothing, your bill is settled']);
      notes.push('Please hand in your room key at the front desk when you leave.');
    }
  } else {
    subject = `Thank you for staying at ${hotelName}`;
    intro = `Thank you for staying with us at ${hotelName}. We hope to welcome you again.`;
    rows.push(['Booking', ref], ['Stay', `${dateLabel(booking.checkIn, tz)} to ${dateLabel(booking.checkOut, tz)}`]);
    if (canReview && base) {
      notes.push('How was your stay? A short review helps other travellers and tells the hotel what to keep and what to fix.');
      button = { label: 'Rate my stay', url: `${base}/guest-dashboard/reviews` };
    }
  }

  const contactLine = [phone && `Phone ${phone}`, hotel?.contact?.email && `Email ${hotel.contact.email}`].filter(Boolean).join(' · ');
  const text = [
    `Hi ${first},`,
    '',
    intro,
    '',
    ...rows.map(([k, v]) => `${k}: ${v}`),
    '',
    ...notes,
    ...(button ? ['', `${button.label}: ${button.url}`] : []),
    ...(address ? ['', `${hotelName}, ${address}`] : []),
    ...(mapUrl ? [`Map: ${mapUrl}`] : []),
    ...(contactLine ? [contactLine] : []),
    '',
    `You get this email because of your booking ${ref} at ${hotelName}.`,
    ...(prefsUrl ? [`Stop these stay emails: ${prefsUrl}`] : []),
  ].join('\n');

  const e = escapeHtml;
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f1f5f9;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:24px 12px;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden;">
<tr><td style="background:#0f766e;padding:22px 24px;color:#ffffff;">
<div style="font-size:13px;opacity:.85;">${e(hotelName)}</div>
<div style="font-size:21px;font-weight:bold;margin-top:4px;line-height:1.3;">${e(subject)}</div>
</td></tr>
<tr><td style="padding:22px 24px;font-size:15px;line-height:1.6;">
<p style="margin:0 0 12px;">Hi ${e(first)},</p>
<p style="margin:0 0 16px;">${e(intro)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:0 0 16px;">
${rows.map(([k, v]) => `<tr><td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#64748b;font-size:14px;vertical-align:top;">${e(k)}</td><td style="padding:8px 0 8px 12px;border-bottom:1px solid #e2e8f0;font-weight:bold;text-align:right;vertical-align:top;">${e(v)}</td></tr>`).join('\n')}
</table>
${notes.map((n) => `<p style="margin:0 0 10px;">${e(n)}</p>`).join('\n')}
${button ? `<p style="margin:18px 0 6px;"><a href="${e(button.url)}" style="display:inline-block;background:#0f766e;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 22px;border-radius:10px;">${e(button.label)}</a></p>` : ''}
${address || contactLine ? `<div style="margin-top:18px;padding:14px;background:#f8fafc;border-radius:10px;font-size:14px;color:#334155;">
<div style="font-weight:bold;">${e(hotelName)}</div>
${address ? `<div>${e(address)}${mapUrl ? ` · <a href="${e(mapUrl)}" style="color:#0f766e;">Map</a>` : ''}</div>` : ''}
${contactLine ? `<div>${e(contactLine)}</div>` : ''}
</div>` : ''}
</td></tr>
<tr><td style="padding:14px 24px 20px;font-size:12px;color:#64748b;line-height:1.5;border-top:1px solid #e2e8f0;">
You get this email because of your booking ${e(ref)} at ${e(hotelName)}.${prefsUrl ? ` <a href="${e(prefsUrl)}" style="color:#64748b;">Stop these stay emails</a>.` : ''}
</td></tr>
</table></td></tr></table></body></html>`;

  return { subject, text, html, prefsUrl };
}

/* ── Planning and sending ──────────────────────────────────────────────── */

const timezones = async (companyIds) => {
  const ids = [...new Set(companyIds.filter(Boolean).map(String))];
  const companies = ids.length ? await Company.find({ _id: { $in: ids } }).select('settings.timezone').lean() : [];
  const map = new Map(companies.map((c) => [String(c._id), c.settings?.timezone || DEFAULT_TIMEZONE]));
  return (companyId) => map.get(String(companyId)) || DEFAULT_TIMEZONE;
};

const CANDIDATE_RANGE = {
  arrival: (now) => ({ status: { $in: KIND_STATUSES.arrival }, checkIn: { $gte: new Date(now - 2 * DAY), $lte: new Date(now + 3 * DAY) } }),
  checkout: (now) => ({ status: { $in: KIND_STATUSES.checkout }, checkOut: { $gte: new Date(now - 2 * DAY), $lte: new Date(now + 2 * DAY) } }),
  after_stay: (now) => ({ status: { $in: KIND_STATUSES.after_stay }, checkOut: { $gte: new Date(now - 5 * DAY), $lte: new Date(now + DAY) } }),
};

/**
 * Bookings whose reminder is due now (or still worth sending), without a
 * record yet. Also used for the "coming up" list at reception (horizonMs).
 */
export async function plannedReminders({ now = new Date(), hotelFilter = {}, horizonMs = 0, limit = 200 } = {}) {
  const t = now.getTime();
  const out = [];
  for (const kind of REMINDER_KINDS) {
    const bookings = await Booking.find({ ...hotelFilter, ...CANDIDATE_RANGE[kind](t) })
      .select('hotel company user guest guestInfo checkIn checkOut durationNights status createdAt confirmationCode bookingId')
      .populate('guest', 'fullName email').populate('user', 'fullname email')
      .sort(kind === 'arrival' ? { checkIn: 1 } : { checkOut: 1 }).limit(limit).lean();
    if (!bookings.length) continue;
    const have = new Set((await GuestReminder.find({ kind, booking: { $in: bookings.map((b) => b._id) } }).select('booking').lean()).map((r) => String(r.booking)));
    const hotels = new Map((await Hotel.find({ _id: { $in: [...new Set(bookings.map((b) => String(b.hotel)))] } }).select('name company guestReminders').lean()).map((h) => [String(h._id), h]));
    const tzOf = await timezones([...hotels.values()].map((h) => h.company));
    for (const b of bookings) {
      if (have.has(String(b._id))) continue;
      const hotel = hotels.get(String(b.hotel));
      if (!hotel) continue;
      const settings = settingsOf(hotel);
      if (!settings[KIND_SETTING[kind]].enabled) continue;
      const tz = tzOf(hotel.company);
      const { dueAt, until } = reminderWindow(kind, b, settings, tz);
      // Missed by less than half a day (server was off): recorded as missed.
      // Anything older is left alone, e.g. stays from before the hotel turned these on.
      if (dueAt.getTime() > t + horizonMs || until.getTime() < t - 12 * HOUR) continue;
      out.push({ kind, booking: b, hotel, tz, dueAt, until });
    }
  }
  return out.sort((a, b) => a.dueAt - b.dueAt);
}

/** Why a planned reminder should not be sent, or '' when it should. */
async function skipReason(plan, now) {
  const { kind, booking, dueAt, until } = plan;
  const email = guestEmailOf(booking);
  if (!email) return 'No email address on the booking';
  if (now > until) return 'The send time passed while the server was off';
  if (kind === 'arrival' && new Date(booking.createdAt) >= dueAt) return 'Booked after the reminder time';
  if (!(await remindersAllowed(email))) return 'The guest turned off stay emails';
  return '';
}

/** Creates the record for each due reminder (once per booking and kind) and sends it. */
export async function queueDueReminders(now = new Date()) {
  const plans = await plannedReminders({ now });
  let queued = 0;
  for (const plan of plans) {
    const reason = await skipReason(plan, now.getTime());
    try {
      const doc = await GuestReminder.create({
        booking: plan.booking._id, hotel: plan.hotel._id, company: plan.booking.company, kind: plan.kind,
        email: guestEmailOf(plan.booking), guestName: guestNameOf(plan.booking), dueAt: plan.dueAt,
        status: reason ? 'skipped' : 'pending', reason, nextAttemptAt: reason ? null : now,
      });
      if (!reason) queued += 1;
      if (!reason) await deliverReminder(doc._id, now);
    } catch (err) {
      if (err?.code !== 11000) throw err; // another server made it first
    }
  }
  return queued;
}

/** Sends one reminder. A short lease stops two servers sending the same one. */
export async function deliverReminder(id, now = new Date()) {
  const doc = await GuestReminder.findOneAndUpdate(
    { _id: id, status: 'pending', $or: [{ lockedUntil: null }, { lockedUntil: { $lte: now } }] },
    { $set: { lockedUntil: new Date(now.getTime() + 5 * 60000) }, $inc: { attempts: 1 } },
    { new: true },
  );
  if (!doc) return { sent: false, reason: 'Already sent or being sent' };

  const finish = (set, inc) => GuestReminder.updateOne({ _id: doc._id }, { $set: { lockedUntil: null, ...set }, ...(inc ? { $inc: inc } : {}) });
  const booking = await Booking.findById(doc.booking).populate('guest', 'fullName email').populate('user', 'fullname email')
    .populate('room', 'roomName type').lean();
  if (!booking) {
    await finish({ status: 'skipped', reason: 'The booking no longer exists' });
    return { sent: false, reason: 'The booking no longer exists' };
  }
  // The booking may have changed since the reminder was planned.
  if (!KIND_STATUSES[doc.kind].includes(booking.status)) {
    const reason = booking.status === 'Cancelled' ? 'The booking was cancelled' : `The booking is now ${booking.status.toLowerCase()}`;
    await finish({ status: 'skipped', reason });
    return { sent: false, reason };
  }
  const email = guestEmailOf(booking);
  if (!email) {
    await finish({ status: 'skipped', reason: 'No email address on the booking' });
    return { sent: false, reason: 'No email address on the booking' };
  }

  try {
    if (!smtpReady()) throw new Error('Email is not set up on the server');
    const hotel = await Hotel.findById(doc.hotel).select('name location contact policies company').lean();
    const tz = (await timezones([hotel?.company]))(hotel?.company);
    const balance = doc.kind === 'after_stay' ? null : await stayBalance(booking);
    const canReview = doc.kind === 'after_stay' && Boolean(booking.user) && !(await Review.exists({ booking: booking._id }));
    const { subject, text, html, prefsUrl } = reminderEmail(doc.kind, { booking, hotel, tz, balance, canReview, email });
    const { sendEmail } = await import('../config/nodemailer.js');
    await sendEmail({
      from: process.env.SENDER_EMAIL || process.env.SMTP_USER,
      to: email,
      replyTo: hotel?.contact?.email || undefined,
      subject, text, html,
      messageId: `<stay-${doc.kind}-${doc._id}-${doc.sendCount + 1}@stayhaven>`,
      ...(prefsUrl ? { list: { unsubscribe: { url: prefsUrl, comment: 'Stop stay emails' } } } : {}),
    });
    await finish({ status: 'sent', sentAt: new Date(), email, lastError: '', nextAttemptAt: null, reason: '' }, { sendCount: 1 });
    return { sent: true };
  } catch (err) {
    const message = String(err?.message || err).slice(0, 200);
    const wait = RETRY_MINUTES[doc.attempts - 1];
    if (doc.attempts >= MAX_ATTEMPTS || wait === undefined) {
      await finish({ status: 'failed', lastError: message, nextAttemptAt: null });
    } else {
      await finish({ lastError: message, nextAttemptAt: new Date(now.getTime() + wait * 60000) });
    }
    logger.warn('Guest reminder email not sent', { reminderId: String(doc._id), kind: doc.kind, reason: message });
    return { sent: false, reason: message };
  }
}

/** Runs from the background worker every minute; cheap when there is nothing to do. */
export async function guestReminderTick(now = new Date()) {
  if (mongoose.connection.readyState !== 1) return;
  await queueDueReminders(now);
  const retry = await GuestReminder.find({ status: 'pending', nextAttemptAt: { $lte: now } }).select('_id').sort({ nextAttemptAt: 1 }).limit(20).lean();
  for (const r of retry) await deliverReminder(r._id, now);
}

/** Which reminder a booking can get by hand right now. */
export const manualKindAllowed = (kind, booking) => {
  if (!REMINDER_KINDS.includes(kind)) throw new AppError('Choose which email to send.', 400);
  if (!KIND_STATUSES[kind].includes(booking.status)) {
    const need = { arrival: 'a booking that has not checked in yet', checkout: 'a guest who is checked in', after_stay: 'a guest who has checked out' }[kind];
    throw new AppError(`This email is for ${need}. This booking is ${booking.status.toLowerCase()}.`, 409);
  }
};
