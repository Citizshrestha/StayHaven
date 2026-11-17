import { useEffect, useState } from 'react';

const PALETTE = ['#0d9488', '#0891b2', '#7c3aed', '#db2777', '#ea580c', '#16a34a', '#2563eb', '#9333ea'];

const initialsOf = (name = '') => {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
};

const colorOf = (name = '') => {
  let h = 0;
  for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
};

/** A person's photo, or their initials on a colour picked from their name. */
const InitialsAvatar = ({ name, src, size = 48, className = '' }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);

  const dims = { width: size, height: size };
  if (src && !failed) {
    return (
      <img
        src={src}
        alt={name || ''}
        width={size}
        height={size}
        loading="lazy"
        onError={() => setFailed(true)}
        className={`rounded-full object-cover ${className}`}
        style={dims}
      />
    );
  }
  return (
    <span
      role="img"
      aria-label={name || 'Guest'}
      className={`inline-flex select-none items-center justify-center rounded-full font-semibold text-white ${className}`}
      style={{ ...dims, background: colorOf(name), fontSize: Math.round(size * 0.38) }}
    >
      {initialsOf(name)}
    </span>
  );
};

export default InitialsAvatar;
