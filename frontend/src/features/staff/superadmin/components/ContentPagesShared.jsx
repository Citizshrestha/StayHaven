import { useState } from 'react';
import { toast } from 'react-toastify';

// Shared by Content → FAQ and Content → Legal pages.

/** How to write the text, and the {{placeholders}} with today's values. */
export const WritingHelp = ({ facts = [], defaultOpen = false }) => {
  const [open, setOpen] = useState(defaultOpen);
  const copy = async (key) => {
    const value = `{{${key}}}`;
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${value} copied. Paste it into the text.`);
    } catch {
      toast.info(`Type ${value} into the text.`);
    }
  };
  return (
    <section className="cmp-help" aria-label="Writing help">
      <button type="button" className="cmp-help-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="material-symbols-outlined" aria-hidden>help</span>
        <span>Writing help and live figures</span>
        <span className="material-symbols-outlined cmp-help-chevron" aria-hidden>{open ? 'expand_less' : 'expand_more'}</span>
      </button>
      {open && (
        <div className="cmp-help-body">
          <ul className="cmp-help-rules">
            <li>Leave an empty line to start a new paragraph.</li>
            <li>Start a line with <code>- </code> for a bullet point, or <code>1. </code> for a numbered list.</li>
            <li>Put <code>**two stars**</code> around words to make them bold.</li>
            <li>Email addresses and <code>https://</code> links become clickable.</li>
          </ul>
          <p className="cmp-help-note">
            Write a name in double curly brackets and the page shows today's value, so the text stays right when a setting changes.
            Tap one to copy it.
          </p>
          <ul className="cmp-facts">
            {facts.map((f) => (
              <li key={f.key}>
                <button type="button" onClick={() => copy(f.key)} className="cmp-fact" title={`Copy {{${f.key}}}`}>
                  <code>{`{{${f.key}}}`}</code>
                  <span className="cmp-fact-label">{f.label}</span>
                  <span className="cmp-fact-value">{f.value || '—'}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
};

/** A plain confirm box rendered inside the superadmin layout (keeps its colours and dark mode). */
export const ConfirmBox = ({ open, title, children, confirmText, onConfirm, onCancel, busy = false, danger = false, confirmDisabled = false }) => {
  if (!open) return null;
  return (
    <div className="cmp-backdrop" onClick={(e) => { if (e.target === e.currentTarget && !busy) onCancel(); }}>
      <div className="cmp-dialog" role="dialog" aria-modal="true" aria-label={title} onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onCancel(); }}>
        <h3 className="cmp-dialog-title">{title}</h3>
        <div className="cmp-dialog-body">{children}</div>
        <div className="cmp-dialog-actions">
          <button type="button" className="cm-btn cm-btn-ghost" onClick={onCancel} disabled={busy} autoFocus>Cancel</button>
          <button type="button" className={`cm-btn ${danger ? 'cmp-btn-danger' : 'cm-btn-primary'}`} onClick={onConfirm} disabled={busy || confirmDisabled}>
            {busy ? 'Working…' : confirmText}
          </button>
        </div>
      </div>
    </div>
  );
};
