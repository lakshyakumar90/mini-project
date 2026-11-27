const rateLimit = require('express-rate-limit');
const { redisClient, isRedisReady } = require('../config/redis');

/**
 * Custom lightweight Redis store for express-rate-limit built directly on ioredis.
 * Shares rate-limit counters across horizontally scaled backend instances using
 * atomic INCR + PEXPIRE, and falls back gracefully to an in-memory map if Redis
 * is temporarily unreachable.
 */
class HybridRedisStore {
  constructor(prefix = 'rl:', windowMs = 60000) {
    this.prefix = prefix;
    this.windowMs = windowMs;
    this.localFallback = new Map();
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  _incrementLocal(key) {
    const now = Date.now();
    const existing = this.localFallback.get(key);
    if (!existing || existing.resetAt <= now) {
      const entry = { count: 1, resetAt: now + this.windowMs };
      this.localFallback.set(key, entry);
      return { totalHits: 1, resetTime: new Date(entry.resetAt) };
    }
    existing.count += 1;
    return { totalHits: existing.count, resetTime: new Date(existing.resetAt) };
  }

  async increment(key) {
    const redisKey = `${this.prefix}${key}`;
    if (!isRedisReady()) {
      return this._incrementLocal(redisKey);
    }

    try {
      const totalHits = await redisClient.incr(redisKey);
      let pttl = await redisClient.pttl(redisKey);
      if (totalHits === 1 || pttl < 0) {
        await redisClient.pexpire(redisKey, this.windowMs);
        pttl = this.windowMs;
      }
      return {
        totalHits,
        resetTime: new Date(Date.now() + Math.max(pttl, 0))
      };
    } catch {
      return this._incrementLocal(redisKey);
    }
  }

  async decrement(key) {
    const redisKey = `${this.prefix}${key}`;
    if (!isRedisReady()) {
      const entry = this.localFallback.get(redisKey);
      if (entry && entry.count > 0) entry.count -= 1;
      return;
    }
    try {
      await redisClient.decr(redisKey);
    } catch {
      // ignore
    }
  }

  async resetKey(key) {
    const redisKey = `${this.prefix}${key}`;
    this.localFallback.delete(redisKey);
    if (isRedisReady()) {
      try {
        await redisClient.del(redisKey);
      } catch {
        // ignore
      }
    }
  }
}

// Helper to format standard JSON error response when rate limit is hit
const createLimiter = (windowMs, max, message, prefix = 'rl:general:') => {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    store: new HybridRedisStore(prefix, windowMs),
    skip: () => process.env.NODE_ENV === 'test' && process.env.ENABLE_RATE_LIMIT_TEST !== 'true',
    message: {
      success: false,
      message: message || 'Too many requests from this IP, please try again later.'
    }
  });
};

// Auth endpoints (login, signup, OAuth sync) - 15 attempts per 15 minutes
const authLimiter = createLimiter(
  15 * 60 * 1000,
  15,
  'Too many login/register attempts from this IP, please try again after 15 minutes.',
  'rl:auth:'
);

// Connection requests - 30 requests per hour
const connectionLimiter = createLimiter(
  60 * 60 * 1000,
  30,
  'Connection request limit reached. Please try again later.',
  'rl:conn:'
);

// Search endpoints - 60 requests per 5 minutes
const searchLimiter = createLimiter(
  5 * 60 * 1000,
  60,
  'Search rate limit exceeded. Please slow down.',
  'rl:search:'
);

// Post creation - 20 posts per hour
const postLimiter = createLimiter(
  60 * 60 * 1000,
  20,
  'You are posting too frequently. Please try again later.',
  'rl:post:'
);

// Job/Gig posting - 10 jobs per hour
const jobLimiter = createLimiter(
  60 * 60 * 1000,
  10,
  'Job posting limit exceeded. Please try again later.',
  'rl:job:'
);

// Contact form - 5 submissions per 15 minutes (prevents email spam/relay abuse)
const contactLimiter = createLimiter(
  15 * 60 * 1000,
  5,
  'Too many contact form submissions. Please try again later.',
  'rl:contact:'
);

// Direct messaging REST API - 60 messages per minute
const messageLimiter = createLimiter(
  60 * 1000,
  60,
  'Message rate limit exceeded. Please slow down.',
  'rl:msg:'
);

module.exports = {
  HybridRedisStore,
  createLimiter,
  authLimiter,
  connectionLimiter,
  searchLimiter,
  postLimiter,
  jobLimiter,
  contactLimiter,
  messageLimiter
};
