import mongoose from 'mongoose';
import { asyncHandler } from '../utils/asyncHandler.js';
import { AppError } from '../middleware/errorHandler.js';
import { logAudit } from '../middleware/auditLogger.js';
import { MembershipPurchase } from '../models/membershipPurchase.schema.js';
import { CardPaymentAttempt } from '../models/cardPaymentAttempt.schema.js';
import { PlatformSettings } from '../models/platformSettings.model.js';
import { initiateMembershipWallet, isWallet } from '../services/walletPaymentService.js';
import { initiateCardMembership, finalizeCardPayment } from '../services/cardPaymentService.js';
import {
  getMyMembershipState, getMemberDiscount, getPaymentOptions, submitBankTransfer, describePurchase,
  approveBankPurchase, rejectBankPurchase, cancelMembership, extendMembership, resolveReviewPurchase, listPurchases, purchaseProofImage,
} from '../services/membershipService.js';

const noStore = (res) => res.set('Cache-Control', 'no-store');

// ── Guest ────────────────────────────────────────────────────────────────────

export const paymentOptions = asyncHandler(async (req, res) => {
  noStore(res);
  res.json({ success: true, data: await getPaymentOptions({ includeBank: true }) });
});

export const myMembership = asyncHandler(async (req, res) => {
  noStore(res);
  const [state, discount] = await Promise.all([getMyMembershipState(req.user._id), getMemberDiscount(req.user._id)]);
  res.json({ success: true, data: { ...state, discount } });
});

export const purchase = asyncHandler(async (req, res) => {
  const { tierId, paymentMethod, reference, proofId } = req.body || {};
  noStore(res);
  if (isWallet(paymentMethod)) {
    return res.json(await initiateMembershipWallet({ user: req.user, tierId, gateway: paymentMethod, idempotencyKey: req.get('Idempotency-Key') }));
  }
  if (paymentMethod === 'card') return res.json(await initiateCardMembership({ user: req.user, tierId }));
  if (paymentMethod === 'bank-transfer') {
    const { purchase: created, account } = await submitBankTransfer({ user: req.user, tierId, reference, proofId });
    return res.status(201).json({ success: true, method: 'bank-transfer', purchase: created, account });
  }
  throw new AppError('Choose a payment method', 400);
});

export const confirmCard = asyncHandler(async (req, res) => {
  const { paymentIntentId, purchaseId } = req.body || {};
  if (!mongoose.isValidObjectId(purchaseId)) throw new AppError('Invalid membership purchase', 400);
  const owned = await CardPaymentAttempt.findOne({ paymentIntentId, user: req.user._id, targetType: 'membership', targetId: purchaseId }).select('_id');
  if (!owned) throw new AppError('Membership payment not found', 404);
  const result = await finalizeCardPayment(paymentIntentId, req.user._id);
  res.json({ success: true, message: 'Membership payment confirmed', alreadyProcessed: !!result.alreadyProcessed });
});

export const purchaseStatus = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw new AppError('Invalid membership purchase', 400);
  const found = await MembershipPurchase.findOne({ _id: req.params.id, user: req.user._id }).lean();
  if (!found) throw new AppError('Membership purchase not found', 404);
  noStore(res);
  res.json({ success: true, data: describePurchase(found) });
});

// ── Superadmin ───────────────────────────────────────────────────────────────

const summary = (p) => ({ id: String(p._id), user: String(p.user), tier: p.tierName, status: p.status, method: p.method, pricePaisa: p.pricePaisa, endsAt: p.endsAt });

export const adminList = asyncHandler(async (req, res) => {
  noStore(res);
  res.json({ success: true, data: await listPurchases(req.query) });
});

export const adminApprove = asyncHandler(async (req, res) => {
  const done = await approveBankPurchase(req.params.id, req.user._id);
  await logAudit(req.user._id, 'approve_membership_transfer', 'membership', done._id, null, summary(done), req);
  res.json({ success: true, message: 'Transfer approved. The membership is now active.', data: describePurchase(done.toObject()) });
});

export const adminReject = asyncHandler(async (req, res) => {
  const done = await rejectBankPurchase(req.params.id, req.user._id, req.body?.reason);
  await logAudit(req.user._id, 'reject_membership_transfer', 'membership', done._id, null, { ...summary(done), reason: done.bank?.rejectReason }, req);
  res.json({ success: true, message: 'Transfer rejected.', data: describePurchase(done.toObject()) });
});

export const adminCancel = asyncHandler(async (req, res) => {
  const done = await cancelMembership(req.params.id, req.user._id, req.body?.reason);
  await logAudit(req.user._id, 'cancel_membership', 'membership', done._id, null, { ...summary(done), reason: done.cancelReason }, req);
  res.json({ success: true, message: 'Membership cancelled. Refund the member by hand if one is due.', data: describePurchase(done.toObject()) });
});

export const adminExtend = asyncHandler(async (req, res) => {
  const days = Number(req.body?.days);
  const done = await extendMembership(req.params.id, days);
  await logAudit(req.user._id, 'extend_membership', 'membership', done._id, null, { ...summary(done), days }, req);
  res.json({ success: true, message: `Membership extended by ${days} day${days === 1 ? '' : 's'}.`, data: describePurchase(done.toObject()) });
});

export const adminResolve = asyncHandler(async (req, res) => {
  const done = await resolveReviewPurchase(req.params.id, req.user._id, req.body?.action, req.body?.note);
  await logAudit(req.user._id, 'resolve_membership_review', 'membership', done._id, null, { ...summary(done), action: req.body?.action }, req);
  res.json({ success: true, message: req.body?.action === 'activate' ? 'Membership activated.' : 'Marked failed. Refund the payment by hand.', data: describePurchase(done.toObject()) });
});

const text = (value, max, label, required) => {
  const v = typeof value === 'string' ? value.trim() : '';
  if (required && !v) throw new AppError(`${label} is required`, 400);
  if (v.length > max) throw new AppError(`${label} is too long`, 400);
  return v;
};

export const getBankAccount = asyncHandler(async (req, res) => {
  noStore(res);
  const settings = await PlatformSettings.findById('singleton').select('membershipBankAccount').lean();
  const a = settings?.membershipBankAccount || {};
  res.json({ success: true, data: { enabled: a.enabled === true, accountName: a.accountName || '', bankName: a.bankName || '', accountNumber: a.accountNumber || '', branch: a.branch || '' } });
});

export const saveBankAccount = asyncHandler(async (req, res) => {
  const enabled = req.body?.enabled === true;
  const account = {
    enabled,
    accountName: text(req.body?.accountName, 120, 'Account name', enabled),
    bankName: text(req.body?.bankName, 120, 'Bank name', enabled),
    accountNumber: text(req.body?.accountNumber, 64, 'Account number', enabled),
    branch: text(req.body?.branch, 120, 'Branch', false),
  };
  if (account.accountNumber && !/^[0-9A-Za-z -]{6,64}$/.test(account.accountNumber)) throw new AppError('Enter a valid account number', 400);
  const before = (await PlatformSettings.findById('singleton').select('membershipBankAccount').lean())?.membershipBankAccount || null;
  await PlatformSettings.findByIdAndUpdate('singleton', { $set: { membershipBankAccount: account, updatedBy: req.user._id } }, { upsert: true });
  await logAudit(req.user._id, 'update_membership_bank_account', 'platformSettings', 'singleton', before, account, req);
  res.json({ success: true, message: 'Bank account saved.', data: account });
});

export const adminProof = asyncHandler(async (req, res) => {
  const { data, contentType } = await purchaseProofImage(req.params.id);
  res.set('Cache-Control', 'private, no-store');
  res.type(contentType).send(data);
});
