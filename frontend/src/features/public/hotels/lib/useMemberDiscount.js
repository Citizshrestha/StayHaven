import { getGuestAccessToken } from '../../../../core/utils/authSession';
import { useEffect, useState } from 'react';
import { getMyMembership } from '../../../../core/api/services/membership.service';

// The signed-in guest's membership discount, for previewing a booking price.
// The server applies it again when the booking is created, so this only decides
// what is shown. Anyone who is not a signed-in guest simply gets no discount.
// One request per page load is shared by every component that asks.
let cache = { userId: null, promise: null };

const load = (userId) => {
  if (cache.userId !== userId || !cache.promise) {
    cache = {
      userId,
      promise: getMyMembership()
        .then((res) => res?.data?.discount || null)
        .catch(() => {
          cache = { userId: null, promise: null }; // retry next time, show full price now
          return null;
        }),
    };
  }
  return cache.promise;
};

export const useMemberDiscount = () => {
  const [discount, setDiscount] = useState(null);
  useEffect(() => {
    const userId = localStorage.getItem('userId');
    if (!getGuestAccessToken() || !userId || localStorage.getItem('role') !== 'guest') {
      setDiscount(null);
      return undefined;
    }
    let active = true;
    load(userId).then((value) => { if (active) setDiscount(value); });
    return () => { active = false; };
  }, []);
  return discount;
};
