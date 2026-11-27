import { useCallback, useEffect, useState } from 'react';
import { getRefundsToReturn, markRefundReturned } from '../../../../core/api/services/reception.service';

// Refunds this hotel owes guests. The guest paid the hotel directly (its own
// Khalti / eSewa, bank, QR or the desk), so the hotel sends the money back and
// records it here; the guest is then told. Hidden when nothing is owed.
const money = (value) => `Rs. ${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const BTN = 'min-h-[44px] rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50';
const INPUT = 'mt-1 block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white p-2 text-base';
const METHODS = [['khalti', 'Khalti'], ['esewa', 'eSewa'], ['bank-transfer', 'Bank transfer'], ['cash', 'Cash']];
const label = (m) => METHODS.find(([v]) => v === m)?.[1] || m || 'direct payment';

export default function RefundsToReturn() {
  const [items, setItems] = useState([]);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [method, setMethod] = useState('bank-transfer');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const result = await getRefundsToReturn();
      setItems(result.data || []);
    } catch {
      setItems([]);
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const choose = (item) => {
    setSelected(item);
    setMethod(METHODS.some(([v]) => v === item.booking?.paidWith) ? item.booking.paidWith : 'bank-transfer');
    setReference('');
    setError('');
  };

  const submit = async () => {
    if (!selected || busy) return;
    if (method !== 'cash' && reference.trim().length < 3) { setError('Enter the transaction ID or receipt number of the refund.'); return; }
    setBusy(true); setError('');
    try {
      await markRefundReturned(selected.id, { method, reference: reference.trim() });
      setSelected(null);
      await refresh();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not save it. Refresh and check.');
      if (err.response?.status === 409) { setSelected(null); refresh(); }
    } finally { setBusy(false); }
  };

  if (!items.length) return null;
  return (
    <section className="rounded-2xl border border-red-200 bg-white p-5 shadow-sm mb-6" aria-label="Refunds to send back">
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-slate-900">Refunds to send back</h2>
        <p className="text-sm text-slate-600">These guests paid the hotel and then cancelled. Send the amount back, ideally the way they paid, then record it so the guest is told.</p>
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div className="space-y-3">
        {items.map((item) => (
          <div key={item.id} className="rounded-xl border border-slate-200 p-4 sm:flex sm:items-center sm:justify-between gap-4">
            <div className="min-w-0">
              <p className="font-semibold text-slate-900">{item.guest.name} · {money(item.amount)}</p>
              <p className="text-sm text-slate-600">Booking <span className="font-mono break-all">{item.booking?.reference || '—'}</span> · paid with {label(item.booking?.paidWith)}</p>
              <p className="text-xs text-slate-500">{[item.guest.phone, item.guest.email].filter(Boolean).join(' · ')} · cancelled {new Date(item.requestedAt).toLocaleDateString()}</p>
            </div>
            <button type="button" onClick={() => choose(item)} className={`${BTN} mt-3 sm:mt-0 bg-teal-700 text-white`}>Mark as returned</button>
          </div>
        ))}
      </div>
      {selected && (
        <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
          <h3 className="font-semibold text-slate-900">Refund {money(selected.amount)} to {selected.guest.name}</h3>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block text-sm font-medium text-slate-800">How you sent it
              <select value={method} onChange={(e) => { setMethod(e.target.value); setError(''); }} className={INPUT}>
                {METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <label className="block text-sm font-medium text-slate-800">{method === 'cash' ? 'Receipt number (optional)' : 'Transaction ID'}
              <input value={reference} onChange={(e) => { setReference(e.target.value); setError(''); }} autoComplete="off" maxLength={100} className={INPUT} />
            </label>
          </div>
          <div className="flex gap-2 mt-3">
            <button type="button" onClick={submit} disabled={busy} className={`${BTN} bg-slate-900 text-white`}>{busy ? 'Saving…' : 'I have sent it'}</button>
            <button type="button" onClick={() => setSelected(null)} disabled={busy} className={`${BTN} border border-slate-300`}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  );
}
