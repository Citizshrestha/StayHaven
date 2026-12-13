// Hotels' own Khalti / eSewa merchant accounts: connect, remove, list, and
// the keys a payment must use. Guests' money for a hotel goes straight to the
// hotel; StayHaven bills its commission monthly (hotelBillingService).
import mongoose from 'mongoose';
import { HotelGatewayAccount } from '../models/hotelGatewayAccount.schema.js';
import { Hotel } from '../models/hotel.schema.js';
import { AppError } from '../middleware/errorHandler.js';
import { sealSecret, openSecret, vaultReady } from './credentialVault.js';
import { checkHotelGatewayKeys, gatewayEnvironment, hotelGatewayReady, hotelGatewayProblem } from './paymentGatewayService.js';

export const HOTEL_GATEWAYS = ['khalti', 'esewa'];
const LABEL = { khalti: 'Khalti', esewa: 'eSewa' };

const hint = (secret) => (secret.length > 8 ? secret.slice(-4) : '');

function cleanInput(gateway, body = {}) {
  if (!HOTEL_GATEWAYS.includes(gateway)) throw new AppError('Choose Khalti or eSewa', 400);
  const secret = typeof body.secretKey === 'string' ? body.secretKey.trim() : '';
  if (!secret || secret.length > 512) throw new AppError(`Enter your ${LABEL[gateway]} secret key`, 400);
  // eslint-disable-next-line no-control-regex -- control characters must never reach a credential header.
  if (/[\s<>\u0000-\u001f\u007f]/.test(secret)) throw new AppError('The secret key has spaces or characters that are not allowed', 400);
  if (gateway === 'khalti') return { secret };
  const productCode = typeof body.productCode === 'string' ? body.productCode.trim() : '';
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(productCode)) throw new AppError('Enter your eSewa merchant code (letters, digits, - or _)', 400);
  return { secret, productCode };
}

/** What staff see: never the key itself. */
export function publicAccount(acc) {
  if (!acc) return null;
  const env = gatewayEnvironment(acc.gateway);
  return {
    id: String(acc._id),
    gateway: acc.gateway,
    environment: acc.environment,
    productCode: acc.gateway === 'esewa' ? acc.productCode : undefined,
    secretHint: acc.secretHint || '',
    connectedAt: acc.connectedAt,
    // Keys for the other environment (sandbox keys after StayHaven went live) take no payments.
    usable: Boolean(env && env === acc.environment && hotelGatewayReady(acc.gateway) && vaultReady()),
    needsReconnect: Boolean(env && env !== acc.environment),
  };
}

export async function listHotelAccounts(hotelId) {
  const rows = await HotelGatewayAccount.find({ hotel: hotelId, status: 'active' }).lean();
  return {
    accounts: HOTEL_GATEWAYS.map((g) => publicAccount(rows.find((r) => r.gateway === g))).filter(Boolean),
    gateways: HOTEL_GATEWAYS.map((g) => ({
      id: g, label: LABEL[g], environment: gatewayEnvironment(g), available: hotelGatewayReady(g), problem: hotelGatewayProblem(g),
    })),
    storageReady: vaultReady(),
  };
}

export async function connectHotelAccount({ hotelId, gateway, body, user }) {
  const creds = cleanInput(gateway, body);
  if (!vaultReady()) throw new AppError('StayHaven has not set up secure key storage yet, so payment accounts cannot be connected. Ask StayHaven support.', 503);
  const environment = gatewayEnvironment(gateway);
  if (!environment || !hotelGatewayReady(gateway)) throw new AppError(`${LABEL[gateway]} payments are not switched on for StayHaven yet`, 503);
  const hotel = await Hotel.findById(hotelId).select('company').lean();
  if (!hotel) throw new AppError('Hotel not found', 404);
  const check = await checkHotelGatewayKeys(gateway, creds);
  if (!check.ok) throw new AppError(check.message, 400);

  const session = await mongoose.startSession();
  try {
    let created;
    await session.withTransaction(async () => {
      const now = new Date();
      await HotelGatewayAccount.updateMany(
        { hotel: hotelId, gateway, status: 'active' },
        { $set: { status: 'retired', retiredAt: now, retiredBy: user?._id, retiredReason: 'replaced' } },
        { session },
      );
      [created] = await HotelGatewayAccount.create([{
        hotel: hotelId, company: hotel.company, gateway, environment,
        secret: sealSecret(creds.secret), productCode: creds.productCode, secretHint: hint(creds.secret),
        connectedBy: user?._id, connectedAt: now, checkedAt: gateway === 'khalti' ? now : undefined,
      }], { session });
    });
    return publicAccount(created.toObject());
  } catch (error) {
    if (error?.code === 11000) throw new AppError('Someone saved this account at the same moment. Reload and check.', 409);
    throw error;
  } finally {
    await session.endSession();
  }
}

export async function disconnectHotelAccount({ hotelId, gateway, user }) {
  if (!HOTEL_GATEWAYS.includes(gateway)) throw new AppError('Choose Khalti or eSewa', 400);
  const res = await HotelGatewayAccount.updateMany(
    { hotel: hotelId, gateway, status: 'active' },
    { $set: { status: 'retired', retiredAt: new Date(), retiredBy: user?._id, retiredReason: 'disconnected' } },
  );
  if (!res.modifiedCount) throw new AppError(`${LABEL[gateway]} is not connected`, 404);
}

/**
 * The hotel's active account that can take a new payment right now, with its
 * keys opened. Throws a guest-facing 503 when the hotel can't take this gateway.
 */
export async function accountForNewPayment(hotelId, gateway) {
  const acc = await HotelGatewayAccount.findOne({ hotel: hotelId, gateway, status: 'active' }).select('+secret').lean();
  const usable = acc && publicAccount(acc).usable;
  if (!usable) throw new AppError(`This hotel does not take ${LABEL[gateway]} payments online. Choose another way to pay.`, 503);
  return { account: acc, credentials: credentialsOf(acc) };
}

/** Keys of the exact account a payment was started with (even if since replaced). */
export async function credentialsForAccount(accountId, attempt) {
  const { hotel, gateway, environment } = attempt;
  const acc = await HotelGatewayAccount.findOne({ _id: accountId, hotel, gateway, environment }).select('+secret').lean();
  if (!acc) throw new Error('Payment account record is missing');
  return credentialsOf(acc);
}

function credentialsOf(acc) {
  return { secret: openSecret(acc.secret), productCode: acc.productCode };
}

/** Which instant online gateways a hotel takes right now (for checkout screens). */
export async function hotelWalletAvailability(hotelId) {
  const rows = await HotelGatewayAccount.find({ hotel: hotelId, status: 'active' }).lean();
  return Object.fromEntries(HOTEL_GATEWAYS.map((g) => [g, Boolean(publicAccount(rows.find((r) => r.gateway === g))?.usable)]));
}
