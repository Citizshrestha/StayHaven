// Date filters for the Reservations list. Pure functions so they can be tested.
//
// Every range starts at local midnight and stops just before the next range
// starts, so the whole last day counts. Online bookings store check-in as UTC
// midnight (05:45 in Nepal), which an "ends at midnight on the 30th" range
// would wrongly leave out.

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/** [from, to) for a date filter, or null for "all time" / unknown filters. */
export function dateFilterRange(filter, now = new Date()) {
  const today = startOfDay(now);
  switch (filter) {
    case 'today':
      return [today, new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)];
    case 'this-week': {
      const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - today.getDay());
      return [from, new Date(from.getFullYear(), from.getMonth(), from.getDate() + 7)];
    }
    case 'this-month':
      return [new Date(now.getFullYear(), now.getMonth(), 1), new Date(now.getFullYear(), now.getMonth() + 1, 1)];
    case 'last-month':
      return [new Date(now.getFullYear(), now.getMonth() - 1, 1), new Date(now.getFullYear(), now.getMonth(), 1)];
    default:
      return null;
  }
}

/** Whether a booking's check-in falls inside the chosen date filter. */
export function matchesDateFilter(checkIn, filter, now = new Date()) {
  const range = dateFilterRange(filter, now);
  if (!range) return true;
  const t = new Date(checkIn).getTime();
  if (Number.isNaN(t)) return false;
  return t >= range[0].getTime() && t < range[1].getTime();
}
