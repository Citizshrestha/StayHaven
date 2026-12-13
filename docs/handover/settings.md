# Settings reference

Every setting the system reads, where it goes, and whether you need it. The API's settings go in `backend/.env` (or Render → Environment). The website's go in `frontend/.env` (or Vercel → Environment Variables). For Docker they all go in one `.env.docker` file.

**Keep secrets on the server.** Anything starting with `VITE_` is built into the website and anyone can read it. Never put a password, secret key or database address in a `VITE_` setting.

Make random secrets with:

```bash
node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
```

## API (backend)

### Required

| Setting | What it is |
|---|---|
| `MONGODB_URI` | Database connection string. Must be a replica set (Atlas is). Example: `mongodb+srv://user:pass@cluster.mongodb.net/stayhaven` |
| `JWT_SECRET` | Random secret for signing sign-in tokens. 64+ characters. |
| `JWT_ACCESS_SECRET` | A different random secret for short sign-in tokens. |
| `JWT_REFRESH_SECRET` | A third random secret for "stay signed in" tokens. |

In production (`NODE_ENV=production`) the API also refuses to start without `CLIENT_URL` as an HTTPS address, and refuses a MongoDB that isn't a replica set.

### Addresses

| Setting | What it is |
|---|---|
| `NODE_ENV` | `production` on the live server, `development` on your computer. |
| `PORT` | Port the API listens on. Default `3000`. Render sets it for you. |
| `CLIENT_URL` | The website's address, e.g. `https://book.example.com`. Used for allowed origins (CORS) and for links in emails. Several addresses can be listed with commas; **put the main one first**, because email links use the first. |
| `FRONTEND_URL` | Optional. The address used in password-reset links if different from the first `CLIENT_URL`. |
| `PAYMENT_CLIENT_URL` | Where guests land after paying with Khalti or eSewa: the website address. |
| `PAYMENT_SERVER_URL` | The API's public HTTPS address, for payment callbacks. |
| `TRUST_PROXY_HOPS` | How many proxies sit in front of the API (for correct visitor IPs and rate limits). `0` when nothing is in front, `1` behind one load balancer. On Render it is detected automatically. |

### First superadmin

| Setting | What it is |
|---|---|
| `SUPERADMIN_EMAIL` | On start, if no account with this email exists, a superadmin is created with it. |
| `SUPERADMIN_PASSWORD` | Its password. Use a strong one and change it after the first sign-in. |

### Sign-in sessions

The website keeps bearer tokens in memory. On reload it uses separate HttpOnly refresh cookies for guests and staff, with a 24-hour browser session window. A refresh or cookie-based logout requires the CSRF cookie and matching `X-CSRF-Token` header. Sign out of each portal separately.

Prefer the same-site API proxy. Browsers that block cross-site cookies may require sign-in again after a reload or wallet redirect. Verify a full payment return on the intended domains before going live.

| Setting | Default | What it is |
|---|---|---|
| `JWT_SESSION_EXPIRE` | `24h` | How long a sign-in lasts before it silently renews. |
| `JWT_ACCESS_EXPIRE` | `1h` | Lifetime of the short token. |
| `JWT_REFRESH_EXPIRE` | `7d` | How long "stay signed in" lasts without visiting. |
| `JWT_EXPIRE` | | Older name for `JWT_SESSION_EXPIRE`, still read. |
| `SOCKET_ACCESS_RECHECK_MS` | `60000` | How often (ms) live connections re-check that a staff account is still allowed in. Signing out or removing access ends them at once on the same server; this is the backstop for other servers. |

### Email

Use Brevo's HTTPS API (`BREVO_API_KEY`), especially on hosts that block email ports (Render's free plan does). SMTP is the alternative.

| Setting | What it is |
|---|---|
| `BREVO_API_KEY` | Brevo API key. When set, mail goes through Brevo's API. A key limited to sending is enough. |
| `SENDER_EMAIL` | The "from" address. **Must be verified in Brevo.** Gmail or Yahoo addresses get rejected by their own anti-spoofing rules. |
| `SMTP_FROM_NAME` | Name shown as the sender. |
| `SMTP_FROM_EMAIL` | From address for system notices, if different from `SENDER_EMAIL`. |
| `SUPPORT_EMAIL` | Shown to guests in emails ("reach us at …"). |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` | SMTP server, used when `BREVO_API_KEY` is not set. `SMTP_PASSWORD` is accepted as another name for `SMTP_PASS`. |
| `BREVO_API_URL` | Only to point at a different Brevo endpoint. Default `https://api.brevo.com/v3`. |

### Photos (Cloudinary)

| Setting | What it is |
|---|---|
| `CLOUDINARY_CLOUD_NAME` | Your Cloudinary cloud name. |
| `CLOUDINARY_API_KEY` | API key. |
| `CLOUDINARY_API_SECRET` | API secret. |

Without these, photo uploads (hotels, rooms, dishes) are refused. Everything else works.

### Payments

Guests pay each hotel directly. Every hotel connects its own Khalti and eSewa merchant keys in Hotel admin → Payment Settings. The keys below are the **platform's** own merchant account, used only for its own sales (memberships).

| Setting | What it is |
|---|---|
| `PAYMENT_CREDENTIALS_KEY` | **Required for hotels to connect payments.** 64 hex characters (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Hotels' keys are stored encrypted with it. **Never change or lose it**, or every hotel must reconnect. |
| `KHALTI_ENV` | `sandbox` while testing, `production` when live. Applies to every hotel; their keys must match. |
| `KHALTI_SECRET_KEY` | The platform's Khalti secret key. |
| `ESEWA_ENV` | `sandbox` or `production`, as above. |
| `ESEWA_SECRET_KEY` | The platform's eSewa secret. In sandbox, eSewa's published test secret works. Production refuses it. |
| `ESEWA_PRODUCT_CODE` | `EPAYTEST` in sandbox; your merchant code when live. Production refuses `EPAYTEST`. |

### Google sign-in (optional)

| Setting | What it is |
|---|---|
| `GOOGLE_CLIENT_ID` | OAuth client ID from Google Cloud Console. Must be the same as the website's `VITE_GOOGLE_CLIENT_ID`. |

### Text messages (optional)

SMS is used for a few staff notices. Set one provider; without any, SMS is skipped.

| Setting | Provider |
|---|---|
| `USE_TEXTBELT=true`, `TEXTBELT_API_KEY` | TextBelt |
| `FAST2SMS_API_KEY`, `FAST2SMS_SENDER_ID` | Fast2SMS |
| `MSG91_AUTH_KEY`, `MSG91_FLOW_ID`, `MSG91_SENDER_ID` | MSG91 |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `TWILIO_WHATSAPP_NUMBER` | Twilio (SMS and WhatsApp) |

### Running more than one server, monitoring

| Setting | What it is |
|---|---|
| `REDIS_URL` | Required for standalone production APIs. Use an authenticated managed Redis URL. Compose provides its private service URL. |
| `REDIS_PASSWORD` | Required for production Compose or when the connection URL omits the password. Store in the deployment secret manager. |
| `SENTRY_DSN` | Optional. Sends errors to Sentry. Recommended for a live site. |
| `LOG_LEVEL` | `error`, `warn`, `info` (default) or `debug`. |

### Rarely needed

| Setting | What it is |
|---|---|
| `DNS_SERVERS` | Comma-separated DNS servers for the API to use, for networks whose DNS can't resolve Atlas `mongodb+srv` addresses. |
| `MONGODB_DOH_FALLBACK` | `true` resolves Atlas addresses over DNS-over-HTTPS when ordinary DNS fails. |
| `SKIP_CSRF` | `true` turns off the CSRF check, **only** when `NODE_ENV=development`. For API testing tools. Ignored in production. |
| `EMAIL_USER`, `EMAIL_PASS` | Older email settings, read only by the health check. |
| `RENDER` | Set by Render itself. |

### Demo data only

| Setting | What it is |
|---|---|
| `SEED_DB_NAME` | Database the demo loader writes to, if different from the one in `MONGODB_URI`. |
| `DB_NAME` | Database name used by the demo loader's safety check and by Docker. |
| `SEED_LOG_LEVEL` | Log level while loading demo data. Default `error`. |

## Website (frontend)

| Setting | What it is |
|---|---|
| `VITE_API_BASE_URL` | **Required.** The API's address, no trailing slash, no `/api`. E.g. `https://api.example.com`. |
| `VITE_API_URL` | Optional. Full API root on the same origin if the path differs from `/api/v1`. |
| `VITE_SOCKET_URL` | Optional. Live-updates address if it differs from `VITE_API_BASE_URL`. |
| `VITE_GOOGLE_CLIENT_ID` | Optional. Shows "Sign in with Google". Same value as the API's `GOOGLE_CLIENT_ID`. |

`VITE_` values are fixed when the website is built, so **redeploy after changing one**.

For Docker, prefer the website origin when using the bundled proxy. Rebuild the frontend image to generate the policy for the [chosen topology](../09-devops/docker-setup.md#browser-connections).

For Vercel, keep `connect-src` in `vercel.json` aligned with the API HTTPS origin and the Socket.IO HTTPS and WSS origins. Remove obsolete hosts. A production build with `VERCEL=1` rejects missing origins.

Build-time switch: `ALLOW_LOCAL_API_IN_PROD_BUILD=true` lets a production build point at `localhost`. Only for testing a production build on your own computer. The build prints a warning, and the result must never serve real guests.

## Docker only

These are read by `docker-compose*.yml`, in addition to the settings above.

| Setting | What it is |
|---|---|
| `MONGO_ROOT_USERNAME`, `MONGO_ROOT_PASSWORD` | The bundled MongoDB's admin account. |
| `MONGO_PORT`, `BACKEND_PORT`, `FRONTEND_PORT` | Ports published on the host by the local stack. |

The API reaches Redis at `redis://redis:6379` on the Compose network by default. Neither local stack publishes a Redis host port. To check Redis, run `docker compose exec redis redis-cli ping` or `docker compose -f docker-compose.dev.yml exec redis redis-cli ping` for hot reload.

## Settings kept in the app, not in files

These are changed by a superadmin or hotel admin while the system runs, and stored in the database:

- **Superadmin → System configuration:** room VAT rate, platform commission rate, maintenance mode.
- **Superadmin → Memberships:** the platform's bank account (hotels pay their monthly bills into it) and each plan's discount.
- **Superadmin → Content management:** footer phone and email, About page, banners, FAQ, Privacy Policy, Terms.
- **Hotel admin → Payment Settings:** each hotel's Khalti/eSewa keys, QR codes and bank account.
