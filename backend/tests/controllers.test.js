process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-jwt-secret-key';

const request = require('supertest');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

jest.mock('../models/User');
jest.mock('../models/Connection');
jest.mock('../models/Post');
jest.mock('../models/Job');
jest.mock('../models/Chat');
jest.mock('../models/Notification');

const User = require('../models/User');
const Connection = require('../models/Connection');
const Post = require('../models/Post');
const Job = require('../models/Job');
const Chat = require('../models/Chat');
const createApp = require('../app');

const USER_A_ID = new mongoose.Types.ObjectId().toString();
const USER_B_ID = new mongoose.Types.ObjectId().toString();
const TOKEN_A = jwt.sign({ id: USER_A_ID }, process.env.JWT_SECRET);

describe('Backend Controller Bug-Fix Integration Tests', () => {
  const app = createApp();

  beforeEach(() => {
    jest.clearAllMocks();
    User.findById.mockResolvedValue({
      _id: USER_A_ID,
      id: USER_A_ID,
      name: 'Alice Dev',
      email: 'alice@example.com',
      profilePicture: ''
    });
  });

  test('Login handles OAuth-only user (missing password) with 401 instead of crashing', async () => {
    User.findOne.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: USER_A_ID,
        email: 'oauth@example.com',
        password: undefined
      })
    });

    const res = await request(app)
      .post('/api/users/login')
      .send({ email: 'OAuth@Example.com', password: 'Password123!' });

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
    expect(User.findOne).toHaveBeenCalledWith({ email: 'oauth@example.com' });
  });

  test('Connection re-request after rejection reuses rejected record instead of E11000', async () => {
    const saveMock = jest.fn().mockResolvedValue(true);
    const rejectedDoc = {
      _id: new mongoose.Types.ObjectId(),
      requester: USER_A_ID,
      recipient: USER_B_ID,
      status: 'rejected',
      save: saveMock
    };

    User.findById
      .mockResolvedValueOnce({ _id: USER_A_ID, id: USER_A_ID, name: 'Alice' }) // protect middleware
      .mockResolvedValueOnce({ _id: USER_B_ID, name: 'Bob' }); // receiver lookup
    Connection.findOne.mockResolvedValue(rejectedDoc);

    const res = await request(app)
      .post(`/api/connections/request/${USER_B_ID}`)
      .set('Authorization', `Bearer ${TOKEN_A}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(rejectedDoc.status).toBe('pending');
    expect(saveMock).toHaveBeenCalled();
    expect(Connection.create).not.toHaveBeenCalled();
  });

  test('Job search with "C++" escapes regex safely and does not crash', async () => {
    const limitMock = jest.fn().mockReturnValue({
      populate: jest.fn().mockResolvedValue([])
    });
    Job.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({ limit: limitMock })
    });

    const res = await request(app)
      .get('/api/jobs?search=C%2B%2B')
      .set('Authorization', `Bearer ${TOKEN_A}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.jobs).toEqual([]);
  });

  test('Job updateApplicationStatus rejects invalid status enum', async () => {
    const jobId = new mongoose.Types.ObjectId().toString();
    const appId = new mongoose.Types.ObjectId().toString();

    const res = await request(app)
      .put(`/api/jobs/${jobId}/application/${appId}/status`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ status: 'hired_invalid' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid status/i);
  });

  test('Post createPost parses FormData openToCollab="false" as boolean false', async () => {
    const postId = new mongoose.Types.ObjectId();
    Post.create.mockResolvedValue({ _id: postId });
    Post.findById.mockReturnValue({
      populate: jest.fn().mockReturnValue({
        populate: jest.fn().mockResolvedValue({
          _id: postId,
          content: 'Hello world',
          openToCollab: false
        })
      })
    });

    const res = await request(app)
      .post('/api/posts')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ content: 'Hello world', openToCollab: 'false', tags: 'React,Node' });

    expect(res.status).toBe(201);
    expect(Post.create).toHaveBeenCalledWith(
      expect.objectContaining({
        openToCollab: false,
        tags: ['React', 'Node']
      })
    );
  });

  test('Post toggleLike uses atomic $addToSet instead of read-modify-write save()', async () => {
    const postId = new mongoose.Types.ObjectId().toString();
    Post.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({
        _id: postId,
        author: USER_B_ID,
        likes: []
      })
    });
    Post.findByIdAndUpdate.mockResolvedValue({
      _id: postId,
      likes: [USER_A_ID]
    });

    const res = await request(app)
      .post(`/api/posts/${postId}/like`)
      .set('Authorization', `Bearer ${TOKEN_A}`);

    expect(res.status).toBe(200);
    expect(res.body.isLiked).toBe(true);
    expect(Post.findByIdAndUpdate).toHaveBeenCalledWith(
      postId,
      { $addToSet: { likes: USER_A_ID } },
      { new: true }
    );
  });

  test('syncGitHub rejects path-traversal / invalid GitHub usernames', async () => {
    const res = await request(app)
      .post('/api/auth/sync-github')
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ username: '../../admin' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Invalid GitHub username/i);
  });

  test('Contact form rejects invalid email addresses', async () => {
    const res = await request(app)
      .post('/api/contact')
      .send({ name: 'Test', email: 'not-an-email', message: 'Hello' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/valid email/i);
  });

  test('Message sendMessage rejects empty whitespace messages', async () => {
    const res = await request(app)
      .post(`/api/messages/${USER_B_ID}`)
      .set('Authorization', `Bearer ${TOKEN_A}`)
      .send({ content: '   ' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/required/i);
  });

  test('Message getConversations uses $slice: -1 projection to avoid loading full chat history', async () => {
    Chat.find.mockReturnValue({
      sort: jest.fn().mockReturnValue({
        populate: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue([])
        })
      })
    });

    const res = await request(app)
      .get('/api/messages/conversations/list')
      .set('Authorization', `Bearer ${TOKEN_A}`);

    expect(res.status).toBe(200);
    expect(Chat.find).toHaveBeenCalledWith(
      { participants: USER_A_ID },
      { participants: 1, lastMessage: 1, messages: { $slice: -1 } }
    );
  });
});
