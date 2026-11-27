const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema(
  {
    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    text: {
      type: String,
      required: true,
      maxlength: 5000
    },
    clientMessageId: {
      type: String,
      default: undefined
    },
    timestamp: {
      type: Date,
      default: Date.now
    },
    status: {
      type: String,
      enum: ['sent', 'delivered', 'read'],
      default: 'sent'
    }
  },
  { timestamps: true }
);

const chatSchema = new mongoose.Schema(
  {
    participants: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: true
      }
    ],
    messages: [messageSchema],
    lastMessage: {
      type: Date,
      default: Date.now
    }
  },
  { timestamps: true }
);

// Update lastMessage timestamp on save without mutating/popping messages
chatSchema.pre('save', function (next) {
  if (this.isModified('messages') && this.messages.length > 0) {
    const last = this.messages[this.messages.length - 1];
    if (last && last.timestamp) {
      this.lastMessage = last.timestamp;
    }
  }
  next();
});

// Indexes for fast conversation lookup, sorting, and idempotency checks
chatSchema.index({ participants: 1 });
chatSchema.index({ lastMessage: -1 });
chatSchema.index({ 'messages.clientMessageId': 1 }, { sparse: true });

const Chat = mongoose.model('Chat', chatSchema);
module.exports = Chat;
