'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');
const { DEFAULT_LANG, normalizeLang } = require('./i18n');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL,
  group_chat_id INTEGER NOT NULL,
  language TEXT,
  status TEXT NOT NULL,
  current_stage TEXT,
  started_at INTEGER,
  finished_at INTEGER
);

CREATE TABLE IF NOT EXISTS match_players (
  match_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  username TEXT,
  first_name TEXT,
  total_score INTEGER DEFAULT 0,
  stage1_score INTEGER DEFAULT 0,
  stage2a_score INTEGER DEFAULT 0,
  stage2b_score INTEGER DEFAULT 0,
  stage3_score INTEGER DEFAULT 0,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (match_id, user_id),
  FOREIGN KEY (match_id) REFERENCES matches(id)
);

CREATE TABLE IF NOT EXISTS chat_settings (
  chat_id INTEGER PRIMARY KEY,
  language TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS submissions (
  match_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  stage TEXT NOT NULL,
  selected_option_ids TEXT NOT NULL,
  submitted_at INTEGER NOT NULL,
  locked INTEGER DEFAULT 0,
  PRIMARY KEY (match_id, user_id, stage)
);
`;

const STAGE_COLUMN = {
  '1': 'stage1_score',
  '2a': 'stage2a_score',
  '2b': 'stage2b_score',
  '3': 'stage3_score',
};

let db = null;

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function init() {
  if (db) return db;

  const dir = path.dirname(config.dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  db = new Database(config.dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);

  // Databases created before the language picker existed have no language
  // column; add it in place so an existing deployment keeps its matches.
  const matchColumns = db.prepare('PRAGMA table_info(matches)').all();
  if (!matchColumns.some((column) => column.name === 'language')) {
    db.exec('ALTER TABLE matches ADD COLUMN language TEXT');
  }

  return db;
}

function getDb() {
  return db || init();
}

/* ---------------------------------- matches --------------------------------- */

function createMatch(caseId, groupChatId, language) {
  const info = getDb()
    .prepare(
      'INSERT INTO matches (case_id, group_chat_id, language, status, current_stage) VALUES (?, ?, ?, ?, NULL)'
    )
    .run(caseId, groupChatId, normalizeLang(language), 'joining');
  return info.lastInsertRowid;
}

function getMatch(matchId) {
  return getDb().prepare('SELECT * FROM matches WHERE id = ?').get(matchId) || null;
}

/** The single most recent match in a chat that is still joinable or in progress. */
function getActiveMatch(groupChatId) {
  return (
    getDb()
      .prepare(
        `SELECT * FROM matches
         WHERE group_chat_id = ? AND status IN ('joining', 'running', 'paused')
         ORDER BY id DESC LIMIT 1`
      )
      .get(groupChatId) || null
  );
}

const MATCH_FIELDS = new Set([
  'case_id',
  'group_chat_id',
  'language',
  'status',
  'current_stage',
  'started_at',
  'finished_at',
]);

function updateMatch(matchId, patch) {
  const keys = Object.keys(patch).filter((key) => MATCH_FIELDS.has(key));
  if (keys.length === 0) return;

  const assignments = keys.map((key) => `${key} = ?`).join(', ');
  const values = keys.map((key) => patch[key]);
  getDb().prepare(`UPDATE matches SET ${assignments} WHERE id = ?`).run(...values, matchId);
}

/**
 * Case ids already played in a chat since a unix timestamp. The schema has no
 * created_at column, so a match counts from its start or finish time; a match
 * that is still joining has neither and is excluded (it blocks /newgame anyway).
 */
function recentCaseIds(groupChatId, sinceSeconds) {
  const rows = getDb()
    .prepare(
      `SELECT case_id, MAX(COALESCE(finished_at, started_at)) AS last_at
         FROM matches
        WHERE group_chat_id = ?
        GROUP BY case_id`
    )
    .all(groupChatId);

  return rows
    .filter((row) => Number(row.last_at) >= Number(sinceSeconds))
    .map((row) => row.case_id);
}

/** Interrupted matches cannot survive an in-process restart: mark them cancelled. */
function cancelInterruptedMatches() {
  const info = getDb()
    .prepare("UPDATE matches SET status = 'cancelled', current_stage = NULL WHERE status IN ('running', 'paused')")
    .run();
  return info.changes;
}

/* --------------------------------- settings --------------------------------- */

/** The chat's chosen language, Persian until someone picks another one. */
function getChatLanguage(chatId) {
  const row = getDb()
    .prepare('SELECT language FROM chat_settings WHERE chat_id = ?')
    .get(chatId);
  return normalizeLang(row ? row.language : DEFAULT_LANG);
}

function setChatLanguage(chatId, language) {
  getDb()
    .prepare(
      `INSERT INTO chat_settings (chat_id, language) VALUES (?, ?)
       ON CONFLICT (chat_id) DO UPDATE SET language = excluded.language`
    )
    .run(chatId, normalizeLang(language));
}

/* ---------------------------------- players --------------------------------- */

function addPlayer(matchId, user) {
  const info = getDb()
    .prepare(
      `INSERT OR IGNORE INTO match_players
         (match_id, user_id, username, first_name, joined_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(matchId, user.id, user.username || null, user.first_name || null, nowSeconds());
  return info.changes > 0;
}

function getPlayer(matchId, userId) {
  return (
    getDb()
      .prepare('SELECT * FROM match_players WHERE match_id = ? AND user_id = ?')
      .get(matchId, userId) || null
  );
}

function getPlayers(matchId) {
  return getDb()
    .prepare('SELECT * FROM match_players WHERE match_id = ? ORDER BY joined_at ASC, user_id ASC')
    .all(matchId);
}

function countPlayers(matchId) {
  const row = getDb()
    .prepare('SELECT COUNT(*) AS count FROM match_players WHERE match_id = ?')
    .get(matchId);
  return row ? row.count : 0;
}

function addScore(matchId, userId, stage, points) {
  const column = STAGE_COLUMN[stage];
  if (!column) throw new Error(`Unknown stage for scoring: ${stage}`);

  getDb()
    .prepare(
      `UPDATE match_players
       SET ${column} = ${column} + ?, total_score = total_score + ?
       WHERE match_id = ? AND user_id = ?`
    )
    .run(points, points, matchId, userId);
}

function standings(matchId) {
  return getDb()
    .prepare(
      `SELECT * FROM match_players
       WHERE match_id = ?
       ORDER BY total_score DESC, joined_at ASC, user_id ASC`
    )
    .all(matchId);
}

/* -------------------------------- submissions ------------------------------- */

function getSubmission(matchId, userId, stage) {
  return (
    getDb()
      .prepare('SELECT * FROM submissions WHERE match_id = ? AND user_id = ? AND stage = ?')
      .get(matchId, userId, stage) || null
  );
}

function getSubmissions(matchId, stage) {
  return getDb()
    .prepare('SELECT * FROM submissions WHERE match_id = ? AND stage = ?')
    .all(matchId, stage);
}

/** Store an unlocked selection set for the player's current stage. */
function saveSelection(matchId, userId, stage, optionIds) {
  getDb()
    .prepare(
      `INSERT INTO submissions (match_id, user_id, stage, selected_option_ids, submitted_at, locked)
       VALUES (?, ?, ?, ?, ?, 0)
       ON CONFLICT (match_id, user_id, stage) DO UPDATE SET
         selected_option_ids = excluded.selected_option_ids,
         submitted_at = excluded.submitted_at
       WHERE submissions.locked = 0`
    )
    .run(matchId, userId, stage, JSON.stringify(optionIds), nowSeconds());
}

/** Lock a player's answers; creates an empty locked submission if none exists. */
function lockSubmission(matchId, userId, stage, optionIds) {
  const ids = optionIds || [];
  getDb()
    .prepare(
      `INSERT INTO submissions (match_id, user_id, stage, selected_option_ids, submitted_at, locked)
       VALUES (?, ?, ?, ?, ?, 1)
       ON CONFLICT (match_id, user_id, stage) DO UPDATE SET
         selected_option_ids = excluded.selected_option_ids,
         submitted_at = excluded.submitted_at,
         locked = 1`
    )
    .run(matchId, userId, stage, JSON.stringify(ids), nowSeconds());
}

function lockExistingSubmission(matchId, userId, stage) {
  getDb()
    .prepare('UPDATE submissions SET locked = 1, submitted_at = ? WHERE match_id = ? AND user_id = ? AND stage = ?')
    .run(nowSeconds(), matchId, userId, stage);
}

function parseSelectedIds(submission) {
  if (!submission || !submission.selected_option_ids) return [];
  try {
    const parsed = JSON.parse(submission.selected_option_ids);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error(`[db] corrupt submission JSON for match ${submission.match_id}: ${err.message}`);
    return [];
  }
}

module.exports = {
  init,
  getDb,
  createMatch,
  getMatch,
  getActiveMatch,
  updateMatch,
  recentCaseIds,
  cancelInterruptedMatches,
  getChatLanguage,
  setChatLanguage,
  addPlayer,
  getPlayer,
  getPlayers,
  countPlayers,
  addScore,
  standings,
  getSubmission,
  getSubmissions,
  saveSelection,
  lockSubmission,
  lockExistingSubmission,
  parseSelectedIds,
  STAGE_COLUMN,
};
