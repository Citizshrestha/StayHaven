import mongoose from "mongoose";
import { PlatformSettings } from "../models/platformSettings.model.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger("MaintenanceMode");

const ALWAYS_EXEMPT_PREFIXES = [
  "/health",
  "/api/v1/csrf-token",
  // This endpoint exposes only enabled/test-mode flags, never credentials.
  // It must remain reachable so a disconnected development database cannot
  // leave the checkout UI permanently unable to select a payment method.
  "/api/v1/payments/config",
  "/api/v1/public/maintenance-status",
  "/api/v1/superadmin",
  "/api/superadmin",
  "/api/v1/staff",
  "/api/v1/reception",
  "/api/v1/profile",
  "/api/v1/webhooks",
  "/api/v1/company",
  "/api/v1/tables",
  "/api/v1/rooms",
  "/api/v1/bookings",
  "/api/v1/users",
  "/api/v1/user",
  "/api/v1/content",
  "/api/content",
];

const GUEST_BLOCKED_PREFIXES = [
  "/api/v1/public/",
  "/api/v1/guest/portal/",
  "/api/v1/auth/register",
  "/api/v1/auth/google-login",
  "/api/v1/auth/sendSignupOtp",
  "/api/v1/auth/verifySignupOtp",
  "/api/v1/auth/sendResetPasswordOtp",
  "/api/v1/auth/verifyResetPasswordOtp",
  "/api/v1/auth/resetPassword",
];

const hasAuthToken = (req) => {
  return !!(
    (req.headers.authorization && req.headers.authorization.startsWith("Bearer ")) ||
    req.cookies?.accessToken
  );
};

const isPublicHotelBrowse = (req) => {
  if (req.method !== "GET") return false;
  const path = req.path;
  if (path === "/api/v1/hotels") return true;
  if (/^\/api\/v1\/hotels\/[^/]+$/.test(path) && !path.includes("/admin")) return true;
  return false;
};

const isGuestFacingRequest = (req) => {
  const path = req.path;

  if (GUEST_BLOCKED_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return true;
  }

  if (!hasAuthToken(req) && isPublicHotelBrowse(req)) {
    return true;
  }

  if (!hasAuthToken(req) && path.startsWith("/api/v1/feedback")) {
    return true;
  }

  return false;
};

const isAlwaysExempt = (path) =>
  ALWAYS_EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix));

const buildMaintenanceResponse = (res, settings) =>
  res.status(503).json({
    success: false,
    message:
      settings.maintenanceMessage ||
      "System is under maintenance. Please try again later.",
    maintenanceMode: true,
    scheduledEnd: settings.maintenanceScheduledEnd || null,
  });

export const getMaintenanceStatus = async (req, res) => {
  try {
    const settings = mongoose.connection.readyState === 1 ? await PlatformSettings.findById("singleton").lean() : null;

    res.json({
      success: true,
      data: {
        maintenanceMode: settings?.maintenanceMode === true,
        maintenanceMessage:
          settings?.maintenanceMessage ||
          "Under maintenance. We'll be back soon!",
        scheduledEnd: settings?.maintenanceScheduledEnd || null,
      },
    });
  } catch {
    res.status(500).json({
      success: false,
      message: "Failed to fetch maintenance status",
    });
  }
};

export const checkMaintenanceMode = async (req, res, next) => {
  try {
    if (isAlwaysExempt(req.path) || mongoose.connection.readyState !== 1) {
      return next();
    }

    const settings = mongoose.connection.readyState === 1 ? await PlatformSettings.findById("singleton").lean() : null;

    if (!settings?.maintenanceMode) {
      return next();
    }

    if (!isGuestFacingRequest(req)) {
      return next();
    }

    return buildMaintenanceResponse(res, settings);
  } catch (error) {
    // Fail open (a settings read error must not take the site down), but log it
    // so a broken maintenance check is visible instead of silently ignored.
    logger.error("Maintenance mode check failed", { error: error.message });
    next();
  }
};
