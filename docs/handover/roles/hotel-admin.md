# Hotel owner, hotel admin and manager guide

All three use the **Hotel admin** dashboard. An owner sees every hotel of the company; hotel admins and managers see the hotels assigned to them. Pick the hotel at the top when you have more than one. You can also open the Reception dashboard.

## Set up a hotel

1. **Hotel Listing:** name, description, address, photos, amenities, policies, check-in and check-out times. The platform approves the hotel before guests can see it.
2. **Rooms:** room types, rates, photos and each room's number.
3. **Payment Settings:** connect the hotel's own **Khalti** and **eSewa** merchant keys (guests' online payments go straight to the hotel), add eSewa/Khalti/bank QR codes, and the bank account guests can transfer to. Keys are stored encrypted and never shown again.
4. **Restaurant:** menu sections, dishes, prices and photos.
5. **Table QR Codes / Room QR Codes:** print them. Guests scan them to order.
6. **Staff Management:** invite each person with their role (receptionist, waiter, kitchen, housekeeping, maintenance, manager).

## Every day

- **Dashboard:** money collected this month (payments minus refunds), occupancy, arrivals and departures.
- **Orders:** restaurant and room-service orders.
- **Guests:** stays, money spent, repeat and VIP guests, who is in house.
- **Maintenance:** plan jobs (one-off or repeating), give them to someone, follow them through.
- **Stock / Inventory:** stock levels.

## Money

**Billing & Payments:**

- **Invoices** and **Transactions.** Printing an invoice prints the stay's whole bill: its tax invoice after check-out, the guest folio before.
- **Tax invoices** (Reception → Billing): cancel an invoice with a reason so the desk can issue a corrected one. **Sales book (CSV)** exports a Nepali month's invoices for the VAT return.
- **Refunds:**
  - **Refunds waiting for approval:** refunds the front desk asked for. Approve, or reject with a reason the desk will see.
  - **To return:** refunds the hotel owes guests after a cancellation. Send the money back (ideally the way the guest paid), then record it with its transaction ID so the guest is told.

**Payment Settings → Tax invoice details:** the registered business name, PAN and address printed on every tax invoice, and an optional prefix for the invoice numbers. Save them before the first check-out. Hotels that share one PAN need different prefixes. See [Tax invoices](../../TAX_INVOICES.md).

**StayHaven Bills:** what the hotel owes the platform each month (commission on stays booked through the website), each bill's stays, the bank details to pay, and "I have paid" with the transaction ID.

## Things only you can do

- Check out a guest who still owes money, with a reason that is logged.
- Change the guest email times (Reception → Guest Emails → Settings).
- Approve refunds.
