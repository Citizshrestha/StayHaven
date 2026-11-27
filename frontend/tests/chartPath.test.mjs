import test from 'node:test';
import assert from 'node:assert/strict';
import { smoothPath } from '../src/features/staff/superadmin/utils/chartPath.js';

// Every number in the path, as [x, y] pairs in order.
const pairs = (d) => (d.match(/-?\d+(\.\d+)?/g) || []).map(Number).reduce((a, n, i, all) => (i % 2 ? a : [...a, [n, all[i + 1]]]), []);

test('smoothPath passes through each point and starts with M', () => {
  const pts = [{ x: 0, y: 100 }, { x: 50, y: 40 }, { x: 100, y: 100 }, { x: 150, y: 20 }];
  const d = smoothPath(pts);
  assert.ok(d.startsWith('M0,100C'));
  const all = pairs(d);
  for (const p of pts) assert.ok(all.some(([x, y]) => x === p.x && y === p.y), `curve reaches ${p.x},${p.y}`);
});

test('smoothPath never dips past the data: empty days stay flat, peaks do not overshoot', () => {
  // y grows downward: 100 is the zero line, 20 is a high day.
  const pts = [{ x: 0, y: 100 }, { x: 60, y: 100 }, { x: 120, y: 20 }, { x: 180, y: 100 }, { x: 240, y: 100 }];
  const ys = pairs(smoothPath(pts)).map(([, y]) => y);
  assert.ok(Math.min(...ys) >= 20, 'no control point above the peak');
  assert.ok(Math.max(...ys) <= 100, 'no control point below the zero line');
});

test('smoothPath handles short series', () => {
  assert.equal(smoothPath([]), '');
  assert.equal(smoothPath([{ x: 5, y: 7 }]), 'M5,7');
  assert.equal(smoothPath([{ x: 0, y: 1 }, { x: 2, y: 3 }]), 'M0,1L2,3');
});
