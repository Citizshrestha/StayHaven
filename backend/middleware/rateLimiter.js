import { createHmac, randomUUID } from "node:crypto";
import { redisOptions } from "../utils/rateLimitConfig.js";
import { AppError } from "./errorHandler.js";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { createClient } from "redis";
import { RedisStore } from "rate-limit-redis";
import { createLogger } from "../utils/logger.js";

const isDev = process.env.NODE_ENV !== "production";
const logger = createLogger("RateLimiter");

// Routes register before server bootstrap. Initialize all stores before listening.
let client;
let initialized = false;
const stores = [];
const localKey = randomUUID();
const unavailable = () => new AppError("Request protection temporarily unavailable. Please retry shortly.", 503);

const redisStore = (prefix) => {
  if (isDev && !process.env.REDIS_URL) return undefined;
  const store = new RedisStore({
    prefix: `rl:${prefix}:`,
    sendCommand: async (...args) => {
      try {
        if (!client?.isReady) throw unavailable();
        return await client.sendCommand(args);
      } catch (err) {
        if (err?.message?.startsWith('NOSCRIPT ')) throw err;
        // A successful response may already have been sent by the time a credit fails.
        if (args[0] === 'DECR') {
          logger.warn('Unable to credit a completed rate-limit request');
          return;
        }
        throw unavailable();
      }
    },
  });
  return {
    prefix: store.prefix,
    init(options) { stores.push(() => store.init(options)); },
    increment: key => client?.isReady ? store.increment(key) : Promise.reject(unavailable()),
    decrement: key => store.decrement(key),
    resetKey: key => store.resetKey(key),
  };
};

export async function startRateLimits() {
  const options = redisOptions();
  if (!options) return;
  try {
    client = createClient({
      ...options, disableOfflineQueue: true, commandsQueueMaxLength: 2000,
      commandOptions: { timeout: 3000 },
      socket: { connectTimeout: 5000, reconnectStrategy: retries =>
        !initialized && retries >= 2 ? false : Math.min(5000, 250 * (retries + 1)) },
    });
    client.on('error', () => logger.error('Redis rate-limit store unavailable'));
    await client.connect();
    await Promise.all(stores.map(init => init()));
    const probe = new RedisStore({ prefix: 'rl:startup:', sendCommand: (...args) => client.sendCommand(args) });
    await probe.init({ windowMs: 5000 });
    const key = randomUUID();
    await probe.increment(key);
    await probe.increment(key);
    await probe.get(key);
    await probe.decrement(key);
    await probe.resetKey(key);
    await client.ping();
    initialized = true;
  } catch {
    stopRateLimits();
    throw new Error('Redis rate-limit startup failed. Check connectivity, authentication and ACL permissions.');
  }
}

export function stopRateLimits() {
  if (client?.isOpen) client.destroy();
  initialized = false;
  client = undefined;
}

export async function rateLimitsReady() {
  if (isDev && !process.env.REDIS_URL) return true;
  try { return client?.isReady && await client.ping() === 'PONG'; }
  catch { return false; }
}

// Independent counters bound a single identity across networks and a busy network
// across identities. Short, fixed windows do not extend on rejected requests.
function authLimits(prefix, options) {
  const ip = rateLimit({ ...options, store: redisStore(prefix) });
  const identity = (req) => {
    const body = req.body || {};
    const path = req.path.toLowerCase().replace(/\/$/, '');
    if (req.user?._id) return String(req.user._id);
    if (path.includes('onboard') || path.includes('invite') || path.includes('reset-password')) {
      return typeof body.token === 'string' ? body.token.trim() : '';
    }
    if (path.includes('google')) return typeof body.credential === 'string' ? body.credential : '';
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (path !== '/verifysignupotp' && email) return email.toLowerCase();
    return typeof body.userId === 'string' ? body.userId.trim().toLowerCase() : '';
  };
  const account = rateLimit({
    windowMs: 60_000, max: isDev ? options.max : Math.min(6, options.max),
    store: redisStore(prefix + '-account'),
    skip: req => !identity(req),
    keyGenerator: req => createHmac('sha256', process.env.JWT_SECRET || localKey)
      .update(identity(req)).digest('hex'),
    skipSuccessfulRequests: Boolean(options.skipSuccessfulRequests),
    message: { success: false, message: 'Too many attempts. Please retry in a minute.' },
    standardHeaders: true, legacyHeaders: false,
  });
  return [ip, account];
}

function userLimit(prefix, windowMs, limit) {
  return rateLimit({
    windowMs, limit, standardHeaders: true, legacyHeaders: false, store: redisStore(prefix),
    keyGenerator: req => req.user?._id ? 'user:' + req.user._id : ipKeyGenerator(req.ip || ''),
    message: { success: false, message: 'Too many requests. Please try again later.' },
  });
}
export const walletLimiter = userLimit('wallet', 60_000, 60);
export const proofLimiter = userLimit('proof', 3_600_000, 20);
export const uploadLimiter = userLimit('upload', 60_000, 20);

// Auth endpoints (login, onboard) — generous in dev, strict in prod
export const authLimiter = authLimits("auth", {
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDev ? 1000 : 20,   // dev: unlimited-ish | prod: 20 attempts per 15 min
  message: {
    success: false,
    message:
      "Too many authentication attempts. Please try again after 15 minutes.",
  },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true, // don't count successful logins against the limit
});

// Password reset — stays moderate even in dev (no real need to hammer this)
export const passwordResetLimiter = authLimits("password-reset", {
  windowMs: 15 * 60 * 1000,
  max: isDev ? 100 : 5,
  message: {
    success: false,
    message:
      "Too many password reset requests. Please try again after 15 minutes.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Checking a reset code and saving the new password. Kept apart from the
// request limiter above: sharing one counter of 5 meant send + check + save,
// plus one typo or resend, locked a person out of their own reset for 15
// minutes. Each code still allows only 5 wrong guesses (OTP attempts).
export const passwordResetVerifyLimiter = authLimits("password-reset-verify", {
  windowMs: 15 * 60 * 1000,
  max: isDev ? 200 : 20,
  message: {
    success: false,
    message: "Too many attempts. Please wait 15 minutes and try again.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// General API — high enough for dashboards with polling/auto-refresh
// For real-time order management: ~1 request/second = 900 requests/15min per user
// With 5 concurrent users = 4500 requests/15min
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDev ? 10000 : 5000, // dev: 10k | prod: 5000 requests per 15min (~5.5 req/sec)
  store: redisStore("api"),
  message: {
    success: false,
    message: "Too many requests. Please slow down and try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Strict limiter for sensitive operations (invite, register staff)
export const sensitiveOpLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDev ? 200 : 20,
  store: redisStore("sensitive-op"),
  message: {
    success: false,
    message: "Rate limit reached for this operation. Please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// OTP endpoints — prevent email bombing and brute force
export const otpLimiter = authLimits("otp", {
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDev ? 50 : 5, // 5 OTP requests per hour in production
  message: {
    success: false,
    message: "Too many OTP requests. Please try again after 1 hour.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// "Is this email registered?" (signup pre-check). It answers yes/no without
// auth, so cap it to stop bulk user enumeration (REQ-guest-1).
export const accountCheckLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDev ? 200 : 10,
  store: redisStore("account-check"),
  message: {
    success: false,
    message: "Too many requests. Please try again after 15 minutes.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Signup registration — prevent mass account creation
export const signupLimiter = authLimits("signup", {
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDev ? 100 : 10, // 10 registrations per hour
  message: {
    success: false,
    message: "Too many registration attempts. Please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Public e-mail preference form (the "stop stay e-mails" link) — keep it tight per IP
export const emailPreferencesLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDev ? 200 : 10,
  store: redisStore("email-preferences"),
  message: {
    success: false,
    message: "Too many attempts. Please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Contact us / Feedback forms — public and e-mailed to support, so a bot must not
// be able to flood the inbox or the mailbox.
export const contactFormLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDev ? 200 : 8,
  store: redisStore("contact-form"),
  message: {
    success: false,
    message: "Too many messages sent. Please wait an hour or email us directly.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Reception dashboard — generous for polling but protect against abuse
// Reception staff need frequent updates for bookings, check-ins, orders
export const receptionLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDev ? 5000 : 2000, // dev: 5000 | prod: 2000 requests per 15 min (~2.2 req/sec)
  store: redisStore("reception"),
  message: {
    success: false,
    message: "Too many reception requests. Please slow down.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Strict limiter for reception write operations (check-in, payments, etc.)
export const receptionWriteLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: isDev ? 100 : 30, // dev: 100 | prod: 30 writes per minute
  store: redisStore("reception-write"),
  message: {
    success: false,
    message: "Too many write operations. Please wait a moment.",
  },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: false, // Count all requests including successful ones
});

// Batch operations limiter — prevent abuse of bulk operations
export const batchLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDev ? 100 : 20, // dev: 100 | prod: 20 batch operations per hour
  store: redisStore("batch"),
  message: {
    success: false,
    message: "Too many batch operations. Please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Payment operations limiter - strict for security. Keyed per signed-in user
// (every payment route runs protect() first); a per-IP key made all guests on
// one hotel Wi-Fi / mobile CGNAT address share 5 attempts (REQ-public-9).
export const paymentLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDev ? 100 : 10, // dev: 100 | prod: 10 payment operations per hour per user
  keyGenerator: (req) => (req.user?._id ? `user:${req.user._id}` : ipKeyGenerator(req.ip || "")),
  store: redisStore("payment"),
  message: {
    success: false,
    message: "Too many payment attempts. Please try again after 1 hour.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Export operations limiter — protect against resource-intensive exports
export const exportLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDev ? 50 : 10, // dev: 50 | prod: 10 exports per 15 min
  store: redisStore("export"),
  message: {
    success: false,
    message: "Too many export requests. Please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Guest dashboard limiter — authenticated guest portal (read-heavy + occasional writes)
export const guestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDev ? 5000 : 3000, // dev: 5000 | prod: 3000 requests per 15 min (~3.3 req/sec)
  store: redisStore("guest"),
  message: {
    success: false,
    message: "Too many requests from your guest session. Please slow down.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Booking operations limiter — prevent booking spam
export const bookingLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDev ? 100 : 10, // dev: 100 | prod: 10 booking operations per hour per user
  store: redisStore("booking"),
  message: {
    success: false,
    message: "Too many booking requests. Please try again after 1 hour.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// General write operations limiter — for all POST/PUT/DELETE endpoints.
// Keyed per authenticated user (it always runs after protect()); the old
// per-IP key made every waiter/chef behind one hotel Wi-Fi share 100 writes/h,
// which a single busy dinner service exhausts.
export const writeOperationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDev ? 1000 : 600, // prod: 600 write operations per hour per user
  keyGenerator: (req) => (req.user?._id ? `user:${req.user._id}` : ipKeyGenerator(req.ip || "")),
  store: redisStore("write-op"),
  message: {
    success: false,
    message: "Too many write operations. Please try again later.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Guest QR order creation — anonymous guests. Keyed on the client IP plus the
// scanned table/room token. The previous key was the client-supplied
// guestSessionId alone, which a script could rotate per request to bypass
// the limit entirely. IP+token still lets several parties on shared
// restaurant Wi-Fi order independently (different tables = different keys)
// while a party can add drinks/desserts without hitting the cap.
export const guestOrderLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutes
  max: isDev ? 200 : 10, // dev: 200 | prod: 10 orders per 10 min per device-network + table
  store: redisStore("guest-order"),
  keyGenerator: (req) => {
    const token = req.body?.tableToken || req.body?.roomToken;
    const scope = typeof token === "string" ? token.slice(0, 40) : "none";
    // express-rate-limit v8: ipKeyGenerator takes the IP string (and
    // normalises IPv6 to its /56 subnet), not (req, res).
    return `${ipKeyGenerator(req.ip || "")}:${scope}`;
  },
  message: {
    success: false,
    message: "Too many orders placed. Please wait a few minutes before ordering again.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Room QR stay check: only wrong answers count (skipSuccessfulRequests), per
// phone network + room and per room across all networks, so the phone number
// or email on a booking can't be guessed.
export const roomVerifyDeviceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDev ? 50 : 5,
  store: redisStore("room-verify-device"),
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip || "")}:${String(req.params?.token || "none").slice(0, 40)}`,
  message: {
    success: false,
    message: "Too many attempts. Wait 15 minutes, sign in to StayHaven, or ask the front desk.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

export const roomVerifyRoomLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDev ? 100 : 12,
  store: redisStore("room-verify-room"),
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `room:${String(req.params?.token || "none").slice(0, 40)}`,
  message: {
    success: false,
    message: "Too many attempts for this room. Sign in to StayHaven or ask the front desk.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Anonymous room-QR service requests (housekeeping, maintenance, ...).
// Same IP + scanned-token keying as guest orders.
export const guestRequestLimiter = rateLimit({
  windowMs: 30 * 60 * 1000, // 30 minutes
  max: isDev ? 200 : 8, // prod: 8 requests per 30 min per device-network + room
  store: redisStore("guest-request"),
  keyGenerator: (req) => {
    const token = req.body?.roomToken;
    const scope = typeof token === "string" ? token.slice(0, 40) : "none";
    return `${ipKeyGenerator(req.ip || "")}:${scope}`;
  },
  message: {
    success: false,
    message: "Too many requests from this room. Please call the front desk if it's urgent.",
  },
  standardHeaders: true,
  legacyHeaders: false,
});
