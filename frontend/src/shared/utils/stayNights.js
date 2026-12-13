// Match backend/utils/stayNights.js for previews. Saved bookings carry the billed duration.
const NPT_OFFSET_MS = (5 * 60 + 45) * 60000;
const day = timestamp => Math.floor((timestamp + NPT_OFFSET_MS) / 86400000);

export function nightsBetween(checkIn, checkOut) {
  if (!checkIn || !checkOut) return 0;
  const start = new Date(checkIn).getTime();
  const end = new Date(checkOut).getTime();
  return end > start ? Math.max(1, day(end) - day(start)) : 0;
}
