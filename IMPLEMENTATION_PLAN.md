# DevConnect (`mini-project`) — Comprehensive Bug Audit, System Design & Implementation Plan

> **Repository:** `https://github.com/lakshyakumar90/mini-project`
>
> **Branch:** `upgrade`
>
> **Stack:** Express 5 · MongoDB/Mongoose · Socket.IO 4 · ioredis · React 19 · Redux Toolkit · Tailwind CSS v4

## 1. How DevConnect Currently Works

DevConnect is a full-stack developer networking platform consisting of:

* **Backend (`backend/`):** Express 5 REST API + Socket.IO server sharing a single HTTP server (`index.js`), MongoDB via Mongoose (`User`, `Post`, `Job`, `Connection`, `Chat`, `Notification`), Redis via `ioredis` (`config/redis.js`), Multer + Cloudinary uploads (`middleware/upload.js`), and Nodemailer for the contact form.

* **Frontend (`frontend/`):** React 19 SPA with Vite 6, Redux Toolkit (`auth`, `posts`, `jobs`, `connections`, `chat`, `notifications`, `presence`, `userProfile`, `feed`), Axios (`services/apiClient.js`), and a singleton Socket.IO client (`services/socketService.js`) mounted inside `MainLayout.jsx`.

* **Real-Time Architecture:** Socket.IO powers direct messaging (`send_message`, `receive_message`, `message_sent`, `message_delivered`, `mark_messages_read`), typing indicators (`typing_start`, `typing_stop`), online/offline presence (`user_status_change`, `get_users_status`), and live notifications (`notification`).

## 2. Complete Bug Audit (Code-Evidenced)

### A. Real-Time & Socket.IO Bugs (Why real-time breaks intermittently)

| \# | Severity | Location | Bug & Root Cause | Fix | 
| ----- | ----- | ----- | ----- | ----- | 
| RT-1 | **Critical** | `backend/utils/socket.js:64-101` | **Unauthenticated Socket Identity:** Any client can emit `register_user(victimId)` or spoof `sender` in `send_message`, joining another user's private room and reading/sending messages as them. | Verify JWT in `io.use()` handshake middleware (from `socket.handshake.auth.token` or `jwt` cookie); set `socket.data.userId` server-side and derive sender/room strictly from it. | 
| RT-2 | **Critical** | `backend/utils/socket.js:38-53` | **Redis Adapter Attachment Race:** Only listens to `pubClient.on('ready')`, ignoring `subClient.on('ready')`. If `pubClient` connects before `subClient`, `subClient.status !== 'ready'` and the adapter is **never attached**. Also lacks a single-attach guard on reconnect. | Wait for **both** `pubClient` and `subClient` ready events with an `adapterAttached` idempotency guard and explicit error logging. | 
| RT-3 | **Critical** | `backend/utils/socket.js:21, 74-134, 221-225, 347-376` | **Broken Multi-Server Presence & Ghost Online Users:** Uses process-local `localPresenceMap`. In a multi-server deployment, disconnecting 1 tab on Server A marks the user offline globally even while Tab 2 is active on Server B; `initialStatus = 'delivered'` only checks local memory; Redis `user_presence` has no TTL so server crashes leave users permanently "online". | Replace with **Distributed Redis Presence** (`presence:sockets:<userId>` Redis Set with TTL + per-server socket tracking + heartbeat). Only mark offline when distributed socket count drops to 0. | 
| RT-4 | **High** | `backend/models/Chat.js:38-60` & `backend/utils/socket.js:247` | **Duplicate-Pop Emits Wrong Message:** `Chat.pre('save')` pops a duplicate message from `this.messages`, then `socket.js` reads `chat.messages[chat.messages.length - 1]` and broadcasts the *previous* message as the new one! | Replace heuristic 2-second pop with explicit `clientMessageId` idempotency key + atomic `$push` writes. | 
| RT-5 | **High** | `frontend/src/services/socketService.js:151-160` | **Stale `activeChatId` on `message_sent`:** Uses `socketService.getActiveChatId()` instead of the receiver ID from the ACK payload. Switching chats before ACK leaves the sent message stuck on `temp-` ID forever. | Include `receiverId` / `chatId` in `message_sent` payload from server and use `data.chatId || data.receiverId` on client. | 
| RT-6 | **High** | `frontend/src/services/socketService.js` | **Missing `message_error` Handler:** Server emits `message_error` on failure/rejection, but client ignores it—optimistic bubbles look "sent" when actually rejected. | Listen for `message_error`, mark/remove failed temp message, and expose error state to `ChatPage`. | 
| RT-7 | **High** | `frontend/src/pages/ChatPage.jsx:201-213` | **Missed Initial Presence Fetch:** If `ChatPage` mounts before the socket connects, `get_users_status` is skipped and never retried once connected—all peers appear "Offline". | Track live `socketStatus` (`connected`/`reconnecting`/`disconnected`) in `presenceSlice` and re-query `get_users_status` whenever `socketStatus === 'connected'`. | 
| RT-8 | **Medium** | `backend/utils/socket.js:122-125` & `presenceSlice.js:22-32` | **Raw `offline:<timestamp>` String Bug:** `get_users_status` returns `"offline:2026-..."` directly; `presenceSlice` puts that raw string into `onlineUsers[id]` and never populates `lastSeenMap[id]`. | Normalize presence responses into `{ status: 'online' | 'offline', lastSeen }` and parse cleanly in `presenceSlice`. | 
| RT-9 | **Medium** | `frontend/src/services/socketService.js:104-115` | **Stuck Typing Indicators:** If a peer disconnects mid-typing, `typing_stop` never fires and `"Typing..."` stays stuck forever. | Add a 5-second auto-expiry timer per sender in `socketService` and clear typing status on `user_status_change` (`offline`). | 
| RT-10 | **Medium** | `frontend/src/store/slices/authSlice.js:90-99` & `App.jsx:75-78` | **Socket Not Disconnected on Logout / Session Expiry:** Old user's socket remains connected across logout/login in the same tab. | Call `socketService.disconnect()` on `logoutUser` and `AUTH_EXPIRED_EVENT`, and pass live JWT in `auth: { token }`. | 

### B. Backend Security, Logic & Database Bugs

| \# | Severity | Location | Bug & Root Cause | Fix | 
| ----- | ----- | ----- | ----- | ----- | 
| BE-1 | **Critical** | `backend/index.js:19-23` & `socket.js:26-30` | **Wide-Open CORS with Credentials:** `origin: (o, cb) => cb(null, true)` allows any website to make credentialed API/Socket calls. | Enforce `ALLOWED_ORIGINS` allowlist (with localhost dev defaults) across HTTP and Socket.IO. | 
| BE-2 | **High** | `backend/controllers/jobController.js:29`, `userController.js:269,400`, `postController.js:20` | **Regex Crash / ReDoS:** Unescaped search strings passed to `new RegExp()` crash on developer terms like `"C++"` or `"Node.js ("`! | Escape regex metacharacters via `escapeRegex()` helper + cap `limit` pagination. | 
| BE-3 | **High** | `backend/controllers/connectionController.js:24-48` | **Re-Request After Rejection Crashes (`E11000`):** Existing `rejected` connection hits unique index `{ requester, recipient }` on re-request. | Reuse/reset rejected connection document to `pending` with updated `requester`/`recipient`. | 
| BE-4 | **High** | `backend/controllers/userController.js:137-149, 346` | **Incomplete Profile Payloads:** `getProfile` and `getUserById` omit `coverImage`, `location`, `openToCollab`, `pinnedProjects`, `githubUsername`, `githubStats`, `githubRepos`. | Return full profile fields consistently. | 
| BE-5 | **High** | `backend/controllers/userController.js:51, 80, 86, 366` | **Auth Edge Cases:** Case-sensitive email lookup; OAuth users crash `bcrypt.compare(pw, undefined)`; `logout` cookie lacks `sameSite`/`secure` matching login. | Normalize email (`trim().toLowerCase()`), guard `!user.password`, align `logout` cookie attributes with `NODE_ENV`. | 
| BE-6 | **High** | `backend/controllers/contactController.js:45-100` | **Email HTML Injection & No Rate Limit:** Raw user input interpolated into HTML emails; no email validation; no rate limiter. | Escape all HTML entities, validate email with `validator.isEmail`, add `contactLimiter`. | 
| BE-7 | **High** | `backend/controllers/postController.js:101, 176-186, 30-43` | **FormData Boolean Bug, Non-Atomic Likes & Broken Top Pagination:** `Boolean("false") === true`; `post.save()` loses concurrent likes; `_id < cursor` breaks `likesCount` sort. | Parse booleans/JSON safely; use atomic `$addToSet`/`$pull`; fix `top` tab pagination with offset/page fallback. | 
| BE-8 | **Medium** | `backend/controllers/messageController.js:132, 190, 259` | **Duplicate Query, Missing Validation & Full-History RAM Load:** Queries `Connection` twice; skips content validation; `getConversations` loads every message of every chat into memory; REST `sendMessage` skips notification. | Remove duplicate query, validate content, use `{ messages: { $slice: -1 } }` projection + unread count, emit notification, use atomic updates. | 
| BE-9 | **Medium** | `backend/controllers/authController.js:14-35, 168, 186` | **OAuth CSRF & Trailing-Slash Sync Bug:** Missing `state` verification on GitHub OAuth; `syncGitHub` fails on trailing slash and lacks username regex validation. | Add signed/cookie-backed OAuth `state` verification and strict GitHub username validation (`^[a-zA-Z0-9-]{1,39}$`). | 
| BE-10 | **Medium** | `backend/controllers/connectionController.js:158,199`, `jobController.js:133,245` | **Null-Ref Crashes & Missing Enum Check:** Deleted user refs throw `TypeError`; `updateApplicationStatus` lacks enum validation and applicant notification. | Filter null refs safely; validate status enum and notify applicant on status update. | 

### C. Frontend UI & State Bugs

| \# | Severity | Location | Bug & Root Cause | Fix | 
| ----- | ----- | ----- | ----- | ----- | 
| UI-1 | **High** | `frontend/src/components/layout/Sidebar.jsx:13, 89, 102-112` | **Fake Hardcoded Socket Status & Broken Unread Badge:** `state.chat.unreadCounts` doesn't exist (always 0); "Socket.IO Active" is hardcoded green even offline; active nav badge is blue-on-blue (invisible). | Implement real `unreadCounts` in `chatSlice`, bind live `socketStatus` indicator, fix active badge contrast (`bg-white text-[#2563eb]`). | 
| UI-2 | **High** | `frontend/src/pages/ChatPage.jsx:240-247, 485-488, 654` | **Chat Navigation, Mobile Squish & REST Fallback Bugs:** Clicking `/chat?userId=B` while viewing A does nothing; mobile shows sidebar + empty chat area side-by-side; REST fallback never replaces `tempId`; `PeerChannelItem` ignores `lastMessageText`. | React to `userIdFromQuery` changes; fix mobile conditional render; update temp message from REST response; show `lastMessageText` + unread badge per peer. | 
| UI-3 | **Medium** | `frontend/src/components/notifications/NotificationBell.jsx:35, 84, 151` | **Notification Deep-Link & Mobile Overflow:** Message notifications route to `/chat` instead of `/chat?userId=<sender>`; dropdown overflows narrow screens; delete button invisible on touch devices. | Route to `/chat?userId=...`, use responsive width `w-[calc(100vw-2rem)] sm:w-96`, make delete visible on mobile. | 
| UI-4 | **Medium** | `frontend/src/store/slices/chatSlice.js:10, 93-99, 178` & `authSlice.js` | **Global Pagination, Stale Partner List & Non-Serializable Errors:** Single `pagination` shared across chats; `setChatPartners` ignores preview updates; raw `Error` objects dispatched to Redux. | Store `paginationByChat[chatId]`, update partner previews cleanly, serialize error messages to strings. | 
| UI-5 | **Medium** | `frontend/src/pages/JobsPage.jsx:100, 117, 178` & `FeedPage.jsx:134` | **Missing Job Filter Options & Stale Reset:** Missing `part-time`, `freelance`, `internship`, `onsite` filters; reset doesn't clear `searchInput`; Feed retry drops `selectedTag`. | Add all schema filter options, sync `searchInput` on reset, pass `tag: selectedTag` on Feed retry. | 
| UI-6 | **Low** | `frontend/src/pages/ChatPage.jsx:501, 679` | **Invalid Date Crash:** `date-fns` throws `RangeError` if timestamp is malformed. | Guard date parsing with `Number.isNaN(date.getTime())`. | 

## 3. System Design Improvements (Scaling Beyond Single-Instance)

1. **Multi-Server Real-Time Backbone (Redis Pub/Sub + Socket.IO Adapter):**

   * `@socket.io/redis-adapter` synchronized on both `pubClient` and `subClient` readiness, enabling seamless room broadcasts (`io.to(userId)`) across horizontally scaled Node.js instances behind a load balancer.

   * **Distributed Presence Manager (`backend/utils/presence.js`):** Tracks active sockets in Redis (`presence:sockets:<userId>` Set with TTL + heartbeat refresh) with automatic local-memory fallback when Redis is unavailable. Supports multi-tab users across different servers without premature offline flips.

   * **Idempotent Message Pipeline:** Client-supplied `clientMessageId` prevents duplicate persistence on retries without losing legitimate repeated messages.

2. **Distributed Redis Rate Limiting (`backend/middleware/rateLimiter.js`):**

   * Custom lightweight Redis fixed-window store (`INCR` + `PEXPIRE`) shared across all API replicas, with seamless fallback to in-memory limiting when Redis is down.

3. **Redis Cache-Aside Layer (`backend/utils/cache.js`):**

   * Short-TTL caching for hot read endpoints (user profiles, feed page 1) with explicit invalidation on writes.

4. **Clean App/Server Separation, Security Hardening & Graceful Shutdown:**

   * Extract `backend/app.js` (Express app factory) from `backend/index.js` (startup & graceful shutdown).

   * Add `X-Request-Id` correlation header, security headers middleware, centralized `errorHandler` & `notFoundHandler`, payload size limits (`1mb`), and `/health` readiness reporting (`mongodb`, `redis`, `socketAdapter`).

5. **Atomic Database Writes & Missing Indexes:**

   * Replace read-modify-write `save()` patterns with atomic `$push`, `$addToSet`, `$pull`, and `arrayFilters` updates; add compound indexes on `Connection`, `Job`, and `User`.

6. **Automated Test Pyramid & CI Readiness:**

   * Backend unit + API integration + Socket.IO auth/security + **live 2-server Redis Pub/Sub cross-instance integration tests**.

   * Frontend unit tests for Redux slices (`chatSlice`, `presenceSlice`, `notificationSlice`) and `socketService`.

## 4. Phased Implementation Plan

| Phase | Scope | Key Files | Verification | 
| ----- | ----- | ----- | ----- | 
| **Phase 1** | **Architecture, Security & Infrastructure Foundation** — Split `app.js`/`index.js`, strict CORS allowlist, security headers, request IDs, centralized error handler, regex escape helper, Redis client lifecycle + Redis-backed rate limiter + cache-aside helper, graceful shutdown. | `backend/app.js`, `backend/index.js`, `backend/config/redis.js`, `backend/middleware/rateLimiter.js`, `backend/middleware/errorHandler.js`, `backend/utils/cache.js`, `backend/utils/sanitize.js` | Unit tests for sanitization, cache, rate limiter, CORS & health endpoint | 
| **Phase 2** | **Horizontally Scalable Real-Time Engine & Distributed Presence** — JWT Socket.IO handshake auth, dual-ready Redis Pub/Sub adapter, distributed Redis multi-tab presence manager, atomic message/read/delivered handlers, `clientMessageId` idempotency, socket event rate limiting. | `backend/utils/presence.js`, `backend/utils/socket.js`, `backend/models/Chat.js` | Socket.IO auth/impersonation tests + **live 2-server Redis Pub/Sub integration test** | 
| **Phase 3** | **Backend Controller & Model Bug Fixes** — Fix `userController`, `authController`, `connectionController`, `postController`, `jobController`, `messageController`, `contactController`, and add missing DB indexes. | `backend/controllers/*.js`, `backend/models/*.js`, `backend/routes/*.js` | Supertest API integration tests for all controllers & edge cases | 
| **Phase 4** | **Frontend Real-Time, Redux & UI Fixes** — Auth handshake token in `socketService`, live `socketStatus`, typing auto-expiry, `message_error` handling, per-chat pagination & `unreadCounts`, `ChatPage` mobile/query/REST-fallback fixes, `Sidebar`, `NotificationBell`, `JobsPage`, `FeedPage` fixes. | `frontend/src/services/socketService.js`, `frontend/src/store/slices/*.js`, `frontend/src/pages/ChatPage.jsx`, `Sidebar.jsx`, `NotificationBell.jsx`, `JobsPage.jsx`, `FeedPage.jsx`, `App.jsx` | Frontend Vitest suite + ESLint + production `vite build` | 
| **Phase 5** | **Documentation, Notes & Final Verification** — Per-phase notes in `notes/`, update `docs/project-notes/14-improvements-and-technical-debt.md`, run full backend + frontend test suites and build. | `notes/phase-*.md`, `IMPLEMENTATION_PLAN.md` | 100% passing tests & clean build | 
