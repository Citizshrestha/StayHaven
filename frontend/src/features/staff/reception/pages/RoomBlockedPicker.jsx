import React, { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { toast } from 'react-toastify';
import { BedDouble, LogIn, LogOut, Repeat, Sparkles, ChevronDown } from 'lucide-react';
import * as receptionApi from '../../../../core/api/services/reception.service';
import { useTheme } from '../../../../core/hooks/useTheme';
import TakePaymentButton from '../components/TakePayment';
import { ExpressCheckOutModalWrapped } from './ActionModals';

// Shown when the booked room can't take the arriving guest yet. It says why
// and offers the one step that fixes it, then the check-in carries on:
//  - the same guest is still in from an earlier stay → end that stay and
//    check in (they stay on in the room; nothing goes to cleaning)
//  - someone else is still in the room → check them out (payment included)
//  - the room is waiting to be cleaned → "it's clean, check in"
//  - or check the guest in to another room that's free for the whole stay,
//    at the price they booked.
const money = (n) => `Rs ${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const day = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const BTN = 'w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg px-4 text-sm font-semibold disabled:opacity-60';

function OtherRooms({ rooms, busy, onPick, collapsed }) {
  const [open, setOpen] = useState(!collapsed);
  const [chosen, setChosen] = useState(rooms[0]?._id || '');
  useEffect(() => { setChosen(rooms[0]?._id || ''); }, [rooms]);
  const pick = rooms.find((r) => r._id === chosen);

  if (!rooms.length) {
    return <p className="text-xs text-slate-600 dark:text-slate-300">No other room is free for this whole stay.</p>;
  }
  return (
    <div className="space-y-2">
      {collapsed && (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open}
          className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 dark:text-slate-300 min-h-[32px]">
          <ChevronDown size={14} className={`transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
          Or check in to another room ({rooms.length} free)
        </button>
      )}
      {open && (
        <fieldset className="space-y-2">
          {!collapsed && <legend className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Or check in to another room, free for the whole stay</legend>}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-44 overflow-y-auto">
            {rooms.map((r) => (
              <label key={r._id}
                className={`flex items-center gap-2 min-h-[44px] rounded-lg border px-2.5 py-1.5 text-sm cursor-pointer ${chosen === r._id ? 'border-indigo-500 bg-white dark:bg-slate-900 ring-2 ring-indigo-200' : 'border-slate-200 bg-white/70 dark:bg-slate-900/60'}`}>
                <input type="radio" name="alt-room" value={r._id} checked={chosen === r._id} onChange={() => setChosen(r._id)} className="sr-only" />
                <BedDouble size={15} className="shrink-0 text-slate-400" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block font-semibold text-slate-800 dark:text-slate-100">Room {r.roomNumber}</span>
                  <span className="block text-[11px] text-slate-500 truncate">{r.type || 'Room'}</span>
                </span>
              </label>
            ))}
          </div>
          <button type="button" disabled={busy || !pick} onClick={() => pick && onPick(pick)}
            className={`${BTN} border border-slate-300 bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100`}>
            <LogIn size={16} aria-hidden="true" />Check in to Room {pick?.roomNumber || ''}
          </button>
          <p className="text-[11px] text-slate-500">The guest keeps the price they booked.</p>
        </fieldset>
      )}
    </div>
  );
}
OtherRooms.propTypes = { rooms: PropTypes.array.isRequired, busy: PropTypes.bool, onPick: PropTypes.func.isRequired, collapsed: PropTypes.bool };

export default function RoomBlockedPicker({ problem, busy, onCheckIn, onNestedOpen }) {
  const { isDark } = useTheme();
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const checkedOut = useRef(false); // set by the check-out window just before it closes
  const [working, setWorking] = useState(false);
  const rooms = Array.isArray(problem?.alternatives) ? problem.alternatives : [];
  const occ = problem?.occupant || null;
  const room = problem?.room || null;
  const roomLabel = room?.roomNumber ? `Room ${room.roomNumber}` : 'The room';
  const owed = occ?.balance || (problem?.data && typeof problem.data.total === 'number' ? problem.data : null);
  const stillOwes = Number(owed?.total || 0) > 0;
  const cooking = Number(owed?.kitchenOrders || 0) > 0;
  const disabled = busy || working;

  useEffect(() => { onNestedOpen?.(checkoutOpen); }, [checkoutOpen, onNestedOpen]);

  const pickRoom = (r) => onCheckIn({ roomId: r._id }, { roomNumber: r.roomNumber });

  // After the room is cleaned (or the earlier guest leaves), try again.
  const markCleanAndCheckIn = async () => {
    if (!room?._id || disabled) return;
    setWorking(true);
    try {
      await receptionApi.updateRoomStatus(room._id, 'available');
      await onCheckIn({});
    } catch (e) {
      toast.error(e?.response?.data?.message || `Couldn't mark ${roomLabel} clean.`);
    } finally {
      setWorking(false);
    }
  };

  const stayLine = occ && (
    <p className="text-xs text-slate-600 dark:text-slate-300">
      {occ.ref ? <>Booking <span className="font-medium">{occ.ref}</span> · </> : null}
      {occ.checkIn ? `${day(occ.checkIn)} – ` : ''}{day(occ.checkOut)}
      {occ.daysOverdue > 0 ? ` · ${plural(occ.daysOverdue, 'day')} past check-out` : ''}
    </p>
  );
  const owedLine = stillOwes && (
    <p className="text-xs text-amber-900 dark:text-amber-100">
      That stay still owes <strong>{money(owed.total)}</strong>
      {owed.room > 0 && owed.roomService > 0 ? ` (room ${money(owed.room)}, room service ${money(owed.roomService)})` : owed.roomService > 0 ? ' for room service' : ''}.
      {owed.roomService > 0 ? ' Room service is settled in Restaurant Bills.' : ''}
    </p>
  );
  const cookingLine = cooking && (
    <p className="text-xs text-amber-900 dark:text-amber-100">{plural(owed.kitchenOrders, 'room-service order')} for that stay {owed.kitchenOrders === 1 ? 'is' : 'are'} still being prepared. Deliver or cancel {owed.kitchenOrders === 1 ? 'it' : 'them'} first.</p>
  );

  let body;
  if (problem.code === 'ROOM_OCCUPIED' && occ?.sameGuest) {
    // Same person, new booking: carry on in the room.
    body = (
      <>
        <p className="text-sm font-medium text-amber-950 dark:text-amber-50">{problem.message}</p>
        {stayLine}
        {occ.daysOverdue > 0 && <p className="text-[11px] text-slate-500">Nights after that stay&apos;s check-out date aren&apos;t added to its bill automatically.</p>}
        {owedLine}
        {cookingLine}
        {stillOwes && owed.room > 0 && (
          <TakePaymentButton bookingId={occ.bookingId} guestName={occ.name} roomNumber={room?.roomNumber ? String(room.roomNumber) : undefined}
            roomDue={Number(owed.room) || 0} disabled={disabled} className="w-full justify-center" onPaid={() => onCheckIn({})} />
        )}
        <button type="button" disabled={disabled || stillOwes || cooking} onClick={() => onCheckIn({ endPreviousStay: occ.bookingId })}
          className={`${BTN} bg-emerald-600 text-white`}>
          <Repeat size={16} aria-hidden="true" />{disabled ? 'Working…' : 'End earlier stay and check in'}
        </button>
        <p className="text-[11px] text-slate-500">{occ.name} stays in {roomLabel}. The earlier stay is closed with its bill; the room isn&apos;t sent for cleaning.</p>
        <OtherRooms rooms={rooms} busy={disabled} onPick={pickRoom} collapsed />
      </>
    );
  } else if (problem.code === 'ROOM_PREVIOUS_STAY_BALANCE') {
    body = (
      <>
        <p className="text-sm font-medium text-amber-950 dark:text-amber-50">{problem.message}</p>
        {stayLine}
        {occ?.bookingId && Number(owed?.room) > 0 && (
          <TakePaymentButton bookingId={occ.bookingId} guestName={occ.name} roomNumber={room?.roomNumber ? String(room.roomNumber) : undefined}
            roomDue={Number(owed.room) || 0} disabled={disabled} className="w-full justify-center" onPaid={() => onCheckIn({})} />
        )}
        <OtherRooms rooms={rooms} busy={disabled} onPick={pickRoom} collapsed />
      </>
    );
  } else if (problem.code === 'ROOM_OCCUPIED' && occ) {
    // Someone else is still in the room.
    body = (
      <>
        <p className="text-sm font-medium text-amber-950 dark:text-amber-50">{problem.message}</p>
        {stayLine}
        {stillOwes && <p className="text-xs text-amber-900 dark:text-amber-100">{occ.name} still owes <strong>{money(owed.total)}</strong>. You can take it in the check-out window.</p>}
        <button type="button" disabled={disabled} onClick={() => { checkedOut.current = false; setCheckoutOpen(true); }}
          className={`${BTN} bg-indigo-600 text-white`}>
          <LogOut size={16} aria-hidden="true" />Check out {occ.name}
        </button>
        <OtherRooms rooms={rooms} busy={disabled} onPick={pickRoom} />
      </>
    );
  } else if (problem.code === 'ROOM_NOT_READY' && room?.status === 'cleaning') {
    body = (
      <>
        <p className="text-sm font-medium text-amber-950 dark:text-amber-50">{roomLabel} is waiting to be cleaned after the last guest.</p>
        <button type="button" disabled={disabled} onClick={markCleanAndCheckIn} className={`${BTN} bg-emerald-600 text-white`}>
          <Sparkles size={16} aria-hidden="true" />{working ? 'Working…' : `${roomLabel} is clean, check in`}
        </button>
        <OtherRooms rooms={rooms} busy={disabled} onPick={pickRoom} />
      </>
    );
  } else {
    body = (
      <>
        <p className="text-sm font-medium text-amber-950 dark:text-amber-50">{problem.message}</p>
        {problem.code === 'ROOM_PREVIOUS_STAY_CHANGED' && (
          <button type="button" disabled={disabled} onClick={() => onCheckIn({})} className={`${BTN} border border-slate-300 bg-white text-slate-800`}>Try again</button>
        )}
        <OtherRooms rooms={rooms} busy={disabled} onPick={pickRoom} />
      </>
    );
  }

  return (
    <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50/70 dark:bg-amber-950/20 dark:border-amber-900 p-3 space-y-3">
      {body}
      {occ?.bookingId && (
        <ExpressCheckOutModalWrapped
          isOpen={checkoutOpen}
          activeBookingId={occ.bookingId}
          isDark={isDark}
          onCheckedOut={() => { checkedOut.current = true; }}
          onClose={() => {
            setCheckoutOpen(false);
            // They've left: try this check-in again (the room may now need cleaning).
            if (checkedOut.current) { checkedOut.current = false; onCheckIn({}); }
          }}
        />
      )}
    </div>
  );
}

RoomBlockedPicker.propTypes = {
  problem: PropTypes.shape({
    message: PropTypes.string,
    code: PropTypes.string,
    room: PropTypes.object,
    occupant: PropTypes.object,
    data: PropTypes.object,
    alternatives: PropTypes.array,
  }).isRequired,
  busy: PropTypes.bool,
  onCheckIn: PropTypes.func.isRequired,
  onNestedOpen: PropTypes.func,
};
