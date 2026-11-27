const User = require('../models/User');
const Connection = require('../models/Connection');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { resolveImageUrl } = require('../middleware/upload');
const { escapeRegex, isValidObjectId } = require('../utils/sanitize');
const { getCached, setCached, invalidateCache } = require('../utils/cache');

const PROFILE_CACHE_TTL = 60;
const profileCacheKey = (id) => `user:profile:${id}`;

// Generate JWT token
const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET, {
    expiresIn: '30d'
  });
};

const getCookieOptions = () => {
  const isProd = process.env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd
  };
};

// Send token as cookie and in response
const sendTokenResponse = (user, statusCode, res) => {
  const token = generateToken(user._id);

  res.cookie('jwt', token, {
    ...getCookieOptions(),
    expires: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
  });

  res.status(statusCode).json({
    success: true,
    user: {
      _id: user._id,
      name: user.name,
      email: user.email,
      profilePicture: user.profilePicture,
      token
    }
  });
};

// @desc    Register a new user
// @route   POST /api/users/register
// @access  Public
const register = async (req, res) => {
  try {
    const { name, email, password } = req.body || {};

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Name, email, and password are required'
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();

    const userExists = await User.findOne({ email: normalizedEmail });
    if (userExists) {
      return res.status(400).json({ success: false, message: 'User already exists' });
    }

    const user = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      password
    });

    sendTokenResponse(user, 201, res);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Login user
// @route   POST /api/users/login
// @access  Public
const login = async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please provide both email and password'
      });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const user = await User.findOne({ email: normalizedEmail }).select('+password');

    if (!user || !user.password) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    const isMatch = await user.correctPassword(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid email or password' });
    }

    sendTokenResponse(user, 200, res);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get user profile
// @route   GET /api/users/profile
// @access  Private
const getProfile = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const [connections, connectionRequests, sentRequests] = await Promise.all([
      Connection.find({
        $or: [
          { requester: req.user._id, status: 'accepted' },
          { recipient: req.user._id, status: 'accepted' }
        ]
      }).populate('requester recipient', 'name email profilePicture'),
      Connection.find({
        recipient: req.user._id,
        status: 'pending'
      }).populate('requester', 'name email profilePicture'),
      Connection.find({
        requester: req.user._id,
        status: 'pending'
      }).populate('recipient', 'name email profilePicture')
    ]);

    const connectedUsers = connections
      .map((connection) => {
        if (!connection.requester || !connection.recipient) return null;
        const isRequester = connection.requester._id.toString() === req.user._id.toString();
        return isRequester ? connection.recipient : connection.requester;
      })
      .filter(Boolean);

    res.status(200).json({
      success: true,
      user: {
        _id: user._id,
        name: user.name,
        email: user.email,
        bio: user.bio,
        skills: user.skills,
        profilePicture: user.profilePicture,
        coverImage: user.coverImage,
        location: user.location,
        openToCollab: user.openToCollab,
        pinnedProjects: user.pinnedProjects,
        githubUrl: user.githubUrl,
        linkedinUrl: user.linkedinUrl,
        githubUsername: user.githubUsername,
        githubStats: user.githubStats,
        githubRepos: user.githubRepos,
        connections: connectedUsers,
        connectionRequests: connectionRequests.map((r) => r.requester).filter(Boolean),
        sentRequests: sentRequests.map((r) => r.recipient).filter(Boolean)
      }
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Update user profile
// @route   PUT /api/users/profile
// @access  Private
const updateProfile = async (req, res) => {
  try {
    const {
      name,
      bio,
      skills,
      githubUrl,
      linkedinUrl,
      profilePicture,
      coverImage,
      location,
      openToCollab,
      pinnedProjects
    } = req.body || {};

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (name !== undefined) user.name = name;
    if (bio !== undefined) user.bio = bio;
    if (skills !== undefined) user.skills = skills;
    if (githubUrl !== undefined) user.githubUrl = githubUrl;
    if (linkedinUrl !== undefined) user.linkedinUrl = linkedinUrl;
    if (profilePicture !== undefined) user.profilePicture = profilePicture;
    if (coverImage !== undefined) user.coverImage = coverImage;
    if (location !== undefined) user.location = location;
    if (openToCollab !== undefined) user.openToCollab = Boolean(openToCollab);
    if (pinnedProjects !== undefined) user.pinnedProjects = pinnedProjects;

    const updatedUser = await user.save();
    await invalidateCache(profileCacheKey(req.user._id));

    res.status(200).json({
      success: true,
      user: updatedUser
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Upload user avatar
// @route   POST /api/users/upload/avatar
// @access  Private
const uploadAvatarImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }
    const fileUrl = await resolveImageUrl(req.file, 'avatars', 'avatars', [
      { width: 500, height: 500, crop: 'limit' }
    ]);
    const user = await User.findById(req.user._id);
    user.profilePicture = fileUrl;
    const updatedUser = await user.save();
    await invalidateCache(profileCacheKey(req.user._id));

    res.status(200).json({
      success: true,
      message: 'Avatar uploaded successfully',
      profilePicture: fileUrl,
      user: updatedUser
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Upload user cover image
// @route   POST /api/users/upload/cover
// @access  Private
const uploadCoverImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }
    const fileUrl = await resolveImageUrl(req.file, 'covers', 'covers', [
      { width: 1600, height: 600, crop: 'limit' }
    ]);
    const user = await User.findById(req.user._id);
    user.coverImage = fileUrl;
    const updatedUser = await user.save();
    await invalidateCache(profileCacheKey(req.user._id));

    res.status(200).json({
      success: true,
      message: 'Cover image uploaded successfully',
      coverImage: fileUrl,
      user: updatedUser
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get all users (for discovery) with cursor & offset support
// @route   GET /api/users/feed
// @access  Private
const getAllUsers = async (req, res) => {
  try {
    const { cursor, page = 1, limit = 10, skills, location, openToCollab } = req.query;
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 30);
    const skip = (pageNum - 1) * limitNum;

    const filter = {};
    if (skills) {
      const skillsArr = String(skills)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (skillsArr.length > 0) filter.skills = { $in: skillsArr };
    }
    if (location && String(location).trim() !== '') {
      filter.location = { $regex: escapeRegex(String(location).trim()), $options: 'i' };
    }
    if (openToCollab === 'true') {
      filter.openToCollab = true;
    }

    const connections = await Connection.find({
      $or: [
        { requester: req.user._id, status: 'accepted' },
        { recipient: req.user._id, status: 'accepted' }
      ]
    }).lean();

    const connectedUserIds = connections.map((connection) =>
      connection.requester.toString() === req.user._id.toString()
        ? connection.recipient
        : connection.requester
    );

    const excludedIds = [req.user._id, ...connectedUserIds];
    filter._id = { $nin: excludedIds };

    if (cursor && mongoose.Types.ObjectId.isValid(cursor)) {
      filter._id = { $nin: excludedIds, $lt: new mongoose.Types.ObjectId(cursor) };
      const users = await User.find(filter)
        .select('name email bio skills profilePicture role githubUsername githubUrl location openToCollab')
        .sort({ _id: -1 })
        .limit(limitNum);

      const nextCursor = users.length === limitNum ? users[users.length - 1]._id : null;

      return res.status(200).json({
        success: true,
        users,
        pagination: {
          nextCursor,
          hasMore: users.length === limitNum
        }
      });
    }

    const [users, total] = await Promise.all([
      User.find(filter)
        .select('name email bio skills profilePicture role githubUsername githubUrl location openToCollab')
        .sort({ _id: -1 })
        .skip(skip)
        .limit(limitNum),
      User.countDocuments(filter)
    ]);

    res.status(200).json({
      success: true,
      users,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum),
        nextCursor: users.length === limitNum ? users[users.length - 1]._id : null,
        hasMore: skip + users.length < total
      }
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get user by ID (with Redis cache-aside)
// @route   GET /api/users/:id
// @access  Private
const getUserById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid user ID format' });
    }

    const cacheKey = profileCacheKey(req.params.id);
    const cached = await getCached(cacheKey);
    if (cached) {
      return res.status(200).json({ success: true, user: cached });
    }

    const user = await User.findById(req.params.id).select(
      'name email bio skills profilePicture coverImage location openToCollab pinnedProjects githubUrl linkedinUrl githubUsername githubStats githubRepos createdAt'
    );

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    await setCached(cacheKey, user.toObject(), PROFILE_CACHE_TTL);

    res.status(200).json({
      success: true,
      user
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Logout user / clear cookie with matching attributes
// @route   GET /api/users/logout
// @access  Public
const logout = (req, res) => {
  res.cookie('jwt', 'logged_out', {
    ...getCookieOptions(),
    expires: new Date(Date.now() + 10 * 1000)
  });

  res.status(200).json({
    success: true,
    message: 'User logged out successfully'
  });
};

// @desc    Search users by name or skills (ReDoS-safe + bounded pagination)
// @route   GET /api/users/search
// @access  Private
const searchUsers = async (req, res) => {
  try {
    const { query, page = 1, limit = 10 } = req.query;
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 50);
    const skip = (pageNum - 1) * limitNum;

    if (!query || String(query).trim().length === 0) {
      return res.status(400).json({
        success: false,
        message: 'Search query is required'
      });
    }

    const trimmed = String(query).trim();
    const safePattern = escapeRegex(trimmed);

    const searchCriteria = {
      _id: { $nin: [req.user._id] },
      $or: [
        { name: { $regex: safePattern, $options: 'i' } },
        { skills: { $elemMatch: { $regex: safePattern, $options: 'i' } } }
      ]
    };

    const [users, total] = await Promise.all([
      User.find(searchCriteria)
        .select('name email bio skills profilePicture role githubUrl linkedinUrl location openToCollab')
        .skip(skip)
        .limit(limitNum)
        .sort({ name: 1 }),
      User.countDocuments(searchCriteria)
    ]);

    res.status(200).json({
      success: true,
      users,
      query: trimmed,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum)
      }
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message
    });
  }
};

module.exports = {
  register,
  login,
  logout,
  getProfile,
  updateProfile,
  uploadAvatarImage,
  uploadCoverImage,
  getAllUsers,
  getUserById,
  searchUsers
};