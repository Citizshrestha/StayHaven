import React, { Children, useEffect, useRef, useState } from "react";

/**
 * Cards in side-by-side columns that each stack tightly, so a short card
 * never leaves a hole under it (Pinterest-style).
 *
 * Cards are dealt left to right in order (1st → column 1, 2nd → column 2, …),
 * so reading order stays the same as before and a card never jumps to
 * another column when one of its neighbours grows or shrinks.
 */
export default function MasonryColumns({ children, minColumnWidth = 400, gap = 16 }) {
  const ref = useRef(null);
  const [columns, setColumns] = useState(1);

  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const width = el.clientWidth;
      setColumns(Math.max(1, Math.floor((width + gap) / (minColumnWidth + gap))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [minColumnWidth, gap]);

  const items = Children.toArray(children);
  const cols = Array.from({ length: columns }, () => []);
  items.forEach((child, i) => cols[i % columns].push(child));

  return (
    <div ref={ref} style={{ display: "flex", alignItems: "flex-start", gap }}>
      {cols.map((col, i) => (
        <div key={i} style={{ flex: "1 1 0", minWidth: 0, display: "flex", flexDirection: "column", gap }}>
          {col}
        </div>
      ))}
    </div>
  );
}
