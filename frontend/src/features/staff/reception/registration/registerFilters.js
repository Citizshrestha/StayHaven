// The server interprets both dates as whole days at the property.
export const registerDay = (now = new Date(), timeZone = 'Asia/Kathmandu') =>
  new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short' }).format(now);

export function registerQuery({ visitors, inside, foreign, from, to }) {
  if (visitors && inside) return { inside: '1' };
  const elapsed = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(elapsed) || elapsed < 0) return { error: 'Choose a valid start and end date.' };
  if (elapsed >= 92 * 86400000) return { error: 'Choose up to 92 days, including both dates.' };
  return { from, to, ...(!visitors && foreign ? { foreign: '1' } : {}) };
}

// Bookings checked in before the register was introduced may have no register
// entries at all. Use the checked-in bookings list when choosing a host.
export async function visitorHosts(getReservations, cancelled) {
  const hosts = new Map();
  let cursor;
  do {
    const result = await getReservations({ status: 'Checked In', limit: 100, cursor });
    if (cancelled()) return [];
    for (const stay of result.data) {
      if (stay.room?.number && stay.status === 'Checked In') {
        hosts.set(stay._id, { id: stay._id, room: stay.room.number, name: stay.guest.name });
      }
    }
    const next = result.pagination?.nextCursor;
    if (next && next === cursor) throw new Error('Could not load more rooms.');
    cursor = next;
  } while (cursor);
  return [...hosts.values()].sort((a, b) => String(a.room).localeCompare(String(b.room), 'en', { numeric: true }));
}
