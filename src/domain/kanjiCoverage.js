/**
 * Single-responsibility domain module: Per-Grade MEXT Kanji Mastery & Weak-Kanji Coverage Analyzer.
 *
 * Maps all 1,026 official MEXT 2020 elementary kanji (Grades 1–6) against learner progress:
 *  - `weak`     : Currently active in `learningBank` (flagged by mistake/hint/give-up/skip)
 *  - `mastered` : Studied & cleanly mastered (and not currently weak)
 *  - `studied`  : Appeared in a study session (attempted/seen, neither weak nor fully mastered)
 *  - `unseen`   : Not yet seen in a study session (also notes `inCurriculum` practice pool status)
 */

import {
  VALID_GRADES,
  getAllCurriculumItems,
  getGradeSummary,
  getMextKanjiForGrade,
  getReadingPromptForItem,
  getWritingTargetsForItem,
  isKanjiCharacter,
} from './curriculum.js';
import { makeBankKey } from './reinforcementEngine.js';

function buildCharToItemsIndex() {
  const index = new Map();
  for (const item of getAllCurriculumItems()) {
    const readingPrompt = getReadingPromptForItem(item);
    const writingTargets = getWritingTargetsForItem(item);
    const readingChars = new Set();
    const writingChars = new Set();

    for (const ch of String(readingPrompt?.targetSurface || item.vocab || '')) {
      if (isKanjiCharacter(ch)) readingChars.add(ch);
    }
    for (const t of writingTargets) {
      if (isKanjiCharacter(t.char)) writingChars.add(t.char);
    }
    for (const ch of item.targetKanji || []) {
      if (isKanjiCharacter(ch)) {
        readingChars.add(ch);
        writingChars.add(ch);
      }
    }

    const allChars = new Set([...readingChars, ...writingChars]);
    for (const ch of allChars) {
      if (!index.has(ch)) index.set(ch, []);
      index.get(ch).push({
        item,
        readingSurface: readingPrompt?.targetSurface || item.vocab,
        readingExpected: readingPrompt?.expectedReading || item.reading,
        hasReading: readingChars.has(ch),
        hasWriting: writingChars.has(ch),
      });
    }
  }
  return index;
}

const CHAR_TO_ITEMS_INDEX = buildCharToItemsIndex();

function collectStudiedStepSet(state) {
  const studied = new Set();
  if (state?.studiedSteps && typeof state.studiedSteps === 'object') {
    for (const [k, v] of Object.entries(state.studiedSteps)) {
      if (v === true) studied.add(k);
    }
  }
  if (state?.masteredIds && typeof state.masteredIds === 'object') {
    for (const [k, v] of Object.entries(state.masteredIds)) {
      if (v === true) studied.add(k);
    }
  }
  if (state?.learningBank && typeof state.learningBank === 'object') {
    for (const [k, entry] of Object.entries(state.learningBank)) {
      if (entry && typeof entry === 'object') {
        studied.add(k);
      }
    }
  }
  const practicedKeys = state?.dailyProgress?.practicedStepKeys;
  if (Array.isArray(practicedKeys)) {
    for (const k of practicedKeys) {
      if (typeof k === 'string') studied.add(k);
    }
  }
  return studied;
}

function summarizeModeForChar(itemRefs, mode, { studiedSet, masteredIds, learningBank }) {
  let hasActiveWeak = false;
  let hasMastered = false;
  let hasStudied = false;
  let wrongCount = 0;
  let hintCount = 0;
  let giveUpCount = 0;
  let skipCount = 0;
  let cleanStreak = 0;
  let weakItemId = null;

  for (const ref of itemRefs) {
    if (mode === 'reading' && !ref.hasReading) continue;
    if (mode === 'writing' && !ref.hasWriting) continue;
    const stepKey = `${mode}:${ref.item.id}`;
    const bankKey = makeBankKey(ref.item.id, mode);
    const bankEntry = learningBank?.[bankKey] || null;
    const isMastered = Boolean(masteredIds?.[stepKey]);
    const isSeen = studiedSet.has(stepKey) || isMastered || Boolean(bankEntry);

    if (isSeen) hasStudied = true;
    if (isMastered) hasMastered = true;
    if (bankEntry) {
      wrongCount += bankEntry.wrongCount || 0;
      hintCount += bankEntry.hintCount || 0;
      giveUpCount += bankEntry.giveUpCount || 0;
      skipCount += bankEntry.skipCount || 0;
      if (bankEntry.status === 'active') {
        hasActiveWeak = true;
        cleanStreak = Math.max(cleanStreak, bankEntry.cleanStreak || 0);
        if (!weakItemId) weakItemId = ref.item.id;
      }
    }
  }

  const status = hasActiveWeak
    ? 'weak'
    : hasMastered
      ? 'mastered'
      : hasStudied
        ? 'studied'
        : 'unseen';

  return {
    status,
    wrongCount,
    hintCount,
    giveUpCount,
    skipCount,
    cleanStreak,
    weakItemId,
  };
}

function buildGradeCoverage(grade, { studiedSet, masteredIds, learningBank }) {
  const mextChars = getMextKanjiForGrade(grade);
  const meta = getGradeSummary(grade);

  const kanji = [];
  let studiedCount = 0;
  let masteredCount = 0;
  let weakCount = 0;
  let unseenCount = 0;
  let inCurriculumCount = 0;

  for (const ch of mextChars) {
    const refs = CHAR_TO_ITEMS_INDEX.get(ch) || [];
    const gradeRefs = refs.filter((r) => r.item.grade === grade);
    const activeRefs = gradeRefs.length > 0 ? gradeRefs : refs;
    const inCurriculum = activeRefs.length > 0;
    if (inCurriculum) inCurriculumCount += 1;

    const reading = summarizeModeForChar(activeRefs, 'reading', {
      studiedSet,
      masteredIds,
      learningBank,
    });
    const writing = summarizeModeForChar(activeRefs, 'writing', {
      studiedSet,
      masteredIds,
      learningBank,
    });

    const isWeak = reading.status === 'weak' || writing.status === 'weak';
    const isMastered = !isWeak && (reading.status === 'mastered' || writing.status === 'mastered');
    const isStudied =
      isWeak || isMastered || reading.status === 'studied' || writing.status === 'studied';

    const status = isWeak
      ? 'weak'
      : isMastered
        ? 'mastered'
        : isStudied
          ? 'studied'
          : 'unseen';

    if (isStudied) studiedCount += 1;
    if (status === 'mastered') masteredCount += 1;
    else if (status === 'weak') weakCount += 1;
    else if (status === 'unseen') unseenCount += 1;

    const weakScore =
      (reading.wrongCount + writing.wrongCount) * 3 +
      (reading.giveUpCount + writing.giveUpCount) * 4 +
      (reading.skipCount + writing.skipCount) * 3 +
      (reading.hintCount + writing.hintCount) * 2;

    const sampleRef = activeRefs[0] || null;
    const practiceItemId = reading.weakItemId || writing.weakItemId || sampleRef?.item?.id || null;
    const practiceMode =
      writing.status === 'weak'
        ? 'writing'
        : reading.status === 'weak'
          ? 'reading'
          : sampleRef?.hasWriting
            ? 'writing'
            : 'reading';

    kanji.push({
      char: ch,
      grade,
      status,
      inCurriculum,
      readingStatus: reading.status,
      writingStatus: writing.status,
      wrongCount: reading.wrongCount + writing.wrongCount,
      hintCount: reading.hintCount + writing.hintCount,
      giveUpCount: reading.giveUpCount + writing.giveUpCount,
      skipCount: reading.skipCount + writing.skipCount,
      weakScore,
      vocab: sampleRef ? sampleRef.readingSurface : null,
      readingJa: sampleRef ? sampleRef.readingExpected : null,
      meaningEn: sampleRef ? sampleRef.item.vocabMeaningEn : null,
      practiceItemId,
      practiceMode,
    });
  }

  const weakKanji = kanji
    .filter((k) => k.status === 'weak')
    .sort((a, b) => b.weakScore - a.weakScore || a.char.localeCompare(b.char, 'ja'));

  return {
    grade,
    shortJa: meta.shortJa,
    labelJa: meta.labelJa,
    mextTotal: mextChars.length,
    inCurriculumCount,
    studiedCount,
    masteredCount,
    weakCount,
    unseenCount,
    weakKanji,
    kanji,
  };
}

/**
 * Computes full Grades 1–6 MEXT kanji mastery & weak-kanji coverage for Parent Mode.
 */
export function buildKanjiCoverage(state) {
  const studiedSet = collectStudiedStepSet(state);
  const masteredIds = state?.masteredIds || {};
  const learningBank = state?.learningBank || {};

  const byGrade = {};
  let totalMext = 0;
  let totalStudied = 0;
  let totalMastered = 0;
  let totalWeak = 0;
  let totalInCurriculum = 0;

  for (const g of VALID_GRADES) {
    const summary = buildGradeCoverage(g, { studiedSet, masteredIds, learningBank });
    byGrade[g] = summary;
    totalMext += summary.mextTotal;
    totalStudied += summary.studiedCount;
    totalMastered += summary.masteredCount;
    totalWeak += summary.weakCount;
    totalInCurriculum += summary.inCurriculumCount;
  }

  return {
    totals: {
      mextTotal: totalMext,
      inCurriculumCount: totalInCurriculum,
      studiedCount: totalStudied,
      masteredCount: totalMastered,
      weakCount: totalWeak,
      unseenCount: Math.max(0, totalMext - totalStudied),
    },
    byGrade,
  };
}
