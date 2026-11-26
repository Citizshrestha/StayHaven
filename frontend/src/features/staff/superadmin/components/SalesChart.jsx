import { useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { formatRs } from '../utils/format';
import './SalesChart.css';

const HEIGHT = 200;
const PAD = { top: 12, right: 8, bottom: 8, left: 56 };

// Axis money: "Rs. 0", "Rs. 4K", "Rs. 1.2L" (lakh, as used in Nepal).
const compactRs = (n) => {
  if (n >= 100000) return `Rs. ${+(n / 100000).toFixed(1)}L`;
  if (n >= 1000) return `Rs. ${+(n / 1000).toFixed(1)}K`;
  return `Rs. ${Math.round(n)}`;
};

// Round the top of the scale up to 1, 2, 2.5 or 5 × 10^n.
const niceMax = (max) => {
  if (max <= 0) return 1000;
  const p = 10 ** Math.floor(Math.log10(max));
  const f = [1, 2, 2.5, 5, 10].find((s) => s * p >= max);
  return f * p;
};

/**
 * Paid booking revenue per hour or day for the selected period. One series,
 * so no legend: the card title names it. Hover or arrow keys show each point.
 */
const SalesChart = ({ series, unit }) => {
  const wrapRef = useRef(null);
  const [width, setWidth] = useState(600);
  const [active, setActive] = useState(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(240, entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const points = series || [];
  const total = points.reduce((s, p) => s + (p.revenue || 0), 0);
  const max = niceMax(Math.max(0, ...points.map((p) => p.revenue || 0)));
  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i) => PAD.left + (points.length <= 1 ? plotW / 2 : (i / (points.length - 1)) * plotW);
  const y = (v) => PAD.top + plotH - (v / max) * plotH;

  const { line, area } = useMemo(() => {
    if (!points.length) return { line: '', area: '' };
    const coords = points.map((p, i) => `${x(i).toFixed(1)},${y(p.revenue || 0).toFixed(1)}`);
    const l = `M${coords.join('L')}`;
    return { line: l, area: `${l}L${x(points.length - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z` };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, width, max]);

  // About six readable date labels whatever the period length.
  const step = Math.max(1, Math.ceil(points.length / 6));
  const ticks = points.map((p, i) => i).filter((i) => i % step === 0 || i === points.length - 1)
    .filter((i, k, arr) => k === arr.length - 1 || arr[k + 1] - i >= step * 0.6 || i === 0);

  const pick = (clientX) => {
    const rect = wrapRef.current.getBoundingClientRect();
    const rel = clientX - rect.left - PAD.left;
    const i = Math.round((rel / plotW) * (points.length - 1));
    setActive(Math.min(points.length - 1, Math.max(0, i)));
  };

  const onKey = (e) => {
    if (!points.length) return;
    if (e.key === 'ArrowRight') { e.preventDefault(); setActive((a) => Math.min(points.length - 1, (a ?? -1) + 1)); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); setActive((a) => Math.max(0, (a ?? points.length) - 1)); }
    if (e.key === 'Escape') setActive(null);
  };

  const a = active != null ? points[active] : null;
  // The hover card sits beside the crosshair, on whichever side has room.
  const tipStyle = a ? (x(active) > width / 2 ? { left: x(active) - 12, transform: 'translateX(-100%)' } : { left: x(active) + 12 }) : null;
  const summary = `Paid booking revenue, ${points[0]?.label || ''} to ${points.at(-1)?.label || ''}: ${formatRs(total)} in total.`;

  return (
    <div className="sc-wrap" ref={wrapRef}>
      {total === 0 && points.length > 0 && (
        <p className="sc-empty">No paid bookings in this period yet.</p>
      )}
      <svg
        className="sc-svg"
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={summary}
        tabIndex={0}
        onKeyDown={onKey}
        onMouseMove={(e) => pick(e.clientX)}
        onMouseLeave={() => setActive(null)}
        onTouchStart={(e) => pick(e.touches[0].clientX)}
        onTouchMove={(e) => pick(e.touches[0].clientX)}
        onBlur={() => setActive(null)}
      >
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line className={f === 0 ? 'sc-baseline' : 'sc-grid'} x1={PAD.left} x2={width - PAD.right} y1={y(max * f)} y2={y(max * f)} />
            <text className="sc-axis" x={PAD.left - 8} y={y(max * f)} dy="0.32em" textAnchor="end">{compactRs(max * f)}</text>
          </g>
        ))}
        {points.length > 0 && (
          <>
            <path className="sc-area" d={area} />
            <path className="sc-line" d={line} />
          </>
        )}
        {a && (
          <>
            <line className="sc-cross" x1={x(active)} x2={x(active)} y1={PAD.top} y2={y(0)} />
            <circle className="sc-dot" cx={x(active)} cy={y(a.revenue || 0)} r="5" />
          </>
        )}
      </svg>
      <div className="sc-xlabels" aria-hidden="true">
        {ticks.map((i) => (
          <span key={i} style={{ left: x(i) }} className={i === 0 ? 'first' : i === points.length - 1 ? 'last' : ''}>
            {points[i].label}
          </span>
        ))}
      </div>
      {a && (
        <div className="sc-tip" style={tipStyle} role="status">
          <p className="sc-tip-when">{a.label}</p>
          <p className="sc-tip-value">{formatRs(a.revenue)}</p>
          <p className="sc-tip-meta">
            {a.bookings} paid {a.bookings === 1 ? 'booking' : 'bookings'} · {formatRs(a.commission)} commission
          </p>
        </div>
      )}
      {/* The same figures as a table, for screen readers. */}
      <table className="sc-sr-only">
        <caption>Paid booking revenue by {unit}</caption>
        <thead><tr><th>{unit === 'hour' ? 'Hour' : 'Day'}</th><th>Revenue</th><th>Bookings</th><th>Commission</th></tr></thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.start}><td>{p.label}</td><td>{formatRs(p.revenue)}</td><td>{p.bookings}</td><td>{formatRs(p.commission)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

SalesChart.propTypes = {
  series: PropTypes.arrayOf(PropTypes.shape({
    start: PropTypes.string,
    label: PropTypes.string,
    revenue: PropTypes.number,
    commission: PropTypes.number,
    bookings: PropTypes.number,
  })),
  unit: PropTypes.oneOf(['hour', 'day']),
};

export default SalesChart;
