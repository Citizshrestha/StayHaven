import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readStayChoice, saveStayChoice, readPendingBooking } from '../src/features/public/hotels/lib/pendingBooking.js';
import * as money from '../src/features/public/hotels/lib/money.js';
import { componentHarness, find, flush, loadModule, source } from './componentHarness.mjs';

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

const dates = { checkIn: '2090-01-01', checkOut: '2090-01-03' };
const rooms = [
  { _id: 'double', price: 900, maxGuests: 2 },
  { _id: 'large', price: 3000, maxGuests: 5 },
  { _id: 'family', price: 2100, maxGuests: 4 },
];

function hotelBooking({ saved, search = '', available = () => true } = {}) {
  const store = memory();
  if (saved) saveStayChoice('hotel', saved, store);
  const location = { pathname: '/hotels/hotel', search };
  const page = componentHarness(), box = componentHarness();
  const stay = loadModule('features/public/hotels/lib/pendingBooking.js', {}, { sessionStorage: store });
  const imports = (file, h) => ({
    ...Object.fromEntries([...source(file).matchAll(/from '([^']+)'/g)].map(([, id]) => [id, {}])),
    react: h.react, 'react/jsx-runtime': { jsx: h.jsx, jsxs: h.jsx }, 'lucide-react': {},
    'prop-types': { string: {}, number: {}, bool: {}, func: {}, shape: () => ({}) },
    'react-router-dom': { useParams: () => ({ id: 'hotel' }), useLocation: () => location, useNavigate: () => () => {} },
    '../../../../../core/utils/authSession': { getGuestAccessToken: () => null },
    '../../lib/money': money, '../../lib/pendingBooking': stay,
    '../../lib/useMemberDiscount': { useMemberDiscount: () => null }, '../../lib/pageMeta': { usePageMeta() {} },
    './BookingSidebar': 'sidebar', '../../components/BookingPaymentModal': 'payment',
    '../../../../../shared/utils/cancellationRule.js': { describeRule: () => '' },
    '../../../../../core/api/services/hotel.service': { getHotelById: async () => ({ hotel: { _id: 'hotel', rooms } }) },
    '../../lib/publicHotelApi': {
      fetchHotelReviews: async () => ({ reviews: [], total: 0 }),
      fetchRoomAvailability: async (_, range) => rooms.map(r => ({ roomId: r._id, available: available(r, range) })),
    },
  });
  const globals = { localStorage: store, URLSearchParams, window: { scrollTo() {} }, document: { getElementById: () => null } };
  const load = (name, h) => {
    const file = 'features/public/hotels/pages/HotelDetail/' + name + '.jsx';
    return loadModule(file, imports(file, h), globals).default;
  };
  const Detail = load('Index', page), Sidebar = load('BookingSidebar', box);
  return {
    store,
    async draw() {
      let tree;
      for (let i = 0; i < 5; i++) {
        const props = find(page.render(Detail), n => n.type === 'sidebar');
        if (props) tree = box.render(() => Sidebar(props));
        await flush();
      }
      return { tree, booking: find(tree, n => n.type === 'payment')?.bookingData };
    },
  };
}

test('search results request and link to the same party and dates', async () => {
  const { react, jsx, render } = componentHarness();
  const query = new URLSearchParams({ ...dates, guests: '5', destination: 'Pokhara' });
  let filters;
  const Results = loadModule('features/public/hotels/pages/FilteredHotels.jsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'lucide-react': {}, 'react-toastify': {},
    '../../../../core/utils/authSession': { getGuestAccessToken: () => null },
    'react-router-dom': { Link: 'link', useSearchParams: () => [query] },
    '../../../../core/api/services/hotel.service': { getAllHotels: async params => {
      filters = params;
      return { hotels: [{ _id: 'hotel', name: 'Guest House' }] };
    } },
    '../../../../core/api/services/user.service': {}, '../lib/Sheet': {}, '../lib/money': money,
    '../../../../shared/components/SmartImage': {}, '../lib/pageMeta': { usePageMeta() {} },
  }, { URLSearchParams, window: { scrollTo() {} }, setTimeout: fn => fn(), clearTimeout() {} }).default;
  render(Results);
  await flush();
  const link = find(render(Results), n => n.type === 'link' && n.props.children === 'Guest House');
  const url = new URL(link.to, 'https://example.test');
  assert.equal(url.pathname, '/hotels/hotel');
  for (const key of ['checkIn', 'checkOut', 'guests']) {
    assert.equal(filters[key], query.get(key));
    assert.equal(url.searchParams.get(key), query.get(key));
  }
});

test('a saved family keeps its party and switches to the cheapest suitable room after date changes', async () => {
  const guests = { adults: 2, children: 2 };
  const h = hotelBooking({ saved: { ...dates, guests }, available: (room, range) =>
    range.checkOut === dates.checkOut || room._id === 'double' || (range.checkOut === '2090-01-04' && room._id === 'large') });
  const first = await h.draw();
  assert.equal(first.booking.roomId, 'family');
  assert.equal(first.booking.totalAmount, 4200);
  const changeDate = (tree, value) => find(tree, n => n.props.id === 'bk-checkout').onChange({ target: { value } });
  changeDate(first.tree, '2090-01-04');
  const next = await h.draw();
  assert.equal(next.booking.roomId, 'large');
  assert.equal(next.booking.totalAmount, 9000);
  changeDate(next.tree, '2090-01-05');
  const full = await h.draw();
  assert.ok(find(full.tree, n => n.props.role === 'alert'));
  assert.ok(find(full.tree, n => n.type === 'button' && n.props.disabled));
  assert.ok(!full.booking?.roomId);
  assert.deepEqual(readStayChoice('hotel', h.store).guests, guests);
  changeDate(full.tree, dates.checkOut);
  assert.equal((await h.draw()).booking.roomId, 'family');
});

test('adding children can select a larger room and availability retry preserves their count', async () => {
  let offline = true;
  const h = hotelBooking({ saved: dates, available: () => {
    if (offline) throw new Error('Offline');
    return true;
  } });
  const failed = await h.draw();
  assert.ok(!failed.booking.roomId);
  const stepper = tree => find(tree, n => n.props.label === 'Children');
  assert.ok(stepper(failed.tree).max >= 2);
  stepper(failed.tree).onChange(2);
  const retry = await h.draw();
  offline = false;
  find(retry.tree, n => n.type === 'button' && n.props.children === 'Retry').onClick();
  const { booking } = await h.draw();
  assert.equal(booking.roomId, 'family');
  assert.deepEqual({ ...booking.guests }, { adults: 2, children: 2 });
});

test('hotel search carries dates and guest count into the booking and preserves a matching saved split', async () => {
  const search = '?' + new URLSearchParams({ ...dates, guests: '4' });
  for (const saved of [null, { ...dates, checkIn: '2090-01-02', guests: { adults: 2, children: 2 } }]) {
    const { booking } = await hotelBooking({ search, saved }).draw();
    assert.equal(booking.checkIn, dates.checkIn);
    assert.equal(booking.roomId, 'family');
    assert.deepEqual({ ...booking.guests }, saved?.guests ?? { adults: 4, children: 0 });
  }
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
