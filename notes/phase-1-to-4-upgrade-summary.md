# Upgrade Notes — DevConnect (`mini-project`)

Branch: `upgrade`

## Phase 1: Architecture, Security & Distributed Infrastructure
- Split `backend/app.js` (pure Express factory) from `backend/index.js` (startup + `SIGTERM`/`SIGINT` graceful shutdown for HTTP, Socket.IO, Redis, MongoDB).
- Added `backend/utils/sanitize.js` (`escapeRegex`, `escapeHtml`, `parseBoolean`, `isValidObjectId`, `ALLOWED_ORIGINS` CORS allowlist).
- Added `backend/middleware/errorHandler.js` (`X-Request-Id`, security headers, 404 handler, normalized Mongoose/CORS/JWT error handler).
- Upgraded `backend/config/redis.js` with `createRedisClient`, `isRedisReady`, `arePubSubReady`, and explicit lifecycle management.
- Built `HybridRedisStore` in `backend/middleware/rateLimiter.js` (`INCR` + `PEXPIRE` shared across replicas with automatic local fallback) + added `contactLimiter` and `messageLimiter`.
- Added `backend/utils/cache.js` Redis cache-aside helper with prefix invalidation.

## Phase 2: Horizontally Scalable Real-Time Engine (Redis Pub/Sub + Distributed Presence)
- Created `backend/utils/presence.js` using Redis Sets (`presence:sockets:<userId>` with 90s sliding TTL + `presence:last_seen:<userId>`) so multi-tab users across multiple backend instances stay online until their last socket disconnects and server crashes never leave ghost online users.
- Overhauled `backend/utils/socket.js`:
  - Mandatory JWT handshake verification (`io.use(...)`).
  - Dual-ready `@socket.io/redis-adapter` attachment (`pub` + `sub` ready guard).
  - Server-derived `socket.data.userId` preventing sender/room impersonation.
  - Per-socket sliding-window rate limiter, `clientMessageId` idempotency, atomic `Chat.findOneAndUpdate` / `arrayFilters` updates, and cross-server delivery detection.
- Updated `backend/models/Chat.js` to remove the fragile duplicate-pop `pre('save')` hook and add `clientMessageId` indexing.

## Phase 3: Backend Controller & Model Fixes
- `userController.js`: Normalized email case, guarded OAuth users without password on login, returned full profile fields (`coverImage`, `location`, `openToCollab`, `pinnedProjects`, `githubStats`, `githubRepos`), escaped regex + capped search limits, aligned `logout` cookie options, added Redis profile caching.
- `authController.js`: Added OAuth CSRF `state` cookie check, switched redirect token handoff to URL hash fragment (`#oauth=success&token=...`), and added strict GitHub username validation.
- `connectionController.js`: Reused rejected connections on re-request (fixing `E11000` crash) and filtered null deleted-user refs.
- `postController.js`: Fixed FormData `"false"` boolean bug, switched likes/comments to atomic `$addToSet`/`$pull`/`$push`, fixed `top` tab pagination, and added Redis feed caching.
- `jobController.js`: Escaped regex search (fixing `"C++"` crash), added atomic duplicate-application guard, validated status enum, and notified applicants on status updates.
- `messageController.js`: Removed duplicate DB query, added content validation, switched to atomic updates + distributed presence + notification emission, and used `{ messages: { $slice: -1 } }` projection in `getConversations`.
- `contactController.js`: Escaped all HTML entities and validated email format.
- Added missing compound indexes in `Connection.js` and `Job.js`.

## Phase 4: Frontend Real-Time, Redux & UI Fixes
- `socketService.js`: Passed JWT in Socket.IO handshake `auth`, wired live `socketStatus`, added 30s presence heartbeat, 5s typing auto-expiry, `message_error` handling, and fixed stale `activeChatId` on `message_sent`.
- `presenceSlice.js` & `chatSlice.js`: Added `socketStatus`, `unreadCounts`, per-chat `paginationByChat`, `markMessageFailed`, structured presence parsing, and serialized Redux error strings.
- `Sidebar.jsx`, `ChatPage.jsx`, `NotificationBell.jsx`, `JobsPage.jsx`, `FeedPage.jsx`, `App.jsx`, `authSlice.js`: Fixed hardcoded socket status, missing unread badge & active badge contrast, mobile chat squish, query-param chat switching, REST fallback status update, notification deep-linking, mobile dropdown overflow, full job filters, and socket disconnect on logout/session expiry.
