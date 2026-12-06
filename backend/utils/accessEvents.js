import { EventEmitter } from "node:events";

// Tells the live socket layer when someone's access changes, without the
// models or auth helpers importing the socket server (that would be circular).
//   "session-revoked"      (token)   one signed-out access token
//   "user-access-changed"  (userIds) anything that can change what a user may see

export const accessEvents = new EventEmitter();
accessEvents.setMaxListeners(20);

/** User fields that decide whether, and where, an account may receive live events. */
export const ACCESS_FIELDS = [
  "isActive", "isDeleted", "accountStatus", "assignedProperties", "role",
  "companyRole", "company", "passwordChangedAt", "staffRemovedAt",
];

export const announceSessionRevoked = (token) => {
  if (token) accessEvents.emit("session-revoked", token);
};

export const announceAccessChange = (userIds) => {
  const ids = [...new Set((userIds || []).filter(Boolean).map(String))];
  if (ids.length) accessEvents.emit("user-access-changed", ids);
};

/** Whether a Mongo update document touches any access field. */
export const updateTouchesAccess = (update) => {
  if (!update || typeof update !== "object") return false;
  const keys = new Set();
  const add = (k) => keys.add(String(k).split(".")[0]);
  for (const [key, value] of Object.entries(update)) {
    if (key.startsWith("$")) {
      if (value && typeof value === "object") Object.keys(value).forEach(add);
    } else add(key);
  }
  return ACCESS_FIELDS.some((f) => keys.has(f));
};
