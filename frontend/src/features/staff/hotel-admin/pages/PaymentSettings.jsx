import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { AlertTriangle, CheckCircle2, Eye, EyeOff, FileText, ImagePlus, KeyRound, Landmark, Pencil, QrCode, Trash2, Wallet, Zap } from 'lucide-react';
import { getPaymentSettings, saveBankAccount, savePaymentQr, deletePaymentQr, connectOnlinePayments, disconnectOnlinePayments, saveTaxDetails } from '../services/paymentSettingsApi';
import { prepareQrImage } from '../utils/qrImage';
import useHotelId from '../hooks/useHotelId';
import { PageHeader, Button, Input, Modal, ConfirmModal, EmptyState, ErrorState, Skeleton, Badge } from '../components/ui';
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

// The seller on the hotel's tax invoices (VAT Rules 2053, Rule 17): the
// registered name, the 9-digit PAN and the address, plus an optional prefix
// for the invoice numbers (needed when two hotels share one PAN).
const taxForm = (v) => ({
  legalName: v.legalName || v.defaults?.legalName || '',
  pan: v.pan || v.defaults?.pan || '',
  address: v.address || v.defaults?.address || '',
  prefix: v.prefix || '',
});

function TaxDetailsCard({ hotelId, initial, onSaved }) {
  const start = taxForm;
  const [form, setForm] = useState(() => start(initial));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  useEffect(() => { setForm(taxForm(initial)); setErrors({}); }, [initial]);
  const dirty = !initial.saved || JSON.stringify(form) !== JSON.stringify(start(initial));
  const set = (k) => (e) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    setErrors((x) => ({ ...x, [k]: undefined }));
  };

  const submit = async (e) => {
    e.preventDefault();
    const pan = form.pan.replace(/\D/g, '');
    const prefix = form.prefix.trim().toUpperCase();
    const found = {};
    if (form.legalName.trim().length < 2) found.legalName = 'Enter the registered business name';
    if (!/^\d{9}$/.test(pan)) found.pan = 'A PAN has 9 digits';
    if (form.address.trim().length < 3) found.address = 'Enter the address to print on invoices';
    if (prefix && !/^[A-Z0-9]{1,10}$/.test(prefix)) found.prefix = 'Letters and numbers only, up to 10';
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      const { data } = await saveTaxDetails(hotelId, { legalName: form.legalName.trim(), pan, address: form.address.trim(), prefix });
      toast.success(data.message || 'Tax invoice details saved');
      onSaved(data.data);
    } catch (err) {
      toast.error(errMessage(err, 'Could not save the tax invoice details'));
    } finally {
      setSaving(false);
    }
  };

  // With no prefix typed, a hotel sharing its PAN with an older hotel gets an automatic one.
  const autoPrefix = !form.prefix.trim() && !initial.prefix ? (initial.effective?.prefix || '') : '';
  const shownPrefix = form.prefix.trim().toUpperCase() || autoPrefix;
  const sample = `${shownPrefix ? `${shownPrefix}-` : ''}2083/84-0001`;
  return (
    <form className="ha-card ha-card--pad ps-card" onSubmit={submit} noValidate aria-labelledby="ps-tax-title">
      <div className="ps-card__head">
        <span className="ps-card__icon" aria-hidden="true"><FileText size={18} /></span>
        <div>
          <h2 className="ps-card__title" id="ps-tax-title">Tax invoice details</h2>
          <p className="ps-card__sub">Printed as the seller on every tax invoice, which the front desk issues at check-out. Changes apply to invoices issued from now on.</p>
        </div>
      </div>
      {initial.missing?.length > 0 && !initial.saved && (
        <div className="ps-status ps-status--off" role="status">
          <AlertTriangle size={18} aria-hidden="true" />
          <span>Invoices print without the {initial.missing.join(' and ')} until you save these details.</span>
        </div>
      )}
      <div className="ha-form-grid">
        <Input label="Registered business name" value={form.legalName} onChange={set('legalName')} error={errors.legalName} maxLength={200} autoComplete="organization" required hint="As on your PAN certificate" />
        <Input label="PAN" value={form.pan} onChange={set('pan')} error={errors.pan} maxLength={11} inputMode="numeric" autoComplete="off" required hint="9 digits; this is also your VAT number" />
        <Input label="Address on invoices" value={form.address} onChange={set('address')} error={errors.address} maxLength={300} autoComplete="street-address" required />
        <Input label="Invoice number prefix" value={form.prefix} onChange={set('prefix')} error={errors.prefix} maxLength={10} autoComplete="off" hint={autoPrefix
          ? `Numbers look like ${sample}: another of your hotels uses this PAN with no prefix, so this one gets ${autoPrefix} until you choose a prefix.`
          : `Optional. Numbers look like ${sample}. Hotels that share a PAN need different prefixes.`} />
      </div>
      <div className="ps-card__actions">
        {dirty && initial.saved && <Button variant="ghost" onClick={() => { setForm(start(initial)); setErrors({}); }} disabled={saving}>Discard</Button>}
        <Button type="submit" loading={saving} disabled={!dirty}>Save tax details</Button>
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


// ── Online payments to the hotel's own Khalti / eSewa merchant account ──
const ONLINE_COPY = {
  khalti: {
    label: 'Khalti',
    where: 'Khalti merchant dashboard → Keys → Live secret key',
    whereTest: 'test-admin.khalti.com → Keys → Test secret key',
  },
  esewa: {
    label: 'eSewa',
    where: 'the merchant code and secret key eSewa sent when your merchant account was approved',
    whereTest: 'eSewa’s test merchant: code EPAYTEST and the public test secret from eSewa’s developer docs',
  },
};

function OnlineConnectModal({ hotelId, gateway, environment, current, onClose, onSaved }) {
  const copy = ONLINE_COPY[gateway];
  const [secretKey, setSecretKey] = useState('');
  const [productCode, setProductCode] = useState(current?.productCode || '');
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const test = environment === 'sandbox';

  const submit = async (e) => {
    e?.preventDefault();
    const found = {};
    if (gateway === 'esewa' && !/^[A-Za-z0-9_-]{1,100}$/.test(productCode.trim())) found.productCode = 'Enter your eSewa merchant code';
    if (secretKey.trim().length < (gateway === 'khalti' ? 20 : 12)) found.secretKey = `Paste the full ${copy.label} secret key`;
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      const body = { secretKey: secretKey.trim(), ...(gateway === 'esewa' ? { productCode: productCode.trim() } : {}) };
      const { data } = await connectOnlinePayments(hotelId, gateway, body);
      toast.success(data.message || `${copy.label} connected`);
      onSaved(data.data);
    } catch (err) {
      const message = errMessage(err, `Could not connect ${copy.label}`);
      setErrors({ secretKey: message });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={current ? `Change ${copy.label} keys` : `Connect ${copy.label}`}
      busy={saving}
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={submit} loading={saving}>{gateway === 'khalti' ? 'Check and connect' : 'Connect'}</Button>
        </>
      )}
    >
      <form className="ps-online-form" onSubmit={submit} noValidate>
        <p className="ps-note">
          Guests who pay with {copy.label} pay straight into this account. You’ll find the {test ? 'test keys in ' : 'keys in '}
          {test ? copy.whereTest : copy.where}.
        </p>
        {test && (
          <p className="ps-warn" role="status"><AlertTriangle size={14} aria-hidden="true" /><span>StayHaven is in test mode, so use your {copy.label} <strong>test</strong> keys. Live keys are needed once StayHaven goes live.</span></p>
        )}
        {gateway === 'esewa' && (
          <Input label="Merchant code" value={productCode} onChange={(e) => { setProductCode(e.target.value); setErrors((x) => ({ ...x, productCode: undefined })); }}
            error={errors.productCode} maxLength={100} autoComplete="off" spellCheck={false} required />
        )}
        <div className="ps-secret">
          <Input
            label="Secret key"
            type={show ? 'text' : 'password'}
            value={secretKey}
            onChange={(e) => { setSecretKey(e.target.value); setErrors((x) => ({ ...x, secretKey: undefined })); }}
            error={errors.secretKey}
            hint={current?.secretHint ? `Saved key ends in ${current.secretHint}. Paste a new key to replace it.` : 'Stored encrypted. Nobody can see it again after saving, including you.'}
            maxLength={512}
            autoComplete="off"
            spellCheck={false}
            required
          />
          <button type="button" className="ps-secret__toggle" onClick={() => setShow((v) => !v)} aria-label={show ? 'Hide key' : 'Show key'} aria-pressed={show}>
            {show ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
          </button>
        </div>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

function OnlineRow({ gateway, info, account, storageReady, onConnect, onRemove }) {
  const copy = ONLINE_COPY[gateway];
  let state;
  if (!account) state = { tone: 'neutral', text: 'Not connected' };
  else if (account.needsReconnect) state = { tone: 'warning', text: 'Test keys: reconnect with live keys' };
  else if (account.usable) state = { tone: 'success', text: account.environment === 'sandbox' ? 'Connected (test)' : 'Connected' };
  else state = { tone: 'warning', text: 'Connected, not taking payments' };
  const blocked = !info?.available || !storageReady;
  return (
    <div className="ps-online-row">
      <span className="ps-online-row__icon" aria-hidden="true"><Wallet size={18} /></span>
      <div className="ps-online-row__body">
        <span className="ps-online-row__name">{copy.label} <Badge tone={state.tone}>{state.text}</Badge></span>
        {account ? (
          <span className="ps-online-row__meta">
            <KeyRound size={13} aria-hidden="true" />
            {gateway === 'esewa' && account.productCode ? <>Merchant {account.productCode}, key </> : <>Key </>}
            {account.secretHint ? <>ending in <span className="ps-mono">{account.secretHint}</span></> : 'saved'}
            {account.connectedAt ? <>, connected {dateText(account.connectedAt)}</> : null}
          </span>
        ) : (
          <span className="ps-online-row__meta">{blocked
            ? (!storageReady ? 'StayHaven has not finished setting up secure key storage yet.' : (info?.problem ? `StayHaven has not switched on ${copy.label} yet: ${info.problem}.` : `StayHaven has not switched on ${copy.label} yet.`))
            : `Guests can’t pay you with ${copy.label} online until you connect your merchant account.`}</span>
        )}
      </div>
      <div className="ps-online-row__actions">
        <Button variant={account ? 'secondary' : 'primary'} size="sm" onClick={onConnect} disabled={blocked}>
          {account ? 'Change keys' : 'Connect'}
        </Button>
        {account && <Button variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove ${copy.label}`}><Trash2 size={14} aria-hidden="true" />Remove</Button>}
      </div>
    </div>
  );
}

function OnlinePaymentsCard({ hotelId, online, onChange }) {
  const [connecting, setConnecting] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState(false);
  const byGateway = Object.fromEntries((online?.accounts || []).map((a) => [a.gateway, a]));
  const infoOf = (g) => (online?.gateways || []).find((x) => x.id === g);
  const remove = async () => {
    setBusy(true);
    try {
      const { data } = await disconnectOnlinePayments(hotelId, removing);
      toast.success(data.message || 'Removed');
      onChange((o) => ({ ...o, accounts: o.accounts.filter((a) => a.gateway !== removing) }));
      setRemoving(null);
    } catch (err) {
      toast.error(errMessage(err, 'Could not remove it'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="ha-card ha-card--pad ps-card" aria-labelledby="ps-online-title">
      <div className="ps-card__head">
        <span className="ps-card__icon" aria-hidden="true"><Zap size={18} /></span>
        <div>
          <h2 className="ps-card__title" id="ps-online-title">Instant online payments</h2>
          <p className="ps-card__sub">Connect your own Khalti or eSewa merchant account. Guests pay you directly and bookings confirm straight away. StayHaven never holds your money; it bills its commission once a month.</p>
        </div>
      </div>
      <div className="ps-online-list">
        {['khalti', 'esewa'].map((g) => (
          <OnlineRow key={g} gateway={g} info={infoOf(g)} account={byGateway[g]} storageReady={online?.storageReady !== false}
            onConnect={() => setConnecting(g)} onRemove={() => setRemoving(g)} />
        ))}
      </div>
      {connecting && (
        <OnlineConnectModal hotelId={hotelId} gateway={connecting} environment={infoOf(connecting)?.environment} current={byGateway[connecting]}
          onClose={() => setConnecting(null)}
          onSaved={(acc) => { onChange((o) => ({ ...o, accounts: [...(o.accounts || []).filter((a) => a.gateway !== acc.gateway), acc] })); setConnecting(null); }} />
      )}
      <ConfirmModal
        isOpen={Boolean(removing)}
        onClose={() => !busy && setRemoving(null)}
        onConfirm={remove}
        loading={busy}
        title={`Remove ${removing ? ONLINE_COPY[removing].label : ''}?`}
        message="Guests will no longer be able to pay you with it online. Payments already made or in progress still reach your account."
        confirmText="Remove"
      />
    </section>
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

  const header = <PageHeader title="Payment Settings" subtitle="How guests pay your hotel. Every payment goes straight to your own accounts; StayHaven bills its commission once a month." />;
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

  const { bankAccount, qrs, providers, online } = state.data;
  const byProvider = Object.fromEntries(qrs.map((q) => [q.provider, q]));
  const onlineWays = (online?.accounts || []).filter((a) => a.usable).map((a) => `${ONLINE_COPY[a.gateway].label} online`);
  const ways = [...onlineWays, bankAccount.enabled && 'bank transfer', ...providers.filter((p) => byProvider[p.id]).map((p) => (/QR$/.test(p.label) ? p.label : `${p.label} QR`))].filter(Boolean);
  const setOnline = (fn) => setState((s) => ({ ...s, data: { ...s.data, online: fn(s.data.online || {}) } }));

  return (
    <div className="ps-page">
      {header}
      <div className={`ps-status ${ways.length ? 'ps-status--on' : 'ps-status--off'}`} role="status">
        {ways.length ? <CheckCircle2 size={18} aria-hidden="true" /> : <AlertTriangle size={18} aria-hidden="true" />}
        <span>{ways.length ? `Guests can pay you by ${ways.join(', ')}.` : 'Guests cannot pay you yet. Connect Khalti or eSewa, add a QR or turn on bank transfer.'}</span>
      </div>

      <OnlinePaymentsCard hotelId={hotelId} online={online} onChange={setOnline} />

      <section className="ha-card ha-card--pad ps-card" aria-labelledby="ps-qr-title">
        <div className="ps-card__head">
          <span className="ps-card__icon" aria-hidden="true"><QrCode size={18} /></span>
          <div>
            <h2 className="ps-card__title" id="ps-qr-title">Payment QR codes</h2>
            <p className="ps-card__sub">Guests scan one of these from the booking and bill screens, pay, then enter the transaction ID. Your team confirms each one in Billing & Payments.</p>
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

      {state.data.taxInvoice && (
        <TaxDetailsCard hotelId={hotelId} initial={state.data.taxInvoice}
          onSaved={(t) => setState((s) => ({ ...s, data: { ...s.data, taxInvoice: t } }))} />
      )}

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
