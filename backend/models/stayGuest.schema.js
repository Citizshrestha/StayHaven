import mongoose from 'mongoose';

/**
 * StayGuest — one person staying in a room, adult or child, as the front desk
 * registered them (Ministry of Law directive of 12 Nov 2026). Each needs an
 * official photo ID and contact details. Adults sharing a room each sign the
 * consent form. A child's guardian is checked, or a parent agreed by phone.
 * A record can be saved half-filled while the guest finds their documents;
 * check-in waits until every record is complete (services/guestRegistration.js).
 */

export const ID_TYPES = ['citizenship', 'passport', 'national-id', 'voter-id', 'driving-licence', 'other-government'];
export const ID_TYPE_LABELS = {
  citizenship: 'Citizenship certificate',
  passport: 'Passport',
  'national-id': 'National ID card',
  'voter-id': 'Voter ID card',
  'driving-licence': 'Driving licence',
  'other-government': 'Other government photo ID',
};
export const CHILD_RELATIONSHIPS = ['parent', 'guardian'];
export const CHILD_CHECKS = ['document', 'other'];

const stayGuestSchema = new mongoose.Schema({
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true },
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
  kind: { type: String, enum: ['adult', 'child'], required: true },
  position: { type: Number, default: 0 },

  fullName: { type: String, required: true, trim: true, maxlength: 120 },
  gender: { type: String, enum: ['female', 'male', 'other', ''], default: '' },
  dateOfBirth: { type: Date },
  nationality: { type: String, trim: true, maxlength: 60 },
  idType: { type: String, enum: [...ID_TYPES, ''], default: '' },
  idNumber: { type: String, trim: true, maxlength: 40 },
  idIssuedBy: { type: String, trim: true, maxlength: 80 },
  phone: { type: String, trim: true, maxlength: 20 },
  email: { type: String, trim: true, lowercase: true, maxlength: 120 },
  permanentAddress: { type: String, trim: true, maxlength: 300 },
  temporaryAddress: { type: String, trim: true, maxlength: 300 },

  // Foreign guests (FNMIS): visa details and whether the desk has entered
  // them in the Department of Immigration's system.
  visaNumber: { type: String, trim: true, maxlength: 40 },
  fnmisRecorded: { type: Boolean, default: false },

  // Children: who is responsible for them and how the desk confirmed it.
  child: {
    // With a parent or guardian staying in the room…
    guardian: { type: mongoose.Schema.Types.ObjectId, ref: 'StayGuest' },
    relationship: { type: String, enum: [...CHILD_RELATIONSHIPS, ''], default: '' },
    checkedBy: { type: String, enum: [...CHILD_CHECKS, ''], default: '' },
    // …or alone / with someone else: a parent or guardian agreed by phone.
    parentName: { type: String, trim: true, maxlength: 120 },
    parentPhone: { type: String, trim: true, maxlength: 20 },
    parentConsentAt: { type: Date },
    note: { type: String, trim: true, maxlength: 300 },
  },

  // Adults sharing a room: each one's signed consent form (kept on paper).
  consentSignedAt: { type: Date },
  consentRecordedBy: { type: String, trim: true, maxlength: 120 },

  idPhoto: {
    file: { type: mongoose.Schema.Types.ObjectId, ref: 'GuestIdPhoto' },
    uploadedAt: { type: Date },
  },

  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  recordedByName: { type: String, maxlength: 120 },
}, { timestamps: true });

stayGuestSchema.index({ booking: 1, position: 1 });
stayGuestSchema.index({ hotel: 1, createdAt: -1 });
stayGuestSchema.index({ hotel: 1, nationality: 1, createdAt: -1 });

export const StayGuest = mongoose.model('StayGuest', stayGuestSchema);

// A photo of a guest's ID, kept apart from the register and never returned
// with it. Opened one at a time, logged, and deleted a set time after the stay.
const guestIdPhotoSchema = new mongoose.Schema({
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true },
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
  stayGuest: { type: mongoose.Schema.Types.ObjectId, ref: 'StayGuest', required: true },
  mime: { type: String, required: true },
  data: { type: Buffer, required: true, select: false },
  bytes: { type: Number, required: true },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });

guestIdPhotoSchema.index({ stayGuest: 1 });
guestIdPhotoSchema.index({ booking: 1 });

export const GuestIdPhoto = mongoose.model('GuestIdPhoto', guestIdPhotoSchema);
