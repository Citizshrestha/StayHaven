/**
 * wipe-demo-data.js — one-off cleanup of live demo/test data.
 *
 * Permanently deletes:
 *   - orders         (order cards on waiter/kitchen/reception dashboards)
 *   - diningsessions (restaurant bills / table tabs)
 *   - notifications  (bell/notification centre)
 *   - messages       (chat history + call_request call records)
 *   - demo guests    (seeded accounts with @example.com emails)
 *   - demo bookings  (bookings belonging to those demo guests)
 *   - demo invoices  (billing records for those demo guests/bookings)
 *
 * Everything else (users, hotels, rooms, menu, real guests, real bookings)
 * is left untouched.
 *
 * Usage:  node scripts/wipe-demo-data.js
 */
import mongoose from 'mongoose';
import connectDB from '../config/db.js';
import 'dotenv/config';

const uri = process.env.MONGODB_URI;
if (!uri) {
    console.error('❌ MONGODB_URI is not set in backend/.env');
    process.exit(1);
}

const targets = ['orders', 'diningsessions', 'notifications', 'messages'];

try {
    console.log('🔌 Connecting to MongoDB (via config/db.js, same as the server)...');
    const connected = await connectDB();
    if (!connected || !mongoose.connection.db) {
        throw new Error('Could not connect to MongoDB');
    }
    const db = mongoose.connection.db;
    console.log(`✅ Connected to database: ${db.databaseName}`);

    for (const name of targets) {
        const collection = db.collection(name);
        const count = await collection.countDocuments({});
        if (count === 0) {
            console.log(`✔ ${name}: already empty`);
            continue;
        }
        const result = await collection.deleteMany({});
        console.log(`🗑️  ${name}: deleted ${result.deletedCount} document(s)`);
    }

    // ── Demo guests (@example.com seed accounts) + their bookings/invoices ──
    const guests = db.collection('guests');
    const demoGuests = await guests
        .find({ email: { $regex: /@example\.com$/i } })
        .project({ _id: 1, fullName: 1 })
        .toArray();

    if (demoGuests.length > 0) {
        const demoGuestIds = demoGuests.map((g) => g._id);

        // Bookings that reference the demo guests (guest may be ObjectId or populated doc)
        const bookings = db.collection('bookings');
        const demoBookings = await bookings
            .find({ $or: [{ guest: { $in: demoGuestIds } }, { 'guest._id': { $in: demoGuestIds } }] })
            .project({ _id: 1 })
            .toArray();
        const demoBookingIds = demoBookings.map((b) => b._id);

        // Invoices for those demo guests/bookings
        const invoices = db.collection('invoices');
        const invoiceFilter = {
            $or: [
                { guest: { $in: demoGuestIds } },
                { 'guest._id': { $in: demoGuestIds } },
                ...(demoBookingIds.length ? [{ booking: { $in: demoBookingIds } }] : []),
            ],
        };
        const invoiceCount = await invoices.countDocuments(invoiceFilter);
        if (invoiceCount > 0) {
            const invResult = await invoices.deleteMany(invoiceFilter);
            console.log(`🗑️  invoices (demo): deleted ${invResult.deletedCount} document(s)`);
        } else {
            console.log('✔ invoices (demo): none found');
        }

        if (demoBookingIds.length > 0) {
            const bkResult = await bookings.deleteMany({ _id: { $in: demoBookingIds } });
            console.log(`🗑️  bookings (demo): deleted ${bkResult.deletedCount} document(s)`);
        } else {
            console.log('✔ bookings (demo): none found');
        }

        const gstResult = await guests.deleteMany({ _id: { $in: demoGuestIds } });
        console.log(`🗑️  guests (demo @example.com): deleted ${gstResult.deletedCount} document(s)`);
    } else {
        console.log('✔ guests (demo @example.com): none found');
    }

    console.log('✅ Cleanup complete.');
} catch (err) {
    console.error('❌ Cleanup failed:', err?.message || err);
    process.exitCode = 1;
} finally {
    await mongoose.disconnect().catch(() => {});
}

