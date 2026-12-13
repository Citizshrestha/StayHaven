# Docker Setup

> Complete Docker containerization guide for StayHaven (Frontend + Backend + MongoDB + Redis)

---

## Table of Contents

1. [Architecture](#architecture)
2. [Files Overview](#files-overview)
3. [Quick Start (Local Full Stack)](#quick-start-local-full-stack)
4. [Development Mode (Hot Reload)](#development-mode-hot-reload)
5. [Production Deployment](#production-deployment)
6. [Standalone Image Builds](#standalone-image-builds)
7. [Database Seeding & Common Commands](#database-seeding--common-commands)

---

## Architecture

```text
Browser (http://localhost:8080 or HTTPS reverse proxy in production)
         │
         ▼
┌─────────────────────────────────────────────┐
│  frontend (nginx:1.27-alpine, port 80)      │
│  • Serves built React 19 / Vite 7 SPA       │
│  • Proxies /api/, /socket.io/, /health      │
└──────────────────────┬──────────────────────┘
                       │ Docker bridge network
                       ▼
┌─────────────────────────────────────────────┐
│  backend (node:22-bookworm-slim, port 3000) │
│  • Express 5 REST API + Socket.IO           │
│  • Healthcheck: GET /health/ready           │
└──────────┬───────────────────────┬──────────┘
           │                       │
           ▼                       ▼
┌──────────────────────┐ ┌────────────────────┐
│  mongodb (mongo:7)   │ │  redis (redis:7)   │
│  Port 27017          │ │  Port 6379         │
│  Persistent volume   │ │  Rate-limit store  │
└──────────────────────┘ └────────────────────┘
```

---

## Files Overview

| File | Purpose |
|---|---|
| `backend/Dockerfile` | Multi-stage Node 22 image (`development` with `nodemon`, default `production` non-root with `/health/ready` healthcheck) |
| `backend/.dockerignore` | Excludes `node_modules`, `.env*`, tests, logs, and local credentials from the backend build context |
| `frontend/Dockerfile` | Multi-stage image built from the **repository root** (`development` Vite HMR, `builder` compiling React/Vite, default `production` Nginx 1.27) |
| `frontend/nginx.conf` | Nginx template (substituted via `BACKEND_HOST` / `BACKEND_PORT`) with SPA routing, `/api/` + `/socket.io/` WebSocket proxying, gzip, cache rules, and security headers |
| `.dockerignore` | Root build context filter for `frontend/Dockerfile` (excludes `backend/`, `node_modules/`, `.env*`, `dist/`, `.git/`) |
| `.env.example.docker` | Documented environment variable template for Docker Compose |
| `docker-compose.yml` | Local full-stack setup (MongoDB + Redis + Backend + Frontend/Nginx on `http://localhost:8080`) |
| `docker-compose.dev.yml` | Local hot-reload development stack (`nodemon` on `:3000` + Vite HMR on `:5173`) |
| `docker-compose.prod.yml` | Hardened production stack (fails fast on missing secrets or non-HTTPS origins; MongoDB & Redis internal-only) |

---

## Quick Start (Local Full Stack)

### 1. Run with default local configuration

```bash
docker compose up --build
```

Services available once healthy:
- **Web App (Nginx):** http://localhost:8080
- **API (via Nginx proxy):** http://localhost:8080/api/v1
- **API (direct):** http://localhost:3000/api/v1
- **Health Check:** http://localhost:8080/health/ready

### 2. Run with custom integrations (Cloudinary, Khalti/eSewa, SMTP, Google OAuth)

```bash
cp .env.example.docker .env.docker
# Edit .env.docker with your local/sandbox keys
docker compose --env-file .env.docker up --build
```

> **Note:** Local Docker Compose runs the backend with `NODE_ENV=development` by default so plain `http://localhost:8080` passes `backend/utils/envValidator.js` and auth/CSRF cookies work without TLS.

---

## Development Mode (Hot Reload)

Mounts `./backend` and `./frontend` into containers running `nodemon --legacy-watch` and `vite --host 0.0.0.0`:

```bash
docker compose -f docker-compose.dev.yml up --build
```

- **Frontend (Vite HMR):** http://localhost:5173
- **Backend API (nodemon):** http://localhost:3000/api/v1

---

## Production Deployment

1. Create a gitignored production env file (e.g. `.env.docker.prod`) with:
   - A unique random `REDIS_PASSWORD` for the bundled private Redis service. Follow the Redis rollout steps below before switching traffic.
   - Strong, distinct 64+ character `JWT_SECRET`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`
   - Strong `MONGO_ROOT_USERNAME` / `MONGO_ROOT_PASSWORD` and matching `MONGODB_URI` (or MongoDB Atlas URI). For the bundled MongoDB the URI must end in `?authSource=admin&replicaSet=rs0`

> **Transactions need a replica set.** Wallet payments, desk payments, check-in and refunds use multi-document transactions, so the bundled MongoDB runs as a single-node replica set (`rs0`) with authentication. Its key file is created once in the config volume by `docker/mongo/replica-entrypoint.sh`, and the healthcheck (`docker/mongo/replica-health.js`) initiates the set on first start and turns healthy only once the node is a writable primary; the API waits for that. An external `MONGODB_URI` (Atlas or your own replica set) is used as-is. The API refuses a standalone MongoDB in production. To connect from the host machine, add `directConnection=true` to the URI.
   - HTTPS origins for `CLIENT_URL`, `FRONTEND_URL`, and `VITE_API_BASE_URL`. Use the website origin for all three when Nginx proxies the API.
   - Live payment keys (Khalti, eSewa)
2. Start the stack behind your TLS reverse proxy (Caddy, Traefik, Nginx + Certbot, or cloud load balancer):

```bash
docker compose -f docker-compose.prod.yml --env-file .env.docker.prod up -d --build
```

### Redis rollout and rollback

1. Before deploying the API, generate a distinct random `REDIS_PASSWORD` in the deployment secret manager. Store it with the other protected production settings. Leave `REDIS_URL` unset to use the isolated Redis service on the `rate-limit` network. Its ACL disables the default user and limits the `stayhaven` user to the rate-limit keys and commands.
2. For a managed service, supply its authenticated TLS URL to the API. Use a separate password in that URL when using the production Compose stack, which still starts its own private Redis container. For a standalone Render API, set the managed URL and credentials directly. Follow the [environment reference](environment-variables-reference.md#redis-and-proxies).
3. Confirm the proxy count, restrict backend ingress to the trusted proxy chain and use the same Redis database and JWT secrets across API replicas. Keep the old image tags and a secure copy of the previous deployment settings.
4. Validate and start the Redis service first. For an existing installation, drain traffic before rotating Redis credentials. Run these commands from the repository root.

```sh
docker compose -f docker-compose.prod.yml --env-file .env.docker.prod config --quiet
docker compose -f docker-compose.prod.yml --env-file .env.docker.prod up -d --wait redis
docker compose -f docker-compose.prod.yml --env-file .env.docker.prod exec -T redis redis-cli ping
```

The service should be healthy and the last command should report `NOAUTH`. The health check supplies the password internally. Rebuild the backend with its locked native image decoder dependencies and verify readiness before admitting traffic.

```sh
docker compose -f docker-compose.prod.yml --env-file .env.docker.prod up -d --build --wait
curl -fsS https://api.example.test/health/ready || exit 1
```

Replace the example host with the API origin. In staging, confirm a guest can sign in and upload an image. Verify that disconnecting Redis makes readiness fail with 503 and blocks sensitive requests, then restore connectivity. Check shared counters after an API restart.

If startup or readiness fails, keep traffic drained. Restore the previous API image and its compatible protected settings. Retain the private, authenticated Redis configuration and give the older API a complete authenticated `REDIS_URL` with an encoded password. Recheck readiness and the shared limiter before restoring traffic. Preserve the data volumes. No MongoDB or Cloudinary migration is required.

### Browser connections

| Deployment | `VITE_API_BASE_URL` | Routing |
|---|---|---|
| Same host (preferred) | `https://stay.example.com` | The browser calls the website. Nginx forwards `/api/` and `/socket.io/` to the backend container. Forward WebSocket upgrades through the outer TLS proxy. |
| Separate API host | `https://api.example.com` | The browser calls the API directly. Keep `CLIENT_URL` and `FRONTEND_URL` set to the website origin and serve the API over HTTPS. |

Leave `VITE_API_URL` and `VITE_SOCKET_URL` unset for both defaults. A custom REST path must use the same origin as `VITE_API_BASE_URL`. If Socket.IO runs separately, set `VITE_SOCKET_URL` to its exact HTTPS origin. The build includes that host for HTTPS polling and WSS connections.

The Docker builder generates both Nginx Content Security Policy headers from the validated browser URLs. Rebuild the image after changing them. Runtime `BACKEND_HOST` and `BACKEND_PORT` only configure the internal proxy. Production builds reject wildcard hosts, localhost and plain HTTP. The local sandbox override is for testing only.

---

## Standalone Image Builds

### Backend

```bash
docker build -t stayhaven/backend:latest ./backend
```

### Frontend

Build from the **repository root** so Vite can read root `package.json`, `vite.config.js`, and `config/productionBuild.mjs`:

```bash
# Production build (requires HTTPS API origin)
docker build -f frontend/Dockerfile \
  --build-arg VITE_API_BASE_URL=https://api.yourdomain.com \
  --build-arg VITE_GOOGLE_CLIENT_ID=your-client-id.apps.googleusercontent.com \
  -t stayhaven/frontend:latest .

# Local/sandbox verification build
docker build -f frontend/Dockerfile \
  --build-arg VITE_API_BASE_URL=http://localhost:8080 \
  --build-arg ALLOW_LOCAL_API_IN_PROD_BUILD=true \
  -t stayhaven/frontend:local .
```

The standalone frontend container starts cleanly even without a `backend` container on the network because Nginx resolves `${BACKEND_HOST}:${BACKEND_PORT}` dynamically at request time.

---

## Database Seeding & Common Commands

```bash
# Seed demo dataset into the local Docker MongoDB container
docker compose exec backend npm run seed

# View logs
docker compose logs -f
docker compose logs -f backend

# Open a shell inside the backend container
docker compose exec backend sh

# Stop containers (keep database volumes)
docker compose down

# Stop containers and wipe local database volumes
docker compose down -v
```
