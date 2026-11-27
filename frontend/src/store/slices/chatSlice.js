import { createSlice } from '@reduxjs/toolkit';
import messageService from '@/services/messageService';

const DEFAULT_PAGINATION = {
  page: 1,
  limit: 50,
  total: 0,
  pages: 0
};

const extractErrorMessage = (error) => {
  if (!error) return 'An unexpected error occurred';
  if (typeof error === 'string') return error;
  return error.response?.data?.message || error.message || 'An unexpected error occurred';
};

const initialState = {
  messages: {},
  activeChat: null,
  unreadCounts: {},
  loading: false,
  error: null,
  chatPartners: [],
  pagination: { ...DEFAULT_PAGINATION },
  paginationByChat: {}
};

const chatSlice = createSlice({
  name: 'chat',
  initialState,
  reducers: {
    setActiveChat: (state, action) => {
      const chatId = action.payload;
      state.activeChat = chatId;
      if (chatId) {
        state.unreadCounts[chatId] = 0;
        if (state.paginationByChat[chatId]) {
          state.pagination = state.paginationByChat[chatId];
        } else {
          state.pagination = { ...DEFAULT_PAGINATION };
        }
      }
    },
    addMessage: (state, action) => {
      const { chatId, message, currentUserId } = action.payload || {};
      if (!chatId || !message) return;

      if (!state.messages[chatId]) {
        state.messages[chatId] = [];
      }

      const messageExists = state.messages[chatId].some((msg) => {
        if (!msg) return false;

        if (msg._id && message._id && msg._id === message._id) {
          return true;
        }
        if (message.tempId && (msg._id === message.tempId || msg.tempId === message.tempId)) {
          if (message._id) msg._id = message._id;
          if (message.status) msg.status = message.status;
          delete msg.tempId;
          return true;
        }

        if (
          msg.content === message.content &&
          (msg.sender === message.sender || msg.senderId === message.senderId)
        ) {
          const msgTime = new Date(msg.createdAt || msg.timestamp).getTime();
          const newMsgTime = new Date(message.createdAt || message.timestamp).getTime();
          if (!Number.isNaN(msgTime) && !Number.isNaN(newMsgTime) && Math.abs(msgTime - newMsgTime) < 2000) {
            if (
              msg._id &&
              msg._id.toString().startsWith('temp-') &&
              message._id &&
              !message._id.toString().startsWith('temp-')
            ) {
              msg._id = message._id;
              if (message.status) msg.status = message.status;
              delete msg.tempId;
            }
            return true;
          }
        }

        return false;
      });

      if (!messageExists) {
        state.messages[chatId].push(message);

        state.messages[chatId].sort((a, b) => {
          const timeA = new Date(a.createdAt || a.timestamp).getTime() || 0;
          const timeB = new Date(b.createdAt || b.timestamp).getTime() || 0;
          return timeA - timeB;
        });

        // Track unread counts for incoming messages in non-active chats
        const msgSender = message.senderId || message.sender;
        const isIncoming = currentUserId ? msgSender !== currentUserId : msgSender === chatId;
        if (isIncoming && state.activeChat !== chatId) {
          state.unreadCounts[chatId] = (state.unreadCounts[chatId] || 0) + 1;
        }
      }

      // Keep sidebar preview fresh
      const partner = state.chatPartners.find((p) => p && p._id === chatId);
      if (partner) {
        partner.lastMessageText = message.content;
        partner.lastMessageTime = message.timestamp || message.createdAt || new Date().toISOString();
      }
    },
    setMessages: (state, action) => {
      const { chatId, messages, pagination } = action.payload;
      state.messages[chatId] = messages;
      if (pagination) {
        state.paginationByChat[chatId] = pagination;
        if (state.activeChat === chatId) {
          state.pagination = pagination;
        }
      }
    },
    appendMessages: (state, action) => {
      const { chatId, messages, pagination } = action.payload;
      if (!state.messages[chatId]) {
        state.messages[chatId] = [];
      }
      const existingIds = new Set(state.messages[chatId].map((m) => m._id));
      const newMessages = (messages || []).filter((m) => !existingIds.has(m._id));
      state.messages[chatId] = [...newMessages, ...state.messages[chatId]];
      if (pagination) {
        state.paginationByChat[chatId] = pagination;
        if (state.activeChat === chatId) {
          state.pagination = pagination;
        }
      }
    },
    setChatPartners: (state, action) => {
      if (Array.isArray(action.payload)) {
        const isSame =
          state.chatPartners &&
          state.chatPartners.length === action.payload.length &&
          state.chatPartners.every(
            (item, idx) =>
              item?._id === action.payload[idx]?._id &&
              item?.lastMessageText === action.payload[idx]?.lastMessageText &&
              item?.lastMessageTime === action.payload[idx]?.lastMessageTime &&
              item?.name === action.payload[idx]?.name
          );
        if (isSame) return;
        state.chatPartners = action.payload;
      }
    },
    clearChat: (state, action) => {
      const chatId = action.payload;
      delete state.messages[chatId];
      delete state.unreadCounts[chatId];
      delete state.paginationByChat[chatId];
      if (state.activeChat === chatId) {
        state.activeChat = null;
        state.pagination = { ...DEFAULT_PAGINATION };
      }
    },
    setLoading: (state, action) => {
      state.loading = action.payload;
      if (action.payload) state.error = null;
    },
    setError: (state, action) => {
      state.loading = false;
      state.error = action.payload ? extractErrorMessage(action.payload) : null;
    },
    updateMessageStatus: (state, action) => {
      const { chatId, messageId, tempId, status, newId } = action.payload || {};
      const msgs = state.messages[chatId];
      if (!msgs || !Array.isArray(msgs)) return;

      msgs.forEach((msg) => {
        if (!msg) return;
        if (
          (messageId && msg._id === messageId) ||
          (tempId && (msg._id === tempId || msg.tempId === tempId))
        ) {
          if (status) msg.status = status;
          if (newId) {
            msg._id = newId;
            delete msg.tempId;
          }
        }
      });
    },
    markMessageFailed: (state, action) => {
      const { chatId, tempId, error } = action.payload || {};
      if (error) {
        state.error = extractErrorMessage(error);
      }
      const msgs = state.messages[chatId];
      if (!msgs || !Array.isArray(msgs) || !tempId) return;
      msgs.forEach((msg) => {
        if (msg && (msg._id === tempId || msg.tempId === tempId)) {
          msg.status = 'failed';
        }
      });
    },
    markChatMessagesRead: (state, action) => {
      const { chatId, readerId, senderId } = action.payload || {};
      const targetChatId = chatId || readerId || senderId;
      const msgs = state.messages[targetChatId];
      if (!msgs || !Array.isArray(msgs)) return;

      msgs.forEach((msg) => {
        if (!msg) return;
        if (
          msg.status !== 'read' &&
          msg.status !== 'failed' &&
          (!senderId || msg.senderId === senderId || msg.sender === senderId)
        ) {
          msg.status = 'read';
        }
      });
    },
    clearMessages: (state) => {
      state.messages = {};
      state.activeChat = null;
      state.unreadCounts = {};
      state.pagination = { ...DEFAULT_PAGINATION };
      state.paginationByChat = {};
      state.error = null;
    }
  }
});

// Action creators
export const fetchMessages = ({ userId, page = 1, limit = 50 }) => async (dispatch) => {
  try {
    dispatch(setLoading(true));
    const response = await messageService.getMessages(userId, page, limit);
    if (response.success && response.messages) {
      const processedMessages = response.messages.map((msg) => ({
        _id: msg._id,
        sender: msg.senderId || msg.sender,
        senderId: msg.senderId || msg.sender,
        content: msg.text || msg.content,
        createdAt: msg.timestamp,
        timestamp: msg.timestamp,
        status: msg.status || 'sent'
      }));
      dispatch(
        setMessages({
          chatId: userId,
          messages: processedMessages,
          pagination: response.pagination
        })
      );
    }
    dispatch(setLoading(false));
  } catch (error) {
    dispatch(setError(extractErrorMessage(error)));
    dispatch(setLoading(false));
  }
};

export const loadMoreMessages = ({ userId, page = 1, limit = 20 }) => async (dispatch) => {
  try {
    const response = await messageService.getMessages(userId, page, limit);
    if (response.success && response.messages) {
      const processedMessages = response.messages.map((msg) => ({
        _id: msg._id,
        sender: msg.senderId || msg.sender,
        senderId: msg.senderId || msg.sender,
        content: msg.text || msg.content,
        createdAt: msg.timestamp,
        timestamp: msg.timestamp,
        status: msg.status || 'sent'
      }));
      dispatch(
        appendMessages({
          chatId: userId,
          messages: processedMessages,
          pagination: response.pagination
        })
      );
    }
  } catch (error) {
    dispatch(setError(extractErrorMessage(error)));
  }
};

export const sendMessage = ({ userId, content }) => async (dispatch) => {
  try {
    const response = await messageService.sendMessage(userId, content);
    if (response.success && response.message) {
      const msg = response.message;
      dispatch(
        addMessage({
          chatId: userId,
          message: {
            _id: msg._id,
            sender: msg.senderId || msg.sender,
            senderId: msg.senderId || msg.sender,
            content: msg.text || msg.content,
            createdAt: msg.timestamp,
            timestamp: msg.timestamp,
            status: msg.status || 'sent'
          }
        })
      );
    }
  } catch (error) {
    dispatch(setError(extractErrorMessage(error)));
  }
};

export const {
  setActiveChat,
  addMessage,
  setMessages,
  appendMessages,
  setChatPartners,
  clearChat,
  setLoading,
  setError,
  updateMessageStatus,
  markMessageFailed,
  markChatMessagesRead,
  clearMessages
} = chatSlice.actions;

export default chatSlice.reducer;