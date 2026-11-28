import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { withEphemeralWalletDatabase } from './helpers/ephemeralWalletDatabase.js';

// A guest's photo is on their account; every hotel's guest record shows it,
// and changing it reaches those hotels at once.
test('guest photos reach the hotel guest records and staff screens', { timeout: 600000 }, async () => {
  await withEphemeralWalletDatabase(async () => {
    const { User } = await import('../models/user.schema.js');
    const { Guest } = await import('../models/guest.schema.js');
    const records = await import('../services/guestRecords.js');
    await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

    const company = new mongoose.Types.ObjectId();
    const hotelA = new mongoose.Types.ObjectId();
    const hotelB = new mongoose.Types.ObjectId();
    const user = await User.create({ fullname: 'Cyclone', username: 'cyc', email: 'Cyclone@Example.test', password: 'isolated-tests-only', profilePicture: 'https://img.test/old.jpg' });
    const guest = (hotel, extra = {}) => Guest.create({ hotel, company, fullName: 'Cyclone', email: 'cyclone@example.test', guestId: `G-${new mongoose.Types.ObjectId()}`, ...extra });
    const gA = await guest(hotelA);
    const gB = await guest(hotelB, { avatarUrl: 'https://img.test/stale.jpg' });
    const walkIn = await Guest.create({ hotel: hotelA, company, fullName: 'No Account', email: 'nobody@example.test', guestId: 'G-walkin', avatarUrl: 'https://img.test/desk.jpg' });

    // Opening a hotel's guest list fills in photos from accounts.
    await records.fillGuestPhotos({ hotel: hotelA });
    assert.equal((await Guest.findById(gA._id).lean()).avatarUrl, 'https://img.test/old.jpg');
    assert.equal((await Guest.findById(walkIn._id).lean()).avatarUrl, 'https://img.test/desk.jpg', 'no account: left alone');
    assert.equal((await Guest.findById(gB._id).lean()).avatarUrl, 'https://img.test/stale.jpg', 'other hotels untouched');

    // A new photo updates every hotel and tells their staff.
    await User.updateOne({ _id: user._id }, { profilePicture: 'https://img.test/new.jpg' });
    await records.shareGuestPhoto(user._id);
    assert.equal((await Guest.findById(gA._id).lean()).avatarUrl, 'https://img.test/new.jpg');
    assert.equal((await Guest.findById(gB._id).lean()).avatarUrl, 'https://img.test/new.jpg');

    // Removing the photo clears it everywhere.
    await User.updateOne({ _id: user._id }, { profilePicture: '' });
    await records.shareGuestPhoto(user._id);
    assert.equal((await Guest.findById(gA._id).lean()).avatarUrl, undefined);
  });
});
