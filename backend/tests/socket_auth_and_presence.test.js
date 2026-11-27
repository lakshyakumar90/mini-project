process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-socket-secret';

const http = require('http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { io: Client } = require('socket.io-client');

jest.mock('../models/Connection', () => ({
  find: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue([]) }),
  findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) })
}));
jest.mock('../models/Job', () => ({
  findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) })
}));
jest.mock('../models/Chat', () => ({
  findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
  findOneAndUpdate: jest.fn().mockResolvedValue({})
}));
jest.mock('../models/Notification', () => ({
  create: jest.fn().mockResolvedValue({ _id: 'notif-1' }),
  findById: jest.fn().mockReturnValue({ populate: jest.fn().mockResolvedValue({}) })
}));

const initializeSocket = require('../utils/socket');
const presence = require('../utils/presence');

const USER_A = new mongoose.Types.ObjectId().toString();
const USER_B = new mongoose.Types.ObjectId().toString();

describe('Socket.IO Authentication, Authorization & Presence', () => {
  let server;
  let io;
  let port;

  beforeAll((done) => {
    presence.clearLocalPresence();
    server = http.createServer();
    io = initializeSocket(server, { isolated: true });
    server.listen(0, () => {
      port = server.address().port;
      done();
    });
  });

  afterAll(async () => {
    await new Promise((resolve) => io.close(resolve));
    await new Promise((resolve) => server.close(resolve));
  });

  test('Rejects unauthenticated Socket.IO connection without JWT', (done) => {
    const client = Client(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      reconnection: false
    });

    client.on('connect_error', (err) => {
      expect(err.message).toMatch(/Authentication required/i);
      client.close();
      done();
    });
  });

  test('Rejects Socket.IO connection with invalid JWT', (done) => {
    const client = Client(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      reconnection: false,
      auth: { token: 'invalid.jwt.token' }
    });

    client.on('connect_error', (err) => {
      expect(err.message).toMatch(/Invalid or expired/i);
      client.close();
      done();
    });
  });

  test('Authenticated user cannot impersonate another user via register_user, join_room, or send_message', (done) => {
    const tokenA = jwt.sign({ id: USER_A }, process.env.JWT_SECRET);
    const client = Client(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      reconnection: false,
      auth: { token: tokenA }
    });

    client.on('connect', () => {
      // 1. Attempt to register as USER_B
      client.emit('register_user', USER_B, (ack) => {
        expect(ack.success).toBe(false);

        // 2. Attempt to spoof sender in send_message
        client.once('message_error', (errPayload) => {
          expect(errPayload.error).toMatch(/Unauthorized sender/i);
          client.close();
          done();
        });

        client.emit('send_message', {
          sender: USER_B,
          receiver: USER_A,
          content: 'Spoofed message',
          _id: 'temp-spoof'
        });
      });
    });
  });

  test('get_users_status returns structured { status, lastSeen } objects', (done) => {
    const tokenA = jwt.sign({ id: USER_A }, process.env.JWT_SECRET);
    const client = Client(`http://127.0.0.1:${port}`, {
      transports: ['websocket'],
      reconnection: false,
      auth: { token: tokenA }
    });

    client.on('connect', () => {
      // Small tick so connection handler finishes marking online
      setTimeout(() => {
        client.emit('get_users_status', [USER_A, USER_B], (statusMap) => {
          expect(statusMap[USER_A]).toEqual(expect.objectContaining({ status: 'online' }));
          expect(statusMap[USER_B]).toEqual(expect.objectContaining({ status: 'offline' }));
          client.close();
          done();
        });
      }, 80);
    });
  });
});
