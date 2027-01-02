/**
 * Single-responsibility domain module: Practice Session State Machine.
 *
 * Coordinates:
 *  - Grade selection (MEXT Grades 1–6 only)
 *  - Chained alternating Reading + Writing sessions (`interleaved`)
 *    with non-overlapping kanji splits + optional `splitFlipped` replay toggle
 *  - Standalone single-mode quick options (`reading_only` | `writing_only`)
 *  - Practice sources (`curriculum` | `reinforcement` | `previous_review` 復習)
 *  - Positive-only coin rewards (clean recall, effort, 3x combo, bank graduation, session finish)
 *  - Daily study calendar & streak tracking
 *  - Hint Mode, Reading verification, Writing multi-box KanjiVG verification, Give-Up, and Skip
 */

import {
  clampElementaryGrade,
  getItemById,
  getReadingPromptForItem,
  getWritingTargetsForItem,
} from './curriculum.js';
import {
  DEFAULT_LEARNING_TRACK,
  getEffectiveFuriganaGradeForTrack,
  sanitizeLearningTrack,
  sanitizeTrackLevel,
} from './learningTracks.js';
import { getActiveTargetForItem } from './furiganaTokenizer.js';
import {
  createEmptyLearningBank,
  getActiveBankEntries,
  makeBankKey,
  recordLearningEvent,
} from './reinforcementEngine.js';
import { evaluateKanjiHandwriting } from './strokeMatcher.js';
import { romajiToHiragana } from './romajiConverter.js';
import { DEFAULT_DESIGN_CANDIDATE_SLUG } from '../data/designCandidates.js';
import { DEFAULT_COMPANION_MODE, sanitizeCompanionMode } from './companionPresenter.js';
import {
  buildPreviousReviewSteps,
  chainReadingAndWritingSteps,
  collectHistoricalStepKeys,
  DEFAULT_CHAINED_SESSION_ORDER,
  isChainedSessionOrder,
  sanitizeSessionOrder,
  selectFreshCurriculumPlan,
} from './sessionPlanner.js';
import {
  assertDailySessionAllowed,
  buildSessionSequenceSignature,
  buildSessionSignature,
  createEmptyDailyProgress,
  ensureDailyProgressForDate,
  formatSetLabelJa,
  recordCompletedDailySession,
  sanitizeDailyProgress,
} from './dailySessionTracker.js';
import {
  awardCoins,
  COIN_RULES,
  computeEffortCoinAmount,
  createInitialRewardsState,
} from './rewardEngine.js';
import { createInitialWardrobeState, sanitizeWardrobeState } from './mascotWardrobe.js';
import { recordDailyStudyActivity, toLocalDateKey } from './streakCalendar.js';

const HARMLESS_READING_PUNCT_RE = /[!！?？.。、,，・'"「」『』（）()\s]+/g;

export function normalizeJapaneseReading(input) {
  if (typeof input !== 'string') return '';
  // Strip harmless punctuation & whitespace, then normalize Katakana & Romaji to Hiragana
  const cleaned = input.replace(HARMLESS_READING_PUNCT_RE, '');
  return romajiToHiragana(cleaned);
}

function matchesEnglishMeaningInput(trimmedRaw, targetMeaningEn) {
  if (typeof trimmedRaw !== 'string' || typeof targetMeaningEn !== 'string') return false;
  const raw = trimmedRaw.trim();
  if (!/^[A-Za-z][A-Za-z\s-]{1,40}$/.test(raw)) return false;
  const lowered = raw.toLowerCase().replace(/\s+/g, ' ');
  const phrases = targetMeaningEn
    .toLowerCase()
    .split(/[\/,;()]+/)
    .map((p) => p.trim().replace(/^to\s+/, ''))
    .filter((p) => p.length >= 2);
  if (phrases.length === 0) return false;
  return phrases.some((phrase) => phrase === lowered || phrase.split(/\s+/).includes(lowered));
}

function simplifyForNearMiss(kana) {
  return String(kana || '').replace(/[うおいーっ]/g, '');
}

function isLongVowelOrSokuonNearMiss(normalized, acceptedReadings) {
  if (!normalized || normalized.length < 2 || !Array.isArray(acceptedReadings)) return false;
  const simpleUser = simplifyForNearMiss(normalized);
  if (simpleUser.length < 2) return false;
  return acceptedReadings.some((reading) => {
    const normRef = normalizeJapaneseReading(reading);
    return normRef !== normalized && simplifyForNearMiss(normRef) === simpleUser;
  });
}

function deterministicShuffle(list, seedStr) {
  const arr = [...list];
  let seed = 0;
  for (let i = 0; i < seedStr.length; i += 1) {
    seed = (seed * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  for (let i = arr.length - 1; i > 0; i -= 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export function buildReadingChoices(item) {
  const prompt = getReadingPromptForItem(item);
  if (!prompt) return [];
  const unique = Array.from(new Set([prompt.expectedReading, ...prompt.distractors]));
  return deterministicShuffle(unique, `${item.id}:${prompt.expectedReading}`);
}

export function createInitialAppState({
  grade = 1,
  learningTrack = DEFAULT_LEARNING_TRACK,
  trackLevel = null,
  showEnglishHintOnCard = false,
  mode,
  sessionOrder,
  splitFlipped = false,
  designCandidate = DEFAULT_DESIGN_CANDIDATE_SLUG,
  learningBank = createEmptyLearningBank(),
  masteredIds = {},
  studiedSteps = {},
  handPreference = 'right',
  pencilOnly = false,
  includeLowerGrades = true,
  companionMode = DEFAULT_COMPANION_MODE,
  rewards = createInitialRewardsState(),
  wardrobe = createInitialWardrobeState(),
  studyHistory = {},
  lastSessionFlagged = null,
  savedSessions = {},
  activeView = 'home',
  dailyProgress = null,
  todayDateKey = toLocalDateKey(),
} = {}) {
  const safeTrack = sanitizeLearningTrack(learningTrack);
  const safeLevel = sanitizeTrackLevel(safeTrack, trackLevel, grade);
  const safeGrade =
    safeTrack === 'mext-elem'
      ? Number(safeLevel)
      : getEffectiveFuriganaGradeForTrack(safeTrack, safeLevel);

  // Default fresh app visit to chained alternating Reading + Writing (`interleaved`),
  // while honoring explicit `mode` calls (e.g. `{ grade: 1, mode: 'writing' }`) as single-mode.
  let resolvedOrder;
  if (sessionOrder != null) {
    resolvedOrder = sanitizeSessionOrder(sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);
  } else if (mode === 'writing') {
    resolvedOrder = 'writing_only';
  } else if (mode === 'reading') {
    resolvedOrder = 'reading_only';
  } else {
    resolvedOrder = DEFAULT_CHAINED_SESSION_ORDER;
  }

  const safeMode = resolvedOrder === 'writing_only' ? 'writing' : 'reading';
  const safeActiveView =
    activeView === 'study' || activeView === 'wardrobe' ? activeView : 'home';
  const safeDailyProgress = dailyProgress
    ? sanitizeDailyProgress(dailyProgress, { todayDateKey })
    : createEmptyDailyProgress(todayDateKey);

  const base = {
    grade: safeGrade,
    learningTrack: safeTrack,
    trackLevel: safeLevel,
    showEnglishHintOnCard: Boolean(showEnglishHintOnCard),
    mode: safeMode,
    sessionOrder: resolvedOrder,
    splitFlipped: Boolean(splitFlipped),
    source: 'curriculum', // 'curriculum' | 'reinforcement' | 'previous_review'
    activeView: safeActiveView,
    designCandidate,
    handPreference: handPreference === 'left' ? 'left' : 'right',
    pencilOnly: Boolean(pencilOnly),
    includeLowerGrades: includeLowerGrades !== false,
    companionMode: sanitizeCompanionMode(companionMode),
    learningBank,
    masteredIds, // map of `${mode}:${itemId}` -> true
    studiedSteps: studiedSteps && typeof studiedSteps === 'object' ? { ...studiedSteps } : {},
    rewards,
    wardrobe: sanitizeWardrobeState(wardrobe),
    studyHistory,
    lastSessionFlagged,
    savedSessions: savedSessions && typeof savedSessions === 'object' ? { ...savedSessions } : {},
    dailyProgress: safeDailyProgress,
    session: null,
  };
  return startSession(base, {
    source: 'curriculum',
    grade: safeGrade,
    learningTrack: safeTrack,
    trackLevel: safeLevel,
    mode: safeMode,
    sessionOrder: resolvedOrder,
    splitFlipped: Boolean(splitFlipped),
    todayDateKey,
    activeView: safeActiveView,
  });
}

/**
 * Returns `true` when the learner has genuinely started (not just initialized) an
 * unfinished session that can be resumed from the Home Screen.
 */
export function hasActiveInProgressSession(state) {
  const session = state?.session;
  if (!session || session.finished) return false;
  if (session.currentIndex > 0) return true;
  if ((session.answeredCount || 0) > 0 || (session.completedCount || 0) > 0) return true;
  if ((session.hintedCount || 0) > 0 || (session.giveUpCount || 0) > 0 || (session.skipCount || 0) > 0) {
    return true;
  }
  const attempt = session.attempt;
  if (!attempt) return false;
  return Boolean(
    (attempt.status && attempt.status !== 'pending') ||
      attempt.hintVisible ||
      attempt.choiceHintVisible ||
      attempt.usedHint ||
      (attempt.readingFailedAttempts || 0) > 0 ||
      (attempt.writingFailedAttempts || 0) > 0
  );
}

function makeCurriculumResumeKey(
  grade,
  sessionOrder,
  splitFlipped,
  learningTrack = DEFAULT_LEARNING_TRACK,
  trackLevel = null
) {
  const safeTrack = sanitizeLearningTrack(learningTrack);
  const safeOrder = sanitizeSessionOrder(sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);
  const suffix = splitFlipped ? 'B' : 'A';
  if (safeTrack === 'mext-elem') {
    return `${clampElementaryGrade(grade)}:${safeOrder}:${suffix}`;
  }
  const safeLevel = sanitizeTrackLevel(safeTrack, trackLevel, grade);
  return `${safeTrack}:${safeLevel}:${safeOrder}:${suffix}`;
}

function createFreshItemAttempt() {
  return {
    hintVisible: false,
    usedHint: false,
    choiceHintVisible: false,
    gaveUp: false,
    skipped: false,
    status: 'pending', // 'pending' | 'correct' | 'incorrect' | 'gave_up'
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

function addFlaggedStep(flaggedSteps, itemId, mode, reason) {
  const list = Array.isArray(flaggedSteps) ? flaggedSteps : [];
  const idx = list.findIndex((entry) => entry.itemId === itemId && entry.mode === mode);
  if (idx === -1) {
    return [...list, { itemId, mode, reasons: [reason] }];
  }
  const existing = list[idx];
  if (existing.reasons.includes(reason)) {
    return list;
  }
  const next = [...list];
  next[idx] = { ...existing, reasons: [...existing.reasons, reason] };
  return next;
}

function snapshotLastSessionFlagged(prevState, nowIso = new Date().toISOString()) {
  const prevSession = prevState?.session;
  if (!prevSession || !Array.isArray(prevSession.flaggedSteps)) {
    return prevState?.lastSessionFlagged || null;
  }
  // If starting a new session after flagging items in a previous curriculum/reinforcement session,
  // preserve those flagged steps for the 復習 session.
  if (prevSession.flaggedSteps.length > 0 && prevSession.source !== 'previous_review') {
    return {
      grade: prevState.grade,
      source: prevSession.source,
      completedAt: nowIso,
      steps: prevSession.flaggedSteps.map((s) => ({
        itemId: s.itemId,
        mode: s.mode,
        reasons: [...s.reasons],
      })),
    };
  }
  return prevState.lastSessionFlagged || null;
}

function buildSectionTransitionBanner(_prevMode, _nextMode, _sessionOrder) {
  // Chained sessions always alternate R/W/R/W, so there is no mid-session section boundary.
  return null;
}

export function startSession(
  state,
  {
    source = 'curriculum',
    grade = state.grade,
    learningTrack = state.learningTrack,
    trackLevel = null,
    mode,
    sessionOrder,
    splitFlipped = state.splitFlipped,
    scope = 'all',
    chainedReinforcement = false,
    preserveProgress = false,
    refreshForSameDay = false,
    preferredSplitFlipped = null,
    excludeSignatures = [],
    excludeSequenceSignatures = [],
    enforceDailyLimit = false,
    activeView = null,
    shuffle = false,
    shuffleSeed = '',
    focusItemId = null,
    nowIso = new Date().toISOString(),
    todayDateKey = toLocalDateKey(nowIso),
  } = {}
) {
  const safeTrack = sanitizeLearningTrack(learningTrack);
  const fallbackLevel =
    safeTrack === 'mext-elem'
      ? String(clampElementaryGrade(grade))
      : state.learningTrack === safeTrack
        ? state.trackLevel
        : null;
  const safeLevel = sanitizeTrackLevel(safeTrack, trackLevel ?? fallbackLevel, grade);
  const safeGrade =
    safeTrack === 'mext-elem'
      ? Number(safeLevel)
      : getEffectiveFuriganaGradeForTrack(safeTrack, safeLevel);
  const safeScope = scope === 'grade' ? 'grade' : 'all';
  const safeSplitFlipped = Boolean(splitFlipped);
  const explicitMode = mode === 'writing' ? 'writing' : mode === 'reading' ? 'reading' : null;
  const singleMode = explicitMode || (state.mode === 'writing' ? 'writing' : 'reading');
  const nextDailyProgress = ensureDailyProgressForDate(state.dailyProgress, todayDateKey);
  if (enforceDailyLimit) {
    assertDailySessionAllowed(nextDailyProgress, { todayDateKey });
  }
  const nextActiveView =
    activeView === 'home' || activeView === 'study' || activeView === 'wardrobe'
      ? activeView
      : state.activeView === 'home' || state.activeView === 'study' || state.activeView === 'wardrobe'
        ? state.activeView
        : 'study';

  let safeOrder;
  if (sessionOrder != null) {
    safeOrder = sanitizeSessionOrder(sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);
  } else if (explicitMode) {
    safeOrder = explicitMode === 'writing' ? 'writing_only' : 'reading_only';
  } else {
    safeOrder = sanitizeSessionOrder(
      state.sessionOrder,
      singleMode === 'writing' ? 'writing_only' : DEFAULT_CHAINED_SESSION_ORDER
    );
  }

  const preservedLastFlagged =
    source === 'previous_review'
      ? state.lastSessionFlagged || null
      : snapshotLastSessionFlagged(state, nowIso);

  let nextSavedSessions =
    state.savedSessions && typeof state.savedSessions === 'object'
      ? { ...state.savedSessions }
      : {};
  const prevSession = state.session;
  if (
    preserveProgress &&
    prevSession &&
    prevSession.source === 'curriculum' &&
    hasActiveInProgressSession({ session: prevSession })
  ) {
    const prevTrack = sanitizeLearningTrack(prevSession.learningTrack ?? state.learningTrack);
    const prevLevel = sanitizeTrackLevel(prevTrack, prevSession.trackLevel ?? state.trackLevel, state.grade);
    const prevKey = makeCurriculumResumeKey(
      state.grade,
      prevSession.sessionOrder || state.sessionOrder,
      prevSession.splitFlipped ?? state.splitFlipped,
      prevTrack,
      prevLevel
    );
    const altPrevKey = makeCurriculumResumeKey(
      state.grade,
      prevSession.sessionOrder || state.sessionOrder,
      !(prevSession.splitFlipped ?? state.splitFlipped),
      prevTrack,
      prevLevel
    );
    delete nextSavedSessions[altPrevKey];
    nextSavedSessions[prevKey] = {
      ...prevSession,
      attempt: prevSession.attempt ? { ...prevSession.attempt } : createFreshItemAttempt(),
    };
  }

  const targetResumeKey = makeCurriculumResumeKey(safeGrade, safeOrder, safeSplitFlipped, safeTrack, safeLevel);
  const altTargetResumeKey = makeCurriculumResumeKey(safeGrade, safeOrder, !safeSplitFlipped, safeTrack, safeLevel);
  const matchedResumeKey =
    nextSavedSessions[targetResumeKey] &&
    !nextSavedSessions[targetResumeKey].finished &&
    Array.isArray(nextSavedSessions[targetResumeKey].queueSteps) &&
    nextSavedSessions[targetResumeKey].queueSteps.length > 0
      ? targetResumeKey
      : nextSavedSessions[altTargetResumeKey] &&
          !nextSavedSessions[altTargetResumeKey].finished &&
          Array.isArray(nextSavedSessions[altTargetResumeKey].queueSteps) &&
          nextSavedSessions[altTargetResumeKey].queueSteps.length > 0
        ? altTargetResumeKey
        : null;
  if (
    preserveProgress &&
    source === 'curriculum' &&
    !shuffle &&
    !refreshForSameDay &&
    matchedResumeKey
  ) {
    const restored = nextSavedSessions[matchedResumeKey];
    delete nextSavedSessions[matchedResumeKey];
    const clampedIdx = Math.min(
      Math.max(0, restored.currentIndex || 0),
      restored.queueSteps.length - 1
    );
    const restoredMode = restored.queueSteps[clampedIdx]?.mode || singleMode;
    const restoredSplitFlipped =
      restored.splitFlipped !== undefined ? Boolean(restored.splitFlipped) : safeSplitFlipped;
    return {
      ...state,
      grade: safeGrade,
      learningTrack: safeTrack,
      trackLevel: safeLevel,
      mode: restoredMode,
      sessionOrder: safeOrder,
      splitFlipped: restoredSplitFlipped,
      source: 'curriculum',
      activeView: nextActiveView,
      dailyProgress: nextDailyProgress,
      lastSessionFlagged: preservedLastFlagged,
      savedSessions: nextSavedSessions,
      session: {
        ...restored,
        currentIndex: clampedIdx,
      },
    };
  }

  if (!preserveProgress && source === 'curriculum') {
    delete nextSavedSessions[targetResumeKey];
    delete nextSavedSessions[altTargetResumeKey];
  }

  let queueSteps = [];
  let effectiveSource = source;
  let effectiveSplitFlipped = safeSplitFlipped;
  let setVariant = null;
  let setLabelJa = null;

  if (source === 'previous_review') {
    const flaggedSteps = state.lastSessionFlagged?.steps || [];
    queueSteps = buildPreviousReviewSteps(flaggedSteps, safeOrder);
    if (queueSteps.length === 0) {
      effectiveSource = 'curriculum';
    }
  } else if (source === 'reinforcement') {
    if (chainedReinforcement) {
      const readEntries =
        safeScope === 'grade'
          ? getActiveBankEntries(state.learningBank, { grade: safeGrade, mode: 'reading' })
          : getActiveBankEntries(state.learningBank, { mode: 'reading' });
      const writeEntries =
        safeScope === 'grade'
          ? getActiveBankEntries(state.learningBank, { grade: safeGrade, mode: 'writing' })
          : getActiveBankEntries(state.learningBank, { mode: 'writing' });
      const prioritize = (entries) => [
        ...entries.filter((e) => e.grade === safeGrade),
        ...entries.filter((e) => e.grade !== safeGrade),
      ];
      const rSteps = prioritize(readEntries).map((e) => ({ itemId: e.itemId, mode: 'reading' }));
      const wSteps = prioritize(writeEntries).map((e) => ({ itemId: e.itemId, mode: 'writing' }));
      queueSteps = chainReadingAndWritingSteps(
        rSteps,
        wSteps,
        DEFAULT_CHAINED_SESSION_ORDER
      );
      if (queueSteps.length === 0) {
        effectiveSource = 'curriculum';
      }
    } else if (safeScope === 'grade') {
      const gradeEntries = getActiveBankEntries(state.learningBank, {
        grade: safeGrade,
        mode: singleMode,
      });
      if (gradeEntries.length > 0) {
        queueSteps = gradeEntries.map((e) => ({ itemId: e.itemId, mode: singleMode }));
      } else {
        effectiveSource = 'curriculum';
      }
    } else {
      const allEntries = getActiveBankEntries(state.learningBank, { mode: singleMode });
      if (allEntries.length > 0) {
        const currentGradeEntries = allEntries.filter((e) => e.grade === safeGrade);
        const otherGradeEntries = allEntries.filter((e) => e.grade !== safeGrade);
        queueSteps = [...currentGradeEntries, ...otherGradeEntries].map((e) => ({
          itemId: e.itemId,
          mode: singleMode,
        }));
      } else {
        effectiveSource = 'curriculum';
      }
    }

    if (effectiveSource === 'reinforcement' && typeof focusItemId === 'string' && focusItemId) {
      const matchIdx = queueSteps.findIndex(
        (s) => s.itemId === focusItemId && (!explicitMode || s.mode === explicitMode)
      );
      if (matchIdx > 0) {
        const [focused] = queueSteps.splice(matchIdx, 1);
        queueSteps.unshift(focused);
      } else if (matchIdx === -1 && getItemById(focusItemId)) {
        queueSteps.unshift({ itemId: focusItemId, mode: singleMode });
      }
    }
  }

  if (effectiveSource === 'curriculum') {
    const shouldRefresh = Boolean(
      refreshForSameDay || (nextDailyProgress.completedSignatures.length > 0 && !preserveProgress)
    );
    const plan = selectFreshCurriculumPlan({
      grade: safeGrade,
      learningTrack: safeTrack,
      trackLevel: safeLevel,
      sessionOrder: safeOrder,
      splitFlipped: safeSplitFlipped,
      includeLowerGrades: state.includeLowerGrades !== false,
      preferredSplitFlipped,
      dailyProgress: nextDailyProgress,
      historicalStepKeys: collectHistoricalStepKeys(state),
      learningBank: state.learningBank,
      excludeSignatures,
      excludeSequenceSignatures,
      todayDateKey,
      forceRefresh: shouldRefresh,
      shuffle: Boolean(shuffle),
      shuffleSeed: shuffleSeed || nowIso,
    });
    queueSteps = plan.queueSteps;
    effectiveSplitFlipped = Boolean(plan.splitFlipped);
    setVariant = plan.variant;
    setLabelJa = plan.setLabelJa || formatSetLabelJa(plan.variant);
  }

  const activeStepMode = queueSteps[0]?.mode || singleMode;
  const queueItemIds = queueSteps.map((step) => step.itemId);
  const effectiveSessionOrder =
    effectiveSource === 'previous_review' && !isChainedSessionOrder(safeOrder)
      ? DEFAULT_CHAINED_SESSION_ORDER
      : safeOrder;

  return {
    ...state,
    grade: safeGrade,
    learningTrack: safeTrack,
    trackLevel: safeLevel,
    mode: activeStepMode,
    sessionOrder: effectiveSessionOrder,
    splitFlipped: effectiveSplitFlipped,
    source: effectiveSource,
    activeView: nextActiveView,
    dailyProgress: nextDailyProgress,
    lastSessionFlagged: preservedLastFlagged,
    savedSessions: nextSavedSessions,
    session: {
      source: effectiveSource,
      grade: safeGrade,
      learningTrack: safeTrack,
      trackLevel: safeLevel,
      sessionOrder: effectiveSessionOrder,
      splitFlipped: effectiveSplitFlipped,
      setVariant,
      setLabelJa,
      sessionSignature: buildSessionSignature(queueSteps),
      sequenceSignature: buildSessionSequenceSignature(queueSteps),
      queueSteps,
      queueItemIds,
      currentIndex: 0,
      completedCount: 0,
      answeredCount: 0,
      cleanCorrectCount: 0,
      hintedCount: 0,
      giveUpCount: 0,
      skipCount: 0,
      comboStreak: 0,
      coinsEarnedThisSession: 0,
      completionBonusCoins: 0,
      flaggedSteps: [],
      stepOutcomes: {},
      sectionTransitionBanner: null,
      finished: queueSteps.length === 0,
      attempt: createFreshItemAttempt(),
    },
  };
}

export function getCurrentSessionStep(state) {
  if (!state?.session || state.session.finished) return null;
  const idx = state.session.currentIndex;
  if (Array.isArray(state.session.queueSteps) && state.session.queueSteps[idx]) {
    return state.session.queueSteps[idx];
  }
  const itemId = state.session.queueItemIds?.[idx];
  if (!itemId) return null;
  return { itemId, mode: state.mode === 'writing' ? 'writing' : 'reading' };
}

export function getCurrentSessionItem(state) {
  const step = getCurrentSessionStep(state);
  return step ? getItemById(step.itemId) : null;
}

export function isAttemptResolved(attempt) {
  return attempt?.status === 'correct' || attempt?.status === 'gave_up';
}

function syncMasteredIdsForBankEntry(masteredIds, bank, mode, itemId, isCleanCorrect = false) {
  const key = `${mode}:${itemId}`;
  const entry = bank?.[key];
  const current = masteredIds || {};

  if (entry?.status === 'active') {
    if (!Object.prototype.hasOwnProperty.call(current, key)) {
      return current;
    }
    const next = { ...current };
    delete next[key];
    return next;
  }

  if (isCleanCorrect) {
    return current[key] === true ? current : { ...current, [key]: true };
  }

  return current;
}

function markStepStudied(studiedSteps, mode, itemId) {
  const safeMode = mode === 'writing' ? 'writing' : 'reading';
  const key = `${safeMode}:${itemId}`;
  if (studiedSteps && studiedSteps[key] === true) return studiedSteps;
  return { ...(studiedSteps || {}), [key]: true };
}

function logFirstHintForAttempt(state, item, stepMode, nowIso) {
  const attempt = state.session.attempt;
  const alreadyHinted = Boolean(attempt.usedHint || attempt.choiceHintVisible);
  const alreadyResolved = isAttemptResolved(attempt);

  if (alreadyHinted || alreadyResolved) {
    return {
      learningBank: state.learningBank,
      masteredIds: state.masteredIds,
      hintedCount: state.session.hintedCount,
      recordedInBank: attempt.recordedInBank,
      flaggedSteps: state.session.flaggedSteps || [],
      didLogHint: false,
    };
  }

  const nextBank = recordLearningEvent(state.learningBank, {
    itemId: item.id,
    mode: stepMode,
    grade: item.grade,
    outcome: 'hint_used',
    nowIso,
  });

  return {
    learningBank: nextBank,
    masteredIds: syncMasteredIdsForBankEntry(
      state.masteredIds,
      nextBank,
      stepMode,
      item.id,
      false
    ),
    hintedCount: state.session.hintedCount + 1,
    recordedInBank: true,
    flaggedSteps: addFlaggedStep(state.session.flaggedSteps, item.id, stepMode, 'hint_used'),
    didLogHint: true,
  };
}

export function buildReadingIncorrectFeedback({
  hintVisible = false,
  choiceHintVisible = false,
  nearMiss = false,
} = {}) {
  const hasEnglishHint = Boolean(hintVisible);
  const hasChoiceHint = Boolean(choiceHintVisible);
  const nearPrefixJa = nearMiss ? 'すごくおしい！のばす音（う・お）や小さい「っ」をたしかめてみよう。' : '';
  const nearPrefixEn = nearMiss ? 'So close! Check for a long vowel (u/o) or small っ. ' : '';

  if (hasEnglishHint && hasChoiceHint) {
    return {
      feedbackJa: nearMiss
        ? `${nearPrefixJa}もういちど考えるか、「こたえをみる」でよみかたを見てみよう。`
        : 'おしい！もういちど考えるか、「こたえをみる」でよみかたを見てみよう。',
      feedbackEn: `${nearPrefixEn}Not quite! Try again, or tap Give Up to see the reading.`,
    };
  }
  if (hasChoiceHint) {
    return {
      feedbackJa: nearMiss
        ? `${nearPrefixJa}もういちど考えるか、英語ヒントを見てみよう。`
        : 'おしい！もういちど考えるか、英語ヒントを見てみよう。',
      feedbackEn: `${nearPrefixEn}Not quite! Try again, use English Hint, or tap Give Up to see the reading.`,
    };
  }
  if (hasEnglishHint) {
    return {
      feedbackJa: nearMiss
        ? `${nearPrefixJa}もういちど考えるか、4択ヒントを見てみよう。`
        : 'おしい！もういちど考えるか、4択ヒントを見てみよう。',
      feedbackEn: `${nearPrefixEn}Not quite! Try again, use 4-Choice Hint, or tap Give Up to see the reading.`,
    };
  }
  return {
    feedbackJa: nearMiss
      ? `${nearPrefixJa}もういちど考えるか、英語ヒント・4択ヒントを見てみよう。`
      : 'おしい！もういちど考えるか、英語ヒント・4択ヒントを見てみよう。',
    feedbackEn:
      `${nearPrefixEn}Not quite! Try again, use English Hint or 4-Choice Hint, or tap Give Up to see the reading.`,
  };
}

export function buildReadingIncorrectFeedbackAnnotated({
  hintVisible = false,
  choiceHintVisible = false,
  nearMiss = false,
} = {}) {
  const hasEnglishHint = Boolean(hintVisible);
  const hasChoiceHint = Boolean(choiceHintVisible);
  const nearPrefix = nearMiss
    ? 'すごくおしい！のばす{音|おと}（う・お）や{小|ちい}さい「っ」をたしかめてみよう。'
    : 'おしい！';

  if (hasEnglishHint && hasChoiceHint) {
    return `${nearPrefix}もういちど{考|かんが}えるか、「こたえをみる」でよみかたを{見|み}てみよう。`;
  }
  if (hasChoiceHint) {
    return `${nearPrefix}もういちど{考|かんが}えるか、{英語|えいご}ヒントを{見|み}てみよう。`;
  }
  if (hasEnglishHint) {
    return `${nearPrefix}もういちど{考|かんが}えるか、4つのヒントを{見|み}てみよう。`;
  }
  return `${nearPrefix}もういちど{考|かんが}えるか、{英語|えいご}ヒント・4つのヒントを{見|み}てみよう。`;
}

const READING_INCORRECT_FEEDBACK_JA = new Set([
  buildReadingIncorrectFeedback({ hintVisible: false, choiceHintVisible: false, nearMiss: false }).feedbackJa,
  buildReadingIncorrectFeedback({ hintVisible: false, choiceHintVisible: true, nearMiss: false }).feedbackJa,
  buildReadingIncorrectFeedback({ hintVisible: true, choiceHintVisible: false, nearMiss: false }).feedbackJa,
  buildReadingIncorrectFeedback({ hintVisible: true, choiceHintVisible: true, nearMiss: false }).feedbackJa,
  buildReadingIncorrectFeedback({ hintVisible: false, choiceHintVisible: false, nearMiss: true }).feedbackJa,
  buildReadingIncorrectFeedback({ hintVisible: false, choiceHintVisible: true, nearMiss: true }).feedbackJa,
  buildReadingIncorrectFeedback({ hintVisible: true, choiceHintVisible: false, nearMiss: true }).feedbackJa,
  buildReadingIncorrectFeedback({ hintVisible: true, choiceHintVisible: true, nearMiss: true }).feedbackJa,
  // Legacy strings preserved so previously persisted states auto-normalize cleanly
  'おしい！もういちど考えるか、「Give Up」でよみかたを見てみよう。',
  'すごくおしい！のばす音（う・お）や小さい「っ」をたしかめてみよう。もういちど考えるか、「Give Up」でよみかたを見てみよう。',
]);

export function isReadingIncorrectFeedback(feedbackJa) {
  return typeof feedbackJa === 'string' && READING_INCORRECT_FEEDBACK_JA.has(feedbackJa);
}

export function isReadingNearMissFeedback(feedbackJa) {
  return typeof feedbackJa === 'string' && feedbackJa.startsWith('すごくおしい！');
}

/**
 * Activates English Hint Mode for the current item and logs `hint_used` to the Learning Bank
 * at most once per unresolved attempt so the item is queued for later reinforcement & 復習.
 */
export function activateHint(state, nowIso = new Date().toISOString()) {
  const step = getCurrentSessionStep(state);
  const item = step ? getItemById(step.itemId) : null;
  if (!item) return state;

  const attempt = state.session.attempt;
  if (attempt.hintVisible) return state;

  const alreadyResolved = isAttemptResolved(attempt);
  const hintLog = logFirstHintForAttempt(state, item, step.mode, nowIso);
  const nearMiss = isReadingNearMissFeedback(attempt.feedbackJa);
  const nextFeedback =
    step.mode === 'reading' &&
    !alreadyResolved &&
    attempt.status === 'incorrect' &&
    isReadingIncorrectFeedback(attempt.feedbackJa)
      ? {
          ...buildReadingIncorrectFeedback({
            hintVisible: true,
            choiceHintVisible: attempt.choiceHintVisible,
            nearMiss,
          }),
          feedbackJaAnnotated: buildReadingIncorrectFeedbackAnnotated({
            hintVisible: true,
            choiceHintVisible: attempt.choiceHintVisible,
            nearMiss,
          }),
        }
      : null;

  return {
    ...state,
    learningBank: hintLog.learningBank,
    masteredIds: hintLog.masteredIds,
    session: {
      ...state.session,
      hintedCount: hintLog.hintedCount,
      flaggedSteps: hintLog.flaggedSteps,
      comboStreak: alreadyResolved ? state.session.comboStreak || 0 : 0,
      attempt: {
        ...attempt,
        hintVisible: true,
        usedHint: attempt.usedHint || !alreadyResolved,
        recordedInBank: hintLog.recordedInBank,
        ...(nextFeedback || {}),
      },
    },
  };
}

/**
 * Activates 4-Choice Hint Mode for Reading items and logs `hint_used` to the Learning Bank
 * at most once per unresolved attempt. Remains independent from English Hint Mode (`activateHint`).
 */
export function activateChoiceHint(state, nowIso = new Date().toISOString()) {
  const step = getCurrentSessionStep(state);
  const item = step ? getItemById(step.itemId) : null;
  if (!item || step.mode !== 'reading') return state;

  const attempt = state.session.attempt;
  if (attempt.choiceHintVisible || isAttemptResolved(attempt)) {
    return state;
  }

  const hintLog = logFirstHintForAttempt(state, item, 'reading', nowIso);
  const nearMiss = isReadingNearMissFeedback(attempt.feedbackJa);
  const nextFeedback =
    attempt.status === 'incorrect' && isReadingIncorrectFeedback(attempt.feedbackJa)
      ? {
          ...buildReadingIncorrectFeedback({
            hintVisible: attempt.hintVisible,
            choiceHintVisible: true,
            nearMiss,
          }),
          feedbackJaAnnotated: buildReadingIncorrectFeedbackAnnotated({
            hintVisible: attempt.hintVisible,
            choiceHintVisible: true,
            nearMiss,
          }),
        }
      : null;

  return {
    ...state,
    learningBank: hintLog.learningBank,
    masteredIds: hintLog.masteredIds,
    session: {
      ...state.session,
      hintedCount: hintLog.hintedCount,
      flaggedSteps: hintLog.flaggedSteps,
      comboStreak: 0,
      attempt: {
        ...attempt,
        choiceHintVisible: true,
        recordedInBank: hintLog.recordedInBank,
        ...(nextFeedback || {}),
      },
    },
  };
}

function computePositiveCoinAward({
  isClean,
  prevComboStreak,
  didGraduate,
  mode = 'reading',
  failedAttempts = 0,
}) {
  const breakdown = [];
  let delta = 0;
  let nextComboStreak = 0;

  if (isClean) {
    delta += COIN_RULES.CLEAN_CORRECT;
    breakdown.push({
      labelJa: 'はなまるせいかい',
      labelEn: 'Clean Correct',
      amount: COIN_RULES.CLEAN_CORRECT,
    });
    nextComboStreak = (prevComboStreak || 0) + 1;
    if (nextComboStreak > 0 && nextComboStreak % COIN_RULES.COMBO_EVERY === 0) {
      delta += COIN_RULES.COMBO_BONUS;
      breakdown.push({
        labelJa: `${nextComboStreak}れんぞくコンボ！`,
        labelEn: `${nextComboStreak}-in-a-row Combo!`,
        amount: COIN_RULES.COMBO_BONUS,
      });
    }
    if (didGraduate) {
      delta += COIN_RULES.BANK_GRADUATION_BONUS;
      breakdown.push({
        labelJa: 'れんしゅうマスター！',
        labelEn: 'Bank Mastered!',
        amount: COIN_RULES.BANK_GRADUATION_BONUS,
      });
    }
  } else {
    const safeFailedAttempts =
      Number.isInteger(failedAttempts) && failedAttempts > 0 ? failedAttempts : 0;
    const effortCoins = computeEffortCoinAmount({ mode, failedAttempts: safeFailedAttempts });
    const hasExtraReadingErrors = mode === 'reading' && effortCoins < COIN_RULES.EFFORT_CORRECT;
    delta += effortCoins;
    breakdown.push({
      labelJa: hasExtraReadingErrors
        ? `がんばり（${safeFailedAttempts}かいまちがい）`
        : 'がんばり',
      labelEn: hasExtraReadingErrors
        ? `Effort (${safeFailedAttempts} errors)`
        : 'Effort',
      amount: effortCoins,
    });
    nextComboStreak = 0;
  }

  return { delta, breakdown, nextComboStreak };
}

export function submitReadingAnswer(
  state,
  rawAnswer,
  nowIso = new Date().toISOString(),
  todayDateKey = toLocalDateKey(nowIso)
) {
  const step = getCurrentSessionStep(state);
  const item = step ? getItemById(step.itemId) : null;
  if (!item || step.mode !== 'reading') return state;

  const attempt = state.session.attempt;
  if (isAttemptResolved(attempt)) return state;

  const trimmedAnswer = typeof rawAnswer === 'string' ? rawAnswer.trim() : '';
  if (trimmedAnswer.length === 0) {
    return {
      ...state,
      session: {
        ...state.session,
        attempt: {
          ...attempt,
          feedbackJa: 'よみかたを入力してからチェックしよう！',
          feedbackJaAnnotated: 'よみかたを{入力|にゅうりょく}してからチェックしよう！',
          feedbackEn: 'Type the reading before checking.',
        },
      },
    };
  }

  const prompt = getReadingPromptForItem(item);
  const activeTarget = getActiveTargetForItem(item, 'reading');
  const normalized = normalizeJapaneseReading(trimmedAnswer);
  const acceptedReadings =
    Array.isArray(prompt.acceptedReadings) && prompt.acceptedReadings.length > 0
      ? prompt.acceptedReadings
      : [prompt.expectedReading];
  const matchedReading =
    normalized.length > 0
      ? acceptedReadings.find((reading) => normalizeJapaneseReading(reading) === normalized) || null
      : null;
  const isCorrect = Boolean(matchedReading);

  if (!isCorrect && matchesEnglishMeaningInput(trimmedAnswer, activeTarget.targetMeaningEn)) {
    return {
      ...state,
      session: {
        ...state.session,
        attempt: {
          ...attempt,
          feedbackJa: `「${trimmedAnswer}」は えいごの いみだよ！にほんごの よみかた（ひらがな・ローマ字）を いれてみよう。`,
          feedbackJaAnnotated: `「${trimmedAnswer}」は {英語|えいご}の いみだよ！にほんごの よみかた（ひらがな・ローマ{字|じ}）を いれてみよう。`,
          feedbackEn: `"${trimmedAnswer}" is the English meaning! Type how it sounds in Japanese (hiragana or romaji).`,
        },
      },
    };
  }

  const usedAnyHint = Boolean(attempt.usedHint || attempt.choiceHintVisible);
  const priorReadingFails =
    Number.isInteger(attempt.readingFailedAttempts) && attempt.readingFailedAttempts > 0
      ? attempt.readingFailedAttempts
      : 0;
  const isRetry = attempt.status === 'incorrect' || priorReadingFails > 0;
  const bankKey = makeBankKey(item.id, 'reading');
  const wasActiveInBank = state.learningBank?.[bankKey]?.status === 'active';
  let nextBank = state.learningBank;
  let nextMastered = state.masteredIds;
  let cleanCorrectCount = state.session.cleanCorrectCount;

  if (isCorrect) {
    const isAlternateReading = matchedReading !== prompt.expectedReading;
    const displayReadingJa = isAlternateReading
      ? `${matchedReading}（${prompt.expectedReading}）`
      : prompt.expectedReading;
    const displayReadingEn = isAlternateReading
      ? `"${matchedReading}" (also "${prompt.expectedReading}")`
      : `"${prompt.expectedReading}"`;

    let feedbackJa;
    let feedbackJaAnnotated;
    let feedbackEn;
    let recordedInBank = attempt.recordedInBank;
    const isClean = !usedAnyHint && !isRetry;

    if (usedAnyHint) {
      nextBank = recordLearningEvent(nextBank, {
        itemId: item.id,
        mode: 'reading',
        grade: item.grade,
        outcome: 'correct_with_hint',
        nowIso,
      });
      nextMastered = syncMasteredIdsForBankEntry(nextMastered, nextBank, 'reading', item.id, false);
      feedbackJa = `せいかい！「${displayReadingJa}」（ヒントを使ったので復習バンクに記録しました）`;
      feedbackJaAnnotated = `せいかい！「${displayReadingJa}」（ヒントを{使|つか}ったので れんしゅうリストに いれたよ）`;
      feedbackEn = `Correct! ${displayReadingEn} (Saved to Learning Bank because Hint Mode was used.)`;
      recordedInBank = true;
    } else if (isRetry) {
      nextBank = recordLearningEvent(nextBank, {
        itemId: item.id,
        mode: 'reading',
        grade: item.grade,
        outcome: 'correct_after_retry',
        nowIso,
      });
      nextMastered = syncMasteredIdsForBankEntry(nextMastered, nextBank, 'reading', item.id, false);
      feedbackJa = `せいかい！「${displayReadingJa}」まちがえた問題なので、復習バンクに残しました。`;
      feedbackJaAnnotated = `せいかい！「${displayReadingJa}」もういちど れんしゅうできるように リストに のこしたよ！`;
      feedbackEn = `Correct! ${displayReadingEn} — ${activeTarget.targetMeaningEn}. Since it took a retry, it stays in your Learning Bank for a clean recall later.`;
      recordedInBank = true;
    } else {
      nextBank = recordLearningEvent(nextBank, {
        itemId: item.id,
        mode: 'reading',
        grade: item.grade,
        outcome: 'clean_correct',
        nowIso,
      });
      nextMastered = syncMasteredIdsForBankEntry(nextMastered, nextBank, 'reading', item.id, true);
      cleanCorrectCount += 1;
      feedbackJa = `はなまる！せいかい！「${displayReadingJa}」`;
      feedbackJaAnnotated = `はなまる！せいかい！「${displayReadingJa}」`;
      feedbackEn = `Great job! ${displayReadingEn} — ${activeTarget.targetMeaningEn}`;
    }

    const didGraduate = wasActiveInBank && nextBank?.[bankKey]?.status === 'graduated';
    const coinCalc = computePositiveCoinAward({
      isClean,
      prevComboStreak: state.session.comboStreak || 0,
      didGraduate,
      mode: 'reading',
      failedAttempts: priorReadingFails,
    });
    const nextRewards = awardCoins(state.rewards, {
      delta: coinCalc.delta,
      reason: isClean ? 'reading_clean_correct' : 'reading_effort_correct',
      breakdown: coinCalc.breakdown,
      nowIso,
    });
    const nextHistory = recordDailyStudyActivity(state.studyHistory, {
      dateKey: todayDateKey,
      mode: 'reading',
      itemsDelta: attempt.countedInDailyActivity ? 0 : 1,
      coinsDelta: coinCalc.delta,
    });

    return {
      ...state,
      learningBank: nextBank,
      masteredIds: nextMastered,
      studiedSteps: markStepStudied(state.studiedSteps, 'reading', item.id),
      rewards: nextRewards,
      studyHistory: nextHistory,
      session: {
        ...state.session,
        cleanCorrectCount,
        answeredCount: (state.session.answeredCount || 0) + 1,
        comboStreak: coinCalc.nextComboStreak,
        coinsEarnedThisSession: (state.session.coinsEarnedThisSession || 0) + coinCalc.delta,
        stepOutcomes: {
          ...(state.session.stepOutcomes || {}),
          [String(state.session.currentIndex)]: isClean ? 'clean' : 'effort',
        },
        attempt: {
          ...attempt,
          status: 'correct',
          submittedReading: trimmedAnswer,
          feedbackJa,
          feedbackJaAnnotated,
          feedbackEn,
          recordedInBank,
          readingFailedAttempts: priorReadingFails,
          coinAward: {
            delta: coinCalc.delta,
            breakdown: coinCalc.breakdown,
          },
          countedInDailyActivity: true,
        },
      },
    };
  }

  nextBank = recordLearningEvent(nextBank, {
    itemId: item.id,
    mode: 'reading',
    grade: item.grade,
    outcome: 'wrong',
    nowIso,
  });
  nextMastered = syncMasteredIdsForBankEntry(nextMastered, nextBank, 'reading', item.id, false);
  const nextHistory = recordDailyStudyActivity(state.studyHistory, {
    dateKey: todayDateKey,
    mode: 'reading',
    itemsDelta: attempt.countedInDailyActivity ? 0 : 1,
    coinsDelta: 0,
  });
  const nearMiss = isLongVowelOrSokuonNearMiss(normalized, acceptedReadings);

  return {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
    studiedSteps: markStepStudied(state.studiedSteps, 'reading', item.id),
    studyHistory: nextHistory,
    session: {
      ...state.session,
      comboStreak: 0,
      flaggedSteps: addFlaggedStep(state.session.flaggedSteps, item.id, 'reading', 'wrong'),
      stepOutcomes: {
        ...(state.session.stepOutcomes || {}),
        [String(state.session.currentIndex)]: 'wrong',
      },
      attempt: {
        ...attempt,
        status: 'incorrect',
        submittedReading: trimmedAnswer,
        recordedInBank: true,
        readingFailedAttempts: priorReadingFails + 1,
        countedInDailyActivity: true,
        ...buildReadingIncorrectFeedback({
          hintVisible: attempt.hintVisible,
          choiceHintVisible: attempt.choiceHintVisible,
          nearMiss,
        }),
        feedbackJaAnnotated: buildReadingIncorrectFeedbackAnnotated({
          hintVisible: attempt.hintVisible,
          choiceHintVisible: attempt.choiceHintVisible,
          nearMiss,
        }),
      },
    },
  };
}

function toSafeScoreInt(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
}

/**
 * Evaluates free-form writing strokes submitted across all character boxes for the active item.
 */
export function submitWritingAttempt(
  state,
  options = {},
  nowIso = new Date().toISOString(),
  todayDateKey = toLocalDateKey(nowIso)
) {
  const step = getCurrentSessionStep(state);
  const item = step ? getItemById(step.itemId) : null;
  if (!item || step.mode !== 'writing') return state;

  const attempt = state.session.attempt;
  if (isAttemptResolved(attempt)) return state;

  const safeOptions = options && typeof options === 'object' ? options : {};
  const safeBoxStrokes = Array.isArray(safeOptions.boxStrokes) ? safeOptions.boxStrokes : [];
  const requestedSelfApprove = Boolean(safeOptions.selfApproved);

  const targets = getWritingTargetsForItem(item);
  const activeTarget = getActiveTargetForItem(item, 'writing');
  const perBoxResults = targets.map((target, idx) => {
    const strokes = Array.isArray(safeBoxStrokes[idx]) ? safeBoxStrokes[idx] : [];
    const evalResult = evaluateKanjiHandwriting(strokes, target.strokes);
    return {
      ...evalResult,
      score: toSafeScoreInt(evalResult?.score),
    };
  });

  const avgScore =
    perBoxResults.length > 0
      ? toSafeScoreInt(perBoxResults.reduce((sum, r) => sum + r.score, 0) / perBoxResults.length)
      : 0;
  const allBoxesDrawn = perBoxResults.length > 0 && perBoxResults.every((r) => r.userStrokeCount > 0);

  if (!allBoxesDrawn) {
    return {
      ...state,
      session: {
        ...state.session,
        attempt: {
          ...attempt,
          feedbackJa: 'すべてのマスに書いてからチェックしよう！',
          feedbackJaAnnotated: 'すべてのマスに{書|か}いてからチェックしよう！',
          feedbackEn: 'Draw in every character box before checking.',
        },
      },
    };
  }

  const priorWritingFails =
    Number.isInteger(attempt.writingFailedAttempts) && attempt.writingFailedAttempts > 0
      ? attempt.writingFailedAttempts
      : 0;
  const isRetry = attempt.status === 'incorrect' || priorWritingFails > 0;
  // KID-03: Self-check removed; consolidate to single Check button.
  const canSelfApprove = false;
  const allPassed = perBoxResults.every((r) => r.passed);
  const usedAnyHint = Boolean(attempt.usedHint || attempt.choiceHintVisible);

  const bankKey = makeBankKey(item.id, 'writing');
  const wasActiveInBank = state.learningBank?.[bankKey]?.status === 'active';
  let nextBank = state.learningBank;
  let nextMastered = state.masteredIds;
  let cleanCorrectCount = state.session.cleanCorrectCount;

  if (allPassed) {
    let feedbackJa;
    let feedbackJaAnnotated;
    let feedbackEn;
    let recordedInBank = attempt.recordedInBank;
    const isClean = !usedAnyHint && !isRetry;

    if (usedAnyHint) {
      nextBank = recordLearningEvent(nextBank, {
        itemId: item.id,
        mode: 'writing',
        grade: item.grade,
        outcome: 'correct_with_hint',
        nowIso,
      });
      nextMastered = syncMasteredIdsForBankEntry(nextMastered, nextBank, 'writing', item.id, false);
      feedbackJa = `よく書けました！「${activeTarget.targetSurface}」（ヒントを使ったので復習バンクに記録しました）`;
      feedbackJaAnnotated = `よく {書|か}けました！「${activeTarget.targetSurface}」（ヒントを {使|つか}ったので れんしゅうリストに いれたよ）`;
      feedbackEn = `Well written! "${activeTarget.targetSurface}" (${activeTarget.targetMeaningEn}) — saved to Learning Bank since Hint Mode was used.`;
      recordedInBank = true;
    } else if (isRetry) {
      nextBank = recordLearningEvent(nextBank, {
        itemId: item.id,
        mode: 'writing',
        grade: item.grade,
        outcome: 'correct_after_retry',
        nowIso,
      });
      nextMastered = syncMasteredIdsForBankEntry(nextMastered, nextBank, 'writing', item.id, false);
      feedbackJa = `せいかい！「${activeTarget.targetSurface}」まちがえた問題なので、復習バンクに残しました。`;
      feedbackJaAnnotated = `せいかい！「${activeTarget.targetSurface}」もういちど れんしゅうできるように リストに のこしたよ！`;
      feedbackEn = `Correct! "${activeTarget.targetSurface}" (${activeTarget.targetMeaningEn}) — since it took a retry, it stays in your Learning Bank for a clean recall later.`;
      recordedInBank = true;
    } else {
      nextBank = recordLearningEvent(nextBank, {
        itemId: item.id,
        mode: 'writing',
        grade: item.grade,
        outcome: 'clean_correct',
        nowIso,
      });
      nextMastered = syncMasteredIdsForBankEntry(nextMastered, nextBank, 'writing', item.id, true);
      cleanCorrectCount += 1;
      feedbackJa = `はなまる！「${activeTarget.targetSurface}」をきれいに書けました！`;
      feedbackJaAnnotated = `はなまる！「${activeTarget.targetSurface}」を きれいに {書|か}けました！`;
      feedbackEn = `Hanamaru! You wrote "${activeTarget.targetSurface}" (${activeTarget.targetMeaningEn}) cleanly!`;
    }

    const didGraduate = wasActiveInBank && nextBank?.[bankKey]?.status === 'graduated';
    const coinCalc = computePositiveCoinAward({
      isClean,
      prevComboStreak: state.session.comboStreak || 0,
      didGraduate,
      mode: 'writing',
      failedAttempts: priorWritingFails,
    });
    const nextRewards = awardCoins(state.rewards, {
      delta: coinCalc.delta,
      reason: isClean ? 'writing_clean_correct' : 'writing_effort_correct',
      breakdown: coinCalc.breakdown,
      nowIso,
    });
    const nextHistory = recordDailyStudyActivity(state.studyHistory, {
      dateKey: todayDateKey,
      mode: 'writing',
      itemsDelta: attempt.countedInDailyActivity ? 0 : 1,
      coinsDelta: coinCalc.delta,
    });

    return {
      ...state,
      learningBank: nextBank,
      masteredIds: nextMastered,
      studiedSteps: markStepStudied(state.studiedSteps, 'writing', item.id),
      rewards: nextRewards,
      studyHistory: nextHistory,
      session: {
        ...state.session,
        cleanCorrectCount,
        answeredCount: (state.session.answeredCount || 0) + 1,
        comboStreak: coinCalc.nextComboStreak,
        coinsEarnedThisSession: (state.session.coinsEarnedThisSession || 0) + coinCalc.delta,
        stepOutcomes: {
          ...(state.session.stepOutcomes || {}),
          [String(state.session.currentIndex)]: isClean ? 'clean' : 'effort',
        },
        attempt: {
          ...attempt,
          status: 'correct',
          showStrokeOrderDemo: false,
          writingResult: {
            passed: true,
            averageScore: avgScore,
            selfApproved: canSelfApprove,
            boxes: perBoxResults,
          },
          feedbackJa,
          feedbackJaAnnotated,
          feedbackEn,
          recordedInBank,
          coinAward: {
            delta: coinCalc.delta,
            breakdown: coinCalc.breakdown,
          },
          countedInDailyActivity: true,
        },
      },
    };
  }

  nextBank = recordLearningEvent(nextBank, {
    itemId: item.id,
    mode: 'writing',
    grade: item.grade,
    outcome: 'wrong',
    nowIso,
  });
  nextMastered = syncMasteredIdsForBankEntry(nextMastered, nextBank, 'writing', item.id, false);
  const nextHistory = recordDailyStudyActivity(state.studyHistory, {
    dateKey: todayDateKey,
    mode: 'writing',
    itemsDelta: attempt.countedInDailyActivity ? 0 : 1,
    coinsDelta: 0,
  });

  const nextWritingFails = priorWritingFails + 1;
  const failedBoxes = perBoxResults
    .map((r, idx) => ({ idx: idx + 1, ...r }))
    .filter((r) => !r.passed);
  const summaryJa = failedBoxes
    .map((b) =>
      b.userStrokeCount !== b.expectedStrokeCount
        ? `${b.idx}ばんめ（${b.userStrokeCount}/${b.expectedStrokeCount}かく）`
        : `${b.idx}ばんめ（かたち）`
    )
    .join('・');
  const summaryEn = failedBoxes
    .map((b) =>
      b.userStrokeCount !== b.expectedStrokeCount
        ? `Box ${b.idx} (${b.userStrokeCount}/${b.expectedStrokeCount} strokes)`
        : `Box ${b.idx} (shape)`
    )
    .join(' & ');

  const teacherUnlocked = nextWritingFails >= 2;
  const feedbackJa = teacherUnlocked
    ? `おしい！${summaryJa} を かきじゅんと おてほん（うすい赤）と見くらべて もういちど書いてみよう！`
    : `おしい！${summaryJa} の かきじゅんを 見ながら もう1回チャレンジしよう！（あと1回で おてほん重ねも出るよ）`;
  const feedbackJaAnnotated = teacherUnlocked
    ? `おしい！${summaryJa} を かきじゅんと おてほん（うすい{赤|あか}）と {見|み}くらべて もういちど {書|か}いてみよう！`
    : `おしい！${summaryJa} の かきじゅんを {見|み}ながら もう1{回|かい}チャレンジしよう！（あと1{回|かい}で おてほん{重|かさ}ねも {出|で}るよ）`;
  const feedbackEn = teacherUnlocked
    ? `${summaryEn} need adjustment — watch the stroke order and faded Teacher Guide behind the grid!`
    : `${summaryEn} need another try — watch the stroke order beside the grid! (1 more try unlocks the faded Teacher Guide.)`;

  return {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
    studiedSteps: markStepStudied(state.studiedSteps, 'writing', item.id),
    studyHistory: nextHistory,
    session: {
      ...state.session,
      comboStreak: 0,
      flaggedSteps: addFlaggedStep(state.session.flaggedSteps, item.id, 'writing', 'wrong'),
      stepOutcomes: {
        ...(state.session.stepOutcomes || {}),
        [String(state.session.currentIndex)]: 'wrong',
      },
      attempt: {
        ...attempt,
        status: 'incorrect',
        showStrokeOrderDemo: true,
        recordedInBank: true,
        countedInDailyActivity: true,
        writingFailedAttempts: nextWritingFails,
        writingResult: {
          passed: false,
          averageScore: avgScore,
          selfApproved: false,
          boxes: perBoxResults,
        },
        feedbackJa,
        feedbackJaAnnotated,
        feedbackEn,
      },
    },
  };
}

/**
 * Handles Give Up:
 *  - Reading mode: reveals correct reading & English meaning, adds item to Learning Bank & 復習 list.
 *  - Writing mode: reveals kanji AND triggers stroke-by-stroke animation, adds item to Learning Bank & 復習 list.
 */
export function giveUpCurrentItem(
  state,
  nowIso = new Date().toISOString(),
  todayDateKey = toLocalDateKey(nowIso)
) {
  const step = getCurrentSessionStep(state);
  const item = step ? getItemById(step.itemId) : null;
  if (!item) return state;

  const attempt = state.session.attempt;
  if (isAttemptResolved(attempt)) return state;

  const nextBank = recordLearningEvent(state.learningBank, {
    itemId: item.id,
    mode: step.mode,
    grade: item.grade,
    outcome: 'gave_up',
    nowIso,
  });
  const nextMastered = syncMasteredIdsForBankEntry(
    state.masteredIds,
    nextBank,
    step.mode,
    item.id,
    false
  );
  const giveUpCount = state.session.giveUpCount + 1;
  const activeTarget = getActiveTargetForItem(item, step.mode);
  const isWriting = step.mode === 'writing';

  const nextHistory = recordDailyStudyActivity(state.studyHistory, {
    dateKey: todayDateKey,
    mode: step.mode,
    itemsDelta: attempt.countedInDailyActivity ? 0 : 1,
    coinsDelta: 0,
  });

  return {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
    studiedSteps: markStepStudied(state.studiedSteps, step.mode, item.id),
    studyHistory: nextHistory,
    session: {
      ...state.session,
      giveUpCount,
      answeredCount: (state.session.answeredCount || 0) + 1,
      comboStreak: 0,
      flaggedSteps: addFlaggedStep(state.session.flaggedSteps, item.id, step.mode, 'gave_up'),
      stepOutcomes: {
        ...(state.session.stepOutcomes || {}),
        [String(state.session.currentIndex)]: 'gave_up',
      },
      attempt: {
        ...attempt,
        gaveUp: true,
        hintVisible: true,
        status: 'gave_up',
        submittedReading: null,
        writingResult: null,
        showStrokeOrderDemo: isWriting,
        recordedInBank: true,
        countedInDailyActivity: true,
        feedbackJa: isWriting
          ? `こたえは「${activeTarget.targetSurface}」！書きじゅんアニメを見て、あとで復習バンクでもう一度チャレンジしよう。`
          : `こたえは「${activeTarget.targetReading}」（${activeTarget.targetSurface}）。復習バンクに追加しました！`,
        feedbackJaAnnotated: isWriting
          ? `こたえは「${activeTarget.targetSurface}」！かきじゅんを {見|み}て、うすい{赤|あか}の おてほんを なぞって れんしゅうしてみよう！`
          : `こたえは「${activeTarget.targetReading}」（${activeTarget.targetSurface}）。れんしゅうリストに いれたよ！`,
        feedbackEn: isWriting
          ? `Answer: "${activeTarget.targetSurface}" (${activeTarget.targetMeaningEn}). Watch the stroke order and try tracing in the boxes above!`
          : `Answer: "${activeTarget.targetReading}" (${activeTarget.targetMeaningEn}). Added to your Practice List!`,
      },
    },
  };
}

function finalizeCompletedSession(state, nextSession, nowIso, todayDateKey) {
  const answeredCount = nextSession.answeredCount || 0;
  let completionBonus = 0;
  let nextRewards = state.rewards;
  let nextHistory = state.studyHistory;

  let nextDailyProgress = ensureDailyProgressForDate(state.dailyProgress, todayDateKey);

  if (answeredCount > 0) {
    const isFullChained =
      isChainedSessionOrder(nextSession.sessionOrder) &&
      nextSession.source === 'curriculum' &&
      nextSession.queueSteps.length >= 6;
    completionBonus = isFullChained
      ? COIN_RULES.CHAINED_SESSION_BONUS
      : COIN_RULES.SHORT_SESSION_BONUS;

    nextRewards = awardCoins(state.rewards, {
      delta: completionBonus,
      reason: 'session_completed',
      breakdown: [
        {
          labelJa: isFullChained ? 'セッションかんりょうボーナス！' : 'クリアボーナス！',
          labelEn: isFullChained ? 'Chained Session Bonus!' : 'Session Finish Bonus!',
          amount: completionBonus,
        },
      ],
      nowIso,
    });

    nextHistory = recordDailyStudyActivity(state.studyHistory, {
      dateKey: todayDateKey,
      completedSession: true,
      coinsDelta: completionBonus,
    });

    if (nextSession.source === 'curriculum') {
      nextDailyProgress = recordCompletedDailySession(nextDailyProgress, {
        queueSteps: nextSession.queueSteps,
        sessionSummary: {
          source: nextSession.source,
          grade: nextSession.grade ?? state.grade,
          learningTrack: nextSession.learningTrack ?? state.learningTrack,
          trackLevel: nextSession.trackLevel ?? state.trackLevel,
          setVariant: nextSession.setVariant,
          setLabelJa: nextSession.setLabelJa,
          answeredCount: nextSession.answeredCount || 0,
          cleanCorrectCount: nextSession.cleanCorrectCount || 0,
          hintedCount: nextSession.hintedCount || 0,
          giveUpCount: nextSession.giveUpCount || 0,
          skipCount: nextSession.skipCount || 0,
          stepOutcomes: nextSession.stepOutcomes || {},
        },
        nowIso,
        todayDateKey,
      });
    }
  }

  // Snapshot flagged steps from this finished session into `lastSessionFlagged` for 復習!
  // If 0 words were flagged, clear `lastSessionFlagged` so the kid gets a clean slate.
  const nextLastFlagged =
    Array.isArray(nextSession.flaggedSteps) && nextSession.flaggedSteps.length > 0
      ? {
          grade: state.grade,
          source: nextSession.source,
          completedAt: nowIso,
          steps: nextSession.flaggedSteps.map((s) => ({
            itemId: s.itemId,
            mode: s.mode,
            reasons: [...s.reasons],
          })),
        }
      : null;

  const nextSavedSessions =
    state.savedSessions && typeof state.savedSessions === 'object'
      ? { ...state.savedSessions }
      : {};
  if (nextSession.source === 'curriculum') {
    const finishedTrack = sanitizeLearningTrack(nextSession.learningTrack ?? state.learningTrack);
    const finishedLevel = sanitizeTrackLevel(
      finishedTrack,
      nextSession.trackLevel ?? state.trackLevel,
      nextSession.grade ?? state.grade
    );
    const finishedOrder = nextSession.sessionOrder || state.sessionOrder;
    const finishedFlipped = nextSession.splitFlipped ?? state.splitFlipped;
    const finishedKey = makeCurriculumResumeKey(
      state.grade,
      finishedOrder,
      finishedFlipped,
      finishedTrack,
      finishedLevel
    );
    const altFinishedKey = makeCurriculumResumeKey(
      state.grade,
      finishedOrder,
      !finishedFlipped,
      finishedTrack,
      finishedLevel
    );
    delete nextSavedSessions[finishedKey];
    delete nextSavedSessions[altFinishedKey];
  }

  return {
    ...state,
    rewards: nextRewards,
    studyHistory: nextHistory,
    dailyProgress: nextDailyProgress,
    lastSessionFlagged: nextLastFlagged,
    savedSessions: nextSavedSessions,
    session: {
      ...nextSession,
      finished: true,
      sectionTransitionBanner: null,
      completionBonusCoins: completionBonus,
      coinsEarnedThisSession: (nextSession.coinsEarnedThisSession || 0) + completionBonus,
    },
  };
}

/**
 * Handles Skip: records `skipped` in the Learning Bank & 復習 list and immediately advances.
 */
export function skipCurrentItem(
  state,
  nowIso = new Date().toISOString(),
  todayDateKey = toLocalDateKey(nowIso)
) {
  const step = getCurrentSessionStep(state);
  const item = step ? getItemById(step.itemId) : null;
  if (!item) return state;
  if (isAttemptResolved(state.session.attempt)) return state;

  const nextBank = recordLearningEvent(state.learningBank, {
    itemId: item.id,
    mode: step.mode,
    grade: item.grade,
    outcome: 'skipped',
    nowIso,
  });
  const nextMastered = syncMasteredIdsForBankEntry(
    state.masteredIds,
    nextBank,
    step.mode,
    item.id,
    false
  );

  const steps = Array.isArray(state.session.queueSteps)
    ? state.session.queueSteps
    : state.session.queueItemIds.map((id) => ({ itemId: id, mode: state.mode }));
  const nextIndex = state.session.currentIndex + 1;
  const finished = nextIndex >= steps.length;
  const nextFlaggedSteps = addFlaggedStep(state.session.flaggedSteps, item.id, step.mode, 'skipped');

  const baseNextSession = {
    ...state.session,
    skipCount: state.session.skipCount + 1,
    completedCount: state.session.completedCount + 1,
    comboStreak: 0,
    flaggedSteps: nextFlaggedSteps,
    stepOutcomes: {
      ...(state.session.stepOutcomes || {}),
      [String(state.session.currentIndex)]: 'skipped',
    },
    currentIndex: finished ? state.session.currentIndex : nextIndex,
    finished,
    attempt: createFreshItemAttempt(),
  };

  const stateWithBank = {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
    studiedSteps: markStepStudied(state.studiedSteps, step.mode, item.id),
  };

  if (finished) {
    return finalizeCompletedSession(stateWithBank, baseNextSession, nowIso, todayDateKey);
  }

  const nextStep = steps[nextIndex];
  return {
    ...stateWithBank,
    mode: nextStep.mode,
    session: {
      ...baseNextSession,
      sectionTransitionBanner: buildSectionTransitionBanner(
        step.mode,
        nextStep.mode,
        state.session.sessionOrder
      ),
    },
  };
}

export function advanceToNextItem(
  state,
  nowIso = new Date().toISOString(),
  todayDateKey = toLocalDateKey(nowIso)
) {
  if (!state?.session || state.session.finished) return state;
  const steps = Array.isArray(state.session.queueSteps)
    ? state.session.queueSteps
    : state.session.queueItemIds.map((id) => ({ itemId: id, mode: state.mode }));
  const prevStep = steps[state.session.currentIndex];
  const nextIndex = state.session.currentIndex + 1;
  const finished = nextIndex >= steps.length;

  const baseNextSession = {
    ...state.session,
    completedCount: state.session.completedCount + 1,
    currentIndex: finished ? state.session.currentIndex : nextIndex,
    finished,
    attempt: createFreshItemAttempt(),
  };

  if (finished) {
    return finalizeCompletedSession(state, baseNextSession, nowIso, todayDateKey);
  }

  const nextStep = steps[nextIndex];
  return {
    ...state,
    mode: nextStep.mode,
    session: {
      ...baseNextSession,
      sectionTransitionBanner: buildSectionTransitionBanner(
        prevStep?.mode,
        nextStep.mode,
        state.session.sessionOrder
      ),
    },
  };
}
