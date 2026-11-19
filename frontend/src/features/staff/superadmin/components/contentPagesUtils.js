// Shared by Content → FAQ and Content → Legal pages.

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z]+)\s*\}\}/g;

/** Same filling as the server: known {{names}} become today's values. */
export const fillFacts = (text, facts = []) => {
  if (typeof text !== 'string') return text;
  const map = Object.fromEntries(facts.map((f) => [f.key, f.value]));
  return text.replace(PLACEHOLDER_RE, (whole, key) => (Object.hasOwn(map, key) ? map[key] : whole));
};

/** Placeholder names in a text that the server will refuse. */
export const unknownFacts = (text, facts = []) => {
  const known = new Set(facts.map((f) => f.key));
  const found = new Set();
  for (const m of String(text || '').matchAll(PLACEHOLDER_RE)) if (!known.has(m[1])) found.add(m[1]);
  return [...found];
};

export const errorMessage = (err, fallback) => err?.response?.data?.message || fallback;

export const formatDay = (value) =>
  value ? new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';

export const formatDayTime = (value) =>
  value ? new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
