import { WalletPaymentAttempt as Attempt } from '../models/walletPaymentAttempt.schema.js';
import { Booking } from '../models/booking.schema.js';
import { AppError, asyncHandler } from '../middleware/errorHandler.js';
import { createWalletBooking, initiateWalletTarget, getOwnedAttempt, publicAttempt, reconcilePayment, objectId } from '../services/walletPaymentService.js';
import { credentialsForAccount, hotelWalletAvailability } from '../services/hotelGatewayAccounts.js';
import { deliverWalletNotification } from '../services/walletReconciliation.js';
import { getPaymentGatewayConfig, verifyEsewaCallback, peekEsewaCallback } from '../services/paymentGatewayService.js';
import { createLogger } from '../utils/logger.js';
import { hotelCardPaymentsAllowed } from '../services/platformFinance.js';

const logger = createLogger('WalletPaymentController');

const dispatchNotificationSoon = (attempt) => {
  if (attempt?.notificationPending) {
    Promise.resolve().then(() => deliverWalletNotification(attempt._id)).catch(() => {});
  }
};

export const createWalletBookingHandler = asyncHandler(async (req, res) => {
  res.json(await createWalletBooking({ user: req.user, body: req.body, idempotencyKey: req.get('Idempotency-Key') }));
});
export const payWalletTargetHandler = asyncHandler(async (req, res) => {
  res.json(await initiateWalletTarget({ user: req.user, targetId: req.params.id, gateway: req.body.paymentMethod, idempotencyKey: req.get('Idempotency-Key') }));
});
// Without ?hotel= this is StayHaven's own checkout (memberships, footer).
// With ?hotel=<id> it says how guests can pay THAT hotel online: only the
// Khalti / eSewa accounts the hotel connected itself, and never a card, which
// would route the guest's money through StayHaven.
export const walletConfig = asyncHandler(async (req, res) => {
  const base = getPaymentGatewayConfig();
  const hotel = req.query.hotel;
  if (hotel === undefined) return res.json({ success: true, data: base });
  objectId(String(hotel));
  const own = await hotelWalletAvailability(hotel);
  res.set('Cache-Control', 'no-store');
  return res.json({
    success: true,
    data: {
      khalti: { ...base.khalti, enabled: own.khalti },
      esewa: { ...base.esewa, enabled: own.esewa },
      stripe: hotelCardPaymentsAllowed() ? base.stripe : { ...base.stripe, enabled: false, publishableKey: '' },
      paidTo: 'hotel',
    },
  });
});

// The signature of an eSewa callback is checked with the secret of the
// account the payment was made to (the hotel's own, or StayHaven's).
async function esewaAttemptFromCallback(encoded, extra = {}) {
  const uuid = peekEsewaCallback(encoded);
  if (!uuid) throw new AppError('Invalid payment callback', 400);
  const attempt = await Attempt.findOne({ gateway: 'esewa', providerReference: uuid, ...extra });
  if (!attempt) return null;
  const credentials = attempt.gatewayAccount ? await credentialsForAccount(attempt.gatewayAccount) : undefined;
  const verified = verifyEsewaCallback(encoded, { transactionUuid: uuid }, credentials);
  if (!verified.verified) throw new AppError('Invalid callback signature', 400);
  return attempt;
}
export const walletStatus = asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: publicAttempt(await getOwnedAttempt(req.params.id, req.user._id)) });
});
export const verifyWalletStatus = asyncHandler(async (req, res) => {
  const attempt = await getOwnedAttempt(req.params.id, req.user._id);
  let result = attempt;
  try { result = await reconcilePayment(String(attempt._id)); dispatchNotificationSoon(result); }
  catch (err) {
    logger.warn('Wallet status verification deferred', { attemptId: String(attempt._id), reason: err?.message });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ success: true, data: publicAttempt(result) });
});

function redirectUrl(attemptId) {
  const url = new URL('/payment-callback', process.env.PAYMENT_CLIENT_URL || process.env.CLIENT_URL?.split(',')[0]?.trim() || 'http://localhost:5173');
  if (attemptId) url.searchParams.set('attempt', String(attemptId));
  else url.searchParams.set('status', 'invalid');
  return url.href;
}
async function callback(req, res, gateway) {
  let attempt;
  try {
    if (gateway === 'khalti') {
      if (typeof req.query.pidx !== 'string' || !/^[a-zA-Z0-9_-]{1,150}$/.test(req.query.pidx)) throw new AppError('Invalid payment identifier', 400);
      // Ignore purchase_order_id, status and amount supplied in the browser URL.
      attempt = await Attempt.findOne({ gateway, providerReference: req.query.pidx });
    } else {
      if (typeof req.query.data !== 'string' || req.query.data.length > 8192) throw new AppError('Invalid payment callback', 400);
      attempt = await esewaAttemptFromCallback(req.query.data);
    }
    if (attempt) {
      const reconciled = await reconcilePayment(String(attempt._id));
      dispatchNotificationSoon(reconciled);
    }
  } catch (err) {
    logger.warn('Wallet callback verification deferred', { gateway, attemptId: attempt ? String(attempt._id) : undefined, reason: err?.message });
  }
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  return res.redirect(303, redirectUrl(attempt?._id));
}
export const handleKhaltiCallback = (req, res) => callback(req, res, 'khalti');
export const handleEsewaCallback = (req, res) => callback(req, res, 'esewa');
export const handleEsewaFailure = asyncHandler(async (req, res) => {
  const reference = req.query.reference;
  if (typeof reference !== 'string' || !/^[a-zA-Z0-9-]{1,150}$/.test(reference)) throw new AppError('Invalid payment reference', 400);
  const attempt = await Attempt.findOne({ gateway: 'esewa', merchantReference: reference });
  // eSewa sends both failed AND pending payments here; the URL cannot decide status.
  if (attempt) { try { await reconcilePayment(String(attempt._id)); } catch { /* worker retries */ } }
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'no-referrer');
  res.redirect(303, redirectUrl(attempt?._id));
});

// Compatibility endpoints for older guest clients, with mandatory initiation binding.
async function verifyLegacy(req, res, gateway) {
  const targetId = objectId(req.body.orderId);
  let attempt;
  if (gateway === 'esewa') {
    if (typeof req.body.encodedData !== 'string' || req.body.encodedData.length > 8192) throw new AppError('Invalid payment callback', 400);
    attempt = await esewaAttemptFromCallback(req.body.encodedData, { user: req.user._id, targetId });
  } else {
    const reference = req.body.pidx;
    if (typeof reference !== 'string' || reference.length > 150) throw new AppError('Invalid payment reference', 400);
    attempt = await Attempt.findOne({ user: req.user._id, targetId, gateway, providerReference: reference });
  }
  if (!attempt) throw new AppError('Payment not found', 404);
  const result = await reconcilePayment(String(attempt._id));
  dispatchNotificationSoon(result);
  res.json({ success: result.status === 'succeeded', data: publicAttempt(result) });
}
export const verifyKhaltiCallback = asyncHandler((req, res) => verifyLegacy(req, res, 'khalti'));
export const verifyEsewaPaymentCallback = asyncHandler((req, res) => verifyLegacy(req, res, 'esewa'));

// Confirmation details/PDF contain personal data; a booking id is not authorization.
export const ownBooking = asyncHandler(async (req, res, next) => {
  objectId(req.params.bookingId);
  if (!await Booking.exists({ _id: req.params.bookingId, user: req.user._id })) throw new AppError('Booking not found', 404);
  res.set('Cache-Control', 'no-store');
  next();
});
