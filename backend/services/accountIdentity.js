import { User } from "../models/user.schema.js";
import { Booking } from "../models/booking.schema.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger("AccountIdentity");

// A person who deletes their own account can sign up again with the same email
// without asking StayHaven. The deleted account stays (bookings, payments and
// audit history point at it), but it stops holding the email and username,
// which are unique. The original values are kept on the record so the
// StayHaven Admin still sees whose account it was, and can restore it while
// the email is free.

const FREED_DOMAIN = "deleted.stayhaven.invalid";

export const freedEmail = (id) => `deleted.${id}@${FREED_DOMAIN}`;
export const freedUsername = (id) => `deleted_${id}`;
export const isFreedEmail = (email) => typeof email === "string" && email.endsWith(`@${FREED_DOMAIN}`);

// The email/username to show for an account: the real one, even after it was freed.
export const shownEmail = (user) => user?.deletedEmail || user?.email;
export const shownUsername = (user) => user?.deletedUsername || user?.username;

// The stay in progress or still to come, if there is one: the person would
// lose the only way to see and manage it. An online checkout that ran out of
// time no longer counts.
export const findLiveStay = (userId) => {
  const now = new Date();
  return Booking.findOne({
    user: userId,
    checkOut: { $gte: now },
    $or: [
      { status: { $in: ["Confirmed", "Checked-In"] } },
      { status: "Pending", $or: [{ paymentHoldExpiresAt: null }, { paymentHoldExpiresAt: { $exists: false } }, { paymentHoldExpiresAt: { $gt: now } }] },
    ],
  }).select("bookingId status checkIn checkOut").lean();
};

export const hasLiveStay = async (userId) => Boolean(await findLiveStay(userId));

// Frees the email and username of a deleted account. `user` is a lean or
// hydrated document of a soft-deleted account. Safe to call twice.
export const releaseAccountIdentity = async (user) => {
  if (!user || user.deletedEmail || isFreedEmail(user.email)) return false;
  // Past bookings keep the guest's name and contact on the booking itself.
  await Booking.updateMany(
    { user: user._id, $or: [{ "guestInfo.name": { $in: [null, ""] } }, { guestInfo: { $exists: false } }] },
    { $set: { "guestInfo.name": user.fullname || user.username || "Former guest", "guestInfo.email": user.email, ...(user.contact ? { "guestInfo.phone": user.contact } : {}) } },
  );
  await User.updateOne(
    { _id: user._id },
    { $set: { deletedEmail: user.email, deletedUsername: user.username, email: freedEmail(user._id), username: freedUsername(user._id) } },
  );
  return true;
};

// Accounts deleted by their owner before this existed still hold their email.
// Runs at startup; does nothing once they are all released.
export const releaseSelfDeletedAccounts = async () => {
  try {
    const stale = await User.find({
      isDeleted: true,
      deletedEmail: null,
      email: { $not: new RegExp(`@${FREED_DOMAIN.replace(/\./g, "\\.")}$`) },
      $expr: { $eq: ["$deletedBy", "$_id"] },
    }).select("email username fullname contact").lean();
    let released = 0;
    for (const user of stale) {
      if (await releaseAccountIdentity(user)) released += 1;
    }
    if (released) logger.info(`Released the email of ${released} self-deleted account(s)`);
    return released;
  } catch (err) {
    logger.error("Could not release self-deleted accounts", { message: err?.message });
    return 0;
  }
};
