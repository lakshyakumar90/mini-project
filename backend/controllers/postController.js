const Post = require('../models/Post');
const mongoose = require('mongoose');
const { notifyUser } = require('./notificationController');
const { resolveImageUrl } = require('../middleware/upload');
const { escapeRegex, parseBoolean, isValidObjectId } = require('../utils/sanitize');
const { getCached, setCached, invalidatePrefix } = require('../utils/cache');

const FEED_CACHE_PREFIX = 'feed:posts:';
const FEED_CACHE_TTL = 30;

// @desc    Get paginated posts feed using cursor (recent) or offset (top)
// @route   GET /api/posts/feed
// @access  Private
const getFeed = async (req, res) => {
  try {
    const { cursor, page = 1, limit = 10, tab = 'recent', tag } = req.query;
    const limitNum = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 30);
    const pageNum = Math.max(parseInt(page, 10) || 1, 1);

    const query = {};
    const trimmedTag = tag ? String(tag).trim() : '';
    if (trimmedTag !== '') {
      query.tags = { $regex: escapeRegex(trimmedTag), $options: 'i' };
    }

    // Cache first page of unfiltered/tag-filtered feed
    const isCacheable = !cursor && pageNum === 1;
    const cacheKey = `${FEED_CACHE_PREFIX}${tab}:${trimmedTag.toLowerCase()}:${limitNum}`;
    if (isCacheable) {
      const cached = await getCached(cacheKey);
      if (cached) {
        return res.status(200).json(cached);
      }
    }

    let posts = [];
    let nextCursor = null;
    let hasMore = false;

    if (tab === 'top') {
      // Top posts use offset pagination so likesCount sort order is never corrupted by _id cursor
      const skip = (pageNum - 1) * limitNum;
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const topQuery = { ...query, createdAt: { $gte: sevenDaysAgo } };

      posts = await Post.aggregate([
        { $match: topQuery },
        { $addFields: { likesCount: { $size: { $ifNull: ['$likes', []] } } } },
        { $sort: { likesCount: -1, _id: -1 } },
        { $skip: skip },
        { $limit: limitNum + 1 }
      ]);

      hasMore = posts.length > limitNum;
      if (hasMore) posts = posts.slice(0, limitNum);

      posts = await Post.populate(posts, [
        { path: 'author', select: 'name email bio skills profilePicture role githubUsername location openToCollab' },
        { path: 'comments.author', select: 'name profilePicture' }
      ]);

      nextCursor = hasMore ? String(pageNum + 1) : null;
    } else {
      if (cursor && mongoose.Types.ObjectId.isValid(cursor)) {
        query._id = { $lt: new mongoose.Types.ObjectId(cursor) };
      }

      posts = await Post.find(query)
        .sort({ _id: -1 })
        .limit(limitNum + 1)
        .populate('author', 'name email bio skills profilePicture role githubUsername location openToCollab')
        .populate('comments.author', 'name profilePicture');

      hasMore = posts.length > limitNum;
      if (hasMore) posts = posts.slice(0, limitNum);
      nextCursor = hasMore && posts.length > 0 ? posts[posts.length - 1]._id : null;
    }

    const payload = {
      success: true,
      posts,
      pagination: {
        nextCursor,
        hasMore,
        page: tab === 'top' ? pageNum : undefined
      }
    };

    if (isCacheable) {
      await setCached(cacheKey, payload, FEED_CACHE_TTL);
    }

    res.status(200).json(payload);
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Create a new post
// @route   POST /api/posts
// @access  Private
const createPost = async (req, res) => {
  try {
    const { content, codeSnippet, type, tags, openToCollab, image } = req.body || {};

    if (!content || String(content).trim() === '') {
      return res.status(400).json({ success: false, message: 'Post content is required' });
    }

    let processedTags = [];
    if (Array.isArray(tags)) {
      processedTags = tags.map((t) => String(t).trim()).filter(Boolean);
    } else if (typeof tags === 'string') {
      try {
        const parsed = JSON.parse(tags);
        if (Array.isArray(parsed)) {
          processedTags = parsed.map((t) => String(t).trim()).filter(Boolean);
        } else {
          processedTags = tags.split(',').map((t) => t.trim()).filter(Boolean);
        }
      } catch {
        processedTags = tags.split(',').map((t) => t.trim()).filter(Boolean);
      }
    }

    let parsedSnippet = { code: '', language: 'javascript' };
    if (codeSnippet) {
      if (typeof codeSnippet === 'string') {
        try {
          parsedSnippet = JSON.parse(codeSnippet);
        } catch {
          parsedSnippet = { code: codeSnippet, language: 'javascript' };
        }
      } else if (typeof codeSnippet === 'object') {
        parsedSnippet = {
          code: codeSnippet.code || '',
          language: codeSnippet.language || 'javascript'
        };
      }
    }

    const finalImage = req.file ? await resolveImageUrl(req.file, 'posts', 'posts') : image || '';

    const newPost = await Post.create({
      author: req.user._id,
      content: String(content).trim(),
      codeSnippet: parsedSnippet,
      type: type || 'update',
      tags: processedTags,
      openToCollab: parseBoolean(openToCollab, false),
      image: finalImage
    });

    await invalidatePrefix(FEED_CACHE_PREFIX);

    const populatedPost = await Post.findById(newPost._id)
      .populate('author', 'name email bio skills profilePicture role githubUsername location openToCollab')
      .populate('comments.author', 'name profilePicture');

    res.status(201).json({
      success: true,
      post: populatedPost
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get single post by ID
// @route   GET /api/posts/:id
// @access  Private
const getPostById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid post ID' });
    }

    const post = await Post.findById(req.params.id)
      .populate('author', 'name email bio skills profilePicture role githubUsername location openToCollab')
      .populate('comments.author', 'name profilePicture');

    if (!post) {
      return res.status(404).json({ success: false, message: 'Post not found' });
    }

    res.status(200).json({
      success: true,
      post
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Delete post by author
// @route   DELETE /api/posts/:id
// @access  Private
const deletePost = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid post ID' });
    }

    const post = await Post.findById(req.params.id);
    if (!post) {
      return res.status(404).json({ success: false, message: 'Post not found' });
    }

    if (post.author.toString() !== req.user._id.toString()) {
      return res.status(403).json({ success: false, message: 'You are not authorized to delete this post' });
    }

    await Post.findByIdAndDelete(post._id);
    await invalidatePrefix(FEED_CACHE_PREFIX);

    res.status(200).json({
      success: true,
      message: 'Post deleted successfully',
      postId: req.params.id
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Toggle like on post (atomic $addToSet / $pull)
// @route   POST /api/posts/:id/like
// @access  Private
const toggleLike = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid post ID' });
    }

    const existing = await Post.findById(req.params.id).select('author likes');
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Post not found' });
    }

    const alreadyLiked = existing.likes.some((id) => id.toString() === req.user._id.toString());
    const updateOp = alreadyLiked
      ? { $pull: { likes: req.user._id } }
      : { $addToSet: { likes: req.user._id } };

    const updatedPost = await Post.findByIdAndUpdate(req.params.id, updateOp, { new: true });
    const isLiked = !alreadyLiked;

    await invalidatePrefix(FEED_CACHE_PREFIX);

    if (isLiked) {
      notifyUser({
        recipient: existing.author,
        sender: req.user._id,
        type: 'post_like',
        entityId: existing._id,
        entityModel: 'Post',
        message: 'Liked your post'
      });
    }

    res.status(200).json({
      success: true,
      likes: updatedPost.likes,
      isLiked
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Add comment to post (atomic $push)
// @route   POST /api/posts/:id/comment
// @access  Private
const addComment = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid post ID' });
    }

    const { content } = req.body || {};
    if (!content || String(content).trim() === '') {
      return res.status(400).json({ success: false, message: 'Comment content cannot be empty' });
    }

    const trimmedContent = String(content).trim();
    const updatedPost = await Post.findByIdAndUpdate(
      req.params.id,
      {
        $push: {
          comments: {
            author: req.user._id,
            content: trimmedContent,
            createdAt: new Date()
          }
        }
      },
      { new: true }
    ).populate('comments.author', 'name profilePicture');

    if (!updatedPost) {
      return res.status(404).json({ success: false, message: 'Post not found' });
    }

    await invalidatePrefix(FEED_CACHE_PREFIX);

    notifyUser({
      recipient: updatedPost.author,
      sender: req.user._id,
      type: 'post_comment',
      entityId: updatedPost._id,
      entityModel: 'Post',
      message: `Commented on your post: "${trimmedContent.substring(0, 30)}${trimmedContent.length > 30 ? '...' : ''}"`
    });

    res.status(201).json({
      success: true,
      comments: updatedPost.comments
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Delete comment from post
// @route   DELETE /api/posts/:id/comment/:commentId
// @access  Private
const deleteComment = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id) || !isValidObjectId(req.params.commentId)) {
      return res.status(400).json({ success: false, message: 'Invalid post or comment ID' });
    }

    const post = await Post.findById(req.params.id);
    if (!post) {
      return res.status(404).json({ success: false, message: 'Post not found' });
    }

    const comment = post.comments.id(req.params.commentId);
    if (!comment) {
      return res.status(404).json({ success: false, message: 'Comment not found' });
    }

    if (
      comment.author.toString() !== req.user._id.toString() &&
      post.author.toString() !== req.user._id.toString()
    ) {
      return res.status(403).json({ success: false, message: 'Not authorized to delete this comment' });
    }

    await Post.findByIdAndUpdate(req.params.id, {
      $pull: { comments: { _id: req.params.commentId } }
    });
    await invalidatePrefix(FEED_CACHE_PREFIX);

    res.status(200).json({
      success: true,
      message: 'Comment deleted successfully',
      commentId: req.params.commentId
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Upload post image file
// @route   POST /api/posts/upload/image
// @access  Private
const uploadPostImageFile = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file uploaded' });
    }
    const fileUrl = await resolveImageUrl(req.file, 'posts', 'posts');

    res.status(200).json({
      success: true,
      message: 'Post image uploaded successfully',
      imageUrl: fileUrl
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getFeed,
  createPost,
  uploadPostImageFile,
  getPostById,
  deletePost,
  toggleLike,
  addComment,
  deleteComment
};
