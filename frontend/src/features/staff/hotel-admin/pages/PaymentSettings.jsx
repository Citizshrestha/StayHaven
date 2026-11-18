import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { AlertTriangle, CheckCircle2, ImagePlus, Landmark, Pencil, QrCode, Trash2, Wallet } from 'lucide-react';
import { getPaymentSettings, saveBankAccount, savePaymentQr, deletePaymentQr } from '../services/paymentSettingsApi';
import { prepareQrImage } from '../utils/qrImage';
import useHotelId from '../hooks/useHotelId';
import { PageHeader, Button, Input, Modal, ConfirmModal, EmptyState, ErrorState, Skeleton } from '../components/ui';
import '../styles/hotel-admin-tokens.css';
import './PaymentSettings.css';

const EMPTY_ACCOUNT = { enabled: false, accountName: '', bankName: '', accountNumber: '', branch: '' };
const PROVIDER_COPY = {
  esewa: { idLabel: 'eSewa ID (mobile number)', idHint: 'The number guests see after scanning', icon: Wallet },
  khalti: { idLabel: 'Khalti ID (mobile number)', idHint: 'The number guests see after scanning', icon: Wallet },
  bank: { idLabel: 'Account number', idHint: 'Optional. Shown under the QR so guests can check it', icon: Landmark },
};
const errMessage = (err, fallback) => err?.response?.data?.message || err?.message || fallback;
const dateText = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');

function validateAccount(a) {
  const e = {};
  const any = a.accountName || a.bankName || a.accountNumber;
  if (a.enabled || any) {
    if (a.accountName.trim().length < 3) e.accountName = 'Enter the account holder name';
    if (a.bankName.trim().length < 3) e.bankName = 'Enter the bank name';
    if (!/^[A-Za-z0-9 -]{5,64}$/.test(a.accountNumber.trim())) e.accountNumber = 'Enter a valid account number';
  }
  return e;
}

function BankAccountCard({ hotelId, initial, onSaved }) {
  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => { setForm(initial); setErrors({}); }, [initial]);
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const set = (k) => (e) => {
    const v = k === 'enabled' ? e.target.checked : e.target.value;
    setForm((f) => ({ ...f, [k]: v }));
    setErrors((x) => ({ ...x, [k]: undefined }));
  };

  const submit = async (e) => {
    e.preventDefault();
    const found = validateAccount(form);
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      const { data } = await saveBankAccount(hotelId, { ...form, accountNumber: form.accountNumber.trim() });
      toast.success(data.message || 'Bank account saved');
      onSaved(data.data);
    } catch (err) {
      toast.error(errMessage(err, 'Could not save the bank account'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="ha-card ha-card--pad ps-card" onSubmit={submit} noValidate>
      <div className="ps-card__head">
        <span className="ps-card__icon" aria-hidden="true"><Landmark size={18} /></span>
        <div>
          <h2 className="ps-card__title">Bank account</h2>
          <p className="ps-card__sub">Guests transfer to this account and enter their reference number.</p>
        </div>
      </div>
      <label className="ps-switch">
        <input type="checkbox" role="switch" checked={form.enabled} onChange={set('enabled')} aria-checked={form.enabled} />
        <span className="ps-switch__track" aria-hidden="true"><span className="ps-switch__thumb" /></span>
        <span>Accept bank transfers</span>
      </label>
      <div className="ha-form-grid">
        <Input label="Account holder name" value={form.accountName} onChange={set('accountName')} error={errors.accountName} maxLength={120} autoComplete="off" required={form.enabled} />
        <Input label="Bank name" value={form.bankName} onChange={set('bankName')} error={errors.bankName} maxLength={120} autoComplete="off" required={form.enabled} placeholder="e.g. NIC Asia Bank" />
        <Input label="Account number" value={form.accountNumber} onChange={set('accountNumber')} error={errors.accountNumber} maxLength={64} inputMode="numeric" autoComplete="off" required={form.enabled} />
        <Input label="Branch" value={form.branch} onChange={set('branch')} maxLength={120} autoComplete="off" hint="Optional" />
      </div>
      <div className="ps-card__actions">
        {dirty && <Button variant="ghost" onClick={() => { setForm(initial); setErrors({}); }} disabled={saving}>Discard</Button>}
        <Button type="submit" loading={saving} disabled={!dirty}>Save bank account</Button>
      </div>
    </form>
  );
}

function QrEditor({ hotelId, provider, label, current, onClose, onSaved }) {
  const copy = PROVIDER_COPY[provider];
  const [payeeName, setPayeeName] = useState(current?.payeeName || '');
  const [payeeId, setPayeeId] = useState(current?.payeeId || '');
  const [picked, setPicked] = useState(null);
  const [errors, setErrors] = useState({});
  const [preparing, setPreparing] = useState(false);
  const [saving, setSaving] = useState(false);
  const fileRef = useRef(null);
  useEffect(() => () => { if (picked?.preview) URL.revokeObjectURL(picked.preview); }, [picked]);

  const choose = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setPreparing(true);
    setErrors((x) => ({ ...x, image: undefined }));
    try {
      setPicked(await prepareQrImage(file));
    } catch (err) {
      setErrors((x) => ({ ...x, image: err.message }));
    } finally {
      setPreparing(false);
    }
  };

  const submit = async () => {
    const found = {};
    if (!picked && !current) found.image = 'Choose the QR image';
    if (payeeName.trim().length < 3) found.payeeName = 'Enter the name guests see when they scan';
    if (payeeId.trim() && !/^[A-Za-z0-9 +@._-]{3,64}$/.test(payeeId.trim())) found.payeeId = 'Use letters, digits, spaces, +, @, ., _ or -';
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      const { data } = await savePaymentQr(hotelId, provider, { file: picked?.file, payeeName: payeeName.trim(), payeeId: payeeId.trim() });
      toast.success(data.message || 'QR saved');
      onSaved(data.data);
    } catch (err) {
      toast.error(errMessage(err, 'Could not save the QR'));
    } finally {
      setSaving(false);
    }
  };

  const shown = picked?.preview || current?.image;
  return (
    <Modal
      isOpen
      onClose={onClose}
      title={current ? `Edit ${label} QR` : `Add ${label} QR`}
      busy={saving}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} loading={saving} disabled={preparing}>Save QR</Button>
        </>
      )}
    >
      <div className="ps-editor">
        <div className="ps-editor__image">
          {shown ? <img src={shown} alt={`${label} QR preview`} /> : <QrCode size={48} aria-hidden="true" />}
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" onChange={choose} hidden />
          <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()} loading={preparing}>
            <ImagePlus size={15} aria-hidden="true" />{shown ? 'Choose another image' : 'Choose QR image'}
          </Button>
          {errors.image && <p className="ps-error" role="alert">{errors.image}</p>}
          {picked?.qrFound === false && (
            <p className="ps-warn" role="status"><AlertTriangle size={14} aria-hidden="true" /> No QR code found in this image. Check it is the right picture before saving.</p>
          )}
          {picked?.qrFound === true && <p className="ps-ok" role="status"><CheckCircle2 size={14} aria-hidden="true" /> QR code found</p>}
        </div>
        <div className="ps-editor__fields">
          <p className="ps-note">Download the QR from your {label} merchant app or bank. Scan it with your own phone once to check it opens your account.</p>
          <Input label="Name shown after scanning" value={payeeName} onChange={(e) => { setPayeeName(e.target.value); setErrors((x) => ({ ...x, payeeName: undefined })); }} error={errors.payeeName} maxLength={120} required />
          <Input label={copy.idLabel} hint={copy.idHint} value={payeeId} onChange={(e) => { setPayeeId(e.target.value); setErrors((x) => ({ ...x, payeeId: undefined })); }} error={errors.payeeId} maxLength={64} autoComplete="off" />
        </div>
      </div>
    </Modal>
  );
}

function QrTile({ provider, label, qr, onEdit, onRemove }) {
  const Icon = PROVIDER_COPY[provider].icon;
  if (!qr) {
    return (
      <button type="button" className="ps-qr ps-qr--empty" onClick={onEdit}>
        <Icon size={22} aria-hidden="true" />
        <span className="ps-qr__name">{label}</span>
        <span className="ps-qr__add">Add QR</span>
      </button>
    );
  }
  return (
    <div className="ps-qr">
      <div className="ps-qr__img"><img src={qr.image} alt={`${label} QR for ${qr.payeeName}`} /></div>
      <div className="ps-qr__body">
        <span className="ps-qr__name">{label}</span>
        <span className="ps-qr__payee">{qr.payeeName}</span>
        {qr.payeeId && <span className="ps-qr__id">{qr.payeeId}</span>}
        <span className="ps-qr__date">Updated {dateText(qr.updatedAt)}</span>
      </div>
      <div className="ps-qr__actions">
        <Button variant="secondary" size="sm" onClick={onEdit}><Pencil size={14} aria-hidden="true" />Edit</Button>
        <Button variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove ${label} QR`}><Trash2 size={14} aria-hidden="true" />Remove</Button>
      </div>
    </div>
  );
}

export default function PaymentSettings() {
  const hotelId = useHotelId();
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  const load = useCallback(async () => {
    if (!hotelId) return;
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      const { data } = await getPaymentSettings(hotelId);
      setState({ loading: false, error: null, data: { ...data.data, bankAccount: { ...EMPTY_ACCOUNT, ...data.data.bankAccount } } });
    } catch (err) {
      setState({ loading: false, error: errMessage(err, 'Could not load payment settings'), data: null });
    }
  }, [hotelId]);
  useEffect(() => { load(); }, [load]);

  const putQr = (qr) => setState((s) => ({ ...s, data: { ...s.data, qrs: [...s.data.qrs.filter((q) => q.provider !== qr.provider), qr] } }));
  const remove = async () => {
    setRemoveBusy(true);
    try {
      const { data } = await deletePaymentQr(hotelId, removing.id);
      toast.success(data.message || 'QR removed');
      setState((s) => ({ ...s, data: { ...s.data, qrs: s.data.qrs.filter((q) => q.provider !== removing.id) } }));
      setRemoving(null);
    } catch (err) {
      if (err?.response?.status === 404) { setRemoving(null); load(); }
      toast.error(errMessage(err, 'Could not remove the QR'));
    } finally {
      setRemoveBusy(false);
    }
  };

  const header = <PageHeader title="Payment Settings" subtitle="How guests pay your hotel directly. Each payment stays pending until your team confirms it in Billing & Payments." />;
  if (!hotelId) return <div className="ps-page">{header}<EmptyState title="No hotel selected" description="Sign in with an account that is assigned to a hotel." /></div>;
  if (state.loading && !state.data) {
    return (
      <div className="ps-page">{header}
        <div className="ha-card ha-card--pad ps-card"><Skeleton width="40%" height={20} /><Skeleton height={120} style={{ marginTop: 16 }} /></div>
        <div className="ha-card ha-card--pad ps-card"><Skeleton width="30%" height={20} /><Skeleton height={160} style={{ marginTop: 16 }} /></div>
      </div>
    );
  }
  if (state.error) return <div className="ps-page">{header}<div className="ha-card"><ErrorState description={state.error} onRetry={load} /></div></div>;

  const { bankAccount, qrs, providers } = state.data;
  const byProvider = Object.fromEntries(qrs.map((q) => [q.provider, q]));
  const ways = [bankAccount.enabled && 'bank transfer', ...providers.filter((p) => byProvider[p.id]).map((p) => (/QR$/.test(p.label) ? p.label : `${p.label} QR`))].filter(Boolean);

  return (
    <div className="ps-page">
      {header}
      <div className={`ps-status ${ways.length ? 'ps-status--on' : 'ps-status--off'}`} role="status">
        {ways.length ? <CheckCircle2 size={18} aria-hidden="true" /> : <AlertTriangle size={18} aria-hidden="true" />}
        <span>{ways.length ? `Guests can pay you by ${ways.join(', ')}.` : 'Guests cannot pay you directly yet. Add a QR or turn on bank transfer.'}</span>
      </div>

      <section className="ha-card ha-card--pad ps-card" aria-labelledby="ps-qr-title">
        <div className="ps-card__head">
          <span className="ps-card__icon" aria-hidden="true"><QrCode size={18} /></span>
          <div>
            <h2 className="ps-card__title" id="ps-qr-title">Payment QR codes</h2>
            <p className="ps-card__sub">Guests scan one of these from the booking and bill screens, pay, then enter the transaction ID.</p>
          </div>
        </div>
        <div className="ps-qr-grid">
          {providers.map((p) => (
            <QrTile key={p.id} provider={p.id} label={p.label} qr={byProvider[p.id]}
              onEdit={() => setEditing(p)} onRemove={() => setRemoving(p)} />
          ))}
        </div>
      </section>

      <BankAccountCard hotelId={hotelId} initial={bankAccount}
        onSaved={(a) => setState((s) => ({ ...s, data: { ...s.data, bankAccount: { ...EMPTY_ACCOUNT, ...a } } }))} />

      {editing && (
        <QrEditor hotelId={hotelId} provider={editing.id} label={editing.label} current={byProvider[editing.id]}
          onClose={() => setEditing(null)} onSaved={(qr) => { putQr(qr); setEditing(null); }} />
      )}
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => !removeBusy && setRemoving(null)}
        onConfirm={remove}
        loading={removeBusy}
        title={`Remove ${removing?.label || ''} QR?`}
        message="Guests will no longer see this QR. Payments already sent with it are not affected."
        confirmText="Remove QR"
      />
    </div>
  );
}
