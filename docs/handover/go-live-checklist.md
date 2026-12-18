# Go-live checklist

Work through this before real guests and hotels use the system. Each item says who does it and where.

## Security

- [ ] **Keep the code private.** If it was ever in a public repository, assume anything in its history is public, including secrets that were committed.
- [ ] **Use new secrets for the live site.** Make fresh values for `JWT_SECRET`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` and `PAYMENT_CREDENTIALS_KEY`, and new passwords or keys for MongoDB, Cloudinary, Brevo, Khalti and eSewa. Don't reuse any value that was ever shared, screenshotted or committed.
- [ ] **`PAYMENT_CREDENTIALS_KEY`** is set on the server and stored somewhere safe (a password manager). Losing it means every hotel reconnects its payment accounts.
- [ ] Sign in as the superadmin and **change its password**.
- [ ] Run `npm audit` in the root, `backend` and `frontend`, and update anything marked high.

## Hosting

- [ ] API on a plan that doesn't sleep (Render paid instance, or your own server). Reminders, monthly hotel bills and payment callbacks run inside the API.
- [ ] Database on a tier with **backups** (Atlas M10 or above), and a restore tried once.
- [ ] Error monitoring: set `SENTRY_DSN`.
- [ ] Route `Audit` errors and pending audit read failures to the on-call team. Verify the API can write to `auditlogs` and read, write and delete from `pendingaudits`. The background worker retries up to 50 queued events per minute. After restoring database access, confirm the backlog drains.
- [ ] If both audit writes fail, use the alert's event ID, action, resource ID and time to reconcile the change against the original record. Check the ledger before taking any payment action. A missing audit entry alone is never a reason to repeat a payment or refund.
- [ ] Uptime check on `https://<api>/health/ready` with alerts to your phone or email.
- [ ] Your own domain on the website, with HTTPS. `CLIENT_URL`, `PAYMENT_CLIENT_URL`, Google sign-in origins and the payment providers' return addresses all use it.
- [ ] `vercel.json` `connect-src` lists your API address.

## Database, one time

Run each from the `backend` folder, with `MONGODB_URI` pointing at the live database. Each one first shows what it would change; add `--apply` only when that looks right.

- [ ] `npm run migrate:roles`, then `npm run migrate:roles -- --apply`. Converts old "admin" accounts to "hoteladmin".
- [ ] `npm run migrate:currency`, then `npm run migrate:currency -- --apply`. Labels old records as NPR (no amounts are converted).
- [ ] `node scripts/reconcilePendingRefunds.js`, then with `--apply`. Links refund requests made before the refund fix to their payments. Saves a backup first.

A fresh install with no old data can skip these.

## Platform settings (superadmin)

- [ ] **System configuration:** room VAT rate (13% by default) and the platform commission rate.
- [ ] **Memberships:** the platform's bank account (hotels pay their monthly bills into it), and each plan's price and discount.
- [ ] **Hotel bills:** listing fee and days to pay.
- [ ] **System Configuration → Integrations → Send test email** succeeds and the email arrives (check spam). Set up SPF and DKIM for your sender domain in Brevo.
- [ ] **Content management:** real footer phone and email (the defaults are placeholders), About page, home banners.
- [ ] **FAQ:** read the starter questions, edit, and show them.
- [ ] **Legal pages:** start from the template, fill in your company's legal name and address, **have a lawyer read them**, then publish. Payment providers usually ask for both pages.

## Payments

- [ ] Apply for a Khalti merchant account and an eSewa merchant account for the platform (used for memberships).
- [ ] Do the providers' required test transactions in sandbox.
- [ ] Set `KHALTI_ENV=production` / `ESEWA_ENV=production`, the live secret keys and the live `ESEWA_PRODUCT_CODE`.
- [ ] Each hotel connects its **live** keys in Hotel admin → Payment Settings. Sandbox keys stop working when the environment switches.
- [ ] Make one small real booking per payment method, then refund it: request in Reception → reservation → Payments → Request refund, approve in Billing → Refunds waiting for approval, send the money back, mark it returned.
- [ ] Ask an accountant whether VAT applies to the platform's commission, and how hotels' monthly bills should show it.
- [ ] Each year, when the official Nepali calendar for the next year is published, compare it with `backend/utils/nepaliCalendar.js` (it prints the BS date and decides the fiscal year on invoices).

## Each hotel

- [ ] Hotel created and approved, with its own photos (not stock images — see [hotel-photos.md](hotel-photos.md)), rooms, rates, policies and check-in/out times.
- [ ] Staff invited, each with the right role (see the [role guides](roles/README.md)).
- [ ] Payment settings: Khalti/eSewa keys, QR codes and bank account.
- [ ] **Tax invoice details** (Payment Settings): registered name, PAN and address. If several hotels share one PAN, give each its own invoice prefix. Then check out one test stay and check the printed tax invoice with the hotel's accountant.
- [ ] Ask the accountant whether the hotel's turnover requires **IRD-enlisted billing software connected to CBMS**. StayHaven is not enlisted; see [Tax invoices](../TAX_INVOICES.md).
- [ ] Restaurant menu with prices and photos; table and room QR codes printed.
- [ ] Guest email times set in Reception → Guest Emails.
- [ ] Rehearse guest registration with synthetic records on desktop and phone. Check adult consent, child guardian details, incomplete bulk check-ins and logged manager exceptions.
- [ ] Rehearse visitor sign-in and sign-out. Assign responsibility for foreign guest reporting, secure CSV handling and review of outstanding visitors. Confirm photo retention and access rules.

## Before you announce it

- [ ] `npm run check` passes on the code you deploy.
- [ ] Try a full stay on the live site: book as a guest, pay, check in at reception, order room service, check out, review.
- [ ] Try a phone: guest booking, the housekeeping screen, the waiter screen.
- [ ] No demo data in the live database. The demo loader refuses `NODE_ENV=production`, but check that no `@stayhaven.test` accounts exist.
