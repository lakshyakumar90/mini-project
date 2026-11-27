const { redisClient, isRedisReady } = require('../config/redis');

/**
 * Lightweight Redis cache-aside helper with silent graceful degradation
 * when Redis is unavailable.
 */
const getCached = async (key) => {
  if (!isRedisReady()) return null;
  try {
    const raw = await redisClient.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

const setCached = async (key, value, ttlSeconds = 60) => {
  if (!isRedisReady()) return false;
  try {
    await redisClient.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    return true;
  } catch {
    return false;
  }
};

const invalidateCache = async (...keys) => {
  if (!isRedisReady() || keys.length === 0) return false;
  try {
    await redisClient.del(...keys);
    return true;
  } catch {
    return false;
  }
};

const invalidatePrefix = async (prefix) => {
  if (!isRedisReady() || !prefix) return false;
  try {
    const stream = redisClient.scanStream({ match: `${prefix}*`, count: 100 });
    const keysToDelete = [];
    for await (const batch of stream) {
      if (batch.length) keysToDelete.push(...batch);
    }
    if (keysToDelete.length > 0) {
      await redisClient.del(...keysToDelete);
    }
    return true;
  } catch {
    return false;
  }
};

module.exports = {
  getCached,
  setCached,
  invalidateCache,
  invalidatePrefix
};
