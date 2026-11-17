import { useEffect, useState } from 'react';
import { getPublicStats } from '../api/services/content.service';

// Live site figures (hotels, cities, guests, rating). Shared by every page in
// the tab and refreshed at most every five minutes, matching the server cache.
const TTL_MS = 5 * 60 * 1000;
let cached = null;
let cachedAt = 0;
let inflight = null;

const load = () => {
  if (cached && Date.now() - cachedAt < TTL_MS) return Promise.resolve(cached);
  if (!inflight) {
    inflight = getPublicStats()
      .then((res) => {
        cached = res?.data?.data || null;
        cachedAt = Date.now();
        return cached;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
};

export const usePublicStats = () => {
  const [stats, setStats] = useState(cached);
  const [loading, setLoading] = useState(!cached);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    load()
      .then((value) => {
        if (alive) setStats(value);
      })
      .catch((err) => {
        if (alive) setError(err);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  return { stats, loading, error };
};

/** 1234 → "1,234". Returns null for missing values so callers can hide the figure. */
export const formatCount = (value) => (Number.isFinite(value) ? value.toLocaleString('en-US') : null);

export default usePublicStats;
