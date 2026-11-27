process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-key';
process.env.ALLOWED_ORIGINS = 'https://devconnect.example.com';

const request = require('supertest');
const createApp = require('../app');
const {
  escapeRegex,
  escapeHtml,
  parseBoolean,
  isOriginAllowed,
  isValidObjectId
} = require('../utils/sanitize');
const { HybridRedisStore } = require('../middleware/rateLimiter');

describe('Sanitization, CORS, Health & Rate Limiter', () => {
  const app = createApp();

  test('escapeRegex safely escapes regex metacharacters like C++ and C#', () => {
    const pattern = escapeRegex('C++ (Node.js) [v20]*');
    expect(() => new RegExp(pattern, 'i')).not.toThrow();
    expect(new RegExp(pattern, 'i').test('Looking for C++ (Node.js) [v20]* dev')).toBe(true);
    expect(new RegExp(pattern, 'i').test('Java dev')).toBe(false);
  });

  test('escapeHtml neutralizes script tags and quotes', () => {
    const escaped = escapeHtml('<script>alert("xss")</script>');
    expect(escaped).toBe('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
  });

  test('parseBoolean handles FormData string booleans accurately', () => {
    expect(parseBoolean('false')).toBe(false);
    expect(parseBoolean('FALSE')).toBe(false);
    expect(parseBoolean('0')).toBe(false);
    expect(parseBoolean('')).toBe(false);
    expect(parseBoolean('true')).toBe(true);
    expect(parseBoolean('1')).toBe(true);
    expect(parseBoolean(true)).toBe(true);
    expect(parseBoolean(false)).toBe(false);
  });

  test('isValidObjectId validates 24-char hex IDs only', () => {
    expect(isValidObjectId('507f1f77bcf86cd799439011')).toBe(true);
    expect(isValidObjectId('not-an-id')).toBe(false);
    expect(isValidObjectId('')).toBe(false);
  });

  test('CORS allowlist accepts configured origin and rejects unauthorized origins', () => {
    expect(isOriginAllowed('https://devconnect.example.com')).toBe(true);
    expect(isOriginAllowed('http://localhost:5173')).toBe(true);
    expect(isOriginAllowed('https://evil-attacker.com')).toBe(false);
  });

  test('GET /health returns readiness info, X-Request-Id, and security headers', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.services).toHaveProperty('mongodb');
    expect(res.body.services).toHaveProperty('redis');
    expect(res.body.services).toHaveProperty('socketAdapter');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  test('Rejects disallowed CORS origin with 403', async () => {
    const res = await request(app)
      .get('/health')
      .set('Origin', 'https://evil-site.example');
    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
  });

  test('Returns 404 JSON for unknown routes', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.requestId).toBeTruthy();
  });

  test('HybridRedisStore falls back to in-memory counter when Redis is not connected', async () => {
    const store = new HybridRedisStore('rl:test:', 5000);
    const first = await store.increment('127.0.0.1');
    const second = await store.increment('127.0.0.1');
    expect(first.totalHits).toBe(1);
    expect(second.totalHits).toBe(2);
    await store.resetKey('127.0.0.1');
    const afterReset = await store.increment('127.0.0.1');
    expect(afterReset.totalHits).toBe(1);
  });
});
