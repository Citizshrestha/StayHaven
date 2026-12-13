# Installing StayHaven

This guide takes you from a fresh copy of the code to a running system, first on your own computer and then on the internet. Every setting it mentions is explained in [docs/handover/settings.md](docs/handover/settings.md).

Other handover guides:

- [Go-live checklist](docs/handover/go-live-checklist.md): everything to do before real guests use it
- [Demo site](docs/handover/demo-site.md): sample hotels, bookings and a sign-in for every role
- [Rebranding](docs/handover/rebranding.md): your own name, colour and logo
- [Role guides](docs/handover/roles/README.md): how each kind of user works with the system
- [Hotel photos](docs/handover/hotel-photos.md): photo sizes, counts and where to upload

## What you need

| | Version | Notes |
|---|---|---|
| Node.js | 22.12 or newer 22.x, or 24.x | `node -v` to check |
| MongoDB | 7 or newer, **as a replica set** | MongoDB Atlas works out of the box. A plain single server does not: payments and refunds use transactions, which need a replica set. |
| Git | any | |
| Production | Redis 7 | Authenticated shared rate limits for every production API, including one instance |

Accounts you will want for a live site (all have free tiers to start with):

- **MongoDB Atlas**: the database
- **Cloudinary**: hotel, room and dish photos
- **Brevo**: email (booking confirmations, password resets, bills)
- **Google Cloud**: "Sign in with Google" (optional)
- **Khalti and eSewa merchant accounts**: online payments in Nepal (each hotel connects its own; the platform's own account is used for memberships)
- **Vercel** (website) and **Render** (API), or any server that runs Docker

## 1. Run it on your computer

```bash
git clone <your repository URL> stayhaven
cd stayhaven
npm run install:all
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Fill in `backend/.env`. The minimum to start:

```bash
MONGODB_URI=mongodb://127.0.0.1:27017/stayhaven_dev?replicaSet=rs0
CLIENT_URL=http://localhost:5173
JWT_SECRET=<random>
JWT_ACCESS_SECRET=<a different random value>
JWT_REFRESH_SECRET=<a third random value>
SUPERADMIN_EMAIL=you@example.com
SUPERADMIN_PASSWORD=<a strong password>
```

Make each random value with:

```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

In `frontend/.env`, set `VITE_API_BASE_URL=http://localhost:3000`.

**No local MongoDB?** Either use a free Atlas cluster (paste its connection string into `MONGODB_URI`), or start a one-node replica set:

```bash
mongod --replSet rs0 --dbpath ./mongo-data --port 27017
mongosh --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"127.0.0.1:27017"}]})'   # once
```

Start it (two terminals):

```bash
npm run backend     # API on http://localhost:3000
npm run frontend    # website on http://localhost:5173
```

The first start creates the superadmin account from `SUPERADMIN_EMAIL` / `SUPERADMIN_PASSWORD`. Sign in at http://localhost:5173/staff/login.

To fill the database with sample hotels, staff and bookings, see [Demo site](docs/handover/demo-site.md). **The demo loader wipes the database it points at**, so never run it against real data.

### Check everything works

```bash
npm run check
```

This lints the code, runs every test (about 470: deployment, frontend and backend) and builds the website. The backend tests start their own temporary MongoDB, so they don't touch yours. They need `JWT_ACCESS_SECRET` and `JWT_REFRESH_SECRET` set in your shell, or a `backend/.env`.

## 2. Put it online (Vercel + Render + Atlas)

This is how the system was built and tested.

### Database: MongoDB Atlas

1. Create a cluster. For real use pick a paid tier (M10 or above): the free tier has no backups.
2. Create a database user and allow access from Render (Network Access → add `0.0.0.0/0`, or Render's outbound addresses on a paid plan).
3. Copy the connection string into `MONGODB_URI` on Render.

### API: Render

1. New → Web Service → connect your repository.
2. Root directory: `backend`. Build command: `npm ci`. Start command: `npm start`.
3. Health check path: `/health/ready`.
4. Add the settings from [settings.md](docs/handover/settings.md) under Environment. Include `NODE_ENV=production`, an authenticated `REDIS_URL`, `MONGODB_URI`, the three JWT secrets, `CLIENT_URL` (your website address), `PAYMENT_CLIENT_URL`, `PAYMENT_SERVER_URL`, `PAYMENT_CREDENTIALS_KEY`, `BREVO_API_KEY`, `SENDER_EMAIL`, the Cloudinary keys, `KHALTI_ENV` / `ESEWA_ENV`, and the superadmin bootstrap pair.
5. Use a paid instance. The free plan sleeps after 15 minutes, and reminders, monthly hotel billing and payment callbacks run inside the server.

### Website: Vercel

1. New Project → import the repository. Leave the root directory as the repository root: `vercel.json` already says how to build.
2. Environment variables: `VITE_API_BASE_URL` = your Render address (no trailing slash), and `VITE_GOOGLE_CLIENT_ID` if you use Google sign-in.
3. Deploy. The build refuses a `localhost` or plain `http://` API address, and refuses any `VITE_` variable that looks like a server secret, so a bad setting fails loudly instead of going live.
4. Put your Render address in the `connect-src` line of `vercel.json` (Content-Security-Policy), or the website won't be allowed to call the API. `tests/securityHeaders.test.mjs` checks this.

### Connect the two

- Render `CLIENT_URL` and `PAYMENT_CLIENT_URL` = the Vercel address (e.g. `https://book.yourhotel.com`).
- Render `PAYMENT_SERVER_URL` = the Render address.
- Google Cloud → OAuth client → add the Vercel address under Authorised JavaScript origins.
- Khalti / eSewa merchant dashboards → return URLs on the Render address.

## 3. Or run everything with Docker

One machine running the website, API, MongoDB (as a replica set) and Redis:

```bash
# Quick local start using built-in dev defaults:
docker compose up --build

# Or with your own keys (Cloudinary, Brevo, Khalti/eSewa, Google OAuth):
cp .env.example.docker .env.docker      # fill in the values
docker compose --env-file .env.docker up --build
```

Services once healthy:
- Website: http://localhost:8080 (`FRONTEND_PORT`, default `8080`)
- API (direct): http://localhost:3000/api/v1 (`BACKEND_PORT`, default `3000`)
- Health check: http://localhost:8080/health/ready (or http://localhost:3000/health/ready)
- Optional demo data (Docker DB only): `docker compose exec backend npm run seed`

For production Compose, set a unique random `REDIS_PASSWORD` in the protected environment file before starting Redis. For a live server, use `docker-compose.prod.yml` behind an HTTPS reverse proxy (it publishes port `80` by default). Details: [docs/09-devops/docker-setup.md](docs/09-devops/docker-setup.md).

The MongoDB container starts as a one-node replica set with a key file. If you have an older MongoDB volume from before this change, start with a fresh volume (`docker compose down -v`, **this deletes the data in it**) or initialise the replica set on it once.

## 4. After the first deploy

Work through the [go-live checklist](docs/handover/go-live-checklist.md). In short: create your hotels and staff, set the platform settings (VAT, commission, bank account), connect payments, publish the legal pages, and turn on backups and monitoring.

## Updating

```bash
git pull
npm run install:all
npm run check
```

Then deploy. Read the commit messages for anything that needs a one-off command (a migration under `backend/migrations/` or a script under `backend/scripts/`). Each one has a dry run that changes nothing, and `--apply` to write.

## Common problems

| What you see | Why | Fix |
|---|---|---|
| `Missing required environment variable: JWT_SECRET` | A required setting is empty | Fill it in, see [settings.md](docs/handover/settings.md) |
| "Transaction numbers are only allowed on a replica set" | MongoDB is a single plain server | Use Atlas or start it as a replica set (above) |
| Website loads but every request fails | `VITE_API_BASE_URL` wrong, or the API address isn't in `vercel.json` `connect-src` | Fix and redeploy Vercel (`VITE_` values are baked in at build time) |
| Signed out after a few minutes in production | Website and API on different sites without HTTPS | Both must be HTTPS; cookies are `SameSite=None; Secure` |
| Emails never arrive | Brevo key missing, or the sender address isn't verified in Brevo | Superadmin → System Configuration → Integrations → Send test email shows the real error |
| Payments say "not set up" | `KHALTI_ENV` / `ESEWA_ENV` unset, or the hotel hasn't connected its keys | See the go-live checklist, Payments |
