# StayHaven — Payment Gateway Go-Live Guide

Covers eSewa and Khalti: what's already wired, what to configure for a real
go-live, and the pitfalls that most commonly break these integrations in
production. Written after end-to-end sandbox testing (2026-08-07) — see the
"What was verified" sections for what was clicked through live vs. verified
from code.

Online card payments (Stripe) were removed on 29 Nov 2026: StayHaven does not
accept cards online. Card machines at the hotel's own desk are still recorded
as a desk payment.

---

## 1. Architecture summary

Both gateways follow the same shape:

1. Guest picks a room + dates on the public site → `POST
   /api/v1/public/bookings/create-with-payment` creates a `Booking`
   (`status: "Pending"`, `paymentStatus: "unpaid"`) inside a Mongo
   transaction, then calls the gateway-specific "initiate" function.
2. **eSewa / Khalti**: the response tells the frontend to redirect the guest
   to the gateway's own hosted payment page. After paying, the gateway
   redirects back to a **server** URL first (`success_url`/`return_url`),
   which independently re-verifies the payment against the gateway's own
   API/signature before ever marking the booking paid, then redirects the
   browser on to `CLIENT_URL/payment-callback`.
3. If the guest never returns, independent Khalti and eSewa workers check
   the persisted attempt. Callbacks and workers use the same lookup limits
   and expiring claim. Only a validated provider response can authorize
   credit. MongoDB commits the attempt, booking, invoice and ledger changes
   atomically. Ambiguous results retain the payment for review.

See [Wallet reconciliation](WALLET_RECONCILIATION.md) for operator alerts,
capacity settings, failure recovery, database indexes and rollback.

---

## 2. eSewa

Set `ESEWA_ENV` explicitly to `sandbox` or `production`. The adapter uses
`rc-epay.esewa.com.np` for sandbox forms and `epay.esewa.com.np` for production.
Status checks use the corresponding eSewa status API. Configure
`ESEWA_PRODUCT_CODE` and `ESEWA_SECRET_KEY` for platform collections.
Hotel payments use the account saved for the property. Missing credentials
disable the relevant payment path. Never use test credentials in production.

### What was verified (this session, 2026-08-07)
- Booking creation → correct HMAC-SHA256 signed form payload → real redirect
  to eSewa's actual RC (sandbox) payment page, with the **correct amount**
  (NPR 11,760 for a 2-selected-room test booking — see the room-selection
  bug fix below).
- Cancel-before-paying path leaves the booking cleanly `Pending`/`unpaid`,
  no false "paid" state.
- **Could not complete a full successful payment**: eSewa's sandbox login
  form is behind bot-detection (a `captcha_server_code` request fires on
  the login page). Per this project's standing rule against bypassing
  CAPTCHAs, the final "log in to eSewa test account and approve payment"
  step needs a **human** to click through once before shipping — the
  server-side verification code (`handleEsewaCallback`,
  `verifyEsewaCallback`, `checkEsewaTransactionStatus`) was verified by
  reading, not by a completed live transaction.

---

## 3. Khalti

Set `KHALTI_ENV` explicitly to `sandbox` or `production`. The adapter uses
`https://dev.khalti.com/api/v2` or `https://khalti.com/api/v2`, respectively.
Set `KHALTI_SECRET_KEY` for StayHaven collections. Hotel payments use the
original encrypted hotel account. Credential prefixes do not select the
environment. Invalid credentials cannot produce a mock success in the app.
Tests supply their own network interceptors. The historical mock run from
August 2026 did not exercise a real Khalti API round trip.

## 4. Return URLs

Configure public HTTPS origins for production. `PAYMENT_CLIENT_URL` and
`PAYMENT_SERVER_URL` take precedence over the first `CLIENT_URL` entry and
`SERVER_URL`, respectively. The client origin supplies Khalti's website URL
and the final browser destination at `/payment-callback`. The server origin
hosts all three return paths.

- `/api/v1/webhooks/khalti/verify`
- `/api/v1/webhooks/esewa/verify`
- `/api/v1/webhooks/esewa/failure`

A failure redirect can still correspond to a pending payment. The backend
rechecks the original attempt before making any state decision.

---

## 5. Go-live checklist

For bank transfers, configure the *real receiving account for each hotel* before
offering the option. An authenticated hotel owner/admin can update their hotel
through `PUT /api/v1/hotels/:id` with:

```json
{
  "bankTransferAccount": {
    "enabled": true,
    "accountName": "<verified account holder>",
    "bankName": "<actual bank>",
    "accountNumber": "<actual receiving account number>",
    "branch": "<optional branch>"
  }
}
```

The guest billing page displays that account only when enabled; otherwise bank
transfer is unavailable, and the server also refuses submissions. A submitted
bank slip is **not proof of payment**. Reception must match its reference and
amount to the bank statement, then approve it in the pending-bank-transfer
review panel. Never approve from a screenshot or guest-entered reference alone.

- [ ] Configure and independently verify each hotel's receiving account.
- [ ] Have reception reconcile one small real bank transfer against the bank
      statement before relying on the manual workflow.

- [ ] Set `NODE_ENV=production` and explicitly configure `KHALTI_ENV` and
      `ESEWA_ENV` for the intended environment. Verify the account and
      credential encryption settings for each participating hotel.
- [ ] Real `ESEWA_SECRET_KEY` / `ESEWA_PRODUCT_CODE` from
      merchant.esewa.com.np in place (not the UAT defaults).
- [ ] Real `KHALTI_SECRET_KEY` starting `live_` from admin.khalti.com.
- [ ] `CLIENT_URL` set to the real production frontend origin (HTTPS, no
      `localhost`) — `envValidator.js` already warns if `localhost` is
      detected while `NODE_ENV=production`.
- [ ] `SERVER_URL` set to the real, publicly-reachable backend origin
      (HTTPS) — this is what eSewa/Khalti redirect back to server-side.
- [ ] `JWT_SECRET`/`JWT_REFRESH_SECRET`/`JWT_ACCESS_SECRET` are strong,
      distinct, non-default values (`envValidator.js` fails startup
      otherwise in production).
- [ ] Run one small real transaction through **each** gateway with a real
      wallet before opening to real guests — confirm: redirect →
      real payment page → completes → booking flips to `Confirmed`/`paid`
      → shows in guest Billing → invoice/PaymentTransaction record created.
- [ ] Confirm a **cancelled/failed** payment on each gateway does *not*
      mark the booking paid (both finalize paths already guard this
      by construction, but verify live once).
- [ ] `SENTRY_DSN` set so payment-path exceptions are actually captured in
      production (`envValidator.js` warns if missing).

## 6. Common pitfalls

- **Redirect URL mismatch**: eSewa/Khalti merchant dashboards often
  require the exact `success_url`/`return_url` to be pre-registered. If
  `SERVER_URL` doesn't match what's registered on the gateway's side,
  the redirect back after payment silently fails or 404s on the
  gateway's end — double check the registered URLs match `SERVER_URL`
  exactly (including `https://`, no trailing slash mismatches).
- **Callback unreachable from localhost**: a gateway's server-to-server
  callback cannot reach `localhost` — during local dev/staging testing, use
  `ngrok http 3000` (or similar) and point `SERVER_URL` at the tunnel URL,
  otherwise the callback never lands.
- **Test/live key mixups**. Verify that both gateway environment settings
  match the corresponding merchant accounts. A change of environment
  blocks automatic verification of existing attempts from the old one.
- **Amount mismatches**: this app already re-verifies amount server-side
  against each gateway's own API before marking paid — do not remove that
  re-verification if this code is ever refactored (a client- or
  webhook-payload-supplied amount must never be trusted directly).
- **Room/booking gets "stuck" and blocks re-testing**: found and fixed
  during this session's testing (see below) — was not a payment-specific
  bug, but showed up repeatedly *while* testing payments, so noting it
  here too.

---

## 7. Bug found & fixed during this testing pass

**Rooms could get permanently stuck "reserved", blocking all future
bookings.** `room.status` (`available` / `occupied` / `reserved` / ...) is
front-desk state — what reception sees *right now* — but both the public
booking flow and reception's advance-booking flow were gating **and
claiming** on that same flag for bookings dated months in the future. Once
any booking (even an abandoned, never-paid one) touched a room, it flipped
to `reserved` and nothing ever reverted it except an explicit cancel — so
the room became unbookable for *any* date, including dates far beyond the
original booking, until a human manually cancelled it. Reproduced live
during payment testing (a room I'd abandoned mid-payment earlier blocked a
completely unrelated future date range). Fixed in
`Backend/controllers/publicBookingController.js` and
`Backend/controllers/bookingController.js`: the atomic `available →
reserved/occupied` claim (and its pre-check) now only applies to
same-day bookings; future-dated bookings rely solely on the existing
date-range overlap check (`checkRoomAvailability`), matching how the
walk-in check-in flow (which is always same-day) already worked correctly.
