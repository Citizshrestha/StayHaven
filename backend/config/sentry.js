import * as Sentry from "@sentry/node";

const types = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError",
  "MongoServerError", "MongoNetworkError", "MongooseError", "AxiosError"]);
const checkMessage = "StayHaven backend delivery check";
let enabled = false;
let checkSent = false;

export const sentryConfigured = () => enabled;

// Rebuild the event rather than attempting to enumerate sensitive field names.
// Never forward raw messages, request contents, breadcrumbs, locals or user data.
export function sanitizeEvent(event) {
  const base = {
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: "node",
    environment: process.env.NODE_ENV === "production" ? "production" : "development",
    release: /^[0-9a-f]{40}$/.test(process.env.RENDER_GIT_COMMIT) ? process.env.RENDER_GIT_COMMIT : undefined,
  };
  if (event.message === checkMessage) return { ...base, level: "info", message: checkMessage };
  const exception = event.exception?.values?.at(-1);
  if (!exception) return null;
  const frames = [];
  for (const frame of exception.stacktrace?.frames || []) {
    const file = frame.filename?.replaceAll("\\", "/");
    const match = file?.match(/\/(controllers|services|middleware|config|models|routes|utils|jobs)\/([\w.-]+\.m?js)$/);
    const filename = match ? match[1] + "/" + match[2] : file?.endsWith("/server.js") ? "server.js" : null;
    if (!filename || file.includes("/node_modules/") || !Number.isInteger(frame.lineno)) continue;
    frames.push({ filename, lineno: frame.lineno, in_app: true });
  }
  const type = types.has(exception.type) ? exception.type : "Error";
  const last = frames.at(-1);
  const value = last ? type + " in " + last.filename + ":" + last.lineno : "StayHaven backend error";
  return { ...base, level: "error", exception: { values: [{ type, value, stacktrace: { frames } }] } };
}

export function initSentry() {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn || enabled) return;
  try {
    // Express errors and process failures are captured explicitly in server.js.
    // Disable automatic request, logging, session and tracing integrations.
    const client = Sentry.init({
      dsn, defaultIntegrations: false, skipOpenTelemetrySetup: true,
      sendDefaultPii: false, maxBreadcrumbs: 0, sendClientReports: false,
      traceLifecycle: "static", tracesSampleRate: 0, tracePropagationTargets: [],
      beforeSend: sanitizeEvent, beforeSendTransaction: () => null,
    });
    enabled = Boolean(client?.getDsn());
  } catch {
    enabled = false;
  }
  if (!enabled) console.warn("Sentry initialization failed");
}

export function captureException(error) {
  if (enabled) Sentry.captureException(error);
}

export const sentryErrorHandler = () => (err, _req, res, next) => {
  const status = Number(err.statusCode || err.status || res.statusCode);
  if (!(status >= 400 && status < 500)) captureException(err);
  next(err);
};

// A temporary operator-supplied event ID avoids a public test endpoint.
// Remove SENTRY_CHECK_ID after confirming this ID in Sentry.
export function checkSentryDelivery() {
  const id = process.env.SENTRY_CHECK_ID;
  if (!enabled || checkSent || !/^[0-9a-f]{32}$/.test(id)) return;
  checkSent = true;
  Sentry.captureEvent({ event_id: id, message: checkMessage, level: "info" });
}
