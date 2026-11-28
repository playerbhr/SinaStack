'use strict';

/**
 * Every user-facing message lives here.
 *
 * The match-flow texts (group posts, stage DMs, final reveal) are rendered as
 * Telegram MarkdownV2: dynamic values go through esc(), and every literal
 * reserved character in the templates is escaped too, so no message can fail
 * to parse. Plain-text messages (admin replies, toasts) are left untouched.
 *
 * Every builder takes the language as its last argument (default: Persian).
 * See i18n.js for the strings themselves.
 */

const { normalizeLang, strings } = require('./i18n');

// Telegram MarkdownV2 reserved characters.
const RESERVED = /([_*\[\]()~`>#+\-=|{}.!\\])/g;

function esc(value) {
  return String(value === undefined || value === null ? '' : value).replace(RESERVED, '\\$1');
}

/** Bold an already-safe label, escaping its content. */
function bold(value) {
  return `*${esc(value)}*`;
}

const SEP = '━━━━━━━━━━━━━━━';
const MEDALS = ['🥇', '🥈', '🥉'];

/** One translated string for this language. */
function say(lang, key, ...args) {
  const dict = strings[normalizeLang(lang)];
  const value = dict[key];
  if (typeof value === 'function') return value(...args);
  return value === undefined ? key : value;
}

function displayName(player, lang) {
  const first = (player.first_name || '').trim();
  if (first) return first;
  if (player.username) return `@${player.username}`;
  return `${say(lang, 'playerFallback')} ${player.user_id}`;
}

/** Plain-text leaderboard (admin replies), with medals for the top three. */
function formatLeaderboard(standings, lang) {
  if (!standings || standings.length === 0) return `👤 ${say(lang, 'noPlayers')}`;
  const points = say(lang, 'points');
  return standings
    .map((p, i) => {
      const rank = MEDALS[i] || `${i + 1}.`;
      return `${rank} ${displayName(p, lang)} — ${p.total_score} ${points}`;
    })
    .join('\n');
}

/** MarkdownV2 leaderboard (group posts), with medals for the top three. */
function formatLeaderboardMarkdown(standings, lang) {
  if (!standings || standings.length === 0) return esc(`👤 ${say(lang, 'noPlayers')}`);
  const points = say(lang, 'points');
  return standings
    .map((p, i) => {
      const rank = MEDALS[i] || `${i + 1}\\.`;
      return `${rank} ${esc(displayName(p, lang))} — ${esc(p.total_score)} ${esc(points)}`;
    })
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
function renderCasePresentation(caseData, stage1, lang) {
  const facts = (stage1 && stage1.documented_facts) || {};
  const patient = (caseData && caseData.patient) || {};
  const parts = [bold(say(lang, 'presentationTitle')), SEP, ''];

  if (patient.age !== undefined && patient.age !== null && patient.sex) {
    parts.push(
      `👤 ${bold(say(lang, 'patientLabel'))}: ${esc(`${patient.age}-year-old ${patient.sex}`)}`
    );
  } else if (patient.age !== undefined && patient.age !== null) {
    parts.push(`👤 ${bold(say(lang, 'patientLabel'))}: ${esc(`${patient.age}-year-old`)}`);
  } else if (patient.sex) {
    parts.push(`👤 ${bold(say(lang, 'patientLabel'))}: ${esc(patient.sex)}`);
  }

  const complaint = factValue(facts.chief_complaint);
  if (complaint) {
    parts.push(`💬 ${bold(say(lang, 'chiefComplaintLabel'))}: ${esc(complaint)}`);
  }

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
    if (shown.length > 0) {
      parts.push('', `💓 ${bold(say(lang, 'vitalsLabel'))}: ${esc(shown.join(', '))}`);
    }
  }

  const exam = facts.brief_exam && typeof facts.brief_exam === 'object' ? facts.brief_exam : null;
  if (exam) {
    parts.push('', bold(`🩺 ${say(lang, 'examLabel')}`));
    for (const [system, entry] of Object.entries(exam)) {
      const value = factValue(entry);
      if (!value) continue;
      parts.push(`▪️ ${bold(`${humanizeKey(system)}:`)} ${esc(value)}`);
    }
  }

  parts.push('', SEP);
  return parts.join('\n');
}

/**
 * The stage 3 update after initial stabilisation. Returns null when the case
 * has no post_stabilization value, in which case no message is sent at all.
 */
function renderClinicalUpdate(stage3, lang) {
  const facts = (stage3 && stage3.documented_facts) || {};
  const update = factValue(facts.post_stabilization);
  if (!update) return null;

  return [
    bold(say(lang, 'updateTitle')),
    SEP,
    '',
    `🆕 ${bold(say(lang, 'updateLabel'))}: ${esc(update)}`,
    '',
    SEP,
  ].join('\n');
}

function matchEnded(caseId, lang) {
  return [
    bold(say(lang, 'matchEndedTitle')),
    SEP,
    '',
    `📁 ${bold(say(lang, 'caseLabel'))}: ${esc(caseId)}`,
    `🚫 ${bold(say(lang, 'statusLabel'))}: ${esc(say(lang, 'cancelledStatus'))}`,
    '',
    esc(say(lang, 'thanks')),
    SEP,
  ].join('\n');
}

function matchExpired(caseId, minutes, lang) {
  return [
    bold(say(lang, 'matchExpiredTitle')),
    SEP,
    '',
    `📁 ${bold(say(lang, 'caseLabel'))}: ${esc(caseId)}`,
    `💤 ${bold(say(lang, 'reasonLabel'))}: ${esc(say(lang, 'expiredReason', minutes))}`,
    `🚫 ${bold(say(lang, 'statusLabel'))}: ${esc(say(lang, 'cancelledStatus'))}`,
    '',
    esc(say(lang, 'startFresh')),
    SEP,
  ].join('\n');
}

function matchCreated(caseData, lang) {
  const source = caseData.source.display_at_start;
  return [
    bold(say(lang, 'matchCreatedTitle')),
    SEP,
    '',
    `🎯 ${bold(say(lang, 'caseLabel'))}: ${esc(caseData.case_id)}`,
    `🩺 ${bold(say(lang, 'specialtyLabel'))}: ${esc(caseData.specialty)}`,
    `📊 ${bold(say(lang, 'difficultyLabel'))}: ${esc(caseData.difficulty)}`,
    '',
    `📚 ${bold(say(lang, 'sourceLabel'))}: ${esc(`${source.venue_name} — ${source.program}`)}`,
    '',
    SEP,
    '',
    esc(say(lang, 'joinHint')),
    esc(say(lang, 'startHint')),
    esc(say(lang, 'dmHint')),
    '',
    SEP,
  ].join('\n');
}

function stageStarted(stage, seconds, lang) {
  return [
    bold(say(lang, 'stageStartedTitle', stage)),
    SEP,
    '',
    esc(say(lang, 'checkDM')),
    `⏱ ${bold(say(lang, 'timeLeftLabel'))}: ${esc(seconds)}s`,
    '',
    esc(say(lang, 'goodLuck')),
    SEP,
  ].join('\n');
}

function dmQuestion(stage, prompt, limit, lang) {
  return [
    bold(say(lang, 'stageDmTitle', stage)),
    SEP,
    '',
    `❓ ${bold(say(lang, 'promptLabel'))}:`,
    esc(prompt),
    '',
    `🔢 ${bold(say(lang, 'selectionLimitLabel'))}: ${esc(say(lang, 'optionsCount', limit))}`,
    '',
    SEP,
    '',
    `👆 ${esc(say(lang, 'tapToggle'))}`,
    `📨 ${esc(say(lang, 'pressSubmit'))}`,
    '',
    esc(say(lang, 'takeYourTime')),
    SEP,
  ].join('\n');
}

function submitConfirmed(stage, lang) {
  return [
    `✅ ${bold(say(lang, 'answerLocked'))} — ${esc(say(lang, 'stageIdLabel', stage))}`,
    '',
    esc(say(lang, 'submitBody')),
  ].join('\n');
}

function stageLockedByTimer(stage, lang) {
  return [
    `⏰ ${bold(say(lang, 'timeUp'))} — ${esc(say(lang, 'stageIdLabel', stage))}`,
    '',
    esc(say(lang, 'lockedBody')),
  ].join('\n');
}

function formatSharedResults(sharedResults, lang) {
  if (!sharedResults || typeof sharedResults !== 'object') return '';
  const lines = [];
  for (const [key, value] of Object.entries(sharedResults)) {
    if (key === 'provenance') continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      lines.push(`▪️ ${bold(`${key}:`)}`);
      for (const [subKey, subValue] of Object.entries(value)) {
        lines.push(`   🔹 ${bold(`${subKey}:`)} ${esc(subValue)}`);
      }
    } else {
      lines.push(`▪️ ${bold(`${key}:`)} ${esc(value)}`);
    }
  }
  return lines.join('\n');
}

function stageReveal({ stage, sharedResults, standings, restGap }, lang) {
  const parts = [bold(say(lang, 'stageResultsTitle', stage)), SEP, ''];

  if (stage === '2b') {
    const shared = formatSharedResults(sharedResults, lang);
    if (shared) parts.push(bold(say(lang, 'sharedResultsLabel')), '', shared, '', SEP, '');
  }

  parts.push(
    bold(`🏆 ${say(lang, 'leaderboardLabel')}`),
    '',
    formatLeaderboardMarkdown(standings, lang),
    '',
    SEP,
    '',
    `⏱ ${bold(say(lang, 'nextStageInLabel'))}: ${esc(restGap)}s`,
    esc(say(lang, 'stageStartHint'))
  );
  return parts.join('\n');
}

function finalReveal(caseData, standings, lang) {
  const reveal = caseData.source.reveal_at_end || {};
  const parts = [
    bold(say(lang, 'matchCompleteTitle')),
    SEP,
    '',
    `🎯 ${bold(say(lang, 'caseLabel'))}: ${esc(caseData.case_id)}`,
    '',
    bold(`🩻 ${say(lang, 'finalDiagnosisLabel')}`),
    esc(caseData.final_diagnosis.value),
    '',
    bold(`💡 ${say(lang, 'clinicalExplanationLabel')}`),
    esc(
      (caseData.clinical_explanation && caseData.clinical_explanation.value) ||
        say(lang, 'notProvided')
    ),
    '',
    bold(`📚 ${say(lang, 'sourceLabel')}`),
    esc(reveal.attribution_text || ''),
  ];

  if (reveal.url) parts.push('', esc(reveal.url));

  parts.push(
    '',
    SEP,
    '',
    bold(`🏆 ${say(lang, 'finalLeaderboardLabel')}`),
    '',
    formatLeaderboardMarkdown(standings, lang),
    '',
    esc(say(lang, 'gg')),
    SEP
  );
  return parts.join('\n');
}

function status({ stage, secondsRemaining, submitted, total, status: matchStatus }, lang) {
  if (matchStatus === 'joining') {
    return [
      `${say(lang, 'statusStage')}: ${say(lang, 'statusJoining')}`,
      `${say(lang, 'statusTime')}: —`,
      `${say(lang, 'statusSubmitted')}: 0/${total}`,
      '',
      say(lang, 'statusWaiting'),
    ].join('\n');
  }
  return [
    `${say(lang, 'statusStage')}: ${stage}`,
    `${say(lang, 'statusTime')}: ${secondsRemaining}s`,
    `${say(lang, 'statusSubmitted')}: ${submitted}/${total}`,
  ].join('\n');
}

/** The language picker post: bilingual on purpose, before a language is chosen. */
function languagePicker(lang) {
  return [
    bold(say(lang, 'languageTitle')),
    SEP,
    '',
    esc(say(lang, 'languageHint')),
    '',
    SEP,
  ].join('\n');
}

module.exports = {
  esc,
  bold,
  SEP,
  say,
  displayName,
  formatLeaderboard,
  formatLeaderboardMarkdown,
  humanizeKey,
  renderCasePresentation,
  renderClinicalUpdate,
  matchEnded,
  matchExpired,
  matchCreated,
  stageStarted,
  dmQuestion,
  submitConfirmed,
  stageLockedByTimer,
  formatSharedResults,
  stageReveal,
  finalReveal,
  status,
  languagePicker,
};
