import React, { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, UtensilsCrossed, X } from 'lucide-react';
import { getActiveGuestSession } from '../../../core/api/services/guestQr.service';
import {
  clearActiveQrVisit,
  isQrAutoResumePaused,
  pauseQrAutoResume,
  readActiveQrVisit,
  readGuestSessionId,
  saveActiveQrVisit,
} from './guestSession';

const STATUS_LABEL = {
  waiting: 'Show pickup number at counter',
  pending: 'Order confirmed',
  confirmed: 'Order confirmed',
  preparing: 'Being prepared',
  ready: 'Ready to collect!',
  delivered: 'Collected',
  open: 'Table order active',
};

const isExcludedPath = (pathname) => (
  pathname.startsWith('/guest/')
  || pathname.startsWith('/guest-dashboard')
  || pathname.startsWith('/staff')
  || pathname.startsWith('/payment-callback')
  || pathname.startsWith('/booking-confirmed')
  || pathname.startsWith('/hoteladmin')
  || pathname.startsWith('/reception')
  || pathname.startsWith('/kitchen')
  || pathname.startsWith('/waiter')
  || pathname.startsWith('/superadmin')
);

/**
 * Keeps walk-in Counter (Takeaway / Eat here) and Table QR orders alive across
 * closed tabs or swiped-away PWA sessions without requiring login.
 *
 * - On cold start at `/` with an active unfinished order, smoothly resumes the
 *   live order screen automatically (just like a native food app).
 * - When the customer intentionally browses StayHaven, displays a compact live
 *   order bar at the bottom so their Pickup # / Table bill is always 1 tap away.
 */
const ActiveQrOrderBar = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const [visit, setVisit] = useState(() => readActiveQrVisit());
  const [dismissed, setDismissed] = useState(false);

  const excluded = isExcludedPath(location.pathname);

  const syncWithServer = useCallback(async (signal) => {
    const sid = readGuestSessionId();
    if (!sid) {
      setVisit(null);
      return;
    }
    try {
      const res = await getActiveGuestSession(sid, { signal });
      if (signal?.aborted) return;
      if (res?.active && res.visit?.route) {
        saveActiveQrVisit(res.visit);
        setVisit(res.visit);
        // Cold launch at `/` (e.g., user swiped the PWA away and reopened the app icon):
        // auto-resume directly to their live Pickup # or open table order.
        if (location.pathname === '/' && res.visit.inProgress && !isQrAutoResumePaused()) {
          navigate(res.visit.route, { replace: true });
        }
      } else {
        clearActiveQrVisit();
        setVisit(null);
      }
    } catch {
      // Offline or transient network error: keep local cached visit if still fresh.
    }
  }, [location.pathname, navigate]);

  useEffect(() => {
    if (excluded) return undefined;
    const controller = new AbortController();
    syncWithServer(controller.signal);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') syncWithServer();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [excluded, syncWithServer]);

  if (excluded || dismissed || !visit?.route) return null;

  const isCounter = visit.kind === 'counter';
  const statusKey = isCounter && visit.awaitingCounter ? 'waiting' : visit.status;
  const statusText = STATUS_LABEL[statusKey] || 'Active order';
  const headline = isCounter
    ? `Pickup #${visit.orderNumber} · ${visit.pickupMode === 'eatHere' ? 'Eat here' : 'Take away'}`
    : `${visit.tableLabel || 'Table order'}${visit.orderNumber ? ` · #${visit.orderNumber}` : ''}`;

  return (
    <div
      role="region"
      aria-label="Active food order"
      className="fixed left-3 right-3 sm:left-auto sm:right-5 sm:max-w-md bottom-[calc(14px+env(safe-area-inset-bottom))] z-[9000]"
    >
      <div className="flex items-center gap-3 rounded-2xl bg-teal-700 text-white shadow-2xl border border-teal-500/40 px-4 py-3">
        <span className="w-10 h-10 shrink-0 rounded-xl bg-white/15 flex items-center justify-center">
          <UtensilsCrossed className="w-5 h-5" aria-hidden="true" />
        </span>
        <button
          type="button"
          onClick={() => navigate(visit.route)}
          className="flex-1 min-w-0 text-left"
        >
          <p className="text-sm font-bold leading-tight truncate">{headline}</p>
          <p className="text-xs text-teal-100 mt-0.5 truncate">
            {visit.hotelName ? `${visit.hotelName} · ` : ''}{statusText}
          </p>
        </button>
        <button
          type="button"
          onClick={() => navigate(visit.route)}
          className="shrink-0 inline-flex items-center gap-1 rounded-xl bg-white text-teal-800 text-xs font-bold px-3 py-2 hover:bg-teal-50 transition-colors"
        >
          View
          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => {
            pauseQrAutoResume();
            setDismissed(true);
          }}
          aria-label="Hide active order bar"
          className="shrink-0 w-8 h-8 -mr-1 rounded-lg flex items-center justify-center text-white/80 hover:text-white hover:bg-white/15 transition-colors"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
};

export default ActiveQrOrderBar;
