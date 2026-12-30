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
import { buildReadingChoices, getCurrentSessionItem } from './sessionEngine.js';
import { getCandidateBySlug, TOP_THREE_CANDIDATES } from '../data/designCandidates.js';
import { buildCompanionPayload } from './companionPresenter.js';

export const SDUI_SCHEMA_VERSION = 'uibuilder.v1';

export function buildSduiPayload(state) {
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
  const bankSummaryGrade = summarizeLearningBank(state.learningBank, state.grade);
  const bankSummaryAll = summarizeLearningBank(state.learningBank, null);
  const item = getCurrentSessionItem(state);
  const session = state.session;

  let card = null;
  if (item && session && !session.finished) {
    const attempt = session.attempt;
    const isReading = state.mode === 'reading';
    const revealTarget = attempt.status === 'correct' || attempt.status === 'gave_up';
    const sentenceRaw = isReading ? item.readingSentence : item.writingSentence;
    const sentenceEn = isReading ? item.readingSentenceEn : item.writingSentenceEn;
    const effectiveGrade = session.source === 'reinforcement' ? item.grade : state.grade;

    const tokenized = tokenizeSentenceForGrade(sentenceRaw, {
      learnerGrade: effectiveGrade,
      mode: state.mode,
      revealTarget,
    });

    const readingPrompt = getReadingPromptForItem(item);
    const writingTargets = getWritingTargetsForItem(item);
    const activeTarget = getActiveTargetForItem(item, state.mode, tokenized.tokens);

    card = {
      itemId: item.id,
      itemGrade: item.grade,
      mode: state.mode,
      vocab: item.vocab,
      reading: item.reading,
      vocabMeaningEn: item.vocabMeaningEn,
      targetSurface: activeTarget.targetSurface,
      targetReading: activeTarget.targetReading,
      targetMeaningEn: activeTarget.targetMeaningEn,
      kanjiNotes: activeTarget.kanjiNotes,
      sentence: {
        tokens: tokenized.tokens,
        stats: tokenized.stats,
        effectiveGrade,
        furiganaRuleLabel: `Auto-furigana for kanji above Grade ${effectiveGrade} (MEXT 2020)`,
      },
      hint: {
        visible: attempt.hintVisible,
        usedHint: attempt.usedHint,
        sentenceEn,
        vocabMeaningEn: activeTarget.targetMeaningEn,
        targetSurface: activeTarget.targetSurface,
        targetReading: activeTarget.targetReading,
        buttonLabel: attempt.hintVisible ? 'English Hint Shown' : 'Hint (English)',
      },
      readingExercise: isReading
        ? {
            targetSurface: readingPrompt.targetSurface,
            expectedReading: readingPrompt.expectedReading,
            choiceHintVisible: Boolean(attempt.choiceHintVisible),
            choiceHintButtonLabel: attempt.choiceHintVisible ? '4-Choice Hint Shown' : 'Hint (4 Choices)',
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
            },
            boxes: writingTargets.map((target, idx) => ({
              boxIndex: idx,
              char: target.char,
              grade: target.grade,
              strokeCount: target.strokes?.strokeCount || 0,
              strokeData: target.strokes,
              revealed: revealTarget,
              showTeacherOverlay: Boolean(
                (attempt.status !== 'pending' && attempt.writingResult?.boxes?.[idx]?.userStrokeCount > 0) ||
                  attempt.showStrokeOrderDemo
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
        feedbackEn: attempt.feedbackEn,
        canAdvance: attempt.status === 'correct' || attempt.status === 'gave_up',
      },
    };
  }

  const enrichedBankEntries = bankSummaryAll.entries.map((entry) => {
    const it = getItemById(entry.itemId);
    const activeTarget = it ? getActiveTargetForItem(it, entry.mode) : null;
    return {
      ...entry,
      vocab: activeTarget?.targetSurface || it?.vocab || entry.itemId,
      reading: activeTarget?.targetReading || it?.reading || '',
      vocabMeaningEn: activeTarget?.targetMeaningEn || it?.vocabMeaningEn || '',
    };
  });

  const companion = buildCompanionPayload(state, { session, card });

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
    datasetMeta: getMextDatasetMeta(),
    preferences: {
      grade: state.grade,
      mode: state.mode,
      source: state.source,
      handPreference: state.handPreference,
      pencilOnly: state.pencilOnly,
      companionMode: companion.mode,
    },
    companion,
    grades: allGrades,
    activeGradeMeta: gradeMeta,
    sessionProgress: session
      ? {
          source: session.source,
          isReinforcement: session.source === 'reinforcement',
          currentIndex: session.currentIndex,
          totalItems: session.queueItemIds.length,
          completedCount: session.completedCount,
          cleanCorrectCount: session.cleanCorrectCount,
          hintedCount: session.hintedCount,
          giveUpCount: session.giveUpCount,
          skipCount: session.skipCount,
          finished: session.finished,
          completionSummaryEn:
            session.source === 'reinforcement'
              ? `Finished ${session.queueItemIds.length} reinforcement ${state.mode} items.`
              : `Finished ${session.queueItemIds.length} ${state.mode} items for ${gradeMeta.labelEn}.`,
        }
      : null,
    card,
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
