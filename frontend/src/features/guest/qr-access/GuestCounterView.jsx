import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'react-toastify';
import { showOrderStatusNotice } from './orderStatusNotice';
import { X, Star, CheckCircle2 } from 'lucide-react';
import { useSocket } from '../../../core/context/SocketContext';
import { getGuestMenu, createGuestOrder, getGuestOrderStatus } from '../../../core/api/services/guestQr.service';
import { openCounter, cancelCounterOrder, submitCounterFeedback } from '../../../core/api/services/counterOrders.service';
import {
  clearActiveQrVisit,
  clearQrAutoResumePause,
  generateIdempotencyKey,
  getOrCreateGuestSessionId,
  pauseQrAutoResume,
  readQrCart,
  rememberedGuestName,
  rememberGuestName,
  saveActiveQrVisit,
  writeQrCart,
} from './guestSession';
import { formatMoney } from '../dashboard/utils/format';
import '../dashboard/styles/guest-tokens.css';
import './GuestQR.css';

/**
 * Counter QR: a walk-in customer orders takeaway (or to eat here without a
 * table) from their phone. No account, no app. Three steps: choose how you
 * eat, pick dishes, give a name. The order then waits for the counter to
 * confirm it (when they pay or show the pickup number) before it is cooked.
 */

const STEPS = [
  { key: 'waiting', label: 'Show your number at the counter' },
  { key: 'confirmed', label: 'Order confirmed' },
  { key: 'preparing', label: 'Being prepared' },
  { key: 'ready', label: 'Ready to collect' },
  { key: 'delivered', label: 'Collected' },
];
const stepOf = (order) => {
  if (!order) return 'waiting';
  if (order.awaitingCounter) return 'waiting';
  if (order.status === 'pending') return 'confirmed';
  return order.status;
};
const FINISHED = ['delivered', 'cancelled'];
const NUDGE_AFTER_MS = 15 * 60 * 1000;
const RATING_LABELS = ['', 'Needs improvement', 'Fair', 'Good', 'Very good', 'Loved it!'];
const FEEDBACK_TAGS = ['Delicious food', 'Quick service', 'Hot & fresh', 'Friendly staff'];

const orderKey = (token) => `counterOrder_${token}`;
const cartKey = (token) => `counterCart_${token}`;
const readJson = (storage, key, fallback) => {
  try { const raw = storage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
};
const writeJson = (storage, key, value) => {
  try { if (value == null) storage.removeItem(key); else storage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
};

// A short two-tone chime for "ready" (no audio file to download).
const chime = () => {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [880, 1175].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      osc.connect(gain);
      gain.connect(ctx.destination);
      const at = ctx.currentTime + i * 0.25;
      gain.gain.setValueAtTime(0.0001, at);
      gain.gain.exponentialRampToValueAtTime(0.3, at + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.22);
      osc.start(at);
      osc.stop(at + 0.24);
    });
  } catch {
    // no sound available
  }
};

export default function GuestCounterView() {
  const { token } = useParams();
  const navigate = useNavigate();
  const { socket, subscribe } = useSocket();
  const guestSessionId = useRef(getOrCreateGuestSessionId()).current;
  const pendingKey = useRef(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [hotel, setHotel] = useState(null);
  const [open, setOpen] = useState(true);
  const [view, setView] = useState('home');
  const [mode, setMode] = useState('takeaway');
  const [menu, setMenu] = useState([]);
  const [categories, setCategories] = useState(['All']);
  const [menuError, setMenuError] = useState('');
  const [menuLoading, setMenuLoading] = useState(false);
  const [category, setCategory] = useState('All');
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState(() => readQrCart(cartKey(token)));
  const [name, setName] = useState(rememberedGuestName);
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [placing, setPlacing] = useState(false);
  const [order, setOrder] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [hoverRating, setHoverRating] = useState(0);
  const [selectedTags, setSelectedTags] = useState([]);
  const [feedbackComment, setFeedbackComment] = useState('');
  const [feedbackSubmitted, setFeedbackSubmitted] = useState(false);
  const [submittingFeedback, setSubmittingFeedback] = useState(false);
  const lastStep = useRef(null);
  const cancelledHere = useRef(false);

  // Open the counter QR, and pick up an order placed earlier on this phone.
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await openCounter(token, guestSessionId);
        if (!alive) return;
        const hotelInfo = res.data.hotel;
        setHotel(hotelInfo);
        setOpen(res.data.open);

        // Prefer server-resolved activeOrder for this device (works even if localStorage
        // orderKey was cleared or user re-scanned the QR from browser/PWA).
        let restored = res.data.activeOrder || null;
        if (!restored) {
          const saved = readJson(localStorage, orderKey(token), null);
          if (saved?.orderId) {
            try {
              const s = await getGuestOrderStatus(saved.orderId, guestSessionId);
              const recent = Date.now() - new Date(s.order.createdAt).getTime() < 6 * 3600 * 1000;
              if (s.order && recent && !(FINISHED.includes(s.order.status) && Date.now() - new Date(s.order.updatedAt).getTime() > 30 * 60 * 1000)) {
                restored = s.order;
              }
            } catch {
              writeJson(localStorage, orderKey(token), null);
            }
          }
        }
        if (alive && restored) {
          writeJson(localStorage, orderKey(token), { orderId: restored._id });
          setOrder(restored);
          setView('tracking');
          if (!FINISHED.includes(restored.status)) {
            saveActiveQrVisit({
              kind: 'counter',
              route: `/guest/counter/${token}`,
              hotelName: hotelInfo?.name || '',
              orderId: restored._id,
              orderNumber: restored.orderNumber,
              pickupMode: restored.pickupMode || 'takeaway',
              awaitingCounter: Boolean(restored.awaitingCounter),
              status: restored.status,
              inProgress: true,
            });
          } else {
            clearActiveQrVisit();
          }
        }
      } catch (err) {
        if (alive) setError(err?.message || 'This QR code could not be opened.');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [token, guestSessionId]);

  useEffect(() => { writeQrCart(cartKey(token), cart); }, [cart, token]);

  // Live updates for this phone's order (socket), with a slow poll as a fallback.
  useEffect(() => {
    if (socket && guestSessionId) socket.emit('join-guest-session', guestSessionId);
  }, [socket, guestSessionId]);

  const refreshOrder = useCallback(async () => {
    if (!order?._id) return;
    try {
      const s = await getGuestOrderStatus(order._id, guestSessionId);
      if (s?.order) {
        setOrder(s.order);
        if (FINISHED.includes(s.order.status)) {
          clearActiveQrVisit();
        } else {
          saveActiveQrVisit({
            kind: 'counter',
            route: `/guest/counter/${token}`,
            hotelName: hotel?.name || '',
            orderId: s.order._id,
            orderNumber: s.order.orderNumber,
            pickupMode: s.order.pickupMode || 'takeaway',
            awaitingCounter: Boolean(s.order.awaitingCounter),
            status: s.order.status,
            inProgress: true,
          });
        }
      }
    } catch {
      // keep showing the last known state
    }
  }, [order?._id, guestSessionId, token, hotel?.name]);

  useEffect(() => {
    if (!subscribe) return undefined;
    return subscribe('order-status-update', (data) => {
      if (data?.orderId && order?._id && String(data.orderId) === String(order._id)) refreshOrder();
    });
  }, [subscribe, order?._id, refreshOrder]);

  const step = stepOf(order);
  const finished = order && FINISHED.includes(order.status);
  useEffect(() => {
    if (view !== 'tracking' || !order || finished) return undefined;
    const poll = setInterval(refreshOrder, 15000);
    const tick = setInterval(() => setNow(Date.now()), 30000);
    return () => { clearInterval(poll); clearInterval(tick); };
  }, [view, order, finished, refreshOrder]);

  // Keep the screen on while waiting, and make "ready" impossible to miss.
  useEffect(() => {
    if (view !== 'tracking' || finished || !navigator.wakeLock) return undefined;
    let lock = null;
    navigator.wakeLock.request('screen').then((l) => { lock = l; }).catch(() => {});
    return () => { lock?.release?.().catch?.(() => {}); };
  }, [view, finished]);

  useEffect(() => {
    if (!order) return;
    if (step === 'ready' && lastStep.current && lastStep.current !== 'ready') {
      chime();
      navigator.vibrate?.([400, 150, 400, 150, 400]);
      toast.success('Your order is ready! Collect it at the counter.', { autoClose: 8000 });
    }
    if (order.status === 'cancelled' && lastStep.current && lastStep.current !== 'cancelled') {
      navigator.vibrate?.(300);
    }
    const nowStep = order.status === 'cancelled' ? 'cancelled' : step;
    if (lastStep.current && lastStep.current !== nowStep && nowStep !== 'ready' && !(nowStep === 'cancelled' && cancelledHere.current)) {
      showOrderStatusNotice({
        kind: order.pickupMode === 'eatHere' ? 'eatHere' : 'takeaway',
        status: nowStep,
        orderNumber: order.orderNumber,
      });
    }
    lastStep.current = order.status === 'cancelled' ? 'cancelled' : step;
  }, [order, step]);

  const loadMenu = async () => {
    if (menu.length || !hotel) return;
    setMenuLoading(true);
    setMenuError('');
    try {
      const res = await getGuestMenu(hotel._id);
      setMenu(res.menuItems || []);
      setCategories(['All', ...(res.categories || [])]);
    } catch (err) {
      setMenuError(err?.message || 'Could not load the menu.');
    } finally {
      setMenuLoading(false);
    }
  };

  const start = (how) => {
    setMode(how);
    setView('menu');
    loadMenu();
  };

  const qty = (id) => cart.find((c) => c.menuItem === id)?.quantity || 0;
  const add = (item) => {
    if (!item.isAvailable) return;
    setCart((c) => (c.some((x) => x.menuItem === item._id)
      ? c.map((x) => (x.menuItem === item._id ? { ...x, quantity: Math.min(20, x.quantity + 1) } : x))
      : [...c, { menuItem: item._id, name: item.name, price: item.price, quantity: 1 }]));
  };
  const remove = (id) => setCart((c) => c.flatMap((x) => (x.menuItem !== id ? [x] : x.quantity > 1 ? [{ ...x, quantity: x.quantity - 1 }] : [])));
  const count = cart.reduce((n, c) => n + c.quantity, 0);
  const total = cart.reduce((n, c) => n + c.price * c.quantity, 0);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return menu.filter((m) => (category === 'All' || m.category === category)
      && (!q || `${m.name} ${m.description || ''}`.toLowerCase().includes(q)));
  }, [menu, category, search]);

  const place = async () => {
    if (name.trim().length < 2) {
      toast.error('Please write your name, so we can call you when it’s ready');
      document.getElementById('counter-name')?.focus();
      return;
    }
    if (!cart.length) return;
    if (!pendingKey.current) pendingKey.current = generateIdempotencyKey();
    setPlacing(true);
    try {
      const res = await createGuestOrder({
        hotelId: hotel._id,
        orderType: 'takeaway',
        counterToken: token,
        pickupMode: mode,
        customerName: name.trim(),
        customerPhone: phone.trim(),
        notes: notes.trim(),
        guestSessionId,
        idempotencyKey: pendingKey.current,
        items: cart.map((c) => ({ menuItem: c.menuItem, quantity: c.quantity })),
      });
      pendingKey.current = null;
      rememberGuestName(name);
      writeJson(localStorage, orderKey(token), { orderId: res.order._id });
      clearQrAutoResumePause();
      saveActiveQrVisit({
        kind: 'counter',
        route: `/guest/counter/${token}`,
        hotelName: hotel?.name || '',
        orderId: res.order._id,
        orderNumber: res.order.orderNumber,
        pickupMode: res.order.pickupMode || mode,
        awaitingCounter: Boolean(res.order.awaitingCounter),
        status: res.order.status,
        inProgress: true,
      });
      setOrder({ ...res.order, createdAt: res.order.createdAt || new Date().toISOString() });
      setCart([]);
      setView('tracking');
      window.scrollTo(0, 0);
    } catch (err) {
      // A refused order (4xx) gets a fresh key next time; a network failure keeps
      // the same key so a retry can't create a second order.
      if (err?.status >= 400 && err?.status < 500) pendingKey.current = null;
      if (err?.code === 'COUNTER_PAUSED') setOpen(false);
      toast.error(err?.message || 'Could not place the order. Please try again.');
    } finally {
      setPlacing(false);
    }
  };

  const cancel = async () => {
    if (!order) return;
    setCancelling(true);
    cancelledHere.current = true;
    try {
      await cancelCounterOrder(order._id, guestSessionId);
      await refreshOrder();
      toast.info('Order cancelled');
    } catch (err) {
      cancelledHere.current = false;
      toast.error(err?.message || 'Could not cancel. Please ask at the counter.');
      refreshOrder();
    } finally {
      setCancelling(false);
    }
  };

  useEffect(() => {
    if (!feedbackOpen) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setFeedbackOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [feedbackOpen]);

  const openFeedbackModal = () => {
    setHoverRating(0);
    setFeedbackOpen(true);
  };

  const toggleFeedbackTag = (tag) => {
    setSelectedTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]));
  };

  const submitFeedback = async (e) => {
    e.preventDefault();
    if (rating < 1 || submittingFeedback || !order?._id) return;
    setSubmittingFeedback(true);
    try {
      await submitCounterFeedback(order._id, {
        guestSessionId,
        rating,
        tags: selectedTags,
        comment: feedbackComment.trim(),
      });
      setFeedbackSubmitted(true);
    } catch (err) {
      toast.error(err?.message || 'Could not send feedback right now. Please try again.');
    } finally {
      setSubmittingFeedback(false);
    }
  };

  const orderAgain = () => {
    writeJson(localStorage, orderKey(token), null);
    clearActiveQrVisit();
    setOrder(null);
    setFeedbackOpen(false);
    setRating(0);
    setHoverRating(0);
    setSelectedTags([]);
    setFeedbackComment('');
    setFeedbackSubmitted(false);
    setSubmittingFeedback(false);
    lastStep.current = null;
    setView('home');
  };

  // Done with this order: forget it on this phone and say goodbye. A web page
  // can't shut its own tab, so the person closes the page themselves.
  const closeOrder = () => {
    writeJson(localStorage, orderKey(token), null);
    clearActiveQrVisit();
    setOrder(null);
    setFeedbackOpen(false);
    lastStep.current = null;
    setView('closed');
  };

  const leaveToHome = () => {
    pauseQrAutoResume();
    navigate('/');
  };

  // ── States ────────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="guestPortal guest-container">
        <div className="guest-card"><div className="guest-loading"><div className="guest-loading-spinner" /><p className="guest-loading-text" role="status">Opening the menu…</p></div></div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="guestPortal guest-container">
        <div className="guest-card">
          <div className="guest-error">
            <div className="guest-error-icon" aria-hidden="true">❌</div>
            <h2>We couldn’t open this QR code</h2>
            <p>{error}</p>
            <p>Please order at the counter.</p>
          </div>
        </div>
      </div>
    );
  }

  const header = (
    <div className="guest-header">
      {hotel?.logo
        ? <img className="guest-counter-logo" src={hotel.logo} alt="" />
        : <div className="guest-header-icon" aria-hidden="true">🥡</div>}
      <h1>{hotel?.name}</h1>
      {(hotel?.location?.address || hotel?.location?.city) && (
        <p>{hotel.location.address && hotel.location.city && hotel.location.address.toLowerCase().includes(hotel.location.city.toLowerCase())
          ? hotel.location.address
          : [hotel.location.address, hotel.location.city].filter(Boolean).join(', ')}</p>
      )}
    </div>
  );

  // ── Tracking ──────────────────────────────────────────────────────────────
  if (view === 'tracking' && order) {
    const cancelled = order.status === 'cancelled';
    const index = STEPS.findIndex((s) => s.key === step);
    const waitedLong = order.awaitingCounter && now - new Date(order.createdAt).getTime() > NUDGE_AFTER_MS;
    let headline = 'Show this number at the counter';
    let detail = 'Pay at the counter and show this number. Then we start cooking.';
    if (cancelled) { headline = 'Order cancelled'; detail = order.cancellationReason || 'This order was cancelled.'; }
    else if (step === 'confirmed' || step === 'preparing') { headline = 'We’re making your food'; detail = 'Keep this page open. Your phone will ring and buzz when it’s ready.'; }
    else if (step === 'ready') { headline = 'Ready! Collect it at the counter'; detail = 'Show this number at the counter.'; }
    else if (step === 'delivered') { headline = 'Enjoy your meal'; detail = 'Thank you for ordering.'; }

    const activeStars = hoverRating || rating;

    return (
      <div className="guestPortal guest-container">
        <div className="guest-card guest-counter-track">
          {(cancelled || step === 'delivered') && (
            <button
              type="button"
              className="guest-track-close-btn"
              onClick={closeOrder}
              aria-label="Close"
              title="Close"
            >
              <X size={20} aria-hidden="true" />
            </button>
          )}
          <p className="guest-sr-only" role="status" aria-live="assertive">{headline}. Pickup number {order.orderNumber}.</p>
          <p className="guest-counter-hotel">{hotel?.name}</p>
          <div className={`guest-pickup ${step === 'ready' ? 'guest-pickup--ready' : ''} ${cancelled ? 'guest-pickup--cancelled' : ''}`}>
            <span className="guest-pickup__label">Pickup number</span>
            <span className="guest-pickup__number">{order.orderNumber}</span>
            <span className="guest-pickup__mode">{order.pickupMode === 'eatHere' ? '🍽️ Eat here' : '🥡 Take away'}</span>
          </div>
          <h2 className="guest-counter-headline">{headline}</h2>
          <p className="guest-counter-detail">{detail}</p>
          {waitedLong && <p className="guest-counter-nudge">Still waiting? Please show this number to the staff at the counter.</p>}

          {!cancelled && (
            <ol className="guest-status-timeline">
              {STEPS.map((s, i) => (
                <li key={s.key} className={['guest-status-item', i < index ? 'completed' : '', i === index ? 'active' : '', i > index ? 'pending' : ''].join(' ').trim()}>
                  <div className="guest-status-dot" aria-hidden="true">{i < index ? '✓' : i + 1}</div>
                  <div className="guest-status-content"><h4 className="guest-status-title">{s.label}</h4></div>
                </li>
              ))}
            </ol>
          )}

          <div className="guest-counter-items">
            {(order.items || []).map((it, i) => (
              <div className="guest-order-item" key={`${it.name}-${i}`}>
                <div className="guest-order-item-qty">{it.quantity}×</div>
                <span className="guest-order-item-name">{it.name}</span>
                <span className="guest-order-item-price">{formatMoney(it.price * it.quantity)}</span>
              </div>
            ))}
            <div className="guest-summary-row guest-counter-total"><span>Items total</span><span>{formatMoney(order.totalPrice)}</span></div>
          </div>

          {order.awaitingCounter && !cancelled && (
            <button type="button" className="guest-help-link" onClick={cancel} disabled={cancelling}>
              {cancelling ? 'Cancelling…' : 'Made a mistake? Cancel this order'}
            </button>
          )}
          {!cancelled && step !== 'delivered' && (
            <button type="button" className="guest-help-link" onClick={leaveToHome}>
              Browse StayHaven while you wait
            </button>
          )}
          {(cancelled || step === 'delivered') && (
            <>
              {!cancelled && (
                <p className="guest-counter-detail" style={{ marginTop: '10px', marginBottom: 0 }}>
                  {order.paymentStatus === 'paid'
                    ? 'Paid at the counter.'
                    : 'Please settle your bill with staff at the counter when collecting.'}
                </p>
              )}
              <div className="guest-counter-end">
                <button type="button" className="guest-place-order-btn" onClick={orderAgain}>Order again</button>
                {!cancelled && (
                  <button
                    type="button"
                    className={`guest-pay-bill-btn${feedbackSubmitted ? ' guest-pay-bill-btn--done' : ''}`}
                    onClick={openFeedbackModal}
                  >
                    {feedbackSubmitted ? (
                      <>
                        <CheckCircle2 size={18} aria-hidden="true" />
                        <span>Thanks for your rating!</span>
                      </>
                    ) : (
                      <>
                        <Star size={18} aria-hidden="true" />
                        <span>Rate your order</span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </>
          )}
        </div>

        {feedbackOpen && (
          <div
            className="guest-feedback-backdrop"
            role="presentation"
            onClick={() => setFeedbackOpen(false)}
          >
            <div
              className="guest-feedback-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="guest-feedback-title"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className="guest-feedback-close"
                onClick={() => setFeedbackOpen(false)}
                aria-label="Close feedback modal"
              >
                <X size={20} aria-hidden="true" />
              </button>

              {feedbackSubmitted ? (
                <div className="guest-feedback-thanks">
                  <div className="guest-feedback-thanks-icon" aria-hidden="true">
                    <CheckCircle2 size={34} />
                  </div>
                  <h3 id="guest-feedback-title" className="guest-feedback-title">Thank you for your feedback!</h3>
                  <div className="guest-feedback-summary-stars" aria-label={`You rated ${rating} out of 5 stars`}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Star
                        key={n}
                        size={22}
                        className={n <= rating ? 'guest-star-filled' : 'guest-star-empty'}
                        fill={n <= rating ? 'currentColor' : 'none'}
                        aria-hidden="true"
                      />
                    ))}
                  </div>
                  <p className="guest-feedback-subtitle">
                    We appreciate you dining with {hotel?.name || 'us'}. We hope to serve you again soon!
                  </p>
                  <button
                    type="button"
                    className="guest-place-order-btn guest-feedback-submit"
                    onClick={() => setFeedbackOpen(false)}
                  >
                    Done
                  </button>
                </div>
              ) : (
                <form onSubmit={submitFeedback} className="guest-feedback-form">
                  <span className="guest-feedback-badge">
                    {order.paymentStatus === 'paid' ? 'Paid at Counter' : 'Order Collected'}
                  </span>
                  <h3 id="guest-feedback-title" className="guest-feedback-title">Give your feedback</h3>
                  <p className="guest-feedback-subtitle">
                    How was your meal{hotel?.name ? ` at ${hotel.name}` : ''}? Tap a star to rate your experience.
                  </p>

                  <div
                    className="guest-feedback-stars"
                    role="group"
                    aria-label="Star rating"
                    onMouseLeave={() => setHoverRating(0)}
                  >
                    {[1, 2, 3, 4, 5].map((star) => {
                      const filled = star <= activeStars;
                      return (
                        <button
                          key={star}
                          type="button"
                          className={`guest-star-btn${filled ? ' active' : ''}`}
                          onClick={() => setRating(star)}
                          onMouseEnter={() => setHoverRating(star)}
                          aria-label={`Rate ${star} out of 5 stars`}
                          aria-pressed={rating === star}
                        >
                          <Star
                            size={32}
                            fill={filled ? 'currentColor' : 'none'}
                            strokeWidth={1.8}
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })}
                  </div>

                  <p className="guest-feedback-rating-label" aria-live="polite">
                    {activeStars > 0 ? RATING_LABELS[activeStars] : 'Select a rating'}
                  </p>

                  <div className="guest-feedback-tags" role="group" aria-label="What stood out?">
                    {FEEDBACK_TAGS.map((tag) => {
                      const selected = selectedTags.includes(tag);
                      return (
                        <button
                          key={tag}
                          type="button"
                          className={`guest-feedback-tag${selected ? ' selected' : ''}`}
                          onClick={() => toggleFeedbackTag(tag)}
                          aria-pressed={selected}
                        >
                          {tag}
                        </button>
                      );
                    })}
                  </div>

                  <textarea
                    className="guest-form-textarea guest-feedback-textarea"
                    rows={3}
                    maxLength={300}
                    placeholder="Anything else you'd like to share? (optional)"
                    value={feedbackComment}
                    onChange={(e) => setFeedbackComment(e.target.value)}
                    aria-label="Additional feedback"
                  />

                  <button
                    type="submit"
                    className="guest-place-order-btn guest-feedback-submit"
                    disabled={rating < 1 || submittingFeedback}
                  >
                    {submittingFeedback ? 'Sending…' : 'Submit Feedback'}
                  </button>
                  <button
                    type="button"
                    className="guest-feedback-skip"
                    onClick={() => setFeedbackOpen(false)}
                  >
                    Skip for now
                  </button>
                </form>
              )}
            </div>
          </div>
        )}
      </div>
    );
  }

  // ── Closed: all done ──────────────────────────────────────────────────────
  if (view === 'closed') {
    return (
      <div className="guestPortal guest-container">
        <div className="guest-card">
          {header}
          <div className="guest-counter-closed">
            <h2 className="guest-counter-headline">Thank you for visiting</h2>
            <p className="guest-counter-detail">You can close this page now.</p>
            <button type="button" className="guest-help-link" onClick={orderAgain}>Order something else</button>
          </div>
        </div>
      </div>
    );
  }

  // ── Home: how do you want to eat? ─────────────────────────────────────────
  if (view === 'home') {
    return (
      <div className="guestPortal guest-container">
        <div className="guest-card">
          {header}
          {!open ? (
            <div className="guest-counter-paused" role="status">
              <h2>Please order at the counter</h2>
              <p>Ordering by phone is paused right now. The staff at the counter will take your order.</p>
            </div>
          ) : (
            <div className="guest-counter-start">
              <h2>How would you like your food?</h2>
              <button type="button" className="guest-choice" onClick={() => start('takeaway')}>
                <span className="guest-choice__icon" aria-hidden="true">🥡</span>
                <span><strong>Take away</strong><small>We pack it for you to take</small></span>
              </button>
              <button type="button" className="guest-choice" onClick={() => start('eatHere')}>
                <span className="guest-choice__icon" aria-hidden="true">🍽️</span>
                <span><strong>Eat here</strong><small>Find a seat. We call your number</small></span>
              </button>
              <p className="guest-counter-promise">No app. No login. You pay at the counter.</p>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── Menu ──────────────────────────────────────────────────────────────────
  if (view === 'menu') {
    return (
      <div className="guestPortal guest-menu-container">
        <div className="guest-menu-header">
          <div className="guest-menu-header-top">
            <button type="button" className="guest-back-btn" onClick={() => setView('home')} aria-label="Back"><span aria-hidden="true">←</span></button>
            <div className="guest-menu-title">
              <h2>Menu</h2>
              <p>{hotel?.name} · {mode === 'eatHere' ? 'Eat here' : 'Take away'}</p>
            </div>
          </div>
          <div className="guest-menu-search">
            <label className="guest-sr-only" htmlFor="counter-search">Search the menu</label>
            <input id="counter-search" type="search" className="guest-form-input" placeholder="Search dishes…" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="guest-category-tabs g-scroll-x">
            {categories.map((c) => (
              <button key={c} type="button" className={`guest-category-tab ${category === c ? 'active' : ''}`} onClick={() => setCategory(c)} aria-pressed={category === c}>{c}</button>
            ))}
          </div>
        </div>

        {menuLoading && <div className="guest-loading"><div className="guest-loading-spinner" /><p className="guest-loading-text" role="status">Loading the menu…</p></div>}
        {menuError && (
          <div className="guest-error">
            <p>{menuError}</p>
            <button type="button" className="guest-error-btn" onClick={() => { setMenu([]); loadMenu(); }}>Try again</button>
          </div>
        )}
        {!menuLoading && !menuError && shown.length === 0 && (
          <div className="guest-empty-cart"><p>{menu.length ? 'Nothing matches your search.' : 'The menu is empty right now. Please order at the counter.'}</p></div>
        )}

        <div className="guest-menu-grid">
          {shown.map((item) => {
            const n = qty(item._id);
            const unavailable = !item.isAvailable;
            return (
              <div key={item._id} className={`guest-menu-item${unavailable ? ' unavailable' : ''}`}>
                {unavailable && <span className="guest-sold-out-badge">Sold out</span>}
                {item.image
                  ? <img src={item.image} alt={item.name} className="guest-menu-item-image" loading="lazy" />
                  : <div className="guest-menu-item-image guest-menu-item-image--placeholder" aria-hidden="true">🍲</div>}
                <div className="guest-menu-item-content">
                  <div className="guest-menu-item-header">
                    <h4 className="guest-menu-item-name">{item.name}</h4>
                    {item.isVeg !== undefined && (
                      <div className={`guest-menu-item-veg ${item.isVeg ? 'veg' : 'non-veg'}`} role="img" aria-label={item.isVeg ? 'Vegetarian' : 'Non-vegetarian'} />
                    )}
                  </div>
                  {item.description && <p className="guest-menu-item-desc">{item.description}</p>}
                  <div className="guest-menu-item-footer">
                    <span className="guest-menu-item-price">{formatMoney(item.price)}</span>
                    <div className="guest-menu-item-add">
                      {n === 0 ? (
                        <button type="button" className="guest-add-btn" onClick={() => add(item)} disabled={unavailable} aria-label={unavailable ? `${item.name} is sold out` : `Add ${item.name}`}>Add</button>
                      ) : (
                        <div className="guest-qty-control">
                          <button type="button" className="guest-qty-btn" onClick={() => remove(item._id)} aria-label={`One less ${item.name}`}><span aria-hidden="true">−</span></button>
                          <span className="guest-qty-value" aria-live="polite">{n}</span>
                          <button type="button" className="guest-qty-btn" onClick={() => add(item)} aria-label={`One more ${item.name}`}><span aria-hidden="true">+</span></button>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {count > 0 && (
          <div className="guest-cart-footer">
            <div className="guest-cart-info">
              <p className="guest-cart-count">{count} {count === 1 ? 'item' : 'items'}</p>
              <p className="guest-cart-total">{formatMoney(total)}</p>
            </div>
            <button type="button" className="guest-cart-btn" onClick={() => { setView('checkout'); window.scrollTo(0, 0); }}>Next</button>
          </div>
        )}
      </div>
    );
  }

  // ── Checkout ──────────────────────────────────────────────────────────────
  return (
    <div className="guestPortal guest-checkout">
      <div className="guest-checkout-header">
        <button type="button" className="guest-back-btn" onClick={() => setView('menu')} aria-label="Back to menu"><span aria-hidden="true">←</span></button>
        <h2 className="guest-checkout-title">Your order</h2>
      </div>

      {cart.length === 0 ? (
        <div className="guest-empty-cart">
          <p>Nothing added yet.</p>
          <button type="button" className="guest-error-btn" onClick={() => setView('menu')}>Back to the menu</button>
        </div>
      ) : (
        <>
          <div className="guest-mode-switch" role="radiogroup" aria-label="How you eat">
            {[['takeaway', '🥡 Take away'], ['eatHere', '🍽️ Eat here']].map(([value, label]) => (
              <button key={value} type="button" role="radio" aria-checked={mode === value} className={`guest-mode-switch__btn ${mode === value ? 'active' : ''}`} onClick={() => setMode(value)}>{label}</button>
            ))}
          </div>

          <div className="guest-order-items">
            {cart.map((c) => (
              <div className="guest-order-item" key={c.menuItem}>
                <div className="guest-qty-control guest-qty-control--small">
                  <button type="button" className="guest-qty-btn" onClick={() => remove(c.menuItem)} aria-label={`One less ${c.name}`}><span aria-hidden="true">−</span></button>
                  <span className="guest-qty-value">{c.quantity}</span>
                  <button type="button" className="guest-qty-btn" onClick={() => add({ _id: c.menuItem, name: c.name, price: c.price, isAvailable: true })} aria-label={`One more ${c.name}`}><span aria-hidden="true">+</span></button>
                </div>
                <span className="guest-order-item-name">{c.name}</span>
                <span className="guest-order-item-price">{formatMoney(c.price * c.quantity)}</span>
              </div>
            ))}
          </div>

          <div className="guest-form">
            <div className="guest-form-group">
              <label className="guest-form-label" htmlFor="counter-name">Your name</label>
              <input id="counter-name" className="guest-form-input guest-form-input--big" autoComplete="given-name" maxLength={60} placeholder="We call this name when it’s ready" value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="guest-form-group">
              <label className="guest-form-label" htmlFor="counter-phone">Phone number (optional)</label>
              <input id="counter-phone" type="tel" inputMode="tel" className="guest-form-input" autoComplete="tel" maxLength={20} placeholder="Only if you want a call" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </div>
            <div className="guest-form-group">
              <label className="guest-form-label" htmlFor="counter-notes">Anything we should know? (optional)</label>
              <textarea id="counter-notes" className="guest-form-textarea" maxLength={500} placeholder="Less spicy, no onion, allergies…" value={notes} onChange={(e) => setNotes(e.target.value)} />
            </div>
          </div>

          <div className="guest-order-summary">
            <div className="guest-summary-row"><span>Total</span><span>{formatMoney(total)}</span></div>
            <p className="guest-summary-note">Any service charge and VAT are added on your bill at the counter.</p>
          </div>

          <button type="button" className="guest-place-order-btn" onClick={place} disabled={placing}>
            {placing ? 'Sending…' : `Place order • ${formatMoney(total)}`}
          </button>
          <p className="guest-payment-note">You pay at the counter. We start cooking once the counter confirms your order.</p>
          <p className="guest-payment-note">Prefer to order with a person? Just go to the counter.</p>
        </>
      )}
    </div>
  );
}
