import React, { useEffect, useRef } from 'react';
import { X, Loader2 } from 'lucide-react';

/* Small shared pieces for the housekeeping and maintenance screens. */

export const Pill = ({ tone = 'grey', icon: Icon, children, title }) => (
  <span className={`fd-pill fd-pill-${tone}`} title={title}>
    {Icon && <Icon size={12} aria-hidden="true" />}
    {children}
  </span>
);

export const Button = ({ variant = 'primary', busy = false, icon: Icon, children, className = '', ...rest }) => (
  <button type="button" className={`fd-btn fd-btn-${variant} ${className}`} disabled={busy || rest.disabled} {...rest}>
    {busy ? <Loader2 size={16} className="fd-spin" aria-hidden="true" /> : Icon ? <Icon size={16} aria-hidden="true" /> : null}
    <span>{children}</span>
  </button>
);

export const Empty = ({ icon: Icon, title, text }) => (
  <div className="fd-empty">
    {Icon && <Icon size={28} aria-hidden="true" />}
    <p className="fd-empty-title">{title}</p>
    {text && <p className="fd-empty-text">{text}</p>}
  </div>
);

export const SectionTitle = ({ children, count, action }) => (
  <div className="fd-section-title">
    <h2>{children}{typeof count === 'number' && <span className="fd-count">{count}</span>}</h2>
    {action}
  </div>
);

/**
 * Bottom sheet on phones, centred dialog on wider screens.
 * Escape and the backdrop close it (unless busy).
 */
export const Sheet = ({ open, title, onClose, busy = false, children, footer }) => {
  const panelRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const prev = document.activeElement;
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose?.(); };
    document.addEventListener('keydown', onKey);
    const t = setTimeout(() => {
      const first = panelRef.current?.querySelector('input, textarea, select, button:not(.fd-sheet-close)');
      first?.focus();
    }, 30);
    return () => {
      clearTimeout(t);
      document.removeEventListener('keydown', onKey);
      if (prev && typeof prev.focus === 'function') prev.focus();
    };
  }, [open, busy, onClose]);
  if (!open) return null;
  return (
    <div className="fd-sheet-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose?.(); }}>
      <div className="fd-sheet" role="dialog" aria-modal="true" aria-label={title} ref={panelRef}>
        <div className="fd-sheet-head">
          <h3>{title}</h3>
          <button type="button" className="fd-icon-btn fd-sheet-close" onClick={onClose} disabled={busy} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="fd-sheet-body">{children}</div>
        {footer && <div className="fd-sheet-foot">{footer}</div>}
      </div>
    </div>
  );
};

export const Field = ({ label, hint, error, children, htmlFor }) => (
  <div className="fd-field">
    {label && <label htmlFor={htmlFor}>{label}</label>}
    {children}
    {error ? <p className="fd-field-error" role="alert">{error}</p> : hint ? <p className="fd-field-hint">{hint}</p> : null}
  </div>
);
