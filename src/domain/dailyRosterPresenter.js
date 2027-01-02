/**
 * Single-responsibility domain module: Parent Daily Problem Roster Presenter.
 *
 * Pure function projecting the child's full day (`DAILY_SESSION_LIMIT` = 4 rounds):
 *  - Completed rounds today (with actual per-question outcomes & timestamps)
 *  - Current active / in-progress round (live step-by-step position + outcomes so far)
 *  - Upcoming planned curriculum rounds for the rest of today (deterministic lookahead
 *    via `selectFreshCurriculumPlan` using today's progress, history, and Learning Bank)
 *  - Daily overlap & freshness metrics (unique items, unique kanji, weak retries vs
 *    non-weak repeats) so parents can verify healthy cycling without problem fatigue.
 */

import { getItemById } from './curriculum.js';
import { getActiveTargetForItem } from './furiganaTokenizer.js';
import {
  DEFAULT_LEARNING_TRACK,
  getTrackLevelSummary,
  sanitizeLearningTrack,
  sanitizeTrackLevel,
} from './learningTracks.js';
import {
  DAILY_SESSION_LIMIT,
  ensureDailyProgressForDate,
  formatSetLabelJa,
  recordCompletedDailySession,
} from './dailySessionTracker.js';
import {
  collectHistoricalStepKeys,
  DEFAULT_CHAINED_SESSION_ORDER,
  getItemAllTargetKanji,
  selectFreshCurriculumPlan,
} from './sessionPlanner.js';
import { hasActiveInProgressSession } from './sessionEngine.js';
import { makeBankKey } from './reinforcementEngine.js';
import { toLocalDateKey } from './streakCalendar.js';

function formatItemScopeLabels(item) {
  if (!item) return { gradeLabelJa: '', gradeLabelEn: '' };
  if (item.stage) {
    if (item.stage === 'HS') {
      return { gradeLabelJa: '高校', gradeLabelEn: 'HS' };
    }
    const n = item.stage.slice(2);
    return { gradeLabelJa: `中${n}`, gradeLabelEn: `JH${n}` };
  }
  if (item.grade >= 7) {
    return { gradeLabelJa: '中・高', gradeLabelEn: 'Sec' };
  }
  return { gradeLabelJa: `小${item.grade}`, gradeLabelEn: `G${item.grade}` };
}

function enrichRosterStep({
  rawStep,
  index,
  outcome,
  learningBank,
  seenItemIdsToday,
}) {
  const item = getItemById(rawStep.itemId);
  const mode = rawStep.mode === 'writing' ? 'writing' : 'reading';
  const activeTarget = item ? getActiveTargetForItem(item, mode) : null;
  const targetKanji = item ? getItemAllTargetKanji(item) : [];
  const { gradeLabelJa, gradeLabelEn } = formatItemScopeLabels(item);
  const bankEntry = learningBank?.[makeBankKey(rawStep.itemId, mode)] || null;
  const isWeakRetry = Boolean(rawStep.isWeakRetry);
  const isRepeatedToday = seenItemIdsToday.has(rawStep.itemId);

  return {
    index,
    number: index + 1,
    itemId: rawStep.itemId,
    mode,
    grade: item?.grade || 1,
    stage: item?.stage || null,
    gradeLabelJa,
    gradeLabelEn,
    vocab: activeTarget?.targetSurface || item?.vocab || rawStep.itemId,
    reading: activeTarget?.targetReading || item?.reading || '',
    meaningEn: activeTarget?.targetMeaningEn || item?.vocabMeaningEn || '',
    targetKanji,
    primaryKanji: targetKanji[0] || '',
    outcome,
    isWeakRetry,
    isRepeatedToday,
    isWeakInBank: Boolean(bankEntry && bankEntry.status === 'active'),
    bankMissCount: bankEntry ? (bankEntry.wrongCount || 0) + (bankEntry.giveUpCount || 0) : 0,
  };
}

function inferStepOutcomeFromLegacySession(session, step, idx) {
  const outcomes = session?.stepOutcomes;
  if (outcomes && typeof outcomes === 'object' && typeof outcomes[String(idx)] === 'string') {
    return outcomes[String(idx)];
  }
  const flagged = Array.isArray(session?.flaggedSteps)
    ? session.flaggedSteps.find((f) => f.itemId === step.itemId && f.mode === step.mode)
    : null;
  if (flagged) {
    if (flagged.reasons?.includes('gave_up')) return 'gave_up';
    if (flagged.reasons?.includes('skipped')) return 'skipped';
    if (flagged.reasons?.includes('wrong') || flagged.reasons?.includes('hint_used')) return 'effort';
  }
  return 'clean';
}

function computeRoundStats(steps) {
  let readingCount = 0;
  let writingCount = 0;
  let cleanCount = 0;
  let effortCount = 0;
  let missedCount = 0;
  let skippedCount = 0;
  let weakRetryCount = 0;
  let repeatedTodayCount = 0;
  let nonWeakRepeatCount = 0;

  for (const st of steps) {
    if (st.mode === 'writing') writingCount += 1;
    else readingCount += 1;
    if (st.outcome === 'clean') cleanCount += 1;
    else if (st.outcome === 'effort') effortCount += 1;
    else if (st.outcome === 'gave_up' || st.outcome === 'wrong') missedCount += 1;
    else if (st.outcome === 'skipped') skippedCount += 1;
    if (st.isWeakRetry) weakRetryCount += 1;
    if (st.isRepeatedToday) {
      repeatedTodayCount += 1;
      if (!st.isWeakRetry) nonWeakRepeatCount += 1;
    }
  }

  return {
    totalSteps: steps.length,
    readingCount,
    writingCount,
    cleanCount,
    effortCount,
    missedCount,
    skippedCount,
    weakRetryCount,
    repeatedTodayCount,
    nonWeakRepeatCount,
  };
}

/**
 * Builds the complete daily problem roster (`DAILY_SESSION_LIMIT` rounds) for the Parent Portal.
 */
export function buildDailyProblemRoster(
  state,
  { todayDateKey = toLocalDateKey() } = {}
) {
  const daily = ensureDailyProgressForDate(state?.dailyProgress, todayDateKey);
  const activeTrack = sanitizeLearningTrack(state?.learningTrack ?? DEFAULT_LEARNING_TRACK);
  const activeLevel = sanitizeTrackLevel(activeTrack, state?.trackLevel, state?.grade ?? 1);
  const activeGrade = state?.grade || 1;
  const includeLowerGrades = state?.includeLowerGrades !== false;
  const learningBank = state?.learningBank || {};
  const levelMeta = getTrackLevelSummary(activeTrack, activeLevel);

  const rounds = [];
  const seenItemIdsToday = new Set();
  const seenKanjiToday = new Set();

  const recordStepSeen = (enrichedSteps) => {
    for (const st of enrichedSteps) {
      seenItemIdsToday.add(st.itemId);
      for (const ch of st.targetKanji) seenKanjiToday.add(ch);
    }
  };

  // 1. Completed rounds today (actual recorded sessions)
  const recordedSessions = Array.isArray(daily.completedSessions) ? daily.completedSessions : [];
  for (let i = 0; i < recordedSessions.length; i += 1) {
    const rec = recordedSessions[i];
    const enrichedSteps = rec.steps.map((st, idx) =>
      enrichRosterStep({
        rawStep: st,
        index: idx,
        outcome: st.outcome || 'clean',
        learningBank,
        seenItemIdsToday,
      })
    );
    const stats = computeRoundStats(enrichedSteps);
    recordStepSeen(enrichedSteps);
    rounds.push({
      roundNumber: rounds.length + 1,
      status: 'completed',
      source: rec.source || 'curriculum',
      setVariant: rec.setVariant,
      setLabelJa: rec.setLabelJa || (rec.setVariant != null ? formatSetLabelJa(rec.setVariant) : `セット${rounds.length + 1}`),
      completedAt: rec.completedAt || null,
      currentIndex: enrichedSteps.length,
      answeredCount: rec.answeredCount ?? enrichedSteps.length,
      legacySummaryOnly: false,
      stats,
      steps: enrichedSteps,
    });
  }

  // Graceful fallback if legacy state completed sessions today before `completedSessions` existed
  if (daily.sessionsCompleted > recordedSessions.length) {
    const missingCount = daily.sessionsCompleted - recordedSessions.length;
    const leftoverKeys = (daily.practicedStepKeys || []).filter((key) => {
      const idx = key.indexOf(':');
      const id = idx > 0 ? key.slice(idx + 1) : '';
      return id && !seenItemIdsToday.has(id);
    });
    const chunkSize = leftoverKeys.length > 0 ? Math.max(1, Math.ceil(leftoverKeys.length / missingCount)) : 0;
    for (let m = 0; m < missingCount; m += 1) {
      const slice = chunkSize > 0 ? leftoverKeys.slice(m * chunkSize, (m + 1) * chunkSize) : [];
      const enrichedSteps = slice
        .map((key, idx) => {
          const sep = key.indexOf(':');
          const mode = key.slice(0, sep);
          const itemId = key.slice(sep + 1);
          if (!getItemById(itemId)) return null;
          return enrichRosterStep({
            rawStep: { itemId, mode },
            index: idx,
            outcome: 'clean',
            learningBank,
            seenItemIdsToday,
          });
        })
        .filter(Boolean);
      const stats = computeRoundStats(enrichedSteps);
      recordStepSeen(enrichedSteps);
      rounds.push({
        roundNumber: rounds.length + 1,
        status: 'completed',
        source: 'curriculum',
        setVariant: null,
        setLabelJa: `セット${rounds.length + 1}`,
        completedAt: daily.lastCompletedAt || null,
        currentIndex: enrichedSteps.length,
        answeredCount: enrichedSteps.length,
        legacySummaryOnly: enrichedSteps.length === 0,
        stats,
        steps: enrichedSteps,
      });
    }
  }

  // 2. Active / In-progress session (if not at daily cap and not finished)
  const dailyLimitReached = daily.sessionsCompleted >= DAILY_SESSION_LIMIT;
  const activeSession = state?.session;
  const hasLiveUnfinished = Boolean(
    !dailyLimitReached &&
      activeSession &&
      !activeSession.finished &&
      Array.isArray(activeSession.queueSteps) &&
      activeSession.queueSteps.length > 0 &&
      (hasActiveInProgressSession(state) || state?.activeView === 'study')
  );

  // Track simulated dailyProgress + historical steps for upcoming round lookahead
  let simDaily = daily;
  const simHistoricalSet = new Set(collectHistoricalStepKeys(state));
  const simExcludeSigs = [];
  const simExcludeSeqSigs = [];

  if (hasLiveUnfinished && rounds.length < DAILY_SESSION_LIMIT) {
    const curIdx = Math.min(
      Math.max(0, activeSession.currentIndex || 0),
      activeSession.queueSteps.length - 1
    );
    const attemptStatus = activeSession.attempt?.status || 'pending';
    const enrichedSteps = activeSession.queueSteps.map((st, idx) => {
      let outcome;
      if (idx < curIdx) {
        outcome = inferStepOutcomeFromLegacySession(activeSession, st, idx);
      } else if (idx === curIdx) {
        if (attemptStatus === 'correct') {
          outcome =
            activeSession.stepOutcomes?.[String(idx)] ||
            (activeSession.attempt?.usedHint || activeSession.attempt?.choiceHintVisible
              ? 'effort'
              : 'clean');
        } else if (attemptStatus === 'gave_up') {
          outcome = 'gave_up';
        } else if (attemptStatus === 'incorrect') {
          outcome = 'wrong';
        } else {
          outcome = 'current';
        }
      } else {
        outcome = 'upcoming';
      }
      return enrichRosterStep({
        rawStep: st,
        index: idx,
        outcome,
        learningBank,
        seenItemIdsToday,
      });
    });
    const stats = computeRoundStats(enrichedSteps);
    recordStepSeen(enrichedSteps);

    const setVariant =
      activeSession.source === 'curriculum' && Number.isInteger(activeSession.setVariant)
        ? activeSession.setVariant
        : null;
    rounds.push({
      roundNumber: rounds.length + 1,
      status: 'in_progress',
      source: activeSession.source || 'curriculum',
      setVariant,
      setLabelJa:
        activeSession.setLabelJa ||
        (setVariant != null ? formatSetLabelJa(setVariant) : `セット${rounds.length + 1}`),
      completedAt: null,
      currentIndex: curIdx,
      answeredCount: activeSession.answeredCount || 0,
      legacySummaryOnly: false,
      stats,
      steps: enrichedSteps,
    });

    if (activeSession.source === 'curriculum') {
      simDaily = recordCompletedDailySession(simDaily, {
        queueSteps: activeSession.queueSteps,
        todayDateKey,
      });
      for (const st of activeSession.queueSteps) {
        simHistoricalSet.add(`${st.mode}:${st.itemId}`);
      }
      if (activeSession.sessionSignature) simExcludeSigs.push(activeSession.sessionSignature);
      if (activeSession.sequenceSignature) simExcludeSeqSigs.push(activeSession.sequenceSignature);
    }
  } else if (
    !dailyLimitReached &&
    activeSession &&
    !activeSession.finished &&
    activeSession.source === 'curriculum' &&
    Array.isArray(activeSession.queueSteps) &&
    activeSession.queueSteps.length > 0 &&
    rounds.length < DAILY_SESSION_LIMIT
  ) {
    // Untouched ready curriculum session (child is on Home Screen before tapping Start) ->
    // show it as the first "upcoming" round so Parent sees the exact round the child will play next!
    const enrichedSteps = activeSession.queueSteps.map((st, idx) =>
      enrichRosterStep({
        rawStep: st,
        index: idx,
        outcome: 'upcoming',
        learningBank,
        seenItemIdsToday,
      })
    );
    const stats = computeRoundStats(enrichedSteps);
    recordStepSeen(enrichedSteps);
    const setVariant = Number.isInteger(activeSession.setVariant) ? activeSession.setVariant : 0;
    rounds.push({
      roundNumber: rounds.length + 1,
      status: 'upcoming',
      isNextUp: true,
      source: 'curriculum',
      setVariant,
      setLabelJa: activeSession.setLabelJa || formatSetLabelJa(setVariant),
      completedAt: null,
      currentIndex: 0,
      answeredCount: 0,
      legacySummaryOnly: false,
      stats,
      steps: enrichedSteps,
    });
    simDaily = recordCompletedDailySession(simDaily, {
      queueSteps: activeSession.queueSteps,
      todayDateKey,
    });
    for (const st of activeSession.queueSteps) {
      simHistoricalSet.add(`${st.mode}:${st.itemId}`);
    }
  }

  // 3. Project remaining upcoming curriculum rounds up to DAILY_SESSION_LIMIT (4)
  while (rounds.length < DAILY_SESSION_LIMIT) {
    const plan = selectFreshCurriculumPlan({
      grade: activeGrade,
      learningTrack: activeTrack,
      trackLevel: activeLevel,
      sessionOrder: DEFAULT_CHAINED_SESSION_ORDER,
      splitFlipped: Boolean(state?.splitFlipped),
      includeLowerGrades,
      dailyProgress: simDaily,
      historicalStepKeys: [...simHistoricalSet],
      learningBank,
      excludeSignatures: simExcludeSigs,
      excludeSequenceSignatures: simExcludeSeqSigs,
      todayDateKey,
      forceRefresh: rounds.length > 0 || simDaily.sessionsCompleted > 0,
    });
    const enrichedSteps = plan.queueSteps.map((st, idx) =>
      enrichRosterStep({
        rawStep: st,
        index: idx,
        outcome: 'upcoming',
        learningBank,
        seenItemIdsToday,
      })
    );
    const stats = computeRoundStats(enrichedSteps);
    recordStepSeen(enrichedSteps);

    const isFirstUpcoming = !rounds.some((r) => r.status === 'in_progress' || r.isNextUp);
    rounds.push({
      roundNumber: rounds.length + 1,
      status: 'upcoming',
      isNextUp: isFirstUpcoming,
      source: 'curriculum',
      setVariant: plan.variant,
      setLabelJa: plan.setLabelJa || formatSetLabelJa(plan.variant),
      completedAt: null,
      currentIndex: 0,
      answeredCount: 0,
      legacySummaryOnly: false,
      stats,
      steps: enrichedSteps,
    });

    simDaily = recordCompletedDailySession(simDaily, {
      queueSteps: plan.queueSteps,
      todayDateKey,
    });
    for (const st of plan.queueSteps) {
      simHistoricalSet.add(`${st.mode}:${st.itemId}`);
    }
  }

  // 4. Aggregate daily freshness & overlap metrics across all rounds
  let totalProblems = 0;
  let repeatedItemCount = 0;
  let weakRetryCount = 0;
  let nonWeakRepeatCount = 0;
  for (const r of rounds) {
    totalProblems += r.stats.totalSteps;
    repeatedItemCount += r.stats.repeatedTodayCount;
    weakRetryCount += r.stats.weakRetryCount;
    nonWeakRepeatCount += r.stats.nonWeakRepeatCount;
  }

  const uniqueItems = seenItemIdsToday.size;
  const uniqueKanji = seenKanjiToday.size;
  const freshnessPct = totalProblems > 0 ? Math.round((uniqueItems / totalProblems) * 100) : 100;
  const activeRoundNumber =
    rounds.find((r) => r.status === 'in_progress')?.roundNumber ||
    rounds.find((r) => r.isNextUp)?.roundNumber ||
    rounds[rounds.length - 1]?.roundNumber ||
    1;

  return {
    dateKey: daily.dateKey,
    learningTrack: activeTrack,
    trackLevel: activeLevel,
    grade: activeGrade,
    scopeLabelJa: levelMeta?.labelJa || `小学${activeGrade}年生`,
    scopeLabelEn: levelMeta?.labelEn || `Grade ${activeGrade}`,
    includeLowerGrades,
    activeRoundNumber,
    summary: {
      totalRounds: rounds.length,
      completedRounds: rounds.filter((r) => r.status === 'completed').length,
      hasInProgressRound: rounds.some((r) => r.status === 'in_progress'),
      upcomingRounds: rounds.filter((r) => r.status === 'upcoming').length,
      totalProblems,
      uniqueItems,
      uniqueKanji,
      repeatedItemCount,
      weakRetryCount,
      nonWeakRepeatCount,
      freshnessPct,
    },
    rounds,
  };
}
