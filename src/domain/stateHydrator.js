/**
 * Single-responsibility domain module: Pure Learner State Hydrator & Sanitizer.
 *
 * Safely validates and sanitizes untrusted state payloads (from `localStorage`,
 * cross-tab events, or stateless `/api/command` requests), falling back cleanly
 * to `createInitialAppState` on missing or corrupted data.
 */

import { clampElementaryGrade, getItemById } from './curriculum.js';
import { createEmptyLearningBank, makeBankKey } from './reinforcementEngine.js';
import { createInitialAppState, startSession } from './sessionEngine.js';
import { sanitizeCompanionMode } from './companionPresenter.js';
import {
  DEFAULT_DESIGN_CANDIDATE_SLUG,
  getCandidateBySlug,
  isFinalistSlug,
} from '../data/designCandidates.js';

const VALID_ATTEMPT_STATUSES = new Set(['pending', 'correct', 'incorrect', 'gave_up']);
const VALID_BANK_REASONS = new Set([
  'hint_used',
  'gave_up',
  'skipped',
  'wrong',
  'correct_with_hint',
  'correct_after_retry',
  'clean_correct',
]);
const MAX_STROKE_DETAILS = 40;

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function toNonNegativeInt(val, fallback = 0) {
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val < 0) return fallback;
    return Math.floor(val);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return fallback;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) return fallback;
    return Math.floor(n);
  }
  return fallback;
}

function sanitizeDesignCandidate(rawSlug, fallbackSlug) {
  if (isFinalistSlug(rawSlug)) {
    return rawSlug;
  }
  return getCandidateBySlug(fallbackSlug).slug;
}

function sanitizeLearningBank(rawBank) {
  const sanitized = createEmptyLearningBank();
  if (!isPlainObject(rawBank)) return sanitized;

  for (const [, entry] of Object.entries(rawBank)) {
    if (!isPlainObject(entry)) continue;
    const itemId = typeof entry.itemId === 'string' ? entry.itemId : null;
    const item = itemId ? getItemById(itemId) : null;
    if (!item) continue;

    const mode = entry.mode === 'writing' ? 'writing' : entry.mode === 'reading' ? 'reading' : null;
    if (!mode) continue;

    const key = makeBankKey(item.id, mode);
    const status = entry.status === 'graduated' ? 'graduated' : 'active';
    const box = status === 'graduated' ? 3 : entry.box === 2 ? 2 : 1;
    const nowFallback = '1970-01-01T00:00:00.000Z';

    sanitized[key] = {
      key,
      itemId: item.id,
      mode,
      grade: item.grade,
      status,
      box,
      cleanStreak: toNonNegativeInt(entry.cleanStreak),
      hintCount: toNonNegativeInt(entry.hintCount),
      giveUpCount: toNonNegativeInt(entry.giveUpCount),
      skipCount: toNonNegativeInt(entry.skipCount),
      wrongCount: toNonNegativeInt(entry.wrongCount),
      correctCount: toNonNegativeInt(entry.correctCount),
      lastReason: typeof entry.lastReason === 'string' && VALID_BANK_REASONS.has(entry.lastReason)
        ? entry.lastReason
        : null,
      addedAt: typeof entry.addedAt === 'string' ? entry.addedAt : nowFallback,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : nowFallback,
    };
  }

  return sanitized;
}

function sanitizeMasteredIds(rawMastered, learningBank = null) {
  const sanitized = {};
  if (!isPlainObject(rawMastered)) return sanitized;

  for (const [key, val] of Object.entries(rawMastered)) {
    if (!val) continue;
    const sepIdx = key.indexOf(':');
    if (sepIdx === -1) continue;
    const mode = key.slice(0, sepIdx);
    const itemId = key.slice(sepIdx + 1);
    if ((mode !== 'reading' && mode !== 'writing') || !getItemById(itemId)) continue;
    const normalizedKey = makeBankKey(itemId, mode);
    if (
      isPlainObject(learningBank) &&
      Object.hasOwn(learningBank, normalizedKey) &&
      learningBank[normalizedKey]?.status === 'active'
    ) {
      continue;
    }
    sanitized[normalizedKey] = true;
  }

  return sanitized;
}

function sanitizeStrokeDetails(rawDetails) {
  if (!Array.isArray(rawDetails)) return [];
  const details = [];
  for (const item of rawDetails.slice(0, MAX_STROKE_DETAILS)) {
    if (!isPlainObject(item)) continue;
    details.push({
      strokeIndex: toNonNegativeInt(item.strokeIndex),
      score: Math.min(100, toNonNegativeInt(item.score)),
      directionOk: Boolean(item.directionOk),
    });
  }
  return details;
}

function sanitizeBoxEvaluation(rawBox) {
  if (!isPlainObject(rawBox)) return null;
  const char = typeof rawBox.char === 'string' ? [...rawBox.char].slice(0, 1).join('') : '';
  return {
    char,
    passed: Boolean(rawBox.passed),
    score: Math.min(100, toNonNegativeInt(rawBox.score)),
    userStrokeCount: toNonNegativeInt(rawBox.userStrokeCount),
    expectedStrokeCount: toNonNegativeInt(rawBox.expectedStrokeCount),
    strokeCountMatch: Boolean(rawBox.strokeCountMatch),
    feedbackJa: typeof rawBox.feedbackJa === 'string' ? rawBox.feedbackJa : '',
    feedbackEn: typeof rawBox.feedbackEn === 'string' ? rawBox.feedbackEn : '',
    strokeDetails: sanitizeStrokeDetails(rawBox.strokeDetails),
  };
}

function sanitizeWritingResult(rawResult) {
  if (!isPlainObject(rawResult) || !Array.isArray(rawResult.boxes)) return null;
  const boxes = rawResult.boxes.map(sanitizeBoxEvaluation).filter(Boolean);
  return {
    passed: Boolean(rawResult.passed),
    averageScore: Math.min(100, toNonNegativeInt(rawResult.averageScore)),
    selfApproved: Boolean(rawResult.selfApproved),
    boxes,
  };
}

function sanitizeAttempt(rawAttempt) {
  if (!isPlainObject(rawAttempt)) {
    return {
      hintVisible: false,
      usedHint: false,
      choiceHintVisible: false,
      gaveUp: false,
      skipped: false,
      status: 'pending',
      submittedReading: null,
      writingResult: null,
      showStrokeOrderDemo: false,
      feedbackJa: '',
      feedbackEn: '',
      recordedInBank: false,
    };
  }

  const status = VALID_ATTEMPT_STATUSES.has(rawAttempt.status) ? rawAttempt.status : 'pending';
  return {
    hintVisible: Boolean(rawAttempt.hintVisible),
    usedHint: Boolean(rawAttempt.usedHint),
    choiceHintVisible: Boolean(rawAttempt.choiceHintVisible),
    gaveUp: Boolean(rawAttempt.gaveUp),
    skipped: Boolean(rawAttempt.skipped),
    status,
    submittedReading: typeof rawAttempt.submittedReading === 'string' ? rawAttempt.submittedReading : null,
    writingResult: sanitizeWritingResult(rawAttempt.writingResult),
    showStrokeOrderDemo: Boolean(rawAttempt.showStrokeOrderDemo),
    feedbackJa: typeof rawAttempt.feedbackJa === 'string' ? rawAttempt.feedbackJa : '',
    feedbackEn: typeof rawAttempt.feedbackEn === 'string' ? rawAttempt.feedbackEn : '',
    recordedInBank: Boolean(rawAttempt.recordedInBank),
  };
}

/**
 * Validates and hydrates raw learner state into a guaranteed well-formed app state.
 *
 * @param {unknown} rawState
 * @param {object} [options]
 * @param {string} [options.defaultDesignCandidate=DEFAULT_DESIGN_CANDIDATE_SLUG]
 */
export function hydrateLearnerState(
  rawState,
  { defaultDesignCandidate = DEFAULT_DESIGN_CANDIDATE_SLUG } = {}
) {
  const resolvedDefaultDesign = getCandidateBySlug(defaultDesignCandidate).slug;

  if (!isPlainObject(rawState)) {
    return createInitialAppState({ designCandidate: resolvedDefaultDesign });
  }

  const grade = clampElementaryGrade(rawState.grade);
  const mode = rawState.mode === 'writing' ? 'writing' : 'reading';
  const source = rawState.source === 'reinforcement' ? 'reinforcement' : 'curriculum';
  const designCandidate = sanitizeDesignCandidate(rawState.designCandidate, resolvedDefaultDesign);
  const handPreference = rawState.handPreference === 'left' ? 'left' : 'right';
  const pencilOnly = Boolean(rawState.pencilOnly);
  const companionMode = sanitizeCompanionMode(rawState.companionMode);
  const learningBank = sanitizeLearningBank(rawState.learningBank);
  const masteredIds = sanitizeMasteredIds(rawState.masteredIds, learningBank);

  const baseState = {
    grade,
    mode,
    source,
    designCandidate,
    handPreference,
    pencilOnly,
    companionMode,
    learningBank,
    masteredIds,
    session: null,
  };

  if (!isPlainObject(rawState.session) || !Array.isArray(rawState.session.queueItemIds)) {
    return startSession(baseState, { grade, mode, source });
  }

  const sessionSource = rawState.session.source === 'reinforcement' ? 'reinforcement' : 'curriculum';
  const seenIds = new Set();
  const queueItemIds = [];
  for (const id of rawState.session.queueItemIds) {
    if (typeof id !== 'string' || seenIds.has(id)) continue;
    const item = getItemById(id);
    if (!item) continue;
    if (sessionSource === 'curriculum' && item.grade !== grade) continue;
    seenIds.add(id);
    queueItemIds.push(id);
  }

  if (queueItemIds.length === 0) {
    return startSession(baseState, { grade, mode, source });
  }

  const rawIndex = toNonNegativeInt(rawState.session.currentIndex, 0);
  const currentIndex = Math.min(rawIndex, queueItemIds.length - 1);

  return {
    ...baseState,
    source: sessionSource,
    session: {
      source: sessionSource,
      queueItemIds,
      currentIndex,
      completedCount: toNonNegativeInt(rawState.session.completedCount),
      cleanCorrectCount: toNonNegativeInt(rawState.session.cleanCorrectCount),
      hintedCount: toNonNegativeInt(rawState.session.hintedCount),
      giveUpCount: toNonNegativeInt(rawState.session.giveUpCount),
      skipCount: toNonNegativeInt(rawState.session.skipCount),
      finished: Boolean(rawState.session.finished),
      attempt: sanitizeAttempt(rawState.session.attempt),
    },
  };
}
