# Rate limiting and availability

The API applies `apiLimiter` under `/api/` before parsing request bodies. Route-specific limits run in addition. See [rateLimiter.js](../../backend/middleware/rateLimiter.js) for all windows and [Redis configuration](../09-devops/environment-variables-reference.md#redis-and-proxies) for connection settings.

| Operation | Production counter |
| --- | --- |
| API traffic | 5,000 requests per 15 minutes per IP bucket |
| Login and onboarding | 20 unsuccessful requests per 15 minutes per IP, plus six per minute per available identity |
| Signup code delivery | Five per hour per IP and five per minute per identity |
| Registration and signup verification | Ten per hour per IP and six per minute per identity |
| Password recovery request | Five per 15 minutes per IP and five per minute per identity |
| Password reset verification and completion | 20 per 15 minutes per IP and six per minute per identity |
| Protected payments using paymentLimiter | Ten per hour per signed-in user |
| Wallet status and verification routes | 60 per minute per user. Proof submissions also have a 20-per-hour cap. |

Email keys are trimmed, lowercased and hashed with HMAC using the shared JWT secret. Older recovery flows use a user ID. Invite, staff reset and Google flows hash the submitted token or credential when identity is unavailable before verification. A credential key identifies that credential only. A fresh Google token still faces the network limit. Successful authentication credits the counters. Fixed windows expire without extending on each denial. Existing account lockouts and OTP attempt limits still apply.

All replicas need the same Redis database and key derivation secret. Local development and tests can omit Redis. Production rejects missing credentials and checks script and counter permissions at startup. The shared store uses atomic Redis scripts. A failed store operation returns HTTP 503. Clients receiving 429 should respect Retry-After. After an ambiguous payment result, check the saved payment reference before retrying.

Use a dedicated Redis database or service with persistence and enough memory to avoid evicting active counters. Watch Redis errors, latency, readiness failures and rates of 429 and 503 responses. API restarts preserve remote counters. Losing the Redis dataset or rotating the identity hash secret can reset counters. Plan rotations accordingly.

Only use a positive `TRUST_PROXY_HOPS` when the API is reachable exclusively through exactly that many trusted hops. The public edge must replace untrusted forwarding headers and each subsequent proxy must append the real peer address. Restrict direct API ingress. The IP helper groups IPv6 addresses by subnet. Enforce bandwidth, connection and body limits at the public edge as well.

To repeat the Redis integration check, set `REDIS_TEST_BINARY` to the absolute path of a trusted Redis 7 executable. Run `node --test tests/redisRateLimits.test.js` from the backend directory in a disposable checkout without production settings. It starts a private loopback process on an ephemeral port and derives the ACL from the production Compose file.
