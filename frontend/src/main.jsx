import { installMonitoring } from './core/utils/sentry'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './core/utils/toastBehavior'
import App from './app/App.jsx'
import { ThemeProvider } from './core/context/ThemeContext'
import { installStaleBuildReload } from './core/utils/staleBuild'
import { restoreSessions } from './core/api/client'

installStaleBuildReload()

// Suppress browser extension errors (cookie managers, translation extensions, etc.)
window.addEventListener('unhandledrejection', (event) => {
  const reason = event?.reason;
  const name = reason?.name;
  const message = reason?.message;
  const text = String(name || message || reason || '');

  // List of known browser extension errors to suppress
  const extensionErrors = [
    'RegisterClientLocalizationsError',
    'MessageNotSentError',
    'translations',
    'localization',
    'cookieManager',
    'Could not establish connection',
    'Receiving end does not exist',
    'injectClientScript'
  ];

  if (extensionErrors.some(err => text.includes(err))) {
    event.preventDefault();
    // Silently suppress - no console output
    return;
  }
});

// Suppress console errors from browser extensions
const originalError = console.error;
console.error = (...args) => {
  const message = args.join(' ');

  // List of known browser extension errors to suppress
  const extensionErrors = [
    'RegisterClientLocalizationsError',
    'MessageNotSentError',
    'translations',
    'localization',
    'cookieManager',
    'Could not establish connection',
    'Receiving end does not exist',
    'injectClientScript'
  ];

  if (extensionErrors.some(err => message.includes(err))) {
    return; // Silently suppress
  }

  originalError.apply(console, args);
};

// Suppress console warnings from browser extensions
const originalWarn = console.warn;
console.warn = (...args) => {
  const message = args.join(' ');

  const extensionWarnings = [
    'extension',
    'cookieManager',
    'localization'
  ];

  if (extensionWarnings.some(warn => message.toLowerCase().includes(warn.toLowerCase()))) {
    return; // Silently suppress
  }

  originalWarn.apply(console, args);
};

// ── PWA: register service worker (enables "Install StayHaven" app) ──
// Only on https (or localhost) so dev over plain IP doesn't spam errors.
if ('serviceWorker' in navigator) {
    const swOk = window.location.protocol === 'https:' ||
        ['localhost', '127.0.0.1'].includes(window.location.hostname);
    if (swOk) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('/sw.js').catch(() => { /* SW is best-effort */ });
        });
    }
}

const monitoring = import.meta.env.PROD ? installMonitoring(window, {
  dsn: import.meta.env.VITE_SENTRY_DSN,
  release: import.meta.env.VITE_SENTRY_RELEASE,
  checkId: import.meta.env.VITE_SENTRY_CHECK_ID,
}) : undefined
const root = createRoot(document.getElementById('root'), monitoring)
// Resolve both identities before protected routes or payment returns can redirect.
async function start() {
  root.render(<main role="status" className="p-6">Opening StayHaven…</main>)
  try {
    await restoreSessions()
  } catch {
    root.render(
      <main className="p-6">
        <p role="alert">We couldn’t check your session. Check your connection and try again.</p>
        <button type="button" className="mt-4 underline" onClick={start}>Try again</button>
      </main>,
    )
    return
  }
  root.render(
    <StrictMode>
      <ThemeProvider>
        <App />
      </ThemeProvider>
    </StrictMode>,
  )
}
start()
