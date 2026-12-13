# StayHaven security overview

Reviewed 13 December 2026. Start with the [current controls and open risks](security-known-risks.md) and the [SH-001 through SH-005 verification report](stayhaven-security-remediation.md). The examples in the topic guides are illustrative. Use the linked implementation for current settings.

## Security architecture

The React client calls the Express API over an HTTPS origin configured by the deployment owner. The API uses MongoDB for persistent records and authenticated Redis for shared production request counters. Socket.IO delivers scoped events. Cloudinary stores media. Payment receipts use authenticated delivery or a database fallback.

The reverse proxy terminates TLS and must enforce request limits and forwarding-header policy. Keep the API reachable only through the configured proxy path. Production Compose places Redis on a private network shared with the backend. [Deployment settings](../09-devops/environment-variables-reference.md#redis-and-proxies) describe the standalone and Compose configurations.

## Security layers

- **Sign-in.** Guest and staff accounts use bcrypt checks and temporary lockouts. The [password validator](../../backend/utils/passwordValidation.js) checks length from 8 to 128 characters, character classes and common weak patterns. Account recovery has separate request and verification limits.
- **Sessions.** The browser keeps access tokens in memory. Refresh cookies are HttpOnly and scoped separately for guest and staff sessions. The [token helpers](../../backend/utils/tokenUtils.js) default to a 24-hour access lifetime with configuration overrides and issue seven-day refresh tokens. Token types are checked separately. Refresh and cookie logout check a CSRF token. Revoking staff access also ends active hotel subscriptions.
- **Authorization.** [Authentication and role middleware](../../backend/middleware/authMiddleware.js) restrict route access. Controllers must also check the specific company, hotel or account before returning a record or changing it. Check both successful and denied paths when adding a new endpoint.
- **Request handling.** [Express setup](../../backend/server.js) configures Helmet, CORS, rate limits and input handling. CORS controls which browser origins can read responses. It does not grant a caller access to data. Restrict query fields and operators and apply output encoding appropriate to each rendering context.
- **Audit records.** [Audit handling](../../backend/middleware/auditLogger.js) includes transactional writes for sensitive changes and retry handling for other events. Verify alert delivery and investigate failures to persist an event.

## Threat model

| Risk | Control to verify | Residual exposure |
| --- | --- | --- |
| Repeated sign-in or recovery attempts | Shared IP and identity limits, OTP limits and temporary lockout | Busy shared networks, incorrect proxy counts or lost Redis state |
| Cross-hotel access | Role checks, resource ownership and socket membership | New handlers need explicit tenant tests |
| Duplicate payments or refunds | Server-side pricing, payment references, idempotency and a shared refundable balance | Provider delays and ambiguous payment responses require reconciliation |
| Large or malformed uploads | Multipart budgets, bounded concurrency, signatures, dimension checks and decoding | Decoder and provider memory also count toward the container limit |
| Public image identifiers | New opaque profile paths and hotel-scoped asset operations | Legacy links, caches and image content may contain personal information |
| Dependency defects | Locked installs, full and production-only audits | New advisories can appear after the last clean audit. Repeat both audit modes before release |

## Security features

[Rate limiting and availability](rate-limiting-and-ddos.md) lists the current quotas. Production refuses to start without a working authenticated Redis store. API requests fail with 503 during counter outages. Quota exhaustion returns 429. Development and isolated tests may use process-local counters.

[Upload limits and legacy media](security-known-risks.md#upload-limits-and-legacy-media) describes accepted images and the optional migration procedure. Keep the old URLs until a separately approved migration has verified every reference.

## Compliance

StayHaven supports wallet and bank-transfer payments. Review actual provider contracts, data flows, receipt access and retention with the service owner. Application tests do not establish regulatory compliance. Confirm platform encryption, backup access, logging, deletion and incident procedures for each deployment.

## Security checklist

- [ ] Resolve blocking advisories and test the release image with its native dependencies.
- [ ] Confirm TLS, allowed origins, proxy hops and the authenticated Redis ACL.
- [ ] Verify readiness, failure and recovery using a staging service.
- [ ] Exercise guest and staff sessions, recovery, hotel isolation, socket revocation and audit delivery.
- [ ] Recheck booking holds, payment retries, refunds, private evidence and legacy media with test accounts.
- [ ] Review the [production checklist](../09-devops/production-deployment-checklist.md) and [rollback instructions](../09-devops/docker-setup.md#redis-rollout-and-rollback) before routing traffic.
