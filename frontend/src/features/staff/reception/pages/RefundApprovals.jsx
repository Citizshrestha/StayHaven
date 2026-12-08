import { useCallback, useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { toast } from 'react-toastify';
import { getPendingPaymentRefunds, decidePaymentRefund } from '../../../../core/api/services/reception.service';
import { bookingRef } from '../../../../core/utils/bookingRef';

// Refunds the desk asked for, waiting for a manager, hotel admin or owner.
// Approve, or reject with a reason. Hidden when nothing is waiting, and for
// staff who can't approve (the server answers 403).
const money = (value) => `Rs. ${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const BTN = 'min-h-[44px] rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50';
const METHOD = { cash: 'cash', card: 'card', khalti: 'Khalti', esewa: 'eSewa', 'bank-transfer': 'bank transfer', stripe: 'card', qr: 'QR' };

const guestName = (r) => r.guest?.fullName || r.booking?.guestInfo?.name || 'Guest';

export default function RefundApprovals({ onDecided, hotelId }) {
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [allowed, setAllowed] = useState(true);
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null); // refund id being decided
  const [loadingMore, setLoadingMore] = useState(false);

  const load = useCallback(async (after = null) => {
    try {
      const res = await getPendingPaymentRefunds({ cursor: after || undefined, hotelId });
      setItems((prev) => (after ? [...prev, ...(res.data || [])] : res.data || []));
      setCursor(res.hasMore ? res.nextCursor : null);
    } catch (e) {
      if (e?.response?.status === 403) setAllowed(false);
      else if (!after) setItems([]);
      else setError(e?.response?.data?.message || 'Could not load more.');
    }
  }, [hotelId]);
  useEffect(() => { load(); }, [load]);

  const decide = async (item, action) => {
    if (busy) return;
    if (action === 'reject' && reason.trim().length < 3) { setError('Give a reason (at least 3 characters). The desk sees it.'); return; }
    setBusy(item._id); setError('');
    try {
      await decidePaymentRefund(item._id, action, action === 'reject' ? reason.trim() : undefined, { hotelId });
      toast.success(action === 'approve' ? `Refund of ${money(item.amount)} approved` : 'Refund rejected');
      setItems((prev) => prev.filter((x) => x._id !== item._id));
      setRejecting(null);
      onDecided?.();
    } catch (e) {
      setError(e?.response?.data?.message || 'Could not save it. Refresh and check.');
      if (e?.response?.status === 409) load();
    } finally { setBusy(null); }
  };

  const more = async () => { setLoadingMore(true); await load(cursor); setLoadingMore(false); };

  if (!allowed || !items.length) return null;
  return (
    <section className="rounded-2xl border border-amber-200 bg-white p-5 shadow-sm mb-6" aria-label="Refunds waiting for approval">
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-slate-900">Refunds waiting for approval</h2>
        <p className="text-sm text-slate-600">The desk asked to give this money back. Approve it, or reject it with a reason. Approved refunds still have to be paid back the way the guest paid.</p>
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div className="space-y-3">
        {items.map((item) => (
          <div key={item._id} className="rounded-xl border border-slate-200 p-4">
            <div className="sm:flex sm:items-start sm:justify-between gap-4">
              <div className="min-w-0">
                <p className="font-semibold text-slate-900">{guestName(item)} · {money(item.amount)}</p>
                <p className="text-sm text-slate-600">
                  Booking <span className="font-mono">{item.booking ? bookingRef(item.booking) : '—'}</span>
                  {item.refundOf ? ` · from a ${money(item.refundOf.amount)} ${METHOD[item.refundOf.method] || item.refundOf.method || ''} payment` : ''}
                </p>
                <p className="text-xs text-slate-500">
                  Asked by {item.processedBy?.fullname || item.processedByName || 'staff'} on {new Date(item.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                  {item.refundReason ? ` · "${item.refundReason}"` : ''}
                </p>
              </div>
              {rejecting !== item._id && (
                <div className="mt-3 sm:mt-0 flex gap-2 shrink-0">
                  <button type="button" disabled={!!busy} onClick={() => decide(item, 'approve')} className={`${BTN} bg-teal-700 text-white`}>{busy === item._id ? 'Saving…' : 'Approve'}</button>
                  <button type="button" disabled={!!busy} onClick={() => { setRejecting(item._id); setReason(''); setError(''); }} className={`${BTN} border border-slate-300 text-slate-700`}>Reject</button>
                </div>
              )}
            </div>
            {rejecting === item._id && (
              <div className="mt-3 rounded-lg border border-red-200 bg-red-50/60 p-3">
                <label className="block text-sm font-medium text-slate-800">Why are you rejecting it?
                  <input value={reason} maxLength={450} onChange={(e) => { setReason(e.target.value); setError(''); }}
                    placeholder="e.g. Guest already refunded in cash" className="mt-1 block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white p-2 text-base" />
                </label>
                <div className="flex gap-2 mt-3">
                  <button type="button" disabled={!!busy} onClick={() => decide(item, 'reject')} className={`${BTN} bg-red-600 text-white`}>{busy === item._id ? 'Saving…' : 'Reject refund'}</button>
                  <button type="button" disabled={!!busy} onClick={() => setRejecting(null)} className={`${BTN} border border-slate-300`}>Back</button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
      {cursor && (
        <button type="button" onClick={more} disabled={loadingMore} className={`${BTN} mt-4 border border-slate-300 w-full sm:w-auto`}>{loadingMore ? 'Loading…' : 'Show more'}</button>
      )}
    </section>
  );
}

RefundApprovals.propTypes = { onDecided: PropTypes.func, hotelId: PropTypes.string };
