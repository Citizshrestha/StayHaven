import { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { RefreshCw } from 'lucide-react';
import { getStaysDue } from '../../../../core/api/services/reception.service';
import { useSocket } from '../../../../core/context/SocketContext';
import { bookingRef } from '../../../../core/utils/bookingRef';
import TakePaymentButton from '../components/TakePayment';
import SendBillButton from '../components/SendBillButton';

const money = (n) => `Rs ${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');

/**
 * Billing → "Money due": every stay that still owes, with the two things the
 * desk does about it: take the payment, or send the guest the bill.
 */
export default function StaysDue({ onChanged, onLoaded }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const socket = useSocket();
  const onLoadedRef = useRef(onLoaded);
  onLoadedRef.current = onLoaded;
  const subscribe = socket?.subscribe;

  const refresh = useCallback(async () => {
    try {
      const res = await getStaysDue();
      setRows(res?.data || []);
      onLoadedRef.current?.(res?.data || []);
      setError('');
    } catch (err) {
      setError(err.response?.data?.message || 'Could not load the stays with money due.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (!subscribe) return undefined;
    const offs = ['payment-update', 'booking-update'].map((e) => subscribe(e, refresh));
    return () => offs.forEach((off) => typeof off === 'function' && off());
  }, [subscribe, refresh]);

  const paid = () => { refresh(); onChanged?.(); };
  const total = rows.reduce((sum, r) => sum + r.total, 0);

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm mb-6" aria-labelledby="stays-due-title">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="stays-due-title" className="text-lg font-semibold text-slate-900">Money due</h2>
          <p className="text-sm text-slate-600">
            {rows.length > 0 ? `${rows.length} stay${rows.length === 1 ? '' : 's'} owe ${money(total)}. Take the payment, or send the guest the bill to pay in their app.` : 'Guests in house and recent check-outs that still owe money.'}
          </p>
        </div>
        <button type="button" onClick={() => { setLoading(true); refresh(); }} className="inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-medium text-slate-700 hover:bg-slate-50">
          <RefreshCw size={16} className={loading ? 'animate-spin' : ''} aria-hidden="true" /> Refresh
        </button>
      </div>

      {error ? <p role="alert" className="text-sm text-red-600">{error}</p>
        : loading && rows.length === 0 ? <p className="text-sm text-slate-500">Loading…</p>
        : rows.length === 0 ? <p className="text-sm text-slate-500">Nothing due. Every stay is paid.</p>
        : (
          <ul className="space-y-3">
            {rows.map((r) => (
              <li key={r._id} className="rounded-xl border border-slate-200 p-4 lg:flex lg:items-center lg:justify-between lg:gap-4">
                <div className="min-w-0">
                  <p className="font-semibold text-slate-900">
                    {r.guestName}{r.roomNumber ? ` · Room ${r.roomNumber}` : ''}
                    <span className={`ml-2 inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${r.status === 'Checked-In' ? 'bg-sky-50 text-sky-700' : 'bg-amber-50 text-amber-800'}`}>
                      {r.status === 'Checked-In' ? 'In house' : 'Checked out'}
                    </span>
                  </p>
                  <p className="text-sm text-slate-600">
                    {bookingRef(r.bookingRef)} · {day(r.checkIn)}–{day(r.checkOut)}{r.walkIn ? ' · walk-in' : ''}
                  </p>
                  <p className="mt-1 text-sm">
                    <span className="font-semibold text-red-600">{money(r.total)} due</span>
                    {r.room > 0 && r.roomService > 0 && <span className="text-slate-600"> (room {money(r.room)} + room service {money(r.roomService)})</span>}
                    {r.room <= 0 && r.roomService > 0 && <span className="text-slate-600"> room service: take it in Restaurant Bills → Rooms</span>}
                  </p>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-2 lg:mt-0 lg:shrink-0">
                  <TakePaymentButton bookingId={String(r._id)} guestName={r.guestName} roomNumber={r.roomNumber || undefined} roomDue={r.room} onPaid={paid} />
                  {(r.hasAccount || r.email) && <SendBillButton bookingId={String(r._id)} />}
                </div>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

StaysDue.propTypes = { onChanged: PropTypes.func, onLoaded: PropTypes.func };
