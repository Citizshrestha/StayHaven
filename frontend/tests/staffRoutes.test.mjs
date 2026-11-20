import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DASHBOARD_ROUTE_PREFIXES, matchesPrefix } from '../src/shared/config/staffRoutes.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const app = fs.readFileSync(path.join(root, 'src', 'app', 'App.jsx'), 'utf8');

// A protected dashboard missing from the shared list renders inside the public
// navbar and footer (this happened to /messages).
test('every protected route in App.jsx is in DASHBOARD_ROUTE_PREFIXES', () => {
  const protectedPaths = [...app.matchAll(/path="([^"]+)"\s*element=\{\s*<Protected\w+/g)]
    .map((m) => m[1].replace(/\/\*$/, ''));
  assert.ok(protectedPaths.length > 10, 'found the protected routes');
  const missing = protectedPaths.filter((p) => !matchesPrefix(p, DASHBOARD_ROUTE_PREFIXES));
  assert.deepEqual(missing, []);
});

test('matchesPrefix only matches whole path segments', () => {
  assert.ok(matchesPrefix('/messages', DASHBOARD_ROUTE_PREFIXES));
  assert.ok(matchesPrefix('/guest-dashboard/bookings', DASHBOARD_ROUTE_PREFIXES));
  assert.ok(!matchesPrefix('/financeX', DASHBOARD_ROUTE_PREFIXES));
  assert.ok(!matchesPrefix('/contactus', DASHBOARD_ROUTE_PREFIXES));
});
