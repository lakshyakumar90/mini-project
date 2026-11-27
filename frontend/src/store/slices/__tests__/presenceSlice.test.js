import { describe, it, expect } from 'vitest';
import presenceReducer, {
  setSocketStatus,
  setUserStatus,
  setUsersStatusMap,
  setTypingStatus,
  resetPresence
} from '../presenceSlice';

describe('presenceSlice', () => {
  it('tracks live socketStatus transitions', () => {
    let state = presenceReducer(undefined, { type: '@@INIT' });
    expect(state.socketStatus).toBe('disconnected');

    state = presenceReducer(state, setSocketStatus('reconnecting'));
    expect(state.socketStatus).toBe('reconnecting');

    state = presenceReducer(state, setSocketStatus('connected'));
    expect(state.socketStatus).toBe('connected');
  });

  it('normalizes both structured { status, lastSeen } objects and legacy offline:<iso> strings', () => {
    let state = presenceReducer(undefined, { type: '@@INIT' });
    state = presenceReducer(
      state,
      setUsersStatusMap({
        u1: { status: 'online', lastSeen: null },
        u2: { status: 'offline', lastSeen: '2026-11-27T09:00:00.000Z' },
        u3: 'offline:2026-11-27T08:00:00.000Z'
      })
    );

    expect(state.onlineUsers.u1).toBe('online');
    expect(state.onlineUsers.u2).toBe('offline');
    expect(state.lastSeenMap.u2).toBe('2026-11-27T09:00:00.000Z');
    expect(state.onlineUsers.u3).toBe('offline');
    expect(state.lastSeenMap.u3).toBe('2026-11-27T08:00:00.000Z');
  });

  it('clears typing indicator automatically when user goes offline', () => {
    let state = presenceReducer(undefined, { type: '@@INIT' });
    state = presenceReducer(state, setTypingStatus({ senderId: 'u1', isTyping: true }));
    expect(state.typingMap.u1).toBe(true);

    state = presenceReducer(
      state,
      setUserStatus({ userId: 'u1', status: 'offline', lastSeen: '2026-11-27T10:00:00.000Z' })
    );
    expect(state.typingMap.u1).toBe(false);
    expect(state.lastSeenMap.u1).toBe('2026-11-27T10:00:00.000Z');

    state = presenceReducer(state, resetPresence());
    expect(state.onlineUsers).toEqual({});
    expect(state.socketStatus).toBe('disconnected');
  });
});
