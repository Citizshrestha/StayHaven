import React, { useCallback, useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { toast } from 'react-toastify';
import { CalendarDays, Ban, LogIn, LogOut, Repeat, UserX, X, Phone, Mail, Info } from 'lucide-react';
import axiosClient from '../../../../core/api/client';
import * as receptionApi from '../../../../core/api/services/reception.service';
import { bookingRef } from '../../../../core/utils/bookingRef';
import RoomBlockedPicker from './RoomBlockedPicker';
import CheckInRoomSelect from './CheckInRoomSelect';
import BookingPayments from './BookingPayments';
import RegistrationCheck from '../registration/RegistrationCheck';

// One reservation, with what reception can do to it right now:
//  Pending / Confirmed → check in (from the check-in day), change dates or
//    guests, mark no-show (from the check-in day), cancel with a reason
//  Checked in → check out, change room (opened by the parent's existing pop-ups)
//  Checked out / Cancelled / No-show → read only
const money = (n) => `Rs ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const dayKey = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
const errMsg = (e, fallback) => e?.response?.data?.message || e?.message || fallback;
const PAY = { paid: 'Paid', partial: 'Part paid', pending: 'Not paid', unpaid: 'Not paid', refunded: 'Refunded', failed: 'Payment failed' };

const Field = ({ label, children }) => (
  <div className="min-w-0">
    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</p>
    <div className="mt-0.5 text-sm font-medium text-(--text-primary,#1e293b) break-words">{children}</div>
  </div>
);
Field.propTypes = { label: PropTypes.string.isRequired, children: PropTypes.node };

export default function ReservationDetail({ booking, onClose, onChanged, onCheckOut, onChangeRoom }) {
  const [mode, setMode] = useState('view'); // view | dates | cancel | noshow
  const [busy, setBusy] = useState(false);
  const [dates, setDates] = useState({ checkIn: dayKey(booking.checkIn), checkOut: dayKey(booking.checkOut), guests: booking.guests?.adults || 1 });
  const [reason, setReason] = useState('');
  const [byHotel, setByHotel] = useState(false);
  const [error, setError] = useState('');
  const [roomProblem, setRoomProblem] = useState(null); // booked room can't take the guest
  const [chosenRoom, setChosenRoom] = useState({ id: '', number: '' }); // '' = the booked room
  const nestedOpen = useRef(false); // a check-out window opened from the room panel, or the guest register
  // Everyone staying must be registered with photo ID before check-in.
  const [regOpen, setRegOpenState] = useState(false);
  const [regState, setRegState] = useState({ loaded: false, complete: false, overrideReason: '' });
  const [regProblem, setRegProblem] = useState(null);
  const setRegOpen = useCallback((open) => { nestedOpen.current = open; setRegOpenState(open); }, []);
  const closeRef = useRef(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape' && !busy && !nestedOpen.current) onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const status = String(booking.status || '').replace(' ', '-'); // "Checked In" → "Checked-In"
  const upcoming = ['Pending', 'Confirmed'].includes(status);
  const today = dayKey(new Date());
  const arrivalDue = upcoming && dayKey(booking.checkIn) <= today;
  const paid = Number(booking.paidAmount || 0) > 0;
  const registrationPending = arrivalDue && regState.loaded && !regState.complete && !regState.overrideReason;

  const run = async (fn, ok) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const msg = await fn();
      toast.success(msg || ok);
      onChanged();
      onClose();
    } catch (e) {
      setError(errMsg(e, 'That did not work. Please try again.'));
    } finally {
      setBusy(false);
    }
  };

  // Check-in. If the booked room is still taken (or not clean), the reply
  // says why and lists free rooms; the desk can pick one and try again.
  // `extra`: { roomId } to use another room, { endPreviousStay } to close
  // the same guest's earlier stay in this room first.
  const setNestedOpen = useCallback((open) => { nestedOpen.current = open; }, []);
  const checkIn = async (extra = {}, { roomNumber } = {}) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await receptionApi.performCheckIn(booking._id, regState.overrideReason ? { ...extra, registrationOverride: { reason: regState.overrideReason } } : extra);
      toast.success(res?.movedFrom
        ? `${booking.guest.name} checked in to room ${roomNumber || res?.data?.room?.roomNumber} (moved from room ${res.movedFrom})`
        : res?.endedPreviousStay
          ? `Earlier stay ${res.endedPreviousStay} ended. ${booking.guest.name} checked in to room ${booking.room.number}`
          : `${booking.guest.name} checked in to room ${booking.room.number}`);
      onChanged();
      onClose();
    } catch (e) {
      const data = e?.response?.data;
      if (data?.code === 'REGISTRATION_INCOMPLETE') { setRegProblem(data); setRegOpen(true); }
      else if (String(data?.code || '').startsWith('ROOM_')) setRoomProblem(data);
      else setError(errMsg(e, 'That did not work. Please try again.'));
    } finally {
      setBusy(false);
    }
  };
  const saveDates = () => {
    if (!dates.checkIn || !dates.checkOut || dates.checkOut <= dates.checkIn) { setError('Check-out must be after check-in'); return; }
    const n = Number(dates.guests);
    if (!Number.isInteger(n) || n < 1 || n > 10) { setError('Guests must be a whole number from 1 to 10'); return; }
    const body = { numGuests: n };
    if (dates.checkIn !== dayKey(booking.checkIn) || dates.checkOut !== dayKey(booking.checkOut)) Object.assign(body, { checkIn: dates.checkIn, checkOut: dates.checkOut });
    run(async () => {
      const { data } = await axiosClient.patch(`/api/v1/bookings/${booking._id}/modify`, body);
      return `Booking updated. New total ${money(data.booking?.totalAmount)}`;
    });
  };
  const cancel = () => {
    if (reason.trim().length < 3) { setError('Give a reason (at least 3 characters)'); return; }
    run(async () => {
      const { data } = await axiosClient.post(`/api/v1/bookings/${booking._id}/cancel`, { reason: reason.trim(), byHotel });
      const r = data.refund;
      if (!(r?.amount > 0)) return 'Booking cancelled. Nothing to refund.';
      // The guest paid the hotel directly, so the hotel sends it back (Billing → Refunds to send back).
      if (r.recorded) return `Booking cancelled. Send the guest ${money(r.amount)} back, then mark it in Billing.`;
      return `Booking cancelled. Settle the ${money(r.amount)} refund with the guest.`;
    });
  };
  const noShow = () => run(async () => {
    const res = await receptionApi.bulkUpdateBookingStatus({ bookingIds: [booking._id], newStatus: 'No-Show', reason: reason.trim() || 'Guest did not arrive' });
    const failed = res?.data?.failed?.[0] || res?.failed?.[0];
    if (failed) throw new Error(failed.reason);
    return `${booking.guest.name} marked as a no-show`;
  });

  return (
    <div className="fixed inset-0 z-[999] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm sm:p-5"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="rd-title"
        className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-(--bg-card,#fff) shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 px-5 py-4 border-b border-(--border-primary,#e2e8f0) bg-(--bg-card,#fff)">
          <div className="min-w-0">
            <h3 id="rd-title" className="text-base font-bold text-(--text-primary,#1e293b) truncate">{booking.guest.name}</h3>
            <p className="text-xs text-slate-500" title={booking.id}>{bookingRef(booking.id)} · {booking.status}</p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} disabled={busy} aria-label="Close"
            className="w-10 h-10 shrink-0 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"><X size={20} /></button>
        </div>

        <div className="px-5 py-4 space-y-4">
          <div className="grid grid-cols-2 gap-x-4 gap-y-3">
            <Field label="Room">{booking.room.type || 'Room'} · {booking.room.number || '—'}</Field>
            <Field label="Guests">{booking.guests?.adults || 1} adult{(booking.guests?.adults || 1) === 1 ? '' : 's'}{booking.guests?.children ? `, ${booking.guests.children} child${booking.guests.children === 1 ? '' : 'ren'}` : ''}</Field>
            <Field label="Check in">{fmt(booking.checkIn)}</Field>
            <Field label="Check out">{fmt(booking.checkOut)}</Field>
            <Field label="Total">{money(booking.totalAmount)} · {booking.nights} night{booking.nights === 1 ? '' : 's'}</Field>
            <Field label="Payment">{PAY[booking.paymentStatus] || booking.paymentStatus || '—'}{booking.paymentStatus === 'partial' ? ` (${money(booking.paidAmount)})` : ''}</Field>
            <Field label="Booked">{fmt(booking.createdAt)} · {booking.source}</Field>
            <Field label="Contact">
              {booking.phone ? <a className="inline-flex items-center gap-1 text-indigo-600" href={`tel:${booking.phone}`}><Phone size={13} />{booking.phone}</a> : null}
              {booking.guest.email ? <a className="flex items-center gap-1 text-indigo-600 truncate" href={`mailto:${booking.guest.email}`}><Mail size={13} /><span className="truncate">{booking.guest.email}</span></a> : null}
              {!booking.phone && !booking.guest.email && '—'}
            </Field>
          </div>
          {booking.specialRequests && <Field label="Requests"><span className="whitespace-pre-line font-normal">{booking.specialRequests}</span></Field>}
          {booking.cancellationReason && ['Cancelled', 'No-Show'].includes(status) && (
            <p className="rounded-lg bg-slate-100 dark:bg-slate-800 px-3 py-2 text-sm text-slate-700 dark:text-slate-200">
              <strong>{status === 'No-Show' ? 'No-show' : 'Cancelled'}{booking.cancelledAt ? ` on ${fmt(booking.cancelledAt)}` : ''}:</strong> {booking.cancellationReason}
            </p>
          )}

          {mode === 'dates' && (
            <div className="rounded-xl border border-(--border-primary,#e2e8f0) p-3 space-y-3">
              <p className="text-sm font-semibold">Change dates or guests</p>
              <div className="grid grid-cols-2 gap-3">
                <label className="text-xs font-medium text-slate-500">Check in
                  <input type="date" value={dates.checkIn} min={today} onChange={(e) => setDates((d) => ({ ...d, checkIn: e.target.value }))} className="mt-1 w-full min-h-[44px] rounded-lg border border-slate-300 px-2 text-sm text-slate-900" />
                </label>
                <label className="text-xs font-medium text-slate-500">Check out
                  <input type="date" value={dates.checkOut} min={dates.checkIn || today} onChange={(e) => setDates((d) => ({ ...d, checkOut: e.target.value }))} className="mt-1 w-full min-h-[44px] rounded-lg border border-slate-300 px-2 text-sm text-slate-900" />
                </label>
                <label className="text-xs font-medium text-slate-500">Adults
                  <input type="number" min="1" max="10" value={dates.guests} onChange={(e) => setDates((d) => ({ ...d, guests: e.target.value }))} className="mt-1 w-full min-h-[44px] rounded-lg border border-slate-300 px-2 text-sm text-slate-900" />
                </label>
              </div>
              <p className="text-xs text-slate-500">The room is checked for the new dates and the price is recalculated per night.</p>
            </div>
          )}
          {(mode === 'cancel' || mode === 'noshow') && (
            <div className="rounded-xl border border-red-200 bg-red-50/60 dark:bg-red-950/20 p-3 space-y-3">
              <p className="text-sm font-semibold text-red-700 dark:text-red-300">{mode === 'cancel' ? 'Cancel this booking?' : 'Mark as a no-show?'}</p>
              <label className="block text-xs font-medium text-slate-600">{mode === 'cancel' ? 'Reason (sent to the guest)' : 'Note (optional)'}
                <textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)}
                  placeholder={mode === 'cancel' ? 'e.g. Guest called to cancel' : 'e.g. No answer by phone'}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900" />
              </label>
              {mode === 'cancel' && paid && (
                <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                  <input type="checkbox" checked={byHotel} onChange={(e) => setByHotel(e.target.checked)} className="mt-1" />
                  <span>The hotel is cancelling (e.g. room unavailable): give a full refund</span>
                </label>
              )}
              {mode === 'cancel' && (
                <p className="text-xs text-slate-500 flex gap-1.5"><Info size={14} className="shrink-0 mt-px" />
                  {paid ? `Refund follows this booking's rule unless the hotel is cancelling${booking.refundText ? `: ${booking.refundText}` : '.'} If the guest paid the hotel, the hotel sends it back.` : 'Nothing was paid, so there is no refund.'}</p>
              )}
            </div>
          )}
          {mode === 'view' && <BookingPayments bookingId={String(booking._id)} onChanged={onChanged} />}
          {mode === 'view' && (upcoming || status === 'Checked-In') && (
            <RegistrationCheck bookingId={String(booking._id)} open={regOpen} onOpenChange={setRegOpen} onState={setRegState} problem={regProblem} allowOverride={arrivalDue} />
          )}
          {mode === 'view' && arrivalDue && !roomProblem && (
            <CheckInRoomSelect bookingId={String(booking._id)} value={chosenRoom.id} disabled={busy}
              onChange={(id, r) => setChosenRoom({ id, number: r?.roomNumber || '' })} />
          )}
          {mode === 'view' && roomProblem && <RoomBlockedPicker problem={roomProblem} busy={busy} onCheckIn={checkIn} onNestedOpen={setNestedOpen} />}
          {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
        </div>

        <div className="sticky bottom-0 flex flex-wrap gap-2 px-5 py-4 border-t border-(--border-primary,#e2e8f0) bg-(--bg-card,#fff)">
          {mode === 'view' && upcoming && (
            <>
              {arrivalDue && (roomProblem
                ? <button type="button" disabled={busy} onClick={() => checkIn()} className="flex-1 min-w-[8rem] min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-300 px-4 text-sm font-semibold text-emerald-700 disabled:opacity-60"><LogIn size={16} />Try room {booking.room.number} again</button>
                : <button type="button" disabled={busy} onClick={() => (registrationPending ? setRegOpen(true) : checkIn(chosenRoom.id ? { roomId: chosenRoom.id } : {}, { roomNumber: chosenRoom.number }))} className="flex-1 min-w-[8rem] min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white disabled:opacity-60"><LogIn size={16} />{registrationPending ? 'Register guests first' : chosenRoom.id ? `Check in to Room ${chosenRoom.number}` : 'Check in'}</button>)}
              <button type="button" disabled={busy} onClick={() => { setMode('dates'); setError(''); }} className="flex-1 min-w-[8rem] min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700 dark:text-slate-200"><CalendarDays size={16} />Change dates</button>
              {arrivalDue && <button type="button" disabled={busy} onClick={() => { setMode('noshow'); setReason(''); setError(''); }} className="flex-1 min-w-[8rem] min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700 dark:text-slate-200"><UserX size={16} />No-show</button>}
              <button type="button" disabled={busy} onClick={() => { setMode('cancel'); setReason(''); setError(''); }} className="flex-1 min-w-[8rem] min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-200 px-4 text-sm font-semibold text-red-600"><Ban size={16} />Cancel booking</button>
            </>
          )}
          {mode === 'view' && status === 'Checked-In' && (
            <>
              <button type="button" onClick={() => onCheckOut(booking)} className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white"><LogOut size={16} />Check out</button>
              <button type="button" onClick={() => onChangeRoom(booking)} className="flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700 dark:text-slate-200"><Repeat size={16} />Change room</button>
            </>
          )}
          {mode === 'view' && !upcoming && status !== 'Checked-In' && (
            <button type="button" onClick={onClose} className="flex-1 min-h-[44px] rounded-lg bg-indigo-600 px-4 text-sm font-semibold text-white">Close</button>
          )}
          {mode !== 'view' && (
            <>
              <button type="button" disabled={busy} onClick={() => { setMode('view'); setError(''); }} className="flex-1 min-h-[44px] rounded-lg border border-slate-300 px-4 text-sm font-semibold text-slate-700 dark:text-slate-200">Back</button>
              <button type="button" disabled={busy}
                onClick={mode === 'dates' ? saveDates : mode === 'cancel' ? cancel : noShow}
                className={`flex-1 min-h-[44px] rounded-lg px-4 text-sm font-semibold text-white disabled:opacity-60 ${mode === 'dates' ? 'bg-indigo-600' : 'bg-red-600'}`}>
                {busy ? 'Working…' : mode === 'dates' ? 'Save changes' : mode === 'cancel' ? 'Cancel booking' : 'Mark no-show'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

ReservationDetail.propTypes = {
  booking: PropTypes.object.isRequired,
  onClose: PropTypes.func.isRequired,
  onChanged: PropTypes.func.isRequired,
  onCheckOut: PropTypes.func.isRequired,
  onChangeRoom: PropTypes.func.isRequired,
};
