import { useCallback, useEffect, useState } from 'react';
import { getPendingBankTransfers, getBankTransferProof, approveBankTransfer, rejectBankTransfer } from '../../../../core/api/services/reception.service';
import { bookingRef } from '../../../../core/utils/bookingRef';
import { sameReference } from '../lib/bankReference';

const money = value => `Rs. ${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// 44px touch targets and 16px inputs (no iOS zoom on focus).
const BTN = 'min-h-[44px] rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50';
const INPUT = 'mt-1 block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white p-2 text-base';

const hasProof = (item) => Boolean(item.proofUrl || item.proofPath);

// The guest's payment screenshot: a private, signed Cloudinary link, or an
// image the server keeps itself, loaded with the staff member's session.
function useProofSrc(item) {
  const [blobSrc, setBlobSrc] = useState(null);
  const [failed, setFailed] = useState(false);
  const fromServer = !item.proofUrl && item.proofPath ? item._id : null;
  useEffect(() => {
    if (!fromServer) return undefined;
    let url = null;
    let live = true;
    setFailed(false);
    getBankTransferProof(fromServer)
      .then((blob) => { if (live) { url = URL.createObjectURL(blob); setBlobSrc(url); } })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); setBlobSrc(null); };
  }, [fromServer]);
  return { src: item.proofUrl || blobSrc, failed };
}

function Proof({ item, large }) {
  const { src, failed } = useProofSrc(item);
  if (!hasProof(item)) {
    return large
      ? <p className="mt-3 rounded-lg bg-white/70 p-3 text-sm text-slate-600">The guest didn’t attach a screenshot. Check the bank statement or payment app.</p>
      : null;
  }
  if (!src) {
    const box = large ? 'mt-3 flex h-40 w-56 max-w-full' : 'flex h-14 w-14 shrink-0 self-start';
    return (
      <div className={`${box} items-center justify-center rounded-lg border border-slate-200 bg-slate-50 p-2 text-center text-xs text-slate-500`} role={failed ? 'alert' : undefined}>
        {failed ? 'Screenshot couldn’t load' : 'Loading…'}
      </div>
    );
  }
  return (
    <a href={src} target="_blank" rel="noopener noreferrer"
      className={large ? 'mt-3 block w-fit rounded-lg border border-slate-300 bg-white p-1 hover:border-teal-600' : 'shrink-0 self-start block rounded-lg border border-slate-200 p-0.5 hover:border-teal-600'}
      aria-label="Open the guest's payment screenshot in a new tab">
      <img src={src} alt="Guest's payment screenshot" loading="lazy" referrerPolicy="no-referrer"
        className={large ? 'max-h-80 max-w-full rounded-md object-contain' : 'h-14 w-14 rounded-md object-cover'} />
      {large && <span className="block px-1 pt-1 text-xs font-medium text-teal-700">Open full size</span>}
    </a>
  );
}

export default function BankTransferReview({ onSettled }) {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [reference, setReference] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const result = await getPendingBankTransfers();
      setItems(result.data || []);
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to load bank transfers.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const choose = (item, action) => {
    setSelected({ item, action });
    setReference(''); setReason(''); setError('');
  };

  const submit = async () => {
    if (!selected || busy) return;
    const { item, action } = selected;
    if (action === 'approve' && !sameReference(reference, item.reference)) {
      setError('Enter the transfer reference exactly as it appears on the bank statement.'); return;
    }
    if (action === 'reject' && !reason.trim()) { setError('Add a reason for the guest and audit record.'); return; }
    setBusy(true); setError('');
    try {
      if (action === 'approve') await approveBankTransfer(item._id, 'Verified against bank statement');
      else await rejectBankTransfer(item._id, reason.trim());
      setSelected(null);
      await refresh();
      onSettled?.();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not update this transfer. Refresh and check its status.');
    } finally { setBusy(false); }
  };

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm mb-6" aria-label="Bank transfer review">
      <div className="flex items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Bank transfers awaiting verification</h2>
          <p className="text-sm text-slate-600">Compare each transfer with the hotel bank statement before approving it. Guests stay unpaid until approval.</p>
        </div>
        <button type="button" onClick={refresh} disabled={loading || busy} className={`${BTN} border border-slate-300 text-slate-700`}>Refresh</button>
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {loading ? <p className="text-sm text-slate-500">Loading transfers…</p> : items.length === 0 ?
        <p className="text-sm text-slate-500">No bank transfers are waiting for review.</p> :
        <div className="space-y-3">
          {items.map(item => <div key={item._id} className="rounded-xl border border-slate-200 p-4 sm:flex sm:items-center sm:justify-between gap-4">
            <div className="min-w-0 flex gap-3">
              <Proof item={item} />
              <div className="min-w-0">
              <p className="font-semibold text-slate-900">{item.diningSession?.type === 'roomService' ? `Room ${item.diningSession.roomNumber} room service${item.diningSession.customerName ? ` · ${item.diningSession.customerName}` : ''}` : item.order?.orderNumber ? `Order ${item.order.orderNumber}` : item.invoice?.invoiceId ? `Invoice ${item.invoice.invoiceId}` : item.booking?.bookingId ? `Booking ${bookingRef(item.booking.bookingId)}` : 'Payment'}</p>
              <p className="text-sm text-slate-600">{money(item.amount)} · Ref: <span className="font-mono break-all">{item.reference || 'Missing'}</span></p>
              <p className="text-xs text-slate-500">Submitted {new Date(item.createdAt).toLocaleString()}</p>
              <span className={`inline-block mt-1 rounded-full px-2 py-0.5 text-xs font-medium ${hasProof(item) ? 'bg-teal-50 text-teal-800' : 'bg-slate-100 text-slate-600'}`}>{hasProof(item) ? 'Screenshot attached' : 'No screenshot'}</span>
              </div>
            </div>
            <div className="flex gap-2 mt-3 sm:mt-0">
              <button type="button" onClick={() => choose(item, 'approve')} className={`${BTN} bg-teal-700 text-white`}>Review to approve</button>
              <button type="button" onClick={() => choose(item, 'reject')} className={`${BTN} border border-red-300 text-red-700`}>Reject</button>
            </div>
          </div>)}
        </div>}
      {selected && <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
        <h3 className="font-semibold text-slate-900">{selected.action === 'approve' ? 'Verify receipt before approval' : 'Reject transfer'} · {money(selected.item.amount)}</h3>
        {selected.action === 'approve' ? <>
          <p className="mt-1 text-sm text-slate-700">Check the bank statement or payment app for the exact amount and reference. The screenshot helps, but only the statement proves the money arrived. Approval marks the guest’s bill paid.</p>
          <Proof item={selected.item} large />
          <label className="mt-3 block text-sm font-medium text-slate-800">Reference shown on bank statement
            <input value={reference} onChange={e => setReference(e.target.value)} autoComplete="off" maxLength={100} className={INPUT}
              aria-describedby="bt-ref-match" />
          </label>
          {reference.trim() && (
            <p id="bt-ref-match" role="status" className={`mt-1 text-sm font-medium ${sameReference(reference, selected.item.reference) ? 'text-emerald-700' : 'text-amber-800'}`}>
              {sameReference(reference, selected.item.reference) ? '✓ Matches the reference the guest gave' : 'Doesn’t match the guest’s reference yet'}
            </p>
          )}
        </> : <label className="mt-3 block text-sm font-medium text-slate-800">Reason for rejection
          <input value={reason} onChange={e => setReason(e.target.value)} maxLength={500} className={INPUT} />
        </label>}
        <div className="flex gap-2 mt-3">
          <button type="button" onClick={submit} disabled={busy || (selected.action === 'approve' && !sameReference(reference, selected.item.reference))} className={`${BTN} bg-slate-900 text-white`}>{busy ? 'Saving…' : selected.action === 'approve' ? 'Confirm verified transfer' : 'Confirm rejection'}</button>
          <button type="button" onClick={() => setSelected(null)} disabled={busy} className={`${BTN} border border-slate-300`}>Cancel</button>
        </div>
      </div>}
    </section>
  );
}
