/**
 * Single-responsibility domain module: Practice Session State Machine.
 *
 * Coordinates:
 *  - Grade selection (MEXT Grades 1–6 only)
 *  - Mode switching (`reading` | `writing`)
 *  - Practice source (`curriculum` | `reinforcement`)
 *  - Hint Mode activation (English sentence + word meaning, automatically logging to Learning Bank)
 *  - Reading answer verification (supports choice tap and typed hiragana/katakana/romaji)
 *  - Writing multi-box free-form verification (against KanjiVG stroke data + optional self-override)
 *  - Give-Up handling (reveals reading OR triggers stroke-by-stroke animation + logs to Learning Bank)
 *  - Skip handling (logs to Learning Bank and advances)
 */

import {
  clampElementaryGrade,
  getItemById,
  getItemsForGrade,
  getReadingPromptForItem,
  getWritingTargetsForItem,
} from './curriculum.js';
import { getActiveTargetForItem } from './furiganaTokenizer.js';
import {
  createEmptyLearningBank,
  getActiveBankEntries,
  recordLearningEvent,
} from './reinforcementEngine.js';
import { evaluateKanjiHandwriting } from './strokeMatcher.js';
import { romajiToHiragana } from './romajiConverter.js';
import { DEFAULT_DESIGN_CANDIDATE_SLUG } from '../data/designCandidates.js';
import { sanitizeCompanionMode } from './companionPresenter.js';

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
  mode = 'reading',
  designCandidate = DEFAULT_DESIGN_CANDIDATE_SLUG,
  learningBank = createEmptyLearningBank(),
  masteredIds = {},
  handPreference = 'right',
  pencilOnly = false,
  companionMode = 'none',
} = {}) {
  const safeGrade = clampElementaryGrade(grade);
  const safeMode = mode === 'writing' ? 'writing' : 'reading';
  const base = {
    grade: safeGrade,
    mode: safeMode,
    source: 'curriculum', // 'curriculum' | 'reinforcement'
    designCandidate,
    handPreference: handPreference === 'left' ? 'left' : 'right',
    pencilOnly: Boolean(pencilOnly),
    companionMode: sanitizeCompanionMode(companionMode),
    learningBank,
    masteredIds, // map of `${mode}:${itemId}` -> true
    session: null,
  };
  return startSession(base, { source: 'curriculum' });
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
  };
}

export function startSession(
  state,
  { source = 'curriculum', grade = state.grade, mode = state.mode, scope = 'all' } = {}
) {
  const safeGrade = clampElementaryGrade(grade);
  const safeMode = mode === 'writing' ? 'writing' : 'reading';
  const safeScope = scope === 'grade' ? 'grade' : 'all';

  let queueItemIds = [];
  let effectiveSource = source;

  if (source === 'reinforcement') {
    if (safeScope === 'grade') {
      const gradeEntries = getActiveBankEntries(state.learningBank, {
        grade: safeGrade,
        mode: safeMode,
      });
      if (gradeEntries.length > 0) {
        queueItemIds = gradeEntries.map((e) => e.itemId);
      } else {
        effectiveSource = 'curriculum';
      }
    } else {
      const allEntries = getActiveBankEntries(state.learningBank, { mode: safeMode });
      if (allEntries.length > 0) {
        const currentGradeEntries = allEntries.filter((e) => e.grade === safeGrade);
        const otherGradeEntries = allEntries.filter((e) => e.grade !== safeGrade);
        queueItemIds = [...currentGradeEntries, ...otherGradeEntries].map((e) => e.itemId);
      } else {
        effectiveSource = 'curriculum';
      }
    }
  }

  if (effectiveSource === 'curriculum') {
    queueItemIds = getItemsForGrade(safeGrade).map((item) => item.id);
  }

  return {
    ...state,
    grade: safeGrade,
    mode: safeMode,
    source: effectiveSource,
    session: {
      source: effectiveSource,
      queueItemIds,
      currentIndex: 0,
      completedCount: 0,
      cleanCorrectCount: 0,
      hintedCount: 0,
      giveUpCount: 0,
      skipCount: 0,
      finished: queueItemIds.length === 0,
      attempt: createFreshItemAttempt(),
    },
  };
}

export function getCurrentSessionItem(state) {
  if (!state?.session || state.session.finished) return null;
  const itemId = state.session.queueItemIds[state.session.currentIndex];
  return getItemById(itemId);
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

function logFirstHintForAttempt(state, item, nowIso) {
  const attempt = state.session.attempt;
  const alreadyHinted = Boolean(attempt.usedHint || attempt.choiceHintVisible);
  const alreadyResolved = isAttemptResolved(attempt);

  if (alreadyHinted || alreadyResolved) {
    return {
      learningBank: state.learningBank,
      masteredIds: state.masteredIds,
      hintedCount: state.session.hintedCount,
      recordedInBank: attempt.recordedInBank,
      didLogHint: false,
    };
  }

  const nextBank = recordLearningEvent(state.learningBank, {
    itemId: item.id,
    mode: state.mode,
    grade: item.grade,
    outcome: 'hint_used',
    nowIso,
  });

  return {
    learningBank: nextBank,
    masteredIds: syncMasteredIdsForBankEntry(
      state.masteredIds,
      nextBank,
      state.mode,
      item.id,
      false
    ),
    hintedCount: state.session.hintedCount + 1,
    recordedInBank: true,
    didLogHint: true,
  };
}

/**
 * Activates English Hint Mode for the current item and logs `hint_used` to the Learning Bank
 * at most once per unresolved attempt so the item is queued for later reinforcement learning.
 * If the item is already resolved (`correct` or `gave_up`), reveals the translation without penalty.
 */
export function activateHint(state, nowIso = new Date().toISOString()) {
  const item = getCurrentSessionItem(state);
  if (!item) return state;

  const attempt = state.session.attempt;
  if (attempt.hintVisible) return state;

  const alreadyResolved = isAttemptResolved(attempt);
  const hintLog = logFirstHintForAttempt(state, item, nowIso);

  return {
    ...state,
    learningBank: hintLog.learningBank,
    masteredIds: hintLog.masteredIds,
    session: {
      ...state.session,
      hintedCount: hintLog.hintedCount,
      attempt: {
        ...attempt,
        hintVisible: true,
        usedHint: attempt.usedHint || !alreadyResolved,
        recordedInBank: hintLog.recordedInBank,
      },
    },
  };
}

/**
 * Activates 4-Choice Hint Mode for Reading items and logs `hint_used` to the Learning Bank
 * at most once per unresolved attempt. Remains independent from English Hint Mode (`activateHint`).
 */
export function activateChoiceHint(state, nowIso = new Date().toISOString()) {
  const item = getCurrentSessionItem(state);
  if (!item || state.mode !== 'reading') return state;

  const attempt = state.session.attempt;
  if (attempt.choiceHintVisible || isAttemptResolved(attempt)) {
    return state;
  }

  const hintLog = logFirstHintForAttempt(state, item, nowIso);

  return {
    ...state,
    learningBank: hintLog.learningBank,
    masteredIds: hintLog.masteredIds,
    session: {
      ...state.session,
      hintedCount: hintLog.hintedCount,
      attempt: {
        ...attempt,
        choiceHintVisible: true,
        recordedInBank: hintLog.recordedInBank,
      },
    },
  };
}

export function submitReadingAnswer(state, rawAnswer, nowIso = new Date().toISOString()) {
  const item = getCurrentSessionItem(state);
  if (!item || state.mode !== 'reading') return state;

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

    return {
      ...state,
      learningBank: nextBank,
      masteredIds: nextMastered,
      session: {
        ...state.session,
        cleanCorrectCount,
        attempt: {
          ...attempt,
          status: 'correct',
          submittedReading: trimmedAnswer,
          feedbackJa,
          feedbackEn,
          recordedInBank,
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

  return {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
    session: {
      ...state.session,
      attempt: {
        ...attempt,
        status: 'incorrect',
        submittedReading: trimmedAnswer,
        recordedInBank: true,
        feedbackJa: 'おしい！もういちど考えるか、英語ヒント・4択ヒントを見てみよう。',
        feedbackEn: 'Not quite! Try again, use English Hint or 4-Choice Hint, or tap Give Up to see the reading.',
      },
    },
  };
}

function toSafeScoreInt(value) {
  return Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0;
}

/**
 * Evaluates free-form writing strokes submitted across all character boxes for the active item.
 * `boxStrokes` is an array matching `getWritingTargetsForItem(item)` where each element is
 * an array of strokes (`Array<Array<{x, y}>>`) in [0..100] coordinates.
 */
export function submitWritingAttempt(
  state,
  options = {},
  nowIso = new Date().toISOString()
) {
  const item = getCurrentSessionItem(state);
  if (!item || state.mode !== 'writing') return state;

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

  let nextBank = state.learningBank;
  let nextMastered = state.masteredIds;
  let cleanCorrectCount = state.session.cleanCorrectCount;

  if (allPassed) {
    let feedbackJa;
    let feedbackEn;
    let recordedInBank = attempt.recordedInBank;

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

    return {
      ...state,
      learningBank: nextBank,
      masteredIds: nextMastered,
      session: {
        ...state.session,
        cleanCorrectCount,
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

  const firstFailed = perBoxResults.find((r) => !r.passed) || perBoxResults[0];
  return {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
    session: {
      ...state.session,
      attempt: {
        ...attempt,
        status: 'incorrect',
        recordedInBank: true,
        writingResult: {
          passed: false,
          averageScore: avgScore,
          selfApproved: false,
          boxes: perBoxResults,
        },
        feedbackJa: firstFailed?.feedbackJa || 'もう少し！書きじゅんをたしかめてみよう。',
        feedbackEn: firstFailed?.feedbackEn || 'Keep trying! Or tap Give Up to watch the stroke-by-stroke order.',
      },
    },
  };
}

/**
 * Handles Give Up:
 *  - Reading mode: reveals correct reading & English meaning, adds item to Learning Bank.
 *  - Writing mode: reveals kanji AND triggers on-screen stroke-by-stroke animation, adds item to Learning Bank.
 */
export function giveUpCurrentItem(state, nowIso = new Date().toISOString()) {
  const item = getCurrentSessionItem(state);
  if (!item) return state;

  const attempt = state.session.attempt;
  if (isAttemptResolved(attempt)) return state;

  const nextBank = recordLearningEvent(state.learningBank, {
    itemId: item.id,
    mode: state.mode,
    grade: item.grade,
    outcome: 'gave_up',
    nowIso,
  });
  const nextMastered = syncMasteredIdsForBankEntry(
    state.masteredIds,
    nextBank,
    state.mode,
    item.id,
    false
  );
  const giveUpCount = state.session.giveUpCount + 1;

  const activeTarget = getActiveTargetForItem(item, state.mode);
  const isWriting = state.mode === 'writing';

  return {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
    session: {
      ...state.session,
      giveUpCount,
      attempt: {
        ...attempt,
        gaveUp: true,
        hintVisible: true,
        status: 'gave_up',
        submittedReading: null,
        writingResult: null,
        showStrokeOrderDemo: isWriting,
        recordedInBank: true,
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

/**
 * Handles Skip: records `skipped` in the Learning Bank and immediately advances to next item.
 */
export function skipCurrentItem(state, nowIso = new Date().toISOString()) {
  const item = getCurrentSessionItem(state);
  if (!item) return state;
  if (isAttemptResolved(state.session.attempt)) return state;

  const nextBank = recordLearningEvent(state.learningBank, {
    itemId: item.id,
    mode: state.mode,
    grade: item.grade,
    outcome: 'skipped',
    nowIso,
  });
  const nextMastered = syncMasteredIdsForBankEntry(
    state.masteredIds,
    nextBank,
    state.mode,
    item.id,
    false
  );

  const nextIndex = state.session.currentIndex + 1;
  const finished = nextIndex >= state.session.queueItemIds.length;

  return {
    ...state,
    learningBank: nextBank,
    masteredIds: nextMastered,
    session: {
      ...state.session,
      skipCount: state.session.skipCount + 1,
      completedCount: state.session.completedCount + 1,
      currentIndex: finished ? state.session.currentIndex : nextIndex,
      finished,
      attempt: createFreshItemAttempt(),
    },
  };
}

export function advanceToNextItem(state) {
  if (!state?.session || state.session.finished) return state;
  const nextIndex = state.session.currentIndex + 1;
  const finished = nextIndex >= state.session.queueItemIds.length;
  return {
    ...state,
    session: {
      ...state.session,
      completedCount: state.session.completedCount + 1,
      currentIndex: finished ? state.session.currentIndex : nextIndex,
      finished,
      attempt: createFreshItemAttempt(),
    },
  };
}
