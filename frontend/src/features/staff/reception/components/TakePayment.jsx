import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { toast } from 'react-toastify';
import { Banknote, CreditCard, Loader2, Smartphone, Landmark, X } from 'lucide-react';
import { recordBookingPayment } from '../../../../core/api/services/reception.service';
import { newIdempotencyKey } from '../../../../core/api/services/dining.service';

const METHODS = [
  { value: 'cash', label: 'Cash', icon: Banknote },
  { value: 'card', label: 'Card', icon: CreditCard },
  { value: 'esewa', label: 'eSewa', icon: Smartphone },
  { value: 'khalti', label: 'Khalti', icon: Smartphone },
  { value: 'bank-transfer', label: 'Bank transfer', icon: Landmark },
];
const money = (n) => `Rs ${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const BTN = 'inline-flex items-center justify-center gap-2 min-h-[44px] rounded-lg px-4 text-sm font-semibold disabled:opacity-50 disabled:cursor-not-allowed';

/** Dialog: record what the guest paid at the desk for the room. */
export function TakePaymentDialog({ bookingId, guestName, roomNumber, roomDue, onClose, onPaid }) {
  const [amount, setAmount] = useState(roomDue > 0 ? String(roomDue) : '');
  const [method, setMethod] = useState('cash');
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const amountRef = useRef(null);
  // One key per payment: kept when retrying after an error or lost response,
  // replaced when the details change, so the server never records it twice.
  const keyRef = useRef(newIdempotencyKey('desk'));
  useEffect(() => { keyRef.current = newIdempotencyKey('desk'); }, [amount, method, reference]);

  useEffect(() => {
    amountRef.current?.focus();
    const esc = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [busy, onClose]);

  const value = Number(amount);
  const invalid = !(value > 0) || value > roomDue + 0.001;

  const submit = async (e) => {
    e.preventDefault();
    if (invalid || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await recordBookingPayment(bookingId, { amount: value, method, reference: reference.trim() || undefined }, { idempotencyKey: keyRef.current });
      keyRef.current = newIdempotencyKey('desk');
      toast.success(res?.message || 'Payment recorded.');
      onPaid?.(res?.data);
      onClose();
    } catch (err) {
      setError(err.response?.data?.message || 'Could not record the payment. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[1100] flex items-end sm:items-center justify-center bg-slate-900/50 p-0 sm:p-4" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <form onSubmit={submit} role="dialog" aria-modal="true" aria-labelledby="tp-title"
        className="w-full sm:max-w-md max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white text-slate-900 shadow-xl">
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 id="tp-title" className="text-lg font-semibold">Take payment</h2>
            <p className="text-sm text-slate-600">{guestName}{roomNumber ? ` · Room ${roomNumber}` : ''} · room due {money(roomDue)}</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="min-h-[44px] min-w-[44px] -mr-2 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100">
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-5 px-5 py-5">
          <label className="block">
            <span className="text-sm font-medium text-slate-700">Amount received (Rs)</span>
            <input ref={amountRef} type="number" inputMode="decimal" min="0.01" step="0.01" max={roomDue}
              value={amount} onChange={(e) => setAmount(e.target.value)}
              className="mt-1 block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 text-base tabular-nums focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/30" />
            {value > roomDue + 0.001 && <span className="mt-1 block text-sm text-red-600">More than the room owes ({money(roomDue)}).</span>}
            {value > 0 && value < roomDue && <span className="mt-1 block text-sm text-slate-600">{money(roomDue - value)} will still be due.</span>}
          </label>

          <fieldset>
            <legend className="text-sm font-medium text-slate-700">Paid by</legend>
            <div className="mt-2 grid grid-cols-2 sm:grid-cols-3 gap-2">
              {METHODS.map(({ value: v, label, icon: Icon }) => (
                <label key={v} className={`flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm font-medium ${method === v ? 'border-teal-600 bg-teal-50 text-teal-800' : 'border-slate-300 text-slate-700 hover:bg-slate-50'}`}>
                  <input type="radio" name="tp-method" value={v} checked={method === v} onChange={() => setMethod(v)} className="sr-only" />
                  <Icon size={16} aria-hidden="true" /> {label}
                </label>
              ))}
            </div>
          </fieldset>

          {method !== 'cash' && (
            <label className="block">
              <span className="text-sm font-medium text-slate-700">Reference <span className="font-normal text-slate-500">(optional)</span></span>
              <input type="text" maxLength={100} value={reference} onChange={(e) => setReference(e.target.value)}
                placeholder={method === 'card' ? 'Last 4 digits or slip number' : 'Transaction ID'}
                className="mt-1 block w-full min-h-[44px] rounded-lg border border-slate-300 px-3 text-base focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/30" />
            </label>
          )}

          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <p className="text-xs text-slate-500">The guest gets a receipt notice in their app. Room service is paid on its own bill in Restaurant Bills → Rooms.</p>
        </div>

        <div className="flex gap-3 border-t border-slate-200 px-5 py-4">
          <button type="button" onClick={onClose} disabled={busy} className={`${BTN} flex-1 border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}>Cancel</button>
          <button type="submit" disabled={invalid || busy} className={`${BTN} flex-1 bg-teal-700 text-white hover:bg-teal-800`}>
            {busy ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Banknote size={16} aria-hidden="true" />}
            {busy ? 'Recording…' : `Record ${value > 0 ? money(value) : 'payment'}`}
          </button>
        </div>
      </form>
    </div>
  );
}

TakePaymentDialog.propTypes = {
  bookingId: PropTypes.string.isRequired,
  guestName: PropTypes.string,
  roomNumber: PropTypes.string,
  roomDue: PropTypes.number.isRequired,
  onClose: PropTypes.func.isRequired,
  onPaid: PropTypes.func,
};

/** "Take payment" button that opens the dialog. */
export default function TakePaymentButton({ bookingId, guestName, roomNumber, roomDue, onPaid, disabled = false, className = '' }) {
  const [open, setOpen] = useState(false);
  if (!(roomDue > 0)) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} disabled={disabled || !bookingId}
        className={`${BTN} bg-teal-700 text-white hover:bg-teal-800 ${className}`}>
        <Banknote size={16} aria-hidden="true" /> Take payment
      </button>
      {open && <TakePaymentDialog bookingId={bookingId} guestName={guestName} roomNumber={roomNumber} roomDue={roomDue} onClose={() => setOpen(false)} onPaid={onPaid} />}
    </>
  );
}

TakePaymentButton.propTypes = {
  bookingId: PropTypes.string,
  guestName: PropTypes.string,
  roomNumber: PropTypes.string,
  roomDue: PropTypes.number,
  onPaid: PropTypes.func,
  disabled: PropTypes.bool,
  className: PropTypes.string,
};
