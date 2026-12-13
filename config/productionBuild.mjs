export function validateProductionBuild(env, options = {}) {
  for (const [key, value] of Object.entries(env)) {
    if (value && key.startsWith('VITE_') && /SECRET|PASSWORD|PRIVATE_KEY/i.test(key)) {
      throw new Error(key + ' is a server secret and must not be exposed in a browser build');
    }
  }
  const base = env.VITE_API_BASE_URL;
  if (!base) throw new Error('VITE_API_BASE_URL must explicitly identify the deployed API');
  const origins = {};
  for (const key of ['VITE_API_BASE_URL', 'VITE_API_URL', 'VITE_SOCKET_URL']) {
    if (!env[key]) continue;
    let url;
    try { url = new URL(env[key]); } catch { throw new Error(key + ' must be an absolute URL'); }
    // These hosts also become literal CSP sources in the Nginx configuration.
    if (!/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])$/i.test(url.hostname) || /\s/.test(env[key])) {
      throw new Error(key + ' must specify one exact host');
    }
    if (url.username || url.password || url.search || url.hash) throw new Error(key + ' must not contain credentials, query parameters or fragments');
    const local = ['localhost','127.0.0.1','[::1]','0.0.0.0'].includes(url.hostname);
    if (!options.allowLocalApi && (url.protocol !== 'https:' || local)) throw new Error(key + ' must use a non-local HTTPS URL for deployment');
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error(key + ' must use HTTP(S)');
    if (key !== 'VITE_API_URL' && url.pathname !== '/') throw new Error(key + ' must be an origin without an API path');
    origins[key] = url.origin;
  }
  const api = origins.VITE_API_BASE_URL;
  if (origins.VITE_API_URL && origins.VITE_API_URL !== api) {
    throw new Error('VITE_API_URL must use the VITE_API_BASE_URL origin');
  }
  // Socket.IO uses both HTTP polling and WebSocket, including on the same host.
  const socket = origins.VITE_SOCKET_URL || api;
  return [...new Set([api, socket, socket.replace(/^http/, 'ws')])];
}
