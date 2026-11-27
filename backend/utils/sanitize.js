const mongoose = require('mongoose');

/**
 * Escapes all RegExp metacharacters in user input to prevent ReDoS
 * and SyntaxError crashes (e.g. searching for "C++" or "Node.js (").
 */
const escapeRegex = (str = '') => {
  if (typeof str !== 'string') return '';
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

/**
 * Escapes HTML special characters to prevent HTML/XSS injection
 * in email templates and rendered markup.
 */
const escapeHtml = (str = '') => {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

/**
 * Parses boolean values safely from both JSON bodies and multipart/form-data strings.
 * Prevents Boolean("false") === true bug.
 */
const parseBoolean = (val, defaultValue = false) => {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const normalized = val.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0' || normalized === '') return false;
  }
  if (typeof val === 'number') return val !== 0;
  return defaultValue;
};

/**
 * Validates MongoDB ObjectId strings cleanly before querying.
 */
const isValidObjectId = (id) => {
  return Boolean(id && mongoose.Types.ObjectId.isValid(id));
};

/**
 * Builds the CORS origin allowlist from env vars + safe localhost dev defaults.
 */
const getAllowedOrigins = () => {
  const configured = [
    process.env.FRONTEND_URL,
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : [])
  ]
    .map((o) => (o || '').trim().replace(/\/+$/, ''))
    .filter(Boolean);

  const devDefaults =
    process.env.NODE_ENV === 'production'
      ? []
      : ['http://localhost:5173', 'http://localhost:3000', 'http://127.0.0.1:5173', 'http://127.0.0.1:3000'];

  return Array.from(new Set([...configured, ...devDefaults]));
};

const isOriginAllowed = (origin) => {
  // Allow non-browser / server-to-server requests (curl, mobile, health checks)
  if (!origin) return true;
  const normalized = origin.replace(/\/+$/, '');
  const allowlist = getAllowedOrigins();
  if (allowlist.length === 0) return process.env.NODE_ENV !== 'production';
  return allowlist.includes(normalized);
};

module.exports = {
  escapeRegex,
  escapeHtml,
  parseBoolean,
  isValidObjectId,
  getAllowedOrigins,
  isOriginAllowed
};
