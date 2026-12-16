// A complete guest register for tests that check guests in.

export const completeAdult = (fullName = 'Ram Thapa', extra = {}) => ({
  kind: 'adult',
  fullName,
  nationality: 'Nepali',
  idType: 'citizenship',
  idNumber: '27-01-75-12345',
  phone: '9812345678',
  permanentAddress: 'Pokhara-8, Kaski',
  ...extra,
});

/** Registers one adult (or the given guests) on a booking, straight in the database. */
export async function registerStay(booking, guests = [completeAdult()]) {
  const { StayGuest } = await import('../../models/stayGuest.schema.js');
  const now = new Date();
  const many = guests.filter((g) => g.kind !== 'child').length > 1;
  await StayGuest.insertMany(guests.map((g, position) => ({
    hotel: booking.hotel?._id || booking.hotel,
    company: booking.company,
    booking: booking._id,
    position,
    ...g,
    ...(many && g.kind !== 'child' ? { consentSignedAt: now } : {}),
  })));
}
