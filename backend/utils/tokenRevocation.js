import crypto from "crypto";
import jwt from "jsonwebtoken";
import { RevokedToken } from "../models/revokedToken.schema.js";
import { getAccessTokenSecret } from "./tokenUtils.js";
import { announceSessionRevoked } from "./accessEvents.js";

// Access tokens last 24 hours and are stateless, so signing out has to record
// the exact token to stop it working before then.

/** sha256 of a token: how revoked tokens and live sockets are matched. */
export const tokenHashOf = (token) => crypto.createHash("sha256").update(String(token)).digest("hex");
const hashOf = tokenHashOf;

/** The access token a request carries (Bearer header first, then the cookie). */
export const accessTokenFrom = (req) => {
  const header = req.headers?.authorization;
  if (typeof header === "string" && header.startsWith("Bearer ")) return header.slice(7).trim() || null;
  return req.cookies?.accessToken || null;
};

/**
 * Ends one access token. Only a genuine, unexpired access token is recorded,
 * so nobody can fill the list with junk. Never throws: sign-out must succeed.
 */
export const revokeAccessToken = async (token) => {
  if (!token || typeof token !== "string" || token.length > 4096) return false;
  try {
    const secret = getAccessTokenSecret();
    if (!secret) return false;
    const decoded = jwt.verify(token, secret, { algorithms: ["HS256"] });
    if (decoded.type !== "access" || !Number.isFinite(decoded.exp)) return false;
    await RevokedToken.updateOne(
      { tokenHash: hashOf(token) },
      { $setOnInsert: { tokenHash: hashOf(token), expiresAt: new Date(decoded.exp * 1000) } },
      { upsert: true },
    );
    // Live sockets opened with this token are closed too (see config/socket.js).
    announceSessionRevoked(token);
    return true;
  } catch {
    return false;
  }
};

/** True when this access token was ended by signing out. */
export const isAccessTokenRevoked = async (token) => {
  if (!token) return false;
  return Boolean(await RevokedToken.exists({ tokenHash: hashOf(token) }));
};
