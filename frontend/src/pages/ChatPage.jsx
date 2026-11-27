import { useState, useEffect, useRef, useCallback, useMemo, memo } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Send, AlertCircle, ArrowLeft, Users, Check, CheckCheck } from 'lucide-react';
import { fetchConnections } from '@/store/slices/connectionSlice';
import {
  fetchMessages,
  setActiveChat,
  setChatPartners,
  addMessage,
  loadMoreMessages,
  updateMessageStatus,
  markMessageFailed,
  markChatMessagesRead,
  setError as setChatSliceError
} from '@/store/slices/chatSlice';
import { format, formatDistanceToNow, isToday, isYesterday } from 'date-fns';
import { useLocation, Link } from 'react-router-dom';
import useSwipeGesture from '@/hooks/useSwipeGesture';
import socketService from '@/services/socketService';
import { setUsersStatusMap } from '@/store/slices/presenceSlice';
import userService from '@/services/userService';
import messageService from '@/services/messageService';

const safeDate = (value) => {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

const PeerChannelItem = memo(({ connection, isOnline, isTyping, isSelected, unreadCount, onSelect }) => {
  return (
    <div
      className={`flex items-center gap-3 p-2.5 rounded-[8px] cursor-pointer transition-all ${
        isSelected
          ? 'bg-primary/10 border border-primary/20'
          : 'hover:bg-secondary/70 border border-transparent'
      }`}
      onClick={() => onSelect(connection)}
    >
      <div className="relative shrink-0">
        <Avatar className="w-10 h-10 border border-border">
          <AvatarImage src={connection.profilePicture} alt={connection.name || 'User'} />
          <AvatarFallback className="bg-secondary font-semibold text-xs text-foreground">
            {connection.name?.[0] || 'U'}
          </AvatarFallback>
        </Avatar>
        <span
          className={`absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full border-2 border-card ${
            isOnline ? 'bg-[#16a34a]' : 'bg-muted-foreground/40'
          }`}
        />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs sm:text-sm font-satoshi font-semibold truncate text-foreground">
            {connection.name || 'Unknown User'}
          </p>
          {unreadCount > 0 && !isSelected && (
            <span className="bg-[#2563eb] text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full shrink-0">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </div>
        {isTyping ? (
          <p className="text-[11px] text-[#2563eb] font-geist animate-pulse">Typing...</p>
        ) : (
          <p className="text-[11px] text-muted-foreground truncate font-geist">
            {connection.lastMessageText || connection.bio || `Chat with ${connection.name || 'peer'}`}
          </p>
        )}
      </div>
    </div>
  );
});

PeerChannelItem.displayName = 'PeerChannelItem';

const MessageBubble = memo(
  ({ msg, isSentByMe, showDateDivider, msgDateStr, formatMessageTime, renderStatusTicks }) => {
    const isFailed = msg.status === 'failed';
    return (
      <div className="w-full space-y-2">
        {showDateDivider && msgDateStr && (
          <div className="flex justify-center my-3 w-full">
            <span className="px-3.5 py-1 rounded-full bg-secondary/80 border border-border/80 text-muted-foreground text-[11px] font-satoshi font-medium shadow-subtle backdrop-blur-sm select-none">
              {msgDateStr}
            </span>
          </div>
        )}
        <div
          className={`flex ${isSentByMe ? 'justify-end' : 'justify-start'} w-full animate-in slide-in-from-bottom-2 duration-200`}
        >
          <div
            className={`max-w-[85%] sm:max-w-[70%] rounded-[12px] px-3.5 py-2 shadow-subtle relative ${
              isFailed
                ? 'bg-destructive/15 border border-destructive/40 text-foreground'
                : isSentByMe
                ? 'bg-[#2563eb] text-white'
                : 'bg-secondary border border-border text-foreground'
            }`}
          >
            <p className="text-xs sm:text-sm leading-relaxed whitespace-pre-wrap font-inter pr-12 sm:pr-14 break-words">
              {msg.content}
            </p>
            <div
              className={`flex items-center justify-end gap-1 mt-1 -mb-0.5 text-[10px] font-geist select-none ${
                isFailed
                  ? 'text-destructive'
                  : isSentByMe
                  ? 'text-blue-100/90'
                  : 'text-muted-foreground/80'
              }`}
            >
              <span>{isFailed ? 'Failed to send' : formatMessageTime(msg.createdAt || msg.timestamp)}</span>
              {isSentByMe && (
                <span className="inline-flex items-center ml-0.5" title={`Status: ${msg.status || 'sent'}`}>
                  {renderStatusTicks(msg.status || 'sent')}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }
);

MessageBubble.displayName = 'MessageBubble';

const ChatPage = () => {
  const dispatch = useDispatch();
  const location = useLocation();
  const queryParams = new URLSearchParams(location.search);
  const userIdFromQuery = queryParams.get('userId');

  const { user } = useSelector((state) => state.auth);
  const { activeChat, messages, loading, pagination, chatPartners, unreadCounts, error: reduxChatError } =
    useSelector((state) => state.chat);
  const { connections } = useSelector((state) => state.connections);
  const { onlineUsers, typingMap, lastSeenMap, socketStatus } = useSelector((state) => state.presence);

  const [message, setMessage] = useState('');
  const [selectedChat, setSelectedChat] = useState(null);
  const [extraPartners, setExtraPartners] = useState([]);
  const [chatError, setChatError] = useState(null);
  const [showSidebar, setShowSidebar] = useState(true);
  const [isMobileView, setIsMobileView] = useState(false);
  const [showSwipeHint, setShowSwipeHint] = useState(false);
  const messagesEndRef = useRef(null);
  const messagesContainerRef = useRef(null);
  const typingTimeoutRef = useRef(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  const getSocket = useCallback(() => socketService.getSocket(), []);

  useEffect(() => {
    const checkMobileView = () => {
      setIsMobileView(window.innerWidth < 768);
    };
    checkMobileView();
    window.addEventListener('resize', checkMobileView);
    return () => window.removeEventListener('resize', checkMobileView);
  }, []);

  useEffect(() => {
    if (isMobileView && selectedChat) {
      setShowSidebar(false);
    } else if (!isMobileView) {
      setShowSidebar(true);
    }
  }, [isMobileView, selectedChat]);

  useEffect(() => {
    dispatch(fetchConnections());
    messageService
      .getConversations()
      .then((data) => {
        if (data && data.success && Array.isArray(data.conversations)) {
          setExtraPartners(data.conversations);
        }
      })
      .catch((err) => console.error('Error loading recent conversations:', err));
  }, [dispatch]);

  const allPartners = useMemo(() => {
    const map = new Map();
    // Recent conversations first so lastMessageText/lastMessageTime are preserved
    (extraPartners || []).forEach((c) => {
      if (c && c._id) map.set(c._id.toString(), { ...c });
    });
    (connections || []).forEach((c) => {
      if (c && c._id) {
        const key = c._id.toString();
        map.set(key, map.has(key) ? { ...c, ...map.get(key) } : { ...c });
      }
    });
    (chatPartners || []).forEach((c) => {
      if (c && c._id) {
        const key = c._id.toString();
        if (!map.has(key)) {
          map.set(key, { ...c });
        } else if (c.lastMessageText && !map.get(key).lastMessageText) {
          map.set(key, { ...map.get(key), lastMessageText: c.lastMessageText, lastMessageTime: c.lastMessageTime });
        }
      }
    });
    if (selectedChat && selectedChat._id && !map.has(selectedChat._id.toString())) {
      map.set(selectedChat._id.toString(), selectedChat);
    }
    return Array.from(map.values());
  }, [connections, chatPartners, extraPartners, selectedChat]);

  const partnerIdsStr = useMemo(() => {
    return (allPartners || [])
      .map((c) => c && c._id)
      .filter(Boolean)
      .sort()
      .join(',');
  }, [allPartners]);

  // Re-fetch online status whenever partners change OR socket finishes connecting/reconnecting
  useEffect(() => {
    const s = getSocket();
    if (socketStatus === 'connected' && partnerIdsStr && s && s.connected) {
      const ids = partnerIdsStr.split(',').filter(Boolean);
      if (ids.length > 0) {
        s.emit('get_users_status', ids, (statusMap) => {
          if (statusMap) {
            dispatch(setUsersStatusMap(statusMap));
          }
        });
      }
    }
  }, [partnerIdsStr, socketStatus, dispatch, getSocket]);

  useEffect(() => {
    if (allPartners && allPartners.length > 0) {
      dispatch(setChatPartners(allPartners));
    }
  }, [allPartners, dispatch]);

  const activatePartner = useCallback(
    (connection) => {
      if (!connection || !connection._id) return;
      const safeConnection = {
        _id: connection._id,
        name: connection.name || 'Unknown User',
        profilePicture: connection.profilePicture || '',
        email: connection.email || '',
        bio: connection.bio || '',
        lastMessageText: connection.lastMessageText || null
      };
      setSelectedChat(safeConnection);
      dispatch(setActiveChat(safeConnection._id));
      dispatch(fetchMessages({ userId: safeConnection._id }));
    },
    [dispatch]
  );

  // Switch chat when userIdFromQuery changes (even if another chat is already open!)
  useEffect(() => {
    if (userIdFromQuery && selectedChat?._id !== userIdFromQuery) {
      const match = allPartners.find((conn) => conn._id === userIdFromQuery);
      if (match) {
        activatePartner(match);
      } else if (user && user._id) {
        userService
          .getUserById(userIdFromQuery)
          .then((data) => {
            if (data && data.success && data.user) {
              activatePartner({
                _id: data.user._id,
                name: data.user.name || 'Unknown User',
                profilePicture: data.user.profilePicture || '',
                email: data.user.email || '',
                bio: data.user.bio || (data.user.role ? `Role: ${data.user.role}` : 'Job Applicant / Poster')
              });
            }
          })
          .catch(() => {
            setChatError('Could not load user details for messaging.');
          });
      }
    } else if (!userIdFromQuery && !activeChat && !selectedChat && allPartners.length > 0) {
      activatePartner(allPartners[0]);
    }
  }, [userIdFromQuery, allPartners, activeChat, selectedChat, user, activatePartner]);

  const scrollToBottom = useCallback((instant = false) => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: instant ? 'instant' : 'smooth' });
    }
  }, []);

  const handleScroll = useCallback(() => {
    if (!messagesContainerRef.current || !activeChat || isLoadingMore) return;
    const { scrollTop, scrollHeight } = messagesContainerRef.current;

    if (scrollTop <= 50 && pagination.page < pagination.pages) {
      const previousScrollHeight = scrollHeight;
      setIsLoadingMore(true);

      dispatch(
        loadMoreMessages({
          userId: activeChat,
          page: pagination.page + 1,
          limit: pagination.limit
        })
      )
        .then(() => {
          if (messagesContainerRef.current) {
            const newScrollHeight = messagesContainerRef.current.scrollHeight;
            messagesContainerRef.current.scrollTop = newScrollHeight - previousScrollHeight + scrollTop;
          }
        })
        .finally(() => {
          setIsLoadingMore(false);
        });
    }
  }, [activeChat, pagination, isLoadingMore, dispatch]);

  useEffect(() => {
    if (messages && activeChat && messages[activeChat] && !isLoadingMore) {
      const msgs = messages[activeChat];
      if (msgs.length > 0) {
        const container = messagesContainerRef.current;
        if (container) {
          const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 200;
          const lastMsg = msgs[msgs.length - 1];
          const isMyMsg = lastMsg && (lastMsg.sender === user?._id || lastMsg.senderId === user?._id);
          if (isNearBottom || isMyMsg) {
            setTimeout(() => scrollToBottom(false), 80);
          }
        } else {
          setTimeout(() => scrollToBottom(true), 80);
        }
      }
    }
  }, [messages, activeChat, user?._id, scrollToBottom, isLoadingMore]);

  useEffect(() => {
    if (activeChat) {
      setTimeout(() => scrollToBottom(true), 120);
    }
  }, [activeChat, scrollToBottom]);

  useEffect(() => {
    let timer = null;
    const shouldShowHint = isMobileView && selectedChat && !showSidebar;

    if (shouldShowHint) {
      const hasShownHint = localStorage.getItem('chatSwipeHintShown');
      if (!hasShownHint) {
        setShowSwipeHint(true);
        timer = setTimeout(() => {
          setShowSwipeHint(false);
          localStorage.setItem('chatSwipeHintShown', 'true');
        }, 3000);
      } else {
        setShowSwipeHint(false);
      }
    } else {
      setShowSwipeHint(false);
    }

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [isMobileView, selectedChat, showSidebar]);

  useEffect(() => {
    socketService.setActiveChatId(activeChat);
    const s = getSocket();
    if (activeChat && s && s.connected && user && user._id) {
      s.emit('join_chat', { userId: user._id, targetUserId: activeChat });
      s.emit('mark_messages_read', { senderId: activeChat });
      dispatch(markChatMessagesRead({ chatId: activeChat, senderId: activeChat }));
    }
    return () => {
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
        typingTimeoutRef.current = null;
      }
      const s2 = getSocket();
      if (activeChat && s2 && s2.connected) {
        s2.emit('typing_stop', { receiverId: activeChat, chatId: activeChat });
      }
    };
  }, [activeChat, socketStatus, user, dispatch, getSocket]);

  useEffect(() => {
    return () => {
      socketService.setActiveChatId(null);
    };
  }, []);

  const handleSelectChat = (connection) => {
    if (!connection || !connection._id) return;
    activatePartner(connection);
    if (isMobileView) {
      setShowSidebar(false);
    }
  };

  const toggleSidebar = () => {
    setShowSidebar((prev) => !prev);
  };

  const handleInputChange = (e) => {
    const val = e.target.value;
    setMessage(val);

    const s = getSocket();
    if (!s || !s.connected || !activeChat || !user?._id) return;

    const targetChat = activeChat;
    s.emit('typing_start', { receiverId: targetChat, chatId: targetChat });

    if (typingTimeoutRef.current) {
      clearTimeout(typingTimeoutRef.current);
    }

    typingTimeoutRef.current = setTimeout(() => {
      const s2 = getSocket();
      if (s2 && s2.connected) {
        s2.emit('typing_stop', { receiverId: targetChat, chatId: targetChat });
      }
    }, 2000);
  };

  const handleSendMessage = async (e) => {
    e.preventDefault();
    if (!message || !message.trim() || !activeChat || !user || !user._id) return;

    setChatError(null);
    dispatch(setChatSliceError(null));
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    const s = getSocket();
    if (s && s.connected) {
      s.emit('typing_stop', { receiverId: activeChat, chatId: activeChat });
    }

    const now = new Date();
    const timestamp = now.toISOString();
    const messageContent = message.trim();
    const tempId = `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const tempMessage = {
      _id: tempId,
      tempId,
      sender: user._id,
      senderId: user._id,
      content: messageContent,
      createdAt: timestamp,
      timestamp,
      status: 'sent'
    };

    dispatch(
      addMessage({
        chatId: activeChat,
        message: tempMessage,
        currentUserId: user._id
      })
    );
    setMessage('');

    try {
      const sentViaSocket = socketService.sendChatMessage(activeChat, messageContent, tempId);
      if (!sentViaSocket) {
        const res = await messageService.sendMessage(activeChat, messageContent);
        if (res?.success && res.message?._id) {
          dispatch(
            updateMessageStatus({
              chatId: activeChat,
              tempId,
              newId: res.message._id,
              status: res.message.status || 'sent'
            })
          );
        }
      }
    } catch (error) {
      const errMsg = typeof error === 'string' ? error : error?.message || 'Failed to send message.';
      setChatError(errMsg);
      dispatch(markMessageFailed({ chatId: activeChat, tempId, error: errMsg }));
    }

    setTimeout(scrollToBottom, 100);
  };

  const formatMessageTime = (timestamp) => {
    const date = safeDate(timestamp);
    return date ? format(date, 'h:mm a') : '';
  };

  const formatDateHeader = (timestamp) => {
    const date = safeDate(timestamp);
    if (!date) return '';
    if (isToday(date)) return 'Today';
    if (isYesterday(date)) return 'Yesterday';
    return format(date, 'MMMM d, yyyy');
  };

  const formatLastSeen = (lastSeen) => {
    const date = safeDate(lastSeen);
    if (!date) return 'Offline';
    return `Last seen ${formatDistanceToNow(date, { addSuffix: true })}`;
  };

  const renderStatusTicks = (status) => {
    if (status === 'failed') {
      return <AlertCircle className="w-3.5 h-3.5 text-destructive shrink-0" />;
    }
    if (status === 'read') {
      return <CheckCheck className="w-3.5 h-3.5 text-[#38bdf8] drop-shadow-[0_0_2px_rgba(56,189,248,0.4)] shrink-0" />;
    }
    if (status === 'delivered') {
      return <CheckCheck className="w-3.5 h-3.5 opacity-80 shrink-0" />;
    }
    return <Check className="w-3.5 h-3.5 opacity-80 shrink-0" />;
  };

  const handleSwipeLeft = useCallback(() => {
    if (isMobileView && selectedChat && showSidebar) {
      setShowSidebar(false);
    }
  }, [isMobileView, selectedChat, showSidebar]);

  const handleSwipeRight = useCallback(() => {
    if (isMobileView && !showSidebar) {
      setShowSidebar(true);
    }
  }, [isMobileView, showSidebar]);

  const swipeRef = useSwipeGesture(handleSwipeLeft, handleSwipeRight, 70, 300);
  const displayChannels = allPartners;
  const activeError = chatError || reduxChatError;

  if (displayChannels.length === 0 && !userIdFromQuery && !selectedChat) {
    return (
      <div
        className="h-[calc(100vh-8rem)] flex items-center justify-center p-4 max-w-[1100px] mx-auto animate-fade-bg-in"
        ref={swipeRef}
      >
        <div className="dub-card w-full max-w-md p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-amber-500/10 border border-amber-500/20 mx-auto flex items-center justify-center text-amber-500">
            <AlertCircle className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h3 className="font-satoshi font-semibold text-lg text-foreground">No Active Connections</h3>
            <p className="text-xs text-muted-foreground leading-relaxed max-w-sm mx-auto">
              You need to connect with other developers and have your request accepted before opening real-time chat rooms.
            </p>
          </div>
          <Link to="/dashboard" className="block pt-2">
            <button className="dub-btn-primary text-xs py-2 px-5">Explore Developer Directory</button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div
      className="h-[calc(100vh-6rem)] max-w-[1100px] mx-auto py-2 px-2 sm:px-4 flex flex-col gap-4 font-inter animate-fade-bg-in"
      ref={swipeRef}
    >
      {isMobileView && selectedChat && !showSidebar && (
        <div className="md:hidden flex items-center justify-between p-3 dub-card border border-border">
          <div className="flex items-center gap-3">
            <button
              onClick={toggleSidebar}
              className="dub-btn-ghost p-1.5 text-muted-foreground hover:text-foreground"
              aria-label="Back to channels"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div className="flex items-center gap-2.5">
              <Avatar className="h-8 w-8 border border-border">
                <AvatarImage src={selectedChat?.profilePicture} alt={selectedChat?.name || 'User'} />
                <AvatarFallback className="bg-secondary text-xs">{selectedChat?.name?.[0] || 'U'}</AvatarFallback>
              </Avatar>
              <span className="font-satoshi font-semibold text-sm text-foreground">
                {selectedChat?.name || 'Unknown User'}
              </span>
            </div>
          </div>
          <span className="dub-pill text-[10px] py-0.5 px-2 bg-secondary">
            {onlineUsers[selectedChat?._id] === 'online' ? 'Online' : 'Offline'}
          </span>
        </div>
      )}

      {showSwipeHint && isMobileView && selectedChat && !showSidebar && (
        <div className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-black/80 border border-border text-white px-4 py-2.5 rounded-[10px] z-50 text-center animate-in fade-in duration-300 shadow-subtle text-xs">
          <p>Swipe right to view peer channels</p>
          <div className="flex justify-center mt-1 text-[#2563eb]">
            <ArrowLeft className="h-4 w-4 animate-pulse" />
          </div>
        </div>
      )}

      <div className="flex flex-1 gap-4 min-h-0">
        {(showSidebar || !isMobileView) && (
          <div className="dub-card w-full md:w-80 shrink-0 flex flex-col min-h-0 border border-border">
            <div className="p-4 border-b border-border flex items-center justify-between shrink-0">
              <h2 className="font-satoshi font-semibold text-base text-foreground">Peer Channels</h2>
              {isMobileView && selectedChat && (
                <button onClick={toggleSidebar} className="dub-btn-ghost p-1" aria-label="Close channel list">
                  <ArrowLeft className="h-4 w-4 text-muted-foreground" />
                </button>
              )}
            </div>
            <ScrollArea className="flex-1 overflow-y-auto">
              <div className="space-y-1 p-2">
                {displayChannels && Array.isArray(displayChannels) && displayChannels.length > 0 ? (
                  displayChannels.map((connection) => {
                    if (!connection || !connection._id) return null;
                    const isOnline = onlineUsers[connection._id] === 'online';
                    const isTyping = typingMap[connection._id];
                    const isSelected = activeChat === connection._id;

                    return (
                      <PeerChannelItem
                        key={connection._id}
                        connection={connection}
                        isOnline={isOnline}
                        isTyping={isTyping}
                        isSelected={isSelected}
                        unreadCount={unreadCounts?.[connection._id] || 0}
                        onSelect={handleSelectChat}
                      />
                    );
                  })
                ) : (
                  <div className="text-center py-8 text-xs text-muted-foreground">No peer channels found</div>
                )}
              </div>
            </ScrollArea>
          </div>
        )}

        {(!isMobileView || !showSidebar) && (
          <div className="dub-card flex-1 flex flex-col min-h-0 border border-border">
            {selectedChat ? (
              <>
                <div className="p-4 border-b border-border flex items-center justify-between shrink-0 hidden md:flex">
                  <div className="flex items-center gap-3">
                    <Avatar className="w-10 h-10 border border-border">
                      <AvatarImage src={selectedChat?.profilePicture} alt={selectedChat?.name || 'User'} />
                      <AvatarFallback className="bg-secondary font-semibold text-xs text-foreground">
                        {selectedChat?.name?.[0] || 'U'}
                      </AvatarFallback>
                    </Avatar>
                    <div>
                      <h3 className="font-satoshi font-semibold text-base text-foreground">
                        {selectedChat?.name || 'Unknown User'}
                      </h3>
                      {onlineUsers[selectedChat?._id] === 'online' ? (
                        <p className="text-[11px] text-[#16a34a] font-geist flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-[#16a34a] animate-pulse"></span>
                          Online now
                        </p>
                      ) : (
                        <p className="text-[11px] text-muted-foreground font-geist">
                          {formatLastSeen(lastSeenMap[selectedChat?._id])}
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                <div
                  ref={messagesContainerRef}
                  onScroll={handleScroll}
                  className="flex-1 overflow-y-auto flex flex-col min-h-0 p-4 pb-6 space-y-3"
                >
                  {activeError && (
                    <div className="p-2.5 bg-destructive/15 border border-destructive/30 rounded-lg text-xs text-destructive flex items-center justify-between shrink-0 mb-2">
                      <div className="flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>{activeError}</span>
                      </div>
                      <button
                        onClick={() => {
                          setChatError(null);
                          dispatch(setChatSliceError(null));
                        }}
                        className="font-bold px-1.5 hover:opacity-75"
                      >
                        ✕
                      </button>
                    </div>
                  )}
                  {isLoadingMore && (
                    <div className="text-center py-2 text-xs text-muted-foreground font-geist">
                      Loading prior messages...
                    </div>
                  )}
                  <div className="space-y-3 flex-1">
                    {messages && activeChat && messages[activeChat] && messages[activeChat].length > 0 ? (
                      messages[activeChat].map((msg, index) => {
                        if (!msg) return null;
                        const senderId = msg.sender || msg.senderId;
                        const isSentByMe = senderId === user?._id;

                        let showDateDivider = false;
                        const msgDateStr = formatDateHeader(msg.createdAt || msg.timestamp);
                        if (index === 0) {
                          showDateDivider = true;
                        } else {
                          const prevMsg = messages[activeChat][index - 1];
                          if (prevMsg) {
                            const prevDateStr = formatDateHeader(prevMsg.createdAt || prevMsg.timestamp);
                            if (msgDateStr !== prevDateStr) {
                              showDateDivider = true;
                            }
                          }
                        }

                        return (
                          <MessageBubble
                            key={msg._id || `msg-${index}`}
                            msg={msg}
                            isSentByMe={isSentByMe}
                            showDateDivider={showDateDivider}
                            msgDateStr={msgDateStr}
                            formatMessageTime={formatMessageTime}
                            renderStatusTicks={renderStatusTicks}
                          />
                        );
                      })
                    ) : (
                      <div className="text-center py-12 text-xs text-muted-foreground font-geist">
                        {loading
                          ? 'Loading message history...'
                          : 'No messages yet. Say hello to initiate discussion!'}
                      </div>
                    )}
                  </div>
                  {typingMap[selectedChat?._id] && (
                    <div className="flex items-center gap-1.5 px-3 py-1.5 bg-secondary border border-border rounded-[10px] w-fit text-[11px] text-[#2563eb] font-geist animate-pulse">
                      <span>{selectedChat.name} is typing...</span>
                    </div>
                  )}
                  <div ref={messagesEndRef} className="shrink-0 h-px" />
                </div>

                <div className="p-3 border-t border-border shrink-0 bg-card">
                  <form onSubmit={handleSendMessage} className="flex gap-2">
                    <input
                      type="text"
                      value={message}
                      onChange={handleInputChange}
                      placeholder="Type a message or code snippet..."
                      className="dub-input flex-1 text-xs sm:text-sm py-2.5"
                      autoComplete="off"
                    />
                    <button
                      type="submit"
                      disabled={!message.trim()}
                      className="dub-btn-primary px-4 py-2.5 text-xs flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">Send</span>
                    </button>
                  </form>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center justify-center h-full p-8 text-center space-y-3">
                <div className="w-12 h-12 rounded-full bg-secondary border border-border mx-auto flex items-center justify-center text-muted-foreground">
                  <Users className="h-6 w-6 text-[#2563eb]" />
                </div>
                <div className="space-y-1">
                  <h3 className="font-satoshi font-semibold text-base text-foreground">No Chat Selected</h3>
                  <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                    {displayChannels && displayChannels.length > 0
                      ? 'Select a peer channel from the left sidebar to open real-time Socket.IO discussion.'
                      : 'Connect with verified developers or message job applicants to initiate conversation.'}
                  </p>
                </div>
                {isMobileView && displayChannels && displayChannels.length > 0 && (
                  <button onClick={toggleSidebar} className="dub-btn-outline text-xs py-2 px-4 mt-2">
                    Show Peer Channels
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default ChatPage;
