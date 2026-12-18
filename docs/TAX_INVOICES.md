# Tax invoices

Each stay gets one bill. The room and every room-service bill of the stay are on it, with VAT shown on its own line.

- **Before check-out**, the bill prints as the **guest folio**, marked "Not a tax invoice".
- **At check-out**, it is issued once as the **tax invoice** (कर बीजक), with the next number in the hotel's series.

The invoice follows Rule 17 of the VAT Rules 2053. It shows:

- the seller's name, address and PAN;
- a serial number that restarts every fiscal year;
- the date, in both Bikram Sambat (BS) and AD;
- the buyer's name and address, and their PAN when one is given;
- each charge with its quantity, rate and amount;
- discounts, the taxable amount, VAT, the total and the total in words;
- the payments received and any balance still due.

## Where staff use it

| Who | Where | What |
|---|---|---|
| Owner, hotel admin | Hotel admin → Payment Settings → **Tax invoice details** | The registered business name, the PAN, the address printed on invoices, and an optional invoice-number prefix. |
| Reception | Check-out window | **Print folio** before check-out. **Print the tax invoice after check-out** is on by default. **Make the invoice out to a company** adds a company name, PAN and address. |
| Reception | Billing → **Tax invoices** | The invoices of one Nepali month, with reprints. A cancelled invoice whose stay has no new one yet shows **Issue new**. |
| Manager, hotel admin, owner | Billing → Tax invoices | **Cancel** an invoice with a reason. **Sales book (CSV)** exports the month's sales book for the VAT return. |

Invoices are issued by every way a stay can end:

- the check-out window;
- check-out from the bookings list;
- bulk check-out;
- the overnight automatic check-out of fully paid stays that are past their date;
- an earlier stay ended when the same guest checks in again to the same room;
- a check-out queued while offline.

The invoice is issued just after the check-out is saved. If issuing fails, the check-out still goes through. Printing that stay's bill from Billing then offers **Issue and print**.

## Numbers

- The format is `2083/84-0001`, or `THM-2083/84-0001` with a prefix.
- Each hotel has its own series for each fiscal year. The fiscal year runs from 1 Shrawan to the end of Asar.
- The counter moves forward in the same database transaction that saves the invoice. A failed issue leaves no gap, and two check-outs at the same moment get different, consecutive numbers. The tests check this with 20 check-outs at once.
- **Hotels that share one PAN must not repeat a number.** Only the oldest hotel of a PAN may go without a prefix.
  - Another hotel with no prefix of its own gets an automatic one from its id (for example `H1504`) until an admin sets a prefix.
  - Two hotels on the same PAN can't save the same prefix.

## Corrections

An issued invoice can't be edited or deleted. The database refuses it too (`models/taxInvoice.schema.js`). Only printing and cancelling change a stored invoice.

To correct an invoice:

1. A manager cancels it with a reason. The original keeps its number. Cancellation issues a full credit note in the hotel's separate CN series for the cancellation fiscal year. The note references the original invoice and reverses its frozen amounts. This does not move money.
2. Print the credit note from the cancelled row in the original invoice month. The credit note has its own copy count.
3. If a correction is needed, choose **Issue new** for the same stay or restaurant receipt. The replacement gets the next invoice number and references the cancelled invoice.

The first print is the original. Every later print is marked **"Copy of Original – n"**, and each print is recorded with who printed it and when.

## The sales book

**Sales book (CSV)** lists every invoice of a Nepali month in number order. Its columns are:

- the date (BS and AD);
- the invoice number;
- the buyer's name and PAN;
- total sales, non-taxable sales, taxable sales and VAT;
- the status.

Sales retain their original amounts in the issue month. Credit notes appear as negative entries in the cancellation month, even if the original is older. The on-screen total covers only the active invoices shown. Use the CSV for monthly activity. Historical cancellations without credit notes still show zero sales. This release does not backfill them.

## Restaurant receipts

Select one hotel. In **Reception → Billing → Tax invoices**, choose **Restaurant invoice**. Enter the closed dine-in or takeaway receipt number and optional buyer details, then **Issue and print**. An empty buyer defaults to Walk-in customer. Repeating the request returns the existing invoice and keeps its buyer. The original restaurant receipt remains available. Room service belongs on the stay invoice.

The desk must resolve missing seller details, mismatched totals or an unsettled balance before issue. Issuing an invoice does not collect a payment. Check the receipt number before confirming.

## Database rollout

Before enabling restaurant invoices on an existing database, take a backup and test the migration on an isolated copy. Set `INVOICE_MIGRATION_URI` and `INVOICE_MIGRATION_DB` securely for the intended database. From the repository root run `node backend/migrations/restaurantInvoiceIndexes.mjs`. Remove the migration variables afterwards.

Verify that `issued_booking` and `issued_diningSession` are present and unique, and that the old partial `booking_1` is absent. The migration creates both source indexes first and refuses to drop an unexpected index. It can be repeated. Keep the new indexes on application rollback. Recreating the old index would fail with multiple active restaurant invoices.

## Bikram Sambat calendar

BS months don't have fixed lengths, so `backend/utils/nepaliCalendar.js` keeps a table of them. The table covers 2080–2090 BS. The rows up to 2083, and the start of 2084, match published calendars. Later rows are projections from the `nepali-date-converter` package.

**Each year,** when the official calendar for the next year is published:

1. Compare that year's row in `nepaliCalendar.js` with the official calendar, and fix the row.
2. Add the dates you checked to `backend/tests/nepaliCalendar.test.js`.

After 2090 BS (April 2034), invoices can't be issued until the next rows are added. The error message says which file to change.

## API

All routes are under `/api/v1/reception` and are limited to the caller's hotels.

| Method and path | Who | What |
|---|---|---|
| `GET /bookings/:id/bill` | desk | The folio, the issued invoice (if any), cancelled ones, `canIssue`, the bill-to details and any missing seller details. |
| `PUT /bookings/:id/bill-to` | desk | Who the invoice is made out to: `{ name, address, pan }`. Refused once an invoice is issued. |
| `POST /bookings/:id/tax-invoice` | desk | Issues a checked-out stay's invoice, or returns the one already issued. |
| `POST /tax-invoices/restaurant` | desk | Provide a numeric `receiptNumber` and optional buyer `name`, `pan`, `address` for one hotel. |
| `POST /tax-invoices/:id/print` | desk | Records a print and returns the invoice with `copy` (0 = original). Send `{ "creditNote": true }` to print its credit note. |
| `POST /tax-invoices/:id/cancel` | manager, hotel admin, owner | `{ reason }`, 5–300 characters. |
| `GET /tax-invoices?bsYear=&bsMonth=&status=&search=` | desk | One Nepali month's invoices, with totals. |
| `GET /tax-invoices/sales-book?bsYear=&bsMonth=` | manager, hotel admin, owner | The sales book (CSV). |

The check-out endpoints also accept `billTo: { name, address, pan }`, and their replies include `taxInvoice: { _id, number }`.

The hotel's details are saved with `PUT /api/v1/hotels/:id/payment-settings/tax-invoice` (owner or hotel admin) and are returned by `GET /api/v1/hotels/:id/payment-settings`.

## What this does not cover yet

- **IRD-enlisted billing software and CBMS.** Larger businesses must bill through software that IRD has enlisted and that reports to the Central Billing Monitoring System. StayHaven isn't enlisted. A hotel above that threshold needs enlistment, or an approved billing system next to StayHaven. Ask an accountant where the threshold is today.
- **Partial credits and automatic refund credits.** A payment refund alone does not issue a credit note. Confirm any separate accounting adjustments with the hotel accountant.
- **Cancellation fees** for stays that never checked in get no invoice.
