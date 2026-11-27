import { createSlice } from '@reduxjs/toolkit';

const initialState = {
  onlineUsers: {}, // userId -> 'online' | 'offline'
  lastSeenMap: {}, // userId -> ISO timestamp string
  typingMap: {},   // userId -> boolean
  socketStatus: 'disconnected' // 'connected' | 'reconnecting' | 'disconnected'
};

const normalizeStatusEntry = (raw) => {
  if (raw && typeof raw === 'object') {
    return {
      status: raw.status === 'online' ? 'online' : 'offline',
      lastSeen: raw.lastSeen || null
    };
  }
  if (typeof raw === 'string') {
    if (raw === 'online') return { status: 'online', lastSeen: null };
    if (raw.startsWith('offline:')) {
      return { status: 'offline', lastSeen: raw.slice('offline:'.length) || null };
    }
    return { status: 'offline', lastSeen: null };
  }
  return { status: 'offline', lastSeen: null };
};

const presenceSlice = createSlice({
  name: 'presence',
  initialState,
  reducers: {
    setSocketStatus: (state, action) => {
      state.socketStatus = action.payload || 'disconnected';
    },
    setUserStatus: (state, action) => {
      const { userId, status, lastSeen } = action.payload || {};
      if (!userId) return;
      const normalized = normalizeStatusEntry(
        typeof status === 'string' && lastSeen === undefined ? status : { status, lastSeen }
      );
      state.onlineUsers[userId] = normalized.status;
      if (normalized.lastSeen) {
        state.lastSeenMap[userId] = normalized.lastSeen;
      }
      if (normalized.status === 'offline') {
        state.typingMap[userId] = false;
      }
    },
    setUsersStatusMap: (state, action) => {
      if (action.payload && typeof action.payload === 'object') {
        for (const [userId, rawEntry] of Object.entries(action.payload)) {
          const { status, lastSeen } = normalizeStatusEntry(rawEntry);
          state.onlineUsers[userId] = status;
          if (lastSeen) {
            state.lastSeenMap[userId] = lastSeen;
          }
          if (status === 'offline') {
            state.typingMap[userId] = false;
          }
        }
      }
    },
    setTypingStatus: (state, action) => {
      const { senderId, isTyping } = action.payload || {};
      if (senderId) {
        state.typingMap[senderId] = Boolean(isTyping);
      }
    },
    resetPresence: () => initialState
  }
});

export const {
  setSocketStatus,
  setUserStatus,
  setUsersStatusMap,
  setTypingStatus,
  resetPresence
} = presenceSlice.actions;
export default presenceSlice.reducer;
