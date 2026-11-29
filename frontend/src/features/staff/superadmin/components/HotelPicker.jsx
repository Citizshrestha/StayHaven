import { useEffect, useId, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { getAdminHotels } from '../../../../core/api/services/hotel.service';

/**
 * Type a hotel name, pick it from the list. Used by the Finance forms
 * (hotel rates, payouts). `value` is { id, name } or null.
 */
const HotelPicker = ({ value, onChange, label = 'Hotel', disabled = false, required = false }) => {
  const id = useId();
  const [text, setText] = useState(value?.name || '');
  const [open, setOpen] = useState(false);
  const [hotels, setHotels] = useState([]);
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const box = useRef(null);

  useEffect(() => { setText(value?.name || ''); }, [value?.id, value?.name]);

  useEffect(() => {
    if (!open) return undefined;
    const ticket = ++request.current;
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await getAdminHotels({ search: text.trim(), limit: 8, sort: 'name', status: 'approved' });
        if (ticket === request.current) setHotels(res?.data || res?.hotels || []);
      } catch {
        if (ticket === request.current) setHotels([]);
      } finally {
        if (ticket === request.current) setLoading(false);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [text, open]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const pick = (hotel) => {
    onChange({ id: hotel._id, name: hotel.name });
    setText(hotel.name);
    setOpen(false);
  };

  return (
    <div className="fin-picker" ref={box}>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        value={text}
        disabled={disabled}
        required={required}
        autoComplete="off"
        placeholder="Type to find a hotel"
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-list`}
        onFocus={() => setOpen(true)}
        onChange={(e) => { setText(e.target.value); setOpen(true); if (value) onChange(null); }}
        onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false); }}
      />
      {open && (
        <ul className="fin-picker-list" id={`${id}-list`} role="listbox">
          {loading && !hotels.length && <li className="fin-picker-note">Searching…</li>}
          {!loading && !hotels.length && <li className="fin-picker-note">No approved hotel matches.</li>}
          {hotels.map((h) => (
            <li key={h._id} role="option" aria-selected={value?.id === h._id}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(h)}>
                <strong>{h.name}</strong>
                <span>{[h.location?.city, h.location?.country].filter(Boolean).join(', ')}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

HotelPicker.propTypes = {
  value: PropTypes.shape({ id: PropTypes.string, name: PropTypes.string }),
  onChange: PropTypes.func.isRequired,
  label: PropTypes.string,
  disabled: PropTypes.bool,
  required: PropTypes.bool,
};

export default HotelPicker;
