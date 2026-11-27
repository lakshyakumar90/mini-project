const { Server } = require('socket.io');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const Chat = require('../models/Chat');
const Connection = require('../models/Connection');
const Notification = require('../models/Notification');
const Job = require('../models/Job');
const {
  pubClient: defaultPubClient,
  subClient: defaultSubClient,
  redisClient: defaultRedisClient,
  arePubSubReady
} = require('../config/redis');
const { createAdapter } = require('@socket.io/redis-adapter');
const { isOriginAllowed, isValidObjectId } = require('./sanitize');
const presence = require('./presence');

let ioInstance = null;
let currentAdapterMode = 'memory';

const getSecretRoomId = (userId, targetUserId) => {
  return crypto
    .createHash('sha256')
    .update([String(userId), String(targetUserId)].sort().join('$'))
    .digest('hex');
};

const getIO = () => ioInstance;
const getAdapterStatus = () => currentAdapterMode;

/**
 * Parses a named cookie from a raw HTTP Cookie header string.
 */
const parseCookie = (cookieHeader, name) => {
  if (!cookieHeader || typeof cookieHeader !== 'string') return null;
  const cookies = cookieHeader.split(';');
  for (const part of cookies) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
};

/**
 * Extracts JWT from Socket.IO handshake (auth.token, Authorization header, or jwt cookie).
 */
const extractSocketToken = (socket) => {
  if (socket.handshake?.auth?.token) {
    return socket.handshake.auth.token;
  }
  const authHeader = socket.handshake?.headers?.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  const cookieToken = parseCookie(socket.handshake?.headers?.cookie, 'jwt');
  if (cookieToken && cookieToken !== 'logged_out') {
    return cookieToken;
  }
  return null;
};

/**
 * Checks whether senderStr is permitted to message receiverStr.
 */
const canUsersMessage = async (senderStr, receiverStr, existingChat = null) => {
  if (existingChat) return true;

  const connection = await Connection.findOne({
    $or: [
      { requester: senderStr, recipient: receiverStr, status: 'accepted' },
      { requester: receiverStr, recipient: senderStr, status: 'accepted' }
    ]
  }).lean();
  if (connection) return true;

  const job = await Job.findOne({
    $or: [
      { postedBy: senderStr, 'applications.applicant': receiverStr },
      { postedBy: receiverStr, 'applications.applicant': senderStr }
    ],
    'applications.status': { $in: ['pending', 'reviewed', 'accepted'] }
  }).lean();
  return Boolean(job);
};

/**
 * Simple per-socket sliding-window rate limiter to stop event flooding.
 */
const createSocketRateLimiter = (maxEvents = 30, windowMs = 10000) => {
  const timestamps = [];
  return () => {
    const now = Date.now();
    while (timestamps.length > 0 && now - timestamps[0] > windowMs) {
      timestamps.shift();
    }
    if (timestamps.length >= maxEvents) return false;
    timestamps.push(now);
    return true;
  };
};

const initializeSocket = (server, options = {}) => {
  const pub = options.pubClient || defaultPubClient;
  const sub = options.subClient || defaultSubClient;
  const redis = options.redisClient || defaultRedisClient;
  const instanceId = options.instanceId || presence.DEFAULT_INSTANCE_ID;

  const io = new Server(server, {
    path: '/socket.io/',
    cors: {
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) return callback(null, true);
        return callback(new Error(`CORS: Origin "${origin}" is not allowed`));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS']
    },
    transports: ['websocket', 'polling'],
    pingTimeout: 60000,
    pingInterval: 25000
  });

  if (!options.isolated) {
    ioInstance = io;
    currentAdapterMode = 'memory';
  }

  // Dual-ready Redis Pub/Sub adapter attachment with single-attach guard
  let adapterAttached = false;
  const attachRedisAdapter = () => {
    if (adapterAttached) return;
    if (arePubSubReady(pub, sub)) {
      try {
        io.adapter(createAdapter(pub, sub));
        adapterAttached = true;
        if (!options.isolated) {
          currentAdapterMode = 'redis';
        }
        io._adapterMode = 'redis';
        if (process.env.NODE_ENV !== 'test') {
          console.log(`✅ Socket.io Redis Pub/Sub Adapter attached [${instanceId}]`);
        }
      } catch (err) {
        if (process.env.NODE_ENV !== 'test') {
          console.warn('⚠️ Could not attach Socket.io Redis Adapter:', err.message);
        }
      }
    }
  };

  io._adapterMode = 'memory';
  if (arePubSubReady(pub, sub)) {
    attachRedisAdapter();
  } else {
    pub.on('ready', attachRedisAdapter);
    sub.on('ready', attachRedisAdapter);
  }

  // Mandatory JWT Handshake Authentication Middleware
  io.use((socket, next) => {
    try {
      const token = extractSocketToken(socket);
      if (!token) {
        return next(new Error('Authentication required'));
      }
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      if (!decoded || !decoded.id) {
        return next(new Error('Invalid authentication token'));
      }
      const verifiedUserId = String(decoded.id);
      socket.data.userId = verifiedUserId;
      socket.userId = verifiedUserId;
      return next();
    } catch {
      return next(new Error('Invalid or expired authentication token'));
    }
  });

  io.engine.on('connection_error', (err) => {
    if (process.env.NODE_ENV !== 'test') {
      console.warn('⚠️ Socket.io connection_error:', err.code, err.message);
    }
  });

  const broadcastPresenceToConnections = async (userId, payload) => {
    try {
      const connections = await Connection.find({
        $or: [
          { requester: userId, status: 'accepted' },
          { recipient: userId, status: 'accepted' }
        ]
      }).lean();

      connections.forEach((conn) => {
        const friendId =
          conn.requester.toString() === userId
            ? conn.recipient.toString()
            : conn.requester.toString();
        io.to(friendId).emit('user_status_change', payload);
      });
    } catch (err) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('Error broadcasting presence:', err.message);
      }
    }
  };

  io.on('connection', async (socket) => {
    const userId = socket.data.userId;
    const allowMessageEvent = createSocketRateLimiter(30, 10000);

    // Immediately bind authenticated user to their private room
    socket.join(userId);

    // Mark distributed presence online
    const { transitionedToOnline } = await presence.markSocketOnline(userId, socket.id, {
      redis,
      instanceId
    });
    if (transitionedToOnline) {
      broadcastPresenceToConnections(userId, { userId, status: 'online' });
    }

    // Backward-compatible register_user: never trusts client-supplied userId
    socket.on('register_user', (claimedUserId, ack) => {
      if (claimedUserId && String(claimedUserId) !== userId) {
        socket.emit('auth_error', { error: 'Cannot register as another user' });
        if (typeof ack === 'function') ack({ success: false, error: 'Unauthorized userId' });
        return;
      }
      socket.join(userId);
      if (typeof ack === 'function') ack({ success: true, userId });
    });

    // Heartbeat to keep distributed Redis presence TTL fresh
    socket.on('presence_heartbeat', () => {
      presence.refreshHeartbeat(userId, socket.id, { redis, instanceId });
    });

    // Batch online/last-seen presence lookup
    socket.on('get_users_status', async (userIds = [], callback) => {
      if (typeof callback !== 'function') return;
      const statusMap = await presence.getUsersPresence(userIds, { redis });
      callback(statusMap);
    });

    // Typing indicators (sender always derived from verified socket.data.userId)
    socket.on('typing_start', ({ receiverId, chatId } = {}) => {
      if (!receiverId) return;
      io.to(String(receiverId)).emit('typing_start', {
        senderId: userId,
        chatId: chatId || userId
      });
    });

    socket.on('typing_stop', ({ receiverId, chatId } = {}) => {
      if (!receiverId) return;
      io.to(String(receiverId)).emit('typing_stop', {
        senderId: userId,
        chatId: chatId || userId
      });
    });

    // Restrict join_room to the user's own room only
    socket.on('join_room', (roomId) => {
      if (!roomId || String(roomId) !== userId) {
        socket.emit('auth_error', { error: 'Unauthorized room access' });
        return;
      }
      socket.join(userId);
    });

    // Join deterministic 1:1 chat room using verified userId
    socket.on('join_chat', ({ targetUserId } = {}) => {
      if (targetUserId && isValidObjectId(targetUserId)) {
        const roomId = getSecretRoomId(userId, String(targetUserId));
        socket.join(roomId);
      }
    });

    // Handle sending messages with auth, idempotency, atomic DB write, and cross-server delivery
    socket.on('send_message', async (data = {}) => {
      const tempId = data.tempId || data._id || null;
      const receiverStr = data.receiver ? String(data.receiver) : '';

      try {
        if (!allowMessageEvent()) {
          socket.emit('message_error', {
            error: 'You are sending messages too fast. Please slow down.',
            tempId,
            chatId: receiverStr
          });
          return;
        }

        // Prevent sender spoofing
        if (data.sender && String(data.sender) !== userId) {
          socket.emit('message_error', {
            error: 'Unauthorized sender identity',
            tempId,
            chatId: receiverStr
          });
          return;
        }

        const content = typeof data.content === 'string' ? data.content.trim() : '';
        if (!receiverStr || !isValidObjectId(receiverStr) || receiverStr === userId || !content) {
          socket.emit('message_error', {
            error: 'Invalid message payload',
            tempId,
            chatId: receiverStr
          });
          return;
        }

        if (content.length > 5000) {
          socket.emit('message_error', {
            error: 'Message exceeds maximum length of 5000 characters',
            tempId,
            chatId: receiverStr
          });
          return;
        }

        const existingChat = await Chat.findOne(
          { participants: { $all: [userId, receiverStr] } },
          { _id: 1, participants: 1 }
        ).lean();

        const allowed = await canUsersMessage(userId, receiverStr, existingChat);
        if (!allowed) {
          socket.emit('message_error', {
            error: 'You can only message connections or job applicants/posters',
            tempId,
            chatId: receiverStr
          });
          return;
        }

        // Idempotency check if client supplied a clientMessageId / tempId
        const clientMessageId = data.clientMessageId || (typeof tempId === 'string' ? tempId : undefined);
        if (clientMessageId && existingChat) {
          const dupChat = await Chat.findOne(
            { _id: existingChat._id, 'messages.clientMessageId': clientMessageId },
            { 'messages.$': 1 }
          ).lean();
          const existingMsg = dupChat?.messages?.[0];
          if (existingMsg) {
            socket.emit('message_sent', {
              _id: existingMsg._id,
              tempId,
              chatId: receiverStr,
              receiverId: receiverStr,
              timestamp: existingMsg.timestamp,
              status: existingMsg.status || 'sent'
            });
            return;
          }
        }

        // Check distributed presence across ALL servers via Redis
        const receiverOnline = await presence.isUserOnline(receiverStr, { redis });
        const initialStatus = receiverOnline ? 'delivered' : 'sent';
        const now = data.timestamp ? new Date(data.timestamp) : new Date();
        const safeTimestamp = Number.isNaN(now.getTime()) ? new Date() : now;

        const messageDoc = {
          _id: new mongoose.Types.ObjectId(),
          senderId: new mongoose.Types.ObjectId(userId),
          text: content,
          clientMessageId,
          timestamp: safeTimestamp,
          status: initialStatus
        };

        // Atomic upsert/push to avoid Mongoose VersionError under concurrency
        await Chat.findOneAndUpdate(
          { participants: { $all: [userId, receiverStr] } },
          {
            $setOnInsert: {
              participants: [
                new mongoose.Types.ObjectId(userId),
                new mongoose.Types.ObjectId(receiverStr)
              ]
            },
            $push: { messages: messageDoc },
            $set: { lastMessage: safeTimestamp }
          },
          { upsert: true, new: true }
        );

        const messagePayload = {
          _id: messageDoc._id,
          senderId: userId,
          sender: userId,
          receiverId: receiverStr,
          text: messageDoc.text,
          timestamp: messageDoc.timestamp,
          status: initialStatus
        };

        // Deliver across servers via Redis Pub/Sub adapter to receiver's room
        io.to(receiverStr).emit('receive_message', messagePayload);

        // Confirm to sender (and sync across all of sender's open tabs)
        io.to(userId).emit('message_sent', {
          _id: messageDoc._id,
          tempId,
          chatId: receiverStr,
          receiverId: receiverStr,
          senderId: userId,
          text: messageDoc.text,
          timestamp: messageDoc.timestamp,
          status: initialStatus
        });

        // Create and emit notification
        try {
          const notif = await Notification.create({
            recipient: receiverStr,
            sender: userId,
            type: 'new_message',
            entityId: messageDoc._id,
            entityModel: 'Message',
            message: `Sent you a new message: "${content.substring(0, 40)}${content.length > 40 ? '...' : ''}"`
          });
          const populatedNotif = await Notification.findById(notif._id).populate(
            'sender',
            'name profilePicture role'
          );
          io.to(receiverStr).emit('notification', populatedNotif);
        } catch (ne) {
          if (process.env.NODE_ENV !== 'test') {
            console.warn('Could not create message notification:', ne.message);
          }
        }
      } catch (err) {
        if (process.env.NODE_ENV !== 'test') {
          console.error('Error in send_message handler:', err);
        }
        socket.emit('message_error', {
          error: 'Failed to send message',
          tempId,
          chatId: receiverStr
        });
      }
    });

    // Atomic mark_messages_read using arrayFilters
    socket.on('mark_messages_read', async ({ senderId } = {}) => {
      try {
        if (!senderId || !isValidObjectId(senderId)) return;
        const targetSenderId = String(senderId);

        const result = await Chat.updateOne(
          { participants: { $all: [userId, targetSenderId] } },
          { $set: { 'messages.$[elem].status': 'read' } },
          {
            arrayFilters: [
              {
                'elem.senderId': new mongoose.Types.ObjectId(targetSenderId),
                'elem.status': { $ne: 'read' }
              }
            ]
          }
        );

        if (result.modifiedCount > 0) {
          io.to(targetSenderId).emit('messages_read', {
            readerId: userId,
            chatId: userId
          });
        }
      } catch (err) {
        if (process.env.NODE_ENV !== 'test') {
          console.error('Error in mark_messages_read:', err);
        }
      }
    });

    // Atomic message_delivered confirmation
    socket.on('message_delivered', async ({ messageId, senderId } = {}) => {
      try {
        if (!messageId || !senderId || !isValidObjectId(messageId) || !isValidObjectId(senderId)) {
          return;
        }
        const targetSenderId = String(senderId);

        const result = await Chat.updateOne(
          {
            participants: { $all: [userId, targetSenderId] },
            messages: {
              $elemMatch: {
                _id: new mongoose.Types.ObjectId(messageId),
                status: 'sent'
              }
            }
          },
          { $set: { 'messages.$.status': 'delivered' } }
        );

        if (result.modifiedCount > 0) {
          io.to(targetSenderId).emit('message_status_update', {
            messageId,
            status: 'delivered',
            chatId: userId
          });
        }
      } catch (err) {
        if (process.env.NODE_ENV !== 'test') {
          console.error('Error in message_delivered:', err);
        }
      }
    });

    socket.on('disconnect', async () => {
      const { transitionedToOffline, lastSeen } = await presence.markSocketOffline(
        userId,
        socket.id,
        { redis, instanceId }
      );
      if (transitionedToOffline) {
        broadcastPresenceToConnections(userId, { userId, status: 'offline', lastSeen });
      }
    });
  });

  return io;
};

module.exports = initializeSocket;
module.exports.getIO = getIO;
module.exports.getAdapterStatus = getAdapterStatus;
module.exports.getSecretRoomId = getSecretRoomId;
module.exports.localPresenceMap = presence.localPresenceMap;
module.exports.canUsersMessage = canUsersMessage;