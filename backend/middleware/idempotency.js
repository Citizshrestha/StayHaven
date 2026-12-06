/**
 * Idempotency Key Middleware
 *
 * Prevents duplicate mutations (double-click check-in, network retry, etc.)
 * Client sends `X-Idempotency-Key: <unique-uuid>` header.
 * Server caches the result for that key and replays it if the same key
 * is received again within the TTL window.
 *
 * In-memory store with TTL sweep. For multi-instance deployments,
 * swap the Map for Redis.
 */

const DEFAULT_TTL_MS = 5 * 60 * 1000; // 5 minutes
const SWEEP_INTERVAL_MS = 60 * 1000;  // sweep every minute
const MAX_ENTRIES = 5000;
const MAX_KEY_LENGTH = 128;

class IdempotencyStore {
  constructor(ttl = DEFAULT_TTL_MS, maxEntries = MAX_ENTRIES) {
    this.ttl = ttl;
    this.maxEntries = maxEntries;
    /** @type {Map<string, { status: string, response: object|null, statusCode: number, expiresAt: number }>} */
    this.cache = new Map();

    // Periodic sweep of expired entries
    this._sweepTimer = setInterval(() => this._sweep(), SWEEP_INTERVAL_MS);
    if (this._sweepTimer.unref) this._sweepTimer.unref(); // don't hold process open
  }

  _ensureCapacity() {
    if (this.cache.size < this.maxEntries) return;
    this._sweep();
    if (this.cache.size >= this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) this.cache.delete(oldestKey);
    }
  }

  has(key) {
    const entry = this.cache.get(key);
    if (!entry) return false;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return false;
    }
    return true;
  }

  get(key) {
    return this.cache.get(key) || null;
  }

  /** Mark key as "processing" — locks it so concurrent duplicates are rejected */
  lock(key) {
    this._ensureCapacity();
    this.cache.set(key, {
      status: "processing",
      response: null,
      statusCode: 0,
      expiresAt: Date.now() + this.ttl,
    });
  }

  /** Store the completed response for replay */
  complete(key, statusCode, responseBody) {
    this._ensureCapacity();
    this.cache.set(key, {
      status: "completed",
      response: responseBody,
      statusCode,
      expiresAt: Date.now() + this.ttl,
    });
  }

  _sweep() {
    const now = Date.now();
    for (const [key, entry] of this.cache) {
      if (now > entry.expiresAt) this.cache.delete(key);
    }
  }
}

const store = new IdempotencyStore();

/** Forgets every cached key, as a restart does. For tests. */
export const resetIdempotencyCache = () => store.cache.clear();

/**
 * The request's Idempotency-Key, scoped to the signed-in user and an
 * operation name, for storing on the record it creates (so a retry is
 * recognised after a restart or on another server). Null when absent or invalid.
 */
export const operationKeyFrom = (req, operation) => {
  const raw = req?.headers?.["x-idempotency-key"] || req?.headers?.["idempotency-key"];
  if (typeof raw !== "string" || !raw.trim() || raw.length > MAX_KEY_LENGTH) return null;
  const actor = req.user?._id ? String(req.user._id) : null;
  return actor ? `${actor}:${operation}:${raw.trim()}` : null;
};

/**
 * Express middleware.
 * Apply to POST / PATCH / PUT routes that are mutation-critical.
 */
export const idempotencyGuard = (req, res, next) => {
  const rawKey = req.headers["x-idempotency-key"] || req.headers["idempotency-key"];

  // No key provided → pass through (idempotency is opt-in)
  if (!rawKey) return next();

  if (typeof rawKey !== "string" || rawKey.length > MAX_KEY_LENGTH) {
    return res.status(400).json({
      success: false,
      message: "Invalid Idempotency-Key header",
    });
  }

  // Scope key by authenticated user (or IP if unauthenticated), HTTP method, and route path
  // to prevent cross-user / cross-tenant response replay and PII leakage.
  const actorScope = req.user?._id ? String(req.user._id) : `ip:${req.ip || "anon"}`;
  const scopedKey = `${actorScope}:${req.method}:${req.originalUrl}:${rawKey}`;

  // Key already exists
  if (store.has(scopedKey)) {
    const entry = store.get(scopedKey);

    if (entry.status === "processing") {
      // Another request with this key is still in flight
      return res.status(409).json({
        success: false,
        message: "This operation is already being processed. Please wait.",
        idempotencyKey: rawKey,
      });
    }

    if (entry.status === "completed") {
      // Replay the cached response
      return res.status(entry.statusCode).json(entry.response);
    }
  }

  // First time seeing this key — lock it
  store.lock(scopedKey);

  // Monkey-patch res.json to capture the response
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    store.complete(scopedKey, res.statusCode, body);
    return originalJson(body);
  };

  next();
};

export default idempotencyGuard;
