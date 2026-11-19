import mongoose from "mongoose";

const guestRequestSchema = new mongoose.Schema(
  {
    hotel: { type: mongoose.Schema.Types.ObjectId, ref: "Hotel", required: true },
    company: { type: mongoose.Schema.Types.ObjectId, ref: "Company", required: true, index: true },
    booking: { type: mongoose.Schema.Types.ObjectId, ref: "Booking" },
    room: { type: mongoose.Schema.Types.ObjectId, ref: "Room" },
    roomNumber: { type: String, required: true },
    guest: { type: mongoose.Schema.Types.ObjectId, ref: "Guest" },
    guestName: { type: String },
    // For authenticated guest portal: link request to registered user
    guestInfo: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      email: { type: String },
      phone: { type: String },
    },
    description: { type: String, required: true, maxlength: 500 },
    category: {
      type: String,
      enum: ["Room Service", "Checkout", "Maintenance", "Amenities", "Other"],
      default: "Other",
    },
    urgency: {
      type: String,
      enum: ["urgent", "medium", "low"],
      default: "medium",
    },
    status: {
      type: String,
      enum: ["open", "assigned", "ignored", "resolved", "denied"],
      default: "open",
    },
    // Where the request came from: the logged-in guest portal, an anonymous
    // room QR scan, or staff entering it on a guest's behalf.
    source: { type: String, enum: ["portal", "room_qr", "staff"], default: "portal" },
    // Precise ask behind the category (room QR quick actions).
    kind: { type: String, enum: ["housekeeping", "amenities", "maintenance", "concierge", "checkout"] },
    // Anonymous QR device that raised it (for live status back to that phone).
    guestSessionId: { type: String, maxlength: 100 },
    // false = no checked-in booking was found for the room when it was raised.
    verifiedStay: { type: Boolean },
    assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    assignedToName: { type: String },
    timeRemainingMinutes: { type: Number },
    isOverdue: { type: Boolean, default: false },
    resolvedAt: { type: Date },
    resolvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    resolvedByName: { type: String },
  },
  { timestamps: true }
);

// ═════════════════════════════════════════════════════════════════════════════
// INDEXES FOR PRODUCTION PERFORMANCE
// ═════════════════════════════════════════════════════════════════════════════

// Dashboard queries (most common - open requests by urgency)
guestRequestSchema.index({ hotel: 1, status: 1, urgency: 1 });
guestRequestSchema.index({ hotel: 1, status: 1, createdAt: -1 });
guestRequestSchema.index({ company: 1, status: 1 });
guestRequestSchema.index({ hotel: 1, urgency: 1 });

// Room-based queries
guestRequestSchema.index({ room: 1, status: 1 });
guestRequestSchema.index({ roomNumber: 1, status: 1 });

// Staff assignment queries
guestRequestSchema.index({ assignedTo: 1, status: 1 });
guestRequestSchema.index({ hotel: 1, assignedTo: 1, status: 1 });

// Overdue request queries
guestRequestSchema.index({ hotel: 1, isOverdue: 1, status: 1 });
guestRequestSchema.index({ isOverdue: 1, status: 1, createdAt: -1 });

// Category filtering
guestRequestSchema.index({ hotel: 1, category: 1, status: 1 });

// Guest lookup
guestRequestSchema.index({ guest: 1, createdAt: -1 });
guestRequestSchema.index({ guestSessionId: 1, createdAt: -1 }, { sparse: true });
guestRequestSchema.index({ room: 1, kind: 1, status: 1, createdAt: -1 });
guestRequestSchema.index({ booking: 1, status: 1 });

export const GuestRequest = mongoose.model("GuestRequest", guestRequestSchema);
