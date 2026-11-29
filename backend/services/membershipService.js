import mongoose from 'mongoose';
import { Membership } from '../models/Membership.model.js';
import { MembershipPurchase as Purchase } from '../models/membershipPurchase.schema.js';
import { PlatformSettings } from '../models/platformSettings.model.js';
import { WalletPaymentAttempt } from '../models/walletPaymentAttempt.schema.js';
import { CardPaymentAttempt } from '../models/cardPaymentAttempt.schema.js';
import { User } from '../models/user.schema.js';
import { AppError } from '../middleware/errorHandler.js';
import { toPaisa } from '../utils/paymentMoney.js';
import { getPaymentGatewayConfig } from './paymentGatewayService.js';
import { createLogger } from '../utils/logger.js';
import { emailConfigured } from '../config/nodemailer.js';
import { claimProof, proofUrl, proofImage } from './paymentProof.js';

const logger = createLogger('Membership');

export const RENEW_WINDOW_DAYS = 30;
const DAY = 86400000;
const OPEN_STATUSES = ['pending_payment', 'awaiting_verification'];
// A purchase held for review can still be activated once a person confirms the money arrived.
const ACTIVATABLE = [...OPEN_STATUSES, 'review'];
const CARD_ATTEMPT_LIFETIME = 60 * 60 * 1000;

const same = (a, b) => String(a?._id || a) === String(b?._id || b);
const dateLabel = (d) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kathmandu' });

// Calendar-month arithmetic that never overflows (31 Jan + 1 month = 28/29 Feb).
export function addCycle(from, cycle) {
  const months = cycle === 'yearly' ? 12 : 1;
  const d = new Date(from);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

export function tierPricePaisa(tier) {
  const price = Number(tier.price);
  if (!Number.isFinite(price) || price < 1) throw new AppError('This plan cannot be bought online', 409);
  return toPaisa(String(Math.round(price * 100) / 100));
}

export async function findPurchasableTier(tierId, session) {
  if (!mongoose.isValidObjectId(tierId)) throw new AppError('Choose a membership plan', 400);
  const tier = await Membership.findById(tierId).session(session || null);
  if (!tier || tier.status !== 'published' || tier.isActive === false) throw new AppError('This membership plan is not available', 404);
  tierPricePaisa(tier);
  if (!['monthly', 'yearly'].includes(tier.billingCycle)) throw new AppError('This plan has no billing period set', 409);
  return tier;
}

export async function getActiveMembership(userId, { session, now = new Date() } = {}) {
  if (!userId) return null;
  return Purchase.findOne({ user: userId, status: 'active', endsAt: { $gt: now } }).session(session || null).lean();
}

// The discount a signed-in guest gets on a new booking, or null.
export async function getMemberDiscount(userId, opts) {
  const active = await getActiveMembership(userId, opts);
  if (!active || !(active.discountPercent > 0)) return null;
  return { percent: active.discountPercent, tierName: active.tierName, purchaseId: String(active._id), endsAt: active.endsAt };
}

export function describePurchase(p, now = new Date()) {
  if (!p) return null;
  const active = p.status === 'active' && p.endsAt > now;
  return {
    id: String(p._id),
    tierId: String(p.tier?._id || p.tier),
    tierName: p.tierName,
    discountPercent: p.discountPercent,
    billingCycle: p.billingCycle,
    price: p.pricePaisa / 100,
    currency: p.currency,
    method: p.method,
    status: p.status === 'active' && !active ? 'expired' : p.status,
    startsAt: p.startsAt || null,
    endsAt: p.endsAt || null,
    daysLeft: active ? Math.max(0, Math.ceil((p.endsAt - now) / DAY)) : 0,
    canRenew: active && (p.endsAt - now) <= RENEW_WINDOW_DAYS * DAY,
    bankReference: p.bank?.reference || null,
    rejectReason: p.bank?.rejectReason || null,
    createdAt: p.createdAt,
  };
}

// What the guest may do about plans right now: used by the page to disable
// plans that cannot be bought and to explain why.
export async function getMyMembershipState(userId) {
  const now = new Date();
  const [active, open, history] = await Promise.all([
    getActiveMembership(userId, { now }),
    Purchase.findOne({ user: userId, status: { $in: OPEN_STATUSES } }).sort({ createdAt: -1 }).lean(),
    Purchase.find({ user: userId, status: { $nin: ['pending_payment'] } }).sort({ createdAt: -1 }).limit(20).lean(),
  ]);
  return {
    active: describePurchase(active, now),
    pending: open ? describePurchase(open, now) : null,
    history: history.map((p) => describePurchase(p, now)),
  };
}

async function platformBankAccount() {
  const settings = await PlatformSettings.findById('singleton').select('membershipBankAccount').lean();
  const a = settings?.membershipBankAccount || {};
  const ready = a.enabled === true && a.accountName && a.bankName && a.accountNumber;
  return ready ? { accountName: a.accountName, bankName: a.bankName, accountNumber: a.accountNumber, branch: a.branch || '' } : null;
}

export async function getPaymentOptions({ includeBank = false } = {}) {
  const gateways = getPaymentGatewayConfig();
  const account = await platformBankAccount();
  return {
    khalti: gateways.khalti.enabled,
    esewa: gateways.esewa.enabled,
    card: gateways.stripe.enabled,
    bankTransfer: Boolean(account),
    ...(includeBank && account ? { bankAccount: account } : {}),
  };
}

// Throws unless this guest may start buying `tier` right now.
async function assertCanBuy(user, tier, session) {
  // Staff and platform accounts do not buy memberships. Guests may have no role record yet.
  const roleName = user.role?.name;
  if ((roleName && roleName !== 'guest') || user.companyRole) throw new AppError('Only guest accounts can join a membership', 403);
  const now = new Date();
  const active = await getActiveMembership(user._id, { session, now });
  if (active) {
    if (!same(active.tier, tier._id)) {
      throw new AppError(`You already have an active ${active.tierName} membership until ${dateLabel(active.endsAt)}. You can choose another plan after it ends.`, 409);
    }
    if (active.endsAt - now > RENEW_WINDOW_DAYS * DAY) {
      throw new AppError(`Your ${active.tierName} membership is active until ${dateLabel(active.endsAt)}. You can renew it in the last ${RENEW_WINDOW_DAYS} days.`, 409);
    }
  }
}

// A purchase that stopped waiting for money is closed so the guest can start again.
async function clearStaleOpenPurchase(user, session) {
  const open = await Purchase.findOne({ openKey: String(user._id) }).session(session);
  if (!open) return;
  if (open.status === 'awaiting_verification') {
    throw new AppError(`Your bank transfer for ${open.tierName} is waiting for StayHaven to confirm it. You can start another purchase once it is reviewed.`, 409);
  }
  const now = new Date();
  let busy = false;
  const needsReview = 'A previous membership payment needs review by StayHaven before you can buy again. Please contact support.';
  if (open.status === 'review') throw new AppError(needsReview, 409);
  if (open.paymentAttempt) {
    const wallet = await WalletPaymentAttempt.findById(open.paymentAttempt).select('status expiresAt').session(session);
    if (wallet) {
      if (wallet.status === 'review') throw new AppError(needsReview, 409);
      busy = ['initiated', 'pending'].includes(wallet.status) && wallet.expiresAt > now;
    } else {
      const card = await CardPaymentAttempt.findById(open.paymentAttempt).select('status createdAt').session(session);
      if (card?.status === 'review') throw new AppError(needsReview, 409);
      busy = Boolean(card) && ['initiated', 'pending'].includes(card.status) && now - card.createdAt < CARD_ATTEMPT_LIFETIME;
    }
  }
  if (busy) throw new AppError('A membership payment is already in progress. Finish it, or wait a few minutes and check its status.', 409);
  await Purchase.updateOne({ _id: open._id, status: 'pending_payment' }, { $set: { status: 'cancelled', cancelReason: 'Replaced by a new purchase' }, $unset: { openKey: 1 } }, { session });
  if (open.paymentAttempt) {
    await WalletPaymentAttempt.updateOne({ _id: open.paymentAttempt, status: { $in: ['initiated', 'pending'] } }, { $set: { status: 'expired' }, $unset: { activeTarget: 1 } }, { session });
    await CardPaymentAttempt.updateOne({ _id: open.paymentAttempt, status: { $in: ['initiated', 'pending'] } }, { $unset: { activeTarget: 1 } }, { session });
  }
}

// Opens a purchase for `tier`. Must run inside the caller's transaction.
export async function openPurchase({ user, tier, method, status = 'pending_payment', bank, session }) {
  await assertCanBuy(user, tier, session);
  await clearStaleOpenPurchase(user, session);
  const [purchase] = await Purchase.create([{
    user: user._id, tier: tier._id, tierName: tier.tierName, discountPercent: tier.discountPercent || 0,
    billingCycle: tier.billingCycle, pricePaisa: tierPricePaisa(tier), method, status,
    openKey: String(user._id), ...(bank ? { bank } : {}),
  }], { session });
  return purchase;
}

// Turns a paid purchase into the member's active plan. Renewals add the new
// period after the current one ends, so no paid time is lost. Must run inside
// a transaction. Returns { ok, purchase } or { ok: false, reason }.
export async function activatePurchase(purchaseId, { session, reference, paidAt = new Date(), bankReview } = {}) {
  const purchase = await Purchase.findById(purchaseId).session(session);
  if (!purchase || !ACTIVATABLE.includes(purchase.status)) return { ok: false, reason: 'target_no_longer_payable' };
  const now = new Date();
  const current = await Purchase.findOne({ user: purchase.user, status: 'active' }).session(session);
  const stillRunning = current && current.endsAt > now;
  if (stillRunning && !same(current.tier, purchase.tier)) return { ok: false, reason: 'other_membership_active' };
  const startsAt = now;
  const endsAt = addCycle(stillRunning ? current.endsAt : now, purchase.billingCycle);
  if (current) {
    await Purchase.updateOne({ _id: current._id }, { $set: { status: stillRunning ? 'superseded' : 'expired' }, $unset: { activeKey: 1 } }, { session });
  }
  const set = { status: 'active', startsAt, endsAt, paidAt, ...(reference ? { paymentReference: reference } : {}), ...(current ? { renewalOf: current._id } : {}), activeKey: String(purchase.user) };
  if (bankReview) { set['bank.reviewedBy'] = bankReview.by; set['bank.reviewedAt'] = paidAt; }
  const updated = await Purchase.findOneAndUpdate(
    { _id: purchase._id, status: { $in: ACTIVATABLE } },
    { $set: set, $unset: { openKey: 1 }, },
    { new: true, session },
  );
  if (!updated) return { ok: false, reason: 'target_no_longer_payable' };
  return { ok: true, purchase: updated };
}

// Closes a purchase whose payment failed, was cancelled or expired.
export async function closePurchase(purchaseId, status, { session, reason } = {}) {
  await Purchase.updateOne(
    { _id: purchaseId, status: 'pending_payment' },
    { $set: { status, ...(reason ? { cancelReason: reason } : {}) }, $unset: { openKey: 1 } },
    { session },
  );
}

export async function sendMembershipConfirmation(purchaseId) {
  try {
    if (!emailConfigured()) return;
    const purchase = await Purchase.findOneAndUpdate({ _id: purchaseId, status: 'active', confirmationSentAt: { $exists: false } }, { $set: { confirmationSentAt: new Date() } }, { new: true });
    if (!purchase) return;
    const user = await User.findById(purchase.user).select('email fullname username').lean();
    if (!user?.email) return;
    const { sendEmail } = await import('../config/nodemailer.js');
    await sendEmail({
      from: process.env.SENDER_EMAIL || process.env.SMTP_USER, to: user.email,
      messageId: `<membership-${purchase._id}@stayhaven>`,
      subject: `Your StayHaven ${purchase.tierName} membership is active`,
      // Plain text: a name is never interpreted as HTML.
      text: `Hello ${user.fullname || user.username || 'there'},\n\nYour ${purchase.tierName} membership is active until ${dateLabel(purchase.endsAt)}.${purchase.discountPercent > 0 ? ` You get ${purchase.discountPercent}% off the room price on every booking you make while it is active, shown at checkout before VAT.` : ''}\n\nAmount paid: NPR ${purchase.pricePaisa / 100}\n\nThank you for joining StayHaven.`,
    });
  } catch (error) {
    logger.warn('Membership confirmation email failed', { purchaseId: String(purchaseId), error: error.message });
    await Purchase.updateOne({ _id: purchaseId }, { $unset: { confirmationSentAt: 1 } }).catch(() => {});
  }
}

// ── Bank transfer ────────────────────────────────────────────────────────────

function referenceKey(reference) {
  return reference.toLowerCase().replace(/\s+/g, '');
}

export async function submitBankTransfer({ user, tierId, reference, proofId }) {
  const account = await platformBankAccount();
  if (!account) throw new AppError('Bank transfer is not available right now. Please choose another payment method.', 503);
  const text = typeof reference === 'string' ? reference.trim() : '';
  if (text.length < 4 || text.length > 80 || !/^[\w\s./#:-]+$/.test(text)) {
    throw new AppError('Enter the transaction or reference number from your bank slip (4 to 80 letters, numbers or - / . #).', 400);
  }
  // StayHaven checks the transfer against its statement; the screenshot shows what to look for.
  if (!proofId) throw new AppError('Attach a screenshot of your bank transfer so we can check it.', 400);
  const session = await mongoose.startSession();
  try {
    const purchase = await session.withTransaction(async () => {
      const tier = await findPurchasableTier(tierId, session);
      const proof = await claimProof({ proofId, userId: user._id, session });
      return openPurchase({
        user, tier, method: 'bank-transfer', status: 'awaiting_verification', session,
        bank: { reference: text, referenceKey: referenceKey(text), submittedAt: new Date(), proof },
      });
    });
    return { purchase: describePurchase(purchase.toObject ? purchase.toObject() : purchase), account };
  } catch (error) {
    if (error?.code === 11000) {
      const key = error.keyPattern && Object.keys(error.keyPattern)[0];
      if (key === 'bank.referenceKey') throw new AppError('This bank reference was already submitted. Check the number on your slip.', 409);
      throw new AppError('A membership purchase is already in progress for your account.', 409);
    }
    throw error;
  } finally { await session.endSession(); }
}

export async function approveBankPurchase(purchaseId, adminId) {
  if (!mongoose.isValidObjectId(purchaseId)) throw new AppError('Invalid purchase', 400);
  const session = await mongoose.startSession();
  let result;
  try {
    result = await session.withTransaction(async () => {
      const claimed = await Purchase.findOne({ _id: purchaseId, status: 'awaiting_verification', method: 'bank-transfer' }).session(session);
      if (!claimed) throw new AppError('This transfer was already reviewed or does not exist', 409);
      const out = await activatePurchase(claimed._id, { session, reference: claimed.bank?.reference, bankReview: { by: adminId } });
      if (!out.ok) {
        throw new AppError(out.reason === 'other_membership_active'
          ? 'This member already has an active membership on a different plan. Reject this transfer and refund it.'
          : 'This transfer can no longer be approved', 409);
      }
      return out.purchase;
    });
  } finally { await session.endSession(); }
  sendMembershipConfirmation(result._id);
  return result;
}

export async function rejectBankPurchase(purchaseId, adminId, reason) {
  if (!mongoose.isValidObjectId(purchaseId)) throw new AppError('Invalid purchase', 400);
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text.length < 3 || text.length > 300) throw new AppError('Give a short reason (3 to 300 characters) so the member knows what to fix.', 400);
  const rejected = await Purchase.findOneAndUpdate(
    { _id: purchaseId, status: 'awaiting_verification', method: 'bank-transfer' },
    { $set: { status: 'rejected', 'bank.reviewedBy': adminId, 'bank.reviewedAt': new Date(), 'bank.rejectReason': text }, $unset: { openKey: 1, 'bank.referenceKey': 1 } },
    { new: true },
  );
  if (!rejected) throw new AppError('This transfer was already reviewed or does not exist', 409);
  return rejected;
}

// ── Superadmin ───────────────────────────────────────────────────────────────

export async function listPurchases({ status, q, page = 1, limit = 20 } = {}) {
  const filter = {};
  if (status === 'current') { filter.status = 'active'; filter.endsAt = { $gt: new Date() }; }
  else if (status && status !== 'all') {
    if (![...OPEN_STATUSES, 'active', 'superseded', 'expired', 'rejected', 'failed', 'cancelled', 'review'].includes(status)) throw new AppError('Unknown status filter', 400);
    filter.status = status;
  }
  const term = typeof q === 'string' ? q.trim().slice(0, 80) : '';
  if (term) {
    const rx = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const users = await User.find({ $or: [{ email: rx }, { fullname: rx }, { username: rx }] }).select('_id').limit(200).lean();
    filter.user = { $in: users.map((u) => u._id) };
  }
  const size = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const current = Math.max(parseInt(page, 10) || 1, 1);
  const now = new Date();
  const [rows, total, activeMembers, awaiting, revenue] = await Promise.all([
    Purchase.find(filter).sort({ createdAt: -1 }).skip((current - 1) * size).limit(size).populate('user', 'fullname username email').lean(),
    Purchase.countDocuments(filter),
    Purchase.countDocuments({ status: 'active', endsAt: { $gt: now } }),
    Purchase.countDocuments({ status: 'awaiting_verification' }),
    Purchase.aggregate([{ $match: { paidAt: { $exists: true }, status: { $in: ['active', 'superseded', 'expired'] } } }, { $group: { _id: null, paisa: { $sum: '$pricePaisa' } } }]),
  ]);
  return {
    items: rows.map((p) => ({
      ...describePurchase(p, now),
      member: p.user ? { id: String(p.user._id), name: p.user.fullname || p.user.username, email: p.user.email } : null,
      // The transfer screenshot: a signed link, or our own endpoint when the image is kept in the database.
      proofUrl: proofUrl(p.bank?.proof),
      proofPath: !p.bank?.proof?.publicId && p.bank?.proof?.ref ? `/superadmin/memberships/${p._id}/proof` : null,
    })),
    page: current, pages: Math.max(1, Math.ceil(total / size)), total,
    stats: { activeMembers, awaitingVerification: awaiting, revenue: (revenue[0]?.paisa || 0) / 100 },
  };
}

export async function cancelMembership(purchaseId, adminId, reason) {
  if (!mongoose.isValidObjectId(purchaseId)) throw new AppError('Invalid membership', 400);
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (text.length < 3 || text.length > 300) throw new AppError('Give a short reason (3 to 300 characters).', 400);
  const done = await Purchase.findOneAndUpdate(
    { _id: purchaseId, status: 'active' },
    { $set: { status: 'cancelled', cancelledBy: adminId, cancelledAt: new Date(), cancelReason: text }, $unset: { activeKey: 1 } },
    { new: true },
  );
  if (!done) throw new AppError('Only an active membership can be cancelled', 409);
  return done;
}

export async function extendMembership(purchaseId, days) {
  if (!mongoose.isValidObjectId(purchaseId)) throw new AppError('Invalid membership', 400);
  if (!Number.isInteger(days) || days < 1 || days > 366) throw new AppError('Extend by 1 to 366 days', 400);
  const done = await Purchase.findOneAndUpdate(
    { _id: purchaseId, status: 'active', endsAt: { $gt: new Date() } },
    [{ $set: { endsAt: { $add: ['$endsAt', days * DAY] }, extendedDays: { $add: [{ $ifNull: ['$extendedDays', 0] }, days] } } }],
    { new: true },
  );
  if (!done) throw new AppError('Only a running membership can be extended', 409);
  return done;
}

// A payment that went through but could not be applied automatically (the plan
// changed, the member joined another plan meanwhile...). A person decides.
export async function resolveReviewPurchase(purchaseId, adminId, action, note) {
  if (!mongoose.isValidObjectId(purchaseId)) throw new AppError('Invalid purchase', 400);
  if (!['activate', 'reject'].includes(action)) throw new AppError('Choose activate or reject', 400);
  const text = typeof note === 'string' ? note.trim() : '';
  if (text.length < 3 || text.length > 300) throw new AppError('Give a short note (3 to 300 characters).', 400);
  const session = await mongoose.startSession();
  try {
    return await session.withTransaction(async () => {
      const purchase = await Purchase.findOne({ _id: purchaseId, status: 'review' }).session(session);
      if (!purchase) throw new AppError('Only a purchase under review can be resolved', 409);
      if (action === 'reject') {
        return Purchase.findOneAndUpdate({ _id: purchase._id, status: 'review' },
          { $set: { status: 'failed', cancelledBy: adminId, cancelledAt: new Date(), cancelReason: `Refund manually. ${text}` }, $unset: { openKey: 1 } }, { new: true, session });
      }
      const out = await activatePurchase(purchase._id, { session, reference: purchase.paymentReference });
      if (!out.ok) throw new AppError('This member already has an active membership on a different plan. Reject it and refund the payment.', 409);
      return out.purchase;
    });
  } finally { await session.endSession(); }
}

// Keeps lists honest: anything past its end date is marked expired.
export async function expireDueMemberships() {
  const result = await Purchase.updateMany({ status: 'active', endsAt: { $lte: new Date() } }, { $set: { status: 'expired' }, $unset: { activeKey: 1 } });
  return result.modifiedCount || 0;
}

// The member's transfer screenshot when it is kept in the database (superadmin only).
export async function purchaseProofImage(purchaseId) {
  if (!mongoose.isValidObjectId(purchaseId)) throw new AppError('Invalid purchase', 400);
  const purchase = await Purchase.findById(purchaseId).select('bank.proof').lean();
  const image = await proofImage(purchase?.bank?.proof);
  if (!image) throw new AppError('No screenshot is stored for this transfer', 404);
  return image;
}
