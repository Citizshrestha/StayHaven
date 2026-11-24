// Resolve which MessagingPanel chatbox a message notification belongs to.

const CHANNEL_LABEL_TO_ID = {
  waiter: 'waiter',
  waiters: 'waiter',
  chef: 'chef',
  kitchen: 'chef',
  receptionist: 'receptionist',
  reception: 'receptionist',
  'front desk': 'reception',
  'room service': 'room-service',
  'room-service': 'room-service',
  all: 'all',
  'all staff': 'all',
  broadcast: 'all',
};

const GUEST_CHANNELS = new Set(['reception', 'room-service']);

const normalizeChannel = (raw) => {
  if (!raw) return null;
  const key = String(raw).trim().toLowerCase();
  return CHANNEL_LABEL_TO_ID[key] || null;
};

export const isWaiterCallNotification = (notification = {}) => {
  const type = String(notification.type || '').toLowerCase();
  if (type === 'waiter_call' || type === 'call' || notification.callId || notification.payload?.callId) {
    return true;
  }
  const text = `${notification.title || ''} ${notification.message || ''}`.toLowerCase();
  return text.includes('priority request') && !notification.payload?.channel && !notification.payload?.messageId;
};

export const isMessageNotification = (notification = {}) => {
  if (!notification || typeof notification !== 'object') return false;
  if (isWaiterCallNotification(notification)) return false;

  const type = String(notification.type || '').toLowerCase();
  if (type === 'message') return true;

  const payload = notification.payload || {};
  if (payload.channel || payload.messageId || payload.guestUser) return true;

  const title = String(notification.title || '');
  if (!notification.orderId && !notification.status) {
    if (title.includes(' in #') || title.includes('·') || /^new message\b/i.test(title.trim())) {
      return true;
    }
  }
  return false;
};

export const resolveMessageChatTarget = (notification = {}) => {
  if (!notification || typeof notification !== 'object') {
    return { type: 'list' };
  }

  const payload = notification.payload || {};
  const sender = notification.sender && typeof notification.sender === 'object' ? notification.sender : null;
  const title = String(notification.title || '').trim();
  const rawChannel = payload.channel ? String(payload.channel).trim().toLowerCase() : null;

  const senderId =
    payload.guestUser ||
    sender?._id ||
    notification.senderId ||
    payload.senderId ||
    null;

  // Extract a readable sender name from sender object, payload, or notification title
  const parseTitleSender = () => {
    if (/^new message from\s+/i.test(title)) {
      return title.replace(/^new message from\s+/i, '').trim();
    }
    if (title.includes('·')) {
      return title.split('·')[0].trim();
    }
    if (title.includes(' in #')) {
      return title.split(' in #')[0].trim();
    }
    return '';
  };

  const senderName =
    sender?.fullname ||
    payload.senderName ||
    parseTitleSender() ||
    '';

  const profilePicture = sender?.profilePicture || payload.senderProfilePicture || null;
  const companyRole = sender?.companyRole || payload.senderRole || '';

  // 1. Guest-scoped channel message (reception / room-service with a specific guestUser)
  if (rawChannel && GUEST_CHANNELS.has(rawChannel) && payload.guestUser) {
    return {
      type: 'direct',
      contact: {
        _id: String(payload.guestUser),
        fullname: senderName || 'Guest',
        profilePicture,
        companyRole: 'guest',
        guestChannel: rawChannel,
      },
    };
  }

  // 2. Direct message between staff members
  if (rawChannel === 'direct' || /^new message from\s+/i.test(title)) {
    if (senderId || senderName) {
      return {
        type: 'direct',
        contact: {
          ...(senderId ? { _id: String(senderId) } : {}),
          fullname: senderName || 'Staff',
          profilePicture,
          companyRole,
        },
      };
    }
    return { type: 'list' };
  }

  // 3. Team channel message (explicit payload.channel or parsed from "Sender in #Channel")
  let channelId = rawChannel ? normalizeChannel(rawChannel) || rawChannel : null;
  if (!channelId && title.includes(' in #')) {
    const channelLabel = title.split(' in #')[1];
    channelId = normalizeChannel(channelLabel);
  }
  if (!channelId && title.includes('·')) {
    const areaLabel = title.split('·')[1];
    const parsedGuestChannel = normalizeChannel(areaLabel);
    if (parsedGuestChannel && GUEST_CHANNELS.has(parsedGuestChannel)) {
      if (senderId || senderName) {
        return {
          type: 'direct',
          contact: {
            ...(senderId ? { _id: String(senderId) } : {}),
            fullname: senderName || 'Guest',
            profilePicture,
            companyRole: 'guest',
            guestChannel: parsedGuestChannel,
          },
        };
      }
      channelId = parsedGuestChannel;
    }
  }

  if (channelId) {
    return {
      type: 'channel',
      channel: channelId,
    };
  }

  // 4. Fallback: if we still have a sender, open direct chat; otherwise open chats list
  if (senderId) {
    return {
      type: 'direct',
      contact: {
        _id: String(senderId),
        fullname: senderName || 'Staff',
        profilePicture,
        companyRole,
      },
    };
  }

  return { type: 'list' };
};
