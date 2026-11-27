import { BlockedEmail } from "../models/blockedEmail.schema.js";
import { AppError } from "../middleware/errorHandler.js";

export const BLOCKED_EMAIL_MESSAGE = "This email address can't be used on StayHaven.";

const clean = (email) => (typeof email === "string" ? email.trim().toLowerCase() : "");

export const isEmailBlocked = async (email) => {
  const e = clean(email);
  return e ? Boolean(await BlockedEmail.exists({ email: e })) : false;
};

/** Throws a 403 for an email that was permanently deleted. */
export const assertEmailAllowed = async (email) => {
  if (await isEmailBlocked(email)) throw new AppError(BLOCKED_EMAIL_MESSAGE, 403);
};

export const blockEmail = async (email, { blockedBy = null, fullname = null, role = null } = {}) => {
  const e = clean(email);
  if (!e) return;
  await BlockedEmail.updateOne({ email: e }, { $set: { blockedBy, fullname, role } }, { upsert: true });
};
