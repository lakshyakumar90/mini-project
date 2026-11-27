process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-multiserver-secret';

const http = require('http');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { io: Client } = require('socket.io-client');
const { createRedisClient } = require('../config/redis');

const mockUserA = new mongoose.Types.ObjectId().toString();
const mockUserB = new mongoose.Types.ObjectId().toString();

jest.mock('../models/Connection', () => ({
  find: jest.fn().mockReturnValue({
    lean: jest.fn().mockResolvedValue([
      { requester: { toString: () => mockUserA }, recipient: { toString: () => mockUserB } }
    ])
  }),
  findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue({ status: 'accepted' }) })
}));
jest.mock('../models/Job', () => ({
  findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) })
}));
jest.mock('../models/Chat', () => ({
  findOne: jest.fn().mockReturnValue({ lean: jest.fn().mockResolvedValue(null) }),
  findOneAndUpdate: jest.fn().mockResolvedValue({})
}));
jest.mock('../models/Notification', () => ({
  create: jest.fn().mockResolvedValue({ _id: 'notif-ms-1' }),
  findById: jest.fn().mockReturnValue({
    populate: jest.fn().mockResolvedValue({ _id: 'notif-ms-1', type: 'new_message' })
  })
}));

const initializeSocket = require('../utils/socket');
const presence = require('../utils/presence');

const REDIS_TEST_URL = process.env.REDIS_URI || 'redis://127.0.0.1:6379';

describe('Multi-Server Horizontal Scaling via Redis Pub/Sub', () => {
  let redisAvailable = false;
  let serverA;
  let serverB;
  let ioA;
  let ioB;
  let portA;
  let portB;
  let clientsToClose = [];

  beforeAll(async () => {
    const probe = createRedisClient(REDIS_TEST_URL);
    try {
      await probe.connect();
      await probe.ping();
      redisAvailable = true;
      await probe.del(`presence:sockets:${mockUserA}`, `presence:sockets:${mockUserB}`);
    } catch {
      redisAvailable = false;
    } finally {
      probe.disconnect();
    }

    if (!redisAvailable) return;

    const pubA = createRedisClient(REDIS_TEST_URL);
    const subA = createRedisClient(REDIS_TEST_URL);
    const dataA = createRedisClient(REDIS_TEST_URL);
    const pubB = createRedisClient(REDIS_TEST_URL);
    const subB = createRedisClient(REDIS_TEST_URL);
    const dataB = createRedisClient(REDIS_TEST_URL);
    clientsToClose = [pubA, subA, dataA, pubB, subB, dataB];

    await Promise.all(clientsToClose.map((c) => c.connect()));

    serverA = http.createServer();
    serverB = http.createServer();

    ioA = initializeSocket(serverA, {
      isolated: true,
      instanceId: 'server-A',
      pubClient: pubA,
      subClient: subA,
      redisClient: dataA
    });
    ioB = initializeSocket(serverB, {
      isolated: true,
      instanceId: 'server-B',
      pubClient: pubB,
      subClient: subB,
      redisClient: dataB
    });

    await new Promise((resolve) => serverA.listen(0, resolve));
    await new Promise((resolve) => serverB.listen(0, resolve));
    portA = serverA.address().port;
    portB = serverB.address().port;
  });

  afterAll(async () => {
    if (ioA) await new Promise((resolve) => ioA.close(resolve));
    if (ioB) await new Promise((resolve) => ioB.close(resolve));
    if (serverA) await new Promise((resolve) => serverA.close(resolve));
    if (serverB) await new Promise((resolve) => serverB.close(resolve));
    await Promise.allSettled(clientsToClose.map((c) => c.quit()));
  });

  test('Both Server A and Server B attach the Redis Pub/Sub adapter cleanly', () => {
    if (!redisAvailable) return;
    expect(ioA._adapterMode).toBe('redis');
    expect(ioB._adapterMode).toBe('redis');
  });

  test('Message sent by User A on Server A is delivered in real time to User B on Server B via Redis Pub/Sub', async () => {
    if (!redisAvailable) return;

    const tokenA = jwt.sign({ id: mockUserA }, process.env.JWT_SECRET);
    const tokenB = jwt.sign({ id: mockUserB }, process.env.JWT_SECRET);

    const clientA = Client(`http://127.0.0.1:${portA}`, {
      transports: ['websocket'],
      reconnection: false,
      auth: { token: tokenA }
    });
    const clientB = Client(`http://127.0.0.1:${portB}`, {
      transports: ['websocket'],
      reconnection: false,
      auth: { token: tokenB }
    });

    await Promise.all([
      new Promise((resolve) => clientA.on('connect', resolve)),
      new Promise((resolve) => clientB.on('connect', resolve))
    ]);

    await new Promise((r) => setTimeout(r, 150));

    const receivedPromise = new Promise((resolve) => {
      clientB.once('receive_message', resolve);
    });
    const sentAckPromise = new Promise((resolve) => {
      clientA.once('message_sent', resolve);
    });

    clientA.emit('send_message', {
      sender: mockUserA,
      receiver: mockUserB,
      content: 'Cross-server hello via Redis Pub/Sub!',
      _id: 'temp-ms-1'
    });

    const [received, sentAck] = await Promise.all([receivedPromise, sentAckPromise]);

    expect(received.text).toBe('Cross-server hello via Redis Pub/Sub!');
    expect(received.senderId).toBe(mockUserA);
    expect(received.status).toBe('delivered');
    expect(sentAck.tempId).toBe('temp-ms-1');
    expect(sentAck.chatId).toBe(mockUserB);
    expect(sentAck.status).toBe('delivered');

    clientA.close();
    clientB.close();
  });

  test('Multi-tab distributed presence: closing Tab 1 on Server A keeps User B online while Tab 2 is on Server B', async () => {
    if (!redisAvailable) return;

    const redis = clientsToClose[2];
    await redis.del(`presence:sockets:${mockUserB}`);

    const tab1 = await presence.markSocketOnline(mockUserB, 'sock-1', {
      redis,
      instanceId: 'server-A'
    });
    const tab2 = await presence.markSocketOnline(mockUserB, 'sock-2', {
      redis,
      instanceId: 'server-B'
    });

    expect(tab1.transitionedToOnline).toBe(true);
    expect(tab2.transitionedToOnline).toBe(false);
    expect(tab2.activeSocketCount).toBe(2);

    const afterTab1Close = await presence.markSocketOffline(mockUserB, 'sock-1', {
      redis,
      instanceId: 'server-A'
    });
    expect(afterTab1Close.transitionedToOffline).toBe(false);
    expect(afterTab1Close.activeSocketCount).toBe(1);
    expect(await presence.isUserOnline(mockUserB, { redis })).toBe(true);

    const afterTab2Close = await presence.markSocketOffline(mockUserB, 'sock-2', {
      redis,
      instanceId: 'server-B'
    });
    expect(afterTab2Close.transitionedToOffline).toBe(true);
    expect(afterTab2Close.lastSeen).toBeTruthy();
    expect(await presence.isUserOnline(mockUserB, { redis })).toBe(false);
  });
});
