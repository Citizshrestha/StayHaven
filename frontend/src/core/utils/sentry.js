// Only same-origin production bundle locations may leave the browser.
// Drop messages, React props, request data, navigation, users and breadcrumbs.
const allowedTypes = new Set(['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError']);

export function sanitizeBrowserEvent(event, origin, release, checkId) {
  const error = event.exception?.values?.at(-1);
  if (!error) return null;
  const frames = [];
  for (const frame of error.stacktrace?.frames ?? []) {
    if (!frame.filename?.startsWith(origin + '/assets/')) continue;
    const filename = frame.filename.slice(origin.length);
    if (!/^\/assets\/[\w.-]+-[\w-]{8}\.js$/.test(filename) || !Number.isSafeInteger(frame.lineno)) continue;
    frames.push({ filename, lineno: frame.lineno, colno: Number.isSafeInteger(frame.colno) ? frame.colno : undefined, in_app: true });
  }
  const last = frames.at(-1);
  const type = allowedTypes.has(error.type) ? error.type : 'Error';
  const check = checkId && event.event_id === checkId;
  const value = check ? 'StayHaven frontend delivery check' : last
    ? type + ' in ' + last.filename + ':' + last.lineno + ':' + (last.colno ?? 0)
    : 'StayHaven frontend error';
  return {
    event_id: event.event_id, timestamp: event.timestamp, platform: 'javascript',
    environment: 'production', level: check ? 'info' : 'error',
    release: /^[0-9a-f]{40}$/.test(release) ? release : undefined,
    tags: /^ERR-[0-9]{13}-[a-z0-9]{1,9}$/.test(event.tags?.errorId) ? { errorId: event.tags.errorId } : undefined,
    exception: { values: [{ type, value, stacktrace: { frames } }] },
  };
}

export function installMonitoring(win, { dsn, release, checkId }, load = () => import('@sentry/browser')) {
  if (!dsn) return;
  const { origin, hash } = win.location;
  let sdk;
  const seen = new WeakSet();
  const capture = (error, options) => {
    if (!(error instanceof Error) || seen.has(error)) return;
    seen.add(error);
    // Load on the first error. A blocked SDK or network failure must not break the app.
    sdk ??= load().then(client => {
      client.init({
        dsn, environment: 'production', release, defaultIntegrations: false,
        sendDefaultPii: false, sendClientReports: false, maxBreadcrumbs: 0,
        tracePropagationTargets: [],
        transportOptions: { fetchOptions: { credentials: 'omit', referrerPolicy: 'no-referrer' } },
        beforeSend: event => sanitizeBrowserEvent(event, origin, release, checkId),
      });
      return client;
    });
    sdk.then(client => client.captureException(error, options)).catch(() => {});
  };
  const report = error => capture(error);
  win.addEventListener('error', event => {
    if (!event.defaultPrevented && (!event.filename || event.filename.startsWith(origin + '/'))) report(event.error);
  });
  win.addEventListener('unhandledrejection', event => {
    if (!event.defaultPrevented) report(event.reason);
  });
  // Only an explicit operator visit during a verification build can trigger this.
  if (/^[a-f0-9]{32}$/.test(checkId) && hash === '#sentry-check-' + checkId) {
    capture(new Error('StayHaven frontend delivery check'), { event_id: checkId });
  }
  // The shared boundary supplies the reference shown to the user. React also
  // calls onCaughtError, so let that boundary report first and deduplicate.
  win.Sentry = { captureException: (error, options) => capture(error, { tags: { errorId: options?.tags?.errorId } }) };
  return { onCaughtError: error => queueMicrotask(() => report(error)), onUncaughtError: report };
}
