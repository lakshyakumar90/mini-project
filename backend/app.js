const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const path = require('path');
const mongoose = require('mongoose');
const { isOriginAllowed } = require('./utils/sanitize');
const { isRedisReady } = require('./config/redis');
const {
  requestIdMiddleware,
  securityHeaders,
  notFoundHandler,
  errorHandler
} = require('./middleware/errorHandler');

const createApp = () => {
  const app = express();

  // Trust first proxy (required for express-rate-limit behind reverse proxies like Render)
  app.set('trust proxy', 1);

  // Request ID + Security Headers
  app.use(requestIdMiddleware);
  app.use(securityHeaders);

  // Strict CORS allowlist with credentials
  app.use(
    cors({
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) {
          return callback(null, true);
        }
        return callback(new Error(`CORS: Origin "${origin}" is not allowed`));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
    })
  );

  // Body & cookie parsing with explicit payload size limit
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));
  app.use(cookieParser());
  app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

  // Health / Readiness endpoints (no auth, no DB wait)
  const healthHandler = (req, res) => {
    const dbStates = ['disconnected', 'connected', 'connecting', 'disconnecting'];
    const dbStatus = dbStates[mongoose.connection.readyState] || 'unknown';
    let socketAdapter = 'none';
    try {
      const socketUtil = require('./utils/socket');
      if (socketUtil.getAdapterStatus) {
        socketAdapter = socketUtil.getAdapterStatus();
      }
    } catch {
      // ignore
    }

    res.status(200).json({
      status: 'ok',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      services: {
        mongodb: dbStatus,
        redis: isRedisReady() ? 'connected' : 'fallback',
        socketAdapter
      }
    });
  };

  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);

  // API Routes
  app.use('/api/auth', require('./routes/authRoutes'));
  app.use('/api/posts', require('./routes/postRoutes'));
  app.use('/api/jobs', require('./routes/jobRoutes'));
  app.use('/api/users', require('./routes/userRoutes'));
  app.use('/api/connections', require('./routes/connectionRoutes'));
  app.use('/api/notifications', require('./routes/notificationRoutes'));
  app.use('/api/messages', require('./routes/messageRoutes'));
  app.use('/api/contact', require('./routes/contactRoutes'));

  // 404 & Centralized Error Handler
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

module.exports = createApp;
