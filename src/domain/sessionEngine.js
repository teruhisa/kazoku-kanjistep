/**
 * Single-responsibility domain module: Practice Session State Machine.
 *
 * Coordinates:
 *  - Grade selection (MEXT Grades 1–6 only)
 *  - Chained Reading + Writing sessions (`reading_first` | `writing_first` | `interleaved`)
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
import { sanitizeCompanionMode } from './companionPresenter.js';
import {
  buildCurriculumSessionSteps,
  buildPreviousReviewSteps,
  chainReadingAndWritingSteps,
  isChainedSessionOrder,
  sanitizeSessionOrder,
} from './sessionPlanner.js';
import { awardCoins, COIN_RULES, createInitialRewardsState } from './rewardEngine.js';
import { recordDailyStudyActivity, toLocalDateKey } from './streakCalendar.js';

export function normalizeJapaneseReading(input) {
  if (typeof input !== 'string') return '';
  // Normalize whitespace, Katakana, and Romaji to Hiragana so bilingual learners get fair credit
  return romajiToHiragana(input);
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
  mode,
  sessionOrder,
  splitFlipped = false,
  designCandidate = DEFAULT_DESIGN_CANDIDATE_SLUG,
  learningBank = createEmptyLearningBank(),
  masteredIds = {},
  handPreference = 'right',
  pencilOnly = false,
  companionMode = 'none',
  rewards = createInitialRewardsState(),
  studyHistory = {},
  lastSessionFlagged = null,
} = {}) {
  const safeGrade = clampElementaryGrade(grade);

  // Default fresh app visit to chained Reading -> Writing (`reading_first`), while
  // honoring explicit `mode` calls (e.g. `{ grade: 1, mode: 'writing' }`) as single-mode.
  let resolvedOrder;
  if (sessionOrder != null) {
    resolvedOrder = sanitizeSessionOrder(sessionOrder, 'reading_first');
  } else if (mode === 'writing') {
    resolvedOrder = 'writing_only';
  } else if (mode === 'reading') {
    resolvedOrder = 'reading_only';
  } else {
    resolvedOrder = 'reading_first';
  }

  const safeMode =
    resolvedOrder === 'writing_only' || resolvedOrder === 'writing_first' ? 'writing' : 'reading';

  const base = {
    grade: safeGrade,
    mode: safeMode,
    sessionOrder: resolvedOrder,
    splitFlipped: Boolean(splitFlipped),
    source: 'curriculum', // 'curriculum' | 'reinforcement' | 'previous_review'
    designCandidate,
    handPreference: handPreference === 'left' ? 'left' : 'right',
    pencilOnly: Boolean(pencilOnly),
    companionMode: sanitizeCompanionMode(companionMode),
    learningBank,
    masteredIds, // map of `${mode}:${itemId}` -> true
    rewards,
    studyHistory,
    lastSessionFlagged,
    session: null,
  };
  return startSession(base, {
    source: 'curriculum',
    grade: safeGrade,
    mode: safeMode,
    sessionOrder: resolvedOrder,
    splitFlipped: Boolean(splitFlipped),
  });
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
    feedbackEn: '',
    recordedInBank: false,
    coinAward: null,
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

function buildSectionTransitionBanner(prevMode, nextMode, sessionOrder) {
  if (prevMode === nextMode) return null;
  if (sessionOrder !== 'reading_first' && sessionOrder !== 'writing_first') return null;
  if (prevMode === 'reading' && nextMode === 'writing') {
    return {
      fromMode: 'reading',
      toMode: 'writing',
      messageJa: '読みセクション クリア！つぎは 書きチャレンジだよ！',
      messageEn: 'Reading section complete! Now time for the Writing section!',
    };
  }
  return {
    fromMode: 'writing',
    toMode: 'reading',
    messageJa: '書きセクション クリア！つぎは 読みチャレンジだよ！',
    messageEn: 'Writing section complete! Now time for the Reading section!',
  };
}

export function startSession(
  state,
  {
    source = 'curriculum',
    grade = state.grade,
    mode,
    sessionOrder,
    splitFlipped = state.splitFlipped,
    scope = 'all',
    chainedReinforcement = false,
    nowIso = new Date().toISOString(),
  } = {}
) {
  const safeGrade = clampElementaryGrade(grade);
  const safeScope = scope === 'grade' ? 'grade' : 'all';
  const safeSplitFlipped = Boolean(splitFlipped);
  const explicitMode = mode === 'writing' ? 'writing' : mode === 'reading' ? 'reading' : null;
  const singleMode = explicitMode || (state.mode === 'writing' ? 'writing' : 'reading');

  let safeOrder;
  if (sessionOrder != null) {
    safeOrder = sanitizeSessionOrder(sessionOrder, 'reading_first');
  } else if (explicitMode) {
    safeOrder = explicitMode === 'writing' ? 'writing_only' : 'reading_only';
  } else {
    safeOrder = sanitizeSessionOrder(
      state.sessionOrder,
      singleMode === 'writing' ? 'writing_only' : 'reading_first'
    );
  }

  const preservedLastFlagged =
    source === 'previous_review'
      ? state.lastSessionFlagged || null
      : snapshotLastSessionFlagged(state, nowIso);

  let queueSteps = [];
  let effectiveSource = source;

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
        isChainedSessionOrder(safeOrder) ? safeOrder : 'reading_first'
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
  }

  if (effectiveSource === 'curriculum') {
    queueSteps = buildCurriculumSessionSteps({
      grade: safeGrade,
      sessionOrder: safeOrder,
      splitFlipped: safeSplitFlipped,
    });
  }

  const activeStepMode = queueSteps[0]?.mode || singleMode;
  const queueItemIds = queueSteps.map((step) => step.itemId);
  const effectiveSessionOrder =
    effectiveSource === 'previous_review' && !isChainedSessionOrder(safeOrder)
      ? 'reading_first'
      : safeOrder;

  return {
    ...state,
    grade: safeGrade,
    mode: activeStepMode,
    sessionOrder: safeOrder,
    splitFlipped: safeSplitFlipped,
    source: effectiveSource,
    lastSessionFlagged: preservedLastFlagged,
    session: {
      source: effectiveSource,
      sessionOrder: effectiveSessionOrder,
      splitFlipped: safeSplitFlipped,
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
} = {}) {
  const hasEnglishHint = Boolean(hintVisible);
  const hasChoiceHint = Boolean(choiceHintVisible);

  if (hasEnglishHint && hasChoiceHint) {
    return {
      feedbackJa: 'おしい！もういちど考えるか、「Give Up」でよみかたを見てみよう。',
      feedbackEn: 'Not quite! Try again, or tap Give Up to see the reading.',
    };
  }
  if (hasChoiceHint) {
    return {
      feedbackJa: 'おしい！もういちど考えるか、英語ヒントを見てみよう。',
      feedbackEn: 'Not quite! Try again, use English Hint, or tap Give Up to see the reading.',
    };
  }
  if (hasEnglishHint) {
    return {
      feedbackJa: 'おしい！もういちど考えるか、4択ヒントを見てみよう。',
      feedbackEn: 'Not quite! Try again, use 4-Choice Hint, or tap Give Up to see the reading.',
    };
  }
  return {
    feedbackJa: 'おしい！もういちど考えるか、英語ヒント・4択ヒントを見てみよう。',
    feedbackEn:
      'Not quite! Try again, use English Hint or 4-Choice Hint, or tap Give Up to see the reading.',
  };
}

const READING_INCORRECT_FEEDBACK_JA = new Set([
  buildReadingIncorrectFeedback({ hintVisible: false, choiceHintVisible: false }).feedbackJa,
  buildReadingIncorrectFeedback({ hintVisible: false, choiceHintVisible: true }).feedbackJa,
  buildReadingIncorrectFeedback({ hintVisible: true, choiceHintVisible: false }).feedbackJa,
  buildReadingIncorrectFeedback({ hintVisible: true, choiceHintVisible: true }).feedbackJa,
]);

export function isReadingIncorrectFeedback(feedbackJa) {
  return typeof feedbackJa === 'string' && READING_INCORRECT_FEEDBACK_JA.has(feedbackJa);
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
  const nextFeedback =
    step.mode === 'reading' &&
    !alreadyResolved &&
    attempt.status === 'incorrect' &&
    isReadingIncorrectFeedback(attempt.feedbackJa)
      ? buildReadingIncorrectFeedback({
          hintVisible: true,
          choiceHintVisible: attempt.choiceHintVisible,
        })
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
  const nextFeedback =
    attempt.status === 'incorrect' && isReadingIncorrectFeedback(attempt.feedbackJa)
      ? buildReadingIncorrectFeedback({
          hintVisible: attempt.hintVisible,
          choiceHintVisible: true,
        })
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

function computePositiveCoinAward({ isClean, prevComboStreak, didGraduate }) {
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
        labelJa: '復習マスター！',
        labelEn: 'Bank Mastered!',
        amount: COIN_RULES.BANK_GRADUATION_BONUS,
      });
    }
  } else {
    delta += COIN_RULES.EFFORT_CORRECT;
    breakdown.push({
      labelJa: 'がんばりコイン',
      labelEn: 'Effort Coin',
      amount: COIN_RULES.EFFORT_CORRECT,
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

  const usedAnyHint = Boolean(attempt.usedHint || attempt.choiceHintVisible);
  const isRetry = attempt.status === 'incorrect';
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
      feedbackEn = `Great job! ${displayReadingEn} — ${activeTarget.targetMeaningEn}`;
    }

    const didGraduate = wasActiveInBank && nextBank?.[bankKey]?.status === 'graduated';
    const coinCalc = computePositiveCoinAward({
      isClean,
      prevComboStreak: state.session.comboStreak || 0,
      didGraduate,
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
      rewards: nextRewards,
      studyHistory: nextHistory,
      session: {
        ...state.session,
        cleanCorrectCount,
        answeredCount: (state.session.answeredCount || 0) + 1,
        comboStreak: coinCalc.nextComboStreak,
        coinsEarnedThisSession: (state.session.coinsEarnedThisSession || 0) + coinCalc.delta,
        attempt: {
          ...attempt,
          status: 'correct',
          submittedReading: trimmedAnswer,
          feedbackJa,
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

  return {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
    studyHistory: nextHistory,
    session: {
      ...state.session,
      comboStreak: 0,
      flaggedSteps: addFlaggedStep(state.session.flaggedSteps, item.id, 'reading', 'wrong'),
      attempt: {
        ...attempt,
        status: 'incorrect',
        submittedReading: trimmedAnswer,
        recordedInBank: true,
        countedInDailyActivity: true,
        ...buildReadingIncorrectFeedback({
          hintVisible: attempt.hintVisible,
          choiceHintVisible: attempt.choiceHintVisible,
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
          feedbackEn: 'Draw in every character box before checking.',
        },
      },
    };
  }

  const isRetry = attempt.status === 'incorrect';
  const canSelfApprove = requestedSelfApprove && isRetry && allBoxesDrawn;
  const allPassed = canSelfApprove ? true : perBoxResults.every((r) => r.passed);
  const usedAnyHint = Boolean(attempt.usedHint || attempt.choiceHintVisible);

  const bankKey = makeBankKey(item.id, 'writing');
  const wasActiveInBank = state.learningBank?.[bankKey]?.status === 'active';
  let nextBank = state.learningBank;
  let nextMastered = state.masteredIds;
  let cleanCorrectCount = state.session.cleanCorrectCount;

  if (allPassed) {
    let feedbackJa;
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
      feedbackEn = `Hanamaru! You wrote "${activeTarget.targetSurface}" (${activeTarget.targetMeaningEn}) cleanly!`;
    }

    const didGraduate = wasActiveInBank && nextBank?.[bankKey]?.status === 'graduated';
    const coinCalc = computePositiveCoinAward({
      isClean,
      prevComboStreak: state.session.comboStreak || 0,
      didGraduate,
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
      rewards: nextRewards,
      studyHistory: nextHistory,
      session: {
        ...state.session,
        cleanCorrectCount,
        answeredCount: (state.session.answeredCount || 0) + 1,
        comboStreak: coinCalc.nextComboStreak,
        coinsEarnedThisSession: (state.session.coinsEarnedThisSession || 0) + coinCalc.delta,
        attempt: {
          ...attempt,
          status: 'correct',
          writingResult: {
            passed: true,
            averageScore: Math.max(avgScore, canSelfApprove ? 80 : avgScore),
            selfApproved: canSelfApprove,
            boxes: perBoxResults,
          },
          feedbackJa,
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

  const firstFailed = perBoxResults.find((r) => !r.passed) || perBoxResults[0];
  return {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
    studyHistory: nextHistory,
    session: {
      ...state.session,
      comboStreak: 0,
      flaggedSteps: addFlaggedStep(state.session.flaggedSteps, item.id, 'writing', 'wrong'),
      attempt: {
        ...attempt,
        status: 'incorrect',
        recordedInBank: true,
        countedInDailyActivity: true,
        writingResult: {
          passed: false,
          averageScore: avgScore,
          selfApproved: false,
          boxes: perBoxResults,
        },
        feedbackJa: firstFailed?.feedbackJa || 'もう少し！書きじゅんをたしかめてみよう。',
        feedbackEn:
          firstFailed?.feedbackEn || 'Keep trying! Or tap Give Up to watch the stroke-by-stroke order.',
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
    studyHistory: nextHistory,
    session: {
      ...state.session,
      giveUpCount,
      answeredCount: (state.session.answeredCount || 0) + 1,
      comboStreak: 0,
      flaggedSteps: addFlaggedStep(state.session.flaggedSteps, item.id, step.mode, 'gave_up'),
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
        feedbackEn: isWriting
          ? `Answer: "${activeTarget.targetSurface}" (${activeTarget.targetMeaningEn}). Watch the stroke-by-stroke order below — added to your Learning Bank!`
          : `Answer: "${activeTarget.targetReading}" (${activeTarget.targetMeaningEn}). Added to your Learning Bank for reinforcement!`,
      },
    },
  };
}

function finalizeCompletedSession(state, nextSession, nowIso, todayDateKey) {
  const answeredCount = nextSession.answeredCount || 0;
  let completionBonus = 0;
  let nextRewards = state.rewards;
  let nextHistory = state.studyHistory;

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

  return {
    ...state,
    rewards: nextRewards,
    studyHistory: nextHistory,
    lastSessionFlagged: nextLastFlagged,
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
    currentIndex: finished ? state.session.currentIndex : nextIndex,
    finished,
    attempt: createFreshItemAttempt(),
  };

  const stateWithBank = {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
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
