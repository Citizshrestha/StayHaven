import { useEffect, useState } from 'react';
import axiosClient from '../../core/api/client';
import { getActiveHotelId } from '../../core/utils/authSession';

// One request per hotel per page load, shared by every sidebar that asks.
const cache = new Map();

const load = (hotelId) => {
  const key = hotelId || 'default';
  if (!cache.has(key)) {
    cache.set(key, axiosClient.get('/api/v1/staff/hotel-brand', { params: hotelId ? { hotel: hotelId } : {}, timeout: 10000 })
      .then((r) => r.data?.data || null)
      .catch(() => { cache.delete(key); return null; }));
  }
  return cache.get(key);
};

/** Lets a sidebar show a new logo right after the hotel admin changes it. */
export const forgetHotelBrand = () => cache.clear();

/**
 * The hotel a staff member works at: { name, logo, city }. Starts from what the
 * sign-in already knows (`fallback`) and fills in the logo from the server.
 */
export function useHotelBrand(fallback = null) {
  const hotelId = getActiveHotelId();
  const [brand, setBrand] = useState(() => (fallback?.name ? { name: fallback.name, logo: fallback.logo || '', city: fallback.city || '' } : null));
  useEffect(() => {
    let alive = true;
    load(hotelId).then((data) => { if (alive && data) setBrand(data); });
    return () => { alive = false; };
  }, [hotelId]);
  return brand;
}
