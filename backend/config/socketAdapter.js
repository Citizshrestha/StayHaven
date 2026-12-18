import { createAdapter } from '@socket.io/redis-adapter';
import { createClient } from 'redis';
import { redisOptions } from '../utils/rateLimitConfig.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('SocketRedis');
const key = 'stayhaven:io';

// Dedicated connections. Never subscribe on the rate limiter's command client.
// The returned handles belong to one HTTP server, including during shutdown.
export async function startSocketAdapter(io, env = process.env) {
  const options = redisOptions(env);
  if (!options) return null; // single-process development without Redis

  let running = false;
  let stopping = false;
  const failed = () => {
    if (!stopping) logger.warn('Redis socket relay unavailable');
  };
  const pub = createClient({
    ...options,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 2000,
    commandOptions: { timeout: 3000 },
    socket: {
      connectTimeout: 5000,
      reconnectStrategy: retries => !running && retries >= 2 ? false : Math.min(5000, 250 * (retries + 1)),
    },
  });
  const sub = pub.duplicate();
  const stop = () => {
    stopping = true;
    for (const client of [pub, sub]) if (client.isOpen) client.destroy();
  };
  pub.on('error', failed);
  sub.on('error', failed);
  try {
    await Promise.all([pub.connect(), sub.connect()]);
    // Adapter 8 calls these async methods without awaiting their promises.
    // Await initial subscriptions before listening. During outages, dropped
    // broadcasts must not cause an unhandled rejection or replay stale events.
    const subscriptions = [];
    for (const [client, methods] of [[pub, ['publish']], [sub, ['pSubscribe', 'subscribe', 'pUnsubscribe', 'unsubscribe']]]) {
      for (const method of methods) {
        const command = client[method].bind(client);
        client[method] = (...args) => {
          const result = command(...args);
          result.catch(failed);
          if (!running) subscriptions.push(result);
          return result;
        };
      }
    }
    io.adapter(createAdapter(pub, sub, { key }));
    await Promise.all(subscriptions);
    // A no-op control message verifies PUBLISH permission and an active subscriber.
    if (!await pub.publish(key + '-request#/#', '{}')) throw new Error();
    running = true;
    return { stop, ready: () => pub.isReady && sub.isReady };
  } catch {
    stop();
    throw new Error('Redis socket relay startup failed. Check credentials and Pub/Sub permissions.');
  }
}
