/**
 * InstallAppPrompt - Lets users install StayHaven as a standalone mobile app.
 *
 * Two ways the banner appears:
 *   1. Native prompt — Chromium/Android fires `beforeinstallprompt`; the
 *      Install button triggers the browser's native install dialog.
 *   2. Manual fallback — if the event never fires (mobile Chrome can skip it
 *      without engagement, iOS Safari never fires it), the banner appears a
 *      few seconds later with step-by-step "Add to Home Screen" instructions.
 *
 * Never asks again if the app is already installed — detected via:
 *   1. Running in standalone/minimal-ui display mode (already the app), or
 *   2. navigator.getInstalledRelatedApps() (Chromium detects the installed PWA), or
 *   3. the persisted `appinstalled` flag in localStorage.
 */
import { useEffect, useRef, useState } from 'react';

const DISMISS_KEY = 'stayhaven-install-dismissed';
const INSTALLED_KEY = 'stayhaven-app-installed';
const FALLBACK_DELAY_MS = 4000;

// True when the app is already running as an installed app (not a browser tab)
const isStandalone = () =>
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.matchMedia?.('(display-mode: minimal-ui)').matches ||
    window.navigator.standalone === true; // iOS Safari

const alreadyInstalled = () =>
    localStorage.getItem(INSTALLED_KEY) === '1' || isStandalone();

const isIOS = () =>
    /iPad|iPhone|iPod/.test(navigator.userAgent || '') ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// ── Early capture at module scope ────────────────────────────────────
// On mobile devices Chrome can fire beforeinstallprompt before React
// effects have attached listeners (slow devices / networks), so we hook
// it as early as possible and stash it for the component to pick up.
let earlyCapturedEvent = null;
let earlyCaptured = false;

if (typeof window !== 'undefined' && !window.__stayhavenInstallHooked) {
    window.__stayhavenInstallHooked = true;
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        earlyCapturedEvent = e;
        earlyCaptured = true;
    });
}

const InstallAppPrompt = () => {
    // Hidden while a dialog is open, so it never covers a dialog's buttons on a phone.
    const dialogOpen = useDialogOpen();
    const [installEvent, setInstallEvent] = useState(() => earlyCapturedEvent);
    const [installed, setInstalled] = useState(alreadyInstalled);
    const [dismissed, setDismissed] = useState(
        () => localStorage.getItem(DISMISS_KEY) === '1'
    );
    const [manualMode, setManualMode] = useState(false); // fallback instructions
    const [showHelp, setShowHelp] = useState(false);
    const installEventRef = useRef(null);
    installEventRef.current = installEvent;

    useEffect(() => {
        // Already running as the installed app — never ask again
        if (alreadyInstalled()) {
            setInstalled(true);
            localStorage.setItem(INSTALLED_KEY, '1');
            return;
        }

        // Chromium: ask the browser whether the related PWA is already installed.
        // This catches installs done from a browser session whose storage we
        // now share (e.g. installed app reopened in the tab context).
        if (typeof navigator.getInstalledRelatedApps === 'function') {
            navigator
                .getInstalledRelatedApps()
                .then((apps) => {
                    if (Array.isArray(apps) && apps.length > 0) {
                        localStorage.setItem(INSTALLED_KEY, '1');
                        setInstalled(true);
                        setInstallEvent(null);
                        setManualMode(false);
                    }
                })
                .catch(() => { /* unsupported/failure — fall back to other signals */ });
        }

        const onBeforeInstall = (e) => {
            // Prevent the mini-infobar; keep the event to trigger our own UI.
            // Skip entirely if the app is already installed.
            if (alreadyInstalled()) return;
            e.preventDefault();
            earlyCapturedEvent = e;
            earlyCaptured = true;
            setInstallEvent(e);
            setManualMode(false);
        };
        const onInstalled = () => {
            // Persisted across sessions — the prompt will never show again
            localStorage.setItem(INSTALLED_KEY, '1');
            localStorage.setItem(DISMISS_KEY, '1');
            setInstalled(true);
            setInstallEvent(null);
            setManualMode(false);
        };
        window.addEventListener('beforeinstallprompt', onBeforeInstall);
        window.addEventListener('appinstalled', onInstalled);

        // Fallback: if the native event still hasn't arrived after a short
        // delay (typical on mobile Chrome without engagement, and always on
        // iOS Safari), show manual install instructions instead.
        const fallbackTimer = setTimeout(() => {
            if (alreadyInstalled() || localStorage.getItem(DISMISS_KEY) === '1') return;
            if (earlyCaptured) return;
            if (!installEventRef.current) {
                setManualMode(true);
            }
        }, FALLBACK_DELAY_MS);

        // If the event was captured before mount, adopt it now
        if (earlyCapturedEvent && !earlyCapturedConsumed(earlyCapturedEvent)) {
            setInstallEvent(earlyCapturedEvent);
        }

        return () => {
            window.removeEventListener('beforeinstallprompt', onBeforeInstall);
            window.removeEventListener('appinstalled', onInstalled);
            clearTimeout(fallbackTimer);
        };
    }, []);

    if (installed || dismissed || dialogOpen) return null;
    if (!installEvent && !manualMode) return null;

    const handleInstall = async () => {
        try {
            installEvent.prompt();
            await installEvent.userChoice;
        } catch { /* ignore */ }
        setInstallEvent(null);
    };

    const handleDismiss = () => {
        localStorage.setItem(DISMISS_KEY, '1');
        setDismissed(true);
    };

    const ios = isIOS();

    return (
        <div
            style={{
                position: 'fixed',
                left: 16,
                // Above a dashboard's phone menu (it sets --bottom-nav-height).
                bottom: 'calc(var(--bottom-nav-height, 0px) + 16px + env(safe-area-inset-bottom))',
                zIndex: 9000,
                maxWidth: 'calc(100vw - 32px)',
                padding: '10px 12px',
                borderRadius: 14,
                background: 'rgba(15, 23, 42, 0.96)',
                color: '#fff',
                boxShadow: '0 8px 28px rgba(0, 0, 0, 0.35)',
                fontFamily: 'inherit',
            }}
        >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <img
                    src="/icons/icon-192.png"
                    alt="StayHaven"
                    style={{ width: 38, height: 38, borderRadius: 9, flexShrink: 0 }}
                />
                <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700, lineHeight: 1.3 }}>
                        Install StayHaven
                    </div>
                    <div style={{ fontSize: 11, opacity: 0.75, lineHeight: 1.3 }}>
                        Use the app full-screen, like a native app
                    </div>
                </div>
                {installEvent ? (
                    <button
                        type="button"
                        onClick={handleInstall}
                        style={{
                            marginLeft: 4,
                            padding: '7px 14px',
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
                        Install
                    </button>
                ) : (
                    <button
                        type="button"
                        onClick={() => setShowHelp((v) => !v)}
                        style={{
                            marginLeft: 4,
                            padding: '7px 14px',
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
                        {showHelp ? 'Hide' : 'How to install'}
                    </button>
                )}
                <button
                    type="button"
                    aria-label="Dismiss install prompt"
                    onClick={handleDismiss}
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

            {showHelp && (
                <div
                    style={{
                        marginTop: 10,
                        paddingTop: 10,
                        borderTop: '1px solid rgba(255,255,255,0.14)',
                        fontSize: 12,
                        lineHeight: 1.6,
                        opacity: 0.9,
                    }}
                >
                    {ios ? (
                        <ol style={{ margin: 0, paddingLeft: 18 }}>
                            <li>Tap the <strong>Share</strong> icon (□↑) in Safari's toolbar</li>
                            <li>Scroll down and tap <strong>Add to Home Screen</strong></li>
                            <li>Tap <strong>Add</strong> — StayHaven opens like a native app</li>
                        </ol>
                    ) : (
                        <ol style={{ margin: 0, paddingLeft: 18 }}>
                            <li>Tap the <strong>⋮ menu</strong> (top-right of Chrome)</li>
                            <li>Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>)</li>
                            <li>Confirm — StayHaven opens like a native app</li>
                        </ol>
                    )}
                </div>
            )}
        </div>
    );
};

// Track events already handed to the component so a remount doesn't reset state
const consumedEvents = new WeakSet();
function earlyCapturedConsumed(e) {
    if (consumedEvents.has(e)) return true;
    consumedEvents.add(e);
    return false;
}

const DIALOG_SELECTOR = '[aria-modal="true"], [role="dialog"]';
function useDialogOpen() {
    const [open, setOpen] = useState(() => typeof document !== 'undefined' && !!document.querySelector(DIALOG_SELECTOR));
    useEffect(() => {
        const check = () => setOpen(!!document.querySelector(DIALOG_SELECTOR));
        const observer = new MutationObserver(check);
        observer.observe(document.body, { childList: true, subtree: true });
        check();
        return () => observer.disconnect();
    }, []);
    return open;
}

export default InstallAppPrompt;
