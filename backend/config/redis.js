const Redis = require('ioredis');

const getRedisUrl = () =>
  process.env.REDIS_URI || process.env.REDIS_URL || 'redis://localhost:6379';

const buildRedisOptions = (overrides = {}) => ({
  maxRetriesPerRequest: null,
  enableReadyCheck: true,
  lazyConnect: true,
  retryStrategy(times) {
    if (process.env.NODE_ENV === 'test' && times > 2) return null;
    if (times > 5) {
      if (process.env.NODE_ENV !== 'test') {
        console.warn('⚠️ Redis connection retries exceeded limit. Running in local fallback mode without Redis.');
      }
      return null;
    }
    return Math.min(times * 200, 2000);
  },
  ...overrides
});

/**
 * Factory to create an independent Redis client (useful for multi-server
 * tests or dedicated pub/sub connections).
 */
const createRedisClient = (url = getRedisUrl(), overrides = {}) => {
  const client = new Redis(url, buildRedisOptions(overrides));
  client.on('error', (err) => {
    if (err.code !== 'ECONNREFUSED' && process.env.NODE_ENV !== 'test') {
      console.error('❌ Redis Error:', err.message);
    }
  });
  return client;
};

const redisClient = createRedisClient();
const pubClient = createRedisClient();
const subClient = createRedisClient();

redisClient.on('ready', () => {
  if (process.env.NODE_ENV !== 'test') {
    console.log('✅ Redis Connected & Ready');
  }
});

const isRedisReady = (client = redisClient) => Boolean(client && client.status === 'ready');
const arePubSubReady = (pub = pubClient, sub = subClient) =>
  isRedisReady(pub) && isRedisReady(sub);

const connectRedis = async () => {
  try {
    const clients = [redisClient, pubClient, subClient].filter(
      (c) => c.status === 'wait' || c.status === 'close' || c.status === 'end'
    );
    await Promise.all(clients.map((c) => c.connect()));
    return true;
  } catch {
    if (process.env.NODE_ENV !== 'test') {
      console.warn('⚠️ Redis not available or connection refused. Continuing in local fallback mode.');
    }
    return false;
  }
};

const disconnectRedis = async () => {
  const clients = [redisClient, pubClient, subClient];
  await Promise.allSettled(
    clients.map((c) => {
      if (c.status === 'ready' || c.status === 'connect' || c.status === 'connecting') {
        return c.quit();
      }
      c.disconnect();
      return Promise.resolve();
    })
  );
};

// Auto-connect outside test environments so tests control lifecycle explicitly
if (process.env.NODE_ENV !== 'test') {
  connectRedis();
}

module.exports = {
  redisClient,
  pubClient,
  subClient,
  createRedisClient,
  isRedisReady,
  arePubSubReady,
  connectRedis,
  disconnectRedis
};
