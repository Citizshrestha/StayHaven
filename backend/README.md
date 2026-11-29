# StayHaven — Backend API (Express 5 + MongoDB + Socket.IO)

REST API and real-time WebSocket server for the **StayHaven** multi-property hotel booking, contactless QR dining, and staff operations platform.

> For full architecture, Docker Compose, and production deployment instructions, see the root [README.md](../README.md).

## Tech Stack
- **Node.js 22 / 24**, **Express 5**, **Mongoose 8** (MongoDB 7+ replica set for ACID booking & payment transactions)
- **Socket.IO 4** (tenant-scoped hotel/role rooms, presence, live orders, messaging, waiter calls)
- **Payments:** Khalti ePayment v2, eSewa ePay v2 (with background reconciliation), and per-hotel bank transfer verification. Guests pay hotels directly; there are no online card payments
- **Security:** Separate Guest/Staff JWT rotation (`httpOnly` cookies + `RevokedToken` logout revocation), Google OAuth, double-submit CSRF, Helmet, strict CORS, NoSQL operator sanitization, Redis-capable rate limiting, audit logging
- **Integrations:** Cloudinary (media), Brevo API / SMTP Nodemailer (transactional emails), optional Sentry & Redis

## Local Setup & Scripts

Copy `backend/.env.example` to `backend/.env` and configure `MONGODB_URI`, `JWT_*` secrets, `CLIENT_URL`, and `FRONTEND_URL`.

```bash
cd backend
npm install
npm run dev             # Start API server with nodemon (http://localhost:3000)
npm start               # Start API server in production mode
npm test                # Run all backend unit & integration suites (mongodb-memory-server)
npm run seed            # Populate disposable dev/demo DB with realistic Nepal hotel dataset
npm run migrate:roles   # Normalize legacy role assignments
npm run migrate:currency
```

### Health Probes
- `GET /health` / `GET /health/live` — Liveness probe
- `GET /health/ready` — MongoDB readiness probe
- `GET /api/v1/csrf-token` — Public double-submit CSRF token
