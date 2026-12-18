# Live updates across API instances

StayHaven uses the Socket.IO Redis adapter for hotel, staff, user and QR session broadcasts. Each API instance connects two additional clients to the same authenticated Redis service used for rate limits. One publishes events and one listens. The rate limiter retains its own connection.

## Before rolling out

1. Install the locked backend dependencies with `npm ci` in `backend` and deploy the updated frontend too.
2. Give every API instance in the same environment the same private `REDIS_URL`. Production requires a password in the URL or in `REDIS_PASSWORD`. Use `rediss://` for TLS. Keep Redis private and separate production from staging. Redis Pub/Sub channels are shared across logical database numbers.
3. Apply the Redis permissions below before starting the new API. Production Compose provisions them in `docker-compose.prod.yml`. Recreate its Redis container to refresh the generated ACL when updating from a previous release. Schedule the interruption since rate-limited requests require Redis.
4. Forward WebSocket upgrades on `/socket.io/` and allow idle connections for longer than 85 seconds. The dashboard uses WebSocket first. Load balancers must keep all HTTP polling requests for one session on the same server if polling fallback is needed. Verify affinity cookies reach the API when using a separate frontend origin.
5. Check `/health/ready` on each instance. Keep a single API instance until all running revisions have the adapter. An older revision cannot receive events from the relay.

## Redis permissions

Keep the existing rate-limit permissions and add these commands and channels for the default Socket.IO namespace.

```text
+publish +subscribe +psubscribe +unsubscribe +punsubscribe
&stayhaven:io#/#* &stayhaven:io-request#/# &stayhaven:io-response#/#*
```

Use the exact pattern for PSUBSCRIBE. Only trusted StayHaven API instances should have access to these channels. Treat the payloads as sensitive. No extra Redis key permissions or administrative commands are needed. The API checks subscriptions and publishing before accepting traffic. Without Redis, local development uses a single in-memory server.

## Verification and failure behavior

From `backend` in a disposable checkout without production settings, set `REDIS_TEST_BINARY` to the absolute path of a trusted Redis 7 executable. Install the frontend dependencies for the Socket.IO client. Run the following command.

```sh
node --test tests/socketAdapter.integration.test.js tests/socketAccessRevocation.integration.test.js tests/redisRateLimits.test.js
```

The relay test runs two HTTP servers with authenticated clients and a temporary MongoDB replica set. It uses a private loopback Redis with a generated password and the production Compose ACL. It checks both delivery directions, property isolation, single-session revocation, denied permissions and Redis loss.

In staging, connect a kitchen dashboard to one instance and place a test order through another. Confirm the order appears once and that a different hotel's kitchen receives nothing. Repeat with the instances reversed. Verify sign-out ends the matching session across servers.

If a relay connection drops, readiness returns 503 and the Redis clients try to reconnect. Local broadcasts and local disconnection continue. Redis Pub/Sub does not retain missed events. Reload the latest orders from the API after recovery. Each server also rechecks signed-in sockets against the database every minute by default. Live online-user snapshots and staff activity indicators are still local to each server. This adapter does not coordinate scheduled background jobs.
