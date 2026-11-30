import React, { useEffect, useState } from 'react';
import PropTypes from 'prop-types';
import * as receptionApi from '../../../../core/api/services/reception.service';

// "Check in to" room choice: the booked room first, then every room that's
// ready, empty and free for the whole stay. The guest keeps the price they
// booked whichever room they get. `value` is '' for the booked room.
export default function CheckInRoomSelect({ bookingId, value, onChange, disabled = false, onLoaded }) {
  const [state, setState] = useState({ loading: true, booked: null, rooms: [], error: '' });

  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: '' }));
    receptionApi.getCheckInRooms(bookingId)
      .then((res) => {
        if (!alive) return;
        const data = res?.data || {};
        setState({ loading: false, booked: data.booked || null, rooms: data.rooms || [], error: '' });
        onLoaded?.(data);
      })
      .catch(() => { if (alive) setState({ loading: false, booked: null, rooms: [], error: "Couldn't load rooms" }); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingId]);

  const { loading, booked, rooms, error } = state;
  const id = `checkin-room-${bookingId}`;
  const chosen = rooms.find((r) => r._id === value);
  const hint = value && chosen
    ? 'The guest keeps the price they booked.'
    : booked && !booked.ready ? (booked.note || 'The booked room is not ready.') : '';

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-[11px] font-semibold uppercase tracking-wide text-slate-400">Check in to</label>
      <select id={id} value={value} disabled={disabled || loading} onChange={(e) => onChange(e.target.value, rooms.find((r) => r._id === e.target.value) || null)}
        className="w-full min-h-[44px] rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:bg-slate-900 dark:text-slate-100 dark:border-slate-600">
        {loading && <option value="">Loading rooms…</option>}
        {!loading && (
          <option value="">
            {booked ? `Room ${booked.roomNumber}${booked.type ? ` · ${booked.type}` : ''} (booked)${booked.ready ? '' : ' · not ready'}` : 'Booked room'}
          </option>
        )}
        {!loading && rooms.length > 0 && (
          <optgroup label="Other rooms free for this stay">
            {rooms.map((r) => (
              <option key={r._id} value={r._id}>Room {r.roomNumber}{r.type ? ` · ${r.type}` : ''}</option>
            ))}
          </optgroup>
        )}
      </select>
      {error && <p className="text-xs text-red-600">{error}</p>}
      {!error && hint && <p className={`text-xs ${value ? 'text-slate-500' : 'text-amber-700 dark:text-amber-300'}`}>{hint}</p>}
    </div>
  );
}

CheckInRoomSelect.propTypes = {
  bookingId: PropTypes.string.isRequired,
  value: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  disabled: PropTypes.bool,
  onLoaded: PropTypes.func,
};
