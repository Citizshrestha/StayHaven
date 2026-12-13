import { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { toast } from 'react-toastify';
import { getPendingPaymentRefunds, decidePaymentRefund, recordRefundPayout } from '../../../../core/api/services/reception.service';
import { bookingRef } from '../../../../core/utils/bookingRef';

// The same manager queue follows a refund from request to confirmed return.
const money = (value) => `Rs. ${Number(value || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const BTN = 'min-h-[44px] rounded-lg px-4 py-2 text-sm font-semibold disabled:opacity-50';
const METHOD = { cash: 'cash', card: 'card', khalti: 'Khalti', esewa: 'eSewa', 'bank-transfer': 'bank transfer', stripe: 'card', qr: 'QR' };

const guestName = (r) => r.guest?.fullName || r.booking?.guestInfo?.name || 'Guest';
const STATES = {
  'refund-requested': 'Waiting for approval',
  'refund-approved': 'Approved · awaiting payout',
  'refund-failed': 'Return failed · still due',
  'refund-uncertain': 'Return unconfirmed · check with the provider before sending any more money',
  'refund-review': 'Original payment needs review · do not send money',
};
const FIELD = 'mt-1 block w-full min-h-[44px] rounded-lg border border-slate-300 bg-white p-2 text-base';
const awaitingPayout = status => ['refund-approved', 'refund-failed', 'refund-uncertain'].includes(status);

export default function RefundApprovals({ onDecided, hotelId }) {
  const [items, setItems] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [allowed, setAllowed] = useState(true);
  const [rejecting, setRejecting] = useState(null);
  const [recording, setRecording] = useState(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null); // refund id being decided
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const latestLoad = useRef(0);

  const load = useCallback(async (after = null) => {
    const request = ++latestLoad.current;
    setLoading(true);
    setLoadError('');
    if (!after) {
      setItems([]);
      setCursor(null);
    }
    try {
      const res = await getPendingPaymentRefunds({ cursor: after || undefined, hotelId });
      if (request !== latestLoad.current) return;
      if (!Array.isArray(res.data)) throw new Error('Invalid refund list');
      setAllowed(true);
      setItems(prev => after ? [...prev, ...res.data] : res.data);
      setCursor(res.hasMore ? res.nextCursor : null);
    } catch (e) {
      if (request !== latestLoad.current) return;
      if (e?.response?.status === 403) setAllowed(false);
      else setLoadError(e?.response?.data?.message || 'Could not load payment refunds.');
    } finally {
      if (request === latestLoad.current) setLoading(false);
    }
  }, [hotelId]);
  useEffect(() => { load(); }, [load]);

  const decide = async (item, action, details) => {
    if (busy) return;
    if (action === 'reject' && reason.trim().length < 3) { setError('Give a reason (at least 3 characters). The desk sees it.'); return; }
    setBusy(item._id); setError('');
    try {
      const result = action === 'payout'
        ? await recordRefundPayout(item._id, details, { hotelId })
        : await decidePaymentRefund(item._id, action, action === 'reject' ? reason.trim() : undefined, { hotelId });
      const updated = result.data;
      if (['refund-failed', 'refund-uncertain', 'refund-review'].includes(updated.status)) toast.warning(result.message);
      else toast.success(result.message);
      setItems(prev => ['refunded', 'failed'].includes(updated.status)
        ? prev.filter(x => x._id !== item._id)
        : prev.map(x => x._id === item._id ? { ...x, status: updated.status, payoutMethod: updated.payoutMethod, payoutReference: updated.payoutReference } : x));
      setRejecting(null);
      setRecording(null);
      onDecided?.();
    } catch (e) {
      setError(e?.response?.data?.message || 'Could not confirm the update. Check the refund before sending any money.');
      if (e?.response?.status === 409) load();
    } finally { setBusy(null); }
  };

  if (!allowed) return null;
  return (
    <section className="rounded-2xl border border-amber-200 bg-white p-5 shadow-sm mb-6" aria-label="Open payment refunds">
      <div className="mb-4">
        <h2 className="text-lg font-semibold text-slate-900">Open payment refunds</h2>
        <p className="text-sm text-slate-600">Approval leaves the refund due. Record the outcome here after checking the actual return. This screen does not send money.</p>
      </div>
      {error && <p role="alert" className="mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      {!loading && !loadError && !items.length && !cursor && (
        <p role="status" className="text-sm text-slate-600">No open payment refunds.</p>
      )}
      <div className="space-y-3">
        {items.map((item) => {
          const status = item.refundOf?.status === 'disputed' ? 'refund-review' : item.status;
          return (
          <div key={item._id} className="rounded-xl border border-slate-200 p-4">
            <div className="sm:flex sm:items-start sm:justify-between gap-4">
              <div className="min-w-0">
                <p className="font-semibold text-slate-900">{guestName(item)} · {money(item.amount)}</p>
                <p role="status" className="text-sm font-semibold text-amber-800">{STATES[status]}</p>
                {item.payoutMethod && <p className="break-all text-sm text-slate-600">Last attempt · {METHOD[item.payoutMethod] || item.payoutMethod} {item.payoutReference}</p>}
                <p className="text-sm text-slate-600">
                  Booking <span className="font-mono">{item.booking ? bookingRef(item.booking) : '—'}</span>
                  {item.refundOf ? ` · from a ${money(item.refundOf.amount)} ${METHOD[item.refundOf.method] || item.refundOf.method || ''} payment` : ''}
                </p>
                <p className="text-xs text-slate-500">
                  Asked by {item.processedBy?.fullname || item.processedByName || 'staff'} on {new Date(item.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}
                  {item.refundReason ? ` · "${item.refundReason}"` : ''}
                </p>
              </div>
              {status === 'refund-requested' && rejecting !== item._id && (
                <div className="mt-3 sm:mt-0 flex gap-2 shrink-0">
                  <button type="button" disabled={!!busy} onClick={() => decide(item, 'approve')} className={`${BTN} bg-teal-700 text-white`}>{busy === item._id ? 'Saving…' : 'Approve'}</button>
                  <button type="button" disabled={!!busy} onClick={() => { setRecording(null); setRejecting(item._id); setReason(''); setError(''); }} className={`${BTN} border border-slate-300 text-slate-700`}>Reject</button>
                </div>
              )}
              {awaitingPayout(status) && recording !== item._id && (
                <button type="button" disabled={!!busy} onClick={() => { setRecording(item._id); setRejecting(null); setError(''); }}
                  className={`${BTN} mt-3 bg-teal-700 text-white`}>Record outcome</button>
              )}
            </div>
            {recording === item._id && awaitingPayout(status) && (
              <form className="mt-3 space-y-3 rounded-lg bg-slate-50 p-3 text-sm text-slate-800" onSubmit={e => {
                e.preventDefault();
                decide(item, 'payout', Object.fromEntries(new FormData(e.currentTarget)));
              }}>
                <label className="block">Return method
                  <select name="method" required defaultValue={item.payoutMethod || ''} className={FIELD}>
                    <option value="">Select method</option>
                    <option value="cash">Cash</option><option value="card">Card</option>
                    <option value="bank-transfer">Bank transfer</option><option value="khalti">Khalti</option>
                    <option value="esewa">eSewa</option><option value="upi">UPI</option>
                  </select>
                </label>
                <label className="block">Transaction or receipt reference
                  <input name="reference" maxLength={100} defaultValue={item.status === 'refund-uncertain' ? item.payoutReference : ''} className={FIELD} />
                  Required for confirmed non-cash returns.
                </label>
                <label className="block">What happened to {money(item.amount)}?
                  <select name="outcome" required defaultValue="" className={FIELD}>
                    <option value="">Select outcome</option>
                    <option value="sent">I verified the money was sent</option>
                    <option value="failed">Return failed</option>
                    <option value="uncertain">Unable to confirm</option>
                  </select>
                </label>
                <div className="flex flex-wrap gap-2">
                  <button disabled={!!busy} className={`${BTN} bg-teal-700 text-white`}>{busy ? 'Saving…' : 'Save outcome'}</button>
                  <button type="button" disabled={!!busy} onClick={() => setRecording(null)} className={`${BTN} border border-slate-300`}>Back</button>
                </div>
              </form>
            )}
            {status === 'refund-requested' && rejecting === item._id && (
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
          );
        })}
      </div>
      {loading && <p role="status" className="mt-3 text-sm text-slate-600">Loading payment refunds…</p>}
      {loadError && <p role="alert" className="mt-3 text-sm text-red-700">{loadError}</p>}
      {!loading && (loadError || cursor) && (
        <button type="button" onClick={() => load(cursor)} disabled={!!busy} className={`${BTN} mt-4 border border-slate-300 w-full sm:w-auto`}>
          {loadError ? 'Retry' : 'Show more'}
        </button>
      )}
    </section>
  );
}

RefundApprovals.propTypes = { onDecided: PropTypes.func, hotelId: PropTypes.string };
