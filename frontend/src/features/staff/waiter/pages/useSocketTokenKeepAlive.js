import { useEffect } from "react";
import { refreshSession } from "../../../../core/api/client";
import { getStaffAccessToken, tokenExpiresAt } from "../../../../core/utils/authSession";

/**
 * Keeps the live connection working across access-token expiry.
 *
 * SocketContext builds the handshake `auth` once, with the access token that existed at
 * login. The server closes the socket when that token expires ("io server disconnect",
 * which socket.io does NOT retry on its own), and every later attempt would present the
 * same expired token. The result was a dashboard that stopped receiving orders and waiter
 * calls after one token lifetime (1 hour by default).
 *
 * This hook (1) hands socket.io a function so each (re)connect reads the current token,
 * refreshing it first when it is about to expire, and (2) reconnects after a server-side
 * disconnect. Remove it once SocketContext does the same (REQ-waiter-16).
 */
const REFRESH_MARGIN_MS = 30 * 1000;

const currentToken = async () => {
  const stored = getStaffAccessToken();
  const exp = stored ? tokenExpiresAt(stored) : null;
  if (stored && exp && exp - Date.now() > REFRESH_MARGIN_MS) return stored;
  try {
    return await refreshSession("staff");
  } catch {
    return getStaffAccessToken() || stored || undefined;
  }
};

export default function useSocketTokenKeepAlive(socket) {
  useEffect(() => {
    if (!socket) return undefined;

    const base = socket.auth && typeof socket.auth === "object" ? { ...socket.auth } : {};
    socket.auth = (cb) => {
      currentToken().then((token) => cb({ ...base, token }));
    };

    let timer;
    const onDisconnect = (reason) => {
      // The server ended the session (token expiry): socket.io will not retry by itself.
      if (reason === "io server disconnect") {
        clearTimeout(timer);
        timer = setTimeout(() => socket.connect(), 500);
      }
    };
    socket.on("disconnect", onDisconnect);

    return () => {
      clearTimeout(timer);
      socket.off("disconnect", onDisconnect);
    };
  }, [socket]);
}
