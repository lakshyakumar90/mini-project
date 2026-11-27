const crypto = require('crypto');

/**
 * Attaches an X-Request-Id header to every request/response for log correlation.
 */
const requestIdMiddleware = (req, res, next) => {
  const incomingId = req.headers['x-request-id'];
  const requestId = (typeof incomingId === 'string' && incomingId.trim()) || crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);
  next();
};

/**
 * Lightweight security headers middleware (no extra dependency required).
 */
const securityHeaders = (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '0');
  res.removeHeader('X-Powered-By');
  next();
};

/**
 * 404 handler for unmatched API routes.
 */
const notFoundHandler = (req, res) => {
  res.status(404).json({
    success: false,
    message: `Route not found: ${req.method} ${req.originalUrl}`,
    requestId: req.requestId
  });
};

/**
 * Centralized Express error handler that normalizes Mongoose, CORS, JWT,
 * and application errors into a consistent JSON contract.
 */
// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  let statusCode = err.statusCode || err.status || 500;
  let message = err.message || 'Internal server error';

  // Mongoose CastError (invalid ObjectId)
  if (err.name === 'CastError') {
    statusCode = 400;
    message = `Invalid ${err.path || 'identifier'} format`;
  }

  // Mongoose ValidationError
  if (err.name === 'ValidationError') {
    statusCode = 400;
    message = Object.values(err.errors || {})
      .map((e) => e.message)
      .join(', ') || 'Validation failed';
  }

  // MongoDB Duplicate Key Error
  if (err.code === 11000) {
    statusCode = 409;
    const fields = Object.keys(err.keyPattern || {});
    message = fields.length
      ? `Duplicate value for ${fields.join(', ')}`
      : 'Resource already exists';
  }

  // CORS origin rejection
  if (err.message && err.message.startsWith('CORS:')) {
    statusCode = 403;
  }

  // Payload too large
  if (err.type === 'entity.too.large') {
    statusCode = 413;
    message = 'Request payload is too large';
  }

  if (statusCode >= 500 && process.env.NODE_ENV !== 'test') {
    console.error(`[${req.requestId || 'no-req-id'}] Error:`, err);
  }

  res.status(statusCode).json({
    success: false,
    message,
    requestId: req.requestId
  });
};

module.exports = {
  requestIdMiddleware,
  securityHeaders,
  notFoundHandler,
  errorHandler
};
