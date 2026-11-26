import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { Check, Phone, ShoppingBag, UtensilsCrossed, X } from 'lucide-react';
import { useSocket } from '../../../core/context/SocketContext';
import useNotificationSound from '../../../core/hooks/useNotificationSound';
import { getTakeawayRequests, confirmTakeaway, rejectTakeaway } from '../../../core/api/services/counterOrders.service';
import './TakeawayRequestsPanel.css';

/**
 * Takeaway orders customers placed from the counter QR, waiting for someone at
 * the front to confirm them (usually when the customer pays or shows the
 * pickup number). Confirming sends the order to the kitchen and opens its
 * bill. Shown to receptionists, waiters and managers; hidden when empty.
 */

const activeHotelId = () => {
  try {
    const raw = sessionStorage.getItem('activeProperty');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return typeof parsed === 'string' ? parsed : parsed?._id || null;
  } catch {
    return null;
  }
};

const ago = (date) => {
  const mins = Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const h = Math.floor(mins / 60);
  return `${h} h ${mins % 60} min ago`;
};
const rs = (n) => `Rs ${Number(n || 0).toLocaleString('en-IN')}`;
const REASONS = ['Customer did not come to pay', 'Fake order', 'Item not available', 'Kitchen is closed'];

export default function TakeawayRequestsPanel({ hotelId: hotelIdProp, onConfirmed, onTakePayment }) {
  const hotelId = hotelIdProp || activeHotelId();
  const { subscribe } = useSocket();
  const { playWithVibration } = useNotificationSound();
  const [orders, setOrders] = useState([]);
  const [busy, setBusy] = useState({});
  const [rejecting, setRejecting] = useState(null);
  const [reason, setReason] = useState(REASONS[0]);
  const [, setTick] = useState(0);
  const timer = useRef(null);

  const load = useCallback(async () => {
    if (!hotelId) return;
    try {
      const res = await getTakeawayRequests(hotelId);
      setOrders(res.orders || []);
    } catch {
      // keep the last list; the next event or poll retries
    }
  }, [hotelId]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!subscribe) return undefined;
    const soon = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(load, 250);
    };
    const offNew = subscribe('takeaway-request', (data) => {
      soon();
      playWithVibration?.('newOrder');
      const n = data?.order?.orderNumber;
      toast.info(n ? `New takeaway to confirm: Pickup #${n}` : 'New takeaway to confirm', { toastId: `takeaway-${data?.order?._id || n}` });
    });
    const offStatus = subscribe('order-status-updated', soon);
    const offCancel = subscribe('order-cancelled', soon);
    return () => { offNew?.(); offStatus?.(); offCancel?.(); clearTimeout(timer.current); };
  }, [subscribe, load, playWithVibration]);

  // Refresh "x min ago", and re-check now and then in case an event was missed.
  useEffect(() => {
    const tick = setInterval(() => setTick((t) => t + 1), 30000);
    const poll = setInterval(load, 60000);
    return () => { clearInterval(tick); clearInterval(poll); };
  }, [load]);

  const act = async (order, kind) => {
    setBusy((b) => ({ ...b, [order._id]: kind }));
    try {
      const res = kind === 'confirm' ? await confirmTakeaway(order._id) : await rejectTakeaway(order._id, reason);
      setOrders((list) => list.filter((o) => o._id !== order._id));
      setRejecting(null);
      if (kind === 'confirm' && res.sessionId && onTakePayment) {
        // The bill is already open; one tap takes the cashier to it.
        toast.success(
          ({ closeToast }) => (
            <div className="trp__toast">
              <span>{res.message}</span>
              <button type="button" className="trp__toast-btn" onClick={() => { closeToast?.(); onTakePayment(res.sessionId); }}>
                Take payment
              </button>
            </div>
          ),
          { autoClose: 12000 },
        );
      } else {
        toast.success(res.message);
      }
      if (kind === 'confirm') onConfirmed?.(order, res.sessionId);
    } catch (err) {
      toast.error(err?.message || 'Could not update the order');
      load();
    } finally {
      setBusy((b) => { const next = { ...b }; delete next[order._id]; return next; });
    }
  };

  if (!hotelId || orders.length === 0) return null;

  return (
    <section className="trp" aria-labelledby="trp-title">
      <div className="trp__head">
        <h2 id="trp-title" className="trp__title">
          <ShoppingBag size={18} aria-hidden="true" />
          Takeaway to confirm <span className="trp__count">{orders.length}</span>
        </h2>
        <p className="trp__sub">Ordered from the counter QR. Confirm when the customer pays or shows the number; then the kitchen starts.</p>
      </div>
      <ul className="trp__list">
        {orders.map((o) => (
          <li key={o._id} className="trp__card">
            <div className="trp__row">
              <span className="trp__pickup">#{o.orderNumber}</span>
              <div className="trp__who">
                <strong>{o.customerName}</strong>
                <span className="trp__meta">
                  {o.pickupMode === 'eatHere'
                    ? <><UtensilsCrossed size={13} aria-hidden="true" /> Eat here</>
                    : <><ShoppingBag size={13} aria-hidden="true" /> Take away</>}
                  <span aria-hidden="true">·</span> {ago(o.createdAt)}
                </span>
              </div>
              <span className="trp__total">{rs(o.payable?.total ?? o.totalPrice)}</span>
            </div>
            {o.payable && o.payable.total !== o.payable.subtotal && (
              <p className="trp__breakdown">
                To collect, including {[o.payable.serviceCharge > 0 && `service charge ${rs(o.payable.serviceCharge)}`, o.payable.tax > 0 && `VAT ${rs(o.payable.tax)}`].filter(Boolean).join(' and ')}. Items: {rs(o.payable.subtotal)}.
              </p>
            )}
            <p className="trp__items">{o.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')}</p>
            {o.notes && <p className="trp__notes">“{o.notes}”</p>}
            {o.customerPhone && (
              <a className="trp__phone" href={`tel:${o.customerPhone.replace(/[^\d+]/g, '')}`}><Phone size={13} aria-hidden="true" /> {o.customerPhone}</a>
            )}

            {rejecting === o._id ? (
              <div className="trp__reject">
                <label htmlFor={`trp-reason-${o._id}`}>Why? The customer sees this.</label>
                <select id={`trp-reason-${o._id}`} value={reason} onChange={(e) => setReason(e.target.value)}>
                  {REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                <div className="trp__actions">
                  <button type="button" className="trp__btn trp__btn--danger" onClick={() => act(o, 'reject')} disabled={!!busy[o._id]}>
                    {busy[o._id] === 'reject' ? 'Cancelling…' : 'Cancel order'}
                  </button>
                  <button type="button" className="trp__btn" onClick={() => setRejecting(null)} disabled={!!busy[o._id]}>Keep</button>
                </div>
              </div>
            ) : (
              <div className="trp__actions">
                <button type="button" className="trp__btn trp__btn--primary" onClick={() => act(o, 'confirm')} disabled={!!busy[o._id]}>
                  <Check size={15} aria-hidden="true" /> {busy[o._id] === 'confirm' ? 'Sending…' : 'Confirm & send to kitchen'}
                </button>
                <button type="button" className="trp__btn" onClick={() => { setReason(REASONS[0]); setRejecting(o._id); }} disabled={!!busy[o._id]} aria-label={`Reject pickup ${o.orderNumber}`}>
                  <X size={15} aria-hidden="true" /> Reject
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
