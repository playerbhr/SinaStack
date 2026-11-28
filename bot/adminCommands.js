'use strict';

const config = require('./config');
const db = require('./db');
const caseLoader = require('./caseLoader');
const gameEngine = require('./gameEngine');
const messages = require('./messages');
const keyboards = require('./keyboards');
const { t, normalizeLang } = require('./i18n');

const VALID_STAGE_INPUTS = ['1', '2a', '2b', '3'];
const PREVIOUS_STAGE = { '2a': '1', '2b': '2a', '3': '2b' };
const RECENT_CASE_WINDOW_SECONDS = 24 * 60 * 60;
const ACTIVE_MATCH_STATUSES = ['joining', 'running', 'paused'];

/**
 * Language pickers waiting for their Start tap, keyed by chat id. The choice
 * only lives until the match is created; the language that actually matters is
 * stored on the match row and in chat_settings.
 */
const pendingPickers = new Map();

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

/** The chat's language for admin replies (the match's own language is used in play). */
function langOf(ctx) {
  return db.getChatLanguage(ctx.chat.id);
}

function firstArg(ctx) {
  const text = ctx.message && ctx.message.text ? ctx.message.text : '';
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
function resolveStageStart(groupChatId, input, language) {
  const lang = normalizeLang(language || db.getChatLanguage(groupChatId));
  const stageKey = String(input || '').toLowerCase();
  if (!VALID_STAGE_INPUTS.includes(stageKey)) {
    return { ok: false, message: t(lang, 'invalidStageTransition') };
  }

  const match = db.getActiveMatch(groupChatId);
  if (!match) return { ok: false, message: t(lang, 'noActiveMatch') };

  if (stageKey === '1') {
    // Only a match that has not started yet: still joining, or running with no
    // stage set (an interrupted start). Stage 1 never re-runs mid-match.
    const freshStart =
      match.status === 'joining' ||
      (match.status === 'running' && match.current_stage === null);

    if (!freshStart) {
      return { ok: false, message: t(lang, 'invalidStageTransition') };
    }

    if (db.countPlayers(match.id) < config.minPlayers) {
      return { ok: false, message: t(lang, 'notEnoughPlayers', config.minPlayers) };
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
      message: t(lang, 'stageNotRevealed', stageKey, previous),
    };
  }

  return { ok: true, match, stageKey };
}

function register(bot) {
  // Every match starts with the language radio: the picker is posted first and
  // nothing is created until ✅ Start is pressed.
  bot.command('newgame', async (ctx) => {
    if (!isAdmin(ctx)) return;
    const lang = langOf(ctx);

    if (db.getActiveMatch(ctx.chat.id)) {
      await ctx.reply(t(lang, 'matchAlreadyActive'));
      return;
    }

    const reference = firstArg(ctx);
    if (reference && !caseLoader.getCase(reference)) {
      await ctx.reply(t(lang, 'caseNotFound'));
      return;
    }

    pendingPickers.set(ctx.chat.id, { reference, lang });
    await ctx.reply(messages.languagePicker(lang), {
      parse_mode: 'MarkdownV2',
      ...keyboards.languageKeyboard(lang),
    });
  });

  // Radio row: the tapped language becomes the filled 🔘, the other one empties.
  bot.action(/^lang:(fa|en)$/, async (ctx) => {
    const fallback = langOf(ctx);
    if (!isAdmin(ctx)) {
      await ctx.answerCbQuery(t(fallback, 'adminOnly'));
      return;
    }

    const { reference } = pendingPickers.get(ctx.chat.id) || {};
    const lang = normalizeLang(ctx.match[1]);
    pendingPickers.set(ctx.chat.id, { reference, lang });

    await ctx.answerCbQuery(t(lang, 'languageSaved'));
    try {
      await ctx.editMessageReplyMarkup(keyboards.languageKeyboard(lang).reply_markup);
    } catch (err) {
      // An old picker message may be too old to edit; the choice is remembered.
      console.warn(`[admin] language picker update failed: ${err.description || err.message}`);
    }
  });

  // ✅ Start: create the match in the chosen language and remember the choice
  // for this chat's next game.
  bot.action(/^langgo$/, async (ctx) => {
    const fallback = langOf(ctx);
    if (!isAdmin(ctx)) {
      await ctx.answerCbQuery(t(fallback, 'adminOnly'));
      return;
    }

    const pending = pendingPickers.get(ctx.chat.id) || {};
    const lang = normalizeLang(pending.lang || fallback);

    if (db.getActiveMatch(ctx.chat.id)) {
      await ctx.answerCbQuery(t(lang, 'matchAlreadyActive'));
      return;
    }

    let caseData = pending.reference ? caseLoader.getCase(pending.reference) : null;
    const random = !caseData;
    if (!caseData) caseData = pickRandomCase(ctx.chat.id);
    if (!caseData) {
      await ctx.answerCbQuery(t(lang, 'caseNotFound'));
      return;
    }

    pendingPickers.delete(ctx.chat.id);
    db.setChatLanguage(ctx.chat.id, lang);
    if (random) console.log(`Selected random case ${caseData.case_id} (lang: ${lang})`);

    await ctx.answerCbQuery();
    try {
      await ctx.editMessageReplyMarkup({ inline_keyboard: [] });
    } catch (err) {
      console.warn(`[admin] could not clear the language picker: ${err.description || err.message}`);
    }

    await gameEngine.createMatch(ctx.chat.id, caseData, lang);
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
    const lang = langOf(ctx);
    if (!isAdmin(ctx)) {
      await ctx.answerCbQuery(t(lang, 'adminOnly'));
      return;
    }

    const matchId = Number(ctx.match[1]);
    const stageKey = ctx.match[2];

    const match = db.getMatch(matchId);
    if (!match) {
      await ctx.answerCbQuery(t(lang, 'noActiveMatch'));
      return;
    }
    if (ctx.chat && ctx.chat.id !== match.group_chat_id) {
      await ctx.answerCbQuery(t(lang, 'noActiveMatch'));
      return;
    }

    const result = resolveStageStart(match.group_chat_id, stageKey, match.language);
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
      await ctx.answerCbQuery(t(lang, 'invalidStageTransition'));
      return;
    }

    await ctx.answerCbQuery();
    await gameEngine.startStage(result.match.id, result.stageKey);
  });

  // The 🛑 button rides on the lobby post, every "stage started" post and
  // every stage reveal, so the admin never has to type /endgame mid-match.
  bot.action(/^endgame:(\d+)$/, async (ctx) => {
    const lang = langOf(ctx);
    if (!isAdmin(ctx)) {
      await ctx.answerCbQuery(t(lang, 'adminOnly'));
      return;
    }

    const matchId = Number(ctx.match[1]);
    const match = db.getMatch(matchId);
    const inThisChat = Boolean(match) && (!ctx.chat || ctx.chat.id === match.group_chat_id);

    // A match that already finished (stage 3 revealed) or was cancelled is not
    // ended again; the stale button is only stripped from the old message.
    if (!inThisChat || !ACTIVE_MATCH_STATUSES.includes(match.status)) {
      await ctx.answerCbQuery(t(lang, 'noActiveMatch'));
      await clearEndMatchKeyboard(ctx);
      return;
    }

    // endMatch() drops the timers itself and is a no-op on repeat calls, so a
    // second tap on another message posts no second cancellation.
    const ended = await gameEngine.endMatch(match.id);
    await ctx.answerCbQuery(ended ? undefined : t(lang, 'noActiveMatch'));
    await clearEndMatchKeyboard(ctx);
  });

  bot.command('pause', async (ctx) => {
    if (!isAdmin(ctx)) return;
    const lang = langOf(ctx);

    const match = db.getActiveMatch(ctx.chat.id);
    if (!match) {
      await ctx.reply(t(lang, 'noActiveMatch'));
      return;
    }

    if (!(await gameEngine.pauseMatch(match.id))) {
      await ctx.reply(t(lang, 'nothingToPause'));
      return;
    }
    await gameEngine.sendGroup(ctx.chat.id, t(lang, 'paused'));
  });

  bot.command('resume', async (ctx) => {
    if (!isAdmin(ctx)) return;
    const lang = langOf(ctx);

    const match = db.getActiveMatch(ctx.chat.id);
    if (!match) {
      await ctx.reply(t(lang, 'noActiveMatch'));
      return;
    }

    if (!(await gameEngine.resumeMatch(match.id))) {
      await ctx.reply(t(lang, 'nothingToResume'));
      return;
    }
    await gameEngine.sendGroup(ctx.chat.id, t(lang, 'resumed'));
  });

  // Reaches the handler for every joinable/in-progress state (joining, running,
  // paused), because db.getActiveMatch() covers exactly those three.
  bot.command('endgame', async (ctx) => {
    if (!isAdmin(ctx)) return;
    const lang = langOf(ctx);

    const match = db.getActiveMatch(ctx.chat.id);
    if (!match) {
      await ctx.reply(t(lang, 'noActiveMatch'));
      return;
    }

    // endMatch() drops the timers itself and is a no-op on repeat calls.
    const ended = await gameEngine.endMatch(match.id);
    if (!ended) await ctx.reply(t(lang, 'noActiveMatch'));
  });

  bot.command('leaderboard', async (ctx) => {
    if (!isAdmin(ctx)) return;
    const lang = langOf(ctx);

    const match = db.getActiveMatch(ctx.chat.id);
    if (!match) {
      await ctx.reply(t(lang, 'noActiveMatch'));
      return;
    }

    const title = lang === 'fa' ? '🏆 جدول امتیازات فعلی' : '🏆 Current standings';
    await gameEngine.sendGroup(
      ctx.chat.id,
      [title, '', messages.formatLeaderboard(db.standings(match.id), lang)].join('\n')
    );
  });

  bot.command('status', async (ctx) => {
    if (!isAdmin(ctx)) return;
    const lang = langOf(ctx);

    const match = db.getActiveMatch(ctx.chat.id);
    if (!match) {
      await ctx.reply(t(lang, 'noActiveMatch'));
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
      messages.status(
        {
          status: match.status,
          stage: match.current_stage || '—',
          secondsRemaining: gameEngine.secondsRemaining(match.id) ?? 0,
          submitted,
          total: players.length,
        },
        normalizeLang(match.language)
      )
    );
  });
}

module.exports = {
  register,
  isAdmin,
  pickRandomCase,
  resolveStageStart,
  stageIsLocked,
  pendingPickers,
};
