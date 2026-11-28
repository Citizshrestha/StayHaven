import { useEffect, useRef } from 'react';
import { useSocket } from '../../../../core/context/SocketContext';

/**
 * Calls onUpdate({ userId, email, avatarUrl }) when a guest changes their
 * profile photo, so open screens show the new one without a refresh.
 */
export default function useGuestPhotoUpdates(onUpdate) {
  const { subscribe } = useSocket() || {};
  const handler = useRef(onUpdate);
  useEffect(() => { handler.current = onUpdate; }, [onUpdate]);
  useEffect(() => {
    if (!subscribe) return undefined;
    return subscribe('guest-photo', (data) => {
      if (data && (data.email || data.userId)) handler.current?.(data);
    });
  }, [subscribe]);
}

// True when a row belongs to the guest in a "guest-photo" update.
export const isSameGuest = (update, { email, userId } = {}) => Boolean(
  (update.userId && userId && String(update.userId) === String(userId))
  || (update.email && email && String(update.email).toLowerCase() === String(email).toLowerCase()),
);
