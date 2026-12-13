import { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { toast } from 'react-toastify';
import { RotateCcw } from 'lucide-react';
import { getBookingPayments, requestPaymentRefund } from '../../../../core/api/services/reception.service';
import { newIdempotencyKey } from '../../../../core/api/services/dining.service';

// The payments on one reservation, and "Request refund" on any payment that
// still has money left to give back. A manager, hotel admin or owner then
// approves or rejects it in Billing → Open payment refunds.
const money = (n) => `Rs ${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const METHOD = { cash: 'Cash', card: 'Card', khalti: 'Khalti', esewa: 'eSewa', 'bank-transfer': 'Bank transfer', stripe: 'Card', qr: 'QR' };
const STATUS = {
  captured: 'Paid', settled: 'Paid', 'refund-requested': 'Refund waiting for approval', refunded: 'Refunded',
  'refund-approved': 'Approved, awaiting payout', 'refund-review': 'Original payment needs review',
  'refund-failed': 'Return failed, refund still due', 'refund-uncertain': 'Return unconfirmed, check before sending money',
  failed: 'Refund rejected', disputed: 'Disputed', pending: 'Pending', authorized: 'Authorised',
};
const INPUT = 'mt-1 w-full min-h-[44px] rounded-lg border border-slate-300 px-3 text-sm text-slate-900';

const refundableOn = (t) => Math.max(0, Math.round((Number(t.amount || 0) - Number(t.refundReserved || 0)) * 100) / 100);

export default function BookingPayments({ bookingId, onChanged }) {
  const [rows, setRows] = useState(null); // null = loading
  const [loadError, setLoadError] = useState('');
  const [open, setOpen] = useState(null); // payment being refunded
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const attempts = useRef(new Map());
  const submitting = useRef(false);
  const [lastAttempt, setLastAttempt] = useState(null);

  const load = useCallback(async () => {
    setLoadError('');
    try {
      const res = await getBookingPayments(bookingId);
      setRows(res.data || []);
    } catch (e) {
      setRows([]);
      setLoadError(e?.response?.data?.message || 'Could not load the payments.');
    }
  }, [bookingId]);
  useEffect(() => { load(); }, [load]);

  const start = (t) => {
    setOpen(t);
    setAmount(String(refundableOn(t)));
    setReason('');
    setError('');
    setLastAttempt(null);
  };

  const draft = { amount: Number(amount), reason: reason.trim() };
  const edited = lastAttempt && (lastAttempt.amount !== draft.amount || lastAttempt.reason !== draft.reason);

  const submit = async (payload) => {
    if (!open || submitting.current) return;
    const max = refundableOn(open);
    const { amount: value, reason: note } = payload;
    if (!(value > 0)) { setError('Enter the amount to refund.'); return; }
    if (value > max) { setError(`At most ${money(max)} can still be refunded on this payment.`); return; }
    if (note.length < 3) { setError('Give a reason (at least 3 characters).'); return; }
    const fingerprint = JSON.stringify([open._id, value, note]);
    const idempotencyKey = attempts.current.get(fingerprint) ?? newIdempotencyKey('refund');
    attempts.current.set(fingerprint, idempotencyKey);
    submitting.current = true;
    setBusy(true); setError('');
    try {
      const result = await requestPaymentRefund(open._id, payload, { idempotencyKey });
      if (!result.success || !Number.isFinite(result.data?.amount)) throw new Error('Refund response missing');
      attempts.current.delete(fingerprint);
      toast.success(`Refund request of ${money(result.data.amount)} recorded`);
      setOpen(null);
      await load();
      onChanged?.();
    } catch (e) {
      setLastAttempt(payload);
      setError(e?.response?.data?.message || 'Could not request the refund. Try again.');
      if (e?.response?.status === 409) load();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  if (rows === null) return <p className="text-sm text-slate-500">Loading payments…</p>;
  if (loadError) return <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{loadError}</p>;
  if (!rows.length) return null;

  return (
    <section aria-label="Payments" className="rounded-xl border border-(--border-primary,#e2e8f0) p-3 space-y-2">
      <p className="text-sm font-semibold">Payments</p>
      <ul className="space-y-2">
        {rows.map((t) => {
          const left = t.type === 'capture' && ['captured', 'settled'].includes(t.status) ? refundableOn(t) : 0;
          return (
            <li key={t._id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-(--text-primary,#1e293b)">
                  {t.type === 'refund' ? `Refund ${money(t.amount)}` : money(t.amount)} · {METHOD[t.method] || t.method || 'Payment'}
                </p>
                <p className="text-xs text-slate-500">
                  {STATUS[t.status] || t.status} · {fmt(t.createdAt)}
                  {t.type === 'capture' && Number(t.refundReserved) > 0 ? ` · ${money(t.refundReserved)} refunded or waiting` : ''}
                  {t.type === 'refund' && t.refundReason ? ` · ${t.refundReason}` : ''}
                  {t.type === 'refund' && t.payoutReference ? ` · Return reference ${t.payoutReference}` : ''}
                  {t.type === 'refund' && t.resolution ? ` · ${t.resolution}` : ''}
                </p>
              </div>
              {left > 0 && (
                <button type="button" onClick={() => start(t)} disabled={busy}
                  className="min-h-[44px] inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 dark:text-slate-200">
                  <RotateCcw size={15} />Request refund
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {open && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-3">
          <p className="text-sm font-semibold text-slate-900">Refund from the {money(open.amount)} {METHOD[open.method] || ''} payment</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-medium text-slate-600">Amount (up to {money(refundableOn(open))})
              <input type="number" min="0.01" step="0.01" max={refundableOn(open)} value={amount} disabled={busy}
                onChange={(e) => { setAmount(e.target.value); setError(''); }} className={INPUT} />
            </label>
            <label className="text-xs font-medium text-slate-600">Reason
              <input value={reason} maxLength={500} disabled={busy} onChange={(e) => { setReason(e.target.value); setError(''); }}
                placeholder="e.g. Charged twice" className={INPUT} />
            </label>
          </div>
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <p className="text-xs text-slate-600">A manager, hotel admin or owner reviews the request in Billing before the hotel can send money.</p>
          {edited && <p className="text-xs text-amber-900">The earlier request may already be recorded. Check the payments list before sending a separate request.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => submit(draft)} disabled={busy} className="flex-1 min-h-[44px] rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white disabled:opacity-60">
              {busy ? 'Sending…' : edited ? 'Send as new request' : lastAttempt ? 'Retry original request' : 'Send for approval'}
            </button>
            {edited && (
              <button type="button" disabled={busy} onClick={() => {
                setAmount(String(lastAttempt.amount));
                setReason(lastAttempt.reason);
                submit(lastAttempt);
              }} className="min-h-[44px] rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700">
                Retry original request
              </button>
            )}
            <button type="button" onClick={() => setOpen(null)} disabled={busy} className="flex-1 min-h-[44px] rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700">Back</button>
          </div>
        </div>
      )}
    </section>
  );
}

BookingPayments.propTypes = { bookingId: PropTypes.string.isRequired, onChanged: PropTypes.func };
