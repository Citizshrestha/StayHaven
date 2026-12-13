// Keep connection strings out of exceptions and logs, including URL parser errors.
export function redisOptions(env = process.env) {
  if (!env.REDIS_URL && env.NODE_ENV !== 'production') return null;
  try {
    const url = new URL(env.REDIS_URL);
    if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname ||
        url.search || url.hash || !/^\/(\d+)?$|^$/.test(url.pathname)) throw new Error();
    const password = decodeURIComponent(url.password) || env.REDIS_PASSWORD;
    if (env.NODE_ENV === 'production' && !password?.trim()) throw new Error();
    const username = decodeURIComponent(url.username);
    // node-redis builds its own credentials provider when a URL contains a username.
    url.username = '';
    url.password = '';
    return { url: url.href, username: username || undefined, password };
  } catch {
    throw new Error('Configure an authenticated REDIS_URL (redis:// or rediss://) for rate limiting.');
  }
}
