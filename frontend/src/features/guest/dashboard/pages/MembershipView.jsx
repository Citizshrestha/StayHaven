/**
 * MembershipView.jsx
 *
 * A guest's StayHaven membership: the plan they are on, the plans they can
 * join or renew, and how to pay (eSewa, Khalti, card, or bank transfer to
 * StayHaven). Plan prices, discounts and perks all come from the server.
 *
 * Deep link: /guest-dashboard/membership?plan=<id> opens that plan's checkout
 * (the public Membership page links here, via login when needed).
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import { loadStripe } from '@stripe/stripe-js';
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js';
import {
  Crown, Wallet, CreditCard, Building2, Check, Clock, CheckCircle2, AlertTriangle, XCircle, Loader2, Lock,
  RefreshCw, Copy, Percent, CalendarDays, Info, ImagePlus, X,
} from 'lucide-react';
import { cn } from '../../../../core/utils/cn';
import { getMemberships } from '../../../../core/api/services/content.service';
import { getCheckoutIdempotencyKey, rememberPaymentAttempt, redirectToWalletPayment } from '../../../../core/api/services/publicBooking.service';
import {
  getMyMembership, getMembershipPaymentOptions, purchaseMembership, confirmMembershipCard,
} from '../../../../core/api/services/membership.service';
import { uploadPaymentProof, proofProblem } from '../../../../shared/components/payments/directPaymentData';
import { formatDate, formatMoney, formatMoneyCompact } from '../utils/format';
import Button from '../components/ui/Button';
import PageHeader from '../components/ui/PageHeader';
import EmptyState from '../components/ui/EmptyState';
import Sheet from '../components/ui/Sheet';
import { Skeleton, SkeletonCard } from '../components/ui/Skeleton';

// loadStripe(undefined) throws on import when no key is configured.
const STRIPE_KEY = import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY;
const stripePromise = typeof STRIPE_KEY === 'string' && STRIPE_KEY ? loadStripe(STRIPE_KEY) : null;

const TONE = {
  success: 'bg-(--g-success-bg) text-(--g-success-text)',
  info: 'bg-(--g-info-bg) text-(--g-info-text)',
  warning: 'bg-(--g-warning-bg) text-(--g-warning-text)',
  danger: 'bg-(--g-danger-bg) text-(--g-danger-text)',
  neutral: 'bg-(--g-neutral-bg) text-(--g-neutral-text)',
};

const STATUS = {
  active: { label: 'Active', tone: 'success', icon: CheckCircle2 },
  awaiting_verification: { label: 'Awaiting approval', tone: 'warning', icon: Clock },
  pending_payment: { label: 'Payment pending', tone: 'warning', icon: Clock },
  review: { label: 'Under review', tone: 'warning', icon: AlertTriangle },
  rejected: { label: 'Rejected', tone: 'danger', icon: XCircle },
  failed: { label: 'Payment failed', tone: 'danger', icon: XCircle },
  cancelled: { label: 'Cancelled', tone: 'neutral', icon: XCircle },
  expired: { label: 'Ended', tone: 'neutral', icon: Clock },
  superseded: { label: 'Renewed', tone: 'neutral', icon: RefreshCw },
};

const METHODS = [
  { id: 'khalti', name: 'Khalti', icon: Wallet, description: 'Pay with your Khalti wallet', option: 'khalti' },
  { id: 'esewa', name: 'eSewa', icon: Wallet, description: 'Pay with your eSewa wallet', option: 'esewa' },
  { id: 'card', name: 'Credit / debit card', icon: CreditCard, description: 'Visa, Mastercard and others', option: 'card' },
  { id: 'bank-transfer', name: 'Bank transfer', icon: Building2, description: 'Approved by StayHaven, usually within a day', option: 'bankTransfer' },
];

const Pill = ({ status }) => {
  const entry = STATUS[status] || { label: status, tone: 'neutral', icon: Info };
  const Icon = entry.icon;
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2.5 py-1 g-small font-semibold', TONE[entry.tone])}>
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
      {entry.label}
    </span>
  );
};
Pill.propTypes = { status: PropTypes.string.isRequired };

const Banner = ({ tone, icon: Icon, title, children, role = 'status', action }) => (
  <div role={role} className={cn('rounded-(--g-radius-md) p-4 flex items-start gap-3', TONE[tone])}>
    <Icon className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
    <div className="min-w-0 flex-1">
      <p className="g-body-strong">{title}</p>
      {children && <div className="g-small mt-0.5">{children}</div>}
    </div>
    {action}
  </div>
);
Banner.propTypes = {
  tone: PropTypes.oneOf(Object.keys(TONE)).isRequired,
  icon: PropTypes.elementType.isRequired,
  title: PropTypes.node.isRequired,
  children: PropTypes.node,
  role: PropTypes.string,
  action: PropTypes.node,
};

const cycleLabel = (cycle) => (cycle === 'yearly' ? 'year' : 'month');

const errorMessage = (error, fallback) => error?.response?.data?.message || error?.message || fallback;

// ── Card form ────────────────────────────────────────────────────────────────

const CardForm = ({ price, onPaid }) => {
  const stripe = useStripe();
  const elements = useElements();
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');

  const submit = async (event) => {
    event.preventDefault();
    if (!stripe || !elements || submitting) return;
    setSubmitting(true);
    setFormError('');
    try {
      const { error, paymentIntent } = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: `${window.location.origin}/guest-dashboard/membership` },
        redirect: 'if_required',
      });
      if (error) {
        setFormError(error.message || 'Card payment failed.');
        setSubmitting(false);
        return;
      }
      if (paymentIntent?.status !== 'succeeded') {
        setFormError('The payment was not completed. You have not been charged.');
        setSubmitting(false);
        return;
      }
      await onPaid(paymentIntent.id);
    } catch (error) {
      setFormError(errorMessage(error, 'We could not confirm the payment. Check your membership before paying again.'));
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="rounded-(--g-radius-md) border border-(--g-border) bg-(--g-surface-sunken) p-4">
        <p className="flex items-center gap-2 mb-4 g-small text-(--g-text-muted)">
          <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
          Your card details are encrypted and handled directly by Stripe
        </p>
        <PaymentElement options={{ layout: { type: 'tabs', defaultCollapsed: false } }} />
      </div>
      {formError && <Banner tone="danger" icon={AlertTriangle} title="Card payment failed" role="alert">{formError}</Banner>}
      <Button type="submit" className="w-full" icon={Lock} loading={submitting} disabled={!stripe}>
        {submitting ? 'Processing…' : `Pay ${formatMoney(price)}`}
      </Button>
    </form>
  );
};
CardForm.propTypes = { price: PropTypes.number.isRequired, onPaid: PropTypes.func.isRequired };

// ── Checkout sheet ───────────────────────────────────────────────────────────

const CopyRow = ({ label, value }) => {
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(`${label} copied`);
    } catch {
      toast.info(`${label}: ${value}`);
    }
  };
  return (
    <div className="flex items-center justify-between gap-3 py-2 border-b border-(--g-border) last:border-0">
      <div className="min-w-0">
        <p className="g-small text-(--g-text-muted)">{label}</p>
        <p className="g-body-strong break-all">{value}</p>
      </div>
      <button type="button" onClick={copy} aria-label={`Copy ${label}`}
        className="shrink-0 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-(--g-radius-sm) text-(--g-primary-text) hover:bg-(--g-primary-tint)">
        <Copy className="w-4 h-4" aria-hidden="true" />
      </button>
    </div>
  );
};
CopyRow.propTypes = { label: PropTypes.string.isRequired, value: PropTypes.string.isRequired };

// Screenshot of the bank transfer. It uploads as soon as it is chosen; only
// StayHaven's team can open it, to match the transfer to the bank statement.
const TransferScreenshot = ({ value, onChange }) => {
  const [preview, setPreview] = useState(null);
  const [problem, setProblem] = useState('');
  const inputRef = useRef(null);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const clear = () => {
    setPreview(null);
    setProblem('');
    if (inputRef.current) inputRef.current.value = '';
    onChange({ id: null, uploading: false });
  };
  const choose = async (file) => {
    const bad = proofProblem(file);
    if (bad) { setProblem(bad); return; }
    setProblem('');
    setPreview(URL.createObjectURL(file));
    onChange({ id: null, uploading: true });
    try {
      onChange({ id: await uploadPaymentProof(file), uploading: false });
    } catch (e) {
      setPreview(null);
      if (inputRef.current) inputRef.current.value = '';
      setProblem((e?.response?.status < 500 && e.response?.data?.message) || 'The screenshot couldn’t be uploaded. Check your connection and try again.');
      onChange({ id: null, uploading: false });
    }
  };

  return (
    <div>
      <span className="g-body-strong block mb-1">Screenshot of the transfer</span>
      <p className="g-small text-(--g-text-muted) mb-2">The confirmation your bank app shows after sending. Only StayHaven’s team can see it.</p>
      {preview ? (
        <div className="flex items-center gap-3 rounded-(--g-radius-md) border border-(--g-border) bg-(--g-surface) p-3">
          <img src={preview} alt="Your transfer screenshot" className="w-16 h-16 object-cover rounded-(--g-radius-sm) border border-(--g-border) shrink-0" />
          <p className="g-body-strong min-w-0 flex-1 flex items-center gap-1.5">
            {value.uploading
              ? <><Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />Uploading…</>
              : <><Check className="w-4 h-4 text-(--g-success-text)" aria-hidden="true" />Attached</>}
          </p>
          <button type="button" onClick={clear} disabled={value.uploading} className="inline-flex items-center gap-1 min-h-[44px] px-2 g-small font-semibold text-(--g-primary-text)" aria-label="Remove screenshot">
            <X className="w-4 h-4" aria-hidden="true" />Remove
          </button>
        </div>
      ) : (
        <label htmlFor="membership-proof" className="inline-flex items-center gap-2 min-h-[44px] px-4 rounded-(--g-radius-sm) border border-dashed border-(--g-border-strong) cursor-pointer g-body-strong text-(--g-primary-text) hover:bg-(--g-surface-sunken)">
          <ImagePlus className="w-4 h-4" aria-hidden="true" />Attach screenshot
        </label>
      )}
      <input ref={inputRef} id="membership-proof" type="file" accept="image/jpeg,image/png,image/webp" className="sr-only"
        onChange={(e) => { const f = e.target.files?.[0]; if (f) choose(f); }} aria-describedby={problem ? 'membership-proof-error' : undefined} />
      {problem && <p id="membership-proof-error" className="g-small text-(--g-danger-text) mt-1" role="alert">{problem}</p>}
    </div>
  );
};
TransferScreenshot.propTypes = {
  value: PropTypes.shape({ id: PropTypes.string, uploading: PropTypes.bool }).isRequired,
  onChange: PropTypes.func.isRequired,
};

const CheckoutSheet = ({ plan, renewing, options, onClose, onDone }) => {
  const lock = useRef(false);
  const [method, setMethod] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [card, setCard] = useState(null); // { clientSecret, purchaseId }
  const [reference, setReference] = useState('');
  const [proof, setProof] = useState({ id: null, uploading: false });

  const available = METHODS.filter((m) => options?.[m.option]);
  const bank = options?.bankAccount;

  const choose = (id) => {
    if (busy || card) return;
    setMethod(id);
    setError('');
  };

  const start = async () => {
    if (lock.current || !method) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      if (method === 'bank-transfer') {
        const out = await purchaseMembership({ tierId: plan.id, paymentMethod: 'bank-transfer', reference, proofId: proof.id });
        toast.success('Transfer submitted. We will confirm it soon.');
        onDone(out);
        return;
      }
      if (method === 'card') {
        if (!stripePromise) throw new Error('Card payments are not available right now.');
        const out = await purchaseMembership({ tierId: plan.id, paymentMethod: 'card' });
        if (!out?.clientSecret) throw new Error('Card payment could not be started.');
        setCard({ clientSecret: out.clientSecret, purchaseId: out.purchaseId });
        return;
      }
      const key = await getCheckoutIdempotencyKey('membership', { tierId: plan.id, method });
      const out = await purchaseMembership({ tierId: plan.id, paymentMethod: method }, key);
      rememberPaymentAttempt(key, out.paymentAttemptId);
      if (out.requiresRedirect) {
        redirectToWalletPayment(out);
        return; // leaving the page; keep the lock so a second tap cannot start another payment
      }
      throw new Error(out.message || 'The payment could not be started. Check your membership before trying again.');
    } catch (err) {
      setError(errorMessage(err, 'Something went wrong. Please try again.'));
    }
    lock.current = false;
    setBusy(false);
  };

  const paid = async (paymentIntentId) => {
    await confirmMembershipCard(paymentIntentId, card.purchaseId);
    toast.success('Payment confirmed. Welcome to your membership!');
    onDone({ paid: true });
  };

  const elementsOptions = useMemo(() => (card ? { clientSecret: card.clientSecret } : undefined), [card]);
  const bankReady = method !== 'bank-transfer' || (reference.trim().length >= 4 && Boolean(proof.id) && !proof.uploading);

  return (
    <Sheet open onClose={onClose} dismissible={!busy || Boolean(card)} title={`${renewing ? 'Renew' : 'Join'} ${plan.name}`}
      description={`${formatMoneyCompact(plan.price)} per ${cycleLabel(plan.billingCycle)}`}>
      <div className="space-y-5">
        <div className="rounded-(--g-radius-md) bg-(--g-primary-tint) text-(--g-primary-text) p-4">
          <p className="g-body-strong flex items-center gap-2"><Percent className="w-4 h-4" aria-hidden="true" />
            {plan.discountPercent > 0 ? `${plan.discountPercent}% off room prices` : 'Member perks'}
          </p>
          <p className="g-small mt-1">
            {plan.discountPercent > 0 ? 'Taken off before VAT on every booking you make while your membership is active. ' : ''}
            {renewing ? 'Your new period starts when your current one ends, so no time is lost.' : `Valid for one ${cycleLabel(plan.billingCycle)} from payment.`}
          </p>
        </div>

        {card ? (
          <Elements stripe={stripePromise} options={elementsOptions}>
            <CardForm price={plan.price} onPaid={paid} />
          </Elements>
        ) : (
          <>
            {available.length === 0 ? (
              <Banner tone="warning" icon={AlertTriangle} title="Payments are unavailable right now">
                No payment method is set up at the moment. Please try again later.
              </Banner>
            ) : (
              <fieldset className="space-y-2">
                <legend className="g-body-strong mb-2">How would you like to pay?</legend>
                {available.map((m) => {
                  const Icon = m.icon;
                  const selected = method === m.id;
                  return (
                    <label key={m.id} className={cn(
                      'flex items-center gap-3 p-3 min-h-[56px] rounded-(--g-radius-md) border cursor-pointer transition-colors',
                      selected ? 'border-(--g-primary-fill) bg-(--g-primary-tint)' : 'border-(--g-border) bg-(--g-surface) hover:bg-(--g-surface-sunken)',
                    )}>
                      <input type="radio" name="membership-method" className="sr-only" checked={selected} onChange={() => choose(m.id)} />
                      <Icon className="w-5 h-5 shrink-0 text-(--g-primary-text)" aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block g-body-strong">{m.name}</span>
                        <span className="block g-small text-(--g-text-muted)">{m.description}</span>
                      </span>
                      {selected && <Check className="w-5 h-5 text-(--g-primary-text)" aria-hidden="true" />}
                    </label>
                  );
                })}
              </fieldset>
            )}

            {method === 'bank-transfer' && bank && (
              <div className="space-y-3">
                <div className="rounded-(--g-radius-md) border border-(--g-border) bg-(--g-surface-sunken) px-4">
                  <CopyRow label="Account name" value={bank.accountName} />
                  <CopyRow label="Bank" value={bank.bankName} />
                  <CopyRow label="Account number" value={bank.accountNumber} />
                  {bank.branch && <CopyRow label="Branch" value={bank.branch} />}
                  <CopyRow label="Amount to send" value={formatMoney(plan.price)} />
                </div>
                <div>
                  <label htmlFor="membership-ref" className="g-body-strong block mb-1">Transaction / reference number</label>
                  <input id="membership-ref" value={reference} maxLength={80} onChange={(e) => setReference(e.target.value.toUpperCase())}
                    placeholder="From your bank slip or app" autoComplete="off"
                    className="w-full min-h-[44px] px-3 rounded-(--g-radius-sm) border border-(--g-border-strong) bg-(--g-surface) g-body font-mono" />
                  <p className="g-small text-(--g-text-muted) mt-1">Send the exact amount first, then enter the number your bank gave you. Your membership starts once we confirm it.</p>
                </div>
                <TransferScreenshot value={proof} onChange={setProof} />
              </div>
            )}

            {error && <Banner tone="danger" icon={AlertTriangle} title="Could not continue" role="alert">{error}</Banner>}

            <Button className="w-full" onClick={start} loading={busy} disabled={!method || !bankReady || available.length === 0}
              icon={method === 'card' ? CreditCard : method === 'bank-transfer' ? Building2 : Wallet}>
              {busy ? 'Please wait…'
                : method === 'bank-transfer' ? (reference.trim().length < 4 ? 'Enter the reference number' : !proof.id ? 'Attach the screenshot to continue' : 'I have sent the money')
                  : method === 'card' ? 'Continue to card'
                    : method ? `Pay ${formatMoney(plan.price)} with ${METHODS.find((m) => m.id === method).name}` : 'Choose a payment method'}
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
};
CheckoutSheet.propTypes = {
  plan: PropTypes.object.isRequired,
  renewing: PropTypes.bool,
  options: PropTypes.object,
  onClose: PropTypes.func.isRequired,
  onDone: PropTypes.func.isRequired,
};

// ── Page ─────────────────────────────────────────────────────────────────────

// The content API wraps rows as { data: [...] } inside the axios response.
const contentRows = (response) => {
  const payload = response?.data?.data ?? response?.data ?? response;
  return Array.isArray(payload) ? payload : [];
};

const toPlan = (m) => ({
  id: String(m._id),
  name: m.tierName || 'Membership',
  price: Number(m.price) || 0,
  billingCycle: m.billingCycle === 'monthly' ? 'monthly' : 'yearly',
  discountPercent: Number(m.discountPercent) || 0,
  description: m.description || '',
  features: Array.isArray(m.features) ? m.features : [],
  highlight: m.highlightFeature || '',
  color: m.color || '',
  popular: Boolean(m.isPopular),
  order: m.displayOrder ?? 0,
});

const MembershipView = () => {
  const [params, setParams] = useSearchParams();
  const [state, setState] = useState({ loading: true, error: '', me: null, plans: [], options: null });
  const [checkout, setCheckout] = useState(null); // { plan, renewing }
  const openedFromLink = useRef(false);

  const load = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: '' }));
    try {
      const [me, plans, options] = await Promise.all([
        getMyMembership(),
        getMemberships(),
        getMembershipPaymentOptions().catch(() => ({ data: null })),
      ]);
      setState({
        loading: false, error: '', me: me.data,
        plans: contentRows(plans).map(toPlan).sort((a, b) => a.order - b.order),
        options: options.data,
      });
    } catch (error) {
      setState((s) => ({ ...s, loading: false, error: errorMessage(error, 'We could not load your membership.') }));
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const { me, plans, options, loading, error } = state;
  const active = me?.active;
  const pending = me?.pending;

  const planState = useCallback((plan) => {
    if (pending) return { disabled: true, label: 'Payment in progress' };
    if (active) {
      if (active.tierId === plan.id) return active.canRenew ? { label: 'Renew', renewing: true } : { disabled: true, label: 'Your plan' };
      return { disabled: true, label: 'Available after your plan ends' };
    }
    return { label: 'Join' };
  }, [active, pending]);

  // A link from the public Membership page opens that plan's checkout once.
  useEffect(() => {
    const wanted = params.get('plan');
    if (!wanted || openedFromLink.current || loading || error) return;
    openedFromLink.current = true;
    const plan = plans.find((p) => p.id === wanted);
    const next = new URLSearchParams(params);
    next.delete('plan');
    setParams(next, { replace: true });
    if (!plan) { toast.info('That membership plan is no longer available.'); return; }
    const s = planState(plan);
    if (s.disabled) { toast.info(s.label === 'Your plan' ? 'This is already your plan. Renewal opens in its last 30 days.' : s.label); return; }
    setCheckout({ plan, renewing: Boolean(s.renewing) });
  }, [params, setParams, plans, loading, error, planState]);

  const done = () => { setCheckout(null); load(); };

  return (
    <div className="space-y-6 pb-8">
      <PageHeader title="Membership" subtitle="Your member discount"
        actions={<Button variant="secondary" icon={RefreshCw} onClick={load} disabled={loading} aria-label="Refresh membership">Refresh</Button>} />

      {loading && !me && (
        <div className="space-y-4" aria-busy="true">
          <Skeleton className="h-32 w-full" />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"><SkeletonCard /><SkeletonCard /></div>
        </div>
      )}

      {error && !loading && (
        <Banner tone="danger" icon={AlertTriangle} title="Couldn’t load your membership" role="alert"
          action={<Button variant="dangerOutline" onClick={load}>Try again</Button>}>{error}</Banner>
      )}

      {me && (
        <>
          {active && (
            <section aria-label="Your membership" className="rounded-(--g-radius-lg) border border-(--g-border) bg-(--g-surface) p-5 shadow-(--g-shadow-sm)">
              <div className="flex items-start gap-4">
                <span className="w-12 h-12 shrink-0 rounded-(--g-radius-md) bg-(--g-primary-tint) text-(--g-primary-text) flex items-center justify-center">
                  <Crown className="w-6 h-6" aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="g-h2">{active.tierName} member</h2>
                    <Pill status="active" />
                  </div>
                  <p className="g-small text-(--g-text-muted) mt-1">
                    {active.discountPercent > 0 ? `${active.discountPercent}% off room prices, applied at checkout` : 'Member perks'}
                  </p>
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-3 mt-4">
                <div className="rounded-(--g-radius-md) bg-(--g-surface-sunken) p-3">
                  <dt className="g-small text-(--g-text-muted) flex items-center gap-1"><CalendarDays className="w-3.5 h-3.5" aria-hidden="true" /> Valid until</dt>
                  <dd className="g-body-strong mt-0.5">{formatDate(active.endsAt)}</dd>
                </div>
                <div className="rounded-(--g-radius-md) bg-(--g-surface-sunken) p-3">
                  <dt className="g-small text-(--g-text-muted)">Time left</dt>
                  <dd className="g-body-strong mt-0.5">{active.daysLeft} day{active.daysLeft === 1 ? '' : 's'}</dd>
                </div>
              </dl>
              {!active.canRenew && (
                <p className="g-small text-(--g-text-muted) mt-3">You can renew in the last 30 days of your membership. The new period is added after this one ends.</p>
              )}
            </section>
          )}

          {pending && (
            <Banner tone="warning" icon={Clock} title={pending.status === 'review' ? 'Your payment is being reviewed' : `Your ${pending.tierName} transfer is waiting for approval`}>
              {pending.status === 'review'
                ? 'We received your payment but need to check it. Please do not pay again. We will contact you.'
                : `Reference ${pending.bankReference}. We usually confirm transfers within a day. Your membership starts as soon as we do.`}
            </Banner>
          )}

          {!active && !pending && me.history?.[0]?.status === 'rejected' && (
            <Banner tone="danger" icon={XCircle} title="Your last bank transfer was not accepted" role="alert">
              {me.history[0].rejectReason || 'We could not match it to our bank statement.'} You can submit it again below.
            </Banner>
          )}

          <section aria-label="Membership plans">
            <h2 className="g-h2 mb-3">{active ? 'Plans' : 'Choose a plan'}</h2>
            {plans.length === 0 ? (
              <EmptyState icon={Crown} title="No plans yet" description="Membership plans will appear here once they are published." />
            ) : (
              <ul className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {plans.map((plan) => {
                  const s = planState(plan);
                  const unavailable = plan.price < 1;
                  return (
                    <li key={plan.id} className={cn(
                      'rounded-(--g-radius-lg) border bg-(--g-surface) p-5 flex flex-col shadow-(--g-shadow-sm)',
                      plan.popular ? 'border-(--g-primary-fill)' : 'border-(--g-border)',
                    )}>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="g-h2">{plan.name}</h3>
                        {plan.popular && <span className="rounded-full bg-(--g-primary-tint) text-(--g-primary-text) px-2.5 py-1 g-small font-semibold">Most popular</span>}
                      </div>
                      <p className="mt-2"><span className="g-money-lg text-(--g-text)">{formatMoneyCompact(plan.price)}</span>
                        <span className="g-small text-(--g-text-muted)"> / {cycleLabel(plan.billingCycle)}</span></p>
                      {plan.discountPercent > 0 && (
                        <p className="mt-2 inline-flex w-fit items-center gap-1 rounded-full bg-(--g-success-bg) text-(--g-success-text) px-2.5 py-1 g-small font-semibold">
                          <Percent className="w-3.5 h-3.5" aria-hidden="true" /> {plan.discountPercent}% off room prices
                        </p>
                      )}
                      {plan.description && <p className="g-small text-(--g-text-muted) mt-3">{plan.description}</p>}
                      {plan.features.length > 0 && (
                        <ul className="mt-3 space-y-2 flex-1">
                          {plan.features.map((feature) => (
                            <li key={feature} className="flex items-start gap-2 g-small">
                              <Check className="w-4 h-4 shrink-0 mt-0.5 text-(--g-success-text)" aria-hidden="true" />
                              <span>{feature}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      <Button className="mt-4 w-full" disabled={s.disabled || unavailable}
                        onClick={() => setCheckout({ plan, renewing: Boolean(s.renewing) })}>
                        {unavailable ? 'Not available online' : s.label}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {me.history?.length > 0 && (
            <section aria-label="Membership history">
              <h2 className="g-h2 mb-3">History</h2>
              <ul className="rounded-(--g-radius-lg) border border-(--g-border) bg-(--g-surface) divide-y divide-(--g-border)">
                {me.history.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 p-4">
                    <div className="min-w-0">
                      <p className="g-body-strong">{p.tierName}</p>
                      <p className="g-small text-(--g-text-muted)">
                        {formatMoneyCompact(p.price)} · {formatDate(p.createdAt)}{p.endsAt && p.status !== 'rejected' ? ` · until ${formatDate(p.endsAt)}` : ''}
                      </p>
                    </div>
                    <Pill status={p.status} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {checkout && <CheckoutSheet plan={checkout.plan} renewing={checkout.renewing} options={options} onClose={() => setCheckout(null)} onDone={done} />}
    </div>
  );
};

export default MembershipView;
