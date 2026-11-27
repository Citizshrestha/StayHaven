import React, { useEffect, useState } from 'react';

/**
 * The hotel's logo on a light tile (dark or transparent logos stay visible),
 * or its first letter when there is no logo or it fails to load.
 */
const HotelBrandMark = ({ name = '', logo = '', size = 40, radius = 10, fallbackBackground = '#6366f1', fallbackColor = '#fff', className = '', style = {} }) => {
  const [failed, setFailed] = useState(false);
  useEffect(() => { setFailed(false); }, [logo]);
  const box = { width: size, height: size, borderRadius: radius, flexShrink: 0, overflow: 'hidden', display: 'flex', alignItems: 'center', justifyContent: 'center', ...style };
  if (logo && !failed) {
    return (
      <div className={className} aria-hidden="true" style={{ ...box, background: '#fff', border: '1px solid rgba(15, 23, 42, 0.08)', padding: Math.round(size * 0.08) }}>
        <img src={logo} alt="" onError={() => setFailed(true)} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
      </div>
    );
  }
  return (
    <div className={className} aria-hidden="true" style={{ ...box, background: fallbackBackground, color: fallbackColor, fontWeight: 800, fontSize: Math.round(size * 0.42) }}>
      {(String(name).trim().charAt(0) || 'H').toUpperCase()}
    </div>
  );
};

export default HotelBrandMark;
