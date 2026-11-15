/**
 * PwaUpdatePrompt - "New version available" banner for the installed PWA.
 *
 * Deployments don't need users to do anything special: the service worker
 * fetches the app shell network-first, so every reload serves the latest
 * version. This banner only covers the case where the app is left OPEN
 * across a deploy — when the new service worker activates (skipWaiting +
 * clients.claim in sw.js), we offer a one-tap reload instead of letting
 * the session run stale code for hours.
 */
import { useEffect, useState } from 'react';

const PwaUpdatePrompt = () => {
    const [show, setShow] = useState(false);

    useEffect(() => {
        if (!('serviceWorker' in navigator)) return;

        // First visit: no controller yet — the SW will install on its own,
        // there is nothing to "update".
        if (!navigator.serviceWorker.controller) return;

        let reloadRequested = false;

        const onControllerChange = () => {
            // A new service worker just took control of this open session
            if (!reloadRequested) setShow(true);
        };

        // Also surface a worker that is waiting to activate (e.g. arrived
        // while the tab was in the background before claim ran)
        navigator.serviceWorker.ready
            .then((reg) => {
                if (reg.waiting && !reg.active) setShow(true);
            })
            .catch(() => {});

        navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
        return () => {
            navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
        };
    }, []);

    if (!show) return null;

    return (
        <div
            style={{
                position: 'fixed',
                left: '50%',
                transform: 'translateX(-50%)',
                top: 'calc(12px + env(safe-area-inset-top))',
                zIndex: 10001,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                maxWidth: 'calc(100vw - 32px)',
                padding: '10px 14px',
                borderRadius: 999,
                background: 'rgba(15, 23, 42, 0.96)',
                color: '#fff',
                boxShadow: '0 8px 28px rgba(0, 0, 0, 0.35)',
                fontFamily: 'inherit',
            }}
        >
            <span style={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
                New version available
            </span>
            <button
                type="button"
                onClick={() => {
                    // The new worker is already active; a reload loads the new app
                    window.location.reload();
                }}
                style={{
                    padding: '6px 14px',
                    fontSize: 12,
                    fontWeight: 700,
                    color: '#fff',
                    background: '#0ea5a0',
                    border: 'none',
                    borderRadius: 999,
                    cursor: 'pointer',
                    flexShrink: 0,
                }}
            >
                Update now
            </button>
            <button
                type="button"
                aria-label="Dismiss update prompt"
                onClick={() => setShow(false)}
                style={{
                    padding: '4px 6px',
                    fontSize: 14,
                    lineHeight: 1,
                    color: 'rgba(255,255,255,0.6)',
                    background: 'transparent',
                    border: 'none',
                    cursor: 'pointer',
                    flexShrink: 0,
                }}
            >
                ✕
            </button>
        </div>
    );
};

export default PwaUpdatePrompt;
