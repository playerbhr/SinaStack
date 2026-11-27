'use strict';

const fs = require('fs');
const path = require('path');
const config = require('./config');

const STAGE_KEYS = ['1', '2a', '2b', '3'];

let allCases = [];
const index = new Map();

/* -------------------------------- validation -------------------------------- */

function fail(filePath, field, message) {
  throw new Error(`Invalid case file ${filePath}: field "${field}" ${message}`);
}

function validateStructure(caseData, filePath) {
  if (!caseData || typeof caseData !== 'object' || Array.isArray(caseData)) {
    fail(filePath, '(root)', 'must be a JSON object');
  }

  if (typeof caseData.case_id !== 'string' || caseData.case_id.trim() === '') {
    fail(filePath, 'case_id', 'must be a non-empty string');
  }
  if (typeof caseData.specialty !== 'string' || caseData.specialty.trim() === '') {
    fail(filePath, 'specialty', 'must be a non-empty string');
  }
  if (typeof caseData.difficulty !== 'string' || caseData.difficulty.trim() === '') {
    fail(filePath, 'difficulty', 'must be a non-empty string');
  }

  const displayAtStart = caseData.source && caseData.source.display_at_start;
  if (!displayAtStart || typeof displayAtStart !== 'object') {
    fail(filePath, 'source.display_at_start', 'must be an object');
  }
  for (const key of ['venue_name', 'program']) {
    if (typeof displayAtStart[key] !== 'string' || displayAtStart[key].trim() === '') {
      fail(filePath, `source.display_at_start.${key}`, 'must be a non-empty string');
    }
  }

  const revealAtEnd = caseData.source && caseData.source.reveal_at_end;
  if (!revealAtEnd || typeof revealAtEnd !== 'object') {
    fail(filePath, 'source.reveal_at_end', 'must be an object');
  }
  if (typeof revealAtEnd.attribution_text !== 'string' || revealAtEnd.attribution_text.trim() === '') {
    fail(filePath, 'source.reveal_at_end.attribution_text', 'must be a non-empty string');
  }

  if (!caseData.patient || typeof caseData.patient !== 'object') {
    fail(filePath, 'patient', 'must be an object');
  }

  if (!Array.isArray(caseData.stages) || caseData.stages.length === 0) {
    fail(filePath, 'stages', 'must be a non-empty array');
  }

  for (const stage of caseData.stages) {
    const stageLabel = `${stage.stage}${stage.substage ? ` (${stage.substage})` : ''}`;
    if (!stage.question || typeof stage.question !== 'object') {
      fail(filePath, `stages[${stageLabel}].question`, 'must be an object');
    }
    if (typeof stage.question.prompt !== 'string' || stage.question.prompt.trim() === '') {
      fail(filePath, `stages[${stageLabel}].question.prompt`, 'must be a non-empty string');
    }
    if (!Array.isArray(stage.question.options) || stage.question.options.length === 0) {
      fail(filePath, `stages[${stageLabel}].question.options`, 'must be a non-empty array');
    }
    if (!Number.isFinite(Number(stage.selection_limit)) || Number(stage.selection_limit) < 1) {
      fail(filePath, `stages[${stageLabel}].selection_limit`, 'must be a positive integer');
    }

    const seen = new Set();
    for (const option of stage.question.options) {
      if (typeof option.id !== 'string' || option.id === '') {
        fail(filePath, `stages[${stageLabel}].question.options[].id`, 'must be a non-empty string');
      }
      if (seen.has(option.id)) {
        fail(filePath, `stages[${stageLabel}].question.options[].id`, `has duplicate id "${option.id}"`);
      }
      seen.add(option.id);

      if (typeof option.text !== 'string' || option.text.trim() === '') {
        fail(filePath, `stages[${stageLabel}].question.options[${option.id}].text`, 'must be a non-empty string');
      }
      if (!Number.isFinite(Number(option.score))) {
        fail(filePath, `stages[${stageLabel}].question.options[${option.id}].score`, 'must be a number');
      }
    }
  }

  // All four playable stages must resolve by type, never by array index.
  for (const stageKey of STAGE_KEYS) {
    if (!findStage(caseData, stageKey)) {
      fail(
        filePath,
        `stages (stage ${stageKey})`,
        `is missing — stage 2a needs type "initial_management" and stage 2b needs type "investigation_selection"`
      );
    }
  }

  if (!caseData.final_diagnosis || typeof caseData.final_diagnosis.value !== 'string') {
    fail(filePath, 'final_diagnosis.value', 'must be a string');
  }
  // clinical_explanation is part of the case contract; if a file omits it the
  // final reveal falls back to a clear placeholder (and loadAll warns).
  if (caseData.clinical_explanation !== undefined && caseData.clinical_explanation !== null) {
    if (
      typeof caseData.clinical_explanation !== 'object' ||
      typeof caseData.clinical_explanation.value !== 'string'
    ) {
      fail(filePath, 'clinical_explanation.value', 'must be a string');
    }
  }

  const rubric = caseData.scoring_rubric;
  if (!rubric || typeof rubric !== 'object') {
    fail(filePath, 'scoring_rubric', 'must be an object');
  }
  if (!rubric.diagnosis_weights || typeof rubric.diagnosis_weights !== 'object') {
    fail(filePath, 'scoring_rubric.diagnosis_weights', 'must be an object');
  }
  for (const key of ['correct', 'near_miss', 'wrong']) {
    if (!Number.isFinite(Number(rubric.diagnosis_weights[key]))) {
      fail(filePath, `scoring_rubric.diagnosis_weights.${key}`, 'must be a number');
    }
  }
}

function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/**
 * Option-length checks. These run unconditionally for every case and every
 * stage; a violating case is refused at load time.
 * Returns a list of human-readable problems (empty when the case passes).
 */
function lengthChecks(caseData) {
  const problems = [];

  for (const stage of caseData.stages) {
    const stageKey = stageKeyOf(caseData, stage);
    const options = stage.question.options;

    const maxLength = Math.max(...options.map((option) => option.text.length));
    const longestCorrect = options.filter(
      (option) => (option.correct === true || option.classification === 'correct') && option.text.length === maxLength
    );
    if (longestCorrect.length > 0) {
      problems.push(
        `stage ${stageKey}: correct option(s) ${longestCorrect
          .map((option) => `"${option.id}"`)
          .join(', ')} have the longest text (${maxLength} chars) — correct_not_longest violated`
      );
    }

    const lengths = options.map((option) => option.text.length);
    const mid = median(lengths);
    const lower = mid * 0.7;
    const upper = mid * 1.3;
    const offenders = options.filter(
      (option) => option.text.length < lower || option.text.length > upper
    );
    if (offenders.length > 0) {
      const sample = offenders
        .slice(0, 4)
        .map((option) => `"${option.id}" ${option.text.length}ch`)
        .join(', ');
      problems.push(
        `stage ${stageKey}: ${offenders.length}/${options.length} option(s) fall outside 30% of the median length ` +
          `(median ${mid}, allowed ${lower.toFixed(1)}–${upper.toFixed(1)}): ${sample}${
            offenders.length > 4 ? ', …' : ''
          }`
      );
    }
  }

  return problems;
}

/* --------------------------------- accessors -------------------------------- */

function stageKeyOf(caseData, stage) {
  if (Number(stage.stage) === 1) return '1';
  if (Number(stage.stage) === 3) return '3';
  if (Number(stage.stage) === 2) {
    if (stage.type === 'initial_management') return '2a';
    if (stage.type === 'investigation_selection') return '2b';
    return stage.substage === '2b' ? '2b' : '2a';
  }
  return String(stage.stage);
}

function findStage(caseData, stageKey) {
  const stages = caseData.stages || [];
  switch (stageKey) {
    case '1':
      return stages.find((stage) => Number(stage.stage) === 1) || null;
    case '2a':
      return (
        stages.find((stage) => stage.type === 'initial_management') ||
        stages.find((stage) => Number(stage.stage) === 2 && stage.substage === '2a') ||
        null
      );
    case '2b':
      return (
        stages.find((stage) => stage.type === 'investigation_selection') ||
        stages.find((stage) => Number(stage.stage) === 2 && stage.substage === '2b') ||
        null
      );
    case '3':
      return stages.find((stage) => Number(stage.stage) === 3) || null;
    default:
      return null;
  }
}

function getStage(caseData, stageKey) {
  const stage = findStage(caseData, stageKey);
  if (!stage) {
    throw new Error(`Case ${caseData.case_id}: stage "${stageKey}" is missing from stages[]`);
  }
  return stage;
}

function optionMap(stage) {
  const map = new Map();
  for (const option of stage.question.options) map.set(option.id, option);
  return map;
}

/* ---------------------------------- loading --------------------------------- */

function loadCaseFile(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new Error(`Cannot read case file ${filePath}: ${err.message}`);
  }

  let caseData;
  try {
    caseData = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Bad JSON in case file ${filePath}: ${err.message}`);
  }

  validateStructure(caseData, filePath);
  return caseData;
}

function register(caseData, filePath) {
  const stem = path.basename(filePath, '.json');
  allCases.push(caseData);
  index.set(String(caseData.case_id).toLowerCase(), caseData);
  index.set(stem.toLowerCase(), caseData);
  caseData.__stem = stem;
}

function loadAll() {
  allCases = [];
  index.clear();

  if (!fs.existsSync(config.casesDir)) {
    console.warn(`[caseLoader] cases directory not found: ${config.casesDir}`);
    return { loaded: [], failed: [] };
  }

  const files = fs
    .readdirSync(config.casesDir)
    .filter((file) => file.toLowerCase().endsWith('.json'))
    .sort();

  const loaded = [];
  const failed = [];

  for (const file of files) {
    const filePath = path.join(config.casesDir, file);
    try {
      const caseData = loadCaseFile(filePath);

      if (caseData.generated === true) {
        console.warn(
          `[caseLoader] WARNING: Case ${caseData.case_id} is synthetic/test-only (${file}). ` +
            'Do not run it alongside production cases.'
        );
      }

      if (!caseData.clinical_explanation || !caseData.clinical_explanation.value) {
        console.warn(
          `[caseLoader] WARNING: ${file} has no clinical_explanation.value — the final reveal will say so.`
        );
      }

      const problems = lengthChecks(caseData);
      if (problems.length > 0) {
        throw new Error(
          `Case ${caseData.case_id} failed validation (${file}):\n  - ${problems.join('\n  - ')}`
        );
      }

      register(caseData, filePath);
      loaded.push(caseData.case_id);
    } catch (err) {
      failed.push({ file, error: err.message });
      console.error(`[caseLoader] FAILED to load ${file}: ${err.message}`);
    }
  }

  console.log(`[caseLoader] loaded ${loaded.length}/${files.length} case(s) from ${config.casesDir}`);
  if (failed.length > 0) {
    console.warn(`[caseLoader] ${failed.length} case file(s) were refused.`);
  }

  return { loaded, failed };
}

/**
 * Resolve a case from a user-supplied reference: exact case_id, exact file stem,
 * or a unique prefix such as "test-001".
 */
function getCase(reference) {
  const key = String(reference || '').trim().toLowerCase();
  if (!key) return null;

  const exact = index.get(key);
  if (exact) return exact;

  const matches = allCases.filter((caseData) => {
    const stem = caseData.__stem.toLowerCase();
    const id = String(caseData.case_id).toLowerCase();
    return stem.startsWith(`${key}-`) || id.startsWith(key);
  });

  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    const exactStem = matches.find((caseData) => caseData.__stem.toLowerCase().startsWith(`${key}-`));
    return exactStem || null;
  }
  return null;
}

function listCaseIds() {
  return allCases.map((caseData) => caseData.case_id);
}

function getLoadedCases() {
  return [...allCases];
}

module.exports = {
  STAGE_KEYS,
  loadAll,
  loadCaseFile,
  lengthChecks,
  validateStructure,
  getCase,
  getStage,
  findStage,
  stageKeyOf,
  optionMap,
  listCaseIds,
  getLoadedCases,
};
