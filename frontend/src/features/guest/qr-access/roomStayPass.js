// The stay pass this phone earned for a room QR (see backend
// services/roomStayPass.js). Kept per room token until it expires; the server
// still checks it on every call, so a pass left over from a past stay is
// simply refused and cleared.

const keyFor = (token) => `stayhaven_room_pass_${token}`;

export const readStayPass = (token) => {
  try {
    const raw = localStorage.getItem(keyFor(token));
    if (!raw) return null;
    const { stayPass, expiresAt } = JSON.parse(raw);
    if (typeof stayPass !== 'string' || !stayPass || Date.parse(expiresAt) <= Date.now()) {
      localStorage.removeItem(keyFor(token));
      return null;
    }
    return stayPass;
  } catch {
    return null;
  }
};

export const saveStayPass = (token, { stayPass, expiresAt }) => {
  if (!stayPass) return;
  try {
    localStorage.setItem(keyFor(token), JSON.stringify({ stayPass, expiresAt }));
  } catch {
    // Storage unavailable (private mode): the pass lives for this page only.
  }
};

export const clearStayPass = (token) => {
  try {
    localStorage.removeItem(keyFor(token));
  } catch {
    // ignore
  }
};

/** True when the server refused a room action because the stay isn't confirmed. */
export const isStayRefusal = (err) => err?.code === 'STAY_VERIFICATION_REQUIRED';
