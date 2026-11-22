/**
 * Public address of the web app, used for links inside emails and QR codes.
 *
 * Order of preference:
 *   1. FRONTEND_URL (a single URL)
 *   2. CLIENT_URL (comma-separated list of allowed origins) - in production the
 *      first https, non-localhost entry; otherwise the first entry
 *   3. http://localhost:5173 (local development only)
 */
const LOCAL_FALLBACK = 'http://localhost:5173';

const clean = (value) => String(value || '').trim().replace(/\/+$/, '');

const isLocal = (url) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(url);

export const getFrontendUrl = () => {
  const explicit = clean(process.env.FRONTEND_URL);
  if (explicit) return explicit;

  const origins = String(process.env.CLIENT_URL || '')
    .split(',')
    .map(clean)
    .filter(Boolean);

  if (process.env.NODE_ENV === 'production') {
    const live = origins.find((url) => url.startsWith('https://') && !isLocal(url));
    if (live) return live;
  }

  return origins[0] || LOCAL_FALLBACK;
};

export default getFrontendUrl;
