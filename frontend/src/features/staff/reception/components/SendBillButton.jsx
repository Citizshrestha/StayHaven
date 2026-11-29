import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { toast } from 'react-toastify';
import { Loader2, Mail, Receipt, Smartphone, ChevronDown } from 'lucide-react';
import { sendBookingBill } from '../../../../core/api/services/reception.service';
import './SendBillButton.css';

const OPTIONS = [
  { channels: ['app'], label: 'To guest app', hint: 'Bell + Billing, they can pay there', icon: Smartphone },
  { channels: ['email'], label: 'By email', icon: Mail },
  { channels: ['app', 'email'], label: 'App and email', icon: Receipt },
];

/**
 * "Send bill": sends the guest the stay's bill (room + room service due).
 * The main button sends it to the guest app; the arrow offers email too.
 */
const SendBillButton = ({ bookingId, disabled = false, onSent, className = '' }) => {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);

  const send = async (channels) => {
    setOpen(false);
    if (!bookingId || sending) return;
    setSending(true);
    try {
      const res = await sendBookingBill(bookingId, channels);
      toast.success(res?.message || 'Bill sent.');
      onSent?.(res?.data);
    } catch (err) {
      toast.error(err.response?.data?.message || 'Could not send the bill. Try again.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className={`sh-sendbill ${className}`} ref={ref}>
      <button type="button" className="sh-sendbill__main" onClick={() => send(['app'])} disabled={disabled || sending || !bookingId}>
        {sending ? <Loader2 size={16} className="animate-spin" aria-hidden="true" /> : <Receipt size={16} aria-hidden="true" />}
        {sending ? 'Sending…' : 'Send bill'}
      </button>
      <button
        type="button"
        className="sh-sendbill__more"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled || sending || !bookingId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More ways to send the bill"
      >
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="sh-sendbill__menu" role="menu">
          {OPTIONS.map(({ channels, label, hint, icon: Icon }) => (
            <button key={label} type="button" role="menuitem" className="sh-sendbill__item" onClick={() => send(channels)}>
              <Icon size={16} aria-hidden="true" />
              <span>
                <span className="sh-sendbill__label">{label}</span>
                {hint && <span className="sh-sendbill__hint">{hint}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

SendBillButton.propTypes = {
  bookingId: PropTypes.string,
  disabled: PropTypes.bool,
  onSent: PropTypes.func,
  className: PropTypes.string,
};

export default SendBillButton;
