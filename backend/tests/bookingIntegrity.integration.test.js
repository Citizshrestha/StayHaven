import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

test('booking isolation, extensions and inventory holds', { timeout: 600000 }, async t => {
  await withEphemeralWalletDatabase(async () => {
    const { Booking } = await import('../models/booking.schema.js');
    const { Room } = await import('../models/room.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { User } = await import('../models/user.schema.js');
    const { Invoice } = await import('../models/invoice.schema.js');
    const { PaymentTransaction } = await import('../models/paymentTransaction.schema.js');
    const { WalletPaymentAttempt } = await import('../models/walletPaymentAttempt.schema.js');
    const handlers = await import('../controllers/bookingController.js');
    const extensions = await import('../controllers/extendBookingHandler.js');
    const call = (handler, req) => new Promise(resolve => handler({ params: {}, query: {}, body: {}, ...req }, {
      statusCode: 200, status(code) { this.statusCode = code; return this; },
      json(body) { resolve({ status: this.statusCode, body }); },
    }, error => resolve({ status: error.statusCode || error.status || 500, body: { message: error.message } })));
    await Promise.all(Object.values(mongoose.models).map(model => model.init()));
    const company = new mongoose.Types.ObjectId();
    const user = await User.create({ fullname: 'Test Guest', username: 'booking-guest', email: 'booking@tests.invalid', password: 'local-fixture-only' });
    const hotel = await Hotel.create({ name: 'Booking Hotel', company, owner: user._id, description: 'fixture', category: 'Hotel', starRating: 3,
      location: { city: 'Kathmandu', address: 'Test Street' }, contact: { phone: '9800000000', email: 'h@tests.invalid' },
      images: ['https://tests.invalid/h.jpg'], priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const room = await Room.create({ hotel: hotel._id, company, roomName: 'Double', roomNumber: '101', type: 'double',
      price: 1000, status: 'available', capacity: { adults: 2, children: 0 }, maxGuests: 2 });
    const today = new Date().setUTCHours(12, 0, 0, 0);
    const day = n => new Date(today + n * 86400000);
    const base = { user: user._id, hotel: hotel._id, company, room: room._id, guests: { adults: 1 },
      checkIn: day(2), checkOut: day(4), totalAmount: 2240, status: 'Confirmed', paymentStatus: 'paid', paidAmount: 2240 };
    const booking = await Booking.create(base);
    await t.test('saving an unrelated field preserves historically billed nights', async () => {
      const old = await Booking.create({ ...base, checkIn: day(70), checkOut: new Date(+day(72) + 1),
        totalAmount: 3360, paidAmount: 3360 });
      await old.updateOne({ durationNights: 3 });
      const saved = await Booking.findById(old._id);
      saved.specialRequests = 'Quiet room';
      await saved.save();
      const reloaded = await Booking.findById(old._id);
      assert.equal(reloaded.durationNights, 3);
      assert.equal(reloaded.totalAmount, 3360);
    });
    const owner = { _id: user._id, companyRole: 'owner', company };
    await t.test('companyless staff cannot read another booking', async () => {
      const response = await call(handlers.getBookingById, { user: { _id: new mongoose.Types.ObjectId(), companyRole: 'receptionist' }, params: { id: String(booking._id) } });
      assert.equal(response.status, 403, response.body.message);
    });
    await t.test('partial date edits fail explicitly', async () => {
      const response = await call(handlers.modifyBooking, { user: owner, params: { id: String(booking._id) }, body: { checkOut: day(5).toISOString() } });
      assert.equal(response.status, 400, response.body.message);
    });
    await t.test('extensions reject strings and fractional nights', async () => {
      for (const additionalNights of ['2', 1.5, -1]) {
        const response = await call(extensions.extendBooking, { user, params: { id: String(booking._id) }, body: { additionalNights } });
        assert.equal(response.status, 400, response.body.message);
      }
    });
    const hold = await Booking.create({ ...base, checkIn: day(4), checkOut: day(6), status: 'Pending', paymentHoldExpiresAt: day(1) });
    await t.test('live payment holds prevent extension', async () => {
      const response = await call(extensions.extendBooking, { user, params: { id: String(booking._id) }, body: { additionalNights: 1 } });
      assert.equal(response.status, 409, response.body.message);
    });
    await t.test('expired holds release inventory and added nights reopen paid balances', async () => {
      hold.paymentHoldExpiresAt = day(-1); await hold.save();
      const invoice = await Invoice.create({ hotel: hotel._id, company, booking: booking._id, guest: new mongoose.Types.ObjectId(),
        charges: { room: 2000, extras: 0, taxRate: 12, tax: 240, total: 2240 }, paid: 2240, balance: 0, status: 'paid' });
      const response = await call(extensions.extendBooking, { user, params: { id: String(booking._id) }, body: { additionalNights: 1 } });
      assert.equal(response.status, 200, response.body.message);
      const updated = await Booking.findById(booking._id);
      assert.equal(updated.totalAmount, 3360);
      assert.equal(updated.paymentStatus, 'partial');
      assert.equal(updated.durationNights, 3);
      const billed = await Invoice.findById(invoice._id);
      assert.equal(billed.nights, 3);
      assert.equal(billed.balance, 1120);
      assert.equal(billed.status, 'partial');
    });
    const pendingStay = async start => {
      const stay = await Booking.create({ ...base, checkIn: day(start), checkOut: day(start + 2),
        status: 'Pending', paymentStatus: 'unpaid', paidAmount: 0 });
      const invoice = await Invoice.create({ hotel: hotel._id, company, booking: stay._id, guest: new mongoose.Types.ObjectId(),
        charges: { room: 2000, extras: 0, taxRate: 12, tax: 240, total: 2240 }, paid: 0, balance: 2240, status: 'pending' });
      const edit = nights => call(handlers.modifyBooking, { user, params: { id: String(stay._id) },
        body: { checkIn: day(start + 1).toISOString(), checkOut: new Date(+day(start + 1 + nights) + 1).toISOString() } });
      const snapshot = async () => [await Booking.findById(stay._id).lean(), await Invoice.findById(invoice._id).lean(),
        await Room.findById(room._id).lean()];
      return { stay, invoice, edit, snapshot };
    };

    await t.test('bank review blocks repricing but permits a same-price date change and edits after resolution', async () => {
      const { stay, invoice, edit, snapshot } = await pendingStay(10);
      const txn = await PaymentTransaction.create({ hotel: hotel._id, company, booking: stay._id,
        type: 'capture', amount: 2240, method: 'bank-transfer', reference: 'stay-review-test', status: 'pending' });
      const before = await snapshot();
      assert.equal((await edit(3)).status, 409);
      assert.deepEqual(await snapshot(), before);
      assert.equal((await edit(2)).status, 200);
      const moved = await Booking.findById(stay._id);
      const movedInvoice = await Invoice.findById(invoice._id);
      assert.equal(+moved.checkIn, +movedInvoice.checkIn);
      assert.equal(moved.durationNights, 2);
      assert.equal(movedInvoice.nights, 2);
      assert.equal(moved.totalAmount, 2240);
      assert.equal((await PaymentTransaction.findById(txn._id)).amount, 2240);
      await txn.updateOne({ status: 'failed' });
      assert.equal((await edit(3)).status, 200);
      assert.equal((await Invoice.findById(invoice._id)).balance, 3360);
    });

    await t.test('wallet checkout and review protect the booking and invoice, including extension and room changes', async () => {
      const { stay, invoice, edit, snapshot } = await pendingStay(20);
      const attempt = await WalletPaymentAttempt.create({ hotel: hotel._id, company, user: user._id,
        targetType: 'booking', targetId: stay._id, gateway: 'khalti', environment: 'sandbox', amountPaisa: 224000,
        idempotencyKey: 'stay-test', requestHash: 'stay-test', merchantReference: 'stay-test', expiresAt: day(1) });
      const before = await snapshot();
      for (const status of ['initiated', 'pending', 'review']) {
        await attempt.updateOne({ status });
        assert.equal((await edit(1)).status, 409, status);
        assert.deepEqual(await snapshot(), before);
      }
      assert.equal((await edit(2)).status, 200);
      await attempt.updateOne({ status: 'pending', targetType: 'invoice', targetId: invoice._id });
      await stay.updateOne({ status: 'Confirmed' });
      const confirmed = await snapshot();
      const extend = () => call(extensions.extendBooking, { user, params: { id: String(stay._id) }, body: { additionalNights: 1 } });
      assert.equal((await extend()).status, 409);
      assert.deepEqual(await snapshot(), confirmed);
      await attempt.updateOne({ status: 'expired' });
      assert.equal((await extend()).status, 200);
      await stay.updateOne({ status: 'Checked-In' });
      const other = await Room.create({ hotel: hotel._id, company, roomName: 'Suite', roomNumber: '102',
        type: 'double', price: 1500, status: 'available', maxGuests: 2 });
      await attempt.updateOne({ status: 'review', amountPaisa: 336000 });
      const checkedIn = await snapshot();
      const change = await call(handlers.changeGuestRoom, { user: owner, body: { bookingId: String(stay._id), newRoomId: String(other._id) } });
      assert.equal(change.status, 409, change.body.message);
      assert.deepEqual(await snapshot(), checkedIn);
      assert.equal((await Room.findById(other._id)).status, 'available');
    });

    await t.test('booking references remain unique across companies', async () => {
      const copies = await Promise.all([1, 2, 3].map(() => Booking.create({ ...base, company: new mongoose.Types.ObjectId() })));
      assert.equal(new Set(copies.map(item => item.bookingId)).size, 3);
    });
  });
});
