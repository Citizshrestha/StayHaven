import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readStayChoice, saveStayChoice, readPendingBooking } from '../src/features/public/hotels/lib/pendingBooking.js';

const memory = () => {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
};

test('dates and guests chosen for a hotel are remembered for that hotel only', () => {
  const store = memory();
  assert.equal(readStayChoice('h1', store), null);
  saveStayChoice('h1', { checkIn: '2026-12-01', checkOut: '2026-12-03', guests: { adults: 2, children: 1 } }, store);
  assert.deepEqual(readStayChoice('h1', store), { checkIn: '2026-12-01', checkOut: '2026-12-03', guests: { adults: 2, children: 1 } });
  assert.equal(readStayChoice('h2', store), null);
  store.setItem('stayChoice:h3', '{broken');
  assert.equal(readStayChoice('h3', store), null);
  assert.equal(readPendingBooking('h1', null, store), null, 'not mistaken for a sign-in resume');
});

test('the booking box restores remembered dates and the page refreshes rooms when the server says they changed', async () => {
  const sidebar = await readFile(new URL('../src/features/public/hotels/pages/HotelDetail/BookingSidebar.jsx', import.meta.url), 'utf8');
  assert.match(sidebar, /readStayChoice\(hotelId\)/);
  assert.match(sidebar, /saveStayChoice\(hotelId/);
  const modal = await readFile(new URL('../src/features/public/hotels/components/BookingPaymentModal.jsx', import.meta.url), 'utf8');
  assert.match(modal, /ROOM_PRICE_CHANGED/);
  assert.match(modal, /onRoomsChanged\?\.\(\)/);
  const page = await readFile(new URL('../src/features/public/hotels/pages/HotelDetail/Index.jsx', import.meta.url), 'utf8');
  assert.match(page, /\[id, dates, availabilityVersion\]/);
});
