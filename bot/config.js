'use strict';

const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const ROOT = path.join(__dirname, '..');

function toInt(value, fallback) {
  const n = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isFinite(n) ? n : fallback;
}

function resolveDbPath(rawPath) {
  const candidate = (rawPath || 'data/sinastack.db').trim();
  return path.isAbsolute(candidate) ? candidate : path.join(ROOT, candidate);
}

const config = {
  // Telegram
  botToken: (process.env.BOT_TOKEN || '').trim(),
  adminId: toInt(process.env.ADMIN_ID, 0),
  groupChatId: toInt(process.env.GROUP_CHAT_ID, 0),

  // Game timing
  stageDurationSeconds: toInt(process.env.STAGE_DURATION_SECONDS, 180),
  restGapSeconds: toInt(process.env.REST_GAP_SECONDS, 60),
  // A match with no button press for this long is cancelled. 0 disables it.
  inactivityTimeoutMinutes: toInt(process.env.INACTIVITY_TIMEOUT_MINUTES, 20),

  // Player limits
  minPlayers: toInt(process.env.MIN_PLAYERS, 1),
  maxPlayers: toInt(process.env.MAX_PLAYERS, 50),

  // Storage
  dbPath: resolveDbPath(process.env.DB_PATH),
  casesDir: path.join(ROOT, 'cases'),

  // Runtime
  nodeEnv: process.env.NODE_ENV || 'development',
  logLevel: process.env.LOG_LEVEL || 'info',
};

module.exports = config;
