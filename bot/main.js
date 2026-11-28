'use strict';

const http = require('http');
const { Telegraf } = require('telegraf');
const config = require('./config');
const db = require('./db');
const caseLoader = require('./caseLoader');
const gameEngine = require('./gameEngine');
const adminCommands = require('./adminCommands');
const playerHandlers = require('./playerHandlers');

/**
 * Updates from any group, supergroup or channel other than GROUP_CHAT_ID are
 * dropped, so adding the bot to someone else's group does nothing. Private
 * chats stay open: that is where /start, joins and the stage questions live.
 */
function createChatGuard(allowedChatId) {
  const warned = new Set();
  return async (ctx, next) => {
    const chat = ctx.chat;
    if (!chat || chat.type === 'private') return next();
    if (chat.id === allowedChatId) return next();

    // One line per foreign chat, not one per message, so a busy group cannot
    // flood the log.
    if (!warned.has(chat.id)) {
      warned.add(chat.id);
      console.warn(
        `[guard] ignoring chat ${chat.id} (${chat.title || chat.type}) — not GROUP_CHAT_ID`
      );
    }
  };
}

function start() {
  if (!config.botToken) {
    console.error('[startup] BOT_TOKEN is missing. Copy .env.example to .env and fill it in.');
    process.exit(1);
  }
  if (!config.adminId) {
    console.error('[startup] ADMIN_ID is missing or not numeric.');
    process.exit(1);
  }
  if (!config.groupChatId) {
    console.error(
      '[startup] GROUP_CHAT_ID is missing or not numeric. The bot only serves that one chat.'
    );
    process.exit(1);
  }

  // The bot itself uses long polling; this bare endpoint only proves the
  // service is up so it can run as a Render Web Service.
  const port = process.env.PORT || 10000;
  http
    .createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ok');
    })
    .listen(port, () => console.log(`Health endpoint on :${port}`));

  db.init();

  const { loaded, failed } = caseLoader.loadAll();
  if (loaded.length === 0) {
    console.warn('[startup] No cases loaded — /newgame will answer "Case not found."');
  }
  if (failed.length > 0) {
    console.warn(
      `[startup] Refused case files: ${failed.map((entry) => entry.file).join(', ')}`
    );
  }

  const cancelled = db.cancelInterruptedMatches();
  if (cancelled > 0) {
    console.warn(`[startup] Marked ${cancelled} interrupted match(es) as cancelled (in-process timers do not survive a restart).`);
  }

  const bot = new Telegraf(config.botToken);
  gameEngine.init(bot);

  // Must come first: handlers below never see a foreign group's update.
  bot.use(createChatGuard(config.groupChatId));

  adminCommands.register(bot);
  playerHandlers.register(bot);

  bot.catch((err, ctx) => {
    console.error(
      `[bot] update failed${ctx && ctx.update ? ` (${ctx.update.update_id})` : ''}:`,
      err && (err.description || err.message || err)
    );
  });

  // Drop every pending stage/gap/pause timer before polling stops, so no
  // callback fires against a match this process is no longer serving.
  const shutdown = (signal) => {
    gameEngine.clearAllMatchTimers();
    void bot.stop(signal);
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));

  // launch() only settles when polling stops, so report readiness from its hook.
  bot
    .launch({}, () => {
      const username = bot.botInfo ? ` as @${bot.botInfo.username}` : '';
      console.log(`[bot] SinaStack bot is running (long polling)${username}.`);
    })
    .catch((err) => {
      console.error(`[bot] launch failed: ${err.description || err.message}`);
      process.exit(1);
    });

  console.log(`[startup] db: ${config.dbPath}`);
  console.log(
    `[startup] stage timer: ${config.stageDurationSeconds}s, rest gap: ${config.restGapSeconds}s, ` +
      `players: ${config.minPlayers}-${config.maxPlayers}`
  );

  return bot;
}

module.exports = { start, createChatGuard };
