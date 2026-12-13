import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Check, Copy, Download, ImagePlus, Landmark, Loader2, QrCode, X } from 'lucide-react';
import { WALLETS, directPaymentOptions, fieldsFor, proofProblem, uploadPaymentProof } from './directPaymentData';

// The panel for paying a hotel directly; logic lives in ./directPaymentData.js

const THEMES = {
  public: {
    box: 'rounded-xl border border-gray-200 bg-gradient-to-br from-gray-50 to-blue-50 p-4 sm:p-5 space-y-4',
    card: 'bg-white rounded-lg p-4 border border-blue-200',
    title: 'text-sm font-bold text-[#263238]',
    muted: 'text-[#546E7A]',
    strong: 'text-[#263238]',
    accent: 'text-blue-700',
    label: 'block text-sm font-medium text-[#263238] mb-1.5',
    input: (err) => `w-full min-h-[48px] px-4 bg-white border rounded-lg focus:ring-2 focus:ring-[#00BFA6] focus:border-transparent text-base text-[#263238] ${err ? 'border-red-500' : 'border-gray-300'}`,
    error: 'text-xs text-red-600 mt-1',
    chip: (on) => `min-h-[40px] px-3 rounded-full border text-sm font-semibold inline-flex items-center gap-1.5 transition-colors ${on ? 'border-[#00BFA6] bg-[#00BFA6]/10 text-[#00897B]' : 'border-gray-300 bg-white text-[#546E7A] hover:border-[#00BFA6]'}`,
    linkBtn: 'inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-lg border border-gray-300 bg-white text-xs font-semibold text-[#263238] hover:border-[#00BFA6]',
  },
  guest: {
    box: 'space-y-4 rounded-(--g-radius-md) border border-(--g-border) bg-(--g-surface-sunken) p-4',
    card: 'rounded-(--g-radius-sm) border border-(--g-border) bg-(--g-surface) p-3',
    title: 'g-small font-semibold text-(--g-text)',
    muted: 'text-(--g-text-muted)',
    strong: 'text-(--g-text)',
    accent: 'text-(--g-primary-text)',
    label: 'g-label text-(--g-text-muted)',
    input: (err) => `mt-1 w-full min-h-[44px] px-3 rounded-(--g-radius-sm) border bg-(--g-surface) text-(--g-text) g-body outline-none focus:border-(--g-primary) ${err ? 'border-(--g-danger)' : 'border-(--g-border)'}`,
    error: 'g-small text-(--g-danger-text) mt-1',
    chip: (on) => `min-h-[40px] px-3 rounded-full border g-small font-semibold inline-flex items-center gap-1.5 transition-colors ${on ? 'border-(--g-primary) bg-(--g-primary-soft) text-(--g-primary-text)' : 'border-(--g-border) bg-(--g-surface) text-(--g-text-muted)'}`,
    linkBtn: 'inline-flex items-center gap-1.5 min-h-[36px] px-3 rounded-(--g-radius-sm) border border-(--g-border) bg-(--g-surface) g-small font-semibold text-(--g-text)',
  },
};

function CopyButton({ value, label, className }) {
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch { /* clipboard blocked: the value is still selectable */ }
  };
  return (
    <button type="button" onClick={copy} className={className} aria-label={`Copy ${label}`}>
      {done ? <Check className="w-3.5 h-3.5" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}
CopyButton.propTypes = { value: PropTypes.string.isRequired, label: PropTypes.string.isRequired, className: PropTypes.string };

function Row({ t, label, value, mono, copy }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <dt className={`shrink-0 whitespace-nowrap ${t.muted}`}>{label}</dt>
      <dd className={`flex items-center justify-end gap-2 min-w-0 flex-1 basis-40 text-right ${mono ? `font-mono font-bold ${t.accent}` : `font-semibold ${t.strong}`}`}>
        <span className={`min-w-0 select-all ${mono ? 'break-all' : 'break-words'}`}>{value}</span>
        {copy && <CopyButton value={value} label={label} className={`${t.linkBtn} shrink-0 whitespace-nowrap`} />}
      </dd>
    </div>
  );
}
Row.propTypes = { t: PropTypes.object.isRequired, label: PropTypes.string.isRequired, value: PropTypes.string.isRequired, mono: PropTypes.bool, copy: PropTypes.bool };

// Optional screenshot of the payment. It uploads as soon as it is chosen, so
// sending the details stays quick; the hotel's staff see it next to the
// reference when they check the payment.
function ProofPicker({ t, id, details, onDetails, error, onClearError }) {
  const [preview, setPreview] = useState(null);
  const [problem, setProblem] = useState(null);
  const inputRef = useRef(null);
  const latest = useRef(details);
  latest.current = details;
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const clear = () => {
    setPreview(null);
    setProblem(null);
    if (inputRef.current) inputRef.current.value = '';
    const { proofId: _id, proofStatus: _s, ...rest } = latest.current;
    onDetails(rest);
    onClearError?.('proof');
  };
  const choose = async (file) => {
    const bad = proofProblem(file);
    if (bad) { setProblem(bad); return; }
    setProblem(null);
    onClearError?.('proof');
    setPreview(URL.createObjectURL(file));
    onDetails({ ...latest.current, proofId: undefined, proofStatus: 'uploading' });
    try {
      const proofId = await uploadPaymentProof(file);
      onDetails({ ...latest.current, proofId, proofStatus: 'done' });
    } catch (e) {
      setPreview(null);
      if (inputRef.current) inputRef.current.value = '';
      setProblem((e?.response?.status < 500 && e.response.data?.message) || 'The screenshot couldn\'t be uploaded. Check your connection and try again.');
      const { proofId: _id, proofStatus: _s, ...rest } = latest.current;
      onDetails(rest);
    }
  };
  const uploading = details.proofStatus === 'uploading';
  const shownError = problem || error;

  return (
    <div>
      <span className={t.label}>Payment screenshot <span className="text-red-500" aria-hidden="true">*</span></span>
      <p className={`text-xs mb-1 ${t.muted}`}>The receipt your app shows after paying. Only the hotel&apos;s staff can see it.</p>
      {preview ? (
        <div className={`mt-1 flex items-center gap-3 ${t.card}`}>
          <img src={preview} alt="Your payment screenshot" className="w-16 h-16 object-cover rounded-md border border-gray-200 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className={`text-sm font-semibold ${t.strong}`}>
              {uploading ? <span className="inline-flex items-center gap-1.5"><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />Uploading…</span> : <span className="inline-flex items-center gap-1.5"><Check className="w-4 h-4 text-emerald-600" aria-hidden="true" />Attached</span>}
            </p>
            <p className={`text-xs ${t.muted}`}>{uploading ? 'Keep this open until it finishes.' : 'Ready to send.'}</p>
          </div>
          <button type="button" onClick={clear} disabled={uploading} className={t.linkBtn} aria-label="Remove screenshot">
            <X className="w-3.5 h-3.5" aria-hidden="true" />Remove
          </button>
        </div>
      ) : (
        <label htmlFor={id} className={`mt-1 cursor-pointer ${t.linkBtn} min-h-[44px]`}>
          <ImagePlus className="w-4 h-4" aria-hidden="true" />Attach screenshot
        </label>
      )}
      <input ref={inputRef} id={id} type="file" accept="image/jpeg,image/png,image/webp" className="sr-only"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) choose(f); }}
        aria-describedby={shownError ? `${id}-error` : undefined} />
      {shownError && <p id={`${id}-error`} className={t.error} role="alert">{shownError}</p>}
    </div>
  );
}

ProofPicker.propTypes = {
  t: PropTypes.object.isRequired, id: PropTypes.string.isRequired, details: PropTypes.object.isRequired,
  onDetails: PropTypes.func.isRequired, error: PropTypes.string, onClearError: PropTypes.func,
};

export default function DirectPaymentPanel({ account, qrs, amountText, option, onOption, details, onDetails, errors = {}, onClearError, theme = 'public', idPrefix = 'dp', holdNote, receiptOnly = false }) {
  const t = THEMES[theme];
  const options = directPaymentOptions({ account, qrs });
  const current = options.find((o) => o.id === option) || options[0] || (receiptOnly && { id: 'bank' });
  if (!current) return null;
  const fields = fieldsFor(current.id);

  const saveQr = () => {
    const a = document.createElement('a');
    a.href = current.qr.image;
    a.download = `${current.qr.provider}-qr.${current.qr.image.startsWith('data:image/png') ? 'png' : 'jpg'}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div className={t.box}>
      {options.length > 1 && (
        <div role="radiogroup" aria-label="How you will pay" className="flex flex-wrap gap-2">
          {options.map((o) => (
            <button key={o.id} type="button" role="radio" aria-checked={o.id === current.id} className={t.chip(o.id === current.id)}
              onClick={() => onOption(o.id)}>
              {o.account ? <Landmark className="w-4 h-4" aria-hidden="true" /> : <QrCode className="w-4 h-4" aria-hidden="true" />}
              {o.label}
            </button>
          ))}
        </div>
      )}

      {!receiptOnly && <div className={t.card}>
        <h4 className={`${t.title} mb-3`}>{current.qr ? `Scan with ${current.label} and pay exactly ${amountText}` : `Transfer exactly ${amountText} to:`}</h4>
        {current.qr ? (
          <div className="flex flex-col gap-4 items-center">
            <img src={current.qr.image} alt={`${current.label} QR code for ${current.qr.payeeName}`}
              className="w-48 h-48 sm:w-52 sm:h-52 max-w-full object-contain bg-white rounded-lg border border-gray-200 shrink-0" />
            <div className="w-full min-w-0 space-y-3">
              <dl className="space-y-2 text-sm">
                <Row t={t} label="Pays to" value={current.qr.payeeName} />
                {current.qr.payeeId && <Row t={t} label={WALLETS[current.id] ? `${current.label} ID` : 'Account'} value={current.qr.payeeId} mono copy />}
              </dl>
              <p className={`text-xs ${t.muted}`}>Check the name your app shows before you pay. Paying on this phone? Save the QR, then choose it from your gallery in the app&apos;s scanner.</p>
              <button type="button" onClick={saveQr} className={`${t.linkBtn} whitespace-nowrap`}>
                <Download className="w-3.5 h-3.5" aria-hidden="true" />Save QR image
              </button>
            </div>
          </div>
        ) : (
          <dl className="space-y-2 text-sm">
            <Row t={t} label="Account name" value={current.account.accountName} />
            <Row t={t} label="Bank" value={`${current.account.bankName}${current.account.branch ? `, ${current.account.branch}` : ''}`} />
            <Row t={t} label="Account number" value={current.account.accountNumber} mono copy />
          </dl>
        )}
      </div>}

      <p className={`text-xs ${t.muted}`}>Enter the details from your receipt so the hotel can match it.</p>
      <div className="space-y-4">
        {fields.map((f) => {
          const id = `${idPrefix}-${f.key}`;
          const err = errors[f.key];
          return (
            <div key={f.key}>
              <label htmlFor={id} className={t.label}>{f.label} <span className="text-red-500" aria-hidden="true">*</span></label>
              <input
                id={id}
                type="text"
                inputMode={f.inputMode}
                autoComplete={f.autoComplete || 'off'}
                autoCapitalize={f.mono ? 'characters' : undefined}
                maxLength={f.key === 'transactionId' ? 60 : f.digits ? 30 : 100}
                placeholder={f.placeholder}
                value={details[f.key] || ''}
                onChange={(e) => {
                  let v = e.target.value;
                  if (f.digits) v = v.replace(/\D/g, '');
                  if (f.mono) v = v.toUpperCase();
                  onDetails({ ...details, [f.key]: v });
                  if (err) onClearError?.(f.key);
                }}
                aria-invalid={Boolean(err) || undefined}
                aria-describedby={err ? `${id}-error` : f.hint ? `${id}-hint` : undefined}
                className={`${t.input(err)}${f.mono ? ' font-mono' : ''}`}
              />
              {f.hint && !err && <p id={`${id}-hint`} className={`text-xs mt-1 ${t.muted}`}>{f.hint}</p>}
              {err && <p id={`${id}-error`} className={t.error}>{err}</p>}
            </div>
          );
        })}
        <ProofPicker t={t} id={`${idPrefix}-proof`} details={details} onDetails={onDetails} error={errors.proof} onClearError={onClearError} />
      </div>
      {holdNote}
    </div>
  );
}

DirectPaymentPanel.propTypes = {
  account: PropTypes.object,
  qrs: PropTypes.array.isRequired,
  amountText: PropTypes.string.isRequired,
  option: PropTypes.string,
  onOption: PropTypes.func.isRequired,
  details: PropTypes.object.isRequired,
  onDetails: PropTypes.func.isRequired,
  errors: PropTypes.object,
  onClearError: PropTypes.func,
  theme: PropTypes.oneOf(['public', 'guest']),
  idPrefix: PropTypes.string,
  holdNote: PropTypes.node,
  receiptOnly: PropTypes.bool,
};
