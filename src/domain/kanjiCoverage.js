/**
 * Single-responsibility domain module: Per-Grade MEXT Kanji Mastery & Weak-Kanji Coverage Analyzer.
 *
 * Maps all 1,026 official MEXT 2020 elementary kanji (Grades 1–6) against learner progress,
 * separating **音読み (On-yomi)**, **訓読み (Kun-yomi)**, and **書き (Writing)** mastery & weak areas:
 *  - `weak`     : Currently active in `learningBank` (flagged by mistake/hint/give-up/skip)
 *  - `mastered` : Studied & cleanly mastered (and not currently weak)
 *  - `studied`  : Appeared in a study session (attempted/seen, neither weak nor fully mastered)
 *  - `unseen`   : Not yet seen in a study session
 */

import {
  VALID_GRADES,
  getAllCurriculumItems,
  getAllSecondaryItems,
  getGradeSummary,
  getKanjiMextGrade,
  getMextKanjiForGrade,
  getReadingPromptForItem,
  getWritingTargetsForItem,
  isKanjiCharacter,
} from './curriculum.js';
import {
  getKanjiCharsForTrackLevel,
  getTrackLevelSummary,
  getTrackLevels,
  sanitizeLearningTrack,
} from './learningTracks.js';
import { getActiveTargetForItem } from './furiganaTokenizer.js';
import { getOkuriganaForItemId } from '../data/kunyomiOkurigana.js';
import { makeBankKey } from './reinforcementEngine.js';

/**
 * Linguistically verified reading classification (`on` = 音読み, `kun` = 訓読み)
 * for the base 72 curriculum reading items across MEXT Grades 1–6
 * (expansion items declare `readingKind` explicitly).
 */
export const KUNYOMI_ITEM_IDS = Object.freeze(
  new Set([
    // Grade 1: 花火, 山川, 青空, 右手, 白玉, 子犬, 入口
    'g1-03',
    'g1-04',
    'g1-05',
    'g1-08',
    'g1-09',
    'g1-10',
    'g1-11',
    // Grade 2: 春 (はる), 友 (とも), 海風, 星空, 雪国
    'g2-04',
    'g2-06',
    'g2-09',
    'g2-10',
    'g2-12',
    // Grade 3: 橋 (はし)
    'g3-08',
    // Grade 4: 大阪, 沖縄
    'g4-05',
    'g4-06',
    // Grade 6: 宝物 (たからもの)
    'g6-09',
  ])
);

export function getReadingKindForItem(item) {
  if (!item || typeof item.id !== 'string') return 'on';
  if (item.readingKind === 'kun' || item.readingKind === 'on') return item.readingKind;
  return KUNYOMI_ITEM_IDS.has(item.id) ? 'kun' : 'on';
}

function buildCharToItemsIndex() {
  const index = new Map();
  for (const item of [...getAllCurriculumItems(), ...getAllSecondaryItems()]) {
    const readingPrompt = getReadingPromptForItem(item);
    const readingTarget = getActiveTargetForItem(item, 'reading');
    const writingTargets = getWritingTargetsForItem(item);
    const readingKind = getReadingKindForItem(item);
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
        if (!item.readingTargetOverride) readingChars.add(ch);
        if (!item.writingTargetOverride) writingChars.add(ch);
      }
    }

    const allChars = new Set([...readingChars, ...writingChars]);
    for (const ch of allChars) {
      if (!index.has(ch)) index.set(ch, []);
      index.get(ch).push({
        item,
        readingSurface: readingPrompt?.targetSurface || item.vocab,
        readingExpected: readingPrompt?.expectedReading || item.reading,
        readingOkurigana: readingKind === 'kun' ? getOkuriganaForItemId(item.id) : '',
        readingMeaningEn: readingTarget?.targetMeaningEn || item.vocabMeaningEn || null,
        readingKind,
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

function summarizeModeForChar(
  itemRefs,
  mode,
  { studiedSet, masteredIds, learningBank, readingKindFilter = null }
) {
  let hasItems = false;
  let hasActiveWeak = false;
  let hasMastered = false;
  let hasStudied = false;
  let wrongCount = 0;
  let hintCount = 0;
  let giveUpCount = 0;
  let skipCount = 0;
  let cleanStreak = 0;
  let weakItemId = null;
  const words = [];

  for (const ref of itemRefs) {
    if (mode === 'reading') {
      if (!ref.hasReading) continue;
      if (readingKindFilter && ref.readingKind !== readingKindFilter) continue;
    } else if (!ref.hasWriting) {
      continue;
    }

    hasItems = true;
    const stepKey = `${mode}:${ref.item.id}`;
    const bankKey = makeBankKey(ref.item.id, mode);
    const bankEntry = learningBank?.[bankKey] || null;
    const isMastered = Boolean(masteredIds?.[stepKey]);
    const isSeen = studiedSet.has(stepKey) || isMastered || Boolean(bankEntry);
    const isWeak = Boolean(bankEntry && bankEntry.status === 'active');

    if (isSeen) hasStudied = true;
    if (isMastered) hasMastered = true;
    if (bankEntry) {
      wrongCount += bankEntry.wrongCount || 0;
      hintCount += bankEntry.hintCount || 0;
      giveUpCount += bankEntry.giveUpCount || 0;
      skipCount += bankEntry.skipCount || 0;
      if (isWeak) {
        hasActiveWeak = true;
        cleanStreak = Math.max(cleanStreak, bankEntry.cleanStreak || 0);
        if (!weakItemId) weakItemId = ref.item.id;
      }
    }

    words.push({
      itemId: ref.item.id,
      vocab: ref.readingSurface,
      readingJa: ref.readingExpected,
      okurigana: ref.readingOkurigana || '',
      meaningEn: ref.readingMeaningEn || ref.item.vocabMeaningEn || null,
      status: isWeak ? 'weak' : isMastered ? 'mastered' : isSeen ? 'studied' : 'unseen',
    });
  }

  const status = hasActiveWeak
    ? 'weak'
    : hasMastered
      ? 'mastered'
      : hasStudied
        ? 'studied'
        : 'unseen';

  return {
    hasItems,
    status,
    wrongCount,
    hintCount,
    giveUpCount,
    skipCount,
    cleanStreak,
    weakItemId,
    words,
  };
}

function buildCharGroupCoverage(
  chars,
  {
    grade = null,
    level = null,
    shortJa,
    shortEn = null,
    labelJa,
    labelEn = null,
    studiedSet,
    masteredIds,
    learningBank,
    filterByGrade = false,
    elemOnly = false,
    secondaryOnly = false,
  }
) {
  const kanji = [];
  let studiedCount = 0;
  let masteredCount = 0;
  let weakCount = 0;
  let unseenCount = 0;
  let inCurriculumCount = 0;

  const onyomiSummary = { inPool: 0, studied: 0, mastered: 0, weak: 0 };
  const kunyomiSummary = { inPool: 0, studied: 0, mastered: 0, weak: 0 };

  for (const ch of chars) {
    const rawRefs = CHAR_TO_ITEMS_INDEX.get(ch) || [];
    const scopedRefs = secondaryOnly
      ? rawRefs.filter((r) => r.item.grade >= 7 && (r.item.targetKanji || []).includes(ch))
      : elemOnly
        ? rawRefs.filter((r) => r.item.grade <= 6)
        : rawRefs;
    const effectiveCharGrade = grade ?? getKanjiMextGrade(ch) ?? 7;
    const gradeRefs = filterByGrade
      ? scopedRefs.filter((r) => r.item.grade === effectiveCharGrade)
      : scopedRefs;
    const activeRefs = gradeRefs.length > 0 ? gradeRefs : scopedRefs;
    const inCurriculum = activeRefs.length > 0;
    if (inCurriculum) inCurriculumCount += 1;

    const reading = summarizeModeForChar(activeRefs, 'reading', {
      studiedSet,
      masteredIds,
      learningBank,
    });
    const onyomi = summarizeModeForChar(activeRefs, 'reading', {
      studiedSet,
      masteredIds,
      learningBank,
      readingKindFilter: 'on',
    });
    const kunyomi = summarizeModeForChar(activeRefs, 'reading', {
      studiedSet,
      masteredIds,
      learningBank,
      readingKindFilter: 'kun',
    });
    const writing = summarizeModeForChar(activeRefs, 'writing', {
      studiedSet,
      masteredIds,
      learningBank,
    });

    if (onyomi.hasItems) onyomiSummary.inPool += 1;
    if (onyomi.status !== 'unseen') onyomiSummary.studied += 1;
    if (onyomi.status === 'mastered') onyomiSummary.mastered += 1;
    if (onyomi.status === 'weak') onyomiSummary.weak += 1;

    if (kunyomi.hasItems) kunyomiSummary.inPool += 1;
    if (kunyomi.status !== 'unseen') kunyomiSummary.studied += 1;
    if (kunyomi.status === 'mastered') kunyomiSummary.mastered += 1;
    if (kunyomi.status === 'weak') kunyomiSummary.weak += 1;

    const isWeak =
      onyomi.status === 'weak' ||
      kunyomi.status === 'weak' ||
      reading.status === 'weak' ||
      writing.status === 'weak';

    // A kanji is fully `mastered` (できた) ONLY when EVERY applicable dimension
    // (On-yomi if available, Kun-yomi if available, and Writing if available) is mastered.
    // Otherwise, if any dimension has been studied/mastered without being weak, it is `studied` (習得途中).
    const requiredDimensions = [];
    if (onyomi.hasItems) requiredDimensions.push(onyomi.status);
    if (kunyomi.hasItems) requiredDimensions.push(kunyomi.status);
    if (writing.hasItems) requiredDimensions.push(writing.status);

    const isMastered =
      !isWeak &&
      requiredDimensions.length > 0 &&
      requiredDimensions.every((st) => st === 'mastered');
    const isStudied =
      isWeak ||
      isMastered ||
      onyomi.status !== 'unseen' ||
      kunyomi.status !== 'unseen' ||
      reading.status !== 'unseen' ||
      writing.status !== 'unseen';

    const status = isWeak
      ? 'weak'
      : isMastered
        ? 'mastered'
        : isStudied
          ? 'studied'
          : 'unseen';

    const masteredDimensionCount = requiredDimensions.filter((st) => st === 'mastered').length;
    const totalDimensionCount = requiredDimensions.length;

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
      grade: effectiveCharGrade,
      level: level || String(effectiveCharGrade),
      status,
      inCurriculum,
      readingStatus: reading.status,
      writingStatus: writing.status,
      onyomiStatus: onyomi.status,
      onyomiHasItems: onyomi.hasItems,
      onyomiWords: onyomi.words,
      kunyomiStatus: kunyomi.status,
      kunyomiHasItems: kunyomi.hasItems,
      kunyomiWords: kunyomi.words,
      masteredDimensionCount,
      totalDimensionCount,
      wrongCount: reading.wrongCount + writing.wrongCount,
      hintCount: reading.hintCount + writing.hintCount,
      giveUpCount: reading.giveUpCount + writing.giveUpCount,
      skipCount: reading.skipCount + writing.skipCount,
      weakScore,
      vocab: sampleRef ? (sampleRef.hasReading ? sampleRef.readingSurface : sampleRef.item.vocab) : null,
      readingJa: sampleRef ? (sampleRef.hasReading ? sampleRef.readingExpected : sampleRef.item.reading) : null,
      okurigana: sampleRef ? sampleRef.readingOkurigana || '' : '',
      readingKind: sampleRef ? sampleRef.readingKind : null,
      meaningEn: sampleRef
        ? sampleRef.hasReading
          ? sampleRef.readingMeaningEn
          : sampleRef.item.vocabMeaningEn || null
        : null,
      practiceItemId,
      practiceMode,
    });
  }

  const weakKanji = kanji
    .filter((k) => k.status === 'weak')
    .sort((a, b) => b.weakScore - a.weakScore || a.char.localeCompare(b.char, 'ja'));

  const inProgressKanji = kanji
    .filter((k) => k.status === 'studied')
    .sort(
      (a, b) =>
        b.masteredDimensionCount - a.masteredDimensionCount ||
        a.char.localeCompare(b.char, 'ja')
    );

  const masteredKanji = kanji.filter((k) => k.status === 'mastered');

  return {
    grade: grade ?? null,
    level: level || String(grade ?? ''),
    shortJa,
    shortEn: shortEn || shortJa,
    labelJa,
    labelEn: labelEn || labelJa,
    mextTotal: chars.length,
    inCurriculumCount,
    studiedCount,
    inProgressCount: inProgressKanji.length,
    masteredCount,
    weakCount,
    unseenCount,
    onyomiSummary,
    kunyomiSummary,
    weakKanji,
    inProgressKanji,
    masteredKanji,
    kanji,
  };
}

function buildGradeCoverage(grade, { studiedSet, masteredIds, learningBank }) {
  const mextChars = getMextKanjiForGrade(grade);
  const meta = getGradeSummary(grade);
  return buildCharGroupCoverage(mextChars, {
    grade,
    level: String(grade),
    shortJa: meta.shortJa,
    shortEn: `G${grade}`,
    labelJa: meta.labelJa,
    labelEn: `Grade ${grade}`,
    studiedSet,
    masteredIds,
    learningBank,
    filterByGrade: true,
    elemOnly: true,
  });
}

/**
 * Computes full Grades 1–6 MEXT kanji mastery & weak-kanji coverage (split by 音読み / 訓読み / 書き).
 */
export function buildKanjiCoverage(state) {
  const studiedSet = collectStudiedStepSet(state);
  const masteredIds = state?.masteredIds || {};
  const learningBank = state?.learningBank || {};

  const byGrade = {};
  let totalMext = 0;
  let totalStudied = 0;
  let totalInProgress = 0;
  let totalMastered = 0;
  let totalWeak = 0;
  let totalInCurriculum = 0;
  const totalOnyomi = { studied: 0, mastered: 0, weak: 0 };
  const totalKunyomi = { studied: 0, mastered: 0, weak: 0 };

  for (const g of VALID_GRADES) {
    const summary = buildGradeCoverage(g, { studiedSet, masteredIds, learningBank });
    byGrade[g] = summary;
    totalMext += summary.mextTotal;
    totalStudied += summary.studiedCount;
    totalInProgress += summary.inProgressCount;
    totalMastered += summary.masteredCount;
    totalWeak += summary.weakCount;
    totalInCurriculum += summary.inCurriculumCount;
    totalOnyomi.studied += summary.onyomiSummary.studied;
    totalOnyomi.mastered += summary.onyomiSummary.mastered;
    totalOnyomi.weak += summary.onyomiSummary.weak;
    totalKunyomi.studied += summary.kunyomiSummary.studied;
    totalKunyomi.mastered += summary.kunyomiSummary.mastered;
    totalKunyomi.weak += summary.kunyomiSummary.weak;
  }

  return {
    totals: {
      mextTotal: totalMext,
      inCurriculumCount: totalInCurriculum,
      studiedCount: totalStudied,
      inProgressCount: totalInProgress,
      masteredCount: totalMastered,
      weakCount: totalWeak,
      unseenCount: Math.max(0, totalMext - totalStudied),
      onyomi: totalOnyomi,
      kunyomi: totalKunyomi,
    },
    byGrade,
  };
}

/**
 * Computes kanji mastery & weak-kanji coverage for any registered learning track
 * (`mext-elem` -> levels '1'..'6', `jlpt` -> levels 'N5'..'N2').
 * Mastery is automatically shared across tracks via character-level item keys.
 */
export function buildTrackKanjiCoverage(state, { trackId = 'jlpt' } = {}) {
  const safeTrack = sanitizeLearningTrack(trackId);
  if (safeTrack === 'mext-elem') {
    const mext = buildKanjiCoverage(state);
    const byLevel = {};
    for (const g of VALID_GRADES) {
      byLevel[String(g)] = mext.byGrade[g];
    }
    return {
      trackId: 'mext-elem',
      levels: VALID_GRADES.map(String),
      totals: mext.totals,
      byLevel,
      byGrade: mext.byGrade,
    };
  }

  const studiedSet = collectStudiedStepSet(state);
  const masteredIds = state?.masteredIds || {};
  const learningBank = state?.learningBank || {};
  const levels = getTrackLevels(safeTrack);
  const byLevel = {};

  let totalKanji = 0;
  let totalStudied = 0;
  let totalInProgress = 0;
  let totalMastered = 0;
  let totalWeak = 0;
  let totalInCurriculum = 0;
  const totalOnyomi = { studied: 0, mastered: 0, weak: 0 };
  const totalKunyomi = { studied: 0, mastered: 0, weak: 0 };

  for (const lv of levels) {
    const chars = getKanjiCharsForTrackLevel(safeTrack, lv);
    const meta = getTrackLevelSummary(safeTrack, lv);
    const summary = buildCharGroupCoverage(chars, {
      grade: null,
      level: lv,
      shortJa: meta.shortJa,
      shortEn: meta.shortEn,
      labelJa: meta.labelJa,
      labelEn: meta.labelEn,
      studiedSet,
      masteredIds,
      learningBank,
      filterByGrade: false,
      elemOnly: safeTrack === 'jlpt',
      secondaryOnly: safeTrack === 'mext-sec',
    });
    byLevel[lv] = summary;
    totalKanji += summary.mextTotal;
    totalStudied += summary.studiedCount;
    totalInProgress += summary.inProgressCount;
    totalMastered += summary.masteredCount;
    totalWeak += summary.weakCount;
    totalInCurriculum += summary.inCurriculumCount;
    totalOnyomi.studied += summary.onyomiSummary.studied;
    totalOnyomi.mastered += summary.onyomiSummary.mastered;
    totalOnyomi.weak += summary.onyomiSummary.weak;
    totalKunyomi.studied += summary.kunyomiSummary.studied;
    totalKunyomi.mastered += summary.kunyomiSummary.mastered;
    totalKunyomi.weak += summary.kunyomiSummary.weak;
  }

  return {
    trackId: safeTrack,
    levels,
    totals: {
      mextTotal: totalKanji,
      inCurriculumCount: totalInCurriculum,
      studiedCount: totalStudied,
      inProgressCount: totalInProgress,
      masteredCount: totalMastered,
      weakCount: totalWeak,
      unseenCount: Math.max(0, totalKanji - totalStudied),
      onyomi: totalOnyomi,
      kunyomi: totalKunyomi,
    },
    byLevel,
  };
}
