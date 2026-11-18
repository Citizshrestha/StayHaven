// How a guest can pay a hotel directly (bank transfer or scanning the hotel's
// own QR). Either way the hotel's staff confirm the money arrived.

export const QR_PROVIDERS = ['esewa', 'khalti', 'bank'];
export const QR_PROVIDER_LABELS = { esewa: 'eSewa', khalti: 'Khalti', bank: 'Bank / Fonepay QR' };
export const QR_MAX_BYTES = 600 * 1024;

export const bankAccountReady = (a) =>
  Boolean(a && a.enabled === true && a.accountName && a.bankName && a.accountNumber);

const qrProviders = (hotel) =>
  (Array.isArray(hotel?.paymentQrProviders) ? hotel.paymentQrProviders : []).filter((p) => QR_PROVIDERS.includes(p));

// True when the hotel has given guests at least one way to pay it directly.
export const acceptsDirectPayment = (hotel) =>
  bankAccountReady(hotel?.bankTransferAccount) || qrProviders(hotel).length > 0;

export const directPaymentSummary = (hotel) => ({
  bankAccount: bankAccountReady(hotel?.bankTransferAccount),
  qrProviders: qrProviders(hotel),
});

// Validates a bank account sent by hotel staff. Returns { account } or { error }.
export const cleanBankAccount = (account) => {
  if (!account || typeof account !== 'object' || Array.isArray(account) || typeof account.enabled !== 'boolean') {
    return { error: 'A valid bank transfer account and enabled flag are required' };
  }
  const text = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
  const clean = {
    enabled: account.enabled,
    accountName: text(account.accountName, 120),
    bankName: text(account.bankName, 120),
    accountNumber: text(account.accountNumber, 64),
    branch: text(account.branch, 120),
  };
  if (clean.enabled && (clean.accountName.length < 3 || clean.bankName.length < 3 || !/^[A-Za-z0-9 -]{5,64}$/.test(clean.accountNumber))) {
    return { error: 'Configure a real account holder, bank name, and account number before enabling bank transfer' };
  }
  if (clean.accountNumber && !/^[A-Za-z0-9 -]{5,64}$/.test(clean.accountNumber)) {
    return { error: 'Enter a valid account number (letters, digits, spaces or dashes)' };
  }
  return { account: clean };
};
