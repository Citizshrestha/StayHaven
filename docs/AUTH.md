# Authentication & Security Documentation

## Overview

The StayHaven hotel management system uses a **JWT-based dual-token authentication** system with role-based access control (RBAC), brute force protection, rate limiting, and audit logging.

---

## Authentication Architecture

### Token Strategy

| Token | Storage | Lifetime | Purpose |
|-------|---------|----------|---------|
| **Access Token** | `httpOnly` cookie + localStorage (`staffAccessToken`) | 1 hour | API request authorization |
| **Refresh Token** | `httpOnly` cookie + MongoDB (per-user) | 7 days | Silent token renewal |

### Token Flow

1. **Login** → Server validates credentials → Returns access + refresh tokens (set as httpOnly cookies, access token also in response body)
2. **API Request** → Axios interceptor attaches `Bearer <accessToken>` header
3. **Token Expiry** → Axios 401 interceptor calls `/api/staff/refresh-token` → Gets new tokens
4. **Proactive Refresh** → Frontend `StaffAuthContext` refreshes tokens every 55 minutes (before 1-hour expiry)
5. **Logout** → Server clears refresh token from DB + clears cookies → Frontend clears localStorage

### Token Rotation

Refresh tokens are **single-use**. Each refresh issues a new refresh token and invalidates the old one. If a reused token is detected, all tokens for that user are invalidated (security measure against token theft).

---

## Security Layers

### 1. Password Hashing

- **Algorithm:** bcrypt with 10 salt rounds
- **Validation:** Minimum 8 characters, requires uppercase, lowercase, number, and special character
- **Location:** `models/user.schema.js` (pre-save hook), `utils/passwordValidation.js`

### Administrator two-step sign-in

Before deploying, set **STAFF_MFA_KEY** to a dedicated random 32-byte key encoded as 64 hexadecimal characters in the backend secret store. Keep the same key on all replicas, back it up securely, and verify that the sender address and email provider work. Never paste this key, enrollment QR codes or recovery codes into tickets or logs. Changing the key without re-encrypting the stored secrets will prevent authenticator verification.

Production requires two-step verification for owners, hotel admins (including legacy admin) and superadmins. A missing or malformed key blocks their sign-ins. Setting the key in development enables the same flow. Older privileged sessions require a fresh sign-in. Coordinate frontend and backend rollout and keep a verified administrator available during staging.

1. Sign in with your password or Google. At first setup, check your work email, enter the six digits, then scan the QR code with your authenticator or enter the key manually.
2. Save all six single-use recovery codes privately. Enter the current six-digit app code to complete enrollment. Each challenge expires after five minutes and allows five attempts.
3. On later sign-ins use a fresh app code or one saved recovery code. Password reset does not remove the authenticator. A lost phone and exhausted recovery codes require administrator-assisted identity verification. There is no self-service factor reset.

The staff login and invitation routes return HTTP 202 during verification. POST the in-memory challenge token and code to `/api/v1/staff/login/verify`. Only a completed sign-in issues cookies and tokens. Privileged HTTP requests, token refresh and socket connections require a verified session.

### 2. Brute Force Protection

- Six consecutive failed staff passwords within the rolling inactivity window pause that account on the source network for 30 minutes. Both login pages share the bucket. IPv6 uses the rate limiter’s subnet grouping. Configure trusted proxy hops correctly.
- Sign-in elsewhere remains available. A successful password clears its own bucket. Verified password reset clears all buckets for the account. Guests keep the existing account lock.
- The user receives an in-app account notification. After checking identity a superadmin can select **Clear password lock** in User Management. This calls `POST /api/v1/staff/unlock/:userId` and leaves suspension, two-step verification and route-wide throttling in place.

### 3. Rate Limiting

Production numbers. Every device at a hotel (staff screens and guests on the Wi-Fi) reaches the API from the hotel's one public address, so limits for signed-in people are counted **per person**; only signed-out traffic is counted per address. Development uses higher numbers.

| Limiter | Production limit | Counted per | Applied to |
|---------|------------------|-------------|------------|
| `apiLimiter` | 5,000 / 15 min | person (verified access token), else address | All `/api/*` routes |
| `bookingLimiter` | staff 300 / hour, guests 10 / hour | person | Desk bookings, walk-ins, express check-out, room moves, date changes, cancellations, refund requests |
| `paymentLimiter` | staff 300 / hour, guests 10 / hour | person | Desk payments, payment confirm and capture, refund requests and approvals, bank-transfer approvals; guests' online payments and membership purchases |
| `receptionLimiter` | 2,000 / 15 min | person | All `/api/v1/reception/*` (reception, housekeeping, maintenance screens) |
| `receptionWriteLimiter` | 60 / min | person | Check-in, check-out, room status, housekeeping and maintenance actions |
| `writeOperationLimiter` | 600 / hour | person | Restaurant orders and bills, menus, rooms, tables, profiles and most other signed-in writes |
| `batchLimiter` | 20 / hour | person | Bulk updates and batch creation |
| `exportLimiter` | 10 / 15 min | person | Exports |
| `sensitiveOpLimiter` | 20 / hour | person | Staff invites, account deletion |
| `guestLimiter` | 3,000 / 15 min | guest | Guest portal |
| `authLimiter` | 20 failed tries / 15 min per address; 6 / min per account | address and account | Sign-in, onboarding |
| `passwordResetLimiter` | 5 / 15 min per address; 5 / min per account | address and account | Forgot password |
| `otpLimiter` / `signupLimiter` | 5 / hour and 10 / hour per address; 5–6 / min per account | address and account | Sign-up codes, registration |
| `guestOrderLimiter` / `guestRequestLimiter` | 10 / 10 min, 8 / 30 min | address + scanned QR | QR orders and room requests without sign-in |

- **Location:** `middleware/rateLimiter.js`; the staff and guest numbers for bookings and payments are in `DESK_LIMITS`.
- **Store:** Redis in production (`REDIS_URL`, authenticated), so every API instance shares the counters.
- **Tests:** `tests/staffRateLimits.test.js` (rules, no Redis needed) and `tests/staffRateLimitsRedis.test.js` (production numbers with Redis; set `REDIS_TEST_BINARY`).

### 4. HTTP Security Headers (Helmet)

Helmet middleware sets secure headers including:
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options`
- `Strict-Transport-Security` (in production)
- `X-XSS-Protection`
- Cross-origin resource policy configured for frontend compatibility

### 5. CORS

- Restricted to `http://localhost:5173` (frontend origin)
- Credentials enabled for cookie transmission
- Explicit method and header allowlists

### 6. Audit Logging

All security-relevant events are logged with structured JSON output:
- `LOGIN_SUCCESS` / `LOGIN_FAILURE`
- `ACCOUNT_LOCKED`
- `LOGOUT`
- `PASSWORD_CHANGED` / `PASSWORD_RESET_REQUESTED` / `PASSWORD_RESET_COMPLETED`
- `UNAUTHORIZED_ACCESS`

Each log entry includes: timestamp, IP address, user agent, user ID, and event-specific details.

- **Location:** `middleware/auditLogger.js`

### 7. Session Invalidation

- **Password Change:** Clears refresh token → forces re-login on all devices
- **Password Reset:** Clears refresh token + reset token fields
- **Logout:** Clears refresh token from DB + clears httpOnly cookies

---

## Role-Based Access Control (RBAC)

### Roles

| Role | Level | Scope |
|------|-------|-------|
| `owner` | Highest | Full system access |
| `admin` | High | System administration |
| `manager` | High | Hotel management, staff management |
| `receptionist` | Medium | Front desk operations, check-in/out, billing |
| `chief` | Medium | Kitchen operations, menu management |
| `waiter` | Medium | Order management, table service |
| `guest` | Low | Public booking, QR access |

### Route Permissions

#### Public Routes (No Auth)
- `POST /api/staff/login`
- `POST /api/staff/refresh-token`
- `GET /api/staff/verify-invite/:token`
- `POST /api/staff/complete-onboard`
- `POST /api/staff/forgot-password`
- `POST /api/staff/reset-password`

#### Authenticated (Any Staff)
- `GET /api/staff/me` — Get profile
- `POST /api/staff/logout`
- `PUT /api/staff/change-password`
- `PATCH /api/staff/profile-picture`
- `GET /api/staff/menu-items`
- `GET /api/staff/orders`
- `GET /api/staff/orders/:orderId`

#### Role-Restricted
- **Create Order:** waiter, receptionist, chief, manager
- **Update Order Status:** waiter, chief, manager
- **Update Order:** waiter, manager
- **Delete Order:** waiter, manager, receptionist, admin
- **Send Bill:** waiter, receptionist, manager
- **Staff Management (register, invite, etc.):** manager, admin, owner
- **Create Notifications:** receptionist, manager, admin, owner
- **Table Assignments:** manager, admin, owner (view only for waiters)
- **Waiter Call Acknowledge/Resolve:** waiter, manager

### Frontend Route Protection

Protected routes use `<ProtectedStaffRoute allowedRoles={[...]}>` wrapper in `App.jsx`:
- `/reception-dashboard` → receptionist, manager, admin, owner
- `/waiter-dashboard` → waiter
- `/kitchen-dashboard` → chief

---

## API Endpoints Reference

### Authentication

```
POST   /api/staff/login              — Staff login (rate-limited)
POST   /api/staff/logout             — Staff logout (authenticated)
POST   /api/staff/refresh-token      — Refresh access token
PUT    /api/staff/change-password    — Change password (authenticated)
POST   /api/staff/forgot-password    — Request password reset (rate-limited)
POST   /api/staff/reset-password     — Complete password reset (rate-limited)
```

### Staff Onboarding

```
POST   /api/staff/invite             — Invite staff member (manager+)
GET    /api/staff/verify-invite/:t   — Verify invite token
POST   /api/staff/complete-onboard   — Complete onboarding (rate-limited)
POST   /api/staff/resend-invite/:id  — Resend invite (manager+)
GET    /api/staff/pending-invites    — List pending invites (manager+)
DELETE /api/staff/invite/:id         — Cancel invite (manager+)
```

### Profile

```
GET    /api/staff/me                 — Get current user profile
PATCH  /api/staff/profile-picture    — Update profile picture
```

---

## Frontend Auth Flow

### StaffAuthContext

Central auth state manager (`core/context/StaffAuthContext.jsx`):
- `staffUser` — Current user object
- `isAuthenticated` — Boolean derived from staffUser
- `login(userData)` — Stores user + sets up refresh timer
- `logout()` — Clears all auth data + stops refresh timer
- `updateUser(data)` — Partial user update

### Axios Client (`core/api/client.js`)

- **Request interceptor:** Automatically attaches the correct token (staff vs guest) based on URL
- **Response interceptor:** On 401, attempts token refresh. On refresh failure, redirects to login and clears session

### Token Storage

| Key | Storage | Contains |
|-----|---------|----------|
| `staffAccessToken` | localStorage | JWT access token |
| `staffUser` | localStorage | Serialized user object |
| `staffRole` | localStorage | Role string |
| `activeProperty` | localStorage | Current hotel property |

---

## Environment Variables

```
JWT_ACCESS_SECRET    — Secret for signing access tokens
JWT_REFRESH_SECRET   — Secret for signing refresh tokens
JWT_SECRET           — Legacy/fallback secret
JWT_EXPIRE           — Access token expiry (default: 1h)
NODE_ENV             — "development" or "production" (affects cookie settings)
```

---

## Production Checklist

- [ ] Set strong, unique values for `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET`
- [ ] Set `NODE_ENV=production` for secure cookie settings (`Secure`, `SameSite=None`)
- [ ] Update CORS origin to production frontend URL
- [ ] Enable Helmet CSP in production
- [ ] Forward audit logs to centralized logging service
- [ ] Set up monitoring alerts for `ACCOUNT_LOCKED` events
- [ ] Configure HTTPS/TLS termination
- [ ] Review and tighten rate limiter thresholds based on traffic patterns
