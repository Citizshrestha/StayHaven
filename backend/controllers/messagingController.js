import mongoose from "mongoose";
import { Message } from "../models/message.schema.js";
import { User } from "../models/user.schema.js";
import { Hotel } from "../models/hotel.schema.js";
import { Role } from "../models/role.schema.js";
import { createNotificationInternal } from "./notificationController.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { getIO } from "../config/socket.js";
import { resolveHotelId as resolveScopedHotel, MESSAGING_ROLES } from "../services/waiterScope.js";

const resolveHotelId = (req, requested) => resolveScopedHotel(req, requested, MESSAGING_ROLES);

const getChannelTargetRoles = (channel) => {
    switch (channel) {
        case "waiter":       return ["waiter", "chief", "receptionist"];  // kitchen needs to see waiter requests
        case "chef":         return ["chief", "waiter", "receptionist"];  // waiters need to see kitchen updates
        case "receptionist": return ["receptionist", "manager"];
        case "guest":        return ["receptionist"];
        // Guest-facing intents: reception → front desk; room-service → dining team.
        case "reception":    return ["receptionist", "manager"];
        case "room-service": return ["waiter", "chief", "receptionist"]; // reception sees it too for coordination
        case "all":          return ["waiter", "chief", "receptionist", "manager", "owner", "hoteladmin"];
        default:             return [];
    }
};

// Guest-facing channels a guest is allowed to post to (server-enforced allow-list).
export const GUEST_CHANNELS = ["reception", "room-service"];

// Map a channel name → the socket rooms that should receive the message.
// Single source of truth reused by staff sendMessage and the guest controller.
export const getChannelRooms = (hotelId, channel) => {
    switch (channel) {
        case "waiter":
            return [`hotel-${hotelId}-waiters`, `hotel-${hotelId}-chiefs`, `hotel-${hotelId}-receptionists`];
        case "chef":
            return [`hotel-${hotelId}-chiefs`, `hotel-${hotelId}-waiters`, `hotel-${hotelId}-receptionists`];
        case "receptionist":
            return [`hotel-${hotelId}-receptionists`, `hotel-${hotelId}-managers`];
        case "guest":
            return [`hotel-${hotelId}-receptionists`];
        case "reception":
            return [`hotel-${hotelId}-receptionists`, `hotel-${hotelId}-managers`];
        case "room-service":
            return [`hotel-${hotelId}-waiters`, `hotel-${hotelId}-chiefs`, `hotel-${hotelId}-receptionists`];
        case "all":
            return [`hotel-${hotelId}`];
        default:
            return [`hotel-${hotelId}`];
    }
};

export { getChannelTargetRoles };

// Who may read or post in each shared channel. "direct" is a private two-person
// chat and "all" (Broadcast) is open to every staff role; the rest are limited
// to the teams they are meant for (plus the people who run the property).
const MANAGEMENT_ROLES = ["owner", "hoteladmin", "manager", "superadmin"];
const CHANNEL_ROLES = {
    waiter: ["waiter", "chief", "chef", "kitchen", "receptionist"],
    chef: ["chief", "chef", "kitchen", "waiter", "receptionist"],
    receptionist: ["receptionist"],
    reception: ["receptionist"],
    guest: ["receptionist"],
    "room-service": ["waiter", "chief", "chef", "kitchen", "receptionist"],
};
const SHARED_CHANNELS = ["all", ...Object.keys(CHANNEL_ROLES)];
const VALID_CHANNELS = ["direct", ...SHARED_CHANNELS];
const roleOf = (user) => user?.role?.name || user?.companyRole;
export const canUseChannel = (user, channel) => {
    if (channel === "all") return true;
    const allowed = CHANNEL_ROLES[channel];
    if (!allowed) return false;
    const role = roleOf(user);
    return MANAGEMENT_ROLES.includes(role) || allowed.includes(role);
};
export const channelsFor = (user) => SHARED_CHANNELS.filter((c) => canUseChannel(user, c));


const notifyChannelRecipients = async ({ hotelId, senderId, senderName, channel, content, messageId }) => {
    try {
        const roles = getChannelTargetRoles(channel);
        if (!roles.length) return;

        // Find all active staff in this hotel who are in the target roles (excluding sender)
        const recipients = await User.find({
            assignedProperties: hotelId,
            companyRole: { $in: roles },
            isActive: true,
            _id: { $ne: senderId },
        }).select("_id");

        if (!recipients.length) return;

        const channelLabel = {
            waiter: "Waiters", chef: "Kitchen", receptionist: "Reception",
            guest: "Guest", reception: "Front Desk", "room-service": "Room Service",
            all: "Broadcast",
        }[channel] || channel;

        const preview = content.length > 60 ? content.slice(0, 60) + "..." : content;

        // Create notifications for each recipient
        await Promise.all(recipients.map(r => 
            createNotificationInternal({
                userId: r._id,
                senderId,
                type: "message",
                title: `${senderName} in #${channelLabel}`,
                message: preview,
                priority: "medium",
                payload: {
                    channel,
                    messageId: String(messageId),
                    senderId: senderId ? String(senderId) : undefined,
                    senderName,
                }
            })
        ));
    } catch (err) {
        console.error("[notifyChannelRecipients] Failed:", err.message);
    }
};


export const sendMessage = asyncHandler(async (req, res) => {
    const { channel, recipientId, content, messageType, roomNumber } = req.body;

    if (!content || !channel) {
        return res.status(400).json({
            success: false,
            message: "Content and channel are required",
        });
    }

    if (typeof content !== "string" || typeof channel !== "string" || !VALID_CHANNELS.includes(channel)) {
        return res.status(400).json({ success: false, message: "Unknown channel" });
    }

    // Verify caller has access to the requested or assigned hotel
    const hotelId = await resolveHotelId(req, req.body.hotelId);

    if (channel === "direct") {
        // A private message needs one real, different person to send it to.
        if (!mongoose.isValidObjectId(recipientId) || String(recipientId) === String(req.user._id)) {
            return res.status(400).json({ success: false, message: "Choose who this message is for" });
        }
        const exists = await User.exists({ _id: recipientId });
        if (!exists) {
            return res.status(404).json({ success: false, message: "Recipient not found" });
        }
    } else if (!canUseChannel(req.user, channel)) {
        return res.status(403).json({ success: false, message: "You can't post in this channel" });
    }

    const message = await Message.create({
        hotel: hotelId,
        sender: req.user._id,
        recipient: recipientId || null,
        channel,
        content: content.trim(),
        messageType: messageType || "text",
        roomNumber: roomNumber || null,
        // Persist the guest this thread belongs to when staff reply on a
        // guest-facing channel, so the conversation stays scoped per guest.
        guestUser: GUEST_CHANNELS.includes(channel) ? (req.body.guestUser || recipientId || null) : null,
    });

    // Populate sender info 
    // +for the response
    await message.populate("sender", "fullname companyRole profilePicture");
    if (message.recipient) {
        await message.populate("recipient", "fullname companyRole profilePicture");
    }

    const io = getIO();
    if (io) {
        const payload = {
            _id: message._id,
            sender: {
                _id: message.sender._id,
                fullname: message.sender.fullname,
                role: message.sender.companyRole,
                profilePicture: message.sender.profilePicture,
            },
            channel: message.channel,
            content: message.content,
            messageType: message.messageType,
            roomNumber: message.roomNumber,
            createdAt: message.createdAt,
            // Needed by clients to match the message to the open conversation
            // (sender's other tabs/devices append via msg.recipient).
            recipient: message.recipient?._id || message.recipient || undefined,
            guestUser: message.guestUser || undefined,
            hotel: message.hotel || undefined,
        };

        // Broadcast to appropriate rooms based on channel
        if (channel === "direct") {
            // Direct messages: only between the two users
            if (recipientId) {
                io.to(`user-${recipientId}`).emit("new-message", payload);
            }
            // Also send to sender's personal room so other devices get it
            io.to(`user-${req.user._id}`).emit("new-message", payload);
        } else if (channel === "guest" && recipientId) {
            // Legacy guest channel with specific recipient
            io.to(`hotel-${hotelId}-receptionists`).emit("new-message", payload);
            io.to(`user-${recipientId}`).emit("new-message", payload);
        } else if (GUEST_CHANNELS.includes(channel)) {
            // Guest-facing channel: notify the staff role rooms AND push a copy
            // to the guest's personal room so their chat updates in real time.
            const rooms = getChannelRooms(hotelId, channel);
            rooms.forEach(room => io.to(room).emit("new-message", payload));
            const guestUserId = req.body.guestUser || recipientId;
            if (guestUserId) {
                io.to(`user-${guestUserId}`).emit("new-message", payload);
            }
        } else {
            const rooms = getChannelRooms(hotelId, channel);
            rooms.forEach(room => io.to(room).emit("new-message", payload));
        }
    }

    // ── Create in-app notifications for recipients ──────────────────────
    if (channel !== "direct") {
        // Channel message: notify all staff in the target role(s)
        notifyChannelRecipients({
            hotelId,
            senderId: req.user._id,
            senderName: message.sender.fullname,
            channel,
            content: message.content,
            messageId: message._id,
        });
        // Staff replying on a guest channel → also notify the guest directly.
        const guestUserId = GUEST_CHANNELS.includes(channel) ? (req.body.guestUser || recipientId) : null;
        if (guestUserId && guestUserId.toString() !== req.user._id.toString()) {
            const preview = message.content.length > 60 ? message.content.slice(0, 60) + "..." : message.content;
            createNotificationInternal({
                userId: guestUserId,
                senderId: req.user._id,
                type: "message",
                title: `${message.sender.fullname} · ${channel === "reception" ? "Front Desk" : "Room Service"}`,
                message: preview,
                priority: "medium",
                // The guest's bell opens this; without it a click only marked the reply read
                actionUrl: "/guest-dashboard/chat",
                payload: { channel, messageId: String(message._id) },
            }).catch(() => {});
        }
    } else if (recipientId) {
        // Direct message: single notification for the recipient
        const preview = message.content.length > 60
            ? message.content.slice(0, 60) + "..."
            : message.content;
        await createNotificationInternal({
            userId: recipientId,
            senderId: req.user._id,
            type: "message",
            title: `New message from ${message.sender.fullname}`,
            message: preview,
            priority: "medium",
            payload: {
                channel: "direct",
                messageId: String(message._id),
                senderId: String(req.user._id),
                senderName: message.sender.fullname,
                senderProfilePicture: message.sender.profilePicture || null,
                senderRole: message.sender.companyRole || "",
            }
        });
    }

    return res.status(201).json({
        success: true,
        message: "Message sent",
        data: message,
    });
});

/**
 * Get messages for a channel
 * GET /api/staff/messages?channel=waiter&limit=50&before=<timestamp>
 */
export const getMessages = asyncHandler(async (req, res) => {
    const { channel, recipientId, guestUser, limit = 50, before } = req.query;

    const hotelId = await resolveHotelId(req, req.query.hotelId);
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);

    const query = {};

    if (typeof channel !== "string" || !VALID_CHANNELS.includes(channel)) {
        return res.status(400).json({ success: false, message: "A valid channel is required" });
    }

    if (channel === "direct") {
        // Private chat between exactly two people. Without a partner there is
        // nothing to show — never fall back to "every direct message in the hotel".
        if (!mongoose.isValidObjectId(recipientId)) {
            return res.status(400).json({ success: false, message: "recipientId is required for direct messages" });
        }
        query.channel = "direct";
        query.$or = [
            { sender: req.user._id, recipient: recipientId },
            { sender: recipientId, recipient: req.user._id },
        ];
    } else {
        if (!canUseChannel(req.user, channel)) {
            return res.status(403).json({ success: false, message: "You can't read this channel" });
        }
        // "all" is the Broadcast channel itself, not "everything".
        query.hotel = hotelId;
        query.channel = channel;
        if (guestUser && mongoose.isValidObjectId(guestUser)) {
            query.guestUser = guestUser;
        }
    }

    if (before) {
        query.createdAt = { $lt: new Date(before) };
    }

    const messages = await Message.find(query)
        .populate("sender", "fullname companyRole profilePicture")
        .populate("recipient", "fullname companyRole profilePicture")
        .sort({ createdAt: -1 })
        .limit(safeLimit);

    // Return in chronological order
    messages.reverse();

    return res.status(200).json({
        success: true,
        count: messages.length,
        data: messages,
    });
});

/**
 * Mark messages as read
 * PUT /api/staff/messages/read
 */
export const markMessagesRead = asyncHandler(async (req, res) => {
    const { messageIds, channel } = req.body;

    const hotelId = await resolveHotelId(req, req.body.hotelId);

    // Only ever messages this person is allowed to see: ones sent to them
    // privately, or ones in shared channels they can use at this property.
    const mine = { recipient: req.user._id, channel: "direct" };
    const shared = { hotel: hotelId, channel: { $in: channelsFor(req.user) } };
    let query = { isRead: false, sender: { $ne: req.user._id } };

    if (Array.isArray(messageIds) && messageIds.length > 0) {
        const ids = messageIds.filter((id) => mongoose.isValidObjectId(id)).slice(0, 500);
        query._id = { $in: ids };
        query.$or = [mine, shared];
    } else if (channel) {
        if (channel === "direct") {
            query.$or = [mine];
        } else if (canUseChannel(req.user, channel)) {
            query.$or = [{ hotel: hotelId, channel }];
        } else {
            return res.status(403).json({ success: false, message: "You can't use this channel" });
        }
    } else {
        query.$or = [mine, shared];
    }

    // Get the messages before updating so we can notify senders
    const messagesToMark = await Message.find(query).select("sender _id");

    const result = await Message.updateMany(query, {
        $set: { isRead: true, readAt: new Date() },
    });

    // Emit real-time read receipts to senders so they see blue double-ticks
    const io = getIO();
    if (io && messagesToMark.length > 0) {
        const readIds = messagesToMark.map(m => m._id.toString());
        // Group by sender and notify each
        const senders = [...new Set(messagesToMark.map(m => m.sender.toString()))];
        senders.forEach(senderId => {
            if (senderId !== req.user._id.toString()) {
                io.to(`user-${senderId}`).emit("messages-read", {
                    messageIds: readIds,
                    readBy: req.user._id,
                    readAt: new Date(),
                });
            }
        });
    }

    return res.status(200).json({
        success: true,
        modifiedCount: result.modifiedCount,
    });
});

/**
 * Initiate a call request
 * POST /api/staff/messages/call
 */
export const initiateCall = asyncHandler(async (req, res) => {
    const { recipientId, channel, roomNumber } = req.body;

    const hotelId = await resolveHotelId(req, req.body.hotelId);

    // A call rings one person, or a team channel the caller belongs to.
    const callChannel = channel || "direct";
    if (!VALID_CHANNELS.includes(callChannel)) {
        return res.status(400).json({ success: false, message: "Unknown channel" });
    }
    if (callChannel === "direct" ? !mongoose.isValidObjectId(recipientId) : !canUseChannel(req.user, callChannel)) {
        return res.status(callChannel === "direct" ? 400 : 403).json({ success: false, message: callChannel === "direct" ? "Choose who to call" : "You can't call this channel" });
    }

    // Create call message
    const callMessage = await Message.create({
        hotel: hotelId,
        sender: req.user._id,
        recipient: recipientId || null,
        channel: callChannel,
        content: `📞 Call initiated`,
        messageType: "call_request",
        callStatus: "ringing",
        roomNumber: roomNumber || null,
    });

    await callMessage.populate("sender", "fullname companyRole profilePicture");

    const io = getIO();
    if (io) {
        const payload = {
            _id: callMessage._id,
            hotelId: callMessage.hotel ? String(callMessage.hotel) : null,
            recipientId: callMessage.recipient ? String(callMessage.recipient) : null,
            sender: {
                _id: callMessage.sender._id,
                fullname: callMessage.sender.fullname,
                role: callMessage.sender.companyRole,
                profilePicture: callMessage.sender.profilePicture || null,
            },
            channel: callMessage.channel,
            messageType: "call_request",
            callStatus: "ringing",
            roomNumber: callMessage.roomNumber,
            createdAt: callMessage.createdAt,
        };

        // Emit to target
        if (recipientId) {
            io.to(`user-${recipientId}`).emit("incoming-call", payload);
        } else if (channel) {
            const roomName =
                channel === "waiter"
                    ? `hotel-${hotelId}-waiters`
                    : channel === "chef"
                        ? `hotel-${hotelId}-chiefs`
                        : `hotel-${hotelId}-${channel}s`;
            io.to(roomName).emit("incoming-call", payload);
        }
    }

    return res.status(201).json({
        success: true,
        message: "Call initiated",
        data: callMessage,
    });
});

/**
 * Update call status (answer, decline, end)
 * PUT /api/staff/messages/call/:callId
 */
export const updateCallStatus = asyncHandler(async (req, res) => {
    const { callId } = req.params;
    const { callStatus, callDuration } = req.body;

    // Look up by ID first, then authorize by participant — filtering by the
    // requester's OWN assignedProperties[0] as a "hotel" match is unreliable
    // (staff with multiple properties, or a mismatch with the call's actual
    // hotel) and was causing this lookup to silently 404, which meant the
    // other party's client never received the "answered"/"ended" update and
    // stayed stuck showing "Calling...".
    const callMessage = await Message.findById(callId);
    const requesterId = req.user._id.toString();
    const isParticipant =
        callMessage &&
        (callMessage.sender?.toString() === requesterId ||
            callMessage.recipient?.toString() === requesterId);

    if (!callMessage || !isParticipant) {
        return res.status(404).json({
            success: false,
            message: "Call not found or access denied",
        });
    }

    callMessage.callStatus = callStatus;
    if (callDuration) callMessage.callDuration = callDuration;
    await callMessage.save();

    const io = getIO();
    if (io) {
        const payload = {
            _id: callMessage._id,
            callStatus,
            callDuration: callMessage.callDuration,
        };

        // Notify both parties
        io.to(`user-${callMessage.sender}`).emit("call-status-update", payload);
        if (callMessage.recipient) {
            io.to(`user-${callMessage.recipient}`).emit(
                "call-status-update",
                payload
            );
        }
    }

    return res.status(200).json({
        success: true,
        data: callMessage,
    });
});

/**
 * Get staff members available for messaging
 * GET /api/staff/messages/contacts
 */
export const getContacts = asyncHandler(async (req, res) => {
    const hotelId = await resolveHotelId(req, req.query.hotelId);
    const hotelDoc = await Hotel.findById(hotelId).select("company owner propertyManager").lean();
    const companyId = hotelDoc?.company || req.user?.company?._id || req.user?.company || null;

    const staffRoleNames = [
        "waiter", "chief", "kitchen", "chef", "receptionist",
        "manager", "owner", "hoteladmin", "housekeeping", "maintenance",
    ];
    const staffRoles = await Role.find({ name: { $in: staffRoleNames } }).select("_id name").lean();
    const staffRoleIds = staffRoles.map((r) => r._id);

    const scopeOr = [{ assignedProperties: hotelId }];
    if (companyId) {
        scopeOr.push({ company: companyId });
    }
    if (hotelDoc?.owner) {
        scopeOr.push({ _id: hotelDoc.owner });
    }
    if (hotelDoc?.propertyManager) {
        scopeOr.push({ _id: hotelDoc.propertyManager });
    }

    // Find all active staff in the same hotel / company
    const rawContacts = await User.find({
        $and: [
            { $or: scopeOr },
            {
                $or: [
                    { companyRole: { $in: staffRoleNames } },
                    { role: { $in: staffRoleIds } },
                    { assignedProperties: hotelId },
                ],
            },
        ],
        isActive: { $ne: false },
        staffRemovedAt: null,
        accountStatus: { $ne: "deactivated" },
        _id: { $ne: req.user._id },
    })
        .populate("role", "name")
        .select("fullname username email companyRole role profilePicture contact")
        .sort({ companyRole: 1, fullname: 1 })
        .lean();

    // Group by role
    const grouped = {
        waiters: [],
        chefs: [],
        receptionists: [],
        managers: [],
        other: [],
    };

    const normalizedContacts = rawContacts.map((c) => {
        const rawRole = (c.companyRole || c.role?.name || "other").toLowerCase();
        const normalizedRole = rawRole === "kitchen" || rawRole === "chef" ? "chief" : rawRole;
        return {
            _id: c._id,
            fullname: c.fullname || c.username || c.email || "Staff Member",
            email: c.email || "",
            companyRole: normalizedRole,
            role: normalizedRole,
            profilePicture: c.profilePicture || null,
            contact: c.contact || "",
        };
    });

    normalizedContacts.forEach((c) => {
        if (c.companyRole === "waiter") grouped.waiters.push(c);
        else if (c.companyRole === "chief") grouped.chefs.push(c);
        else if (c.companyRole === "receptionist") grouped.receptionists.push(c);
        else if (["manager", "owner", "hoteladmin"].includes(c.companyRole)) grouped.managers.push(c);
        else grouped.other.push(c);
    });

    return res.status(200).json({
        success: true,
        count: normalizedContacts.length,
        contacts: grouped,
    });
});

/**
 * Delete a conversation (soft delete - marks messages as archived for this user)
 * DELETE /api/staff/messages/conversations/:partnerId
 */
export const deleteConversation = asyncHandler(async (req, res) => {
    const { partnerId } = req.params;
    await resolveHotelId(req, req.body?.hotelId || req.query?.hotelId);

    // Mark all messages in this conversation as archived for this user
    const result = await Message.updateMany(
        {
            channel: "direct",
            $or: [
                { sender: req.user._id, recipient: partnerId },
                { sender: partnerId, recipient: req.user._id },
            ],
        },
        {
            $addToSet: { archivedBy: req.user._id },
        }
    );

    return res.status(200).json({
        success: true,
        message: "Conversation deleted",
        modifiedCount: result.modifiedCount,
    });
});

/**
 * Archive a conversation
 * POST /api/staff/messages/conversations/:partnerId/archive
 */
export const archiveConversation = asyncHandler(async (req, res) => {
    const { partnerId } = req.params;
    await resolveHotelId(req, req.body?.hotelId || req.query?.hotelId);

    const result = await Message.updateMany(
        {
            channel: "direct",
            $or: [
                { sender: req.user._id, recipient: partnerId },
                { sender: partnerId, recipient: req.user._id },
            ],
        },
        {
            $addToSet: { archivedBy: req.user._id },
        }
    );

    return res.status(200).json({
        success: true,
        message: "Conversation archived",
        modifiedCount: result.modifiedCount,
    });
});

/**
 * Mute a conversation
 * POST /api/staff/messages/conversations/:partnerId/mute
 */
export const muteConversation = asyncHandler(async (req, res) => {
    const { partnerId } = req.params;
    await resolveHotelId(req, req.body?.hotelId || req.query?.hotelId);

    const result = await Message.updateMany(
        {
            channel: "direct",
            $or: [
                { sender: req.user._id, recipient: partnerId },
                { sender: partnerId, recipient: req.user._id },
            ],
        },
        {
            $addToSet: { mutedBy: req.user._id },
        }
    );

    return res.status(200).json({
        success: true,
        message: "Conversation muted",
        modifiedCount: result.modifiedCount,
    });
});

/**
 * Unmute a conversation
 * POST /api/staff/messages/conversations/:partnerId/unmute
 */
export const unmuteConversation = asyncHandler(async (req, res) => {
    const { partnerId } = req.params;
    await resolveHotelId(req, req.body?.hotelId || req.query?.hotelId);

    const result = await Message.updateMany(
        {
            channel: "direct",
            $or: [
                { sender: req.user._id, recipient: partnerId },
                { sender: partnerId, recipient: req.user._id },
            ],
        },
        {
            $pull: { mutedBy: req.user._id },
        }
    );

    return res.status(200).json({
        success: true,
        message: "Conversation unmuted",
        modifiedCount: result.modifiedCount,
    });
});

/**
 * Mark conversation as unread
 * POST /api/staff/messages/conversations/:partnerId/mark-unread
 */
export const markConversationUnread = asyncHandler(async (req, res) => {
    const { partnerId } = req.params;
    await resolveHotelId(req, req.body?.hotelId || req.query?.hotelId);

    // Mark the most recent message from partner as unread
    const result = await Message.updateMany(
        {
            channel: "direct",
            sender: partnerId,
            recipient: req.user._id,
        },
        {
            $set: { isRead: false, readAt: null },
        }
    );

    return res.status(200).json({
        success: true,
        message: "Conversation marked as unread",
        modifiedCount: result.modifiedCount,
    });
});

/**
 * Get recent conversations (latest message per unique conversation partner)
 * Returns specific user conversations (direct staff chats + individual guest threads)
 * GET /api/staff/messages/conversations
 */
export const getConversations = asyncHandler(async (req, res) => {
    const hotelId = await resolveHotelId(req, req.query.hotelId);

    const userId = new mongoose.Types.ObjectId(req.user._id);
    const hotelObjId = new mongoose.Types.ObjectId(hotelId);

    // 1) Direct message conversations between specific users
    const directConversations = await Message.aggregate([
        {
            $match: {
                channel: "direct",
                messageType: { $in: ["text", "call_request"] },
                $or: [{ sender: userId }, { recipient: userId }],
                archivedBy: { $ne: userId }, // Exclude archived conversations
            },
        },
        { $sort: { createdAt: -1 } },
        {
            $addFields: {
                partner: {
                    $cond: {
                        if: { $eq: ["$sender", userId] },
                        then: "$recipient",
                        else: "$sender",
                    },
                },
            },
        },
        {
            $match: {
                partner: { $ne: null },
            },
        },
        {
            $group: {
                _id: "$partner",
                lastMessage: { $first: "$$ROOT" },
                unreadCount: {
                    $sum: {
                        $cond: [
                            {
                                $and: [
                                    { $ne: ["$sender", userId] },
                                    { $eq: ["$isRead", false] },
                                ],
                            },
                            1,
                            0,
                        ],
                    },
                },
            },
        },
        { $sort: { "lastMessage.createdAt": -1 } },
        { $limit: 50 },
        {
            $lookup: {
                from: "users",
                localField: "_id",
                foreignField: "_id",
                as: "partnerInfo",
                pipeline: [
                    {
                        $project: {
                            fullname: 1,
                            username: 1,
                            email: 1,
                            companyRole: 1,
                            profilePicture: 1,
                        },
                    },
                ],
            },
        },
        {
            $lookup: {
                from: "guests",
                localField: "_id",
                foreignField: "_id",
                as: "guestInfo",
                pipeline: [
                    {
                        $project: {
                            fullName: 1,
                            email: 1,
                            phone: 1,
                            avatarUrl: 1,
                            membershipTier: 1,
                        },
                    },
                ],
            },
        },
        { $unwind: { path: "$partnerInfo", preserveNullAndEmptyArrays: true } },
        { $unwind: { path: "$guestInfo", preserveNullAndEmptyArrays: true } },
        {
            $project: {
                isChannel: { $literal: false },
                channel: { $literal: "direct" },
                partner: {
                    _id: "$_id",
                    fullname: {
                        $cond: {
                            if: { $ifNull: ["$guestInfo.fullName", false] },
                            then: "$guestInfo.fullName",
                            else: { $ifNull: ["$partnerInfo.fullname", "$partnerInfo.username"] },
                        },
                    },
                    email: {
                        $cond: {
                            if: { $ifNull: ["$guestInfo.email", false] },
                            then: "$guestInfo.email",
                            else: "$partnerInfo.email",
                        },
                    },
                    companyRole: {
                        $cond: {
                            if: { $ifNull: ["$guestInfo._id", false] },
                            then: "guest",
                            else: { $ifNull: ["$partnerInfo.companyRole", "staff"] },
                        },
                    },
                    profilePicture: {
                        $cond: {
                            if: { $ifNull: ["$guestInfo.avatarUrl", false] },
                            then: "$guestInfo.avatarUrl",
                            else: "$partnerInfo.profilePicture",
                        },
                    },
                },
                lastMessage: {
                    _id: "$lastMessage._id",
                    content: "$lastMessage.content",
                    messageType: "$lastMessage.messageType",
                    createdAt: "$lastMessage.createdAt",
                    senderId: "$lastMessage.sender",
                    isRead: "$lastMessage.isRead",
                },
                unreadCount: 1,
            },
        },
    ]);

    // 2) Specific guest conversations (when a guest messages on reception / room-service)
    // Grouped by the individual guest user so each guest appears by their own name
    const guestUserConversations = await Message.aggregate([
        {
            $match: {
                hotel: hotelObjId,
                channel: { $in: GUEST_CHANNELS },
                guestUser: { $ne: null },
                messageType: { $in: ["text", "alert"] },
                archivedBy: { $ne: userId },
            },
        },
        { $sort: { createdAt: -1 } },
        {
            $group: {
                _id: "$guestUser",
                lastMessage: { $first: "$$ROOT" },
                unreadCount: {
                    $sum: {
                        $cond: [
                            {
                                $and: [
                                    { $ne: ["$sender", userId] },
                                    { $eq: ["$isRead", false] },
                                ],
                            },
                            1,
                            0,
                        ],
                    },
                },
            },
        },
        { $sort: { "lastMessage.createdAt": -1 } },
        {
            $lookup: {
                from: "users",
                localField: "_id",
                foreignField: "_id",
                as: "guestUserInfo",
                pipeline: [
                    {
                        $project: {
                            fullname: 1,
                            username: 1,
                            email: 1,
                            profilePicture: 1,
                        },
                    },
                ],
            },
        },
        { $unwind: { path: "$guestUserInfo", preserveNullAndEmptyArrays: true } },
        {
            $project: {
                isChannel: { $literal: false },
                channel: { $literal: "direct" },
                partner: {
                    _id: "$_id",
                    fullname: {
                        $ifNull: [
                            "$guestUserInfo.fullname",
                            { $ifNull: ["$guestUserInfo.username", "Guest"] },
                        ],
                    },
                    email: "$guestUserInfo.email",
                    companyRole: { $literal: "guest" },
                    profilePicture: "$guestUserInfo.profilePicture",
                    guestChannel: "$lastMessage.channel",
                    roomNumber: "$lastMessage.roomNumber",
                },
                lastMessage: {
                    _id: "$lastMessage._id",
                    content: "$lastMessage.content",
                    messageType: "$lastMessage.messageType",
                    createdAt: "$lastMessage.createdAt",
                    senderId: "$lastMessage.sender",
                    isRead: "$lastMessage.isRead",
                },
                unreadCount: 1,
            },
        },
    ]);

    // Merge direct staff chats and specific guest threads (deduplicated by partner._id)
    const byPartner = new Map();
    for (const conv of [...directConversations, ...guestUserConversations]) {
        const pid = String(conv.partner?._id || conv._id || "");
        if (!pid) continue;
        const existing = byPartner.get(pid);
        if (
            !existing ||
            new Date(conv.lastMessage?.createdAt || 0) > new Date(existing.lastMessage?.createdAt || 0)
        ) {
            byPartner.set(pid, conv);
        }
    }

    const allConversations = [...byPartner.values()].sort(
        (a, b) => new Date(b.lastMessage?.createdAt || 0) - new Date(a.lastMessage?.createdAt || 0)
    );

    return res.status(200).json({
        success: true,
        count: allConversations.length,
        data: allConversations,
    });
});

/**
 * Edit a message (only sender can edit within 15 minutes)
 * PUT /api/staff/messages/:messageId
 */
export const editMessage = asyncHandler(async (req, res) => {
    const { messageId } = req.params;
    const { content } = req.body;

    if (!content || content.trim().length === 0) {
        return res.status(400).json({
            success: false,
            message: "Content is required",
        });
    }

    const hotelId = await resolveHotelId(req, req.body?.hotelId);

    // Query-scoped by hotel for security (prevent cross-hotel message editing)
    const message = await Message.findOne({
        _id: messageId,
        hotel: hotelId
    });
    if (!message) {
        return res.status(404).json({
            success: false,
            message: "Message not found or access denied",
        });
    }

    // Only sender can edit their own message
    if (message.sender.toString() !== req.user._id.toString()) {
        return res.status(403).json({
            success: false,
            message: "You can only edit your own messages",
        });
    }

    // Check if message is already deleted
    if (message.isDeleted) {
        return res.status(400).json({
            success: false,
            message: "Cannot edit a deleted message",
        });
    }

    // Check if message is within 15 minutes (900000 ms)
    const fifteenMinutes = 15 * 60 * 1000;
    const messageAge = Date.now() - new Date(message.createdAt).getTime();
    if (messageAge > fifteenMinutes) {
        return res.status(400).json({
            success: false,
            message: "Messages can only be edited within 15 minutes",
        });
    }

    // Update message
    message.content = content.trim();
    message.isEdited = true;
    message.editedAt = new Date();
    await message.save();

    // Emit real-time update
    const io = getIO();
    if (io) {
        const payload = {
            _id: message._id,
            content: message.content,
            isEdited: true,
            editedAt: message.editedAt,
        };

        // Broadcast to appropriate room
        if (message.channel === "direct" && message.recipient) {
            io.to(`user-${message.recipient}`).emit("message-edited", payload);
            io.to(`user-${message.sender}`).emit("message-edited", payload);
        } else {
            const roomName = message.channel === "waiter"
                ? `hotel-${message.hotel}-waiters`
                : message.channel === "chef"
                    ? `hotel-${message.hotel}-chiefs`
                    : `hotel-${message.hotel}`;
            io.to(roomName).emit("message-edited", payload);
        }
    }

    return res.status(200).json({
        success: true,
        message: "Message edited successfully",
        data: message,
    });
});

/**
 * Delete a message (soft delete - marks as deleted)
 * DELETE /api/staff/messages/:messageId
 */
export const deleteMessage = asyncHandler(async (req, res) => {
    const { messageId } = req.params;

    const hotelId = await resolveHotelId(req, req.body?.hotelId);

    // Query-scoped by hotel for security (prevent cross-hotel message deletion)
    const message = await Message.findOne({
        _id: messageId,
        hotel: hotelId
    });
    if (!message) {
        return res.status(404).json({
            success: false,
            message: "Message not found or access denied",
        });
    }

    // Only sender can delete their own message
    if (message.sender.toString() !== req.user._id.toString()) {
        return res.status(403).json({
            success: false,
            message: "You can only delete your own messages",
        });
    }

    // Check if already deleted
    if (message.isDeleted) {
        return res.status(400).json({
            success: false,
            message: "Message is already deleted",
        });
    }

    // Soft delete
    message.isDeleted = true;
    message.deletedAt = new Date();
    message.deletedBy = req.user._id;
    message.content = "This message was deleted";
    await message.save();

    // Emit real-time update
    const io = getIO();
    if (io) {
        const payload = {
            _id: message._id,
            isDeleted: true,
            deletedAt: message.deletedAt,
            content: "This message was deleted",
        };

        // Broadcast to appropriate room
        if (message.channel === "direct" && message.recipient) {
            io.to(`user-${message.recipient}`).emit("message-deleted", payload);
            io.to(`user-${message.sender}`).emit("message-deleted", payload);
        } else {
            const roomName = message.channel === "waiter"
                ? `hotel-${message.hotel}-waiters`
                : message.channel === "chef"
                    ? `hotel-${message.hotel}-chiefs`
                    : `hotel-${message.hotel}`;
            io.to(roomName).emit("message-deleted", payload);
        }
    }

    return res.status(200).json({
        success: true,
        message: "Message deleted successfully",
    });
});

/**
 * Block a user
 * POST /api/staff/messages/block/:userId
 */
export const blockUser = asyncHandler(async (req, res) => {
    const { userId } = req.params;
    const { reason } = req.body;

    const hotelId = await resolveHotelId(req, req.body?.hotelId);

    // Cannot block yourself
    if (userId === req.user._id.toString()) {
        return res.status(400).json({
            success: false,
            message: "You cannot block yourself",
        });
    }

    // Check if user exists
    const userToBlock = await User.findById(userId);
    if (!userToBlock) {
        return res.status(404).json({
            success: false,
            message: "User not found",
        });
    }

    // Import BlockedUser model
    const { BlockedUser } = await import("../models/blockedUser.schema.js");

    // Check if already blocked
    const existingBlock = await BlockedUser.findOne({
        blocker: req.user._id,
        blocked: userId,
    });

    if (existingBlock) {
        return res.status(400).json({
            success: false,
            message: "User is already blocked",
        });
    }

    // Create block
    await BlockedUser.create({
        hotel: hotelId,
        blocker: req.user._id,
        blocked: userId,
        reason: reason || null,
    });

    return res.status(201).json({
        success: true,
        message: "User blocked successfully",
    });
});

/**
 * Unblock a user
 * DELETE /api/staff/messages/block/:userId
 */
export const unblockUser = asyncHandler(async (req, res) => {
    const { userId } = req.params;

    // Import BlockedUser model
    const { BlockedUser } = await import("../models/blockedUser.schema.js");

    const result = await BlockedUser.deleteOne({
        blocker: req.user._id,
        blocked: userId,
    });

    if (result.deletedCount === 0) {
        return res.status(404).json({
            success: false,
            message: "Block not found",
        });
    }

    return res.status(200).json({
        success: true,
        message: "User unblocked successfully",
    });
});

/**
 * Get blocked users list
 * GET /api/staff/messages/blocked
 */
export const getBlockedUsers = asyncHandler(async (req, res) => {
    // Import BlockedUser model
    const { BlockedUser } = await import("../models/blockedUser.schema.js");

    const blockedUsers = await BlockedUser.find({
        blocker: req.user._id,
    })
        .populate("blocked", "fullname email companyRole profilePicture")
        .sort({ createdAt: -1 });

    return res.status(200).json({
        success: true,
        count: blockedUsers.length,
        data: blockedUsers,
    });
});
