import { AuditLog, PendingAudit } from "../models/auditLog.model.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger("Audit");

// Callers may pass whole documents. Keep operational facts, never free text,
// account details, request headers, credentials or nested snapshots.
const auditFields = new Set([
  "status", "role", "companyRole", "isActive", "isDeleted", "permanentlyDeleted",
  "enabled", "maintenanceMode", "maintenanceScheduledEnd", "currency", "timezone",
  "locale", "dateFormat", "globalCommissionRate", "bookingTaxRate", "rate", "scope",
  "validFrom", "validUntil", "listingFee", "dueDays", "amount", "total", "method",
  "kind", "value", "gateway", "provider", "environment", "connected", "sent", "emailSent", "version",
  "afterClose", "pricePaisa", "endsAt", "days", "tendered", "change", "flatFee",
  "isFeatured", "sections", "period", "created", "skipped", "due", "noCharge",
]);

const auditFacts = (data) => {
  if (!data) return null;
  const facts = {};
  for (const key of auditFields) {
    const value = data[key];
    if (typeof value === "boolean" || Number.isFinite(value) || value instanceof Date ||
        (typeof value === "string" && /^[\w ./+:-]{1,64}$/.test(value))) {
      facts[key] = value;
    }
  }
  return facts;
};

export const logAudit = async (adminId, action, resource, resourceId, before, after, _req, session) => {
  let severity = "info";
  if (/delete|suspend|login_failure|account_locked/.test(action)) severity = "warning";
  if (/maintenance|payment|refund|password|commission|bank_account/.test(action) || resource === "platformSettings") severity = "critical";

  const event = new AuditLog({
    admin: adminId, action, resource, resourceId, severity,
    before: auditFacts(before), after: auditFacts(after), createdAt: new Date(),
  });
  try {
    await event.save({ session });
  } catch (error) {
    const meta = { eventId: String(event._id), action, resource };
    if (session) {
      logger.error("Audit write failed. Aborting change. Check auditlogs writes before retrying.", meta);
      throw error;
    }
    // The caller has already committed. Keep the same ID even if the original
    // insert succeeded and only the acknowledgement was lost.
    try {
      await PendingAudit.create(event.toObject());
    } catch {
      logger.error("Audit storage unavailable. Reconcile this action manually and check MongoDB writes.", {
        ...meta, actorId: event.admin, resourceId: event.resourceId, occurredAt: event.createdAt, severity,
      });
      return;
    }
    logger.error("Audit write queued for retry. Check auditlogs writes and the pendingaudits backlog.", meta);
  }
};

export async function retryPendingAudits() {
  const pending = await PendingAudit.find().sort({ createdAt: 1 }).limit(50).lean();
  for (const event of pending) {
    try {
      await AuditLog.updateOne({ _id: event._id }, { $setOnInsert: event }, { upsert: true, timestamps: false });
      await PendingAudit.deleteOne({ _id: event._id });
    } catch {
      logger.error("Audit replay failed. Check MongoDB writes. Event remains queued.", { eventId: String(event._id) });
    }
  }
}

export const auditMiddleware = (req, res, next) => {
  const audit = (action, resource, resourceId, before, after) =>
    logAudit(req.user?._id, action, resource, resourceId, before, after, req);

  const staffEvent = (action, actor, target = actor) =>
    logAudit(actor, action, "staff_auth", /^[a-f0-9]{24}$/i.test(target) ? target : null, null, null, req);
  audit.loginSuccess = (id) => staffEvent("staff_login_success", id);
  audit.loginFailure = (id) => staffEvent("staff_login_failure", null, id);
  audit.accountLocked = (id) => staffEvent("staff_account_locked", null, id);
  audit.logout = (id) => staffEvent("staff_logout", id);
  audit.passwordChanged = (id) => staffEvent("staff_password_changed", id);
  audit.passwordResetRequested = (id) => staffEvent("staff_password_reset_requested", null, id);
  audit.passwordResetCompleted = (id) => staffEvent("staff_password_reset_completed", id);

  req.audit = audit;
  next();
};
