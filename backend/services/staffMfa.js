import mongoose from 'mongoose';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { TOTP, Secret } from 'otpauth';
import QRCode from 'qrcode';
import { generateOTP, generateSecureToken, hashToken } from '../utils/tokenUtils.js';
import { requiresStaffMfa } from '../utils/staffMfaPolicy.js';
import { accountBlock } from '../utils/accountStatus.js';
import { sendEmail } from '../config/nodemailer.js';

// Keep all factor material out of User, including populated API responses.
const Factor = mongoose.model('StaffFactor', new mongoose.Schema({
  _id: mongoose.Schema.Types.ObjectId, sealed: String, lastStep: Number, recovery: [String],
}));
const Challenge = mongoose.model('StaffMfaChallenge', new mongoose.Schema({
  _id: String, user: { type: mongoose.Schema.Types.ObjectId, index: true },
  binding: String, stage: String, emailHash: String, pending: String, recovery: [String],
  attempts: { type: Number, default: 0 }, expiresAt: { type: Date, expires: 0 },
}));
const lifetime = 5 * 60_000;
const key = () => /^[\da-f]{64}$/i.test(process.env.STAFF_MFA_KEY || '')
  ? Buffer.from(process.env.STAFF_MFA_KEY, 'hex') : null;
const binding = user => hashToken(JSON.stringify([user.email, user.password, user.passwordChangedAt]));
const fingerprint = (token, code) => createHmac('sha256', key()).update(token + ':' + code).digest('hex');
const totp = (secret, user) => new TOTP({ issuer: 'StayHaven', label: user.email, secret, digits: 6, period: 30 });

function seal(value, userId) {
  const nonce = randomBytes(12);
  const enc = createCipheriv('aes-256-gcm', key(), nonce);
  enc.setAAD(Buffer.from(String(userId)));
  return Buffer.concat([nonce, enc.update(value, 'utf8'), enc.final(), enc.getAuthTag()]).toString('base64');
}
function unseal(value, userId) {
  const bytes = Buffer.from(value, 'base64');
  const dec = createDecipheriv('aes-256-gcm', key(), bytes.subarray(0, 12));
  dec.setAAD(Buffer.from(String(userId)));
  dec.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([dec.update(bytes.subarray(12, -16)), dec.final()]).toString('utf8');
}

const reject = (res, message, status = 400) => {
  res.status(status).json({ success: false, message });
  return null;
};
const unavailable = res => reject(res, 'Two-step verification is unavailable. Contact support.', 503);
const expired = res => reject(res, 'This verification has expired. Start sign-in again.');

export async function beginMfa(user, res) {
  res.set?.('Cache-Control', 'no-store');
  if (!key()) return unavailable(res);
  const enrolled = await Factor.exists({ _id: user._id });
  const stage = enrolled ? 'verify' : 'email';
  const now = Date.now();
  const recent = await Challenge.countDocuments({ user: user._id, expiresAt: { $gt: new Date(now) } });
  if (recent >= (enrolled ? 5 : 3)) return reject(res, 'Please wait five minutes before restarting sign-in.', 429);
  const token = generateSecureToken();
  const code = enrolled ? null : generateOTP();
  const challenge = await Challenge.create({
    _id: hashToken(token), user: user._id, stage, binding: binding(user),
    expiresAt: new Date(now + lifetime), emailHash: code ? fingerprint(token, code) : undefined,
  });
  if (code) {
    try {
      await sendEmail({ from: process.env.SENDER_EMAIL, to: user.email, subject: 'Confirm your StayHaven authenticator setup',
        text: 'Your setup code is ' + code + '. It expires in five minutes. Never share this code. If you did not request setup, contact your administrator.' });
    } catch {
      await Challenge.deleteOne({ _id: challenge._id });
      return unavailable(res);
    }
  }
  return res.status(202).json({ success: false, mfa: { stage, token } });
}

export async function verifyMfa(body, res, loadUser) {
  res.set?.('Cache-Control', 'no-store');
  if (!key()) return unavailable(res);
  const { token, code } = body || {};
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token) || typeof code !== 'string') return expired(res);
  const _id = hashToken(token);
  const c = await Challenge.findOneAndUpdate(
    { _id, expiresAt: { $gt: new Date() }, attempts: { $lt: 5 } },
    { $inc: { attempts: 1 } }, { returnDocument: 'after' },
  ).lean();
  if (!c) return expired(res);
  const user = await loadUser(c.user);
  if (!user || accountBlock(user) || !requiresStaffMfa(user) || binding(user) !== c.binding) return expired(res);
  const invalid = () => c.attempts >= 5 ? expired(res) : reject(res, 'Invalid or already used code. Try again.');
  const current = { _id, stage: c.stage, expiresAt: { $gt: new Date() } };
  if (c.stage === 'email') {
    if (!/^\d{6}$/.test(code) || fingerprint(token, code) !== c.emailHash) return invalid();
    if (await Factor.exists({ _id: c.user })) return expired(res);
    const secret = new Secret({ size: 20 }).base32;
    const codes = Array.from({ length: 6 }, () => randomBytes(10).toString('hex'));
    const qr = await QRCode.toDataURL(totp(secret, user).toString(), { margin: 2, width: 240 });
    const next = generateSecureToken();
    if (!await Challenge.findOneAndDelete(current)) return expired(res);
    await Challenge.create({ _id: hashToken(next), user: c.user, stage: 'setup', binding: c.binding,
      expiresAt: new Date(Date.now() + lifetime), pending: seal(secret, c.user), recovery: codes.map(hashToken) });
    res.status(202).json({ success: false, mfa: { stage: 'setup', token: next, qr, secret, codes } });
    return null;
  }
  const setup = c.stage === 'setup';
  const factor = setup ? null : await Factor.findById(c.user).lean();
  if (!setup && !factor) return expired(res);
  const recovery = !setup && /^[a-f0-9]{20}$/i.test(code) ? hashToken(code.toLowerCase()) : null;
  let step;
  if (recovery) {
    if (!factor.recovery.includes(recovery)) return invalid();
  } else {
    if (!/^\d{6}$/.test(code)) return invalid();
    let secret;
    try { secret = unseal(setup ? c.pending : factor.sealed, c.user); } catch { return unavailable(res); }
    const timestamp = Date.now();
    const delta = totp(secret, user).validate({ token: code, timestamp, window: 1 });
    if (delta == null) return invalid();
    step = Math.floor(timestamp / 30000) + delta;
    if (factor && step <= factor.lastStep) return invalid();
  }
  if (!await Challenge.findOneAndDelete(current)) return expired(res);
  if (setup) {
    try {
      await Factor.create({ _id: c.user, sealed: c.pending, recovery: c.recovery, lastStep: step });
    } catch (err) {
      if (err.code === 11000) return expired(res);
      throw err;
    }
  } else {
    const used = recovery
      ? await Factor.updateOne({ _id: c.user, recovery }, { $pull: { recovery } })
      : await Factor.updateOne({ _id: c.user, lastStep: { $lt: step } }, { $set: { lastStep: step } });
    if (used.modifiedCount !== 1) return expired(res);
  }
  return user;
}
