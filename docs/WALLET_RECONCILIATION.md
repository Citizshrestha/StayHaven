# Wallet reconciliation and recovery

This guide covers Khalti and eSewa verification on the StayHaven backend. No new queue service, dependency, payment initiation or refund API is involved. MongoDB must support transactions. Keep authenticated Redis for the existing HTTP rate limits.

## Verified starting point

The following references use revision `48cf0ec` under `backend/`. Severity describes risk in the code. There was no production incident data in this review.

| Severity | Location | Finding and impact |
| --- | --- | --- |
| High | `services/walletReconciliation.js:50–72,221–243` | One loop awaited up to 20 lookups across both gateways every 60 seconds. A running tick skipped the next one. Twenty eight-second timeouts alone could occupy 160 seconds. Customers could wait for confirmation and the same run delayed notices, expiry, billing, reminders and room release. |
| High | `services/walletReconciliation.js:53–65`, `services/walletPaymentService.js:412–459,624–645` | An atomic claim moved the due time five minutes ahead without an owner. A delayed worker could still act after takeover. Transactions, terminal-state checks and unique indexes already protected against double credit. No duplicate capture was demonstrated. |
| High | `services/walletPaymentService.js:128–141,418–427,449,461–465` | An expired checkout with a lost initiation reply or repeated eSewa NOT_FOUND could release the active payment. A mismatched success entered review without a pending notice. This could invite another checkout or leave staff unaware. |
| Medium | `services/paymentGatewayService.js:186–219`, `services/walletPaymentService.js:445–447` | An eight-second timeout already covered the body. HTTP 429 lacked a shared cooldown. Inconclusive results retried linearly and errors inherited the five-minute claim. |
| Medium | `server.js:516–532,593–600`, `models/walletPaymentAttempt.schema.js:45–52` | Shutdown stopped future ticks without draining the run. The queue index supported the original global due sort, with no gateway prefix or oldest-created lookup. |

The old worker **already** escalated errors and inconclusive responses after 48 hours, queued notifications and preserved the active target. It attempted one final lookup before escalation. Reconciliation delay affects confirmation and staff follow-up. It does not establish that a provider charged the customer twice or that a booking was lost.

## Processing and safety

1. `services/walletReconciliation.js` schedules one non-overlapping run per gateway every two seconds, up to 50 claims each. Workers claim one item at a time, oldest `nextCheckAt` first with `_id` as tie-breaker. A waiting adapter consumes only its own capacity. Notifications run separately every two seconds in groups of 20. Each of the other jobs keeps its minute cadence and its own overlap guard.
2. `services/walletVerification.js` atomically sets a random `verificationClaimId` and a 60-second expiry in `nextCheckAt`. No extra scan or lease index is needed. A callback may expedite a scheduled retry but cannot take an unexpired claim. A crashed process leaves a durable attempt. The next owner replaces the token after expiry. Clocks on backend hosts must be synchronized.
3. The two provider documents in `walletoperations` use atomic MongoDB updates with server time to bound concurrent requests and starts in a rolling second across all replicas, including callback lookups. Slots expire after a crash. Only server-side lookups use this budget. Checkout initiation keeps its own controls. The lookup deadline covers fetch and JSON parsing. An explicit Retry-After on 429 or 5xx pauses the provider, capped at 48 hours. A 429 without a usable header pauses for one minute. Unavailable capacity defers work without counting a provider attempt.
4. `services/walletPaymentService.js` uses the persisted environment, original account, reference and integer paisa. Legacy StayHaven collections keep their original merchant credentials. Check the hotel's account identity, eSewa product code, NPR currency and echoed order identity where present. The server checks the signed eSewa return and independently verifies status. A browser status, redirect or amount cannot authorize fulfillment.
5. MongoDB checks the current token and expiry inside settlement. A transaction writing the same attempt conflicts with a takeover and must re-read ownership on retry. Retry, duplicate-reference review and escalation writes also check ownership. Unique indexes enforce the user checkout key, active target, provider references and one ledger entry per payment attempt. A repeated provider transaction goes to review. No automatic refund is issued.
6. For a valid late booking payment the existing room assignment logic rechecks inventory and can allocate another suitable free room. A cancelled booking, unavailable inventory or changed amount owed goes to review with a disputed entry where appropriate. A mismatched provider identity never authorizes a credit. Staff must reconcile the original merchant record before collecting or returning money.
7. An explicit eSewa `AMBIGUOUS` response goes directly to review so retrying checkout cannot issue a replacement form. Pending results and transport failures use randomized exponential retry intervals starting at 60–120 seconds with a 15-minute ceiling, subject to provider cooldown. Timeouts and NOT_FOUND remain unresolved. A checkout that never started can expire. An initiation with an unknown outcome remains protected. At 48 hours, an inconclusive final attempt enters review, including the related pending membership. Review retains any active target and stops automatic settlement. Later success requires merchant investigation. Do not reset a reviewed attempt or create a second capture to clear the alert.
8. The existing two-minute notification lease and per-channel delivery records remain independent of the financial transaction. Delivery is at least once. A crash between delivery and recording may repeat a notice. SIGTERM and SIGINT stop new claims and wait for active jobs before closing MongoDB. The server has a 20-second forced-exit deadline. Interrupted work remains recoverable by lease expiry.

## Settings and monitoring

No new setting is mandatory. Use the same values on every Render instance. Start below the actual merchant quotas and allow capacity for any other applications using the same accounts. The defaults are engineering choices, not provider guarantees.

| Optional variable | Default | Meaning |
| --- | ---: | --- |
| `WALLET_KHALTI_CONCURRENCY`, `WALLET_ESEWA_CONCURRENCY` | 2 each | Shared in-flight lookups per provider, range 1–10 |
| `WALLET_KHALTI_RPS`, `WALLET_ESEWA_RPS` | 10 each | Shared starts per rolling second, range 1–100 |
| `WALLET_WARN_PENDING`, `WALLET_WARN_BACKLOG` | 500, 100 | All initiated or pending attempts, then currently due attempts |
| `WALLET_WARN_AGE_SECONDS`, `WALLET_WARN_REVIEW` | 3600, 1 | Age since creation of the oldest pending attempt and count in review |
| `WALLET_WARN_FAILURES`, `WALLET_WARN_LATENCY_MS` | 5, 3000 | Failed adapter calls and average latency between monitor samples |
| `WALLET_WARN_STALE_SECONDS` | 300 | Maximum age of a completed worker run |
| `WALLET_ALERT_MINUTES` | 30 | Shared notification cooldown, range 1–1440 |

Invalid or out-of-range settings fall back to defaults. Configure positive integers. Keep the project's existing MongoDB, Redis, callback origins, environment selectors, credential encryption key and merchant secrets unchanged.

Use the authenticated superadmin-only `GET /api/v1/superadmin/wallet/health` endpoint. It returns uncached aggregate counts, cumulative lookup attempts and failures, mean and last latency, last lookup, cooldown and last completed run per provider. A completed run can include safely deferred payments. Compare failures and backlog when checking provider recovery. Counts are sampled independently. A worker heartbeat is shared across replicas and cannot identify a single dead instance.

Once per minute the monitor checks thresholds and shared cooldowns. It sends a combined warning through existing superadmin notifications and writes a sanitized warning. The first sample establishes a baseline for cumulative counters. Review notices go to the relevant desk or membership administrators. Keep external service uptime monitoring for cases where the application or database is fully offline.

## Render rollout after approval

1. Record the previous backend revision, settings and index list. Verify backups, transaction-capable MongoDB, database time synchronization, access to the exact historical merchant keys, authenticated Redis and active superadmin recipients. Rehearse on a disposable replica set. Do not change merchant credentials as part of the rollout.
2. The new attempt field is optional. No destructive migration or data rewrite is required. Existing `nextCheckAt` leases expire naturally. Audit historical initiated or pending documents missing a valid due date separately. Do not reopen terminal records. The application calls `ensureWalletIndexes()` before worker claims. Prebuild the two additive indexes under normal change control on a large collection and verify names before rollout.

   ```js
   db.walletpaymentattempts.createIndex({ gateway: 1, status: 1, nextCheckAt: 1, _id: 1 })
   db.walletpaymentattempts.createIndex({ status: 1, createdAt: 1 })
   db.walletpaymentattempts.getIndexes()
   db.paymenttransactions.getIndexes()
   ```

   Preserve `status_1_nextCheckAt_1` for global backlog counts and rollback. Keep target, notification, provider and ledger unique indexes. The new `walletoperations` collection needs normal read, update and insert rights and its standard unique `_id` index. It contains no payment payloads.
3. In Render set the optional variables on the backend service, keep the existing start command and replace old instances in a controlled window. Drain old workers first. Mixed versions cannot share the new token and lookup budget correctly. No Vercel deployment or separate worker service is required.
4. Check `/health/ready`, both worker timestamps and decreasing due counts. Verify pauses, failed calls and desk notices with mocked providers in staging. Confirm actual quotas and sandbox behavior before opening live traffic. Watch database write latency, transaction conflicts and the notification backlog under representative traffic.

## Rollback after approval

Stop new worker runs, drain all new instances, wait for active claims to expire and restore the previous backend revision and settings. Check outstanding reviews with the original merchant before resuming checkout, especially for lost initiation responses. Earlier software lacks the new safeguards. Keep the additive fields, operational counters and indexes for the initial rollback. If an index must be removed, first confirm the old version is running everywhere and the index was newly added by this change. Only the two optional indexes below may be removed.

```js
db.walletpaymentattempts.dropIndex("gateway_1_status_1_nextCheckAt_1__id_1")
db.walletpaymentattempts.dropIndex("status_1_createdAt_1")
```

Never clear attempts, notification leases, ledger entries or uniqueness constraints as a rollback step. Recheck readiness and investigate any remaining aged attempts.

## Controlled measurements

The manual runner `node backend/tests/walletLoad.bench.js` uses MongoDB 7.0.24 on a disposable single-node replica set and intercepts every fetch. For the baseline use the runner and its `helpers/walletLoad.js` on revision `48cf0ec`. Both runs seeded 1,000 pending synthetic orders split evenly between providers and processed 50 consecutive batches of 20. Each successful mock waited 100 ms. Measurements include database work and the same notification, membership and hold sweeps. No timer idle time, live provider, Redis traffic or external mail was measured. The comparison used the worker implementation before final monitoring and error-path refinements.

| Measurement | Original | Concurrent |
| --- | ---: | ---: |
| Active processing rate per minute | 179.77 | 406.71 |
| Time to clear 1,000 payments | 333.77 s | 147.52 s |
| Mean mock lookup wait | 107.70 ms | 107.05 ms |
| p95 mock lookup wait | 115.88 ms | 115.71 ms |
| Peak outbound calls | 1 | 4 |
| Credits / duplicates | 1,000 / 0 | 1,000 / 0 |
| Failed / unresolved including reviews | 0 / 0 | 0 / 0 |

The original timer allowed at most 20 checks per minute per process even with fast responses. The active rates above deliberately exclude scheduler sleeps. The mock timer measures the provider portion only. Host load varied and each revision was measured once. These results do not establish production capacity.

On 1,000 pending records, MongoDB execution statistics for the original global selection and new eSewa selection each showed one key and one document examined for the first result, with no collection scan or blocking sort. The original used `status_1_nextCheckAt_1` and the new query used `gateway_1_status_1_nextCheckAt_1__id_1`. The extra creation-time index supports the oldest pending age across both gateways. Recheck plans with the production distribution before increasing limits.

Regression coverage lives in `backend/tests/walletReconciliation.integration.test.js`, `walletPayments.integration.test.js`, `walletNotificationLease.integration.test.js`, `hotelDirectPayments.integration.test.js`, `membership.integration.test.js` and `paymentGateway.test.js`. Use a checkout isolated from live environment files. The dedicated 1,000-order benchmark asserts that every order receives exactly one credit.

## Local verification on 13 December 2026

| Check | Observed result |
| --- | --- |
| Deployment and frontend suites | 24 and 101 passed, respectively |
| All backend test files | 431 passed, zero failed, zero skipped in 420.1 seconds |
| Authenticated Redis 7.4.11 | Both focused tests passed. The full run also verified ACL restrictions, shared counters, proxy identity, application restart and unavailable-store behavior. |
| Crash and concurrency | A child process exited during a mocked lookup. A new process settled it once after simulated lease expiry. Competing worker loops on one database settled 100 simultaneously due payments once each. |
| Plans and access control | Both queue selections and the oldest-age query used indexes. Anonymous, guest and hotel-admin access was denied. Superadmin access succeeded. |
| Lint | Backend clean. Frontend passed with an existing unused-disable warning at `BookingsView.jsx:199`. |
| Production build | Passed with the Render HTTPS origin in `vercel.json` and Vercel CSP validation enabled. |
| Dependency audits | Root, backend and frontend reported zero vulnerabilities. |

After the full run, final review added an explicit eSewa `AMBIGUOUS` safeguard and a regression test for replacement checkout. All 114 tests in the affected payment, membership and hotel checkout suites passed with zero skips after that change. Backend lint also passed.

The final rerun passed all 556 tests with zero failures or skips. Run the deployment and frontend suites from the repository root. For the backend, use `node --test --test-concurrency=3 backend/tests/*.test.js` with isolated JWT and mail settings. Set `REDIS_TEST_BINARY` to the absolute path of a trusted Redis 7 executable that remains available throughout the suite. The test starts a disposable loopback server on an ephemeral port, derives its ACL from the production Compose file, generates a fresh password, and removes its temporary credentials on shutdown. Without the executable setting, Node skips that integration case.

The initial `npm test` run loaded local mail configuration in the backend working directory. It was stopped after mail fixture failures. The legacy desk notification regression found in that run was fixed. The default production build rejected the local HTTP API origin. The successful build used temporary environment overrides for the configured Render origin, API path and socket origin, leaving local environment files unchanged.

Neither live vendor quotas nor a real multi-host Render deployment were exercised. Gateway limits are shared per provider, so a merchant-specific Retry-After can temporarily pause other merchants on that provider. The aggregate health endpoint cannot detect every replica failure. Validate failover, real network behavior, and alert delivery in a staging environment before rollout.
