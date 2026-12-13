# Security controls and remaining risks

Reviewed against the SH-001 through SH-005 changes based on `cae1ff8`. The deployment checks below apply to each installation. The [production checklist](../09-devops/production-deployment-checklist.md) covers release gates.

## Current controls

| Area | Enforcement | Evidence |
| --- | --- | --- |
| Authentication | Guest and staff sign-in use bcrypt password checks, failed-attempt tracking and temporary lockouts. Password creation and reset use the password validator. Recovery codes and reset links have separate request and verification limits. | `backend/controllers/authController.js`, `staffController.js`, `backend/models/user.schema.js`, `backend/utils/passwordValidation.js` |
| Sessions | Browser access tokens live in memory. Separate HttpOnly guest and staff refresh cookies use Secure and SameSite=None in production. Refresh and cookie logout check the CSRF token. | `frontend/src/core/utils/authSession.js`, `backend/utils/cookies.js`, `backend/middleware/csrf.js` |
| Authorization | Protected routes check authentication and roles. Hotel and account operations also need resource-level checks. Server code fixes the role policy. The legacy role editor rejects writes. | `backend/middleware/authMiddleware.js`, `backend/controllers/systemConfig.controller.js`, `backend/tests/routePolicy.test.js` |
| HTTP and audit | Express uses Helmet and CORS. Critical settings changes write audit events transactionally. Other audited actions can queue a failed write for replay. Operators must investigate alerts when both writes fail. | `backend/server.js`, `backend/middleware/auditLogger.js`, [operator checklist](../handover/go-live-checklist.md) |
| Redis and throttling | Production requires an authenticated shared store before the API listens. The bundled instance disables the default user, restricts keys to `rl:*`, and shares a private network only with the backend. | [Rate limiting](rate-limiting-and-ddos.md), `backend/tests/redisRateLimits.test.js`, `tests/dockerConfig.test.mjs` |
| Uploads | Multipart routes check login and applicable roles. The service bounds memory, files, fields, processing time and decoded dimensions. Hotel access is checked before cloud writes. Payment screenshots use authenticated cloud delivery or a database fallback. | `backend/middleware/upload.js`, `backend/services/paymentProof.js`, `backend/tests/imageUpload.test.js` |

## Upload limits and legacy media

The default file ceiling is 5 MiB. Hotel logos allow 2 MiB, payment QR codes 600 KiB and galleries up to ten 5 MiB photos. Each request allows 24 text fields of 16 KiB each and 512 KiB of overhead beyond the combined file budget. A worker admits up to four uploads reserving at most 64 MiB of request budgets. This budget excludes decoder, network and runtime memory. Body receipt has a 25-second deadline. Rate limits allow 20 multipart requests per user per minute plus route-specific limits.

Only still JPEG, PNG and WebP images with matching media types, signatures and decodable data pass. The maximum is 32 million pixels and 10,000 pixels per side. Large images may need resizing before upload. The gallery skips invalid entries in a mixed batch. A single invalid file fails its request.

New profile uploads use `StayHaven/profiles/<random UUID>`. Profile edits leave stored URLs intact. Public media remains visible to anyone with its URL. Removing names from new paths does not erase names in earlier links, caches, user-supplied external URLs or image contents.

For an optional legacy migration, first generate a private, read-only inventory of asset ownership and all referencing records. Have an operator approve the mapping and a small trial. Copy each owned image to a fresh opaque ID, verify delivery, and update references only if the saved URL still matches. Retain the original and a rollback mapping until all references are verified. Get separate approval before deleting any originals or invalidating caches.

## Risk decisions

| Status | Scope and action |
| --- | --- |
| Resolved in code | SH-001 and SH-002 cover bundled Redis authentication and production store enforcement. SH-003 and SH-004 cover multipart limits, image validation and new profile paths. SH-005 replaces outdated control descriptions. Verify deployment behavior on the target platform. |
| Partially resolved | Shared limits reduce abuse. A busy shared network can still hit IP quotas. The proxy must enforce a consistent path. A Redis outage temporarily denies API traffic. Test provider retries and recovery in staging. |
| Unresolved | Assess historical public image paths, MFA requirements, actual TLS termination, database encryption and alert delivery with the deployment owner. Confirm platform settings before release. |
| Accepted risk | None recorded. Acceptance requires a named owner, scope, review date and explicit approval. |

Recheck authentication, tenant isolation, payments, uploads and audit behavior on every release. Keep production credentials, receipts and identifiable URLs out of test fixtures, public logs and issue reports.
