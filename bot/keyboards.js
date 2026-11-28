'use strict';

const { Markup } = require('telegraf');

/* ---------------------------------- shuffle --------------------------------- */

/** FNV-1a over the seed text; keeps the shuffle deterministic per player/stage. */
function hashSeed(text) {
  let hash = 2166136261 >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash >>> 0;
}

/** Small deterministic PRNG (mulberry32) so a seeded order is reproducible. */
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Fisher-Yates over a copy. Case files list the strong answers first, so the
 * display order must not follow the file order. The seed makes the permutation
 * stable for one player in one stage: tapping an option re-renders the keyboard
 * and the buttons must not jump under the player's finger. A new match (new
 * match id) or a different player gets a different order.
 *
 * The option texts are part of the seed. Without them an index-only permutation
 * would put position 0 — always a strong answer in these files — in the same
 * button slot in every case, which is just a different tell. (Option ids repeat
 * across case files, so they alone would not be enough.)
 */
function shuffleOptions(options, seedText) {
  const random = seededRandom(hashSeed(String(seedText)));
  const ordered = [...(options || [])];
  for (let i = ordered.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
  }
  return ordered;
}

/** The admin's cancellation control, repeated on every group message. */
function endMatchButton(matchId) {
  return Markup.button.callback('🛑 End Match', `endgame:${matchId}`);
}

/** Sent with the "press Start first" prompt, so the player can open the bot. */
function openBotKeyboard(username) {
  if (!username) return {};
  return Markup.inlineKeyboard([
    [Markup.button.url('🤖 Open the bot', `https://t.me/${username}`)],
  ]);
}

function joinKeyboard(matchId) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('🎮 Join', `join:${matchId}`)],
  ]);
}

/** Lobby post: Join, the admin's stage 1 starter and the end-match control. */
function matchLobbyKeyboard(matchId) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('🎮 Join', `join:${matchId}`)],
    [Markup.button.callback('▶️ Start Stage 1', `start:${matchId}:1`)],
    [endMatchButton(matchId)],
  ]);
}

/** "Stage N started" post: only the end-match control. */
function stageRunningKeyboard(matchId) {
  return Markup.inlineKeyboard([[endMatchButton(matchId)]]);
}

/**
 * Admin-only starter for the next stage, plus the end-match control. Telegram
 * cannot hide an inline button from a subset of chat members, so the button is
 * always rendered and the callback refuses anyone who is not the admin.
 */
function startStageKeyboard(matchId, stageKey) {
  if (!stageKey) return {};
  return Markup.inlineKeyboard([
    [Markup.button.callback(`▶️ Start Stage ${stageKey}`, `start:${matchId}:${stageKey}`)],
    [endMatchButton(matchId)],
  ]);
}

/**
 * One option per row in a shuffled order, with a tick marker reflecting the
 * player's current selections, plus a final Submit row. Callback data carries
 * the option id, never its position, so scoring is unaffected by the order.
 */
function optionsKeyboard(matchId, stageKey, options, selectedIds, userId) {
  const selected = new Set(selectedIds || []);
  const fingerprint = (options || []).map((option) => `${option.id}#${option.text}`).join('|');
  const ordered = shuffleOptions(options, `${matchId}:${stageKey}:${userId}:${fingerprint}`);
  const rows = ordered.map((option) => [
    Markup.button.callback(
      `${selected.has(option.id) ? '✅' : '⬜'} ${option.text}`,
      `t:${matchId}:${stageKey}:${option.id}`
    ),
  ]);

  rows.push([Markup.button.callback('✅ Submit', `s:${matchId}:${stageKey}`)]);
  return Markup.inlineKeyboard(rows);
}

module.exports = {
  shuffleOptions,
  openBotKeyboard,
  joinKeyboard,
  matchLobbyKeyboard,
  stageRunningKeyboard,
  startStageKeyboard,
  optionsKeyboard,
};
