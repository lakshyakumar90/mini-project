const mongoose = require('mongoose');
const Chat = require('../models/Chat');
const User = require('../models/User');
const { isValidObjectId } = require('../utils/sanitize');
const { notifyUser } = require('./notificationController');
const presence = require('../utils/presence');

// @desc    Get chat messages between two users
// @route   GET /api/messages/:userId
// @access  Private
const getMessages = async (req, res) => {
  try {
    const { userId } = req.params;
    const currentUserId = req.user._id.toString();

    if (!isValidObjectId(userId) || userId === currentUserId) {
      return res.status(400).json({
        success: false,
        message: 'Invalid user ID'
      });
    }

    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);

    // Atomically mark unread messages from the other user as read
    const readResult = await Chat.updateOne(
      { participants: { $all: [currentUserId, userId] } },
      { $set: { 'messages.$[elem].status': 'read' } },
      {
        arrayFilters: [
          {
            'elem.senderId': new mongoose.Types.ObjectId(userId),
            'elem.status': { $ne: 'read' }
          }
        ]
      }
    );

    if (readResult.modifiedCount > 0) {
      try {
        const socketUtil = require('../utils/socket');
        const io = socketUtil.getIO && socketUtil.getIO();
        if (io) {
          io.to(userId).emit('messages_read', {
            readerId: currentUserId,
            chatId: currentUserId
          });
        }
      } catch {
        // ignore socket emission errors
      }
    }

    const chat = await Chat.findOne({
      participants: { $all: [currentUserId, userId] }
    }).lean();

    if (!chat || !Array.isArray(chat.messages)) {
      return res.status(200).json({
        success: true,
        messages: [],
        pagination: { page, limit, total: 0, pages: 0 }
      });
    }

    const total = chat.messages.length;
    const sortedMessages = [...chat.messages].sort(
      (a, b) => new Date(a.timestamp) - new Date(b.timestamp)
    );

    const startIdx = Math.max(0, total - page * limit);
    const endIdx = Math.max(0, total - (page - 1) * limit);
    const paginatedMessages = sortedMessages.slice(startIdx, endIdx);

    const formattedMessages = paginatedMessages.map((msg) => ({
      _id: msg._id,
      senderId: msg.senderId,
      text: msg.text,
      timestamp: msg.timestamp,
      sender: msg.senderId,
      status: msg.status || 'sent'
    }));

    res.status(200).json({
      success: true,
      messages: formattedMessages,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Send a message to another user via REST API
// @route   POST /api/messages/:userId
// @access  Private
const sendMessage = async (req, res) => {
  try {
    const { userId } = req.params;
    const { content, tempId, clientMessageId } = req.body || {};
    const currentUserId = req.user._id.toString();

    if (!isValidObjectId(userId) || userId === currentUserId) {
      return res.status(400).json({ success: false, message: 'Invalid recipient user ID' });
    }

    const trimmedContent = typeof content === 'string' ? content.trim() : '';
    if (!trimmedContent) {
      return res.status(400).json({ success: false, message: 'Message content is required' });
    }
    if (trimmedContent.length > 5000) {
      return res.status(400).json({
        success: false,
        message: 'Message exceeds maximum length of 5000 characters'
      });
    }

    const receiver = await User.findById(userId).select('_id');
    if (!receiver) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const existingChat = await Chat.findOne(
      { participants: { $all: [currentUserId, userId] } },
      { _id: 1 }
    ).lean();

    const { canUsersMessage } = require('../utils/socket');
    const allowed = await canUsersMessage(currentUserId, userId, existingChat);
    if (!allowed) {
      return res.status(403).json({
        success: false,
        message: 'You can only message users you are connected with, or applicants/posters for active job applications'
      });
    }

    const idempotencyKey = clientMessageId || (typeof tempId === 'string' ? tempId : undefined);
    if (idempotencyKey && existingChat) {
      const dupChat = await Chat.findOne(
        { _id: existingChat._id, 'messages.clientMessageId': idempotencyKey },
        { 'messages.$': 1 }
      ).lean();
      const existingMsg = dupChat?.messages?.[0];
      if (existingMsg) {
        return res.status(200).json({
          success: true,
          message: {
            _id: existingMsg._id,
            senderId: existingMsg.senderId,
            text: existingMsg.text,
            timestamp: existingMsg.timestamp,
            status: existingMsg.status || 'sent'
          }
        });
      }
    }

    const receiverOnline = await presence.isUserOnline(userId);
    const initialStatus = receiverOnline ? 'delivered' : 'sent';
    const now = new Date();

    const messageDoc = {
      _id: new mongoose.Types.ObjectId(),
      senderId: new mongoose.Types.ObjectId(currentUserId),
      text: trimmedContent,
      clientMessageId: idempotencyKey,
      timestamp: now,
      status: initialStatus
    };

    await Chat.findOneAndUpdate(
      { participants: { $all: [currentUserId, userId] } },
      {
        $setOnInsert: {
          participants: [
            new mongoose.Types.ObjectId(currentUserId),
            new mongoose.Types.ObjectId(userId)
          ]
        },
        $push: { messages: messageDoc },
        $set: { lastMessage: now }
      },
      { upsert: true, new: true }
    );

    try {
      const socketUtil = require('../utils/socket');
      const io = socketUtil.getIO && socketUtil.getIO();
      if (io) {
        io.to(userId).emit('receive_message', {
          _id: messageDoc._id,
          senderId: currentUserId,
          sender: currentUserId,
          receiverId: userId,
          text: messageDoc.text,
          timestamp: messageDoc.timestamp,
          status: initialStatus
        });
        io.to(currentUserId).emit('message_sent', {
          _id: messageDoc._id,
          tempId: tempId || messageDoc._id,
          chatId: userId,
          receiverId: userId,
          senderId: currentUserId,
          text: messageDoc.text,
          timestamp: messageDoc.timestamp,
          status: initialStatus
        });
      }
    } catch {
      // ignore socket emit errors
    }

    notifyUser({
      recipient: userId,
      sender: currentUserId,
      type: 'new_message',
      entityId: messageDoc._id,
      entityModel: 'Message',
      message: `Sent you a new message: "${trimmedContent.substring(0, 40)}${trimmedContent.length > 40 ? '...' : ''}"`
    });

    res.status(201).json({
      success: true,
      message: {
        _id: messageDoc._id,
        senderId: messageDoc.senderId,
        text: messageDoc.text,
        timestamp: messageDoc.timestamp,
        status: initialStatus
      }
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get all active conversations/chat partners (projected to last message only)
// @route   GET /api/messages/conversations/list
// @access  Private
const getConversations = async (req, res) => {
  try {
    const currentUserId = req.user._id;

    // Project only the last message instead of loading full message histories into RAM
    const chats = await Chat.find(
      { participants: currentUserId },
      { participants: 1, lastMessage: 1, messages: { $slice: -1 } }
    )
      .sort({ lastMessage: -1 })
      .populate('participants', 'name profilePicture email bio role')
      .lean();

    const partners = [];
    const seenIds = new Set([currentUserId.toString()]);

    for (const chat of chats) {
      if (chat.participants && Array.isArray(chat.participants)) {
        for (const p of chat.participants) {
          if (p && p._id && !seenIds.has(p._id.toString())) {
            seenIds.add(p._id.toString());
            const lastMessage =
              chat.messages && chat.messages.length > 0 ? chat.messages[0] : null;
            partners.push({
              _id: p._id,
              name: p.name || 'Unknown User',
              profilePicture: p.profilePicture || '',
              email: p.email || '',
              bio: p.bio || (p.role ? `Role: ${p.role}` : ''),
              role: p.role || '',
              lastMessageText: lastMessage ? lastMessage.text : null,
              lastMessageTime: lastMessage ? lastMessage.timestamp : chat.lastMessage || null
            });
          }
        }
      }
    }

    res.status(200).json({
      success: true,
      conversations: partners
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getMessages,
  sendMessage,
  getConversations
};