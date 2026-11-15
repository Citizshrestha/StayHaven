/**
 * InstallAppPrompt - Lets users install StayHaven as a standalone mobile app.
 *
 * Captures the browser's `beforeinstallprompt` event (Chromium/Android) and
 * shows a small floating banner with an "Install" button. Once installed,
 * the app opens in its own window named "StayHaven" (via the web manifest)
 * instead of a browser tab.
 *
 * Never asks again if the app is already installed — detected via:
 *   1. Running in standalone/minimal-ui display mode (already the app), or
 *   2. navigator.getInstalledRelatedApps() (Chromium detects the installed PWA), or
 *   3. the persisted `appinstalled` flag in localStorage.
 *
 * iOS Safari has no beforeinstallprompt — users there use Share → "Add to
 * Home Screen", which the manifest also styles as a standalone app.
 */
import { useEffect, useState } from 'react';

const DISMISS_KEY = 'stayhaven-install-dismissed';
const INSTALLED_KEY = 'stayhaven-app-installed';

// True when the app is already running as an installed app (not a browser tab)
const isStandalone = () =>
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.matchMedia?.('(display-mode: minimal-ui)').matches ||
    window.navigator.standalone === true; // iOS Safari

const alreadyInstalled = () =>
    localStorage.getItem(INSTALLED_KEY) === '1' || isStandalone();

const InstallAppPrompt = () => {
    const [installEvent, setInstallEvent] = useState(null);
    const [installed, setInstalled] = useState(alreadyInstalled);
    const [dismissed, setDismissed] = useState(
        () => localStorage.getItem(DISMISS_KEY) === '1'
    );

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
                    }
                })
                .catch(() => { /* unsupported/failure — fall back to other signals */ });
        }

        const onBeforeInstall = (e) => {
            // Prevent the mini-infobar; keep the event to trigger our own UI.
            // Skip entirely if the app is already installed.
            if (alreadyInstalled()) return;
            e.preventDefault();
            setInstallEvent(e);
        };
        const onInstalled = () => {
            // Persisted across sessions — the prompt will never show again
            localStorage.setItem(INSTALLED_KEY, '1');
            setInstalled(true);
            setInstallEvent(null);
            localStorage.setItem(DISMISS_KEY, '1');
        };
        window.addEventListener('beforeinstallprompt', onBeforeInstall);
        window.addEventListener('appinstalled', onInstalled);
        return () => {
            window.removeEventListener('beforeinstallprompt', onBeforeInstall);
            window.removeEventListener('appinstalled', onInstalled);
        };
    }, []);

    if (!installEvent || dismissed || installed) return null;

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

    return (
        <div
            style={{
                position: 'fixed',
                left: 16,
                bottom: 'calc(16px + env(safe-area-inset-bottom))',
                zIndex: 9000,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                maxWidth: 'calc(100vw - 32px)',
                padding: '10px 12px',
                borderRadius: 14,
                background: 'rgba(15, 23, 42, 0.96)',
                color: '#fff',
                boxShadow: '0 8px 28px rgba(0, 0, 0, 0.35)',
                fontFamily: 'inherit',
            }}
        >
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
    );
};

export default InstallAppPrompt;
