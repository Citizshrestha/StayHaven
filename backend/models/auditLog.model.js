import mongoose from "mongoose";

const auditLogSchema = new mongoose.Schema(
  {
    admin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      // These attempts have no authenticated actor. The target, if known, is resourceId.
      required() {
        return !["staff_login_failure", "staff_account_locked", "staff_password_reset_requested"].includes(this.action);
      },
      index: true,
    },
    adminEmail: {
      type: String,
    },
    action: {
      type: String,
      required: true,
    },
    resource: {
      type: String,
      required: true,
    },
    // Mixed: most resources are documents (ObjectId), but some audited
    // resources are keyed by a string ("singleton" settings, a role name).
    resourceId: {
      type: mongoose.Schema.Types.Mixed,
    },
    before: {
      type: mongoose.Schema.Types.Mixed,
    },
    after: {
      type: mongoose.Schema.Types.Mixed,
    },
    ip: {
      type: String,
    },
    userAgent: {
      type: String,
    },
    severity: {
      type: String,
      enum: ["info", "warning", "critical"],
      default: "info",
    },
  },
  { timestamps: true }
);

// Indexes for production performance
auditLogSchema.index({ admin: 1, createdAt: -1 });
auditLogSchema.index({ resource: 1, createdAt: -1 });
auditLogSchema.index({ severity: 1, createdAt: -1 });
auditLogSchema.index({ createdAt: -1 });

export const AuditLog = mongoose.model("AuditLog", auditLogSchema);
export const PendingAudit = mongoose.model("PendingAudit", auditLogSchema);
