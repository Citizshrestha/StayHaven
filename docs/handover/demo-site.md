# Demo site

The demo loader fills a database with a realistic, complete dataset, so you (or a buyer, or a hotel you're showing it to) can try every screen without setting anything up:

- 6 hotels in Nepal (Thamel, Nagarkot, Phewa, Sarangkot, Chitwan, Lumbini) under several hotel companies
- rooms, rates, menus, tables and QR codes
- staff for every role, guests, past, current and future bookings, payments, invoices, restaurant orders, reviews, memberships, maintenance jobs, monthly hotel bills and sent guest emails
- published sample Privacy Policy and Terms (demo databases only)

## Load it on your computer

```bash
cd backend
npm run seed
```

It uses `MONGODB_URI` from `backend/.env`.

**The loader wipes the database first.** To protect real data it refuses to run when:

- `NODE_ENV=production`, or
- the database is not on your own computer **and** its name doesn't say it's disposable. Names containing `test`, `dev`, `demo`, `seed`, `sandbox`, `local`, `staging` or `e2e` count as disposable, for example `stayhaven_demo`.

To wipe a remote database with another name anyway, repeat its name: `npm run seed -- --wipe=<database name>`.

## Put a demo site online

Use a **separate** database and separate servers from your live site, so demo data can never mix with real bookings.

1. In Atlas, create a database user and use a database named `stayhaven_demo` (any disposable name works).
2. On your computer, point `MONGODB_URI` at it (leave `NODE_ENV` unset) and run `npm run seed`.
3. Deploy a second Render service and Vercel project exactly as in [INSTALL.md](../../INSTALL.md), with that `MONGODB_URI`.
4. Keep payments in sandbox on the demo: `KHALTI_ENV=sandbox`, `ESEWA_ENV=sandbox`.
5. To reset it later (for example before showing it to someone), run step 2 again.

## Demo sign-ins

Every demo account uses the password **`Stayhaven@2026`**. Staff sign in at `/staff/login`, guests at `/guest/login`.

| Role | Email | What to try |
|---|---|---|
| Superadmin | `SUPERADMIN_EMAIL` from `.env` (default `superadmin@stayhaven.test`; password `SUPERADMIN_PASSWORD` if set) | Approve hotels, users, memberships, hotel bills, content, reviews |
| Hotel owner | `owner.himalayan@stayhaven.test` | All hotels of the Himalayan company |
| Hotel admin | `admin.thamel@stayhaven.test` | Thamel Heritage Hotel: rooms, menus, staff, payments, billing |
| Manager | `manager.thamel@stayhaven.test` | Same dashboard as hotel admin; approves refunds |
| Reception | `reception1.thamel@stayhaven.test` (also `reception2.…`) | Bookings, check-in/out, payments, guest emails |
| Waiter | `waiter1.thamel@stayhaven.test` (also `waiter2.…`) | Restaurant orders and table bills |
| Kitchen | `kitchen.thamel@stayhaven.test` | Order tickets |
| Housekeeping | `housekeeping1.thamel@stayhaven.test` (also `housekeeping2.…`) | Room cleaning, on a phone |
| Maintenance | `maintenance.thamel@stayhaven.test` | Repairs, on a phone |
| Guest | `sita.gurung@example.com` | Has a stay in progress: room service, bill, chat, reviews |

Other hotels have the same set of staff with their own name in the address (for example `admin.chitwan@stayhaven.test`). `npm run seed` prints the full list at the end.

**On a demo site anyone can reach, change the superadmin password** (set `SUPERADMIN_PASSWORD` before seeding). Treat the other demo passwords as public.

## Test payments on the demo

- **eSewa sandbox:** ID `9806800001`, password `Nepal@123`, MPIN `1122`, token `123456`.
- **Khalti sandbox:** test numbers and codes are in Khalti's developer documentation.
- Each demo hotel needs sandbox keys connected in Hotel admin → Payment Settings before guests can pay online. Bank transfer and QR work without them.
