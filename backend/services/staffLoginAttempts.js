import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { ipKeyGenerator } from 'express-rate-limit';
import { staffAccountBlock } from '../utils/accountStatus.js';
import { Notification } from '../models/notification.schema.js';

const LIMIT = 6;
const WINDOW = 30 * 60 * 1000;
const Attempt = mongoose.model('StaffLoginAttempt', new mongoose.Schema({
  _id: String,
  user: { type: mongoose.Schema.Types.ObjectId, index: true },
  count: Number,
  expiresAt: { type: Date, expires: 0 },
}));

export const clearStaffLocks = user => Attempt.deleteMany({ user });

// All password entry points share the same bucket, including username aliases.
// TTL deletion is asynchronous, so expired rows are ignored and reset on write.
export async function checkLoginPassword(req, user, password) {
  if (!staffAccountBlock(user)) {
    if (user.isLocked) return 'locked';
    if (!await user.matchPassword(password)) {
      await user.incrementLoginAttempts();
      return 'invalid';
    }
    if (user.loginAttempts) await user.resetLoginAttempts();
    return 'ok';
  }
  const network = ipKeyGenerator(req.ip || req.socket?.remoteAddress || '');
  const _id = createHash('sha256').update(user._id + ':' + network).digest('hex');
  if (await Attempt.exists({ _id, count: { $gte: LIMIT }, expiresAt: { $gt: new Date() } })) return 'locked';
  if (await user.matchPassword(password)) {
    await Attempt.deleteOne({ _id });
    return 'ok';
  }
  const now = new Date();
  const row = await Attempt.collection.findOneAndUpdate({ _id }, [{ $set: {
    user: user._id,
    count: { $cond: [{ $gt: ['$expiresAt', now] }, { $add: ['$count', 1] }, 1] },
    expiresAt: new Date(+now + WINDOW),
  } }], { upsert: true, returnDocument: 'after', includeResultMetadata: false });
  if (row.count === LIMIT) {
    await req.audit?.accountLocked(user._id);
    await Notification.create({ user: user._id, type: 'account', priority: 'high',
      title: 'Repeated failed sign-in attempts',
      message: 'Password sign-in from one network was paused for 30 minutes. If this was not you, review your account with your administrator.' });
  }
  return 'invalid';
}
