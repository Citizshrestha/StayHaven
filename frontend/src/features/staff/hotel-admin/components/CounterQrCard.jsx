import React, { useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';
import { Download, Pause, Play, Printer, RefreshCw, ShoppingBag } from 'lucide-react';
import { Button, ConfirmModal, Skeleton } from './ui';
import { getCounterQr, createCounterQr, setCounterQrActive } from '../../../../core/api/services/counterOrders.service';
import { downloadQrImage, printQrSheet, ORDER_HINTS } from '../utils/qr';
import './CounterQrCard.css';

const POSTER_STEPS = ['Scan', 'Choose your food', 'Pay at the counter'];

/**
 * One QR for the counter or entrance: walk-in customers order takeaway (or to
 * eat here without a table) from their phone. Their orders wait in "Takeaway
 * to confirm" on the Orders, reception and waiter screens.
 */
export default function CounterQrCard({ hotelId, hotelName }) {
  const [qr, setQr] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | hidden | error
  const [busy, setBusy] = useState('');
  const [confirmRegen, setConfirmRegen] = useState(false);

  const load = useCallback(async () => {
    if (!hotelId) return;
    try {
      const res = await getCounterQr(hotelId);
      setQr(res.data);
      setState('ready');
    } catch (err) {
      // Staff who can't manage it (403) simply don't see the card.
      setState(err?.status === 403 ? 'hidden' : 'error');
    }
  }, [hotelId]);

  useEffect(() => { setState('loading'); load(); }, [load]);

  const run = async (kind, fn) => {
    setBusy(kind);
    try {
      const res = await fn();
      setQr(res.data);
      toast.success(res.message);
    } catch (err) {
      toast.error(err?.message || 'Something went wrong');
    } finally {
      setBusy('');
      setConfirmRegen(false);
    }
  };

  if (state === 'hidden' || !hotelId) return null;

  const print = () => printQrSheet({
    items: [{ label: 'Order here', image: qr.image }],
    hotelName: hotelName || qr.hotelName,
    hint: ORDER_HINTS,
    steps: POSTER_STEPS,
    poster: true,
    title: 'Counter QR',
  });

  return (
    <section className="ha-card ha-card--pad cqr" aria-labelledby="cqr-title">
      <div className="cqr__intro">
        <span className="cqr__icon" aria-hidden="true"><ShoppingBag size={20} /></span>
        <div>
          <h2 id="cqr-title" className="cqr__title">Counter QR for takeaway</h2>
          <p className="cqr__sub">
            Put this at the counter or entrance. Walk-in customers scan it, choose take away or eat here, and order without an app or login.
            Their orders wait in <strong>Takeaway to confirm</strong> until your reception, waiters or a manager confirm them.
          </p>
        </div>
      </div>

      {state === 'loading' && <Skeleton height={120} />}
      {state === 'error' && (
        <div className="cqr__body"><p className="cqr__sub">Couldn’t load the counter QR.</p><Button variant="secondary" onClick={load}>Try again</Button></div>
      )}

      {state === 'ready' && !qr?.exists && (
        <div className="cqr__body">
          <Button onClick={() => run('create', () => createCounterQr(hotelId))} loading={busy === 'create'}>
            <ShoppingBag size={16} aria-hidden="true" /> Create counter QR
          </Button>
        </div>
      )}

      {state === 'ready' && qr?.exists && (
        <div className="cqr__body cqr__body--qr">
          <img className={`cqr__qr ${qr.isActive ? '' : 'cqr__qr--off'}`} src={qr.image} alt="Counter QR code" width="148" height="148" />
          <div className="cqr__side">
            <p className={`cqr__status ${qr.isActive ? 'cqr__status--on' : 'cqr__status--off'}`} role="status">
              {qr.isActive ? 'On: customers can order from their phones' : 'Paused: scanning shows “please order at the counter”'}
            </p>
            <div className="cqr__actions">
              <Button onClick={print} disabled={!qr.isActive}><Printer size={16} aria-hidden="true" /> Print poster</Button>
              <Button variant="secondary" onClick={() => downloadQrImage(qr.image, 'counter-qr.png')}><Download size={16} aria-hidden="true" /> Download</Button>
              <Button
                variant="secondary"
                onClick={() => run('toggle', () => setCounterQrActive(hotelId, !qr.isActive))}
                loading={busy === 'toggle'}
              >
                {qr.isActive ? <><Pause size={16} aria-hidden="true" /> Pause</> : <><Play size={16} aria-hidden="true" /> Turn on</>}
              </Button>
              <Button variant="ghost" onClick={() => setConfirmRegen(true)}><RefreshCw size={16} aria-hidden="true" /> Replace QR</Button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={confirmRegen}
        onClose={() => setConfirmRegen(false)}
        onConfirm={() => run('regen', () => createCounterQr(hotelId, true))}
        loading={busy === 'regen'}
        title="Replace the counter QR?"
        message="The printed QR stops working straight away, so print and put up the new one. Use this if the QR was shared somewhere it shouldn’t be."
        confirmText="Replace QR"
        variant="warning"
      />
    </section>
  );
}
