'use strict';

const config = require('./config');
const db = require('./db');
const gameEngine = require('./gameEngine');
const messages = require('./messages');
const keyboards = require('./keyboards');

/** Telegram answers these when the bot has no private chat with the user. */
const UNREACHABLE = /bot can't initiate conversation|bot was blocked|chat not found|user is deactivated|PEER_ID_INVALID/i;

/**
 * Everything that can refuse a join without writing anything. Kept separate
 * from the insert so the bot can check that it can actually DM the player
 * before they are registered as joined.
 */
function precheckJoin(match, user) {
  if (!match) return { ok: false, reason: 'no_match' };
  if (match.status !== 'joining') return { ok: false, reason: 'closed' };
  if (db.getPlayer(match.id, user.id)) return { ok: false, reason: 'already' };
  if (db.countPlayers(match.id) >= config.maxPlayers) return { ok: false, reason: 'full' };
  return { ok: true, matchId: match.id };
}

const JOIN_TOAST = {
  no_match: messages.text.noActiveMatch,
  closed: messages.text.joiningClosed,
  already: messages.text.alreadyJoined,
  full: messages.text.matchFull,
};

function playerLabel(user) {
  if (!user) return 'Player';
  return user.username ? `@${user.username}` : user.first_name || 'Player';
}

/**
 * A bot can only message someone who has pressed Start in its private chat, and
 * the stage questions arrive in DM. The join confirmation is that DM, so a
 * delivery failure means the player is not reachable: they must open the bot
 * and press Start before joining.
 */
async function confirmInDM(ctx, userId) {
  if (ctx.chat && ctx.chat.id === userId) return true; // already in the DM

  try {
    await ctx.telegram.sendMessage(userId, messages.text.joined);
    return true;
  } catch (err) {
    const description = err.description || err.message || '';
    if (!UNREACHABLE.test(description)) {
      console.warn(`[players] DM to ${userId} failed: ${description}`);
    }
    return false;
  }
}

function botLinkKeyboard(ctx) {
  const username = ctx.botInfo ? ctx.botInfo.username : null;
  return keyboards.openBotKeyboard(username);
}

/** Group-side prompt after a join was refused: open the bot, press Start, retry. */
async function askToStartBot(ctx) {
  try {
    await ctx.reply(messages.text.startBotPrompt(playerLabel(ctx.from)), botLinkKeyboard(ctx));
  } catch (err) {
    console.warn(`[players] start-the-bot prompt failed: ${err.description || err.message}`);
  }
}

/**
 * Resolves the match a Join button belongs to. A button on an old message (or
 * from a database that has since been reset) must not block the join, so an
 * unknown id falls back to the chat's current match.
 */
function resolveJoinMatch(ctx, matchId) {
  const match = db.getMatch(matchId);
  if (match && (!ctx.chat || match.group_chat_id === ctx.chat.id)) return match;
  return db.getActiveMatch(ctx.chat.id);
}

function register(bot) {
  bot.start(async (ctx) => {
    try {
      await ctx.reply(messages.text.welcome);
    } catch (err) {
      console.error(`[players] /start reply failed: ${err.description || err.message}`);
    }
  });

  bot.command('join', async (ctx) => {
    const match = db.getActiveMatch(ctx.chat.id);
    const precheck = precheckJoin(match, ctx.from);
    if (!precheck.ok) {
      await ctx.reply(JOIN_TOAST[precheck.reason] || messages.text.noActiveMatch);
      return;
    }

    if (!(await confirmInDM(ctx, ctx.from.id))) {
      await askToStartBot(ctx);
      return;
    }

    db.addPlayer(match.id, ctx.from);
    gameEngine.touchMatch(match.id);
    await ctx.reply(messages.text.joined);
  });

  bot.action(/^join:(\d+)$/, async (ctx) => {
    const match = resolveJoinMatch(ctx, Number(ctx.match[1]));

    const precheck = precheckJoin(match, ctx.from);
    if (!precheck.ok) {
      await ctx.answerCbQuery(JOIN_TOAST[precheck.reason] || messages.text.noActiveMatch);
      return;
    }

    if (!(await confirmInDM(ctx, ctx.from.id))) {
      await ctx.answerCbQuery(messages.text.startBotFirst);
      await askToStartBot(ctx);
      return;
    }

    db.addPlayer(match.id, ctx.from);
    gameEngine.touchMatch(match.id);
    await ctx.answerCbQuery(messages.text.joinedToast);
  });

  bot.action(/^t:(\d+):(2a|2b|1|3):(.+)$/, async (ctx) => {
    const matchId = Number(ctx.match[1]);
    const stageKey = ctx.match[2];
    const optionId = ctx.match[3];

    const result = gameEngine.toggleSelection(matchId, ctx.from.id, stageKey, optionId);

    if (!result.ok) {
      const toasts = {
        locked: messages.text.stageLocked,
        paused: messages.text.matchPaused,
        not_player: messages.text.notAPlayer,
        missing: messages.text.matchMissing,
      };
      const toast =
        result.reason === 'limit'
          ? `Selection limit reached (${result.limit}).`
          : toasts[result.reason] || messages.text.matchMissing;
      await ctx.answerCbQuery(toast);
      return;
    }

    await ctx.answerCbQuery();
    try {
      await ctx.editMessageReplyMarkup(result.keyboard.reply_markup);
    } catch (err) {
      // The message may be too old to edit or identical; the selection is saved.
      console.warn(`[players] keyboard update failed: ${err.description || err.message}`);
    }
  });

  bot.action(/^s:(\d+):(2a|2b|1|3)$/, async (ctx) => {
    const matchId = Number(ctx.match[1]);
    const stageKey = ctx.match[2];

    const result = await gameEngine.submitStage(matchId, ctx.from.id, stageKey);

    if (!result.ok) {
      const toasts = {
        locked: messages.text.stageLocked,
        paused: messages.text.matchPaused,
        not_player: messages.text.notAPlayer,
        missing: messages.text.matchMissing,
      };
      await ctx.answerCbQuery(toasts[result.reason] || messages.text.matchMissing);
      return;
    }

    await ctx.answerCbQuery(messages.text.submitted);
  });
}

module.exports = { register, precheckJoin };
