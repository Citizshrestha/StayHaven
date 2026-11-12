# Requests from session 07 (guest)

## REQ-guest-1 | P2 | backend/routes/authRoutes.js:34 (`GET /auth/check`) | user enumeration | status: partly done in 7388420 – the endpoint is used by AuthPage signup, so it was not dropped; it now has `accountCheckLimiter` (10 per 15 min per IP in production, 200 in dev). A signup-token gate would change the signup flow (product decision); listed in platform-report Remaining. Test: tests/routePolicy.test.js
Problem: `GET /api/v1/auth/check?email=` returns `{"exists":true}` for a registered email and `{"exists":false}` otherwise, without auth, so anyone can test which emails have accounts. The login endpoint itself is fine (same message for unknown user / wrong password).
Proposed change: drop the endpoint if unused, or require the OTP signup flow to call it with a short-lived signup token and rate-limit it with `authLimiter`.
How to verify: `.qa-harness/guest/api-probe.mjs` row "GET /auth/check does not enumerate users".

## REQ-guest-2 | P2 | frontend/src/core/routes/ProtectedGuestRoute.jsx:16 | deep link lost on login | status: done in 4e446ea (Navigate passes `state.from = pathname + search`; GuestDashboardLogin on main already honours /guest-dashboard* only). Build-verified; browser flow not re-run in this pass
Problem: an unauthenticated visit to `/guest-dashboard/billing` redirects to `/guest/login` without remembering the target, so the guest lands on the dashboard home after signing in.
Proposed change: `const location = useLocation();` and `<Navigate to="/guest/login" replace state={{ from: location.pathname + location.search }} />`. `GuestDashboardLogin.jsx` on `qa/guest` already reads `location.state.from` (only `/guest-dashboard*` paths are honoured).
How to verify: open `/guest-dashboard/billing` logged out, sign in as `guest.b@qa.test`, expect `/guest-dashboard/billing`.

## REQ-guest-3 | P2 | frontend/src/features/public/landing/pages/AboutPage.css:891,985 (owner 08) | global `section`/`h2` rules leak into every dashboard | status: done in 4e446ea (done by 01 in the final pass because 08 had finished: all 8 bare `section`/`h2`/`.container` rules in AboutPage.css are now `:where(.about-page) …`, so the About page keeps its specificity and nothing else matches. The `revert-layer` workaround in guest-tokens.css can be dropped later)
Problem: inside `@media (max-width: 768px)` / `(max-width: 480px)` the file declares unscoped `section { padding: 70px 0 }`, `section { padding: 60px 0 }` and `h2 { font-size: 1.9rem }`. They are unlayered, so on phones they beat Tailwind's layered `p-*` utilities on every `<section>` app-wide (guest Billing "Outstanding balance" card lost its side padding and gained 60px top/bottom; staff dashboards that use `<section className="p-…">` are affected the same way). `qa/guest` works around it in `guest-tokens.css` with `.guestPortal section { padding: revert-layer }`.
Proposed change (08): scope the rules to the About page root (e.g. `.about-page section`, `.about-page h2`).
How to verify: `/guest-dashboard/billing` at 390 wide, computed padding of `section[aria-label="Outstanding balance"]` = 20px without the guest workaround.

## REQ-guest-4 | P2 | frontend/src/features/public/hotels/components/BookingPaymentModal.jsx:14 (owner 08) | loadStripe(undefined) throws on every page | status: done on main by 08 (0f23262, BookingPaymentModal only calls loadStripe when a key exists) and 07 (9200176, BillingView). With REQ-public-3 (4e446ea) neither module is in the entry chunk any more. No qa/platform change needed
Problem: still throws `Expected publishable key to be of type string` on every route (including guest QR pages) when `VITE_STRIPE_PUBLISHABLE_KEY` is empty. `BillingView.jsx` is guarded on `qa/guest`.
Proposed change: `const stripePromise = KEY ? loadStripe(KEY) : null;` and show "card payments unavailable" when null.
How to verify: guest flows report no `publishable key` page errors.

## REQ-guest-5 | P3 | frontend/src/core/api/client.js (401 handling) | guest token expiry redirects to `/login` instead of `/guest/login` | status: done in 4e446ea (client.js: guest scope on a /guest-dashboard path redirects to /guest/login; others unchanged). `state.from` is not carried across this hard redirect (window.location). Not browser re-run
Problem: a guest on `/guest-dashboard/*` whose token expires (simulated 401 "token expired") is sent to the public `/login` page, not the guest portal login.
Proposed change: when the stored role is `guest` and the path starts with `/guest-dashboard`, redirect to `/guest/login` (with `state.from`, see REQ-guest-2).
How to verify: `.qa-harness/guest/flows.mjs` "401 token expired → back to guest login" should land on `/guest/login`.

## REQ-guest-6 | P2 | backend/routes/tableRoutes.js, backend/routes/roomRoutes.js (owner 02) | guest token can list tables/rooms | status: done on main by 02 (0ca9e0c, hotelAdminAccess.assertHotelAccess returns 403 for guest/superadmin in getTables/getRooms). No route change needed; regression added in 7388420 (tests/finalPass.integration.test.js "guest tokens cannot list tables or rooms": guest 403, assigned chief 200)
Problem: on qa/platform a guest JWT gets 200 on `GET /api/v1/tables?hotelId=` and `GET /api/v1/rooms?hotelId=`. Same as REQ-waiter-2; may already be fixed on `qa/hoteladmin` (not merged into the wave-2 base).
Proposed change: `requireStaffRole` on both routers (exported from authMiddleware.js).
How to verify: `.qa-harness/guest/api-probe.mjs` rows "guest token on staff API".
