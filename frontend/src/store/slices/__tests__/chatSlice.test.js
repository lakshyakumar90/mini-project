import { describe, it, expect } from 'vitest';
import chatReducer, {
  setActiveChat,
  addMessage,
  setMessages,
  setChatPartners,
  updateMessageStatus,
  markMessageFailed,
  markChatMessagesRead,
  setError
} from '../chatSlice';

describe('chatSlice', () => {
  it('increments unreadCounts for incoming messages in non-active chats and resets on setActiveChat', () => {
    let state = chatReducer(undefined, { type: '@@INIT' });
    state = chatReducer(state, setActiveChat('user-A'));

    // Incoming message from user-B while viewing user-A
    state = chatReducer(
      state,
      addMessage({
        chatId: 'user-B',
        currentUserId: 'me',
        message: {
          _id: 'msg-1',
          sender: 'user-B',
          senderId: 'user-B',
          content: 'Hey there!',
          timestamp: '2026-11-27T10:00:00.000Z',
          status: 'delivered'
        }
      })
    );

    expect(state.unreadCounts['user-B']).toBe(1);

    // Switching to user-B clears unread count
    state = chatReducer(state, setActiveChat('user-B'));
    expect(state.unreadCounts['user-B']).toBe(0);
  });

  it('maintains independent pagination per chat when switching conversations', () => {
    let state = chatReducer(undefined, { type: '@@INIT' });
    state = chatReducer(state, setActiveChat('user-A'));
    state = chatReducer(
      state,
      setMessages({
        chatId: 'user-A',
        messages: [],
        pagination: { page: 2, limit: 50, total: 120, pages: 3 }
      })
    );

    state = chatReducer(state, setActiveChat('user-B'));
    expect(state.pagination.page).toBe(1);
    expect(state.pagination.total).toBe(0);

    state = chatReducer(state, setActiveChat('user-A'));
    expect(state.pagination.page).toBe(2);
    expect(state.pagination.pages).toBe(3);
  });

  it('upgrades optimistic tempId to real _id and marks failed messages accurately', () => {
    let state = chatReducer(undefined, { type: '@@INIT' });
    state = chatReducer(
      state,
      addMessage({
        chatId: 'user-B',
        currentUserId: 'me',
        message: {
          _id: 'temp-123',
          tempId: 'temp-123',
          senderId: 'me',
          content: 'Optimistic message',
          timestamp: '2026-11-27T10:01:00.000Z',
          status: 'sent'
        }
      })
    );

    state = chatReducer(
      state,
      updateMessageStatus({
        chatId: 'user-B',
        tempId: 'temp-123',
        newId: 'real-999',
        status: 'delivered'
      })
    );
    expect(state.messages['user-B'][0]._id).toBe('real-999');
    expect(state.messages['user-B'][0].status).toBe('delivered');

    // Add another temp message and fail it
    state = chatReducer(
      state,
      addMessage({
        chatId: 'user-B',
        currentUserId: 'me',
        message: {
          _id: 'temp-456',
          tempId: 'temp-456',
          senderId: 'me',
          content: 'Will fail',
          timestamp: '2026-11-27T10:02:00.000Z',
          status: 'sent'
        }
      })
    );

    state = chatReducer(
      state,
      markMessageFailed({
        chatId: 'user-B',
        tempId: 'temp-456',
        error: 'Rate limit exceeded'
      })
    );

    expect(state.messages['user-B'][1].status).toBe('failed');
    expect(state.error).toBe('Rate limit exceeded');

    // markChatMessagesRead must NOT overwrite failed messages
    state = chatReducer(state, markChatMessagesRead({ chatId: 'user-B' }));
    expect(state.messages['user-B'][0].status).toBe('read');
    expect(state.messages['user-B'][1].status).toBe('failed');
  });

  it('updates chatPartners when lastMessageText changes and serializes Error objects', () => {
    let state = chatReducer(undefined, { type: '@@INIT' });
    state = chatReducer(
      state,
      setChatPartners([{ _id: 'u1', name: 'Alice', lastMessageText: 'Hi', lastMessageTime: 't1' }])
    );
    state = chatReducer(
      state,
      setChatPartners([{ _id: 'u1', name: 'Alice', lastMessageText: 'Updated!', lastMessageTime: 't2' }])
    );
    expect(state.chatPartners[0].lastMessageText).toBe('Updated!');

    state = chatReducer(state, setError(new Error('Network down')));
    expect(state.error).toBe('Network down');
  });
});
