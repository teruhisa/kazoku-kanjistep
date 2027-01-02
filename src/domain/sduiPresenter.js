/**
 * Single-responsibility domain module: Declarative SDUI Presenter (`uibuilder.v1`).
 *
 * Pure function translating application state + curriculum data into a locked
 * declarative UI contract consumed identically by all 3 narrowed-down design prototypes
 * (`kokugo-notebook`, `pencil-workbench`, `bento-garden`) and the main webapp.
 */

import {
  getAllGradeSummaries,
  getGradeSummary,
  getItemById,
  getMextDatasetMeta,
  getReadingPromptForItem,
  getWritingTargetsForItem,
} from './curriculum.js';
import { getActiveTargetForItem, tokenizeSentenceForGrade } from './furiganaTokenizer.js';
import { summarizeLearningBank } from './reinforcementEngine.js';
import {
  buildReadingChoices,
  getCurrentSessionStep,
  hasActiveInProgressSession,
} from './sessionEngine.js';
import { getCandidateBySlug, TOP_THREE_CANDIDATES } from '../data/designCandidates.js';
import { buildCompanionPayload, resolveCompletionTier } from './companionPresenter.js';
import { buildKanjiCoverage, buildTrackKanjiCoverage } from './kanjiCoverage.js';
import { buildDailyProblemRoster } from './dailyRosterPresenter.js';
import {
  formatTrackLevelBadge,
  getAllLearningTracks,
  getAllTrackLevelSummaries,
  getEffectiveFuriganaGradeForTrack,
  getTrackDefinition,
  getTrackLevelSummary,
  sanitizeLearningTrack,
  sanitizeTrackLevel,
} from './learningTracks.js';
import { stripFuriganaAnnotations, toPureKanaReading } from './uiFurigana.js';
import {
  AVAILABLE_SESSION_ORDERS,
  collectHistoricalStepKeys,
  DEFAULT_CHAINED_SESSION_ORDER,
  isChainedSessionOrder,
  partitionCumulativeGradeItemsVariant,
  partitionGradeItemsDisjoint,
  partitionTrackItemsVariant,
  selectFreshCurriculumPlan,
} from './sessionPlanner.js';
import {
  ensureDailyProgressForDate,
  formatSetLabelJa,
  getDailySessionStatus,
} from './dailySessionTracker.js';
import { COIN_RULES, sanitizeRewardsState } from './rewardEngine.js';
import { buildWardrobePayload } from './mascotWardrobe.js';
import {
  buildMonthCalendar,
  computeStreakStats,
  sanitizeStudyHistory,
  toLocalDateKey,
} from './streakCalendar.js';

export const SDUI_SCHEMA_VERSION = 'uibuilder.v1';

function buildCompletionStamp(session, completionTier, companion) {
  if (!session?.finished || completionTier === 'skipped_all') {
    return null;
  }
  return {
    type: 'hanamaru',
    labelJa: 'はなまる',
    labelEn: 'hanamaru',
    variant: companion?.stampKind || 'hanamaru',
    tier: completionTier || 'hanamaru',
    animateOnEnter: true,
    replayable: true,
  };
}

export function buildSduiPayload(
  state,
  {
    todayDateKey = toLocalDateKey(),
    calendarYear = null,
    calendarMonth = null,
    includeKanjiCoverage = false,
    includeDailyRoster = false,
  } = {}
) {
  const activeLearningTrack = sanitizeLearningTrack(state.learningTrack);
  const activeTrackLevel = sanitizeTrackLevel(activeLearningTrack, state.trackLevel, state.grade);
  const activeTrackDef = getTrackDefinition(activeLearningTrack);
  const activeTrackLevelMeta = getTrackLevelSummary(activeLearningTrack, activeTrackLevel);
  const showEnglishHintOnCard = Boolean(state.showEnglishHintOnCard);
  const learningTracksCatalog = getAllLearningTracks().map((track) => ({
    ...track,
    active: track.id === activeLearningTrack,
    levelSummaries: getAllTrackLevelSummaries(track.id),
  }));

  const gradeMeta = getGradeSummary(state.grade);
  const allGrades = getAllGradeSummaries().map((g) => {
    const gradeBank = summarizeLearningBank(state.learningBank, g.grade);
    const readingMastered = Object.keys(state.masteredIds || {}).filter(
      (k) => k.startsWith('reading:') && getItemById(k.slice(8))?.grade === g.grade
    ).length;
    const writingMastered = Object.keys(state.masteredIds || {}).filter(
      (k) => k.startsWith('writing:') && getItemById(k.slice(8))?.grade === g.grade
    ).length;
    return {
      ...g,
      active: g.grade === state.grade,
      bankActiveCount: gradeBank.activeCount,
      readingMastered,
      writingMastered,
    };
  });

  const activeDesign = getCandidateBySlug(state.designCandidate);
  const bankSummaryGrade = summarizeLearningBank(
    state.learningBank,
    activeLearningTrack === 'mext-sec' ? 7 : state.grade
  );
  const bankSummaryAll = summarizeLearningBank(state.learningBank, null);
  const session = state.session;
  const activeStep = getCurrentSessionStep(state);
  const item = activeStep ? getItemById(activeStep.itemId) : null;
  const activeMode = activeStep?.mode || (state.mode === 'writing' ? 'writing' : 'reading');
  const sessionOrder = session?.sessionOrder || state.sessionOrder || DEFAULT_CHAINED_SESSION_ORDER;
  const isChained = isChainedSessionOrder(sessionOrder);
  const splitFlipped = Boolean(session?.splitFlipped ?? state.splitFlipped);

  let card = null;
  if (item && session && !session.finished) {
    const attempt = session.attempt;
    const isReading = activeMode === 'reading';
    const revealTarget = attempt.status === 'correct' || attempt.status === 'gave_up';
    const sentenceRaw = isReading ? item.readingSentence : item.writingSentence;
    const sentenceEn = isReading ? item.readingSentenceEn : item.writingSentenceEn;
    const effectiveGrade =
      session.source === 'reinforcement' || session.source === 'previous_review'
        ? Math.min(6, item.grade || 1)
        : activeLearningTrack !== 'mext-elem'
          ? getEffectiveFuriganaGradeForTrack(activeLearningTrack, activeTrackLevel)
          : state.grade;

    const tokenized = tokenizeSentenceForGrade(sentenceRaw, {
      learnerGrade: effectiveGrade,
      mode: activeMode,
      revealTarget,
    });

    const readingPrompt = getReadingPromptForItem(item);
    const writingTargets = getWritingTargetsForItem(item);
    const activeTarget = getActiveTargetForItem(item, activeMode, tokenized.tokens);

    const targetSplitMatch = isReading ? sentenceRaw.match(/\[\[\{[^|{}]+\|([^{}]+)\}\]\]/) : null;
    const readingPrefixKana = targetSplitMatch
      ? toPureKanaReading(sentenceRaw.slice(0, targetSplitMatch.index))
      : '';
    const readingSuffixKana = targetSplitMatch
      ? toPureKanaReading(sentenceRaw.slice(targetSplitMatch.index + targetSplitMatch[0].length))
      : '';
    const fullSentenceKana = toPureKanaReading(sentenceRaw);
    const readingFailedAttempts =
      Number.isInteger(attempt.readingFailedAttempts) && attempt.readingFailedAttempts > 0
        ? attempt.readingFailedAttempts
        : 0;
    const writingFailedAttempts =
      Number.isInteger(attempt.writingFailedAttempts) && attempt.writingFailedAttempts > 0
        ? attempt.writingFailedAttempts
        : 0;

    const itemGradeLabelJa = item.stage
      ? item.stage === 'HS'
        ? '高校・常用'
        : `中学${item.stage.slice(2)}年`
      : item.grade >= 7
        ? '中学・高校'
        : `小学${item.grade}年`;

    card = {
      itemId: item.id,
      itemGrade: item.grade,
      itemStage: item.stage || null,
      itemGradeLabelJa,
      mode: activeMode,
      vocab: item.vocab,
      reading: item.reading,
      vocabMeaningEn: item.vocabMeaningEn,
      showEnglishHintOnCard,
      targetSurface: activeTarget.targetSurface,
      targetReading: activeTarget.targetReading,
      targetMeaningEn: activeTarget.targetMeaningEn,
      kanjiNotes: activeTarget.kanjiNotes,
      audio: {
        itemId: item.id,
        mode: activeMode,
        masked: isReading && !revealTarget,
        fullSentenceKana,
        readingPrefixKana,
        readingSuffixKana,
        targetReadingKana: activeTarget.targetReading,
        clipUrls: isReading
          ? {
              full: `/audio/${item.id}-reading-full.mp3`,
              prefix: `/audio/${item.id}-reading-pre.mp3`,
              suffix: `/audio/${item.id}-reading-post.mp3`,
            }
          : {
              full: `/audio/${item.id}-writing.mp3`,
            },
      },
      sentence: {
        tokens: tokenized.tokens,
        stats: tokenized.stats,
        effectiveGrade,
        furiganaRuleLabel: `Auto-furigana for kanji above Grade ${effectiveGrade} (MEXT 2020)`,
        furiganaRuleLabelJa: `${effectiveGrade}年生より上の かんじに ふりがなが つくよ（文部科学省 2020）`,
      },
      hint: {
        visible: attempt.hintVisible,
        usedHint: attempt.usedHint,
        sentenceEn,
        vocabMeaningEn: activeTarget.targetMeaningEn,
        targetSurface: activeTarget.targetSurface,
        targetReading: activeTarget.targetReading,
        buttonLabel: attempt.hintVisible ? 'English Hint Shown' : 'Hint (English)',
        buttonLabelJa: attempt.hintVisible ? 'えいごヒント ひょうじ中' : 'えいごヒント',
      },
      readingExercise: isReading
        ? {
            targetSurface: readingPrompt.targetSurface,
            expectedReading: readingPrompt.expectedReading,
            choiceHintVisible: Boolean(attempt.choiceHintVisible),
            choiceHintButtonLabel: attempt.choiceHintVisible
              ? '4-Choice Hint Shown'
              : 'Hint (4 Choices)',
            choiceHintButtonLabelJa: attempt.choiceHintVisible
              ? '4たくヒント ひょうじ中'
              : '4たくヒント',
            choices: attempt.choiceHintVisible ? buildReadingChoices(item) : [],
            submittedReading: attempt.submittedReading,
          }
        : null,
      writingExercise: !isReading
        ? {
            gridSpec: {
              shape: 'square',
              subdivisions: 4,
              lineStyle: 'dotted',
              description: '4×4 light dotted square drill grid per character',
              descriptionJa: '1もじごとの 4×4 てんせんマス',
            },
            triesUntilTeacherGuide:
              attempt.status === 'correct' || attempt.gaveUp
                ? 0
                : Math.max(0, 2 - writingFailedAttempts),
            boxes: writingTargets.map((target, idx) => ({
              boxIndex: idx,
              char: target.char,
              grade: target.grade,
              strokeCount: target.strokes?.strokeCount || 0,
              strokeData: target.strokes,
              revealed: revealTarget,
              showTeacherOverlay: Boolean(
                attempt.gaveUp ||
                  (attempt.status === 'correct' &&
                    attempt.writingResult?.boxes?.[idx]?.userStrokeCount > 0) ||
                  (attempt.status === 'incorrect' &&
                    writingFailedAttempts >= 2 &&
                    attempt.writingResult?.boxes?.[idx]?.userStrokeCount > 0)
              ),
              evaluation: attempt.writingResult?.boxes?.[idx] || null,
            })),
            showStrokeOrderDemo: attempt.showStrokeOrderDemo,
          }
        : null,
      attempt: {
        status: attempt.status,
        gaveUp: attempt.gaveUp,
        usedHint: attempt.usedHint,
        choiceHintVisible: Boolean(attempt.choiceHintVisible),
        recordedInBank: attempt.recordedInBank,
        feedbackJa: attempt.feedbackJa,
        feedbackJaAnnotated: attempt.feedbackJaAnnotated || attempt.feedbackJa,
        feedbackEn: attempt.feedbackEn,
        coinAward: attempt.coinAward || null,
        readingFailedAttempts,
        writingFailedAttempts,
        canAdvance: attempt.status === 'correct' || attempt.status === 'gave_up',
      },
    };
  }

  const enrichedBankEntries = bankSummaryAll.entries.map((entry) => {
    const it = getItemById(entry.itemId);
    const activeTarget = it ? getActiveTargetForItem(it, entry.mode) : null;
    const stage = it?.stage || null;
    const gradeLabelJa = stage
      ? stage === 'HS'
        ? '高校'
        : `中${stage.slice(2)}`
      : entry.grade >= 7
        ? '中・高'
        : `小${entry.grade}`;
    return {
      ...entry,
      stage,
      gradeLabelJa,
      vocab: activeTarget?.targetSurface || it?.vocab || entry.itemId,
      reading: activeTarget?.targetReading || it?.reading || '',
      vocabMeaningEn: activeTarget?.targetMeaningEn || it?.vocabMeaningEn || '',
    };
  });

  const queueSteps = Array.isArray(session?.queueSteps)
    ? session.queueSteps
    : (session?.queueItemIds || []).map((id) => ({ itemId: id, mode: activeMode }));
  const readingTotal = queueSteps.filter((s) => s.mode === 'reading').length;
  const writingTotal = queueSteps.filter((s) => s.mode === 'writing').length;
  const readingCompleted = session
    ? queueSteps
        .slice(0, session.finished ? queueSteps.length : session.currentIndex)
        .filter((s) => s.mode === 'reading').length
    : 0;
  const writingCompleted = session
    ? queueSteps
        .slice(0, session.finished ? queueSteps.length : session.currentIndex)
        .filter((s) => s.mode === 'writing').length
    : 0;

  const stepsOverview = queueSteps.map((s, idx) => ({
    index: idx,
    itemId: s.itemId,
    mode: s.mode,
    status: session?.finished
      ? 'done'
      : idx < (session?.currentIndex || 0)
        ? 'done'
        : idx === (session?.currentIndex || 0)
          ? 'current'
          : 'upcoming',
  }));

  const includeLowerGrades = state.includeLowerGrades !== false;
  const splitMeta = partitionTrackItemsVariant({
    trackId: activeLearningTrack,
    level: activeTrackLevel,
    variant: splitFlipped ? 1 : 0,
    splitFlipped: false,
    includeLowerGrades,
  });

  // Previous-session 復習 summary
  const rawPrevFlagged = state.lastSessionFlagged;
  const prevSteps = Array.isArray(rawPrevFlagged?.steps) ? rawPrevFlagged.steps : [];
  const enrichedPrevItems = prevSteps
    .map((s) => {
      const it = getItemById(s.itemId);
      if (!it) return null;
      const activeTarget = getActiveTargetForItem(it, s.mode);
      return {
        itemId: s.itemId,
        mode: s.mode,
        grade: it.grade,
        reasons: s.reasons || [],
        vocab: activeTarget?.targetSurface || it.vocab,
        reading: activeTarget?.targetReading || it.reading,
        vocabMeaningEn: activeTarget?.targetMeaningEn || it.vocabMeaningEn,
      };
    })
    .filter(Boolean);

  const rewards = sanitizeRewardsState(state.rewards);
  const studyHistory = sanitizeStudyHistory(state.studyHistory);
  const streakStats = computeStreakStats(studyHistory, todayDateKey);
  const currentMonth = buildMonthCalendar(studyHistory, {
    year: calendarYear,
    month: calendarMonth,
    todayDateKey,
  });

  const dailyProgress = ensureDailyProgressForDate(state.dailyProgress, todayDateKey);
  const sessionInProgressRaw = hasActiveInProgressSession(state);
  const activeCurriculum =
    session &&
    !session.finished &&
    session.source === 'curriculum' &&
    (sessionInProgressRaw || state.activeView === 'study')
      ? session
      : null;
  const excludeActiveSigs = activeCurriculum?.sessionSignature
    ? [activeCurriculum.sessionSignature]
    : [];
  const excludeActiveSeqSigs = activeCurriculum?.sequenceSignature
    ? [activeCurriculum.sequenceSignature]
    : [];
  const nextCurriculumPlan = selectFreshCurriculumPlan({
    grade: state.grade,
    learningTrack: activeLearningTrack,
    trackLevel: activeTrackLevel,
    sessionOrder: DEFAULT_CHAINED_SESSION_ORDER,
    splitFlipped: state.splitFlipped,
    includeLowerGrades,
    dailyProgress,
    historicalStepKeys: collectHistoricalStepKeys(state),
    learningBank: state.learningBank,
    excludeSignatures: excludeActiveSigs,
    excludeSequenceSignatures: excludeActiveSeqSigs,
    todayDateKey,
    forceRefresh: true,
  });
  const provisionalDailyStatus = getDailySessionStatus(dailyProgress, {
    todayDateKey,
    hasInProgressSession: sessionInProgressRaw,
    nextSetVariant: nextCurriculumPlan.variant,
  });
  const hasInProgressSession = sessionInProgressRaw && !provisionalDailyStatus.dailyLimitReached;
  const dailySessions = hasInProgressSession === sessionInProgressRaw
    ? provisionalDailyStatus
    : getDailySessionStatus(dailyProgress, {
        todayDateKey,
        hasInProgressSession: false,
        nextSetVariant: nextCurriculumPlan.variant,
      });

  const companion = buildCompanionPayload(
    { ...state, mode: activeMode },
    { session, card, dailyLimitReached: dailySessions.dailyLimitReached }
  );
  const completionTier = resolveCompletionTier(session);
  const completionStamp = buildCompletionStamp(session, completionTier, companion);

  const activeView =
    state.activeView === 'study' || state.activeView === 'wardrobe' ? state.activeView : 'home';
  const sessionSetVariant =
    session?.source === 'curriculum'
      ? Number.isInteger(session.setVariant) && session.setVariant >= 0
        ? session.setVariant
        : splitFlipped
          ? 1
          : 0
      : null;
  const sessionSetLabelJa =
    session?.source === 'curriculum'
      ? session.setLabelJa || formatSetLabelJa(sessionSetVariant ?? 0)
      : null;

  let ctaAction;
  let ctaLabelJaAnnotated;
  let ctaLabelEn;
  if (dailySessions.dailyLimitReached) {
    ctaAction = 'daily_limit_reached';
    ctaLabelJaAnnotated = `きょうの ${dailySessions.limit}かい おわり（また あした）`;
    ctaLabelEn = `Daily limit reached (${dailySessions.limit}/${dailySessions.limit}) — come back tomorrow!`;
  } else if (hasInProgressSession) {
    ctaAction = 'resume_session';
    ctaLabelJaAnnotated = `つづきから やる（${Math.min((session?.currentIndex || 0) + 1, queueSteps.length)}/${queueSteps.length}もんめ）`;
    ctaLabelEn = `Resume Session (${Math.min((session?.currentIndex || 0) + 1, queueSteps.length)}/${queueSteps.length})`;
  } else if (dailySessions.sessionsCompletedToday > 0) {
    ctaAction = 'start_next_session';
    ctaLabelJaAnnotated = `つぎの セットを はじめる（${dailySessions.nextSetLabelJa}）`;
    ctaLabelEn = `Start Next Session (${dailySessions.nextSetLabelJa})`;
  } else {
    ctaAction = 'start_session';
    ctaLabelJaAnnotated = `れんしゅうを はじめる（${dailySessions.nextSetLabelJa}）`;
    ctaLabelEn = `Start Session (${dailySessions.nextSetLabelJa})`;
  }

  let modeNoteJaAnnotated;
  if (activeLearningTrack === 'jlpt') {
    const priorJlptRangeJa =
      activeTrackLevel === 'N4'
        ? 'N5'
        : activeTrackLevel === 'N3'
          ? 'N5〜N4'
          : activeTrackLevel === 'N2'
            ? 'N5〜N3'
            : '';
    modeNoteJaAnnotated =
      includeLowerGrades && priorJlptRangeJa
        ? `JLPT ${activeTrackLevel}＋${priorJlptRangeJa}の ふくしゅうを {読|よ}みと{書|か}きで こうごに れんしゅうするよ！`
        : `JLPT ${activeTrackLevel} の {読|よ}み と {書|か}き を こうご に れんしゅうするよ！（かんじ かさなり 0）`;
  } else if (activeLearningTrack === 'mext-sec') {
    const secShort = activeTrackLevelMeta.shortJa || activeTrackLevel;
    const priorSecRangeJa =
      activeTrackLevel === 'JH2'
        ? '中1'
        : activeTrackLevel === 'JH3'
          ? '中1〜中2'
          : activeTrackLevel === 'HS'
            ? '中1〜中3'
            : '';
    modeNoteJaAnnotated =
      includeLowerGrades && priorSecRangeJa
        ? `${secShort}＋${priorSecRangeJa}の復習を読みと書きで交互に練習します（漢字かさなり 0）`
        : `${secShort}（常用漢字）の読みと書きを交互に練習します（漢字かさなり 0）`;
  } else {
    const lowerGradeRangeJa =
      state.grade === 2 ? '小1' : state.grade >= 3 ? `小1〜${state.grade - 1}` : '';
    modeNoteJaAnnotated =
      includeLowerGrades && lowerGradeRangeJa
        ? `小${state.grade}＋${lowerGradeRangeJa}の ふくしゅうを {読|よ}みと{書|か}きで こうごに れんしゅうするよ！`
        : '{読|よ}み と {書|か}き を こうご に れんしゅうするよ！（かんじ かさなり 0）';
  }
  const homeScreen = {
    active: activeView === 'home',
    includeLowerGrades,
    hasInProgressSession,
    nextSetHasAlternative: Boolean(nextCurriculumPlan.hasAlternative),
    inProgressSummary: hasInProgressSession
      ? {
          source: session.source,
          currentIndex: session.currentIndex,
          totalItems: queueSteps.length,
          remainingItems: Math.max(0, queueSteps.length - session.currentIndex),
          mode: activeMode,
          setLabelJa: sessionSetLabelJa,
        }
      : null,
    primaryCta: {
      action: ctaAction,
      disabled: dailySessions.dailyLimitReached,
      labelJa: stripFuriganaAnnotations(ctaLabelJaAnnotated),
      labelJaAnnotated: ctaLabelJaAnnotated,
      labelEn: ctaLabelEn,
    },
    modeNoteJa: stripFuriganaAnnotations(modeNoteJaAnnotated),
    modeNoteJaAnnotated,
    modeNoteEn: 'Alternates Reading and Writing with 0 shared kanji in each session.',
    activeGrade: {
      grade: gradeMeta.grade,
      shortJa: gradeMeta.shortJa,
      labelJa: gradeMeta.labelJa,
      mextKanjiCount: gradeMeta.mextKanjiCount,
      practiceItemCount: gradeMeta.practiceItemCount,
      bankActiveCount: bankSummaryGrade.activeCount,
    },
    quickSummary: {
      currentStreak: streakStats.currentStreak,
      coins: rewards.coins,
      bankActiveCount: bankSummaryAll.activeCount,
      previousReviewCount: enrichedPrevItems.length,
    },
  };

  let completionSummaryEn = '';
  let completionSummaryJaAnnotated = '';
  if (session) {
    if (session.source === 'previous_review') {
      completionSummaryEn = `Finished ${queueSteps.length} 復習 review items from your previous session!`;
      completionSummaryJaAnnotated = `まえの れんしゅう {全|ぜん}${queueSteps.length}もんが おわったよ！`;
    } else if (session.source === 'reinforcement') {
      completionSummaryEn =
        readingTotal > 0 && writingTotal > 0
          ? `Finished ${queueSteps.length} reinforcement items (${readingTotal} Reading + ${writingTotal} Writing).`
          : `Finished ${queueSteps.length} reinforcement ${activeMode} items.`;
      completionSummaryJaAnnotated =
        readingTotal > 0 && writingTotal > 0
          ? `れんしゅうリスト {全|ぜん}${queueSteps.length}もん（{読|よ}み ${readingTotal}もん ＋ {書|か}き ${writingTotal}もん）かんりょう！`
          : `れんしゅうリスト（${activeMode === 'writing' ? '{書|か}き' : '{読|よ}み'}）{全|ぜん}${queueSteps.length}もん かんりょう！`;
    } else if (isChained && readingTotal > 0 && writingTotal > 0) {
      const finishedTrack = sanitizeLearningTrack(session.learningTrack ?? activeLearningTrack);
      const finishedLevel = sanitizeTrackLevel(
        finishedTrack,
        session.trackLevel ?? activeTrackLevel,
        session.grade ?? state.grade
      );
      const finishedMeta = getTrackLevelSummary(finishedTrack, finishedLevel);
      const finishedSplitMeta =
        finishedTrack === activeLearningTrack && finishedLevel === activeTrackLevel
          ? splitMeta
          : partitionTrackItemsVariant({
              trackId: finishedTrack,
              level: finishedLevel,
              variant: splitFlipped ? 1 : 0,
              splitFlipped: false,
              includeLowerGrades,
            });
      const overlapCount = finishedSplitMeta.overlapKanji.length;
      const scopeEn =
        finishedTrack === 'mext-elem' ? getGradeSummary(finishedMeta.grade).labelEn : finishedMeta.labelEn;
      const scopeJa =
        finishedTrack === 'jlpt'
          ? `JLPT ${finishedLevel}`
          : finishedTrack === 'mext-sec'
            ? finishedMeta.labelJa
            : `${finishedMeta.grade}年生`;
      completionSummaryEn = `Finished ${queueSteps.length} chained items (${readingTotal} Reading + ${writingTotal} Writing, ${overlapCount} kanji overlap) for ${scopeEn}.`;
      completionSummaryJaAnnotated = `${scopeJa}のもんだい {全|ぜん}${queueSteps.length}もん（{読|よ}み ${readingTotal}もん ＋ {書|か}き ${writingTotal}もん・かんじ かさなり ${overlapCount}{字|じ}）かんりょう！`;
    } else {
      const finishedTrack = sanitizeLearningTrack(session.learningTrack ?? activeLearningTrack);
      const finishedLevel = sanitizeTrackLevel(
        finishedTrack,
        session.trackLevel ?? activeTrackLevel,
        session.grade ?? state.grade
      );
      const finishedMeta = getTrackLevelSummary(finishedTrack, finishedLevel);
      const scopeEn =
        finishedTrack === 'mext-elem' ? getGradeSummary(finishedMeta.grade).labelEn : finishedMeta.labelEn;
      const scopeJa =
        finishedTrack === 'jlpt'
          ? `JLPT ${finishedLevel}`
          : finishedTrack === 'mext-sec'
            ? finishedMeta.labelJa
            : `${finishedMeta.grade}年生`;
      completionSummaryEn = `Finished ${queueSteps.length} ${activeMode} items for ${scopeEn}.`;
      completionSummaryJaAnnotated = `${scopeJa}の${activeMode === 'writing' ? '{書|か}き' : '{読|よ}み'}もんだい {全|ぜん}${queueSteps.length}もん かんりょう！`;
    }
  }
  const completionSummaryJa = stripFuriganaAnnotations(completionSummaryJaAnnotated);

  return {
    schemaVersion: SDUI_SCHEMA_VERSION,
    designCandidate: {
      slug: activeDesign.slug,
      finalistKey: activeDesign.finalistKey,
      name: activeDesign.name,
      japaneseName: activeDesign.japaneseName,
      palette: activeDesign.palette,
    },
    availableDesigns: TOP_THREE_CANDIDATES.map((c) => ({
      slug: c.slug,
      finalistKey: c.finalistKey,
      name: c.name,
      japaneseName: c.japaneseName,
      badge: c.badge,
      weightedScore: c.weightedScore,
    })),
    availableSessionOrders: AVAILABLE_SESSION_ORDERS,
    activeView,
    dailySessions,
    homeScreen,
    datasetMeta: getMextDatasetMeta(),
    preferences: {
      grade: state.grade,
      learningTrack: activeLearningTrack,
      trackLevel: activeTrackLevel,
      showEnglishHintOnCard,
      mode: activeMode,
      sessionOrder,
      isChained,
      splitFlipped,
      source: state.source,
      handPreference: state.handPreference,
      pencilOnly: state.pencilOnly,
      includeLowerGrades,
      companionMode: companion.mode,
    },
    learningTracks: learningTracksCatalog,
    activeTrack: {
      id: activeLearningTrack,
      level: activeTrackLevel,
      badgeEmoji: activeTrackDef.badgeEmoji,
      nameJa: activeTrackDef.nameJa,
      nameEn: activeTrackDef.nameEn,
      shortJa: activeTrackDef.shortJa,
      shortEn: activeTrackDef.shortEn,
      levelLabelJa: activeTrackLevelMeta.labelJa,
      levelLabelEn: activeTrackLevelMeta.labelEn,
      levelShortJa: activeTrackLevelMeta.shortJa,
      levelShortEn: activeTrackLevelMeta.shortEn,
      badgeTextJa: formatTrackLevelBadge(activeLearningTrack, activeTrackLevel, 'ja'),
      badgeTextEn: formatTrackLevelBadge(activeLearningTrack, activeTrackLevel, 'en'),
    },
    splitInfo: {
      grade: splitMeta.grade,
      splitFlipped: splitMeta.splitFlipped,
      readingItemCount: splitMeta.readingItems.length,
      writingItemCount: splitMeta.writingItems.length,
      readingKanjiCount: splitMeta.readingKanji.length,
      writingKanjiCount: splitMeta.writingKanji.length,
      overlapCount: splitMeta.overlapKanji.length,
    },
    companion,
    grades: allGrades,
    activeGradeMeta: gradeMeta,
    sessionProgress: session
      ? {
          source: session.source,
          sessionOrder,
          isChained,
          splitFlipped,
          setVariant: sessionSetVariant,
          setLabelJa: sessionSetLabelJa,
          hasAlternativeSet: Boolean(nextCurriculumPlan.hasAlternative),
          isReinforcement: session.source === 'reinforcement',
          isPreviousReview: session.source === 'previous_review',
          currentIndex: session.currentIndex,
          totalItems: queueSteps.length,
          readingTotal,
          writingTotal,
          readingCompleted,
          writingCompleted,
          completedCount: session.completedCount,
          answeredCount: session.answeredCount || 0,
          cleanCorrectCount: session.cleanCorrectCount,
          hintedCount: session.hintedCount,
          giveUpCount: session.giveUpCount,
          skipCount: session.skipCount,
          comboStreak: session.comboStreak || 0,
          coinsEarnedThisSession: session.coinsEarnedThisSession || 0,
          completionBonusCoins: session.completionBonusCoins || 0,
          flaggedInCurrentSessionCount: Array.isArray(session.flaggedSteps)
            ? session.flaggedSteps.length
            : 0,
          sectionTransitionBanner: session.sectionTransitionBanner || null,
          stepsOverview,
          finished: session.finished,
          completionTier,
          completionStamp,
          completionSummaryEn,
          completionSummaryJa,
          completionSummaryJaAnnotated,
        }
      : null,
    card,
    previousReview: {
      available: enrichedPrevItems.length > 0,
      count: enrichedPrevItems.length,
      readingCount: enrichedPrevItems.filter((i) => i.mode === 'reading').length,
      writingCount: enrichedPrevItems.filter((i) => i.mode === 'writing').length,
      completedAt: rawPrevFlagged?.completedAt || null,
      items: enrichedPrevItems,
    },
    rewards: {
      ...rewards,
      rules: COIN_RULES,
    },
    wardrobe: buildWardrobePayload(state.wardrobe, { companionMode: companion.mode }),
    streakCalendar: {
      todayDateKey: streakStats.todayDateKey,
      stats: streakStats,
      currentMonth,
      studyHistory,
    },
    ...(includeKanjiCoverage
      ? {
          kanjiCoverage: buildKanjiCoverage(state),
          trackKanjiCoverage: {
            jlpt: buildTrackKanjiCoverage(state, { trackId: 'jlpt' }),
            'mext-sec': buildTrackKanjiCoverage(state, { trackId: 'mext-sec' }),
          },
        }
      : {}),
    ...(includeDailyRoster
      ? {
          dailyRoster: buildDailyProblemRoster(state, { todayDateKey }),
        }
      : {}),
    learningBank: {
      currentGrade: {
        activeCount: bankSummaryGrade.activeCount,
        readingCount: bankSummaryGrade.readingCount,
        writingCount: bankSummaryGrade.writingCount,
        graduatedCount: bankSummaryGrade.graduatedCount,
      },
      allGrades: {
        activeCount: bankSummaryAll.activeCount,
        readingCount: bankSummaryAll.readingCount,
        writingCount: bankSummaryAll.writingCount,
        graduatedCount: bankSummaryAll.graduatedCount,
        totalHints: bankSummaryAll.totalHints,
        totalGiveUps: bankSummaryAll.totalGiveUps,
        totalSkips: bankSummaryAll.totalSkips,
      },
      entries: enrichedBankEntries,
    },
  };
}
