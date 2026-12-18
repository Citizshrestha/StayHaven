/**
 * Socket.io Configuration
 *
 * This file sets up WebSocket communication for real-time updates.
 * WebSockets allow instant bidirectional communication between server and clients.
 *
 * USE CASES:
 * 1. When kitchen marks an order as "ready", waiter dashboard instantly updates
 * 2. When a guest presses "Call Waiter", waiter gets instant notification
 * 3. New orders appear instantly without page refresh
 */

import { Server } from "socket.io";
import { authenticateSocket, authorizeSocketPacket, canJoinHotel, currentAccess } from "./socketSecurity.js";
import { accessEvents } from "../utils/accessEvents.js";
import { tokenHashOf } from "../utils/tokenRevocation.js";
import { RevokedToken } from "../models/revokedToken.schema.js";
import { createLogger } from "../utils/logger.js";

const logger = createLogger('Socket');
let io = null;

/**
 * Determine whether a socket's verified identity may join a hotel's room.
 * Fail-closed: without a verified identity, no hotel access is granted.
 * Cross-company access is denied; intra-company access is allowed.
 * @param {import('socket.io').Socket} socket
 * @param {string} hotelId
 * @returns {Promise<boolean>}
 */
// Track online users: Map<userId, { socketId, hotelId, role, fullname }>
const onlineUsers = new Map();

// Guests are shown online to the hotels where they have a current stay
// (confirmed, in house, or checked out in the last 2 days), without ever
// joining a hotel room. Map<userId, { fullname, hotels: Set<hotelId> }>
const guestPresence = new Map();
const GUEST_STAY_STATUSES = ['Confirmed', 'Checked-In', 'Checked-Out'];
async function guestStayHotels(userId) {
  const { Booking } = await import('../models/booking.schema.js');
  const ids = await Booking.distinct('hotel', {
    user: userId,
    status: { $in: GUEST_STAY_STATUSES },
    checkOut: { $gte: new Date(Date.now() - 2 * 86400000) },
  });
  return ids.map(String);
}

// Who is online for one hotel: its staff plus guests with a stay there.
const presenceForHotel = (hotelId) => [
  ...Array.from(onlineUsers.entries())
    .filter(([, userData]) => userData.hotelId === hotelId)
    .map(([userId, userData]) => ({ userId, fullname: userData.fullname, role: userData.role })),
  ...Array.from(guestPresence.entries())
    .filter(([, g]) => g.hotels.has(String(hotelId)))
    .map(([userId, g]) => ({ userId, fullname: g.fullname, role: 'guest' })),
];


// ---- Ending live access (sign-out, suspension, lost property, role change) ----
// The handshake checks access once. These keep it true for the life of the
// socket: the server that handles a change disconnects the sockets at once,
// and every server re-checks its own sockets every minute, which covers
// changes made on another instance or straight in the database.
const ACCESS_RECHECK_MS = Math.max(5000, Number(process.env.SOCKET_ACCESS_RECHECK_MS) || 60000);
let accessListeners = null;
let accessTimer = null;

// Disconnect local sockets immediately even if Redis is offline. The adapter
// relays the room name to other instances. Avoid fetchSockets(), which would
// copy full handshakes (including access tokens and cookies) across Redis.
const disconnectRoom = room => {
  const localCount = io.sockets.adapter.rooms.get(room)?.size || 0;
  io.local.in(room).disconnectSockets(true);
  io.in(room).disconnectSockets(true);
  return localCount;
};

/** Disconnects the sockets opened with one access token (a single sign-out). */
export const endSocketsForToken = async (token) => {
  if (!io || !token) return 0;
  return disconnectRoom(`session-${tokenHashOf(token)}`);
};

/** Disconnects every socket of these accounts; anyone still allowed reconnects with fresh access. */
export const endSocketsForUsers = async (userIds) => {
  if (!io) return 0;
  let ended = 0;
  for (const id of userIds || []) {
    ended += disconnectRoom(`user-${id}`);
  }
  return ended;
};

const sameAccess = (auth, now) => now && auth.role === now.role && auth.companyId === now.companyId &&
  [...auth.hotelIds].sort().join(',') === now.hotelIds.join(',') &&
  !(now.passwordChangedAt && auth.issuedAt < now.passwordChangedAt);

/**
 * Re-checks this server's signed-in sockets against the database: a revoked
 * token, an unavailable account, changed access, or a hotel room the account
 * may no longer be in all end the socket. Returns how many were ended.
 */
export const recheckSocketAccess = async () => {
  if (!io) return 0;
  const sockets = [...io.of('/').sockets.values()].filter((s) => s.authUser);
  if (!sockets.length) return 0;
  const hashes = [...new Set(sockets.map((s) => s.authUser.tokenHash).filter(Boolean))];
  const revoked = new Set((await RevokedToken.find({ tokenHash: { $in: hashes } }).select('tokenHash').lean()).map((r) => r.tokenHash));
  const accessByUser = new Map();
  for (const id of new Set(sockets.map((s) => s.authUser.userId))) accessByUser.set(id, await currentAccess(id));
  let ended = 0;
  for (const s of sockets) {
    const now = accessByUser.get(s.authUser.userId);
    let ok = !revoked.has(s.authUser.tokenHash) && sameAccess(s.authUser, now);
    if (ok) {
      for (const room of s.rooms) {
        const hotelId = /^hotel-([a-f\d]{24})/i.exec(room)?.[1];
        if (hotelId && !(await canJoinHotel(s, hotelId))) { ok = false; break; }
      }
    }
    if (!ok) { s.disconnect(true); ended += 1; }
  }
  if (ended) logger.info(`Socket access re-check ended ${ended} socket(s)`);
  return ended;
};

const watchAccess = () => {
  if (accessListeners) {
    accessEvents.off('session-revoked', accessListeners.token);
    accessEvents.off('user-access-changed', accessListeners.users);
  }
  accessListeners = {
    token: (token) => endSocketsForToken(token).catch((err) => logger.warn('Ending sockets for a sign-out failed', { reason: err?.message })),
    users: (ids) => endSocketsForUsers(ids).catch((err) => logger.warn('Ending sockets after an access change failed', { reason: err?.message })),
  };
  accessEvents.on('session-revoked', accessListeners.token);
  accessEvents.on('user-access-changed', accessListeners.users);
  if (accessTimer) clearInterval(accessTimer);
  accessTimer = setInterval(() => {
    recheckSocketAccess().catch((err) => logger.warn('Socket access re-check failed', { reason: err?.message }));
  }, ACCESS_RECHECK_MS);
  accessTimer.unref?.();
};

export const initSocket = (httpServer) => {
  const corsOrigins = process.env.CLIENT_URL
    ? process.env.CLIENT_URL.split(",").map((s) => s.trim())
    : ["http://localhost:5173", "http://localhost:5174"];

  io = new Server(httpServer, {
    cors: {
      origin: corsOrigins,
      methods: ["GET", "POST", "PUT", "DELETE"],
      credentials: true,
    },
    // Ping timeout - how long to wait before considering connection dead
    pingTimeout: 60000,
    // How often to ping clients to check connection
    pingInterval: 25000,
    // Enable transport upgrade from HTTP to WebSocket
    transports: ['websocket', 'polling'],
    // Allow upgrades
    allowUpgrades: true,
  });

  watchAccess();

  // Authenticate the handshake. A valid access token attaches a *verified*
  // identity (socket.authUser) used to gate hotel-room joins. Anonymous QR
  // guests connect without a token and simply get no hotel privileges.
  io.use(async (socket, next) => {
    try {
      await authenticateSocket(socket);
      next();
    } catch {
      next(new Error("Not authorized"));
    }
  });

  // Handle new connections
  io.on("connection", (socket) => {
    logger.debug(`Client connected: ${socket.id}`);

    socket.use(async (packet, next) => {
      try {
        if (!(await authorizeSocketPacket(socket, packet))) return next(new Error("Not authorized"));
        next();
      } catch {
        next(new Error("Invalid socket request"));
      }
    });
    if (socket.authUser) {
      socket.join(`user-${socket.authUser.userId}`);
      socket.join(`session-${socket.authUser.tokenHash}`);
      socket.userId = socket.authUser.userId;
      const expiryTimer = setTimeout(() => socket.disconnect(true), Math.max(1, socket.authUser.expiresAt - Date.now()));
      expiryTimer.unref?.();
      socket.once("disconnect", () => clearTimeout(expiryTimer));

      if (socket.authUser.role === 'guest') {
        const guestId = socket.authUser.userId;
        const fullname = socket.authUser.fullname || 'Guest';
        guestStayHotels(guestId).then((hotels) => {
          // Re-check: the socket may have closed while the lookup ran.
          if (!socket.connected) return;
          const known = guestPresence.get(guestId);
          const fresh = hotels.filter((h) => !known?.hotels.has(h));
          guestPresence.set(guestId, { fullname, hotels: new Set([...(known?.hotels || []), ...hotels]) });
          for (const h of fresh) io.to(`hotel-${h}`).emit("user-online", { userId: guestId, fullname, role: 'guest' });
        }).catch((err) => logger.warn('Guest presence lookup failed', { reason: err?.message }));
      }
    }

    // When a staff member joins, add them to their hotel's room
    // This allows us to send updates only to staff of a specific hotel
    socket.on("join-hotel", async (hotelId) => {
      if (!hotelId) return;
      // Fail-closed: only verified staff of this hotel/company may join the
      // hotel room, which receives live orders containing guest PII.
      if (!(await canJoinHotel(socket, hotelId))) {
        logger.warn(`⛔ Denied join-hotel for hotel-${hotelId}`, {
          socketId: socket.id,
          role: socket.authUser?.role || "anonymous",
        });
        return;
      }
      socket.join(`hotel-${hotelId}`);
      socket.hotelId = hotelId;
      logger.debug(`Socket ${socket.id} joined hotel room: hotel-${hotelId}`);
    });

    // Anonymous QR guests join a session-specific room so status updates
    // can be pushed to them without a user account. The sessionId itself is
    // the only credential here, so it must be shaped like the unguessable
    // value the frontend actually generates (GUEST-<uuid-or-32-hex-chars>) —
    // this rejects short/guessable/malformed values outright. Genuine brute
    // force is still infeasible (128 bits of entropy), but this closes off
    // cheap probing and keeps the room namespace to well-formed values only.
    const GUEST_SESSION_ID_PATTERN = /^GUEST-(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
    let guestSessionJoinAttempts = 0;
    socket.on("join-guest-session", (sessionId) => {
      guestSessionJoinAttempts += 1;
      if (guestSessionJoinAttempts > 5) {
        logger.warn(`⛔ Too many join-guest-session attempts, disconnecting`, { socketId: socket.id });
        socket.disconnect(true);
        return;
      }

      if (typeof sessionId !== "string" || !GUEST_SESSION_ID_PATTERN.test(sessionId)) {
        logger.warn(`⛔ Rejected malformed join-guest-session request`, { socketId: socket.id });
        return;
      }

      const room = `guest-session-${sessionId}`;
      socket.join(room);
      logger.debug(`Socket ${socket.id} joined guest session room: ${room}`);
    });

    // When a user joins, add them to role/hotel rooms (when provided)
    // and always join their personal room for direct notifications.
    socket.on("join-role", async ({ hotelId, role, userId, fullname }) => {
      if (!role || !userId) {
        logger.warn(`❌ join-role failed: missing role or userId`, { role, userId });
        return;
      }

      // Always join personal room for direct events (e.g. guest order status)
      socket.join(`user-${userId}`);
      socket.userId = userId;
      socket.userRole = role;
      socket.fullname = fullname;

      logger.info(`✅ User joined personal room: user-${userId}`, { role, fullname });

      if (hotelId) {
        // Fail-closed: only verified staff of this hotel/company may join the
        // hotel's role rooms (kitchen/waiter/etc. receive live order events).
        if (!(await canJoinHotel(socket, hotelId))) {
          logger.warn(`⛔ Denied join-role room for hotel-${hotelId}`, {
            socketId: socket.id,
            role: socket.authUser?.role || "anonymous",
          });
          return;
        }

        // Use the *verified* role for room routing so a client cannot claim a
        // higher-privileged role than their token grants.
        const effectiveRole = socket.authUser?.role || role;

        // Join role-specific room (e.g., "hotel-123-waiters")
        const roleRoom = `hotel-${hotelId}-${effectiveRole}s`;
        socket.join(roleRoom);
        socket.hotelId = hotelId;

        logger.info(`✅ User joined role room: ${roleRoom}`, {
          userId,
          role,
          fullname,
          hotelId
        });

        // Add to online users only when hotel context exists
        onlineUsers.set(userId, {
          socketId: socket.id,
          hotelId,
          role,
          fullname: fullname || 'Unknown',
        });

        // Notify all users in the hotel that this user is online
        io.to(`hotel-${hotelId}`).emit("user-online", {
          userId,
          fullname: fullname || 'Unknown',
          role,
        });

        // Send list of currently online users to the newly connected user
        const onlineUsersInHotel = presenceForHotel(hotelId);
        socket.emit("online-users", onlineUsersInHotel);

        logger.info(`📊 Socket ${socket.id} joined as ${role} in hotel-${hotelId}`, {
          userId,
          onlineCount: onlineUsersInHotel.length,
          rooms: Array.from(socket.rooms)
        });
      } else {
        logger.info(`📍 Socket ${socket.id} joined personal room user-${userId} as ${role} (no hotel context)`);
      }
    });

    // Presence snapshot on demand: chat panels mount after join-role, so the
    // one-shot snapshot at join time was missed. Panels request this on mount
    // and after every reconnect so online/offline status is correct.
    socket.on("get-online-users", ({ hotelId } = {}) => {
      if (!hotelId) return;
      socket.emit("online-users", presenceForHotel(hotelId));
    });

    // Handle waiter acknowledging a call
    socket.on("acknowledge-call", (data) => {
      const { callId, hotelId, waiterId, waiterName } = data;
      // Broadcast to all staff in the hotel that this call was acknowledged
      io.to(`hotel-${hotelId}`).emit("call-acknowledged", {
        callId,
        waiterId,
        waiterName,
        acknowledgedAt: new Date(),
      });
    });

    // ── Messaging events ──
    // Helper: resolve channel name → actual socket room(s)
    const getChannelRooms = (hotelId, channel) => {
      switch (channel) {
        case 'waiter':        return [`hotel-${hotelId}-waiters`, `hotel-${hotelId}-chiefs`, `hotel-${hotelId}-receptionists`];
        case 'chef':          return [`hotel-${hotelId}-chiefs`, `hotel-${hotelId}-waiters`, `hotel-${hotelId}-receptionists`];
        case 'receptionist':  return [`hotel-${hotelId}-receptionists`, `hotel-${hotelId}-managers`];
        case 'reception':     return [`hotel-${hotelId}-receptionists`, `hotel-${hotelId}-managers`];
        case 'room-service':  return [`hotel-${hotelId}-waiters`, `hotel-${hotelId}-chiefs`, `hotel-${hotelId}-receptionists`];
        case 'all':           return [`hotel-${hotelId}`];
        default:              return [`hotel-${hotelId}-${channel}s`];
      }
    };

    // Typing indicator
    socket.on("typing", ({ hotelId, channel, userId, fullname, recipientId }) => {
      if (channel === "direct" && recipientId) {
        // For DMs, emit to the recipient's personal room
        socket.to(`user-${recipientId}`).emit("user-typing", { userId, fullname, channel });
      } else if (channel !== "direct") {
        // For channels, emit to the correct role room(s)
        const rooms = getChannelRooms(hotelId, channel);
        rooms.forEach(room => socket.to(room).emit("user-typing", { userId, fullname, channel }));
      }
    });

    socket.on("stop-typing", ({ hotelId, channel, userId, recipientId }) => {
      if (channel === "direct" && recipientId) {
        socket.to(`user-${recipientId}`).emit("user-stop-typing", { userId, channel });
      } else if (channel !== "direct") {
        const rooms = getChannelRooms(hotelId, channel);
        rooms.forEach(room => socket.to(room).emit("user-stop-typing", { userId, channel }));
      }
    });

    // Handle disconnection
    socket.on("disconnect", async (reason) => {
      logger.debug(`Client disconnected: ${socket.id}`, { reason });

      if (socket.userId) {
        // Check if this user still has any other connected tabs/sockets
        const remainingRoom = io.sockets.adapter.rooms.get(`user-${socket.userId}`);
        const stillConnected = remainingRoom && remainingRoom.size > 0;

        if (!stillConnected) {
          const guest = guestPresence.get(socket.userId);
          if (guest) {
            guestPresence.delete(socket.userId);
            for (const h of guest.hotels) io.to(`hotel-${h}`).emit("user-offline", { userId: socket.userId });
          }
          if (socket.hotelId) {
            onlineUsers.delete(socket.userId);
            io.to(`hotel-${socket.hotelId}`).emit("user-offline", {
              userId: socket.userId,
            });
            logger.debug(`User ${socket.userId} went offline`, { hotelId: socket.hotelId });
          }
        }
      }
    });

    // Handle errors
    socket.on("error", (error) => {
      logger.error(`Socket error for ${socket.id}`, { error });
    });
  });

  logger.info("Socket.io initialized");
  return io;
};

/**
 * Get the Socket.io instance
 * @returns {Server|null} - Socket.io server instance
 */
/** Whether a staff member has the dashboard open right now. */
export const isStaffOnline = (userId) => onlineUsers.has(String(userId));

export const getIO = () => {
  if (!io) {
    logger.warn("Socket.io not initialized yet!");
  }
  return io;
};

/**
 * Emit event to all clients in a specific hotel
 * @param {string} hotelId - The hotel ID
 * @param {string} event - Event name
 * @param {object} data - Event data
 */
export const emitToHotel = (hotelId, event, data) => {
  if (io) {
    const room = `hotel-${hotelId}`;
    logger.info(`📤 Emitting "${event}" to room: ${room}`, {
      hotelId,
      dataKeys: Object.keys(data || {})
    });
    io.to(room).emit(event, data);
  } else {
    logger.warn(`⚠️ Cannot emit "${event}" - Socket.io not initialized`);
  }
};

/**
 * Emit event to all waiters in a specific hotel
 * @param {string} hotelId - The hotel ID
 * @param {string} event - Event name
 * @param {object} data - Event data
 */
export const emitToWaiters = (hotelId, event, data) => {
  if (io) {
    const room = `hotel-${hotelId}-waiters`;
    logger.info(`📤 Emitting "${event}" to waiters room: ${room}`, {
      hotelId,
      dataKeys: Object.keys(data || {})
    });
    io.to(room).emit(event, data);
  } else {
    logger.warn(`⚠️ Cannot emit "${event}" to waiters - Socket.io not initialized`);
  }
};

/**
 * Emit event to kitchen staff in a specific hotel
 * (Includes both 'chief' and 'kitchen' roles)
 * @param {string} hotelId - The hotel ID
 * @param {string} event - Event name
 * @param {object} data - Event data
 */
export const emitToKitchen = (hotelId, event, data) => {
  if (io) {
    const chiefsRoom = `hotel-${hotelId}-chiefs`;
    const kitchensRoom = `hotel-${hotelId}-kitchens`;
    logger.info(`📤 Emitting "${event}" to kitchen rooms: ${chiefsRoom}, ${kitchensRoom}`, {
      hotelId,
      dataKeys: Object.keys(data || {})
    });
    // Emit to both 'chiefs' and 'kitchens' rooms (different role names, same function)
    io.to(chiefsRoom).emit(event, data);
    io.to(kitchensRoom).emit(event, data);
  } else {
    logger.warn(`⚠️ Cannot emit "${event}" to kitchen - Socket.io not initialized`);
  }
};

/**
 * Emit event to a specific user
 * @param {string} userId - The user ID
 * @param {string} event - Event name
 * @param {object} data - Event data
 */
export const emitToUser = (userId, event, data) => {
  if (io) {
    io.to(`user-${userId}`).emit(event, data);
  }
};

/**
 * Emit event to an anonymous QR guest's session room.
 * The room name is deterministic: guest-session-{sessionId}
 * @param {string} sessionId - The guestSessionId stored on the order
 * @param {string} event - Event name
 * @param {object} data - Event data
 */
export const emitToGuestSession = (sessionId, event, data) => {
  if (io && sessionId) {
    io.to(`guest-session-${sessionId}`).emit(event, data);
  }
};

/**
 * Emit an event to every staff socket of a hotel EXACTLY ONCE.
 *
 * Staff sockets sit in several overlapping rooms (hotel-<id> plus their role
 * room), so emitting to each room separately made waiters/chefs receive the
 * same event 2–3 times (and hear the alert sound 2–3 times). Passing all rooms
 * to a single .to() call makes Socket.IO deliver once per socket.
 */
export const emitToHotelStaff = (hotelId, event, data) => {
  if (!io || !hotelId) {
    logger.warn(`⚠️ Cannot emit "${event}" to hotel staff - Socket.io not initialized`);
    return;
  }
  const h = hotelId.toString();
  io.to([
    `hotel-${h}`,
    `hotel-${h}-waiters`,
    `hotel-${h}-chiefs`,
    `hotel-${h}-kitchens`,
    `hotel-${h}-receptionists`,
    `hotel-${h}-managers`,
  ]).emit(event, data);
};

export default { initSocket, getIO, emitToHotel, emitToHotelStaff, emitToWaiters, emitToKitchen, emitToUser, emitToGuestSession };
