const User = require('../models/User');
const Connection = require('../models/Connection');
const { notifyUser } = require('./notificationController');
const { isValidObjectId } = require('../utils/sanitize');

// @desc    Send connection request to another user
// @route   POST /api/connections/request/:userId
// @access  Private
const sendConnectionRequest = async (req, res) => {
  try {
    const { userId } = req.params;

    if (!isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: 'Invalid user ID' });
    }

    if (userId === req.user._id.toString()) {
      return res.status(400).json({ success: false, message: 'You cannot connect with yourself' });
    }

    const receiverUser = await User.findById(userId);
    if (!receiverUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const existingConnection = await Connection.findOne({
      $or: [
        { requester: req.user._id, recipient: userId },
        { requester: userId, recipient: req.user._id }
      ]
    });

    if (existingConnection) {
      if (existingConnection.status === 'accepted') {
        return res.status(400).json({ success: false, message: 'Already connected with this user' });
      }
      if (existingConnection.status === 'pending') {
        if (existingConnection.requester.toString() === req.user._id.toString()) {
          return res.status(400).json({ success: false, message: 'Connection request already sent' });
        }
        return res.status(400).json({
          success: false,
          message: 'This user has already sent you a connection request'
        });
      }
      // Reuse previously rejected connection instead of crashing with E11000 duplicate key
      existingConnection.requester = req.user._id;
      existingConnection.recipient = userId;
      existingConnection.status = 'pending';
      await existingConnection.save();

      notifyUser({
        recipient: userId,
        sender: req.user._id,
        type: 'connection_request',
        entityId: existingConnection._id,
        entityModel: 'Connection',
        message: 'Sent you a connection request'
      });

      return res.status(200).json({ success: true, message: 'Connection request sent successfully' });
    }

    const newConn = await Connection.create({
      requester: req.user._id,
      recipient: userId,
      status: 'pending'
    });

    notifyUser({
      recipient: userId,
      sender: req.user._id,
      type: 'connection_request',
      entityId: newConn._id,
      entityModel: 'Connection',
      message: 'Sent you a connection request'
    });

    res.status(200).json({ success: true, message: 'Connection request sent successfully' });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Accept connection request
// @route   POST /api/connections/accept/:userId
// @access  Private
const acceptConnectionRequest = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: 'Invalid user ID' });
    }

    const senderUser = await User.findById(userId);
    if (!senderUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const connectionRequest = await Connection.findOne({
      requester: userId,
      recipient: req.user._id,
      status: 'pending'
    });

    if (!connectionRequest) {
      return res.status(400).json({ success: false, message: 'No connection request from this user' });
    }

    connectionRequest.status = 'accepted';
    await connectionRequest.save();

    notifyUser({
      recipient: userId,
      sender: req.user._id,
      type: 'connection_accepted',
      entityId: connectionRequest._id,
      entityModel: 'Connection',
      message: 'Accepted your connection request'
    });

    res.status(200).json({ success: true, message: 'Connection request accepted' });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Reject connection request
// @route   POST /api/connections/reject/:userId
// @access  Private
const rejectConnectionRequest = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: 'Invalid user ID' });
    }

    const senderUser = await User.findById(userId);
    if (!senderUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const connectionRequest = await Connection.findOne({
      requester: userId,
      recipient: req.user._id,
      status: 'pending'
    });

    if (!connectionRequest) {
      return res.status(400).json({ success: false, message: 'No connection request from this user' });
    }

    connectionRequest.status = 'rejected';
    await connectionRequest.save();

    res.status(200).json({ success: true, message: 'Connection request rejected' });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get all connection requests
// @route   GET /api/connections/requests
// @access  Private
const getConnectionRequests = async (req, res) => {
  try {
    const connectionRequests = await Connection.find({
      recipient: req.user._id,
      status: 'pending'
    }).populate('requester', 'name email bio skills profilePicture');

    res.status(200).json({
      success: true,
      requests: connectionRequests.map((request) => request.requester).filter(Boolean)
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get sent connection requests
// @route   GET /api/connections/sent
// @access  Private
const getSentRequests = async (req, res) => {
  try {
    const sentRequests = await Connection.find({
      requester: req.user._id,
      status: 'pending'
    }).populate('recipient', 'name email bio skills profilePicture');

    res.status(200).json({
      success: true,
      requests: sentRequests.map((request) => request.recipient).filter(Boolean)
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Get all connections
// @route   GET /api/connections
// @access  Private
const getConnections = async (req, res) => {
  try {
    const connections = await Connection.find({
      $or: [
        { requester: req.user._id, status: 'accepted' },
        { recipient: req.user._id, status: 'accepted' }
      ]
    }).populate('requester recipient', 'name email bio skills profilePicture');

    const connectedUsers = connections
      .map((connection) => {
        if (!connection.requester || !connection.recipient) return null;
        const isRequester = connection.requester._id.toString() === req.user._id.toString();
        return isRequester ? connection.recipient : connection.requester;
      })
      .filter(Boolean);

    res.status(200).json({
      success: true,
      connections: connectedUsers
    });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// @desc    Remove connection
// @route   DELETE /api/connections/:userId
// @access  Private
const removeConnection = async (req, res) => {
  try {
    const { userId } = req.params;
    if (!isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: 'Invalid user ID' });
    }

    const connectionUser = await User.findById(userId);
    if (!connectionUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const connection = await Connection.findOne({
      $or: [
        { requester: req.user._id, recipient: userId, status: 'accepted' },
        { requester: userId, recipient: req.user._id, status: 'accepted' }
      ]
    });

    if (!connection) {
      return res.status(400).json({ success: false, message: 'Not connected with this user' });
    }

    await Connection.findByIdAndDelete(connection._id);

    res.status(200).json({ success: true, message: 'Connection removed successfully' });
  } catch (error) {
    res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  sendConnectionRequest,
  acceptConnectionRequest,
  rejectConnectionRequest,
  getConnectionRequests,
  getSentRequests,
  getConnections,
  removeConnection
};