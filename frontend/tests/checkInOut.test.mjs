import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componentHarness, find, flush, loadModule } from './componentHarness.mjs';

const arrival = { _id: 'stay', bookingId: 'BOOK-1', guest: { name: 'Asha' }, room: { type: 'Double', number: '101' } };
const ok = (...data) => ({ success: true, data });

function reception(api, modal = () => {}) {
  const { react, jsx, render } = componentHarness();
  const View = loadModule('features/staff/reception/pages/CheckInOutView.jsx', {
    react, 'react/jsx-runtime': { jsx, jsxs: jsx }, 'lucide-react': {}, './CheckInOutView.css': {},
    './ActionModals': {}, './RoomBlockedPicker': 'blocked', './CheckInRoomSelect': 'rooms', '../registration/RegistrationCheck': 'registration',
    '../registration/BulkCheckInResult': 'bulk-result',
    '../../../../core/hooks/useTheme': { useTheme: () => ({}) },
    '../../../../shared/hooks/useModalA11y': modal,
    '../lib/useGuestPhotoUpdates': () => {},
    '../../../../core/utils/bookingRef': { bookingRef: id => id },
    'react-toastify': { toast: { success() {} } },
    '../../../../core/api/services/reception.service': {
      getGuestCommunicationTemplates: async () => ok(),
      getTodayArrivals: async () => ok(arrival),
      getTodayDepartures: async () => ok(),
      ...api,
    },
  }, { document: { addEventListener() {}, removeEventListener() {} } }).default;
  const draw = () => render(View);
  const button = label => find(draw(), n => n.type === 'button' && JSON.stringify(n.props.children).includes(label));
  const search = value => find(draw(), n => n.props.placeholder === 'Search guest, booking, room').onChange({ target: { value } });
  draw();
  return { draw, button, search };
}

test('check-in names the dialog and supports keyboard dismissal except during submission', async () => {
  let options, finish;
  const { draw, button } = reception({
    performCheckIn: () => new Promise(resolve => { finish = resolve; }),
  }, (_, next) => { options = next; });
  const dialog = () => find(draw(), n => n.props.role === 'dialog');
  await flush();
  button('Check In').onClick();
  const title = dialog()['aria-labelledby'];
  assert.equal(find(draw(), n => n.props.id === title).children, 'Guest Check-In');
  assert.ok(options.isOpen && options.canClose);
  options.onClose();
  assert.equal(dialog(), undefined);
  button('Check In').onClick();
  const pending = button('Confirm Check-In').onClick();
  draw();
  assert.equal(options.canClose, false);
  finish({ success: true });
  await pending;
  assert.equal(dialog(), undefined);
});

test('Escape only dismisses the top dialog when checkout opens over check-in', () => {
  const { react, render } = componentHarness();
  const listeners = new Set();
  const document = {
    body: { style: { overflow: 'auto' } },
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn),
  };
  const useModal = loadModule('shared/hooks/useModalA11y.js', { react }, {
    document, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
  }).default;
  const outer = { current: {} }, inner = { current: {} }, closed = [];
  const draw = (arriving, leaving, busy = false) => render(() => {
    useModal(outer, { isOpen: arriving, onClose: () => closed.push('check-in') });
    useModal(inner, { isOpen: leaving, canClose: !busy, onClose: () => closed.push('checkout') });
  });
  const escape = () => listeners.forEach(fn => fn({ key: 'Escape', stopPropagation() {} }));
  draw(true, false);
  draw(true, true, true);
  escape();
  assert.deepEqual(closed, []);
  draw(true, true);
  escape();
  assert.deepEqual(closed, ['checkout']);
  draw(true, false);
  assert.equal(document.body.style.overflow, 'hidden');
  escape();
  assert.deepEqual(closed, ['checkout', 'check-in']);
  draw(false, false);
  assert.equal(document.body.style.overflow, 'auto');
  assert.equal(listeners.size, 0);
});

test('failed departures can retry while arrivals stay usable and selected', async () => {
  let arrivals = 0, departures = 0;
  const { draw, button } = reception({
    getTodayArrivals: async () => { arrivals++; return ok(arrival); },
    getTodayDepartures: async () => {
      if (++departures === 1) throw new Error('Offline');
      return ok();
    },
  });
  await flush();
  assert.match(JSON.stringify(draw()), /Asha/);
  button('Select Visible').onClick();
  button('Departures').onClick();
  assert.match(JSON.stringify(find(draw(), n => n.props.role === 'alert') ?? null), /departures/i);
  assert.doesNotMatch(JSON.stringify(draw()), /cio-empty-state|cio-stats-grid/);
  button('Retry').onClick();
  await flush();
  assert.match(JSON.stringify(draw()), /cio-empty-state/);
  button('Arrivals').onClick();
  assert.match(JSON.stringify(draw()), /Bulk Check-In \(1\)/);
  assert.deepEqual([arrivals, departures], [1, 2]);
});

test('an unsuccessful arrival response does not hide or delay departures', async () => {
  let finish;
  const { draw, button } = reception({
    getTodayArrivals: () => new Promise(resolve => { finish = resolve; }),
    getTodayDepartures: async () => ok({ ...arrival, guest: { name: 'Dev' } }),
  });
  await flush();
  button('Departures').onClick();
  assert.match(JSON.stringify(draw()), /Dev/);
  finish({ success: false });
  await flush();
  assert.equal(find(draw(), n => n.props.role === 'alert'), undefined);
  button('Arrivals').onClick();
  assert.match(JSON.stringify(find(draw(), n => n.props.role === 'alert')), /arrivals/i);
  assert.doesNotMatch(JSON.stringify(draw()), /cio-empty-state/);
});

test('retrying arrivals after both requests fail keeps the departures error visible', async () => {
  let calls = 0;
  const { draw, button } = reception({
    getTodayArrivals: async () => ++calls === 1 ? { success: true, data: null } : ok(arrival),
    getTodayDepartures: async () => ({ success: false }),
  });
  await flush();
  assert.ok(find(draw(), n => n.props.role === 'alert'));
  await button('Retry').onClick();
  assert.match(JSON.stringify(draw()), /Asha/);
  button('Departures').onClick();
  assert.ok(find(draw(), n => n.props.role === 'alert'));
  assert.doesNotMatch(JSON.stringify(draw()), /cio-empty-state/);
});

test('a reassigned arrival immediately shows the confirmed room and is searchable', async () => {
  const calls = [];
  const { draw, button, search } = reception({
    performCheckIn: async (id, body) => {
      calls.push([id, body.roomId]);
      return { success: true, movedFrom: '101', data: { room: { type: 'Suite', roomNumber: 'B204' } } };
    },
  });
  await flush();
  button('Check In').onClick();
  find(draw(), n => n.type === 'rooms').onChange('target', { roomNumber: 'Old label' });
  await button('Confirm Check-In').onClick();
  assert.deepEqual(calls, [['stay', 'target']]);
  search('b204');
  assert.match(JSON.stringify(draw()), /Suite.*B204.*Completed/);
  search('101');
  assert.match(JSON.stringify(draw()), /cio-empty-state/);
});

test('the blocked-room picker can supply a replacement number when the response omits room details', async () => {
  const { draw, button, search } = reception({
    performCheckIn: async (_, body) => {
      if (!body.roomId) throw { response: { data: { code: 'ROOM_OCCUPIED' } } };
      return { success: true, movedFrom: '101' };
    },
  });
  await flush();
  button('Check In').onClick();
  await button('Confirm Check-In').onClick();
  await find(draw(), n => n.type === 'blocked').onCheckIn({ roomId: 'free' }, { roomNumber: 205 });
  search('205');
  assert.match(JSON.stringify(draw()), /Double.*205.*Completed/);
});
