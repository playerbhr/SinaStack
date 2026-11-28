'use strict';

const config = require('./config');
const db = require('./db');
const caseLoader = require('./caseLoader');
const messages = require('./messages');
const keyboards = require('./keyboards');
const { normalizeLang } = require('./i18n');

const STAGE_SEQUENCE = ['1', '2a', '2b', '3'];

let bot = null;
/** matchId -> { kind: 'stage' | 'gap', stageKey, deadline, remainingMs, paused, timeout } */
const timers = new Map();
const finishing = new Set();
/** matchId -> Timeout: cancels a match nobody touches for INACTIVITY_TIMEOUT_MINUTES. */
const inactivityTimers = new Map();
const ACTIVE_STATUSES = new Set(['joining', 'running', 'paused']);

function init(telegramBot) {
  bot = telegramBot;
}

function nowMs() {
  return Date.now();
}

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

/* --------------------------------- transport -------------------------------- */

async function sendGroup(chatId, text, extra) {
  try {
    return await bot.telegram.sendMessage(chatId, text, extra);
  } catch (err) {
    console.error(`[engine] group send failed (chat ${chatId}): ${err.description || err.message}`);
    return null;
  }
}

async function sendDM(userId, text, extra) {
  try {
    return await bot.telegram.sendMessage(userId, text, extra);
  } catch (err) {
    console.warn(`[engine] DM send failed (user ${userId}): ${err.description || err.message}`);
    return null;
  }
}

/* ---------------------------------- timers ---------------------------------- */

/**
 * Drops every scheduled callback for a match: the running stage timer, the
 * rest-gap timer and the stored pause state (remaining-ms and stage key).
 * After this call nothing in `timers` can fire for that match.
 */
function clearMatchTimers(matchId) {
  const state = timers.get(matchId);
  if (state && state.timeout) clearTimeout(state.timeout);
  timers.delete(matchId);
}

/** Shutdown hook: nothing may remain scheduled once the process is stopping. */
function clearAllMatchTimers() {
  for (const matchId of [...timers.keys()]) clearMatchTimers(matchId);
  for (const matchId of [...inactivityTimers.keys()]) clearInactivity(matchId);
}

/* ------------------------------ inactivity watchdog ----------------------------- */

function clearInactivity(matchId) {
  const timeout = inactivityTimers.get(matchId);
  if (timeout) clearTimeout(timeout);
  inactivityTimers.delete(matchId);
}

/**
 * Every button tap (join, start, option, submit, end) re-arms this watchdog, and
 * when it fires the match is cancelled like /endgame. It runs on its own clock,
 * separate from the stage and rest-gap timers, so a paused match — or a lobby
 * nobody joins — expires too.
 */
function armInactivity(matchId) {
  clearInactivity(matchId);
  const minutes = Number(config.inactivityTimeoutMinutes);
  if (!Number.isFinite(minutes) || minutes <= 0) return; // watchdog disabled

  const timeout = setTimeout(() => {
    void onInactivityTimeout(matchId);
  }, minutes * 60 * 1000);
  inactivityTimers.set(matchId, timeout);
}

/** Re-arm after a button tap on a match that is still joinable or in progress. */
function touchMatch(matchId) {
  const match = db.getMatch(matchId);
  if (!match || !ACTIVE_STATUSES.has(match.status)) {
    clearInactivity(matchId);
    return;
  }
  armInactivity(matchId);
}

/** Nothing pressed for the whole window: stop the timers and cancel the match. */
async function onInactivityTimeout(matchId) {
  inactivityTimers.delete(matchId);
  // A stage reveal in flight re-arms the watchdog itself once it has posted.
  if (finishing.has(matchId)) return;

  const match = db.getMatch(matchId);
  if (!match || !ACTIVE_STATUSES.has(match.status)) return;

  clearMatchTimers(matchId);
  db.updateMatch(matchId, { status: 'cancelled', current_stage: null, finished_at: nowSeconds() });
  await sendGroup(
    match.group_chat_id,
    messages.matchExpired(
      match.case_id,
      Number(config.inactivityTimeoutMinutes),
      normalizeLang(match.language)
    ),
    { parse_mode: 'MarkdownV2' }
  );
}

function armStageTimer(matchId, stageKey, ms) {
  clearMatchTimers(matchId);
  const timeout = setTimeout(() => {
    void onStageTimeout(matchId, stageKey);
  }, ms);
  timers.set(matchId, {
    kind: 'stage',
    stageKey,
    deadline: nowMs() + ms,
    remainingMs: ms,
    paused: false,
    timeout,
  });
}

function armGap(matchId, nextStageKey) {
  clearMatchTimers(matchId);
  const ms = Math.max(0, config.restGapSeconds) * 1000;
  const timeout = setTimeout(() => {
    void runNextStage(matchId, nextStageKey);
  }, ms);
  timers.set(matchId, {
    kind: 'gap',
    stageKey: nextStageKey,
    deadline: nowMs() + ms,
    remainingMs: ms,
    paused: false,
    timeout,
  });
}

function rearm(matchId, previous) {
  const ms = Math.max(0, previous.remainingMs || 0);
  const stageKey = previous.stageKey;
  let timeout;

  if (previous.kind === 'gap') {
    timeout = setTimeout(() => {
      void runNextStage(matchId, stageKey);
    }, ms);
  } else {
    timeout = setTimeout(() => {
      void onStageTimeout(matchId, stageKey);
    }, ms);
  }

  timers.set(matchId, {
    kind: previous.kind,
    stageKey,
    deadline: nowMs() + ms,
    remainingMs: ms,
    paused: false,
    timeout,
  });
}

function secondsRemaining(matchId) {
  const state = timers.get(matchId);
  if (!state) return null;
  const ms = state.paused ? state.remainingMs : state.deadline - nowMs();
  return Math.max(0, Math.ceil(ms / 1000));
}

/* ---------------------------------- scoring --------------------------------- */

const PENALISED_TIERS = new Set(['low_value', 'unnecessary', 'harmful']);

function scoreStage(caseData, stageKey, selectedIds) {
  const stage = caseLoader.getStage(caseData, stageKey);
  const optionById = caseLoader.optionMap(stage);
  const rubric = caseData.scoring_rubric || {};
  const ids = Array.isArray(selectedIds) ? selectedIds : [];

  if (stageKey === '3') {
    const weights = rubric.diagnosis_weights || { correct: 0, near_miss: 0, wrong: 0 };
    const selected = ids.map((id) => optionById.get(id)).find(Boolean);
    if (!selected) return 0;

    let classification = selected.classification;
    if (!classification) classification = selected.correct ? 'correct' : 'wrong';
    if (!Object.prototype.hasOwnProperty.call(weights, classification)) classification = 'wrong';

    return Number(weights[classification]) || 0;
  }

  let score = 0;
  let lowValueCount = 0;

  for (const id of ids) {
    const option = optionById.get(id);
    if (!option) continue;
    score += Number(option.score) || 0;
    if (PENALISED_TIERS.has(option.tier)) lowValueCount += 1;
  }

  const threshold = Number(rubric.low_value_penalty_threshold) || 0;
  const perExcess = Number(rubric.low_value_penalty_per_excess) || 0;

  if (lowValueCount > threshold) {
    // The rubric stores the penalty as a negative number, so subtract its
    // magnitude for each selection beyond the threshold.
    score -= Math.abs(perExcess) * (lowValueCount - threshold);
  }

  return score;
}

/* -------------------------------- match flow -------------------------------- */

async function createMatch(groupChatId, caseData, language) {
  const lang = normalizeLang(language);
  const matchId = db.createMatch(caseData.case_id, groupChatId, lang);
  armInactivity(matchId);
  await sendGroup(groupChatId, messages.matchCreated(caseData, lang), {
    parse_mode: 'MarkdownV2',
    ...keyboards.matchLobbyKeyboard(matchId, lang),
  });
  return matchId;
}

async function startStage(matchId, stageKey) {
  const match = db.getMatch(matchId);
  if (!match) return;

  const caseData = caseLoader.getCase(match.case_id);
  const stage = caseLoader.getStage(caseData, stageKey);
  const seconds = config.stageDurationSeconds;
  const lang = normalizeLang(match.language);

  clearMatchTimers(matchId);
  db.updateMatch(matchId, {
    status: 'running',
    current_stage: stageKey,
    started_at: match.started_at || nowSeconds(),
  });
  armInactivity(matchId);

  await sendGroup(match.group_chat_id, messages.stageStarted(stageKey, seconds, lang), {
    parse_mode: 'MarkdownV2',
    ...keyboards.stageRunningKeyboard(matchId, lang),
  });

  for (const player of db.getPlayers(matchId)) {
    const existing = db.getSubmission(matchId, player.user_id, stageKey);
    const selected = db.parseSelectedIds(existing);

    // The presentation is shown once, at stage 1; stage 3 opens with the
    // post-stabilisation update. Stages 2a/2b get the question only.
    const preamble = stagePreamble(caseData, stageKey, stage, lang);
    if (preamble) await sendDM(player.user_id, preamble, { parse_mode: 'MarkdownV2' });

    await sendDM(
      player.user_id,
      messages.dmQuestion(stageKey, stage.question.prompt, stage.selection_limit, lang),
      {
        parse_mode: 'MarkdownV2',
        ...keyboards.optionsKeyboard(
          matchId,
          stageKey,
          stage.question.options,
          selected,
          player.user_id,
          lang
        ),
      }
    );
  }

  armStageTimer(matchId, stageKey, seconds * 1000);
}

async function runNextStage(matchId, nextStageKey) {
  const state = timers.get(matchId);
  if (state && state.timeout) clearTimeout(state.timeout);
  timers.delete(matchId);

  const match = db.getMatch(matchId);
  if (!match || match.status !== 'running') return;

  await startStage(matchId, nextStageKey);
}

async function onStageTimeout(matchId, stageKey) {
  const state = timers.get(matchId);
  if (state && state.timeout) clearTimeout(state.timeout);
  timers.delete(matchId);

  const match = db.getMatch(matchId);
  if (!match || match.status !== 'running' || match.current_stage !== stageKey) return;

  await finishStage(matchId, stageKey, 'timeout');
}

/**
 * Locks every player for the stage, scores it, posts the reveal (or the final
 * reveal for stage 3) and schedules the rest gap.
 */
async function finishStage(matchId, stageKey, reason) {
  if (finishing.has(matchId)) return;
  finishing.add(matchId);

  try {
    clearMatchTimers(matchId);

    const match = db.getMatch(matchId);
    if (!match || !['running', 'paused'].includes(match.status)) return;
    if (match.current_stage !== stageKey) return;

    const caseData = caseLoader.getCase(match.case_id);
    const stage = caseLoader.getStage(caseData, stageKey);
    const players = db.getPlayers(matchId);
    const lang = normalizeLang(match.language);

    for (const player of players) {
      const submission = db.getSubmission(matchId, player.user_id, stageKey);

      if (!submission) {
        db.lockSubmission(matchId, player.user_id, stageKey, []);
        if (reason === 'timeout') {
          await sendDM(player.user_id, messages.stageLockedByTimer(stageKey, lang), {
            parse_mode: 'MarkdownV2',
          });
        }
      } else if (!submission.locked) {
        db.lockExistingSubmission(matchId, player.user_id, stageKey);
        if (reason === 'timeout') {
          await sendDM(player.user_id, messages.stageLockedByTimer(stageKey, lang), {
            parse_mode: 'MarkdownV2',
          });
        }
      }
    }

    for (const player of players) {
      const submission = db.getSubmission(matchId, player.user_id, stageKey);
      const ids = db.parseSelectedIds(submission);
      db.addScore(matchId, player.user_id, stageKey, scoreStage(caseData, stageKey, ids));
    }

    const standings = db.standings(matchId);

    if (stageKey === '3') {
      db.updateMatch(matchId, { status: 'finished', current_stage: null, finished_at: nowSeconds() });
      clearInactivity(matchId);
      await sendGroup(match.group_chat_id, messages.finalReveal(caseData, standings, lang), {
        parse_mode: 'MarkdownV2',
      });
      return;
    }

    const nextStageKey = STAGE_SEQUENCE[STAGE_SEQUENCE.indexOf(stageKey) + 1];

    await sendGroup(
      match.group_chat_id,
      messages.stageReveal(
        {
          stage: stageKey,
          sharedResults: stageKey === '2b' ? stage.shared_results : null,
          standings,
          restGap: config.restGapSeconds,
        },
        lang
      ),
      {
        parse_mode: 'MarkdownV2',
        ...keyboards.startStageKeyboard(matchId, nextStageKey, lang),
      }
    );

    if (!nextStageKey) return;

    armGap(matchId, nextStageKey);
    armInactivity(matchId);
  } finally {
    finishing.delete(matchId);
  }
}

/* ------------------------------- player actions ------------------------------ */

function activeStageState(matchId, stageKey) {
  const match = db.getMatch(matchId);
  if (!match) return { ok: false, reason: 'missing' };
  if (match.status === 'paused') return { ok: false, reason: 'paused', match };
  if (match.status !== 'running' || match.current_stage !== stageKey) {
    return { ok: false, reason: 'locked', match };
  }
  const caseData = caseLoader.getCase(match.case_id);
  if (!caseData) return { ok: false, reason: 'missing' };
  return { ok: true, match, caseData, stage: caseLoader.getStage(caseData, stageKey) };
}

function toggleSelection(matchId, userId, stageKey, optionId) {
  const state = activeStageState(matchId, stageKey);
  if (!state.ok) return { ok: false, reason: state.reason };

  const lang = normalizeLang(state.match.language);
  const player = db.getPlayer(matchId, userId);
  if (!player) return { ok: false, reason: 'not_player' };

  const submission = db.getSubmission(matchId, userId, stageKey);
  if (submission && submission.locked) return { ok: false, reason: 'locked' };

  const option = state.stage.question.options.find((candidate) => candidate.id === optionId);
  if (!option) return { ok: false, reason: 'invalid_option' };

  let ids = db.parseSelectedIds(submission);
  if (ids.includes(optionId)) {
    ids = ids.filter((id) => id !== optionId);
  } else {
    if (ids.length >= Number(state.stage.selection_limit)) {
      return { ok: false, reason: 'limit', limit: state.stage.selection_limit, ids };
    }
    ids.push(optionId);
  }

  db.saveSelection(matchId, userId, stageKey, ids);
  armInactivity(matchId);

  return {
    ok: true,
    ids,
    stage: state.stage,
    keyboard: keyboards.optionsKeyboard(
      matchId,
      stageKey,
      state.stage.question.options,
      ids,
      userId,
      lang
    ),
  };
}

async function submitStage(matchId, userId, stageKey) {
  const state = activeStageState(matchId, stageKey);
  if (!state.ok) return { ok: false, reason: state.reason };

  const player = db.getPlayer(matchId, userId);
  if (!player) return { ok: false, reason: 'not_player' };

  const submission = db.getSubmission(matchId, userId, stageKey);
  if (submission && submission.locked) return { ok: false, reason: 'locked' };

  const ids = db.parseSelectedIds(submission);
  db.lockSubmission(matchId, userId, stageKey, ids);
  armInactivity(matchId);

  await sendDM(userId, messages.submitConfirmed(stageKey, normalizeLang(state.match.language)), {
    parse_mode: 'MarkdownV2',
  });

  const players = db.getPlayers(matchId);
  const allLocked = players.every((candidate) => {
    const current = db.getSubmission(matchId, candidate.user_id, stageKey);
    return current && current.locked === 1;
  });

  if (allLocked && players.length > 0) {
    await finishStage(matchId, stageKey, 'all_submitted');
  }

  return { ok: true, ids };
}

/* --------------------------------- admin hooks ------------------------------- */

async function pauseMatch(matchId) {
  const match = db.getMatch(matchId);
  if (!match || match.status !== 'running') return false;

  const state = timers.get(matchId);
  // Measure the remaining time first: clearMatchTimers() drops the stored
  // state as well, so the pause snapshot is rebuilt around it.
  const remainingMs = state ? Math.max(0, state.deadline - nowMs()) : null;
  const kind = state ? state.kind : 'stage';
  const stageKey = state ? state.stageKey : match.current_stage;

  clearMatchTimers(matchId);

  if (remainingMs !== null) {
    timers.set(matchId, {
      kind,
      stageKey,
      deadline: nowMs() + remainingMs,
      remainingMs,
      paused: true,
      timeout: null,
    });
  }

  db.updateMatch(matchId, { status: 'paused' });
  armInactivity(matchId);
  return true;
}

async function resumeMatch(matchId) {
  const match = db.getMatch(matchId);
  if (!match || match.status !== 'paused') return false;

  db.updateMatch(matchId, { status: 'running' });
  armInactivity(matchId);

  const state = timers.get(matchId);
  if (state && state.paused) {
    state.paused = false;
    rearm(matchId, state);
  }
  return true;
}

/**
 * Admin cancellation. Only a match that is still joinable or in progress can
 * be ended: a match that already finished (stage 3 revealed) or was cancelled
 * is left untouched and nothing is posted, so an old 🛑 button on an expired
 * message cannot close a finished match or announce a second ending.
 */
async function endMatch(matchId) {
  const match = db.getMatch(matchId);
  if (!match || !ACTIVE_STATUSES.has(match.status)) return null;

  clearMatchTimers(matchId);
  clearInactivity(matchId);

  db.updateMatch(matchId, { status: 'cancelled', current_stage: null, finished_at: nowSeconds() });
  await sendGroup(match.group_chat_id, messages.matchEnded(match.case_id, normalizeLang(match.language)), {
    parse_mode: 'MarkdownV2',
  });
  return match;
}

/** Stage 1 presentation, stage 3 clinical update, nothing for 2a/2b. */
function stagePreamble(caseData, stageKey, stage, lang) {
  if (stageKey === '1') return messages.renderCasePresentation(caseData, stage, lang);
  if (stageKey === '3') return messages.renderClinicalUpdate(stage, lang);
  return null;
}

function isPaused(matchId) {
  const state = timers.get(matchId);
  return Boolean(state && state.paused);
}

module.exports = {
  STAGE_SEQUENCE,
  init,
  createMatch,
  startStage,
  finishStage,
  scoreStage,
  toggleSelection,
  submitStage,
  pauseMatch,
  resumeMatch,
  endMatch,
  secondsRemaining,
  clearMatchTimers,
  clearAllMatchTimers,
  touchMatch,
  onInactivityTimeout,
  isPaused,
  sendGroup,
  sendDM,
};
