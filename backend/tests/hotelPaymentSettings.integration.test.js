import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// Hotel payment settings: a hotel's bank account and its own eSewa / Khalti /
// bank QR codes, who may edit them, and what a paying guest gets back.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);

test('hotel payment QR and bank account settings', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Hotel } = await import('../models/hotel.schema.js');
    const { HotelPaymentQr } = await import('../models/hotelPaymentQr.schema.js');
    const settings = await import('../controllers/hotelPaymentSettingsController.js');
    const hotels = await import('../controllers/hotelController.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const call = (handler, req) => new Promise((resolve, reject) => {
      const res = {
        statusCode: 200,
        headers: {},
        set(k, v) { this.headers[k] = v; return this; },
        status(code) { this.statusCode = code; return this; },
        json(body) { resolve({ status: this.statusCode, body }); return this; },
      };
      Promise.resolve(handler({ params: {}, query: {}, body: {}, get: () => 'test', ip: '127.0.0.1', ...req }, res, (err) => {
        if (err) resolve({ status: err.statusCode || err.status || 500, body: { message: err.message } });
        else reject(new Error('next() without error'));
      })).catch(reject);
    });

    const company = new mongoose.Types.ObjectId();
    const otherCompany = new mongoose.Types.ObjectId();
    const mkHotel = (name, comp, owner) => Hotel.create({ name, description: 'fixture', category: 'Hotel', starRating: 3, owner, company: comp,
      location: { city: 'Kathmandu', address: 'x' }, contact: { phone: '9800000000', email: `${name.replace(/\s/g, '')}@pay.test` },
      images: ['https://pay.invalid/h.jpg'], priceRange: { min: 1, max: 2 }, status: 'approved', isActive: true });
    const owner = await User.create({ fullname: 'Owner', username: 'owner-p', email: 'owner@pay.test', password: 'isolated-tests-only', companyRole: 'owner', company });
    const hotel = await mkHotel('Pay Hotel', company, owner._id);
    const sister = await mkHotel('Sister Hotel', company, owner._id);
    const foreign = await mkHotel('Foreign Hotel', otherCompany, new mongoose.Types.ObjectId());
    const admin = await User.create({ fullname: 'Hotel Admin', username: 'ha-p', email: 'ha@pay.test', password: 'isolated-tests-only',
      companyRole: 'hoteladmin', company, assignedProperties: [hotel._id] });
    const guest = await User.create({ fullname: 'Guest', username: 'guest-p', email: 'g@pay.test', password: 'isolated-tests-only' });
    const as = (user, id, extra = {}) => ({ user, params: { id: String(id), ...(extra.params || {}) }, body: extra.body || {}, file: extra.file });

    // Nothing configured: guests are told direct payment is off.
    let details = await call(hotels.getBankTransferDetails, { params: { id: String(hotel._id) } });
    assert.equal(details.body.enabled, false);
    assert.equal((await call(hotels.getHotelById, { params: { id: String(hotel._id) } })).body.hotel.bankTransferEnabled, false);

    // A hotel admin edits only hotels assigned to them; never another company's.
    assert.equal((await call(settings.getPaymentSettings, as(admin, hotel._id))).status, 200);
    assert.equal((await call(settings.getPaymentSettings, as(admin, sister._id))).status, 404);
    assert.equal((await call(settings.getPaymentSettings, as(owner, sister._id))).status, 200);
    assert.equal((await call(settings.getPaymentSettings, as(owner, foreign._id))).status, 404);
    assert.equal((await call(settings.getPaymentSettings, as(admin, 'not-an-id'))).status, 404);

    // QR upload: validation.
    const qr = (user, provider, body, file, id = hotel._id) => call(settings.saveQr, as(user, id, { params: { provider }, body, file: file && { buffer: file } }));
    assert.equal((await qr(admin, 'paypal', { payeeName: 'Pay Hotel' }, PNG)).status, 400);
    assert.equal((await qr(admin, 'esewa', { payeeName: 'Pa' }, PNG)).status, 400);
    assert.equal((await qr(admin, 'esewa', { payeeName: 'Pay Hotel' })).status, 400, 'first save needs an image');
    assert.equal((await qr(admin, 'esewa', { payeeName: 'Pay Hotel' }, Buffer.from('GIF89a not allowed here'))).status, 400);
    assert.equal((await qr(admin, 'esewa', { payeeName: 'Pay Hotel', payeeId: 'bad;id' }, PNG)).status, 400);
    assert.equal((await qr(admin, 'esewa', { payeeName: 'Pay Hotel' }, PNG, sister._id)).status, 404);
    assert.equal(await HotelPaymentQr.countDocuments(), 0);

    // Add eSewa, then change only the name (image kept), then replace the image.
    const added = await qr(admin, 'esewa', { payeeName: '  Pay Hotel <b>Pvt</b> ', payeeId: '9800000001' }, PNG);
    assert.equal(added.status, 201);
    assert.equal(added.body.data.payeeName, 'Pay Hotel bPvt/b');
    assert.match(added.body.data.image, /^data:image\/png;base64,/);
    const renamed = await qr(admin, 'esewa', { payeeName: 'Pay Hotel Pvt Ltd', payeeId: '9800000001' });
    assert.equal(renamed.status, 200);
    assert.match(renamed.body.data.image, /^data:image\/png;base64,/);
    assert.match((await qr(admin, 'esewa', { payeeName: 'Pay Hotel Pvt Ltd' }, JPEG)).body.data.image, /^data:image\/jpeg;base64,/);
    // Two simultaneous first uploads of the same QR end as one record.
    const race = await Promise.all([qr(owner, 'khalti', { payeeName: 'Pay Hotel' }, PNG), qr(admin, 'khalti', { payeeName: 'Pay Hotel' }, PNG)]);
    assert.ok(race.every((r) => r.status === 200 || r.status === 201));
    assert.equal(await HotelPaymentQr.countDocuments({ provider: 'khalti' }), 1);
    assert.deepEqual((await Hotel.findById(hotel._id).lean()).paymentQrProviders.sort(), ['esewa', 'khalti']);

    // A QR alone turns on direct payment for guests, without a bank account.
    assert.equal((await call(hotels.getHotelById, { params: { id: String(hotel._id) } })).body.hotel.bankTransferEnabled, true);
    assert.equal((await call(hotels.getHotelById, { params: { id: String(hotel._id) } })).body.hotel.paymentQrProviders, undefined);
    details = await call(hotels.getBankTransferDetails, { user: guest, params: { id: String(hotel._id) } });
    assert.equal(details.body.enabled, true);
    assert.equal(details.body.account, null);
    assert.deepEqual(details.body.qrs.map((q) => q.provider), ['esewa', 'khalti']);
    assert.equal(details.body.qrs[0].payeeName, 'Pay Hotel Pvt Ltd');
    assert.match(details.body.qrs[0].image, /^data:image\/jpeg;base64,/);

    // Bank account: validation, then both together.
    const bank = (user, body, id = hotel._id) => call(settings.saveBankAccount, as(user, id, { body }));
    assert.equal((await bank(admin, { enabled: 'yes' })).status, 400);
    assert.equal((await bank(admin, { enabled: true, accountName: 'Pay Hotel', bankName: 'NIC Asia', accountNumber: '12' })).status, 400);
    assert.equal((await bank(admin, { enabled: true, accountName: 'Pay Hotel', bankName: 'NIC Asia', accountNumber: { $gt: '' } })).status, 400);
    assert.equal((await bank(admin, { enabled: true, accountName: 'Pay Hotel', bankName: 'NIC Asia', accountNumber: '0123456789', branch: 'Thamel' })).status, 200);
    assert.equal((await bank(admin, { enabled: true, accountName: 'X', bankName: 'Y', accountNumber: '0123456789' }, foreign._id)).status, 404);
    details = await call(hotels.getBankTransferDetails, { user: guest, params: { id: String(hotel._id) } });
    assert.equal(details.body.account.accountNumber, '0123456789');
    assert.equal(details.body.qrs.length, 2);
    const own = await call(settings.getPaymentSettings, as(admin, hotel._id));
    assert.equal(own.body.data.bankAccount.branch, 'Thamel');
    assert.equal(own.body.data.qrs.length, 2);

    // Removing: twice is a clean 404; removing everything turns direct payment off.
    const del = (user, provider) => call(settings.deleteQr, as(user, hotel._id, { params: { provider } }));
    assert.equal((await del(admin, 'esewa')).status, 200);
    assert.equal((await del(admin, 'esewa')).status, 404);
    assert.equal((await del(owner, 'khalti')).status, 200);
    assert.deepEqual((await Hotel.findById(hotel._id).lean()).paymentQrProviders, []);
    assert.equal((await bank(admin, { enabled: false, accountName: 'Pay Hotel', bankName: 'NIC Asia', accountNumber: '0123456789' })).status, 200);
    details = await call(hotels.getBankTransferDetails, { user: guest, params: { id: String(hotel._id) } });
    assert.equal(details.body.enabled, false);
    // Turning bank transfer off keeps the details for next time.
    assert.equal((await call(settings.getPaymentSettings, as(admin, hotel._id))).body.data.bankAccount.accountNumber, '0123456789');
  });
});
