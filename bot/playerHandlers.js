'use strict';

const config = require('./config');
const db = require('./db');
const gameEngine = require('./gameEngine');
const messages = require('./messages');
const keyboards = require('./keyboards');
const { t, normalizeLang } = require('./i18n');

/** Telegram answers these when the bot has no private chat with the user. */
const UNREACHABLE = /bot can't initiate conversation|bot was blocked|chat not found|user is deactivated|PEER_ID_INVALID/i;

/**
 * The language a reply should use: the match's language when there is a match,
 * otherwise the chat's saved preference.
 */
function langFor(ctx, matchId) {
  const match = matchId ? db.getMatch(matchId) : null;
  if (match && match.language) return normalizeLang(match.language);
  return db.getChatLanguage(ctx.chat ? ctx.chat.id : (ctx.from ? ctx.from.id : 0));
}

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

const JOIN_TOAST_KEY = {
  no_match: 'noActiveMatch',
  closed: 'joiningClosed',
  already: 'alreadyJoined',
  full: 'matchFull',
};

function joinToast(lang, reason) {
  return t(lang, JOIN_TOAST_KEY[reason] || 'noActiveMatch');
}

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
async function confirmInDM(ctx, userId, lang) {
  if (ctx.chat && ctx.chat.id === userId) return true; // already in the DM

  try {
    await ctx.telegram.sendMessage(userId, t(lang, 'joined'));
    return true;
  } catch (err) {
    const description = err.description || err.message || '';
    if (!UNREACHABLE.test(description)) {
      console.warn(`[players] DM to ${userId} failed: ${description}`);
    }
    return false;
  }
}

function botLinkKeyboard(ctx, lang) {
  const username = ctx.botInfo ? ctx.botInfo.username : null;
  return keyboards.openBotKeyboard(username, lang);
}

/** Group-side prompt after a join was refused: open the bot, press Start, retry. */
async function askToStartBot(ctx, lang) {
  try {
    await ctx.reply(
      t(lang, 'startBotPrompt', playerLabel(ctx.from)),
      botLinkKeyboard(ctx, lang)
    );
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
      const lang = langFor(ctx);
      await ctx.reply(t(lang, 'welcome'));
    } catch (err) {
      console.error(`[players] /start reply failed: ${err.description || err.message}`);
    }
  });

  bot.command('join', async (ctx) => {
    const match = db.getActiveMatch(ctx.chat.id);
    const lang = langFor(ctx, match ? match.id : null);
    const precheck = precheckJoin(match, ctx.from);
    if (!precheck.ok) {
      await ctx.reply(joinToast(lang, precheck.reason));
      return;
    }

    if (!(await confirmInDM(ctx, ctx.from.id, lang))) {
      await askToStartBot(ctx, lang);
      return;
    }

    db.addPlayer(match.id, ctx.from);
    gameEngine.touchMatch(match.id);
    await ctx.reply(t(lang, 'joined'));
  });

  bot.action(/^join:(\d+)$/, async (ctx) => {
    const match = resolveJoinMatch(ctx, Number(ctx.match[1]));
    const lang = langFor(ctx, match ? match.id : null);

    const precheck = precheckJoin(match, ctx.from);
    if (!precheck.ok) {
      await ctx.answerCbQuery(joinToast(lang, precheck.reason));
      return;
    }

    if (!(await confirmInDM(ctx, ctx.from.id, lang))) {
      await ctx.answerCbQuery(t(lang, 'startBotFirst'));
      await askToStartBot(ctx, lang);
      return;
    }

    db.addPlayer(match.id, ctx.from);
    gameEngine.touchMatch(match.id);
    await ctx.answerCbQuery(t(lang, 'joinedToast'));
  });

  bot.action(/^t:(\d+):(2a|2b|1|3):(.+)$/, async (ctx) => {
    const matchId = Number(ctx.match[1]);
    const stageKey = ctx.match[2];
    const optionId = ctx.match[3];
    const lang = langFor(ctx, matchId);

    const result = gameEngine.toggleSelection(matchId, ctx.from.id, stageKey, optionId);

    if (!result.ok) {
      const toasts = {
        locked: 'stageLocked',
        paused: 'matchPaused',
        not_player: 'notAPlayer',
        missing: 'matchMissing',
      };
      const toast =
        result.reason === 'limit'
          ? t(lang, 'selectionLimit', result.limit)
          : t(lang, toasts[result.reason] || 'matchMissing');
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
    const lang = langFor(ctx, matchId);

    const result = await gameEngine.submitStage(matchId, ctx.from.id, stageKey);

    if (!result.ok) {
      const toasts = {
        locked: 'stageLocked',
        paused: 'matchPaused',
        not_player: 'notAPlayer',
        missing: 'matchMissing',
      };
      await ctx.answerCbQuery(t(lang, toasts[result.reason] || 'matchMissing'));
      return;
    }

    await ctx.answerCbQuery(t(lang, 'submitted'));
  });
}

module.exports = { register, precheckJoin };
