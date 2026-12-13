# StayHaven security remediation

13 December 2026 · `Citizshrestha/StayHaven` · Reviewed baseline `cae1ff8c62e4d4ee18280fb7e07644e9f4e198a9` on `main`

## Initial release decision

**Hold production rollout.** All five reported problems were present. All five have fixes and local verification. No original finding remains open in the working tree. Their status applies to this patch only. Both npm audit modes are clear across all three lockfiles. Production still needs authenticated Redis, a tested proxy path and staging checks on the deployment image. No risk has been accepted.

| Finding | Severity | Confidence | Status | Evidence |
| --- | --- | --- | --- | --- |
| SH-001 · Redis authentication | Medium | High | RESOLVED | Disposable Redis 7.4.11 enforced the exact ACL extracted from Compose |
| SH-002 · Distributed throttling | Medium | High | RESOLVED | Independent limiter instances shared counters and the API recovered from an actual local Redis outage |
| SH-003 · Resource limits for uploads | Medium | High | RESOLVED | HTTP multipart tests covered decoding, size, fields, files, concurrency and recovery |
| SH-004 · Personal data in storage paths | Low | High | RESOLVED | Opaque uploads, authorization checks and preservation of a legacy photo during rename |
| SH-005 · Security documentation | Low | High | RESOLVED | Control descriptions reconciled with code, tests and Compose configuration |

File positions below refer to this working tree unless marked **baseline**. No commit, push, migration, deployment, real payment or production data access was performed.

## Findings and evidence

### SH-001 · Redis authentication

**Baseline.** `docker-compose.prod.yml:39–51,66` used an unauthenticated server, health check and connection URL. Redis had no published host port, but any process with network access could use the default user.

**Change.** `docker-compose.prod.yml:39–62,77–78,116–120,146–147` isolates Redis with the API, generates an owner-readable ACL file from a password hash, disables the default user and limits the application user to `rl:*` and required commands. The health check authenticates without putting the password on the command line. `backend/utils/rateLimitConfig.js:2–18` handles separate or URL-encoded credentials. `backend/utils/envValidator.js:160` rejects missing production authentication. Startup probes real script and counter operations before listening.

**Verification.** `tests/dockerConfig.test.mjs:96–111`, `backend/tests/environment.test.js:5–26` and `backend/tests/redisRateLimits.test.js:16–73` cover private networking, credential handling, unauthenticated denial, restricted keys and administration, invalid credentials and valid access. Separate production-mode runs with missing, malformed and unreachable Redis settings each exited with status 1 and sanitized errors.

**Residual risk.** The Linux container entrypoint, volume permissions and managed TLS endpoint need staging verification. Limit access to the deployment environment and Docker control plane. Operators with access to container configuration can read environment secrets. Follow the [Redis ACL reference](https://redis.io/docs/latest/operate/oss_and_stack/management/security/acl/) for managed service permissions.

### SH-002 · Distributed throttling

**Baseline.** `backend/middleware/rateLimiter.js:17–43` allowed production workers to start with independent counters. `backend/routes/walletPaymentRoutes.js:27–30` also created local limiters. Quotas depended on which process handled a request and reset on application restart.

**Change.** `backend/middleware/rateLimiter.js:12–126,129–232`, `backend/server.js:72–75,217,449–452`, `backend/routes/healthRoutes.js:171` and `backend/routes/walletPaymentRoutes.js:19–24` require a shared store in production and keep in-memory operation available locally. Failed counter checks return 503, exhausted quotas return 429 and Redis readiness is checked alongside MongoDB. Login, signup, OTP and recovery combine IP limits with fixed one-minute HMAC identity buckets where identifiers are available. Wallet and proof limits use the authenticated user. See [counter definitions and windows](rate-limiting-and-ddos.md).

**Verification.** `backend/tests/redisRateLimits.test.js:25–125` uses independent clients, two HTTP applications and a fresh instance. It checks shared quotas, normalized identity, unrelated accounts, one trusted proxy, IPv6 grouping, restart and failed counters. A separate local production-mode API used a disposable MongoDB replica set. Stopping and restarting Redis changed readiness from 200 to 503 and back to 200. An unknown API route returned 404, then 503, then 404 without restarting the API. Captured logs and responses did not contain the generated password.

**Residual risk.** Availability now depends on Redis. Failed credits can temporarily overcount completed logins. Fixed windows expire, but shared Wi-Fi can still reach network quotas. Token-based keys cover a specific credential before account verification. New credentials still face IP limits. Lost Redis data or a changed HMAC secret can reset counters. Restrict ingress and verify the actual [Express proxy path](https://expressjs.com/en/guide/behind-proxies.html) before trusting forwarding headers.

### SH-003 · Resource limits for uploads

**Baseline.** `backend/middleware/upload.js:5–23,70–72` buffered files and copied them into Base64 strings. Separate route parsers had inconsistent limits. Signatures alone did not establish dimensions or decodability.

**Change.** `backend/middleware/upload.js:12–119` centralizes ten multipart handlers. Files default to 5 MiB, logos to 2 MiB, payment QR images to 600 KiB and galleries to ten files. The parser limits text fields to 24 of 16 KiB each, field names to 64 bytes and parts to the file count plus 25. The byte budget includes 512 KiB above the combined file limit, even without Content-Length. Each worker reserves up to 64 MiB across four concurrent requests. The upload limiter allows 20 per user per minute. Body receipt has a 25-second deadline. [Sharp](https://sharp.pixelplumbing.com/api-constructor/) checks the format, dimensions, pixel count and actual decode with an eight-second processing timeout. Only still JPEG, PNG and WebP files up to 32 million pixels and 10,000 pixels per side pass. A mixed gallery skips invalid entries. Cloudinary receives a stream with a 20-second timeout and generic failure messages. Receipt delivery remains authenticated with its existing database fallback.

**Coverage.** Under `backend/routes/`, see `hotelRoutes.js:57–78`, `staffRoutes.js:127–162`, `profileRoutes.js:29`, `guestDashboardRoutes.js:110`, `walletPaymentRoutes.js:10–24` and `content/index.js:20`. Related writes include `backend/controllers/menuController.js:89`, `backend/controllers/content/upload.controller.js:50` and `backend/services/paymentProof.js:26–38`. Server-generated QR codes do not accept multipart data.

**Verification and limits.** `backend/tests/imageUpload.test.js:14–74` exercises valid formats, malformed bytes, mismatched types, excessive dimensions, file and field limits, overload, release and provider failure. An additional local HTTP check returned 408 on an incomplete body, 201 on a fresh upload and 429 at the user limit. Hotel branding and listing integration tests cover authorized writes, transformations and failed replacements. The memory reservation bounds admitted request bodies. Decoder scratch space, sockets and provider buffers use additional memory. Load-test the target container and enforce edge limits. Cloudinary was mocked.

### SH-004 · Personal data in storage paths

**Baseline.** `backend/middleware/upload.js:34–45,66–68`, `backend/controllers/guestDashboardController.js:1420–1448` and `backend/controllers/staffController.js:1594–1637` derived public identifiers from roles, names and usernames. Renaming staff could move an image using an ID derived from an old URL.

**Change.** `backend/middleware/upload.js:121–134` assigns fresh UUIDs under `StayHaven/profiles` with overwrite disabled. The profile, guest and staff controllers use the signed-in account and no longer generate name-based paths or rename old assets. See `backend/controllers/profileController.js:185`, `guestDashboardController.js:1427–1434` and `staffController.js:1512,1545–1610`. A stable hotel logo ID remains scoped to its managed hotel. `backend/controllers/hotelListingController.js:333–352` limits deletions to direct photos in the configured cloud and hotel folder.

**Verification and limits.** `backend/tests/imageUpload.test.js:58–86`, `staffManagement.integration.test.js:54–68`, `hotelBranding.integration.test.js:92–128` and `hotelListing.integration.test.js:220–302` cover unique names, profile edits, legacy links, cross-company denial and cloud and hotel isolation. Historic public links may still identify people. Public images remain public. No assets were moved or removed. Any migration requires an approved inventory, copy, verification, conditional reference update and retained rollback mapping. [Legacy media procedure](security-known-risks.md#upload-limits-and-legacy-media).

### SH-005 · Security documentation

**Baseline.** `docs/05-security/security-known-risks.md:19–26` said no limiter existed despite middleware already mounted in `backend/server.js:217`. The old reference mixed proposed controls with deployed behavior.

**Change and verification.** Cross-checked [security controls and remaining risks](security-known-risks.md) lines 1–35 and [rate limits](rate-limiting-and-ddos.md) lines 1–22 against the implementation and tests above. Reconciled the [security overview](security-overview.md) with the session settings and removed stale plans for implemented controls from baseline lines 247–276 and 331–332. Updated `README.md:34,82`, `INSTALL.md:138`, environment examples, handover settings and `docs/09-devops/` including the [environment reference](../09-devops/environment-variables-reference.md#redis-and-proxies), [Docker guide](../09-devops/docker-setup.md#redis-rollout-and-rollback) and [release checklist](../09-devops/production-deployment-checklist.md). All three Compose definitions rendered with synthetic settings. Deployment owners must still verify their own ingress, secret handling and alerting.

## Dependency advisories and MongoDB follow-up

### High and moderate dependency alerts resolved locally

On 13 December 2026, `npm audit` and `npm audit --omit=dev` both reported zero advisories against each updated lockfile. Counts below are flagged package entries, including parent packages. The web trees overlap. These numbers do not establish whether vulnerable code was executed in production.

| Lockfile | Before this update, including development | After, including development | After, production only |
| --- | --- | --- | --- |
| `backend/package-lock.json` | 1 high, 4 moderate | 0 | 0 |
| `frontend/package-lock.json` | 4 high | 0 | 0 |
| `package-lock.json` | 5 high | 0 | 0 |

- **Backend.** jsPDF now resolves [DOMPurify](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j) 3.5.1. [Nodemailer](https://github.com/advisories/GHSA-8c8m-p3m8-cjg8) resolves to 10.6.6. Sentry 11.27.0 brings in [glob](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) 14.0.9 and [minimatch](https://github.com/advisories/GHSA-c859-jr93-m5j4) 11.0.13. Nodemon 3.1.14 still requests minimatch 10, so only its dependency is overridden in `backend/package.json`. Remove this override when the parent supports a patched range and rerun the file watcher checks.
- **Both web trees.** [React Router](https://github.com/advisories/GHSA-qhgm-jj2j-75wj) and react-router-dom now resolve to 7.18.7, [Vite](https://github.com/advisories/GHSA-698v-4r3x-3vcv) to 7.3.8, [follow-redirects](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p) to 1.16.3 and [source-map-js](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) to 1.3.0. The frontend already had a patched source-map-js and now matches the root.
- **Validation.** All three clean installs completed with lifecycle scripts disabled. The installed dependency versions and audited files matched the working tree. Linux x64 install dry runs passed for all three trees. Node 24.24.0 passed 50 focused backend checks, 101 frontend tests and 24 deployment checks without skips. The Vite production build passed. Both lint commands completed with zero errors and one pre-existing unused directive at `BookingsView.jsx:199`. A headless mobile checkout preserved the receipt after a simulated 503 and saved a single two-night booking on retry. Separate local checks covered Nodemon matching and exclusions, glob filtering and Sentry initialization and redaction.
- **Mail test reliability.** The fake mail server now signals receipt. Positive delivery checks wait up to five seconds for that event and preserve recipient, count and escaping assertions. Tests expecting no email retain their observation periods. All 11 contact checks passed in the focused run. The full backend suite was not rerun for this dependency-only application change.

Rebuild the API and web application using their updated lockfiles. Rerun both audit modes before each deployment. These checks cover known npm advisories at review time and do not cover container image packages or live hosting configuration.

### Critical MongoDB driver alert

The [MongoDB SRV validation advisory](https://github.com/advisories/GHSA-qmhq-mh7j-xr7c) covers the former direct driver 6.21.0, Mongoose's 6.20.0 and the test server's 7.5.0. Version 7.8.0 is the first patched release. The API, Mongoose 9.13.4 and mongodb-memory-server 12.0.0 now share driver 7.9.1 from npm (`backend/package-lock.json:3089,3148,3163,3211`). The test server also requires follow-redirects 1.16.3, clearing that backend alert. Verify with `npm ls mongodb`, `npm audit` and `npm audit --omit=dev` from `backend/`.

The DNS-over-HTTPS fallback in `backend/config/db.js:33–79` converts SRV answers to a standard MongoDB URI before the driver sees them. With mocked DNS and database calls, the original code accepted an unrelated domain. The fallback now validates each host against the seed domain and rejects the complete answer if any SRV record is invalid. `backend/tests/mongoSrv.test.js` checks all locked driver copies, both fallback paths, short seeds, DNS label boundaries and valid mixed-case records.

The [Mongoose 9 migration](https://mongoosejs.com/docs/migrating_to_9.html) required updating ten save hooks to use synchronous returns or promises. Only the server-built membership extension query enables update pipelines. Older `new` query options elsewhere still work and emit deprecation warnings. No database migration is needed. Rebuild the entire backend from the lockfile. Test Atlas DNS and TLS connectivity in staging before release. Keep a compatible application and dependency set together for rollback. A rollback to the previous driver would restore the advisory.

**Verification on 13 December.** This historical snapshot includes the preceding SH changes and predates the high and moderate dependency updates above. The following SHA-256 values identify the two local dependency files before and after the MongoDB update against base `cae1ff8`. Both files already differed from the base before this update.

| Backend file | Before | After |
| --- | --- | --- |
| `package-lock.json` | `6cb1ea5c303bf9ecb2bf967b35e8c4533aefecd4885122898498d54343e1f36c` | `8225c69c533ca595569c7546ef5bd10453e1421a53d6c17b2b5916ba43c1f925` |
| `package.json` | `43dcfb18874e8deddc6e59a38d71c35b02ced12d83f38e0f2c33504ba08985e4` | `e697952c8581c0ad822261730f88ba544475c0b137bda5e34d8adaf4105fe75f` |

The 31 focused checks passed. The post-upgrade backend suite recorded 412 passes and two failures out of 414 with no skips. One mail assertion and its parent failed because the fake mail server had seen zero messages after a fixed wait. All 11 checks in the unchanged file passed on the isolated rerun with `node --test --test-concurrency=1 tests/contactMessages.integration.test.js`. That complete run remained non-green. See the subsequent mail test correction and targeted verification above. All MongoDB, transaction, payment, refund and session checks passed. Backend lint, 24 deployment checks, the offline Linux production install dry run and `git diff --check` passed. Production and live Atlas were untouched.

## Deployment configuration

| Variable | Required and purpose | Safe example |
| --- | --- | --- |
| `NODE_ENV` | Set in production to enforce shared counters. Existing development defaults are unchanged. | `production` |
| `REDIS_URL` | Required on a standalone production API. Production Compose supplies the internal default. Remote credentials in the URL must be URL-encoded and take precedence over a separate password. Use a dedicated Redis service or database. | `redis://stayhaven@redis:6379` internally or `rediss://stayhaven@cache.example.test:6379/0` with a separate password |
| `REDIS_PASSWORD` | Required in production Compose even when using managed Redis, and on a standalone production API when the URL omits its password. Generate at least 32 random bytes and inject through the deployment secret store. | `<generated-secret>` |
| `TRUST_PROXY_HOPS` | Match the verified ingress path. Existing validated range is 0–10. Render and production Compose default to one hop, direct servers to zero. | `0` direct or `1` behind one trusted proxy |
| `JWT_SECRET` | Existing shared production secret also derives HMAC identity keys. Use the same value across replicas. Keep refresh credentials separate. | `<existing-secret-reference>` |
| `REDIS_TEST_BINARY` | Test-only absolute path required to run the Redis integration case. | `/usr/bin/redis-server` |

See `.env.example.docker:23–29` and `backend/.env.example:41–49,173`. A local API may omit both Redis settings. Never copy test secrets into a deployed environment. No new frontend variables, database schema migration or Cloudinary migration are required.

### Release and rollback procedure

1. Repeat the production audits, application suites and builds and address any new blocking findings. Record the last known good image digests, deployment settings and secure rollback references. Obtain explicit release approval.
2. Provision Redis first. For a standalone Render API, add the managed TLS URL and authentication through the service secret settings before releasing the backend. Verify the provider supports the ACL commands in `docker-compose.prod.yml:50`. For Compose, inject a distinct bundled password. When overriding Compose with managed Redis, supply the separate provider password inside the managed URL.
3. Lock ingress to the configured proxy chain. Set its hop count, replace untrusted forwarding headers at the edge and check upload timeouts and body limits. Rebuild from the backend lockfile with optional platform dependencies enabled. Verify `node -e "require('sharp')"` inside the target image.
4. Follow the [exact Compose startup commands](../09-devops/docker-setup.md#redis-rollout-and-rollback) using the protected production environment file. Start in staging. Check the private Redis health check and denial of unauthenticated access. Start the API, verify `GET /health/ready` returns 200 and exercise shared limits across replicas. Test loss and recovery of Redis in staging only.
5. Test guest and staff sign-in, OTP, booking holds, sandbox checkout, refund approval and payout, legacy photos and the supported upload formats using non-production accounts. Deploy the approved backend gradually. No frontend source change is needed. Monitor readiness, 429 and 503 responses, upload timeouts, memory, Redis latency and payment reconciliation before expanding traffic.
6. **Rollback** by draining traffic and restoring the previous compatible image and settings. Keep Redis private and authenticated. The old API needs a complete authenticated URL with encoded credentials. Verify readiness and cross-replica counters before restoring traffic. Rollback restores earlier application behavior, including any older upload limitations. Retain Redis and MongoDB volumes, image URLs and audit history.

## Original SH-001 through SH-005 verification before the MongoDB upgrade

The checks used a separate copy without production environment files, Node 24.24.0, local Redis and an ephemeral MongoDB 7.0.24 replica set. External storage and payment integrations used test doubles. Executable changes and lockfiles were compared against the tested checkout.

| Check | Result |
| --- | --- |
| Backend `npm test` from `backend/` | 412 passed, none failed or skipped. Redis integration enabled. The test process preloaded the existing mail configuration with loopback-only SMTP settings. |
| `npm run test:frontend` | 101 passed |
| `npm run test:deployment` | 24 passed |
| `npm run lint:backend` and `npm run lint` | No errors. One existing unused directive in `frontend/src/features/staff/reception/pages/BookingsView.jsx:199` |
| `npm run build` | Production Vite build succeeded with a non-live API origin |
| Docker Compose configuration | Default, development and production passed `config --quiet` with synthetic settings. Offline production install dry run selected Linux x64 Sharp and libvips. |
| Local mobile browser checkout | A simulated 503 preserved the receipt. Retry saved one two-night booking with pending proof and the expected total of 2,260. No horizontal overflow was observed. |
| Git and sensitive data | Diff reviewed, `git diff --check` passed, no live credentials found in additions. Synthetic login material only. |

The following backend suites verify the earlier fixes. Paths are relative to `backend/tests/`.

| Area | Regression evidence |
| --- | --- |
| Room holds, active payments and calendar pricing | `bankTransfer.integration.test.js`, `publicBooking.integration.test.js`, `guestRecordsAndHolds.integration.test.js:47–88`, `stayNights.test.js` |
| Capture retries, approval, payout and shared funds | `receptionPaymentCapture.integration.test.js`, `receptionRefunds.integration.test.js`, `sharedRefundBalance.integration.test.js` |
| Failed writes and recovery of missing obligations | `bookingCancel.integration.test.js:132–157,194–228` |
| Wallet amount and reference checks, replay and worker recovery | `walletPayments.integration.test.js`, `walletNotificationLease.integration.test.js` |
| Audit, staff recovery, sessions and live subscription revocation | `auditLogger.integration.test.js`, `passwordResetFlows.integration.test.js`, `authSecurity.integration.test.js`, `socketAccessRevocation.integration.test.js` |

Review also covered related route and tenant checks, cookie and CSRF handling, CORS, input sanitization, HTML rendering boundaries and gateway verification. No additional application finding was confirmed within these checks. This was a focused review of the reported controls and related regressions, with no exhaustive proof of tenant isolation or freedom from injection or XSS.

**Docker follow-up, 13 December 2026.** Both the default stack and a separate local production Compose project passed startup. The production test built both Linux images, used generated credentials and fresh volumes, and verified all four services were healthy. Redis rejected anonymous PING and returned PONG with authentication. The production backend loaded Sharp 0.35.6. The website and readiness endpoint both returned HTTP 200. After test cleanup the original stack remained healthy.

**Release follow-up, 13 December 2026.** The operator confirmed internal authentication and REDIS_URL on Render and authorized release after passing tests. The final Windows backend run passed 413 tests. The one skipped Redis integration test passed separately in isolated Docker with Redis 7. All 101 frontend and 24 deployment tests passed. Both builds passed and all three npm audits reported zero vulnerabilities. Verify the new revision on Render and check readiness after deployment.

**Unverified.** Managed Redis TLS and persistence, production proxy behavior, live Cloudinary delivery, mail delivery, real gateway transactions and production load remain untested.
