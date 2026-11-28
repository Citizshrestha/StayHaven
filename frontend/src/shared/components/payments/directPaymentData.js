import { useEffect, useState } from 'react';
import axiosClient from '../../../core/api/client';

/**
 * Paying a hotel directly: scan one of the hotel's own QR codes (eSewa,
 * Khalti, bank / Fonepay) or transfer to its bank account, then enter the
 * receipt details so staff can match the payment.
 *
 * The details submitted keep the bank-transfer shape the API expects:
 * { accountName, accountNumber, bankName, transactionId }. For an eSewa or
 * Khalti QR, bankName is the wallet and accountNumber the guest's wallet ID.
 */

// Loads where to pay for one hotel. status: idle | loading | ready | off | error
export function useDirectPayment(hotelId, active = true) {
  const [state, setState] = useState({ status: 'idle', account: null, qrs: [] });
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (!active || !hotelId) return undefined;
    const controller = new AbortController();
    setState({ status: 'loading', account: null, qrs: [] });
    axiosClient.get(`/api/v1/hotels/${encodeURIComponent(hotelId)}/bank-transfer-details`, { signal: controller.signal, timeout: 15000 })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        const qrs = Array.isArray(data?.qrs) ? data.qrs : [];
        setState(data?.enabled && (data.account || qrs.length)
          ? { status: 'ready', account: data.account || null, qrs }
          : { status: 'off', account: null, qrs: [] });
      })
      .catch(() => { if (!controller.signal.aborted) setState({ status: 'error', account: null, qrs: [] }); });
    return () => controller.abort();
  }, [hotelId, active, run]);
  return { ...state, retry: () => setRun((n) => n + 1) };
}

export const WALLETS = { esewa: 'eSewa', khalti: 'Khalti' };

export const directPaymentOptions = ({ account, qrs }) => [
  ...qrs.map((q) => ({ id: q.provider, label: q.label, qr: q })),
  ...(account ? [{ id: 'account', label: 'Bank account', account }] : []),
];

// What the guest is asked for, per way of paying.
export const fieldsFor = (optionId) => {
  const wallet = WALLETS[optionId];
  const ref = { key: 'transactionId', label: 'Transaction / reference ID', mono: true, hint: 'From the payment receipt. Each reference can be used once.' };
  if (wallet) {
    return [
      { key: 'accountName', label: `Name on your ${wallet} account`, autoComplete: 'name' },
      { key: 'accountNumber', label: `Your ${wallet} ID (mobile number)`, inputMode: 'numeric', digits: true, placeholder: '98XXXXXXXX' },
      ref,
    ];
  }
  return [
    { key: 'accountName', label: 'Your account name', autoComplete: 'name' },
    { key: 'bankName', label: optionId === 'bank' ? 'Bank or app you paid from' : 'Your bank name', placeholder: 'e.g. Nabil Bank, NIC Asia' },
    { key: 'accountNumber', label: optionId === 'bank' ? 'Your account or mobile number' : 'Your account number', inputMode: 'numeric', digits: true },
    ref,
  ];
};

// Keeps bankName in step with the chosen wallet QR.
export const detailsForOption = (optionId, details) => {
  const wallet = WALLETS[optionId];
  if (wallet) return { ...details, bankName: wallet };
  return Object.values(WALLETS).includes(details.bankName) ? { ...details, bankName: '' } : details;
};

export const validateDirectPayment = (d) => {
  const e = {};
  if (d.proofStatus === 'uploading') e.proof = 'Wait for the screenshot to finish uploading';
  else if (!d.proofId) e.proof = 'Attach a screenshot of your payment';
  if ((d.accountName || '').trim().length < 3) e.accountName = 'Enter the account holder name';
  if ((d.accountNumber || '').length < 5) e.accountNumber = 'Enter a valid account or wallet number';
  if ((d.bankName || '').trim().length < 3) e.bankName = 'Enter the bank or app you paid from';
  if ((d.transactionId || '').trim().length < 5) e.transactionId = 'Enter the transaction ID from your receipt';
  return e;
};


// A screenshot of the payment, attached when the guest sends their details.
// Kept private: only the hotel's staff can open it. Returns the proof id.
export { proofProblem } from './paymentChoices';
export async function uploadPaymentProof(file) {
  const form = new FormData();
  form.append('proof', file);
  const { data } = await axiosClient.post('/api/v1/payments/proof', form, { timeout: 60000, headers: { 'Content-Type': 'multipart/form-data' } });
  return data?.data?.id;
}
