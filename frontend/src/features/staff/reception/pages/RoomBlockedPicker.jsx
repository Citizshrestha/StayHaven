import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import { BedDouble, LogIn } from 'lucide-react';

// Shown when the booked room can't take the arriving guest: another guest is
// still checked in to it, or it isn't clean yet. Says why, then lets the desk
// check the guest in to a room that's free for the whole stay. The guest keeps
// the price they booked.

export default function RoomBlockedPicker({ problem, busy, onPick }) {
  const rooms = Array.isArray(problem?.alternatives) ? problem.alternatives : [];
  const [chosen, setChosen] = useState(rooms[0]?._id || '');
  useEffect(() => { setChosen(rooms[0]?._id || ''); }, [problem]); // eslint-disable-line react-hooks/exhaustive-deps
  const pick = rooms.find((r) => r._id === chosen);

  return (
    <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50/70 dark:bg-amber-950/20 dark:border-amber-900 p-3 space-y-3">
      <p className="text-sm text-amber-900 dark:text-amber-100">{problem.message}</p>
      {problem.occupant && (
        <p className="text-xs text-amber-800/80 dark:text-amber-200/80">
          {problem.occupant.ref ? `Their booking: ${problem.occupant.ref}. ` : ''}Check them out from Check-In / Out once they leave.
        </p>
      )}
      {rooms.length > 0 ? (
        <fieldset className="space-y-2">
          <legend className="text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">Rooms free for this whole stay</legend>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-48 overflow-y-auto">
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
          <button type="button" disabled={busy || !pick} onClick={() => pick && onPick(pick._id, pick.roomNumber)}
            className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white disabled:opacity-60">
            <LogIn size={16} />{busy ? 'Checking in…' : `Check in to Room ${pick?.roomNumber || ''}`}
          </button>
          <p className="text-[11px] text-slate-500">The guest keeps the price they booked.</p>
        </fieldset>
      ) : (
        <p className="text-xs text-amber-800 dark:text-amber-200">No other room is free for this whole stay. Check out the guest in the room first, or change this booking&apos;s dates.</p>
      )}
    </div>
  );
}

RoomBlockedPicker.propTypes = {
  problem: PropTypes.shape({
    message: PropTypes.string,
    code: PropTypes.string,
    occupant: PropTypes.object,
    alternatives: PropTypes.array,
  }).isRequired,
  busy: PropTypes.bool,
  onPick: PropTypes.func.isRequired,
};
