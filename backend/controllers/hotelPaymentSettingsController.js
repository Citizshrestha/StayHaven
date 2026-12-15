import mongoose from 'mongoose';
import { Hotel } from '../models/hotel.schema.js';
import { HotelPaymentQr } from '../models/hotelPaymentQr.schema.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { logAudit } from '../middleware/auditLogger.js';
import { isAllowedImageBuffer } from '../middleware/upload.js';
import { hotelWriteFilter } from './hotelController.js';
import { cleanBankAccount, QR_PROVIDERS, QR_PROVIDER_LABELS } from '../utils/hotelPayments.js';
import { listHotelAccounts, connectHotelAccount, disconnectHotelAccount, HOTEL_GATEWAYS } from '../services/hotelGatewayAccounts.js';
import { Company } from '../models/company.schema.js';
import { parseTaxDetails, taxDetailsView, sellerFor, invoicePrefixFor } from '../services/taxInvoice.js';

// Where a hotel tells guests to pay it directly: its bank account and its own
// eSewa / Khalti / bank QR codes. Edited by the hotel's admin or owner.

const roleOf = (req) => req.user?.role?.name || req.user?.companyRole;

const findEditableHotel = async (req) => {
  if (!mongoose.isValidObjectId(req.params.id)) return null;
  return Hotel.findOne(hotelWriteFilter(req, roleOf(req), { allowHotelAdmin: true }))
    .select('name company location contact taxInvoice bankTransferAccount paymentQrProviders');
};

const notFound = (res) => res.status(404).json({ success: false, message: 'Hotel not found or access denied' });

const imageMime = (buf) => {
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png';
  return 'image/webp';
};

const qrView = (q) => ({
  provider: q.provider,
  label: QR_PROVIDER_LABELS[q.provider],
  payeeName: q.payeeName,
  payeeId: q.payeeId || '',
  updatedAt: q.updatedAt,
  image: `data:${q.mimeType};base64,${Buffer.from(q.image.buffer || q.image).toString('base64')}`,
});

const accountView = (a = {}) => ({
  enabled: a.enabled === true,
  accountName: a.accountName || '',
  bankName: a.bankName || '',
  accountNumber: a.accountNumber || '',
  branch: a.branch || '',
});

// @route GET /api/v1/hotels/:id/payment-settings
export const getPaymentSettings = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);
  const [qrs, online, company] = await Promise.all([
    HotelPaymentQr.find({ hotel: hotel._id }).lean(),
    listHotelAccounts(hotel._id),
    Company.findById(hotel.company).select('name legalName taxId').lean(),
  ]);
  res.set('Cache-Control', 'no-store');
  res.json({
    success: true,
    data: {
      hotelName: hotel.name,
      bankAccount: accountView(hotel.bankTransferAccount),
      qrs: qrs.sort((x, y) => QR_PROVIDERS.indexOf(x.provider) - QR_PROVIDERS.indexOf(y.provider)).map(qrView),
      providers: QR_PROVIDERS.map((id) => ({ id, label: QR_PROVIDER_LABELS[id] })),
      online,
      taxInvoice: taxDetailsView(hotel, company, { prefixInUse: await invoicePrefixFor(hotel, company) }),
    },
  });
});

// What the hotel's tax invoices print as the seller: registered name, PAN,
// address, and an optional prefix for the invoice numbers.
// @route PUT /api/v1/hotels/:id/payment-settings/tax-invoice  { legalName, pan, address, prefix }
export const saveTaxDetails = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);
  const { details, error } = parseTaxDetails(req.body || {});
  if (error) return res.status(400).json({ success: false, message: error });
  const company = await Company.findById(hotel.company).select('name legalName taxId').lean();

  // Hotels that share a PAN need different prefixes, or two invoices would
  // carry the same number. (A hotel left without one gets an automatic prefix.)
  if (details.prefix) {
    const others = await Hotel.find({ company: hotel.company, _id: { $ne: hotel._id } }).select('name company location taxInvoice').lean();
    for (const h of others.filter((o) => sellerFor(o, company).pan === details.pan)) {
      if ((await invoicePrefixFor(h, company)) === details.prefix) {
        return res.status(409).json({
          success: false,
          message: `${h.name} uses the same PAN and prefix ${details.prefix}. Give each hotel its own invoice prefix so no two invoices share a number.`,
        });
      }
    }
  }

  const before = taxDetailsView(hotel, company);
  hotel.taxInvoice = { ...details, updatedAt: new Date() };
  await hotel.save({ validateModifiedOnly: true });
  await logAudit(req.user._id, 'hotel_tax_details_update', 'hotel', hotel._id,
    { legalName: before.legalName, pan: before.pan, address: before.address, prefix: before.prefix }, details, req);
  res.json({ success: true, message: 'Tax invoice details saved. New invoices use them.', data: taxDetailsView(hotel, company, { prefixInUse: await invoicePrefixFor(hotel, company) }) });
});

// The hotel's own Khalti / eSewa merchant account: guests' online payments go
// straight into it. The secret key is stored encrypted and never sent back.
// @route PUT /api/v1/hotels/:id/payment-settings/online/:gateway  { secretKey, productCode? }
export const connectOnlineAccount = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);
  const { gateway } = req.params;
  if (!HOTEL_GATEWAYS.includes(gateway)) return res.status(400).json({ success: false, message: 'Choose Khalti or eSewa' });
  const account = await connectHotelAccount({ hotelId: hotel._id, gateway, body: req.body, user: req.user });
  await logAudit(req.user._id, 'hotel_online_payments_connect', 'hotel', hotel._id, null,
    { gateway, environment: account.environment, secretHint: account.secretHint, productCode: account.productCode }, req);
  res.json({ success: true, message: `${gateway === 'khalti' ? 'Khalti' : 'eSewa'} connected. Guests' payments now go to this account.`, data: account });
});

// @route DELETE /api/v1/hotels/:id/payment-settings/online/:gateway
export const disconnectOnlineAccount = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);
  const { gateway } = req.params;
  await disconnectHotelAccount({ hotelId: hotel._id, gateway, user: req.user });
  await logAudit(req.user._id, 'hotel_online_payments_disconnect', 'hotel', hotel._id, { gateway }, null, req);
  res.json({ success: true, message: `${gateway === 'khalti' ? 'Khalti' : 'eSewa'} removed. Guests can no longer pay this hotel with it online.` });
});

// @route PUT /api/v1/hotels/:id/payment-settings/bank-account
export const saveBankAccount = asyncHandler(async (req, res) => {
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);
  const { account, error } = cleanBankAccount(req.body);
  if (error) return res.status(400).json({ success: false, message: error });
  const before = accountView(hotel.bankTransferAccount);
  hotel.bankTransferAccount = account;
  await hotel.save({ validateModifiedOnly: true });
  await logAudit(req.user._id, 'hotel_bank_account_update', 'hotel', hotel._id, before, account, req);
  res.json({ success: true, message: account.enabled ? 'Bank account saved' : 'Bank account saved (bank transfer is off)', data: accountView(account) });
});

const text = (v, max) => (typeof v === 'string' ? v.replace(/[<>]/g, '').trim().slice(0, max) : '');

// @route PUT /api/v1/hotels/:id/payment-settings/qr/:provider  (multipart: image, payeeName, payeeId)
export const saveQr = asyncHandler(async (req, res) => {
  const { provider } = req.params;
  if (!QR_PROVIDERS.includes(provider)) return res.status(400).json({ success: false, message: 'Unknown QR type' });
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);

  const payeeName = text(req.body?.payeeName, 120);
  const payeeId = text(req.body?.payeeId, 64);
  if (payeeName.length < 3) {
    return res.status(400).json({ success: false, message: 'Enter the name shown when guests scan this QR (at least 3 characters)' });
  }
  if (payeeId && !/^[A-Za-z0-9 +@._-]{3,64}$/.test(payeeId)) {
    return res.status(400).json({ success: false, message: 'The wallet ID or account number has characters that are not allowed' });
  }

  const existing = await HotelPaymentQr.findOne({ hotel: hotel._id, provider }).select('_id payeeName payeeId').lean();
  const file = req.file?.buffer;
  if (file && !isAllowedImageBuffer(file)) {
    return res.status(400).json({ success: false, message: 'The file is not a valid PNG, JPEG or WEBP image' });
  }
  if (!file && !existing) {
    return res.status(400).json({ success: false, message: 'Upload the QR image' });
  }

  const set = { payeeName, payeeId, updatedBy: req.user._id };
  if (file) Object.assign(set, { image: file, mimeType: imageMime(file) });
  let saved;
  try {
    saved = await HotelPaymentQr.findOneAndUpdate(
      { hotel: hotel._id, provider },
      { $set: set, $setOnInsert: { hotel: hotel._id, provider } },
      { upsert: true, new: true, runValidators: true },
    ).lean();
  } catch (err) {
    // Two uploads racing for a brand-new QR: the loser retries as an update.
    if (err?.code !== 11000) throw err;
    saved = await HotelPaymentQr.findOneAndUpdate({ hotel: hotel._id, provider }, { $set: set }, { new: true, runValidators: true }).lean();
  }
  await Hotel.updateOne({ _id: hotel._id }, { $addToSet: { paymentQrProviders: provider } });
  await logAudit(req.user._id, existing ? 'hotel_payment_qr_update' : 'hotel_payment_qr_add', 'hotel', hotel._id,
    existing ? { provider, payeeName: existing.payeeName, payeeId: existing.payeeId } : null,
    { provider, payeeName, payeeId, imageReplaced: Boolean(file) }, req);
  res.status(existing ? 200 : 201).json({ success: true, message: `${QR_PROVIDER_LABELS[provider]} QR saved`, data: qrView(saved) });
});

// @route DELETE /api/v1/hotels/:id/payment-settings/qr/:provider
export const deleteQr = asyncHandler(async (req, res) => {
  const { provider } = req.params;
  if (!QR_PROVIDERS.includes(provider)) return res.status(400).json({ success: false, message: 'Unknown QR type' });
  const hotel = await findEditableHotel(req);
  if (!hotel) return notFound(res);
  const removed = await HotelPaymentQr.findOneAndDelete({ hotel: hotel._id, provider }).select('payeeName payeeId').lean();
  await Hotel.updateOne({ _id: hotel._id }, { $pull: { paymentQrProviders: provider } });
  if (!removed) return res.status(404).json({ success: false, message: 'That QR was already removed' });
  await logAudit(req.user._id, 'hotel_payment_qr_delete', 'hotel', hotel._id, { provider, payeeName: removed.payeeName }, null, req);
  res.json({ success: true, message: `${QR_PROVIDER_LABELS[provider]} QR removed` });
});
