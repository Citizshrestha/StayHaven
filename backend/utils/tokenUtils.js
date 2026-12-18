import jwt from "jsonwebtoken";
import crypto from "crypto";

export const getAccessTokenSecret = () =>
  process.env.JWT_ACCESS_SECRET || process.env.JWT_SECRET;

export const getRefreshTokenSecret = () =>
  process.env.JWT_REFRESH_SECRET ||
  process.env.JWT_ACCESS_SECRET ||
  process.env.JWT_SECRET;

const ensureSecret = (secret, label) => {
  if (!secret) {
    throw new Error(`${label} is not configured`);
  }
  return secret;
};

// Default persistent session window (24 hours so users stay signed in across
// browser close and laptop restart without hourly re-authentication).
export const DEFAULT_ACCESS_TOKEN_TTL = "24h";

export const resolveAccessTokenExpire = () => {
  const explicit = String(process.env.JWT_SESSION_EXPIRE || "").trim();
  if (explicit) return explicit;
  const legacy = String(process.env.JWT_EXPIRE || "").trim();
  // Existing .env / Render deployments shipped with JWT_EXPIRE=1h; upgrade that
  // legacy 1-hour default to 24h while still honoring longer custom lifetimes.
  if (!legacy || /^(1h|60m|3600s?)$/i.test(legacy)) return DEFAULT_ACCESS_TOKEN_TTL;
  return legacy;
};

// M-3: tokens carry a `type` claim so a stolen/leaked refresh token can't be
// replayed as an access token (protect()/refreshAccessToken() both check it).
export const generateAccessToken = (id, mfa = false) => {
  const secret = ensureSecret(
    getAccessTokenSecret(),
    "JWT_ACCESS_SECRET/JWT_SECRET"
  );

  return jwt.sign({ id, type: "access", ...(mfa === true && { mfa: true }) }, secret, {
    expiresIn: resolveAccessTokenExpire(),
  });
};

export const generateRefreshToken = (id, mfa = false) => {
  const secret = ensureSecret(
    getRefreshTokenSecret(),
    "JWT_REFRESH_SECRET/JWT_ACCESS_SECRET/JWT_SECRET"
  );

  return jwt.sign({ id, type: "refresh", jti: crypto.randomUUID(), ...(mfa === true && { mfa: true }) }, secret, {
    expiresIn: "7d", // 7 days for refresh token
  });
};

// Generate JWT (legacy function for compatibility)
export const generateToken = (id) => {
  const secret = ensureSecret(
    getAccessTokenSecret(),
    "JWT_ACCESS_SECRET/JWT_SECRET"
  );

  return jwt.sign({ id, type: "access" }, secret, {
    expiresIn: process.env.JWT_EXPIRE || "30d",
  });
};

// Generate cryptographically secure 6-digit OTP
export const generateOTP = () => {
  // crypto.randomInt returns integer in [min, max), so use 100000..1000000
  return crypto.randomInt(100000, 1000000).toString();
};

// Alias for backward compatibility where a verification code generator was used
export const generateVerificationCode = generateOTP;


export const generateSecureToken = () => {
  // 32 bytes = 256 bits of randomness 
  // toString('hex') converts to readable string (64 characters)
  return crypto.randomBytes(32).toString("hex");
};


// Hash a token for storage
export const hashToken = (token) => {
  return crypto.createHash("sha256").update(token).digest("hex");
};
