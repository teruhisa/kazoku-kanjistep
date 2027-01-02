/**
 * Single-responsibility domain module: Pure Learner State Hydrator & Sanitizer.
 *
 * Safely validates and sanitizes untrusted state payloads (from `localStorage`,
 * cross-tab events, or stateless `/api/command` requests), falling back cleanly
 * to `createInitialAppState` on missing or corrupted data.
 */

import { clampElementaryGrade, getItemById } from './curriculum.js';
import {
  DEFAULT_LEARNING_TRACK,
  getEffectiveFuriganaGradeForTrack,
  getItemsForTrackLevel,
  getPriorTrackLevels,
  isValidTrackLevel,
  sanitizeLearningTrack,
  sanitizeTrackLevel,
} from './learningTracks.js';
import { createEmptyLearningBank, makeBankKey } from './reinforcementEngine.js';
import {
  buildReadingIncorrectFeedback,
  buildReadingIncorrectFeedbackAnnotated,
  createInitialAppState,
  isReadingIncorrectFeedback,
  isReadingNearMissFeedback,
  startSession,
} from './sessionEngine.js';
import {
  buildSessionSequenceSignature,
  buildSessionSignature,
  formatSetLabelJa,
  isDailyLimitReached,
  sanitizeDailyProgress,
} from './dailySessionTracker.js';
import { sanitizeCompanionMode } from './companionPresenter.js';
import {
  DEFAULT_CHAINED_SESSION_ORDER,
  isLegacyChainedSessionOrder,
  isValidSessionOrder,
  sanitizeSessionOrder,
} from './sessionPlanner.js';
import { sanitizeCoinBreakdown, sanitizeRewardsState } from './rewardEngine.js';
import { sanitizeWardrobeState } from './mascotWardrobe.js';
import { sanitizeStudyHistory, toLocalDateKey } from './streakCalendar.js';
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
const VALID_FLAG_REASONS = new Set(['hint_used', 'wrong', 'gave_up', 'skipped']);
const VALID_STEP_OUTCOMES = new Set(['clean', 'effort', 'wrong', 'gave_up', 'skipped']);
const VALID_SOURCES = new Set(['curriculum', 'reinforcement', 'previous_review']);
const MAX_STROKE_DETAILS = 40;
const MAX_WRITING_BOXES = 12;
const MAX_FAILED_ATTEMPTS = 999;
const MAX_READING_INPUT_LEN = 120;
const MAX_FEEDBACK_TEXT_LEN = 400;
const MAX_BOX_FEEDBACK_LEN = 240;

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function toNonNegativeInt(val, fallback = 0, max = Number.MAX_SAFE_INTEGER) {
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val < 0) return fallback;
    return Math.min(max, Math.floor(val));
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return fallback;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) return fallback;
    return Math.min(max, Math.floor(n));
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
      lastReason:
        typeof entry.lastReason === 'string' && VALID_BANK_REASONS.has(entry.lastReason)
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

function sanitizeStudiedSteps(rawStudied, { masteredIds = {}, learningBank = {}, dailyProgress = null } = {}) {
  const out = {};
  const addKey = (key) => {
    if (typeof key !== 'string') return;
    const sepIdx = key.indexOf(':');
    if (sepIdx === -1) return;
    const mode = key.slice(0, sepIdx);
    const itemId = key.slice(sepIdx + 1);
    if ((mode !== 'reading' && mode !== 'writing') || !getItemById(itemId)) return;
    out[`${mode}:${itemId}`] = true;
  };
  if (isPlainObject(rawStudied)) {
    for (const [key, val] of Object.entries(rawStudied)) {
      if (val === true) addKey(key);
    }
  }
  for (const key of Object.keys(masteredIds || {})) addKey(key);
  for (const entry of Object.values(learningBank || {})) {
    if (entry?.itemId && (entry.mode === 'reading' || entry.mode === 'writing')) {
      addKey(`${entry.mode}:${entry.itemId}`);
    }
  }
  if (Array.isArray(dailyProgress?.practicedStepKeys)) {
    for (const key of dailyProgress.practicedStepKeys) addKey(key);
  }
  return out;
}

function sanitizeFlaggedSteps(rawList) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of rawList) {
    if (!isPlainObject(entry)) continue;
    const itemId = typeof entry.itemId === 'string' ? entry.itemId : null;
    if (!itemId || !getItemById(itemId)) continue;
    const mode = entry.mode === 'writing' ? 'writing' : entry.mode === 'reading' ? 'reading' : null;
    if (!mode) continue;
    const key = `${mode}:${itemId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const reasons = Array.isArray(entry.reasons)
      ? Array.from(new Set(entry.reasons.filter((r) => typeof r === 'string' && VALID_FLAG_REASONS.has(r))))
      : [];
    out.push({
      itemId,
      mode,
      reasons: reasons.length > 0 ? reasons : ['wrong'],
    });
  }
  return out;
}

function sanitizeLastSessionFlagged(raw) {
  if (!isPlainObject(raw)) return null;
  const steps = sanitizeFlaggedSteps(raw.steps);
  if (steps.length === 0) return null;
  return {
    grade: clampElementaryGrade(raw.grade),
    source: VALID_SOURCES.has(raw.source) ? raw.source : 'curriculum',
    completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : '1970-01-01T00:00:00.000Z',
    steps,
  };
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
    feedbackJa: typeof rawBox.feedbackJa === 'string' ? rawBox.feedbackJa.slice(0, MAX_BOX_FEEDBACK_LEN) : '',
    feedbackEn: typeof rawBox.feedbackEn === 'string' ? rawBox.feedbackEn.slice(0, MAX_BOX_FEEDBACK_LEN) : '',
    strokeDetails: sanitizeStrokeDetails(rawBox.strokeDetails),
  };
}

function sanitizeWritingResult(rawResult) {
  if (!isPlainObject(rawResult) || !Array.isArray(rawResult.boxes)) return null;
  const boxes = rawResult.boxes.slice(0, MAX_WRITING_BOXES).map(sanitizeBoxEvaluation).filter(Boolean);
  return {
    passed: Boolean(rawResult.passed),
    averageScore: Math.min(100, toNonNegativeInt(rawResult.averageScore)),
    selfApproved: Boolean(rawResult.selfApproved),
    boxes,
  };
}

function sanitizeCoinAward(rawAward) {
  if (!isPlainObject(rawAward)) return null;
  const delta = toNonNegativeInt(rawAward.delta, 0);
  if (delta <= 0) return null;
  return { delta, breakdown: sanitizeCoinBreakdown(rawAward.breakdown) };
}

function sanitizeSectionTransitionBanner(rawBanner) {
  if (!isPlainObject(rawBanner)) return null;
  const fromMode = rawBanner.fromMode === 'writing' ? 'writing' : rawBanner.fromMode === 'reading' ? 'reading' : null;
  const toMode = rawBanner.toMode === 'writing' ? 'writing' : rawBanner.toMode === 'reading' ? 'reading' : null;
  if (!fromMode || !toMode || fromMode === toMode) return null;
  return {
    fromMode,
    toMode,
    messageJa: typeof rawBanner.messageJa === 'string' ? rawBanner.messageJa.slice(0, 120) : '',
    messageEn: typeof rawBanner.messageEn === 'string' ? rawBanner.messageEn.slice(0, 120) : '',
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
      feedbackJaAnnotated: '',
      feedbackEn: '',
      recordedInBank: false,
      coinAward: null,
      readingFailedAttempts: 0,
      writingFailedAttempts: 0,
      countedInDailyActivity: false,
    };
  }

  const status = VALID_ATTEMPT_STATUSES.has(rawAttempt.status) ? rawAttempt.status : 'pending';
  const hintVisible = Boolean(rawAttempt.hintVisible);
  const choiceHintVisible = Boolean(rawAttempt.choiceHintVisible);
  const rawFeedbackJa =
    typeof rawAttempt.feedbackJa === 'string' ? rawAttempt.feedbackJa.slice(0, MAX_FEEDBACK_TEXT_LEN) : '';
  const rawFeedbackJaAnnotated =
    typeof rawAttempt.feedbackJaAnnotated === 'string'
      ? rawAttempt.feedbackJaAnnotated.slice(0, MAX_FEEDBACK_TEXT_LEN)
      : '';
  const rawFeedbackEn =
    typeof rawAttempt.feedbackEn === 'string' ? rawAttempt.feedbackEn.slice(0, MAX_FEEDBACK_TEXT_LEN) : '';
  const nearMiss = isReadingNearMissFeedback(rawFeedbackJa);
  const normalizedFeedback =
    status === 'incorrect' && isReadingIncorrectFeedback(rawFeedbackJa)
      ? {
          ...buildReadingIncorrectFeedback({ hintVisible, choiceHintVisible, nearMiss }),
          feedbackJaAnnotated: buildReadingIncorrectFeedbackAnnotated({
            hintVisible,
            choiceHintVisible,
            nearMiss,
          }),
        }
      : {
          feedbackJa: rawFeedbackJa,
          feedbackJaAnnotated: rawFeedbackJaAnnotated,
          feedbackEn: rawFeedbackEn,
        };
  return {
    hintVisible,
    usedHint: Boolean(rawAttempt.usedHint),
    choiceHintVisible,
    gaveUp: Boolean(rawAttempt.gaveUp),
    skipped: Boolean(rawAttempt.skipped),
    status,
    submittedReading:
      typeof rawAttempt.submittedReading === 'string'
        ? rawAttempt.submittedReading.slice(0, MAX_READING_INPUT_LEN)
        : null,
    writingResult: sanitizeWritingResult(rawAttempt.writingResult),
    showStrokeOrderDemo: Boolean(rawAttempt.showStrokeOrderDemo),
    feedbackJa: normalizedFeedback.feedbackJa,
    feedbackJaAnnotated: normalizedFeedback.feedbackJaAnnotated || '',
    feedbackEn: normalizedFeedback.feedbackEn,
    recordedInBank: Boolean(rawAttempt.recordedInBank),
    coinAward: sanitizeCoinAward(rawAttempt.coinAward),
    readingFailedAttempts: toNonNegativeInt(rawAttempt.readingFailedAttempts, 0, MAX_FAILED_ATTEMPTS),
    writingFailedAttempts: toNonNegativeInt(rawAttempt.writingFailedAttempts, 0, MAX_FAILED_ATTEMPTS),
    countedInDailyActivity: Boolean(rawAttempt.countedInDailyActivity),
  };
}

function sanitizeQueueSteps(
  rawSession,
  {
    sessionSource,
    grade,
    learningTrack = DEFAULT_LEARNING_TRACK,
    trackLevel = null,
    fallbackMode,
    includeLowerGrades = true,
  }
) {
  const seenKeys = new Set();
  const steps = [];
  const safeTrack = sanitizeLearningTrack(learningTrack);
  const safeLevel = sanitizeTrackLevel(safeTrack, trackLevel, grade);

  let allowedTrackItemIds = null;
  if (sessionSource === 'curriculum' && safeTrack !== 'mext-elem') {
    allowedTrackItemIds = new Set(getItemsForTrackLevel(safeTrack, safeLevel).map((it) => it.id));
    if (includeLowerGrades) {
      for (const priorLv of getPriorTrackLevels(safeTrack, safeLevel)) {
        for (const it of getItemsForTrackLevel(safeTrack, priorLv)) {
          allowedTrackItemIds.add(it.id);
        }
      }
    }
  }

  const isAllowedItem = (item) => {
    if (sessionSource !== 'curriculum') return true;
    if (safeTrack !== 'mext-elem') {
      return Boolean(allowedTrackItemIds && allowedTrackItemIds.has(item.id));
    }
    return includeLowerGrades ? item.grade <= grade : item.grade === grade;
  };

  if (Array.isArray(rawSession.queueSteps) && rawSession.queueSteps.length > 0) {
    for (const rawStep of rawSession.queueSteps) {
      if (!isPlainObject(rawStep) || typeof rawStep.itemId !== 'string') continue;
      const item = getItemById(rawStep.itemId);
      if (!item) continue;
      if (!isAllowedItem(item)) continue;
      const stepMode =
        rawStep.mode === 'writing'
          ? 'writing'
          : rawStep.mode === 'reading'
            ? 'reading'
            : fallbackMode;
      const key = `${stepMode}:${item.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      steps.push(
        rawStep.isWeakRetry
          ? { itemId: item.id, mode: stepMode, isWeakRetry: true }
          : { itemId: item.id, mode: stepMode }
      );
    }
  } else if (Array.isArray(rawSession.queueItemIds)) {
    for (const id of rawSession.queueItemIds) {
      if (typeof id !== 'string') continue;
      const item = getItemById(id);
      if (!item) continue;
      if (!isAllowedItem(item)) continue;
      const key = `${fallbackMode}:${item.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      steps.push({ itemId: item.id, mode: fallbackMode });
    }
  }

  return steps;
}

function sanitizeStepOutcomes(rawOutcomes, stepCount = 32) {
  const out = {};
  if (!isPlainObject(rawOutcomes)) return out;
  const maxIdx = Math.max(0, Math.min(64, Number(stepCount) || 0));
  for (const [k, val] of Object.entries(rawOutcomes)) {
    if (!/^\d+$/.test(k)) continue;
    const idx = Number(k);
    if (!Number.isInteger(idx) || idx < 0 || idx >= maxIdx) continue;
    if (typeof val === 'string' && VALID_STEP_OUTCOMES.has(val)) {
      out[String(idx)] = val;
    }
  }
  return out;
}

function sanitizeSessionSetMeta(rawSess, { sessionSource, resolvedSplitFlipped }) {
  if (sessionSource !== 'curriculum') {
    return { setVariant: null, setLabelJa: null };
  }
  const rawSetVariant = rawSess?.setVariant;
  const setVariant =
    Number.isInteger(rawSetVariant) && rawSetVariant >= 0 && rawSetVariant <= 255
      ? rawSetVariant
      : resolvedSplitFlipped
        ? 1
        : 0;
  const setLabelJa =
    typeof rawSess?.setLabelJa === 'string' && rawSess.setLabelJa.trim()
      ? rawSess.setLabelJa.trim().slice(0, 20)
      : formatSetLabelJa(setVariant);
  return { setVariant, setLabelJa };
}

function sanitizeSavedSessions(rawSaved, { includeLowerGrades = true } = {}) {
  const out = {};
  if (!isPlainObject(rawSaved)) return out;

  const MAX_SAVED_SESSIONS = 12;
  const canonicalEntries = [];
  const legacyEntries = [];

  for (const [key, rawSess] of Object.entries(rawSaved)) {
    if (!isPlainObject(rawSess)) continue;
    const mextMatch = /^([1-6]):([a-z_]+):([AB])$/.exec(key);
    const trackMatch = /^(jlpt|mext-sec):(N[2-5]|JH[1-3]|HS):([a-z_]+):([AB])$/.exec(key);
    if (!mextMatch && !trackMatch) continue;
    const rawOrder = mextMatch ? mextMatch[2] : trackMatch[3];
    if (!isValidSessionOrder(rawOrder) && !isLegacyChainedSessionOrder(rawOrder)) continue;
    const trackId = trackMatch ? trackMatch[1] : 'mext-elem';
    const level = trackMatch ? trackMatch[2] : String(clampElementaryGrade(Number(mextMatch[1])));
    if (!isValidTrackLevel(trackId, level)) continue;
    const grade =
      trackId === 'mext-elem' ? Number(level) : getEffectiveFuriganaGradeForTrack(trackId, level);
    const order = sanitizeSessionOrder(rawOrder, DEFAULT_CHAINED_SESSION_ORDER);
    const splitSuffix = mextMatch ? mextMatch[3] : trackMatch[4];
    const normalizedKey =
      trackId === 'mext-elem' ? `${grade}:${order}:${splitSuffix}` : `${trackId}:${level}:${order}:${splitSuffix}`;
    const entry = { key, normalizedKey, trackId, level, grade, order, splitSuffix, rawSess };
    if (normalizedKey === key) {
      canonicalEntries.push(entry);
    } else {
      legacyEntries.push(entry);
    }
  }

  const insertNormalized = ({ normalizedKey, trackId, level, grade, order, splitSuffix, rawSess }) => {
    if (Object.keys(out).length >= MAX_SAVED_SESSIONS) return;
    if (Object.prototype.hasOwnProperty.call(out, normalizedKey)) return;
    const fallbackMode = order === 'writing_only' ? 'writing' : 'reading';
    const queueSteps = sanitizeQueueSteps(rawSess, {
      sessionSource: 'curriculum',
      grade,
      learningTrack: trackId,
      trackLevel: level,
      fallbackMode,
      includeLowerGrades,
    });
    if (queueSteps.length === 0 || rawSess.finished) return;
    const currentIndex = Math.min(toNonNegativeInt(rawSess.currentIndex, 0), queueSteps.length - 1);
    if (currentIndex <= 0) return;
    const resolvedSplitFlipped = splitSuffix === 'B';
    const { setVariant, setLabelJa } = sanitizeSessionSetMeta(rawSess, {
      sessionSource: 'curriculum',
      resolvedSplitFlipped,
    });
    out[normalizedKey] = {
      source: 'curriculum',
      grade,
      learningTrack: trackId,
      trackLevel: level,
      sessionOrder: order,
      splitFlipped: resolvedSplitFlipped,
      setVariant,
      setLabelJa,
      sessionSignature: buildSessionSignature(queueSteps),
      sequenceSignature: buildSessionSequenceSignature(queueSteps),
      queueSteps,
      queueItemIds: queueSteps.map((s) => s.itemId),
      currentIndex,
      completedCount: toNonNegativeInt(rawSess.completedCount),
      answeredCount: toNonNegativeInt(rawSess.answeredCount),
      cleanCorrectCount: toNonNegativeInt(rawSess.cleanCorrectCount),
      hintedCount: toNonNegativeInt(rawSess.hintedCount),
      giveUpCount: toNonNegativeInt(rawSess.giveUpCount),
      skipCount: toNonNegativeInt(rawSess.skipCount),
      comboStreak: toNonNegativeInt(rawSess.comboStreak),
      coinsEarnedThisSession: toNonNegativeInt(rawSess.coinsEarnedThisSession),
      completionBonusCoins: toNonNegativeInt(rawSess.completionBonusCoins),
      flaggedSteps: sanitizeFlaggedSteps(rawSess.flaggedSteps),
      stepOutcomes: sanitizeStepOutcomes(rawSess.stepOutcomes, queueSteps.length),
      sectionTransitionBanner: sanitizeSectionTransitionBanner(rawSess.sectionTransitionBanner),
      finished: false,
      attempt: sanitizeAttempt(rawSess.attempt),
    };
  };

  for (const entry of canonicalEntries) {
    insertNormalized(entry);
  }
  for (const entry of legacyEntries) {
    insertNormalized(entry);
  }
  return out;
}

/**
 * Validates and hydrates raw learner state into a guaranteed well-formed app state.
 */
export function hydrateLearnerState(
  rawState,
  {
    defaultDesignCandidate = DEFAULT_DESIGN_CANDIDATE_SLUG,
    todayDateKey = toLocalDateKey(),
    defaultLearningTrack = DEFAULT_LEARNING_TRACK,
    defaultTrackLevel = null,
  } = {}
) {
  const resolvedDefaultDesign = getCandidateBySlug(defaultDesignCandidate).slug;

  if (!isPlainObject(rawState)) {
    const safeDefaultTrack = sanitizeLearningTrack(defaultLearningTrack);
    const safeDefaultLevel = sanitizeTrackLevel(safeDefaultTrack, defaultTrackLevel, 1);
    return createInitialAppState({
      learningTrack: safeDefaultTrack,
      trackLevel: safeDefaultLevel,
      designCandidate: resolvedDefaultDesign,
      todayDateKey,
    });
  }

  const learningTrack = sanitizeLearningTrack(rawState.learningTrack);
  const grade =
    learningTrack === 'mext-elem'
      ? clampElementaryGrade(rawState.grade ?? rawState.trackLevel)
      : getEffectiveFuriganaGradeForTrack(
          learningTrack,
          sanitizeTrackLevel(learningTrack, rawState.trackLevel, rawState.grade)
        );
  const trackLevel =
    learningTrack === 'mext-elem'
      ? String(grade)
      : sanitizeTrackLevel(learningTrack, rawState.trackLevel, rawState.grade);
  const showEnglishHintOnCard = Boolean(rawState.showEnglishHintOnCard);
  const mode = rawState.mode === 'writing' ? 'writing' : 'reading';
  const source = VALID_SOURCES.has(rawState.source) ? rawState.source : 'curriculum';
  const fallbackOrder =
    rawState.mode === 'writing'
      ? 'writing_only'
      : rawState.mode === 'reading'
        ? 'reading_only'
        : DEFAULT_CHAINED_SESSION_ORDER;
  const sessionOrder = sanitizeSessionOrder(rawState.sessionOrder, fallbackOrder);
  const splitFlipped = Boolean(rawState.splitFlipped);
  const designCandidate = sanitizeDesignCandidate(rawState.designCandidate, resolvedDefaultDesign);
  const handPreference = rawState.handPreference === 'left' ? 'left' : 'right';
  const pencilOnly = Boolean(rawState.pencilOnly);
  const includeLowerGrades = rawState.includeLowerGrades !== false;
  const companionMode = sanitizeCompanionMode(rawState.companionMode);
  const learningBank = sanitizeLearningBank(rawState.learningBank);
  const masteredIds = sanitizeMasteredIds(rawState.masteredIds, learningBank);
  const rewards = sanitizeRewardsState(rawState.rewards);
  const wardrobe = sanitizeWardrobeState(rawState.wardrobe);
  const studyHistory = sanitizeStudyHistory(rawState.studyHistory);
  const lastSessionFlagged = sanitizeLastSessionFlagged(rawState.lastSessionFlagged);
  const savedSessions = sanitizeSavedSessions(rawState.savedSessions, { includeLowerGrades });
  const dailyProgress = sanitizeDailyProgress(rawState.dailyProgress, { todayDateKey });
  const studiedSteps = sanitizeStudiedSteps(rawState.studiedSteps, {
    masteredIds,
    learningBank,
    dailyProgress,
  });

  const hasExplicitActiveView =
    rawState.activeView === 'home' ||
    rawState.activeView === 'study' ||
    rawState.activeView === 'wardrobe';
  const rawSess = isPlainObject(rawState.session) ? rawState.session : null;
  const rawLooksInProgress = Boolean(
    rawSess &&
      !rawSess.finished &&
      (toNonNegativeInt(rawSess.currentIndex, 0) > 0 ||
        toNonNegativeInt(rawSess.answeredCount, 0) > 0 ||
        toNonNegativeInt(rawSess.completedCount, 0) > 0 ||
        toNonNegativeInt(rawSess.hintedCount, 0) > 0 ||
        toNonNegativeInt(rawSess.giveUpCount, 0) > 0 ||
        toNonNegativeInt(rawSess.skipCount, 0) > 0 ||
        (isPlainObject(rawSess.attempt) &&
          ((typeof rawSess.attempt.status === 'string' && rawSess.attempt.status !== 'pending') ||
            rawSess.attempt.hintVisible ||
            rawSess.attempt.choiceHintVisible ||
            rawSess.attempt.usedHint ||
            toNonNegativeInt(rawSess.attempt.readingFailedAttempts, 0) > 0 ||
            toNonNegativeInt(rawSess.attempt.writingFailedAttempts, 0) > 0)))
  );
  const activeView = hasExplicitActiveView
    ? rawState.activeView
    : rawLooksInProgress
      ? 'study'
      : 'home';

  const baseState = {
    grade,
    learningTrack,
    trackLevel,
    showEnglishHintOnCard,
    mode,
    sessionOrder,
    splitFlipped,
    source,
    activeView,
    designCandidate,
    handPreference,
    pencilOnly,
    includeLowerGrades,
    companionMode,
    learningBank,
    masteredIds,
    studiedSteps,
    rewards,
    wardrobe,
    studyHistory,
    lastSessionFlagged,
    savedSessions,
    dailyProgress,
    session: null,
  };

  const dailyLimitReached = isDailyLimitReached(dailyProgress, todayDateKey);
  const buildFinishedCapState = (rawSess = null, { resolvedSource = source, resolvedGrade = grade } = {}) => {
    const resolvedOrder = sanitizeSessionOrder(rawSess?.sessionOrder, sessionOrder);
    const resolvedFlipped =
      rawSess?.splitFlipped !== undefined ? Boolean(rawSess.splitFlipped) : splitFlipped;
    const { setVariant, setLabelJa } = sanitizeSessionSetMeta(rawSess, {
      sessionSource: resolvedSource,
      resolvedSplitFlipped: resolvedFlipped,
    });
    return {
      ...baseState,
      activeView: 'home',
      source: resolvedSource,
      sessionOrder: resolvedOrder,
      session: {
        source: resolvedSource,
        grade: resolvedGrade,
        learningTrack,
        trackLevel,
        sessionOrder: resolvedOrder,
        splitFlipped: resolvedFlipped,
        setVariant,
        setLabelJa,
        sessionSignature: '',
        sequenceSignature: '',
        queueSteps: [],
        queueItemIds: [],
        currentIndex: 0,
        completedCount: toNonNegativeInt(rawSess?.completedCount),
        answeredCount: toNonNegativeInt(rawSess?.answeredCount),
        cleanCorrectCount: toNonNegativeInt(rawSess?.cleanCorrectCount),
        hintedCount: toNonNegativeInt(rawSess?.hintedCount),
        giveUpCount: toNonNegativeInt(rawSess?.giveUpCount),
        skipCount: toNonNegativeInt(rawSess?.skipCount),
        comboStreak: 0,
        coinsEarnedThisSession: toNonNegativeInt(rawSess?.coinsEarnedThisSession),
        completionBonusCoins: toNonNegativeInt(rawSess?.completionBonusCoins),
        flaggedSteps: sanitizeFlaggedSteps(rawSess?.flaggedSteps),
        stepOutcomes: {},
        sectionTransitionBanner: null,
        finished: true,
        attempt: sanitizeAttempt(rawSess?.attempt),
      },
    };
  };

  if (
    !isPlainObject(rawState.session) ||
    (!Array.isArray(rawState.session.queueSteps) && !Array.isArray(rawState.session.queueItemIds))
  ) {
    if (dailyLimitReached) {
      return buildFinishedCapState(isPlainObject(rawState.session) ? rawState.session : null);
    }
    return startSession(baseState, {
      grade,
      mode,
      source,
      sessionOrder,
      splitFlipped,
      todayDateKey,
      activeView,
    });
  }

  const sessionSource = VALID_SOURCES.has(rawState.session.source)
    ? rawState.session.source
    : source;
  const sessionTrack = sanitizeLearningTrack(rawState.session.learningTrack ?? learningTrack);
  const sessionGrade =
    sessionTrack === 'mext-elem'
      ? sessionSource === 'curriculum' && Number.isInteger(rawState.session.grade)
        ? clampElementaryGrade(rawState.session.grade)
        : grade
      : getEffectiveFuriganaGradeForTrack(
          sessionTrack,
          sanitizeTrackLevel(
            sessionTrack,
            rawState.session.trackLevel ?? (sessionTrack === learningTrack ? trackLevel : null),
            rawState.session.grade ?? grade
          )
        );
  const sessionLevel =
    sessionTrack === 'mext-elem'
      ? String(sessionGrade)
      : sanitizeTrackLevel(
          sessionTrack,
          rawState.session.trackLevel ?? (sessionTrack === learningTrack ? trackLevel : null),
          sessionGrade
        );
  const queueSteps = sanitizeQueueSteps(rawState.session, {
    sessionSource,
    grade: sessionGrade,
    learningTrack: sessionTrack,
    trackLevel: sessionLevel,
    fallbackMode: mode,
    includeLowerGrades,
  });

  if (queueSteps.length === 0) {
    if (dailyLimitReached) {
      return buildFinishedCapState(rawState.session, {
        resolvedSource: sessionSource,
        resolvedGrade: sessionGrade,
      });
    }
    return startSession(baseState, {
      grade,
      mode,
      source: 'curriculum',
      sessionOrder,
      splitFlipped,
      todayDateKey,
      activeView,
    });
  }

  const rawIndex = toNonNegativeInt(rawState.session.currentIndex, 0);
  const currentIndex = Math.min(rawIndex, queueSteps.length - 1);
  const rawSessionOrder = rawState.session.sessionOrder;
  const effectiveRawSessionOrder = rawSessionOrder ?? rawState.sessionOrder;
  const resolvedSessionOrder = sanitizeSessionOrder(rawSessionOrder, sessionOrder);
  const resolvedSplitFlipped =
    rawState.session.splitFlipped !== undefined
      ? Boolean(rawState.session.splitFlipped)
      : splitFlipped;
  const completedCount = toNonNegativeInt(rawState.session.completedCount);
  const answeredCount = toNonNegativeInt(rawState.session.answeredCount);
  const hintedCount = toNonNegativeInt(rawState.session.hintedCount);
  const giveUpCount = toNonNegativeInt(rawState.session.giveUpCount);
  const skipCount = toNonNegativeInt(rawState.session.skipCount);
  const flaggedSteps = sanitizeFlaggedSteps(rawState.session.flaggedSteps);
  const sanitizedAttempt = sanitizeAttempt(rawState.session.attempt);
  const finished = Boolean(rawState.session.finished);

  // Enforce daily cap strictly even if a persisted/stateless payload arrives with 4/4 and an unfinished session
  if (dailyLimitReached && !finished) {
    return buildFinishedCapState(rawState.session, {
      resolvedSource: sessionSource,
      resolvedGrade: sessionGrade,
    });
  }

  // On calendar day rollover, replace yesterday's finished session summary with a clean Day-2 Home state
  const rawDailyDateKey =
    isPlainObject(rawState.dailyProgress) && typeof rawState.dailyProgress.dateKey === 'string'
      ? rawState.dailyProgress.dateKey
      : null;
  if (rawDailyDateKey && rawDailyDateKey !== todayDateKey && finished) {
    return startSession(baseState, {
      grade,
      mode,
      source: 'curriculum',
      sessionOrder: DEFAULT_CHAINED_SESSION_ORDER,
      splitFlipped: false,
      todayDateKey,
      activeView: 'home',
    });
  }

  // If a persisted truly untouched curriculum session used a legacy non-alternating order,
  // rebuild it immediately into the alternating queue without discarding hinted/flagged work.
  if (
    !dailyLimitReached &&
    sessionSource === 'curriculum' &&
    isLegacyChainedSessionOrder(effectiveRawSessionOrder) &&
    currentIndex === 0 &&
    completedCount === 0 &&
    answeredCount === 0 &&
    hintedCount === 0 &&
    giveUpCount === 0 &&
    skipCount === 0 &&
    flaggedSteps.length === 0 &&
    !finished &&
    sanitizedAttempt.status === 'pending' &&
    !sanitizedAttempt.hintVisible &&
    !sanitizedAttempt.choiceHintVisible &&
    !sanitizedAttempt.usedHint &&
    !sanitizedAttempt.recordedInBank &&
    sanitizedAttempt.readingFailedAttempts === 0 &&
    sanitizedAttempt.writingFailedAttempts === 0
  ) {
    return startSession(baseState, {
      grade,
      mode: 'reading',
      source: 'curriculum',
      sessionOrder: DEFAULT_CHAINED_SESSION_ORDER,
      splitFlipped: resolvedSplitFlipped,
      todayDateKey,
      activeView,
    });
  }

  const activeMode = queueSteps[currentIndex]?.mode || mode;
  const { setVariant, setLabelJa } = sanitizeSessionSetMeta(rawState.session, {
    sessionSource,
    resolvedSplitFlipped,
  });

  return {
    ...baseState,
    mode: activeMode,
    source: sessionSource,
    sessionOrder: resolvedSessionOrder,
    session: {
      source: sessionSource,
      grade: sessionGrade,
      learningTrack: sessionTrack,
      trackLevel: sessionLevel,
      sessionOrder: resolvedSessionOrder,
      splitFlipped: resolvedSplitFlipped,
      setVariant,
      setLabelJa,
      sessionSignature: buildSessionSignature(queueSteps),
      sequenceSignature: buildSessionSequenceSignature(queueSteps),
      queueSteps,
      queueItemIds: queueSteps.map((s) => s.itemId),
      currentIndex,
      completedCount,
      answeredCount,
      cleanCorrectCount: toNonNegativeInt(rawState.session.cleanCorrectCount),
      hintedCount,
      giveUpCount,
      skipCount,
      comboStreak: toNonNegativeInt(rawState.session.comboStreak),
      coinsEarnedThisSession: toNonNegativeInt(rawState.session.coinsEarnedThisSession),
      completionBonusCoins: toNonNegativeInt(rawState.session.completionBonusCoins),
      flaggedSteps,
      stepOutcomes: sanitizeStepOutcomes(rawState.session.stepOutcomes, queueSteps.length),
      sectionTransitionBanner: sanitizeSectionTransitionBanner(
        rawState.session.sectionTransitionBanner
      ),
      finished,
      attempt: sanitizedAttempt,
    },
  };
}
