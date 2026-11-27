'use strict';

/**
 * Every user-facing string lives here.
 *
 * The match-flow texts (group posts, stage DMs, final reveal) are rendered as
 * Telegram MarkdownV2: dynamic values go through esc(), and every literal
 * reserved character in the templates is escaped too, so no message can fail
 * to parse. Plain-text messages (admin replies, toasts) are left untouched.
 */

// Telegram MarkdownV2 reserved characters.
const RESERVED = /([_*\[\]()~`>#+\-=|{}.!\\])/g;

function esc(value) {
  return String(value === undefined || value === null ? '' : value).replace(RESERVED, '\\$1');
}

/** Bold an already-safe label, escaping its content. */
function bold(value) {
  return `*${esc(value)}*`;
}

const SEP = '━━━━━━━━━━';

function displayName(player) {
  const first = (player.first_name || '').trim();
  if (first) return first;
  if (player.username) return `@${player.username}`;
  return `Player ${player.user_id}`;
}

/** Plain-text leaderboard (admin replies). */
function formatLeaderboard(standings) {
  if (!standings || standings.length === 0) return 'No players joined.';
  return standings
    .map((p, i) => `${i + 1}. ${displayName(p)} — ${p.total_score} pts`)
    .join('\n');
}

/** MarkdownV2 leaderboard (group posts). */
function formatLeaderboardMarkdown(standings) {
  if (!standings || standings.length === 0) return esc('No players joined.');
  return standings
    .map((p, i) => `${i + 1}\\. ${esc(displayName(p))} — ${esc(p.total_score)} pts`)
    .join('\n');
}

/** "brief_exam.rectal" -> "Rectal", "SpO2_RA" -> "SpO2 RA". */
function humanizeKey(key) {
  return String(key)
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

/** A documented-fact entry is either a plain value or { value, provenance }. */
function factValue(entry) {
  if (entry === undefined || entry === null) return '';
  if (typeof entry === 'object' && !Array.isArray(entry)) {
    return entry.value === undefined || entry.value === null ? '' : String(entry.value);
  }
  return String(entry);
}

/** Vitals render in this order; any extra documented vital is appended as-is. */
const VITAL_FIELDS = [
  { key: 'HR', label: 'HR' },
  { key: 'BP', label: 'BP' },
  { key: 'RR', label: 'RR' },
  { key: 'T', label: 'T' },
  { key: 'SpO2_RA', label: 'SpO2', suffix: ' RA' },
];

/**
 * The stage 1 presentation: who the patient is, what they complain of, their
 * vitals and the brief exam. Deliberately excludes shared_results (those are
 * the stage 2b reveal and must not leak early).
 */
function renderCasePresentation(caseData, stage1) {
  const facts = (stage1 && stage1.documented_facts) || {};
  const patient = (caseData && caseData.patient) || {};
  const parts = [bold('🏥 Case Presentation'), SEP];

  if (patient.age !== undefined && patient.age !== null && patient.sex) {
    parts.push(`• ${bold('Patient:')} ${esc(`${patient.age}-year-old ${patient.sex}`)}`);
  } else if (patient.age !== undefined && patient.age !== null) {
    parts.push(`• ${bold('Patient:')} ${esc(`${patient.age}-year-old`)}`);
  } else if (patient.sex) {
    parts.push(`• ${bold('Patient:')} ${esc(patient.sex)}`);
  }

  const complaint = factValue(facts.chief_complaint);
  if (complaint) parts.push(`• ${bold('Chief complaint:')} ${esc(complaint)}`);

  const vitals = facts.vitals && typeof facts.vitals === 'object' ? facts.vitals : null;
  if (vitals) {
    const shown = [];
    const used = new Set();
    for (const field of VITAL_FIELDS) {
      const value = factValue(vitals[field.key]);
      if (!value) continue;
      used.add(field.key);
      shown.push(`${field.label} ${value}${field.suffix || ''}`);
    }
    for (const [key, entry] of Object.entries(vitals)) {
      if (used.has(key)) continue;
      const value = factValue(entry);
      if (!value) continue;
      shown.push(`${humanizeKey(key)} ${value}`);
    }
    if (shown.length > 0) parts.push(`• ${bold('Vitals:')} ${esc(shown.join(', '))}`);
  }

  const exam = facts.brief_exam && typeof facts.brief_exam === 'object' ? facts.brief_exam : null;
  if (exam) {
    for (const [system, entry] of Object.entries(exam)) {
      const value = factValue(entry);
      if (!value) continue;
      parts.push(`• ${bold(`Exam — ${humanizeKey(system)}:`)} ${esc(value)}`);
    }
  }

  return parts.join('\n');
}

/**
 * The stage 3 update after initial stabilisation. Returns null when the case
 * has no post_stabilization value, in which case no message is sent at all.
 */
function renderClinicalUpdate(stage3) {
  const facts = (stage3 && stage3.documented_facts) || {};
  const update = factValue(facts.post_stabilization);
  if (!update) return null;

  return [bold('📈 Clinical Update'), SEP, `• ${bold('Update:')} ${esc(update)}`].join('\n');
}

function matchEnded(caseId) {
  return [
    bold('🛑 Match ended by admin'),
    SEP,
    `• ${bold('Case:')} ${esc(caseId)}`,
    `• ${bold('Status:')} ${esc('cancelled — no scores will be recorded')}`,
  ].join('\n');
}

function matchCreated(caseData) {
  const source = caseData.source.display_at_start;
  return [
    bold('🏥 CLINICAL REASONING MATCH'),
    SEP,
    `• ${bold('Case:')} ${esc(caseData.case_id)}`,
    `• ${bold('Specialty:')} ${esc(caseData.specialty)}`,
    `• ${bold('Difficulty:')} ${esc(caseData.difficulty)}`,
    '',
    `• ${bold('Source:')} ${esc(`${source.venue_name} — ${source.program}`)}`,
    '',
    esc('Join by tapping the button below. The admin will start the game when ready.'),
  ].join('\n');
}

function stageStarted(stage, seconds) {
  return [
    bold(`▶️ Stage ${stage} started`),
    SEP,
    esc('Check your private messages to answer.'),
    `⏱ ${bold('Time left:')} ${esc(seconds)}s`,
  ].join('\n');
}

function dmQuestion(stage, prompt, limit) {
  return [
    bold(`📋 Stage ${stage}`),
    SEP,
    `• ${bold('Prompt:')} ${esc(prompt)}`,
    `• ${bold('Selection limit:')} ${esc(`${limit} option(s)`)}`,
    '',
    esc(`Select up to ${limit} option(s). Tap to toggle, then Submit.`),
  ].join('\n');
}

function submitConfirmed(stage) {
  return `✅ ${bold('Answer locked')} — Stage ${esc(stage)}`;
}

function stageLockedByTimer(stage) {
  return `⏰ ${bold('Time expired')} — Stage ${esc(stage)} locked with your current selection`;
}

function formatSharedResults(sharedResults) {
  if (!sharedResults || typeof sharedResults !== 'object') return '';
  const lines = [];
  for (const [key, value] of Object.entries(sharedResults)) {
    if (key === 'provenance') continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      lines.push(`• ${bold(`${key}:`)}`);
      for (const [subKey, subValue] of Object.entries(value)) {
        lines.push(`   ◦ ${bold(`${subKey}:`)} ${esc(subValue)}`);
      }
    } else {
      lines.push(`• ${bold(`${key}:`)} ${esc(value)}`);
    }
  }
  return lines.join('\n');
}

function stageReveal({ stage, sharedResults, standings, restGap }) {
  const parts = [bold(`📊 Stage ${stage} results`), SEP];

  if (stage === '2b') {
    const shared = formatSharedResults(sharedResults);
    if (shared) parts.push(bold('🔬 Shared investigation results'), SEP, shared, '');
  }

  parts.push(
    `• ${bold('Leaderboard:')}`,
    formatLeaderboardMarkdown(standings),
    '',
    `⏱ ${bold('Time left:')} ${esc(restGap)}s`
  );
  return parts.join('\n');
}

function finalReveal(caseData, standings) {
  const reveal = caseData.source.reveal_at_end || {};
  const parts = [
    `${bold('🏁 MATCH COMPLETE')} — Case ${esc(caseData.case_id)}`,
    SEP,
    `• ${bold('Final diagnosis:')} ${esc(caseData.final_diagnosis.value)}`,
    '',
    `• ${bold('Clinical explanation:')}`,
    esc(
      (caseData.clinical_explanation && caseData.clinical_explanation.value) ||
        '(not provided in this case file)'
    ),
    '',
    `• ${bold('Source:')}`,
    esc(reveal.attribution_text || ''),
  ];

  if (reveal.url) parts.push('', esc(reveal.url));

  parts.push('', `• ${bold('Final leaderboard:')}`, formatLeaderboardMarkdown(standings));
  return parts.join('\n');
}

function status({ stage, secondsRemaining, submitted, total, status: matchStatus }) {
  if (matchStatus === 'joining') {
    return ['Stage: — (joining)', 'Time remaining: —', `Submitted: 0/${total}`].join('\n');
  }
  return [
    `Stage: ${stage}`,
    `Time remaining: ${secondsRemaining}s`,
    `Submitted: ${submitted}/${total}`,
  ].join('\n');
}

const text = {
  caseNotFound: 'Case not found.',
  invalidStageTransition: 'Invalid stage transition.',
  stageNotRevealed: (stage, previous) =>
    `Cannot start stage ${stage}: stage ${previous} is still running or not revealed.`,
  noActiveMatch: 'No active match in this chat.',
  matchAlreadyActive: 'A match is already active in this chat.',
  missingCaseId: 'Usage: /newgame <case_id>',
  adminOnly: 'Admin only.',
  notEnoughPlayers: (n) => `Need at least ${n} player(s) to start.`,
  joiningClosed: 'Joining is closed.',
  matchFull: 'Match is full.',
  joined: "✅ You're in the match. Questions will arrive in this chat.",
  joinedToast: "✅ You're in — check your DMs for the questions.",
  startBotFirst: 'Open the bot and press Start first, then tap Join again.',
  startBotPrompt: (name) =>
    `${name} — open the bot, press Start, then tap Join again. The questions arrive by direct message.`,
  alreadyJoined: 'You already joined this match.',
  notAPlayer: 'You are not in this match.',
  matchPaused: 'The match is paused.',
  stageLocked: 'Stage already locked.',
  selectionLimit: (n) => `Selection limit reached (${n}).`,
  matchMissing: 'Match not found.',
  paused: '⏸ Match paused. The timer is frozen.',
  resumed: '▶️ Match resumed.',
  cancelled: (caseId) => `🛑 Match cancelled — Case ${caseId}.`,
  submitted: 'Submitted.',
  nothingToPause: 'Nothing to pause.',
  nothingToResume: 'Nothing to resume.',
  welcome:
    'Welcome to SinaStack. Join a match with /join in the group chat, then answer each stage here in DM.',
};

module.exports = {
  esc,
  bold,
  SEP,
  displayName,
  formatLeaderboard,
  formatLeaderboardMarkdown,
  humanizeKey,
  renderCasePresentation,
  renderClinicalUpdate,
  matchEnded,
  matchCreated,
  stageStarted,
  dmQuestion,
  submitConfirmed,
  stageLockedByTimer,
  formatSharedResults,
  stageReveal,
  finalReveal,
  status,
  text,
};
