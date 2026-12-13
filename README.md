# 🏨 StayHaven — Hotel Booking & Order Management System

[![Node.js](https://img.shields.io/badge/Node.js-22.12%2B%20%7C%2024%2B-green.svg)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-7-646cff.svg)](https://vite.dev/)
[![Express](https://img.shields.io/badge/Express-5-lightgrey.svg)](https://expressjs.com/)
[![MongoDB](https://img.shields.io/badge/MongoDB-7%2B-47A248.svg)](https://www.mongodb.com/)
[![Docker](https://img.shields.io/badge/Docker-Compose-2496ED.svg)](https://www.docker.com/)

> Full-stack multi-property hospitality platform for hotel discovery, room booking, contactless QR dining and room-service ordering, real-time staff operations, memberships, and platform administration. Built around Nepal payment flows (**Khalti**, **eSewa**, **Bank Transfer**, and direct hotel payment QRs).

---

## ✨ Core Features

- **Hotel Discovery & Guest Portal** — Search approved properties, view transparent VAT/membership quotes, book rooms, extend stays, view invoices, manage memberships, submit service requests, leave reviews, and chat live with staff.
- **Contactless QR Ordering** — Dedicated QR flows for **Table** dining (`/guest/table/:token`), **Room** service (`/guest/room/:token`), and **Counter** takeaway (`/guest/counter/:token`), with live order updates and waiter calls.
- **Role-Based Staff Dashboards** —
  - **Hotel Owner / Admin:** Rooms, restaurant menus, table/room QRs, hotel listing & branding, payment settings, stock/inventory, staff invites, analytics, and StayHaven monthly bills.
  - **Reception:** Check-in/out, walk-ins, front-desk payments, bank-transfer verification, invoices, dining tabs, and reports.
  - **Waiter & Kitchen:** Live KOT/BOT queue, prep status updates, table billing, and audio alerts.
  - **Housekeeping & Maintenance:** Mobile-first task dashboards for room turnover and repairs.
- **Super Admin** — Property approvals, user & membership management, CMS pages, commission tracking, monthly hotel billing, review moderation, Contact Us inbox, and system settings.
- **Payments & Security** — Direct-to-hotel payments via Khalti, eSewa, Bank Transfer, and desk settlement; separate guest/staff JWT rotation (`httpOnly` cookies), Google OAuth, double-submit CSRF protection, Helmet headers, NoSQL sanitization, rate limiting, and audit logs.

---

## 🛠️ Tech Stack

| Layer | Technologies |
|---|---|
| **Frontend** | React 19, Vite 7, Tailwind CSS 4, React Router 7, Axios, Socket.IO Client, Framer Motion, PWA |
| **Backend** | Node.js (22 / 24), Express 5, Mongoose 9, MongoDB 7+ (replica set), Socket.IO 4, JWT, Helmet |
| **Integrations** | Cloudinary, Google OAuth, Brevo API / SMTP, Khalti, eSewa, Redis 7 *(required in production)*, Sentry *(optional)* |
| **Deployment** | Docker & Docker Compose (Nginx + Node + MongoDB + Redis), Vercel (frontend), Render (backend) |

---

## 📁 Project Structure

```text
StayHaven/
├── frontend/          # React 19 SPA, PWA assets, Nginx config, and frontend tests
├── backend/           # Express 5 + Socket.IO API, Mongoose models, seeders, and integration tests
├── config/            # Production build validator (blocks insecure prod configs)
├── docker/            # MongoDB replica-set entrypoint and healthcheck scripts
├── tests/             # Deployment, Docker, security-header and rebrand tests
├── tools/             # rebrand.mjs: change the product name, colour and logo in one step
└── docs/              # Detailed architecture, API, database, security, and DevOps docs
```

---

## 📘 Start here

| Guide | What it covers |
|---|---|
| [INSTALL.md](INSTALL.md) | From a fresh copy to a running system, locally and online |
| [Settings reference](docs/handover/settings.md) | Every setting, where it goes, required or optional |
| [Go-live checklist](docs/handover/go-live-checklist.md) | Security, hosting, payments, legal pages, hotel setup |
| [Demo site](docs/handover/demo-site.md) | Sample data and a sign-in for every role |
| [Rebranding](docs/handover/rebranding.md) | Your own name, colour and logo |
| [Role guides](docs/handover/roles/README.md) | How guests and each kind of staff use the system |

---

## 🚀 Quick Start

### Option 1: Docker Compose (Recommended)

```bash
docker compose up --build
docker compose exec backend npm run seed   # optional demo dataset
```

- **App:** http://localhost:8080 · **API:** http://localhost:3000/api/v1 · **Health:** http://localhost:8080/health/ready
- For optional integrations (Cloudinary, Brevo, Google OAuth, Khalti/eSewa), copy `.env.example.docker` to `.env.docker` and run `docker compose --env-file .env.docker up --build`.
- For hot-reload in Docker: `docker compose -f docker-compose.dev.yml up --build`.

### Option 2: Run Locally

**Prerequisites:** Node.js `22.12+` (`<23`) or `24+`, MongoDB `6+` (replica set or Atlas), and Redis `7+` for production. Local development can use in-memory rate counters.

```bash
npm run install:all
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Fill in `MONGODB_URI`, distinct `JWT_SECRET` / `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET`, `CLIENT_URL`, `FRONTEND_URL` in `backend/.env`, and `VITE_API_BASE_URL=http://localhost:3000` in `frontend/.env` *(Vite loads env files from `frontend/`, not the repo root)*.

```bash
npm run backend     # Express API (http://localhost:3000)
npm run frontend    # Vite dev server (http://localhost:5173)
npm run seed        # Optional: populate disposable dev/demo DB (blocked in production)
```

---

## 🧪 Scripts & Verification

```bash
npm run check       # Lint (frontend + backend), all test suites, and verification build
npm test            # Deployment, frontend, and backend tests (mongodb-memory-server)
npm run build       # Production Vite build with fail-fast env guardrails
```

---

## 🌐 Deployment & Documentation

- **Frontend (Vercel):** Built from repo root via [vercel.json](vercel.json) (`npm run build` → `dist/`).
- **Backend (Render / Containers):** Built from [backend/Dockerfile](backend/Dockerfile) with `NODE_ENV=production`, HTTPS origins, and `/health/ready` readiness checks.
- **Self-Hosted Docker:** `docker compose -f docker-compose.prod.yml --env-file .env.docker.prod up -d --build`.
- **Full Documentation:** See [docs/README.md](docs/README.md), [backend/README.md](backend/README.md), and [frontend/README.md](frontend/README.md).

---

## 📄 Licence

Proprietary. All rights reserved. See [LICENSE](LICENSE).
