import { useEffect, useState } from 'react';
import { getPaymentGatewayConfig } from '../api/services/publicBooking.service';

// Online payment methods the server has switched on (eSewa, Khalti).
// Public pages list only these, so they never promise a method the
// booking form cannot offer. Fetched once per page load and shared.
let cached = null;
let pending = null;

const load = () => {
  if (cached) return Promise.resolve(cached);
  if (!pending) {
    pending = getPaymentGatewayConfig()
      .then(({ data }) => {
        const methods = [];
        if (data?.esewa?.enabled) methods.push('eSewa');
        if (data?.khalti?.enabled) methods.push('Khalti');
        cached = methods;
        return methods;
      })
      .catch(() => {
        pending = null;
        return [];
      });
  }
  return pending;
};

// Joins names as "eSewa and Khalti".
export const listMethods = (methods) => {
  const names = [...methods];
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};

export const usePaymentMethods = () => {
  const [methods, setMethods] = useState(cached);
  useEffect(() => {
    let alive = true;
    load().then((m) => { if (alive) setMethods(m); });
    return () => { alive = false; };
  }, []);
  // null while loading, then an array (possibly empty).
  return methods;
};

export default usePaymentMethods;
