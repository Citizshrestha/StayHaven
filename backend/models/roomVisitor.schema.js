import mongoose from 'mongoose';

/**
 * RoomVisitor — someone who visits a guest's room: who they are, how to reach
 * them, and when they went in and came out (Ministry of Law directive of
 * 12 Nov 2026).
 */
const roomVisitorSchema = new mongoose.Schema({
  hotel: { type: mongoose.Schema.Types.ObjectId, ref: 'Hotel', required: true },
  company: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', required: true },
  booking: { type: mongoose.Schema.Types.ObjectId, ref: 'Booking', required: true },
  roomNumber: { type: String, trim: true, maxlength: 20 },
  guestName: { type: String, trim: true, maxlength: 120 },

  fullName: { type: String, required: true, trim: true, maxlength: 120 },
  phone: { type: String, required: true, trim: true, maxlength: 20 },
  idType: { type: String, required: true, trim: true, maxlength: 40 },
  idNumber: { type: String, required: true, trim: true, maxlength: 40 },
  address: { type: String, trim: true, maxlength: 300 },
  purpose: { type: String, trim: true, maxlength: 200 },

  inAt: { type: Date, required: true },
  outAt: { type: Date },
  inBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  inByName: { type: String, maxlength: 120 },
  outBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  outByName: { type: String, maxlength: 120 },
}, { timestamps: true });

roomVisitorSchema.index({ hotel: 1, inAt: -1 });
roomVisitorSchema.index({ hotel: 1, outAt: 1 });
roomVisitorSchema.index({ booking: 1, inAt: -1 });

export const RoomVisitor = mongoose.model('RoomVisitor', roomVisitorSchema);
