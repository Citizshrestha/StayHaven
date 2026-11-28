# 🏨 StayHaven — Hotel Booking & Order Management System

[![Node.js](https://img.shields.io/badge/Node.js-22.12%2B%20%7C%2024%2B-green.svg)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-7-646cff.svg)](https://vite.dev/)
[![Express](https://img.shields.io/badge/Express-5-lightgrey.svg)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-7%2B-47A248.svg)](https://www.mongodb.com/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED.svg)](https://www.docker.com/)

> Full-stack multi-property hospitality platform covering hotel discovery and room booking, QR-code dining and takeaway ordering, role-based staff operations, real-time Socket.IO & WebRTC communication, memberships, and platform-wide administration. Built with Nepal payment gateways (**Khalti**, **eSewa**, **Bank Transfer**, and direct payment QRs), with optional **Stripe** support (currently disabled).

---

## ✨ Key Features

### Public & Guest Experience
- **Hotel Discovery & Booking** — Search and filter approved properties, inspect hotel galleries and details, save favorite hotels, view transparent VAT/membership-discount quotes, and book rooms online.
- **Guest Portal (`/guest-dashboard`)** — Manage active and past stays, extend stays, order room service, view bills and invoices, purchase/manage StayHaven memberships, submit housekeeping/maintenance requests, leave reviews, chat live with hotel staff, and manage profile/account deletion.
- **Contactless QR Ordering (3 Modes)** —
  - **Table QR (`/guest/table/:token`)** — Scan at a restaurant table to order food/drinks, request the bill, or call a waiter.
  - **Room QR (`/guest/room/:token`)** — Scan in-room for room service orders and housekeeping/maintenance requests.
  - **Counter QR (`/guest/counter/:token`)** — Scan at the counter for takeaway orders with built-in payment helpers.
- **PWA & Public Content** — Installable Progressive Web App (`manifest.webmanifest`, offline fallback service worker, update prompt), CMS-driven Home/About/Destinations/Offers/Memberships pages, FAQ, Privacy & Terms legal pages, Contact Us & Feedback forms, newsletter signup, and signed stay-email opt-out preferences.

### Staff & Property Operations
- **Hotel Owner & Hotel Admin (`/hoteladmin-dashboard`)** — Unified dashboard shell for rooms, restaurant menus, table/room QR codes, hotel listing & photo manager, hotel branding/logo settings, direct payment settings (bank account & QR codes), stock/inventory, staff invitations & management, monthly StayHaven bills, analytics, and a guided welcome screen for new Hotel Owners.
- **Reception (`/reception-dashboard`)** — Check-in (with room assignment), check-out, walk-in reservations, invoices, counter/front-desk payments, bank transfer verification, restaurant tabs & takeaway requests, automated guest arrival/checkout emails, shift handovers, reports, and staff invitations (waiter, kitchen, housekeeping, maintenance).
- **Waiter (`/waiter-dashboard`)** — Shift table/room assignments, live dine-in/room-service/takeaway order tracking, table billing, and waiter call notifications.
- **Kitchen (`chief`, `/kitchen-dashboard`)** — Live KOT/BOT order queue with `All` and stage tabs, prep status updates, and audio alerts.
- **Housekeeping & Maintenance (`/housekeeping-dashboard`, `/maintenance-dashboard`)** — Mobile-first field dashboards for room cleaning tasks and preventive/reactive maintenance schedules.
- **Super Admin (`/superadmindashboard`)** — Cross-hotel dashboard covering User Management (create Guest/Hotel Owner accounts, restore deleted users, view user hotels, permanent delete), Hotel Management (approve/reject, hide/show toggle, listing & logo editor), CMS Content Management, Finance (commissions, payouts, refunds), Member Management, Monthly Hotel Billing, Messages Inbox (Contact Us & Feedback with replies), Review Moderation, and System Configuration (maintenance mode, tax settings, audit logs).

### Payments, Real-Time & Security
- **Payments** — Khalti, eSewa (with background wallet reconciliation), Bank Transfer verification, Cash/Card counter settlement, hotel-specific direct payment QRs, and optional Stripe integration (Elements + raw-body signature-verified webhooks; currently disabled).
- **Real-Time & Voice** — Socket.IO rooms scoped per user, hotel, role, and anonymous QR guest session; live staff & guest online presence; private DMs and hotel broadcast messaging; WebRTC peer-to-peer voice calls (with optional TURN server configuration).
- **Security** — Separate guest and staff auth flows (JWT access/refresh rotation in `httpOnly` cookies, Google OAuth, OTP signup/reset, staff invite onboarding), double-submit CSRF protection, Helmet headers, strict CORS allow-list, global NoSQL operator sanitization, Redis-backed or in-memory rate limiting (`express-rate-limit` v8), audit logging, and fail-fast environment & production build validators.

---

## 🛠️ Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, Vite 7, Tailwind CSS 4, React Router 7, Axios, Socket.IO Client, Framer Motion, GSAP, Lucide Icons, React Toastify |
| **Backend** | Node.js (22 / 24), Express 5, Mongoose 8, MongoDB 7+, Socket.IO 4, JWT, bcryptjs, Multer, Express Validator, Helmet, Express Rate Limit |
| **Integrations** | Cloudinary (images), Google OAuth, Brevo API / SMTP (Nodemailer), Khalti, eSewa, Stripe (optional, currently disabled), Redis 7 (optional rate-limit store), Sentry (optional error tracking) |
| **Containerization & Hosting** | Docker & Docker Compose (Nginx 1.27 + Node 22 + MongoDB 7 + Redis 7), Vercel (frontend), Render (backend) |

---

## 📁 Repository Layout

The repository uses three npm packages. The root `package.json` and `vite.config.js` act as the canonical Vite build shell (`root: './frontend'`, `outDir: './dist'`) and orchestrate scripts across the workspace.

```text
StayHaven/
├── package.json                  # Root Vite shell + test, lint, build, and Docker scripts
├── vite.config.js                # Vite config (root: ./frontend) with production build guards
├── vercel.json                   # Vercel SPA rewrite & security header config
├── config/
│   └── productionBuild.mjs       # Fail-fast build validator (blocks test keys/local API in prod)
├── tests/                        # Deployment & Docker configuration tests (2 suites)
├── docker-compose.yml            # Local full-stack Docker setup (Nginx + API + Mongo + Redis)
├── docker-compose.dev.yml        # Hot-reload Docker setup (Vite HMR + nodemon)
├── docker-compose.prod.yml       # Production Docker Compose (strict HTTPS & required secrets)
├── .env.example.docker           # Environment template for Docker Compose
├── .dockerignore                 # Root Docker build context exclusions (used by frontend build)
│
├── backend/                      # Express 5 + Socket.IO API server
│   ├── Dockerfile                # Multi-stage Node 22 image (development & production targets)
│   ├── .dockerignore
│   ├── .env.example              # Backend environment template
│   ├── server.js                 # Entry point, middleware pipeline, route mounting, graceful shutdown
│   ├── config/                   # DB (with Atlas DoH fallback), Socket.IO, Cloudinary, mailer, Sentry
│   ├── controllers/              # Route handlers and domain controllers
│   ├── middleware/               # Auth/RBAC, CSRF, rate limiting, sanitization, uploads, maintenance, audit
│   ├── models/                   # Mongoose schemas (52 models)
│   ├── routes/                   # REST route modules (30 modules + content/ sub-routers)
│   ├── services/                 # Payment gateways, reconciliation, dining sessions, reminders, reviews
│   ├── seed/                     # Unified deterministic demo seeder with safety guardrails
│   ├── migrations/               # Database migration utilities (roles, currency)
│   ├── templates/                # Email & legal document templates
│   ├── tests/                    # node:test unit & integration suites (60 files, mongodb-memory-server)
│   └── utils/                    # Env validator, JWT/cookies, QR generator, money/quotes, logger
│
├── frontend/                     # React 19 SPA (305 source files)
│   ├── Dockerfile                # Multi-stage Node 22 builder -> Nginx 1.27 production image
│   ├── nginx.conf                # Nginx template (SPA routing, /api & /socket.io proxy, headers)
│   ├── .env.example              # Vite environment template (must live in frontend/)
│   ├── public/                   # PWA manifest, service worker, icons, images, audio
│   ├── src/
│   │   ├── app/                  # App.jsx root router & lazy route boundaries
│   │   ├── core/                 # API clients, auth/socket/order/notification contexts, hooks, utils
│   │   ├── shared/               # Reusable UI, layouts, dining/payment/messaging/WebRTC modules
│   │   └── features/             # public/, guest/ (portal & QR), staff/ (6 role dashboards)
│   └── tests/                    # Frontend unit/contract tests (8 suites)
│
└── docs/                         # Architecture, API, security, database, testing, and DevOps guides
```

---

## 🚀 Quick Start

### Option A: Run Everything with Docker (Recommended)

Requires only **Docker** (e.g., Docker Desktop) — no local Node.js, MongoDB, or Redis installation needed.

```bash
# 1. Build and start the full stack (Frontend/Nginx + Backend + MongoDB 7 + Redis 7)
docker compose up --build

# 2. (Optional) Seed a complete demo dataset into the Docker MongoDB container
docker compose exec backend npm run seed
```

- **App (Nginx + reverse proxy for `/api` and `/socket.io`):** http://localhost:8080
- **Backend API (direct):** http://localhost:3000/api/v1
- **Health Check:** http://localhost:8080/health/ready

To enable optional integrations (Cloudinary, Brevo SMTP/API, Google OAuth, Stripe/Khalti/eSewa):

```bash
cp .env.example.docker .env.docker
# Edit .env.docker with your keys
docker compose --env-file .env.docker up --build
```

For hot-reload development inside Docker (`nodemon` + Vite HMR):

```bash
docker compose -f docker-compose.dev.yml up --build
# Frontend: http://localhost:5173 | Backend: http://localhost:3000/api/v1
```

See [docs/09-devops/docker-setup.md](docs/09-devops/docker-setup.md) for standalone builds, production Compose, and debugging commands.

---

### Option B: Run Locally Without Docker

#### Prerequisites
- **Node.js** `22.12+` (`<23`) or `24+` (enforced in `package.json` `engines`)
- **MongoDB** `6+` (local instance or MongoDB Atlas cluster)
- **Redis** `7+` *(optional — used for shared rate-limiting when `REDIS_URL` is set)*

#### 1. Install dependencies

```bash
npm run install:all     # installs root, frontend, and backend dependencies
```

#### 2. Configure environment files

Copy the provided templates rather than creating `.env` files from scratch:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Minimum required variables to boot locally:

| Variable | File | Notes |
|---|---|---|
| `MONGODB_URI` | `backend/.env` | Local `mongodb://...` or Atlas `mongodb+srv://...` URI |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | `backend/.env` | Distinct random secrets, 32+ chars (64+ recommended); set `JWT_ACCESS_SECRET` too |
| `PORT` | `backend/.env` | Defaults to `3000` (set explicitly so it matches `VITE_API_BASE_URL`) |
| `CLIENT_URL` | `backend/.env` | Comma-separated allowed CORS origins (e.g. `http://localhost:5173`; must be `https://` in production) |
| `FRONTEND_URL` | `backend/.env` | Primary frontend origin used for links in emails and QR codes |
| `VITE_API_BASE_URL` | `frontend/.env` | `http://localhost:3000` (origin only — no trailing slash, no `/api` suffix) |

Optional integrations (`CLOUDINARY_*`, `BREVO_API_KEY` / `SMTP_*`, `GOOGLE_CLIENT_ID`, `STRIPE_*`, `KHALTI_*`, `ESEWA_*`, `REDIS_URL`, `SENTRY_DSN`, `SUPERADMIN_EMAIL`/`SUPERADMIN_PASSWORD`, `VITE_TURN_*`) remain cleanly inactive until configured.

> ⚠️ **Vite loads env files from `frontend/`, not the repo root.** `vite.config.js` sets `envDir: './frontend'`. Any `VITE_*` variable placed in a root `.env` is ignored.
>
> ⚠️ **All `VITE_*` variables are embedded into public browser bundles.** Never place secret keys (`STRIPE_SECRET_KEY`, `KHALTI_SECRET_KEY`, `ESEWA_SECRET_KEY`, `JWT_*`, etc.) in `frontend/.env`.

#### 3. Start the dev servers

```bash
npm run backend     # Terminal 1 — Express API with nodemon (http://localhost:3000)
npm run frontend    # Terminal 2 — Vite dev server (http://localhost:5173)
```

---

## 🗄️ Database Seeding & Migrations

### Demo Data Seeder

The server never seeds demo data automatically on boot (only system roles and an optional `SUPERADMIN_EMAIL`/`SUPERADMIN_PASSWORD` account are bootstrapped). To populate a complete demo dataset — companies, hotels across Nepal, rooms & tables with QR codes, menus, staff across all roles, guests, bookings, invoices, payments, dining tabs, orders, housekeeping/maintenance tasks, reviews, finance records, and CMS content — run:

```bash
# Locally (from repo root)
npm run seed

# Inside Docker
docker compose exec backend npm run seed
```

**Safety guardrails (`backend/seed/safety.js`):**
- Wipes the target database before seeding, so it **refuses** to run when `NODE_ENV=production`.
- Only permits local MongoDB hosts (`localhost`, `127.0.0.1`, `::1`, `mongo`, `mongodb`, `host.docker.internal`), disposable database names (`*dev*`, `*test*`, `*demo*`, `*seed*`, `*sandbox*`, `*staging*`), or an explicit confirmation flag (`npm run seed -- --wipe=<dbName>`).

### Migrations

```bash
cd backend
npm run migrate:roles      # normalize legacy role assignments
npm run migrate:currency   # normalize currency records
```

---

## 🔗 API Endpoints

Application routes are mounted under `/api/v1` (authoritative list in [backend/server.js](backend/server.js)). Health probes live outside `/api/v1`.

| Prefix / Path | Purpose |
|---|---|
| `/health`, `/health/live`, `/health/ready` | Container/platform liveness & MongoDB readiness probes |
| `/health/detailed`, `/health/security` | Superadmin-only diagnostics and security status |
| `/api/v1/csrf-token` | Public double-submit CSRF token issuance |
| `/api/v1/public/maintenance-status` | Public platform maintenance state |
| `/api/v1/auth` | Guest & staff login, register, Google OAuth, OTP, password reset, refresh, logout |
| `/api/v1/user`, `/api/v1/users`, `/api/v1/profile` | User accounts, saved hotels, profile management, self-deletion |
| `/api/v1/hotels`, `/api/v1/company` | Hotel listings, photos, branding, payment settings, monthly bills, companies |
| `/api/v1/rooms`, `/api/v1/tables` | Room & table management and QR generation |
| `/api/v1/stock` | Hotel stock & inventory management |
| `/api/v1/bookings` | Authenticated/staff booking management |
| `/api/v1/public/bookings` | Public guest quotes, checkout, and booking confirmation |
| `/api/v1/guest` | Anonymous QR table, room, and counter ordering & service requests |
| `/api/v1/guest/portal` | Authenticated guest dashboard APIs |
| `/api/v1/memberships` | Guest StayHaven membership purchase and status |
| `/api/v1/staff`, `/api/v1/staff/dining` | Staff dashboards, invites, tasks, restaurant tabs, billing, and receipts |
| `/api/v1/reception` | Reception check-in/out, invoices, payments, reminders, shift handovers, reports |
| `/api/v1/payments`, `/api/v1/webhooks` | Wallet/card payment flows (Khalti, eSewa, optional Stripe) and gateway webhooks |
| `/api/v1/feedback`, `/api/v1/testimonials` | Feedback submission and public testimonials |
| `/api/v1/content` | CMS content (hero banners, destinations, offers, memberships, about, footer, legal, FAQ, site settings) |
| `/api/v1/stay-emails`, `/api/v1/newsletter` | Signed stay-email unsubscribe preferences and newsletter subscriptions |
| `/api/v1/superadmin` | Superadmin users, hotels, analytics, and platform administration |
| `/api/v1/superadmin/messages` | Contact Us & Feedback inbox and replies |
| `/api/v1/superadmin/finance` | Commissions, payouts, and refunds |
| `/api/v1/superadmin/reviews` | Review moderation |
| `/api/v1/superadmin/memberships` | Membership plans, subscribers, and bank-transfer approval |
| `/api/v1/superadmin/hotel-bills` | Monthly StayHaven billing to hotels |
| `/api/v1/superadmin/system` | System configuration, maintenance mode, and audit logs |

---

## 🧪 Scripts & Testing

All test suites use Node's built-in `node:test` runner. Backend integration suites use `mongodb-memory-server`, so no external database is required to run tests.

```bash
# Run everything: lint (frontend + backend), all tests, and verification build
npm run check

# Individual test layers
npm test                   # runs deployment + frontend + backend tests
npm run test:deployment    # tests/*.test.mjs (production build guards & Docker config)
npm run test:frontend      # frontend/tests/*.test.mjs (8 suites)
npm run test:backend       # backend/tests/*.test.js (60 unit & integration suites)

# Linting & builds
npm run lint               # ESLint for frontend
npm run lint:backend       # ESLint for backend
npm run build              # Production Vite build (strict guardrails enabled)
npm run build:verify       # Verification Vite build (--mode verify)

# Docker shortcuts
npm run docker:up          # docker compose up --build
npm run docker:down        # docker compose down
npm run docker:dev         # docker compose -f docker-compose.dev.yml up --build
npm run docker:prod        # docker compose -f docker-compose.prod.yml up -d --build
npm run docker:seed        # docker compose exec backend npm run seed
```

Focused backend test subsets are also available inside `backend/` (`test:unit`, `test:pricing`, `test:requests`, `test:dining`, `test:gateway`, `test:safety`, `test:wallet`, `test:banktransfer`, `test:card`, `test:staff`, `test:superadmin`, `test:platform`).

---

## 🚀 Deployment

### 1. Docker Compose (Self-Hosted / VPS)

```bash
docker compose -f docker-compose.prod.yml --env-file .env.docker.prod up -d --build
```

Run behind a TLS-terminating reverse proxy (Caddy, Traefik, Nginx + Certbot, or a cloud load balancer) and set `TRUST_PROXY_HOPS` to match your proxy depth.

### 2. Frontend on Vercel

Build from the repository root using [vercel.json](vercel.json) (`npm ci`, `npm run build`, output `dist/`).

`config/productionBuild.mjs` **fails fast** during `npm run build` if:
- `VITE_API_BASE_URL` is missing, plain `http://`, or points to `localhost`
- `VITE_STRIPE_PUBLISHABLE_KEY` is a test key (`pk_test_...`)
- Any `VITE_*` variable looks like a server secret

Override only for non-customer sandbox builds with `ALLOW_LOCAL_API_IN_PROD_BUILD=true` or `ALLOW_TEST_PAYMENT_KEYS_IN_PROD_BUILD=true`.

### 3. Backend on Render (or Any Container Host)

Deploy directly from [backend/Dockerfile](backend/Dockerfile) (or `cd backend && npm start`):
- Configure all required variables from `backend/.env.example` with `NODE_ENV=production`.
- Set `CLIENT_URL` and `FRONTEND_URL` to your HTTPS frontend origin(s) — `backend/utils/envValidator.js` rejects non-HTTPS origins and shared JWT access/refresh secrets in production.
- Point liveness checks to `/health` (or `/health/live`) and readiness checks to `/health/ready`.
- Set `TRUST_PROXY_HOPS=1` behind a single reverse proxy, and configure `REDIS_URL` for multi-instance rate limiting.

---

## 🤝 Contributing

1. Fork the repository and create a feature branch (`git checkout -b feat/your-feature`).
2. Activate the local secret-scanning pre-commit hook:
   ```bash
   git config core.hooksPath .githooks
   ```
3. Run checks (`npm run check`) before opening a Pull Request.

---

## 📝 License

No repository-wide `LICENSE` file is currently committed (`backend/package.json` declares `ISC`, while the root and `frontend` packages are marked `"private": true`). Treat the codebase as all-rights-reserved unless a license file is added by the maintainers.

---

<div align="center">
  <p>Made with ❤️ by the StayHaven Team</p>
</div>
