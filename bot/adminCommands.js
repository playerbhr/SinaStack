'use strict';

const config = require('./config');
const db = require('./db');
const caseLoader = require('./caseLoader');
const gameEngine = require('./gameEngine');
const messages = require('./messages');

const VALID_STAGE_INPUTS = ['1', '2a', '2b', '3'];
const PREVIOUS_STAGE = { '2a': '1', '2b': '2a', '3': '2b' };
const RECENT_CASE_WINDOW_SECONDS = 24 * 60 * 60;
const ACTIVE_MATCH_STATUSES = ['joining', 'running', 'paused'];

/**
 * The bot serves exactly one group (GROUP_CHAT_ID), and inside it every member
 * may run the match: start a stage, pause/resume, end it, ask for status. There
 * is no per-user admin in the group. Private chats stay with ADMIN_ID, so a
 * button forwarded into a DM cannot hand control to anyone else.
 */
function isAdmin(ctx) {
  if (!ctx.from) return false;
  if (!ctx.chat || ctx.chat.type === 'private') return ctx.from.id === config.adminId;
  return ctx.chat.id === config.groupChatId;
}

function firstArg(ctx) {  const text = ctx.message && ctx.message.text ? ctx.message.text : '';
  const parts = text.trim().split(/\s+/);
  return parts.length > 1 ? parts[1] : '';
}

/**
 * Strip the inline keyboard from the message that carried a dead 🛑 button, so
 * a finished or cancelled match stops offering to end itself.
 */
async function clearEndMatchKeyboard(ctx) {
  try {
    await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
  } catch (err) {
    console.warn(`[admin] could not clear the end-match keyboard: ${err.description || err.message}`);
  }
}

/**
 * A random case that has not been played in this chat for 24 hours; if every
 * case was played recently, fall back to the whole library.
 */
function pickRandomCase(groupChatId) {
  const all = caseLoader.getLoadedCases();
  if (all.length === 0) return null;

  const since = Math.floor(Date.now() / 1000) - RECENT_CASE_WINDOW_SECONDS;
  const recent = new Set(db.recentCaseIds(groupChatId, since));
  const fresh = all.filter((caseData) => !recent.has(caseData.case_id));
  const pool = fresh.length > 0 ? fresh : all;

  return pool[Math.floor(Math.random() * pool.length)];
}

/**
 * A stage counts as revealed once every joined player has a locked submission
 * for it — finishStage() locks the stragglers before posting the reveal, so a
 * stage that is still accepting answers is never "locked".
 */
function stageIsLocked(matchId, stageKey) {
  const total = db.countPlayers(matchId);
  if (total === 0) return false;
  const locked = db
    .getSubmissions(matchId, String(stageKey))
    .filter((submission) => submission.locked === 1).length;
  return locked >= total;
}

/**
 * Shared by the typed /start_stage fallback and the admin's inline button, so
 * both paths apply the same transition and player-count rules.
 *
 * Stage 1 may only open a fresh match; stage N+1 may only start once stage N is
 * locked and therefore revealed. Anything else is refused without touching
 * match state.
 */
function resolveStageStart(groupChatId, input) {
  const stageKey = String(input || '').toLowerCase();
  if (!VALID_STAGE_INPUTS.includes(stageKey)) {
    return { ok: false, message: messages.text.invalidStageTransition };
  }

  const match = db.getActiveMatch(groupChatId);
  if (!match) return { ok: false, message: messages.text.noActiveMatch };

  if (stageKey === '1') {
    // Only a match that has not started yet: still joining, or running with no
    // stage set (an interrupted start). Stage 1 never re-runs mid-match.
    const freshStart =
      match.status === 'joining' ||
      (match.status === 'running' && match.current_stage === null);

    if (!freshStart) {
      return { ok: false, message: messages.text.invalidStageTransition };
    }

    if (db.countPlayers(match.id) < config.minPlayers) {
      return { ok: false, message: messages.text.notEnoughPlayers(config.minPlayers) };
    }

    return { ok: true, match, stageKey };
  }

  const previous = PREVIOUS_STAGE[stageKey];
  const previousRevealed =
    match.status === 'running' &&
    String(match.current_stage) === previous &&
    stageIsLocked(match.id, previous);

  if (!previousRevealed) {
    return {
      ok: false,
      code: 'stage_not_revealed',
      message: messages.text.stageNotRevealed(stageKey, previous),
    };
  }

  return { ok: true, match, stageKey };
}

function register(bot) {
  bot.command('newgame', async (ctx) => {
    if (!isAdmin(ctx)) return;

    if (db.getActiveMatch(ctx.chat.id)) {
      await ctx.reply(messages.text.matchAlreadyActive);
      return;
    }

    const reference = firstArg(ctx);
    let caseData;

    if (reference) {
      caseData = caseLoader.getCase(reference);
      if (!caseData) {
        await ctx.reply(messages.text.caseNotFound);
        return;
      }
    } else {
      caseData = pickRandomCase(ctx.chat.id);
      if (!caseData) {
        await ctx.reply(messages.text.caseNotFound);
        return;
      }
      console.log(`Selected random case ${caseData.case_id}`);
    }

    await gameEngine.createMatch(ctx.chat.id, caseData);
  });

  // Typed fallback: the stage buttons are the normal path.
  bot.command('start_stage', async (ctx) => {
    if (!isAdmin(ctx)) return;

    const result = resolveStageStart(ctx.chat.id, firstArg(ctx));
    if (!result.ok) {
      await ctx.reply(result.message);
      return;
    }

    await gameEngine.startStage(result.match.id, result.stageKey);
  });

  bot.action(/^start:(\d+):(1|2a|2b|3)$/, async (ctx) => {
    if (!isAdmin(ctx)) {
      await ctx.answerCbQuery(messages.text.adminOnly);
      return;
    }

    const matchId = Number(ctx.match[1]);
    const stageKey = ctx.match[2];

    const match = db.getMatch(matchId);
    if (!match) {
      await ctx.answerCbQuery(messages.text.noActiveMatch);
      return;
    }
    if (ctx.chat && ctx.chat.id !== match.group_chat_id) {
      await ctx.answerCbQuery(messages.text.noActiveMatch);
      return;
    }

    const result = resolveStageStart(match.group_chat_id, stageKey);
    if (!result.ok) {
      if (result.code === 'stage_not_revealed') {
        // A guard rejection needs to stay readable, so it is posted as a reply
        // instead of a popup that vanishes after a couple of seconds.
        await ctx.answerCbQuery();
        await ctx.reply(result.message);
        return;
      }
      await ctx.answerCbQuery(result.message);
      return;
    }
    if (result.match.id !== matchId) {
      await ctx.answerCbQuery(messages.text.invalidStageTransition);
      return;
    }

    await ctx.answerCbQuery();
    await gameEngine.startStage(result.match.id, result.stageKey);
  });

  // The 🛑 button rides on the lobby post, every "stage started" post and
  // every stage reveal, so the admin never has to type /endgame mid-match.
  bot.action(/^endgame:(\d+)$/, async (ctx) => {
    if (!isAdmin(ctx)) {
      await ctx.answerCbQuery(messages.text.adminOnly);
      return;
    }

    const matchId = Number(ctx.match[1]);
    const match = db.getMatch(matchId);
    const inThisChat = Boolean(match) && (!ctx.chat || ctx.chat.id === match.group_chat_id);

    // A match that already finished (stage 3 revealed) or was cancelled is not
    // ended again; the stale button is only stripped from the old message.
    if (!inThisChat || !ACTIVE_MATCH_STATUSES.includes(match.status)) {
      await ctx.answerCbQuery(messages.text.noActiveMatch);
      await clearEndMatchKeyboard(ctx);
      return;
    }

    // endMatch() drops the timers itself and is a no-op on repeat calls, so a
    // second tap on another message posts no second cancellation.
    const ended = await gameEngine.endMatch(match.id);
    await ctx.answerCbQuery(ended ? undefined : messages.text.noActiveMatch);
    await clearEndMatchKeyboard(ctx);
  });

  bot.command('pause', async (ctx) => {
    if (!isAdmin(ctx)) return;

    const match = db.getActiveMatch(ctx.chat.id);
    if (!match) {
      await ctx.reply(messages.text.noActiveMatch);
      return;
    }

    if (!(await gameEngine.pauseMatch(match.id))) {
      await ctx.reply(messages.text.nothingToPause);
      return;
    }
    await gameEngine.sendGroup(ctx.chat.id, messages.text.paused);
  });

  bot.command('resume', async (ctx) => {
    if (!isAdmin(ctx)) return;

    const match = db.getActiveMatch(ctx.chat.id);
    if (!match) {
      await ctx.reply(messages.text.noActiveMatch);
      return;
    }

    if (!(await gameEngine.resumeMatch(match.id))) {
      await ctx.reply(messages.text.nothingToResume);
      return;
    }
    await gameEngine.sendGroup(ctx.chat.id, messages.text.resumed);
  });

  // Reaches the handler for every joinable/in-progress state (joining, running,
  // paused), because db.getActiveMatch() covers exactly those three.
  bot.command('endgame', async (ctx) => {
    if (!isAdmin(ctx)) return;

    const match = db.getActiveMatch(ctx.chat.id);
    if (!match) {
      await ctx.reply(messages.text.noActiveMatch);
      return;
    }

    // endMatch() drops the timers itself and is a no-op on repeat calls.
    const ended = await gameEngine.endMatch(match.id);
    if (!ended) await ctx.reply(messages.text.noActiveMatch);
  });

  bot.command('leaderboard', async (ctx) => {
    if (!isAdmin(ctx)) return;

    const match = db.getActiveMatch(ctx.chat.id);
    if (!match) {
      await ctx.reply(messages.text.noActiveMatch);
      return;
    }

    await gameEngine.sendGroup(
      ctx.chat.id,
      ['🏆 Current standings', '', messages.formatLeaderboard(db.standings(match.id))].join('\n')
    );
  });

  bot.command('status', async (ctx) => {
    if (!isAdmin(ctx)) return;

    const match = db.getActiveMatch(ctx.chat.id);
    if (!match) {
      await ctx.reply(messages.text.noActiveMatch);
      return;
    }

    const players = db.getPlayers(match.id);
    let submitted = 0;
    if (match.current_stage) {
      submitted = db
        .getSubmissions(match.id, String(match.current_stage))
        .filter((submission) => submission.locked === 1).length;
    }

    await gameEngine.sendGroup(
      ctx.chat.id,
      messages.status({
        status: match.status,
        stage: match.current_stage || '—',
        secondsRemaining: gameEngine.secondsRemaining(match.id) ?? 0,
        submitted,
        total: players.length,
      })
    );
  });
}

module.exports = { register, isAdmin, pickRandomCase, resolveStageStart, stageIsLocked };
