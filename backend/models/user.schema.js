import mongoose from "mongoose";
import { ACCESS_FIELDS, announceAccessChange, updateTouchesAccess } from "../utils/accessEvents.js";
import bcrypt from "bcryptjs";
import { assertEmailAllowed } from "../services/blockedEmails.js";

const userSchema = new mongoose.Schema(
  {
    fullname: {
      type: String,
      required: true,
      trim: true,
    },
    username: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    password: {
      type: String,
      required: true,
    },
    passwordChangedAt: { type: Date, default: null },
    profilePicture: {
      type: String,
      default: null,
    },
    role: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Role",
    },
    company: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Company",
      default: null,
      index: true,
    },
    companyRole: {
      type: String,
      enum: [
        "owner",
        "admin",
        "manager",
        "hoteladmin",
        "chief",
        "waiter",
        "receptionist",
        "housekeeping",
        "maintenance",
      ],
    },
    permissions: {
      type: [String],
      default: [],
      // Examples: 'view_bookings', 'create_bookings', 'manage_rooms', 'view_reports', etc.
    },
    assignedProperties: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Hotel",
      },
    ], // Properties this user can manage (if not owner/admin)
    roomNumber: {
      type: String,
      default: null,
    },
    contact: {
      type: String,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    staffRemovedAt: { type: Date, default: null },
    // OTP fields for password reset
    resetOtp: {
      type: String,
      default: "",
    },
    resetOtpExpireAt: {
      type: Number,
      default: 0,
    },
    // Google OAuth fields
    isGoogleUser: {
      type: Boolean,
      default: false,
    },
    googleId: {
      type: String,
      default: null,
    },
    wishlist: {
      type: [String],
      default: [],
    },
    refreshToken: {
      type: String,
      default: null,
    },
    // SHA-256 of the staff refresh token that was just rotated out, kept for a
    // few seconds so two tabs refreshing at once don't trip reuse detection.
    previousRefreshTokenHash: { type: String, default: null, select: false },
    refreshRotatedAt: { type: Date, default: null, select: false },
    inviteToken: {
      type: String,
      default: null,
    },
    inviteTokenExpireAt: {
      type: Date,
      default: null,
    },
    accountStatus: {
      type: String,
      enum: ["invited", "pending", "active", "deactivated"],
      default: "invited",
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    invitedAt: {
      type: Date,
      default: null,
    },
    onboardedAt: {
      type: Date,
      default: null,
    },
    // A hotel's invitation to an existing guest account (services/staffInvites.js).
    // The account stays a guest until the invitation is accepted.
    staffInvite: {
      type: new mongoose.Schema({
        role: { type: String, enum: ["chief", "waiter", "receptionist", "housekeeping", "maintenance", "manager"], required: true },
        company: { type: mongoose.Schema.Types.ObjectId, ref: "Company", required: true },
        property: { type: mongoose.Schema.Types.ObjectId, ref: "Hotel", required: true },
        invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
        invitedAt: { type: Date, default: Date.now },
      }, { _id: false }),
      default: undefined,
    },
    // Brute force protection fields
    loginAttempts: {
      type: Number,
      default: 0,
    },
    lockUntil: {
      type: Date,
      default: null,
    },
    // Soft delete fields
    isDeleted: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // A person who deleted their own account gets their email and username
    // freed so they can sign up again; the originals are kept here so the
    // StayHaven Admin still sees whose account it was.
    deletedEmail: { type: String, default: null },
    deletedUsername: { type: String, default: null },
    lastLoginAt: {
      type: Date,
      default: null,
    },
    // Which Terms of Service and Privacy Policy versions the person agreed to
    // when signing up (null = that page wasn't published yet).
    legalAcceptance: {
      termsVersion: { type: Number, default: null },
      privacyVersion: { type: Number, default: null },
      acceptedAt: { type: Date, default: null },
    },
  },
  { timestamps: true }
);

userSchema.pre("save", async function (next) {
  try {
    // Every way of creating an account passes through here, so an email that
    // was deleted permanently can't come back through signup, staff invites,
    // Google sign-in or a booking.
    if (this.isNew) await assertEmailAllowed(this.email);
  } catch (err) {
    return next(err);
  }
  if (this.isModified("password")) {
    // Only the verified signup controller may copy a server-generated hash.
    if (!this.$locals.passwordAlreadyHashed) this.password = await bcrypt.hash(this.password, 10);
    if (!this.isNew) {
      this.passwordChangedAt = new Date();
      this.refreshToken = null;
    }
  }
  next();
});

// Access changes reach live sockets at once: whoever loses access is
// disconnected, and anyone who keeps it reconnects with fresh permissions.
userSchema.pre("save", function () {
  if (!this.isNew && ACCESS_FIELDS.some((f) => this.isModified(f))) this.$locals.accessChanged = true;
});
userSchema.post("save", function (doc) {
  if (doc.$locals?.accessChanged) {
    doc.$locals.accessChanged = false;
    announceAccessChange([doc._id]);
  }
});
async function rememberAccessTargets() {
  const isDelete = /delete/i.test(this.op || "");
  if (!isDelete && !updateTouchesAccess(this.getUpdate())) return;
  const ids = await this.model.find(this.getFilter()).select("_id").limit(5000).lean();
  this._accessTargets = ids.map((d) => d._id);
}
function announceAccessTargets() {
  if (this._accessTargets?.length) announceAccessChange(this._accessTargets);
}
for (const op of ["updateOne", "updateMany", "findOneAndUpdate", "deleteOne", "deleteMany", "findOneAndDelete"]) {
  userSchema.pre(op, { document: false, query: true }, rememberAccessTargets);
  userSchema.post(op, { document: false, query: true }, announceAccessTargets);
}

userSchema.index({ company: 1, companyRole: 1 });
userSchema.index({ inviteToken: 1 }, { partialFilterExpression: { inviteToken: { $type: "string" } } });
userSchema.index({ "staffInvite.company": 1, "staffInvite.property": 1 }, { partialFilterExpression: { "staffInvite.role": { $exists: true } } });

// Method to compare password
userSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

// Brute force protection constants
const MAX_LOGIN_ATTEMPTS = 6; // Allow 6 failed attempts before locking
const LOCK_TIME_MS = 30 * 60 * 1000; // 30 minutes

/**
 * Virtual property: check if the account is currently locked
 */
userSchema.virtual("isLocked").get(function () {
  return !!(this.lockUntil && this.lockUntil > Date.now());
});

/**
 * Increment login attempts and lock the account if threshold is exceeded
 */
userSchema.methods.incrementLoginAttempts = async function () {
  // If previous lock has expired, reset attempts and lock
  if (this.lockUntil && this.lockUntil < Date.now()) {
    return this.updateOne({
      $set: { loginAttempts: 1 },
      $unset: { lockUntil: 1 },
    });
  }

  const updates = { $inc: { loginAttempts: 1 } };

  // Lock the account if we've reached max attempts and it's not already locked
  if (this.loginAttempts + 1 >= MAX_LOGIN_ATTEMPTS && !this.isLocked) {
    updates.$set = { lockUntil: new Date(Date.now() + LOCK_TIME_MS) };
  }

  return this.updateOne(updates);
};

/**
 * Reset login attempts after a successful login
 */
userSchema.methods.resetLoginAttempts = async function () {
  return this.updateOne({
    $set: { loginAttempts: 0 },
    $unset: { lockUntil: 1 },
  });
};

userSchema.methods.validatePassword = function (password) {
  const errors = [];

  if (password.length < 8) {
    errors.push("Password must be at least 8 characters long");
  }

  if (!/[A-Z]/.test(password)) {
    errors.push("Password must contain at least one uppercase letter");
  }

  if (!/[a-z]/.test(password)) {
    errors.push("Password must contain at least one lowercase letter");
  }

  // At least one number
  if (!/[0-9]/.test(password)) {
    errors.push("Password must contain at least one number");
  }

  // At least one special character
  if (!/[!@#$%^&*(),.?":{}|<>]/.test(password)) {
    errors.push(
      "Password must contain at least one special character (!@#$%^&*...)"
    );
  }

  return {
    isValid: errors.length === 0,
    errors: errors,
  };
};

export const User = mongoose.model("User", userSchema);
