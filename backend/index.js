require('dotenv').config();

const http = require('http');
const mongoose = require('mongoose');
const createApp = require('./app');
const initializeSocket = require('./utils/socket');
const { disconnectRedis } = require('./config/redis');

// Connect to MongoDB
require('./config/database');

const app = createApp();
const server = http.createServer(app);
const io = initializeSocket(server);

const PORT = process.env.PORT || 3333;

server.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});

// Graceful shutdown for zero-downtime deployments & clean connection teardown
let isShuttingDown = false;
const gracefulShutdown = async (signal) => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n${signal} received. Starting graceful shutdown...`);

  try {
    await new Promise((resolve) => io.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    await disconnectRedis();
    if (mongoose.connection.readyState !== 0) {
      await mongoose.connection.close(false);
    }
    console.log('✅ Graceful shutdown complete.');
    process.exit(0);
  } catch (err) {
    console.error('❌ Error during graceful shutdown:', err);
    process.exit(1);
  }
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

module.exports = { app, server, io };
