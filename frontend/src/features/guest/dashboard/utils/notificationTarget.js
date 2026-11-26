// Where a guest notification opens. Only ever a path inside the portal:
// actionUrl is server data. Staff replies sent before the server set
// actionUrl still open the chat.
export const safePortalPath = (url) => (typeof url === 'string' && /^\/guest-dashboard(\/[\w-]*)*$/.test(url) ? url : null);

export const notificationTarget = (n) => safePortalPath(n?.actionUrl) || (n?.type === 'message' ? '/guest-dashboard/chat' : null);
