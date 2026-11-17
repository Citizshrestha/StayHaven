import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// One VAT rule for room bookings: a platform setting (default 13%) that every
// booking path uses, that the hotel page previews, and that never re-prices
// an existing booking.
test('room booking VAT against an owned ephemeral replica set', { timeout: 300000 }, async (t) => {
  await withEphemeralWalletDatabase(async (db) => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Booking } = await import('../models/booking.schema.js');
    const { PlatformSettings } = await import('../models/platformSettings.model.js');
    const { bookingQuote } = await import('../utils/paymentMoney.js');
    const { getBookingTaxRate, clearBookingTaxRateCache } = await import('../services/bookingTax.js');
    const settings = await import('../controllers/systemConfig.controller.js');
    const hotels = await import('../controllers/hotelController.js');
    const bookings = await import('../controllers/bookingController.js');
    await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, headers: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { success: false, message: err.message } });
        else reject(new Error('next() called without error'));
      })).catch(reject);
    });

    async function fixtures() {
      const company = new mongoose.Types.ObjectId();
      const superadmin = await User.create({ fullname: 'Super', username: 'super', email: 'super@x.test', password: 'isolated-tests-only' });
      const owner = await User.create({ fullname: 'Owner', username: 'owner', email: 'owner@x.test', password: 'isolated-tests-only', companyRole: 'owner', company });
      const hotel = await Hotel.create({
        company, owner: owner._id, name: 'Tax Hotel', description: 'fixture', category: 'Hotel', starRating: 3,
        location: { city: 'Pokhara', address: 'Lakeside' }, contact: { phone: '9800000000', email: 'h@x.test' },
        images: ['https://tests.invalid/h.jpg'], priceRange: { min: 2500, max: 2500 }, status: 'approved', isActive: true,
      });
      const receptionist = await User.create({ fullname: 'Desk', username: 'desk', email: 'desk@x.test', password: 'isolated-tests-only', companyRole: 'receptionist', company, assignedProperties: [hotel._id], isActive: true });
      const room = await Room.create({ hotel: hotel._id, company, roomName: 'Lake view', roomNumber: '301', type: 'double', price: 2500, status: 'available', maxGuests: 2 });
      return { company, superadmin, hotel, receptionist, room };
    }
    const scenario = (name, run) => t.test(name, async () => {
      await db.reset();
      clearBookingTaxRateCache();
      await run(await fixtures());
    });

    await t.test('the quote adds VAT once, rounded to whole rupees', () => {
      assert.deepEqual(bookingQuote(2500, 2, 13), { subtotalPaisa: 500000, taxPaisa: 65000, totalPaisa: 565000, taxRate: 13 });
      assert.deepEqual(bookingQuote(999.5, 1, 13), { subtotalPaisa: 99950, taxPaisa: 13000, totalPaisa: 112950, taxRate: 13 });
      assert.throws(() => bookingQuote(1000, 1, undefined), /tax rate/);
      assert.throws(() => bookingQuote(1000, 0, 13), /at least one night/);
    });

    await scenario('default is 13% and the hotel page exposes it for the price preview', async (f) => {
      assert.equal(await getBookingTaxRate(), 13);
      const detail = await call(hotels.getHotelById, { params: { id: String(f.hotel._id) } });
      assert.equal(detail.status, 200);
      assert.equal(detail.body.hotel.bookingTaxRate, 13);
      assert.equal(detail.body.hotel.restaurantBilling, undefined, 'internal billing settings stay private');
    });

    await scenario('front-desk bookings are charged the same VAT as online bookings', async (f) => {
      const checkIn = new Date(Date.now() + 5 * 86400000);
      const checkOut = new Date(checkIn.getTime() + 2 * 86400000);
      const created = await call(bookings.createNewBooking, { user: f.receptionist, body: {
        hotelId: String(f.hotel._id), roomId: String(f.room._id), guestName: 'Maya Tamang', guestPhone: '9811111111',
        checkIn: checkIn.toISOString(), checkOut: checkOut.toISOString(), numGuests: 2,
      } });
      assert.equal(created.status, 201, created.body.message);
      const stored = await Booking.findOne({ room: f.room._id });
      assert.equal(stored.totalAmount, 5650, '2 nights x Rs 2,500 + 13% VAT');
      assert.equal(stored.priceBreakdown.taxRate, 13);
      assert.equal(stored.currency, 'NPR');
    });

    await scenario('superadmin can change the rate; existing bookings keep theirs; bad values are refused', async (f) => {
      const old = await Booking.create({ hotel: f.hotel._id, company: f.company, room: f.room._id, checkIn: new Date(), checkOut: new Date(Date.now() + 86400000), guests: { adults: 1 }, totalAmount: 2825, priceBreakdown: bookingQuote(2500, 1, 13) });
      for (const bad of [-1, 51, '13', null]) {
        const refused = await call(settings.updatePlatformSettings, { user: f.superadmin, body: { bookingTaxRate: bad } });
        assert.equal(refused.status, 400, `rejects ${JSON.stringify(bad)}`);
      }
      const updated = await call(settings.updatePlatformSettings, { user: f.superadmin, body: { bookingTaxRate: 10 } });
      assert.equal(updated.status, 200, updated.body.message);
      assert.equal((await PlatformSettings.findById('singleton')).bookingTaxRate, 10);
      assert.equal(await getBookingTaxRate(), 10, 'the cache is cleared on save');
      const detail = await call(hotels.getHotelById, { params: { id: String(f.hotel._id) } });
      assert.equal(detail.body.hotel.bookingTaxRate, 10);
      const unchanged = await Booking.findById(old._id);
      assert.equal(unchanged.totalAmount, 2825);
      assert.equal(unchanged.priceBreakdown.taxRate, 13);
    });
  });
});
