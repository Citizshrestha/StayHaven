// Guest registration (Ministry of Law, Justice and Parliamentary Affairs
// directive of 12 Nov 2026). Every person staying, children included, gives an
// official photo ID and contact details. Adults sharing a room each sign the
// consent form. A child's guardian is confirmed, or a parent agrees by phone.
// Room visitors are logged in and out. Check-in waits until the register for
// the room is complete, unless a manager overrides it with a logged reason.

import mongoose from 'mongoose';
import sharp from 'sharp';
import { Booking } from '../models/booking.schema.js';
import { Room } from '../models/room.schema.js';
import { ActivityLog } from '../models/activityLog.schema.js';
import { StayGuest, GuestIdPhoto, ID_TYPES, ID_TYPE_LABELS, CHILD_RELATIONSHIPS, CHILD_CHECKS } from '../models/stayGuest.schema.js';
import { RoomVisitor } from '../models/roomVisitor.schema.js';
import { AppError } from '../middleware/errorHandler.js';
import { isAllowedImageBuffer } from '../middleware/upload.js';
import { effectiveRole } from '../utils/roles.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('GuestRegistration');

export const OVERRIDE_ROLES = ['manager', 'hoteladmin', 'owner'];
const ACTIVE = ['Pending', 'Confirmed', 'Checked-In'];
export const MAX_GUESTS_PER_STAY = 20;

const text = (v, max) => (typeof v === 'string' ? v.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const phoneOf = (v) => text(v, 20);
const phoneOk = (v) => String(v || '').replace(/\D/g, '').length >= 7;
const idOf = (v) => (v && typeof v === 'object' && v._id ? String(v._id) : v ? String(v) : '');
const actorName = (u) => u?.fullname || u?.name || u?.username || '';

export const isNepali = (nationality) => /^(nepal|nepali|nepalese|np)$/i.test(String(nationality || '').trim());

// ── Reading the desk's form ──────────────────────────────────────────────────

function parseDate(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/**
 * Cleans the guest list sent by the desk. Only malformed input is an error
 * (400); missing details are allowed here and reported by registrationStatus.
 * Returns { guests } or { error }.
 */
export function parseGuests(input) {
  if (!Array.isArray(input)) return { error: 'Send the list of guests.' };
  if (input.length > MAX_GUESTS_PER_STAY) return { error: `A room can't have more than ${MAX_GUESTS_PER_STAY} guests.` };
  const guests = [];
  for (let i = 0; i < input.length; i += 1) {
    const raw = input[i] && typeof input[i] === 'object' ? input[i] : {};
    const label = `Guest ${i + 1}`;
    const kind = raw.kind === 'child' ? 'child' : raw.kind === 'adult' || raw.kind == null ? 'adult' : null;
    if (!kind) return { error: `${label}: choose adult or child.` };
    const fullName = text(raw.fullName, 120);
    if (fullName.length < 2) return { error: `${label}: enter the full name.` };
    const idType = raw.idType ? String(raw.idType) : '';
    if (idType && !ID_TYPES.includes(idType)) return { error: `${fullName}: choose a valid ID type.` };
    const idNumber = text(raw.idNumber, 40);
    if (idNumber && idNumber.length < 3) return { error: `${fullName}: the ID number looks too short.` };
    const dateOfBirth = parseDate(raw.dateOfBirth);
    if (dateOfBirth === undefined || (dateOfBirth && dateOfBirth > new Date())) return { error: `${fullName}: check the date of birth.` };
    const email = text(raw.email, 120).toLowerCase();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { error: `${fullName}: check the email address.` };
    const phone = phoneOf(raw.phone);
    if (phone && !phoneOk(phone)) return { error: `${fullName}: check the phone number.` };
    const gender = ['female', 'male', 'other'].includes(raw.gender) ? raw.gender : '';

    const c = raw.child && typeof raw.child === 'object' ? raw.child : {};
    let child;
    if (kind === 'child') {
      const guardianIndex = Number.isInteger(c.guardianIndex) ? c.guardianIndex : null;
      if (guardianIndex !== null && (guardianIndex < 0 || guardianIndex >= input.length || guardianIndex === i)) return { error: `${fullName}: choose the parent or guardian from the guests in the room.` };
      const relationship = CHILD_RELATIONSHIPS.includes(c.relationship) ? c.relationship : '';
      const checkedBy = CHILD_CHECKS.includes(c.checkedBy) ? c.checkedBy : '';
      const parentPhone = phoneOf(c.parentPhone);
      if (parentPhone && !phoneOk(parentPhone)) return { error: `${fullName}: check the parent's phone number.` };
      child = {
        guardianIndex,
        relationship,
        checkedBy,
        parentName: text(c.parentName, 120),
        parentPhone,
        parentConsent: c.parentConsent === true,
        note: text(c.note, 300),
      };
    }

    guests.push({
      _id: mongoose.isValidObjectId(raw._id) ? String(raw._id) : null,
      kind,
      fullName,
      gender,
      dateOfBirth,
      nationality: text(raw.nationality, 60),
      idType,
      idNumber,
      idIssuedBy: text(raw.idIssuedBy, 80),
      phone,
      email,
      permanentAddress: text(raw.permanentAddress, 300),
      temporaryAddress: text(raw.temporaryAddress, 300),
      visaNumber: text(raw.visaNumber, 40),
      fnmisRecorded: raw.fnmisRecorded === true,
      consentSigned: raw.consentSigned === true,
      child,
    });
  }
  return { guests };
}

// ── Is the room's register complete? ─────────────────────────────────────────

/**
 * What still stops check-in, in plain words. Works on stored records (with
 * child.guardian ids) and on parsed input (with child.guardianIndex).
 */
export function registrationStatus(guests) {
  const missing = [];
  const adults = guests.filter((g) => g.kind === 'adult');
  const children = guests.filter((g) => g.kind === 'child');
  if (!adults.length) missing.push('Register at least one adult.');
  const name = (g, i) => g.fullName || `Guest ${i + 1}`;
  const adultIds = new Set(adults.map((g) => idOf(g._id)).filter(Boolean));

  guests.forEach((g, i) => {
    const needs = [];
    if (!g.idType || !g.idNumber) needs.push('photo ID type and number');
    if (!g.nationality) needs.push('nationality');
    if (!g.permanentAddress) needs.push('permanent address');
    if (g.kind === 'adult' && !g.phone) needs.push('phone number');
    if (g.kind === 'adult' && adults.length >= 2 && !(g.consentSigned || g.consentSignedAt)) needs.push('signed consent form for sharing the room');
    if (g.kind === 'child') {
      const c = g.child || {};
      const guardian = c.guardianIndex != null ? guests[c.guardianIndex] : null;
      const withGuardian = ((guardian && guardian.kind === 'adult') || (c.guardian && adultIds.has(idOf(c.guardian))))
        && c.relationship && c.checkedBy;
      const parentAgreed = c.parentName && c.parentPhone && (c.parentConsent || c.parentConsentAt);
      if (!withGuardian && !parentAgreed) needs.push("a checked parent or guardian, or a parent's consent by phone");
    }
    if (needs.length) missing.push(`${name(g, i)}: ${needs.join(', ')}`);
  });
  return { complete: missing.length === 0, missing, adults: adults.length, children: children.length };
}

export async function stayRegistration(bookingId, dbSession = null) {
  const guests = await StayGuest.find({ booking: bookingId }).sort({ position: 1, createdAt: 1 }).session(dbSession).lean();
  return { guests, status: registrationStatus(guests) };
}

/**
 * Stops check-in until the room's register is complete. A manager, hotel admin
 * or owner may override with a written reason, which is logged.
 */
export async function assertRegistrationComplete({ booking, user, override = null, dbSession = null }) {
  const { status } = await stayRegistration(booking._id, dbSession);
  if (status.complete) return status;
  const role = effectiveRole(user);
  const canOverride = OVERRIDE_ROLES.includes(role);
  const reason = typeof override?.reason === 'string' ? override.reason.replace(/\s+/g, ' ').trim() : '';
  if (!override) {
    const err = new AppError(`Register the guests before check-in. Still needed: ${status.missing.join('; ')}`, 409);
    err.code = 'REGISTRATION_INCOMPLETE';
    err.data = { missing: status.missing, canOverride };
    throw err;
  }
  if (!canOverride) {
    const err = new AppError('Only a manager, hotel admin or owner can check in a guest whose registration is not complete.', 403);
    err.code = 'OVERRIDE_NOT_ALLOWED';
    throw err;
  }
  if (reason.length < 5 || reason.length > 300) throw new AppError('Give a reason (5 to 300 characters) for checking in without a complete registration.', 400);
  await ActivityLog.create([{
    hotel: booking.hotel?._id || booking.hotel, company: booking.company,
    entityType: 'booking', entityId: String(booking.bookingId || booking._id),
    action: 'checkin-without-registration',
    description: `Checked in without a complete guest registration. Missing: ${status.missing.join('; ').slice(0, 300)}. Reason: ${reason}`,
    icon: 'AlertTriangle', color: '#f59e0b',
    actor: user?._id, actorName: actorName(user),
  }], dbSession ? { session: dbSession } : undefined);
  return status;
}

// ── Saving the register ──────────────────────────────────────────────────────

const toDoc = (g, base, existing, actor) => {
  const consentSignedAt = g.kind === 'adult' && g.consentSigned ? (existing?.consentSignedAt || new Date()) : undefined;
  const doc = {
    ...base,
    kind: g.kind,
    fullName: g.fullName,
    gender: g.gender,
    dateOfBirth: g.dateOfBirth || undefined,
    nationality: g.nationality,
    idType: g.idType,
    idNumber: g.idNumber,
    idIssuedBy: g.idIssuedBy,
    phone: g.phone,
    email: g.email,
    permanentAddress: g.permanentAddress,
    temporaryAddress: g.temporaryAddress,
    visaNumber: isNepali(g.nationality) ? '' : g.visaNumber,
    fnmisRecorded: isNepali(g.nationality) ? false : g.fnmisRecorded,
    consentSignedAt,
    consentRecordedBy: consentSignedAt ? (existing?.consentSignedAt ? existing.consentRecordedBy : actorName(actor)) : undefined,
    recordedBy: actor?._id,
    recordedByName: actorName(actor),
  };
  if (g.kind === 'child') {
    const c = g.child;
    doc.child = {
      relationship: c.relationship,
      checkedBy: c.checkedBy,
      parentName: c.parentName,
      parentPhone: c.parentPhone,
      parentConsentAt: c.parentName && c.parentPhone && c.parentConsent ? (existing?.child?.parentConsentAt || new Date()) : undefined,
      note: c.note,
    };
  } else {
    doc.child = undefined;
  }
  return doc;
};

/**
 * Replaces the room's register with the desk's list. Records sent back with
 * their _id are updated (and keep their ID photo); the rest are new; records
 * left out are removed. The booking's adult and child counts follow the list.
 */
export async function saveRegistration({ booking, input, actor, dbSession = null }) {
  if (!ACTIVE.includes(booking.status)) throw new AppError(`This stay is ${String(booking.status).toLowerCase()}, so its guest register can't be changed.`, 409);
  const { guests, error } = parseGuests(input);
  if (error) throw new AppError(error, 400);
  if (!guests.some((g) => g.kind === 'adult')) throw new AppError('Register at least one adult.', 400);

  const room = booking.room ? await Room.findById(idOf(booking.room)).select('maxGuests roomNumber').session(dbSession).lean() : null;
  if (room?.maxGuests > 0 && guests.length > room.maxGuests) {
    throw new AppError(`Room ${room.roomNumber} takes up to ${room.maxGuests} guests. Move the extra guests to another room.`, 400);
  }

  const run = async (session) => {
    const existing = await StayGuest.find({ booking: booking._id }).session(session);
    const byId = new Map(existing.map((d) => [String(d._id), d]));
    const base = { hotel: idOf(booking.hotel), company: idOf(booking.company), booking: booking._id };
    const saved = [];
    for (let i = 0; i < guests.length; i += 1) {
      const g = guests[i];
      const current = g._id ? byId.get(g._id) : null;
      if (g._id && !current) throw new AppError(`${g.fullName}: this record belongs to another stay. Reload and try again.`, 409);
      const doc = { ...toDoc(g, base, current, actor), position: i };
      if (current) {
        current.set(doc);
        await current.save({ session });
        saved.push(current);
        byId.delete(g._id);
      } else {
        const [created] = await StayGuest.create([doc], { session });
        saved.push(created);
      }
    }
    // Children's guardians point at the saved adult records.
    for (let i = 0; i < guests.length; i += 1) {
      const g = guests[i];
      if (g.kind !== 'child') continue;
      const guardian = g.child.guardianIndex != null ? saved[g.child.guardianIndex] : null;
      saved[i].set('child.guardian', guardian && guardian.kind === 'adult' ? guardian._id : undefined);
      await saved[i].save({ session });
    }
    // Records no longer on the list go, with their ID photos.
    const removed = [...byId.values()].map((d) => d._id);
    if (removed.length) {
      await GuestIdPhoto.deleteMany({ stayGuest: { $in: removed } }, { session });
      await StayGuest.deleteMany({ _id: { $in: removed } }, { session });
    }
    const adults = guests.filter((g) => g.kind === 'adult').length;
    const children = guests.length - adults;
    await Booking.updateOne({ _id: booking._id }, { $set: { 'guests.adults': Math.min(adults, 10), 'guests.children': Math.min(children, 8) } }, { session });
    await ActivityLog.create([{
      hotel: base.hotel, company: base.company,
      entityType: 'guest', entityId: String(booking.bookingId || booking._id),
      action: 'guest-register-updated',
      description: `Guest register for ${room?.roomNumber ? `Room ${room.roomNumber}` : 'the stay'} saved: ${adults} adult${adults === 1 ? '' : 's'}, ${children} child${children === 1 ? '' : 'ren'}`,
      icon: 'Users', color: '#0ea5e9',
      actor: actor?._id, actorName: actorName(actor),
    }], { session });
  };

  if (dbSession) await run(dbSession);
  else {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() => run(session));
    } finally {
      await session.endSession();
    }
  }
  return stayRegistration(booking._id, dbSession);
}

// ── What the desk sees ───────────────────────────────────────────────────────

export function guestView(g, guests = []) {
  const guardianIndex = g.child?.guardian ? guests.findIndex((x) => String(x._id) === String(g.child.guardian)) : -1;
  return {
    _id: String(g._id),
    kind: g.kind,
    fullName: g.fullName,
    gender: g.gender || '',
    dateOfBirth: g.dateOfBirth ? new Date(g.dateOfBirth).toISOString().slice(0, 10) : '',
    nationality: g.nationality || '',
    idType: g.idType || '',
    idNumber: g.idNumber || '',
    idIssuedBy: g.idIssuedBy || '',
    phone: g.phone || '',
    email: g.email || '',
    permanentAddress: g.permanentAddress || '',
    temporaryAddress: g.temporaryAddress || '',
    visaNumber: g.visaNumber || '',
    fnmisRecorded: Boolean(g.fnmisRecorded),
    foreign: Boolean(g.nationality) && !isNepali(g.nationality),
    consentSigned: Boolean(g.consentSignedAt),
    consentSignedAt: g.consentSignedAt || null,
    consentRecordedBy: g.consentRecordedBy || '',
    child: g.kind === 'child' ? {
      guardianIndex: guardianIndex >= 0 ? guardianIndex : null,
      relationship: g.child?.relationship || '',
      checkedBy: g.child?.checkedBy || '',
      parentName: g.child?.parentName || '',
      parentPhone: g.child?.parentPhone || '',
      parentConsent: Boolean(g.child?.parentConsentAt),
      parentConsentAt: g.child?.parentConsentAt || null,
      note: g.child?.note || '',
    } : null,
    idPhoto: g.idPhoto?.file ? { uploadedAt: g.idPhoto.uploadedAt } : null,
    recordedByName: g.recordedByName || '',
    updatedAt: g.updatedAt,
  };
}

export const registrationView = ({ guests, status }) => ({
  guests: guests.map((g) => guestView(g, guests)),
  status,
});

// ── ID photos ────────────────────────────────────────────────────────────────

export const ID_PHOTO_MAX_BYTES = 6 * 1024 * 1024;
export const idPhotoRetentionDays = () => {
  const n = Number(process.env.GUEST_ID_PHOTO_RETENTION_DAYS);
  return Number.isFinite(n) && n >= 1 && n <= 3650 ? Math.floor(n) : 90;
};

async function scopedGuest(stayGuestId, inScope) {
  const guest = mongoose.isValidObjectId(stayGuestId) ? await StayGuest.findById(stayGuestId) : null;
  if (!guest || !inScope(guest.hotel)) throw new AppError('Guest not found', 404);
  return guest;
}

/** Stores a photo of the guest's ID: re-encoded (no location or camera data), at most 1600 px. */
export async function saveIdPhoto({ stayGuestId, file, actor, inScope = () => true }) {
  const guest = await scopedGuest(stayGuestId, inScope);
  const booking = await Booking.findById(guest.booking).select('status').lean();
  if (!booking || !ACTIVE.includes(booking.status)) throw new AppError("This stay has ended, so its ID photos can't be changed.", 409);
  if (!file?.buffer || !isAllowedImageBuffer(file.buffer)) throw new AppError('Choose a JPEG, PNG or WebP photo of the ID.', 400);
  let data;
  try {
    data = await sharp(file.buffer, { limitInputPixels: 40_000_000 }).rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 82, mozjpeg: true }).toBuffer();
  } catch {
    throw new AppError('That photo could not be read. Take it again.', 400);
  }
  const old = guest.idPhoto?.file;
  const [photo] = await GuestIdPhoto.create([{ hotel: guest.hotel, booking: guest.booking, stayGuest: guest._id, mime: 'image/jpeg', data, bytes: data.length, uploadedBy: actor?._id }]);
  guest.idPhoto = { file: photo._id, uploadedAt: new Date() };
  await guest.save();
  if (old) await GuestIdPhoto.deleteOne({ _id: old });
  await ActivityLog.create({
    hotel: guest.hotel, company: guest.company, entityType: 'guest', entityId: String(guest._id),
    action: 'guest-id-photo-added', description: `ID photo added for ${guest.fullName}`,
    icon: 'Camera', color: '#64748b', actor: actor?._id, actorName: actorName(actor),
  }).catch(() => {});
  return guest;
}

/** The photo, for one authorised viewer. Every view is logged. */
export async function readIdPhoto({ stayGuestId, actor, inScope = () => true }) {
  const guest = await scopedGuest(stayGuestId, inScope);
  const photo = guest.idPhoto?.file ? await GuestIdPhoto.findById(guest.idPhoto.file).select('+data mime').lean() : null;
  if (!photo) throw new AppError('This guest has no ID photo.', 404);
  await ActivityLog.create({
    hotel: guest.hotel, company: guest.company, entityType: 'guest', entityId: String(guest._id),
    action: 'guest-id-photo-viewed', description: `ID photo of ${guest.fullName} opened`,
    icon: 'Eye', color: '#64748b', actor: actor?._id, actorName: actorName(actor),
  }).catch(() => {});
  return { mime: photo.mime, data: Buffer.from(photo.data.buffer || photo.data) };
}

export async function removeIdPhoto({ stayGuestId, actor, inScope = () => true }) {
  const guest = await scopedGuest(stayGuestId, inScope);
  if (!guest.idPhoto?.file) return guest;
  await GuestIdPhoto.deleteOne({ _id: guest.idPhoto.file });
  guest.idPhoto = undefined;
  await guest.save();
  await ActivityLog.create({
    hotel: guest.hotel, company: guest.company, entityType: 'guest', entityId: String(guest._id),
    action: 'guest-id-photo-removed', description: `ID photo removed for ${guest.fullName}`,
    icon: 'Trash2', color: '#64748b', actor: actor?._id, actorName: actorName(actor),
  }).catch(() => {});
  return guest;
}

/** Deletes ID photos of stays that ended more than the retention period ago. */
export async function purgeExpiredIdPhotos(now = new Date()) {
  const cutoff = new Date(now.getTime() - idPhotoRetentionDays() * 86400000);
  const candidates = await GuestIdPhoto.find({ createdAt: { $lt: cutoff } }).select('booking stayGuest').limit(500).lean();
  if (!candidates.length) return 0;
  const ended = await Booking.find({
    _id: { $in: [...new Set(candidates.map((c) => String(c.booking)))] },
    status: { $nin: ACTIVE },
    $or: [{ checkedOutAt: { $lt: cutoff } }, { checkedOutAt: null, updatedAt: { $lt: cutoff } }],
  }).select('_id').lean();
  const endedIds = new Set(ended.map((b) => String(b._id)));
  const expired = candidates.filter((c) => endedIds.has(String(c.booking)));
  if (!expired.length) return 0;
  await GuestIdPhoto.deleteMany({ _id: { $in: expired.map((c) => c._id) } });
  await StayGuest.updateMany({ _id: { $in: expired.map((c) => c.stayGuest) } }, { $unset: { idPhoto: 1 } });
  logger.info('Deleted expired guest ID photos', { count: expired.length });
  return expired.length;
}

// ── Room visitors ────────────────────────────────────────────────────────────

export function parseVisitor(body = {}) {
  const fullName = text(body.fullName, 120);
  const phone = phoneOf(body.phone);
  const idType = ID_TYPES.includes(body.idType) ? body.idType : '';
  const idNumber = text(body.idNumber, 40);
  if (fullName.length < 2) return { error: "Enter the visitor's full name." };
  if (!phoneOk(phone)) return { error: "Enter the visitor's phone number." };
  if (!idType || idNumber.length < 3) return { error: "Enter the visitor's photo ID type and number." };
  return { visitor: { fullName, phone, idType, idNumber, address: text(body.address, 300), purpose: text(body.purpose, 200) } };
}

export async function signInVisitor({ bookingId, body, actor, inScope = () => true }) {
  const { visitor, error } = parseVisitor(body);
  if (error) throw new AppError(error, 400);
  const booking = mongoose.isValidObjectId(bookingId) ? await Booking.findById(bookingId).populate('room', 'roomNumber').lean() : null;
  if (!booking || !inScope(booking.hotel)) throw new AppError('Booking not found', 404);
  if (booking.status !== 'Checked-In') throw new AppError('Visitors can only go to a room whose guest is checked in.', 409);
  const lead = await StayGuest.findOne({ booking: booking._id, kind: 'adult' }).sort({ position: 1 }).select('fullName').lean();
  return RoomVisitor.create({
    hotel: booking.hotel, company: booking.company, booking: booking._id,
    roomNumber: booking.room?.roomNumber ? String(booking.room.roomNumber) : '',
    guestName: lead?.fullName || booking.guestInfo?.name || 'Guest',
    ...visitor,
    inAt: new Date(), inBy: actor?._id, inByName: actorName(actor),
  });
}

export async function signOutVisitor({ visitorId, actor, inScope = () => true }) {
  const current = mongoose.isValidObjectId(visitorId) ? await RoomVisitor.findById(visitorId).select('hotel outAt').lean() : null;
  if (!current || !inScope(current.hotel)) throw new AppError('Visitor not found', 404);
  const updated = await RoomVisitor.findOneAndUpdate(
    { _id: current._id, outAt: null },
    { $set: { outAt: new Date(), outBy: actor?._id, outByName: actorName(actor) } },
    { returnDocument: 'after' },
  );
  if (!updated) throw new AppError('This visitor has already left.', 409);
  return updated;
}

export const visitorView = (v) => ({
  _id: String(v._id), booking: String(v.booking), roomNumber: v.roomNumber || '', guestName: v.guestName || '',
  fullName: v.fullName, phone: v.phone, idType: v.idType, idNumber: v.idNumber, address: v.address || '', purpose: v.purpose || '',
  inAt: v.inAt, outAt: v.outAt || null, inByName: v.inByName || '', outByName: v.outByName || '',
});

// ── The register (for police and FNMIS) ──────────────────────────────────────

/** Stays in [from, to): checked in before `to` and not checked out before `from`. */
export async function registerEntries({ hotelFilter, from, to, foreign = false }) {
  const stays = await Booking.find({
    ...hotelFilter,
    checkedInAt: { $lt: to },
    $or: [{ checkedOutAt: null }, { checkedOutAt: { $gte: from } }],
  }).populate('room', 'roomNumber').select('room checkedInAt checkedOutAt confirmationCode bookingId hotel').lean();
  if (!stays.length) return [];
  const byId = new Map(stays.map((b) => [String(b._id), b]));
  const guests = await StayGuest.find({ booking: { $in: stays.map((b) => b._id) } }).sort({ booking: 1, position: 1 }).lean();
  const byGuestId = new Map(guests.map((g) => [String(g._id), g]));
  return guests
    .filter((g) => !foreign || (g.nationality && !isNepali(g.nationality)))
    .map((g) => {
      const stay = byId.get(String(g.booking));
      const guardian = g.child?.guardian ? byGuestId.get(String(g.child.guardian)) : null;
      return {
        _id: String(g._id),
        booking: String(g.booking),
        bookingRef: stay?.confirmationCode || stay?.bookingId || '',
        roomNumber: stay?.room?.roomNumber ? String(stay.room.roomNumber) : '',
        arrivedAt: stay?.checkedInAt || null,
        departedAt: stay?.checkedOutAt || null,
        ...guestView(g, []),
        guardianName: guardian?.fullName || '',
      };
    })
    .sort((a, b) => new Date(a.arrivedAt) - new Date(b.arrivedAt) || a.roomNumber.localeCompare(b.roomNumber));
}

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const toCsv = (rows) => rows.map((r) => r.map(csvCell).join(',')).join('\r\n');

export function localTime(value, timeZone) {
  if (!value) return '';
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .format(new Date(value)).replace(',', '');
  } catch {
    return new Date(value).toISOString().slice(0, 16).replace('T', ' ');
  }
}

export function registerCsv(entries, timeZone) {
  const header = ['Room', 'Arrived', 'Left', 'Full name', 'Adult or child', 'Gender', 'Date of birth', 'Nationality', 'ID type', 'ID number', 'ID issued by',
    'Phone', 'Email', 'Permanent address', 'Temporary address', 'Visa number', 'Entered in FNMIS', 'Parent or guardian', 'Consent form signed', 'Booking'];
  const rows = entries.map((e) => [
    e.roomNumber, localTime(e.arrivedAt, timeZone), localTime(e.departedAt, timeZone), e.fullName, e.kind === 'child' ? 'Child' : 'Adult', e.gender, e.dateOfBirth,
    e.nationality, ID_TYPE_LABELS[e.idType] || e.idType, e.idNumber, e.idIssuedBy, e.phone, e.email, e.permanentAddress, e.temporaryAddress,
    e.foreign ? e.visaNumber : '', e.foreign ? (e.fnmisRecorded ? 'Yes' : 'No') : '',
    e.kind === 'child' ? (e.guardianName ? `${e.guardianName} (${e.child?.relationship || 'guardian'})` : e.child?.parentName ? `${e.child.parentName}, ${e.child.parentPhone} (agreed by phone)` : '') : '',
    e.kind === 'adult' ? (e.consentSigned ? 'Yes' : '') : '',
    e.bookingRef,
  ]);
  return toCsv([header, ...rows]);
}

export function visitorsCsv(visitors, timeZone) {
  const header = ['Room', 'Guest visited', 'Visitor', 'Phone', 'ID type', 'ID number', 'Address', 'Purpose', 'Came in', 'Left', 'Recorded by'];
  const rows = visitors.map((v) => [v.roomNumber, v.guestName, v.fullName, v.phone, ID_TYPE_LABELS[v.idType] || v.idType, v.idNumber, v.address, v.purpose,
    localTime(v.inAt, timeZone), localTime(v.outAt, timeZone), v.inByName]);
  return toCsv([header, ...rows]);
}
