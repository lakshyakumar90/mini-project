const crypto = require('crypto');
const { redisClient: defaultRedis, isRedisReady } = require('../config/redis');

const DEFAULT_INSTANCE_ID = process.env.INSTANCE_ID || crypto.randomBytes(4).toString('hex');
const PRESENCE_TTL_SECONDS = 90;
const LAST_SEEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

// Local fallback map when Redis is unavailable: userId -> { socketIds: Set<string>, lastSeen: string | null }
const localPresenceMap = new Map();

const socketsKey = (userId) => `presence:sockets:${userId}`;
const lastSeenKey = (userId) => `presence:last_seen:${userId}`;

/**
 * Marks a socket as online for a user across single or multi-server deployments.
 * Uses a Redis Set per user with a sliding TTL so crashed servers never leave
 * ghost "online" users behind.
 */
const markSocketOnline = async (
  userId,
  socketId,
  { redis = defaultRedis, instanceId = DEFAULT_INSTANCE_ID } = {}
) => {
  const uid = String(userId);
  const member = `${instanceId}:${socketId}`;

  // Always maintain local tracking for immediate diagnostics / fallback
  if (!localPresenceMap.has(uid)) {
    localPresenceMap.set(uid, { status: 'online', socketIds: new Set(), lastSeen: null });
  }
  const local = localPresenceMap.get(uid);
  const localWasEmpty = local.socketIds.size === 0;
  local.status = 'online';
  local.socketIds.add(socketId);

  if (isRedisReady(redis)) {
    try {
      const pipeline = redis.multi();
      pipeline.sadd(socketsKey(uid), member);
      pipeline.expire(socketsKey(uid), PRESENCE_TTL_SECONDS);
      pipeline.scard(socketsKey(uid));
      const results = await pipeline.exec();
      const activeSocketCount = Number(results?.[2]?.[1] || 1);
      return {
        transitionedToOnline: activeSocketCount === 1,
        activeSocketCount
      };
    } catch {
      // Fallback to local
    }
  }

  return {
    transitionedToOnline: localWasEmpty,
    activeSocketCount: local.socketIds.size
  };
};

/**
 * Marks a socket as offline. In multi-server mode, only transitions the user to
 * offline when their distributed socket count across ALL servers drops to 0.
 */
const markSocketOffline = async (
  userId,
  socketId,
  { redis = defaultRedis, instanceId = DEFAULT_INSTANCE_ID } = {}
) => {
  const uid = String(userId);
  const member = `${instanceId}:${socketId}`;
  const nowIso = new Date().toISOString();

  const local = localPresenceMap.get(uid);
  if (local) {
    local.socketIds.delete(socketId);
    if (local.socketIds.size === 0) {
      local.status = 'offline';
      local.lastSeen = nowIso;
    }
  }

  if (isRedisReady(redis)) {
    try {
      const pipeline = redis.multi();
      pipeline.srem(socketsKey(uid), member);
      pipeline.scard(socketsKey(uid));
      const results = await pipeline.exec();
      const remaining = Number(results?.[1]?.[1] || 0);

      if (remaining === 0) {
        await redis.set(lastSeenKey(uid), nowIso, 'EX', LAST_SEEN_TTL_SECONDS);
        return {
          transitionedToOffline: true,
          lastSeen: nowIso,
          activeSocketCount: 0
        };
      }
      return {
        transitionedToOffline: false,
        lastSeen: null,
        activeSocketCount: remaining
      };
    } catch {
      // Fallback to local
    }
  }

  const remainingLocal = local ? local.socketIds.size : 0;
  return {
    transitionedToOffline: remainingLocal === 0,
    lastSeen: remainingLocal === 0 ? nowIso : null,
    activeSocketCount: remainingLocal
  };
};

/**
 * Refreshes the TTL on a user's active socket set (called on heartbeat / activity).
 */
const refreshHeartbeat = async (
  userId,
  socketId,
  { redis = defaultRedis, instanceId = DEFAULT_INSTANCE_ID } = {}
) => {
  if (!userId || !isRedisReady(redis)) return;
  const uid = String(userId);
  const member = `${instanceId}:${socketId}`;
  try {
    const pipeline = redis.multi();
    pipeline.sadd(socketsKey(uid), member);
    pipeline.expire(socketsKey(uid), PRESENCE_TTL_SECONDS);
    await pipeline.exec();
  } catch {
    // ignore
  }
};

/**
 * Returns true if the user has at least one active socket on ANY server.
 */
const isUserOnline = async (userId, { redis = defaultRedis } = {}) => {
  if (!userId) return false;
  const uid = String(userId);

  if (isRedisReady(redis)) {
    try {
      const count = await redis.scard(socketsKey(uid));
      return count > 0;
    } catch {
      // Fallback to local
    }
  }

  const local = localPresenceMap.get(uid);
  return Boolean(local && local.socketIds.size > 0);
};

/**
 * Batch presence lookup returning structured `{ status: 'online'|'offline', lastSeen }`
 * for each requested userId.
 */
const getUsersPresence = async (userIds = [], { redis = defaultRedis } = {}) => {
  const statusMap = {};
  const validIds = Array.isArray(userIds)
    ? Array.from(new Set(userIds.filter(Boolean).map((id) => id.toString())))
    : [];

  if (validIds.length === 0) return statusMap;

  if (isRedisReady(redis)) {
    try {
      const pipeline = redis.pipeline();
      validIds.forEach((uid) => {
        pipeline.scard(socketsKey(uid));
        pipeline.get(lastSeenKey(uid));
      });
      const results = await pipeline.exec();
      validIds.forEach((uid, idx) => {
        const count = Number(results?.[idx * 2]?.[1] || 0);
        const lastSeen = results?.[idx * 2 + 1]?.[1] || null;
        statusMap[uid] = {
          status: count > 0 ? 'online' : 'offline',
          lastSeen: count > 0 ? null : lastSeen
        };
      });
      return statusMap;
    } catch {
      // Fallback to local
    }
  }

  validIds.forEach((uid) => {
    const local = localPresenceMap.get(uid);
    const online = Boolean(local && local.socketIds.size > 0);
    statusMap[uid] = {
      status: online ? 'online' : 'offline',
      lastSeen: online ? null : local?.lastSeen || null
    };
  });
  return statusMap;
};

const clearLocalPresence = () => {
  localPresenceMap.clear();
};

module.exports = {
  DEFAULT_INSTANCE_ID,
  PRESENCE_TTL_SECONDS,
  localPresenceMap,
  markSocketOnline,
  markSocketOffline,
  refreshHeartbeat,
  isUserOnline,
  getUsersPresence,
  clearLocalPresence
};
