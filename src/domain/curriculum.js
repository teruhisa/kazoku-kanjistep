/**
 * Single-responsibility domain module: MEXT Elementary (Grades 1–6, 1,026 kanji) + Secondary Jōyō (+1,110 kanji = 2,136 total) Catalog.
 * Keeps `getAllCurriculumItems()` strictly Elementary (1,026 kanji) for backwards compatibility while resolving all 2,136 Jōyō kanji & strokes.
 */

import { CURRICULUM_ITEMS, GRADE_METADATA } from '../data/curriculumItems.js';
import { SECONDARY_CURRICULUM_ITEMS } from '../data/secondaryJoyoItems.js';
import mextData from '../data/mextGrades.js';
import strokeData from '../data/kanjiStrokes.js';
import secondaryStrokeData from '../data/secondaryKanjiStrokes.js';

const ITEMS_BY_ID = new Map([
  ...CURRICULUM_ITEMS.map((item) => [item.id, item]),
  ...SECONDARY_CURRICULUM_ITEMS.map((item) => [item.id, item]),
]);
const SECONDARY_STROKE_CACHE = new Map();

function extractStrokeStartPoint(pathD) {
  const match = String(pathD || '').match(/^[Mm]\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/);
  if (!match) return { x: 54.5, y: 54.5 };
  return {
    x: Math.round(Number(match[1]) * 10) / 10,
    y: Math.round(Number(match[2]) * 10) / 10,
  };
}
const ITEMS_BY_GRADE = new Map();
for (const item of CURRICULUM_ITEMS) {
  if (!ITEMS_BY_GRADE.has(item.grade)) ITEMS_BY_GRADE.set(item.grade, []);
  ITEMS_BY_GRADE.get(item.grade).push(item);
}
for (const [g, list] of ITEMS_BY_GRADE.entries()) {
  ITEMS_BY_GRADE.set(g, Object.freeze(list));
}

export const MIN_GRADE = 1;
export const MAX_GRADE = 6;
export const VALID_GRADES = Object.freeze([1, 2, 3, 4, 5, 6]);

export function parseStrictInteger(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : Number.NaN;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) ? parsed : Number.NaN;
    }
  }
  return Number.NaN;
}

export function clampElementaryGrade(grade) {
  const n = parseStrictInteger(grade);
  if (!Number.isInteger(n) || n < MIN_GRADE || n > MAX_GRADE) {
    return MIN_GRADE;
  }
  return n;
}

export function isValidElementaryGrade(grade) {
  const n = parseStrictInteger(grade);
  return Number.isInteger(n) && n >= MIN_GRADE && n <= MAX_GRADE;
}

/**
 * Returns the official MEXT 2020 elementary grade (1–6) for a kanji character,
 * or null if the character is middle school (Grade 7+) / non-elementary / non-kanji.
 */
export function getKanjiMextGrade(char) {
  if (!char || typeof char !== 'string' || !Object.hasOwn(mextData.kanjiToGrade, char)) {
    return null;
  }
  const g = mextData.kanjiToGrade[char];
  return Number.isInteger(g) ? g : null;
}

export function isKanjiCharacter(char) {
  return typeof char === 'string' && /[\u4e00-\u9faf\u3400-\u4dbf]/.test(char);
}

/**
 * Computes the highest MEXT grade required to read a Japanese string without furigana.
 * Any kanji outside elementary Grades 1–6 is treated as grade 7 (middle school+).
 */
export function getMaxKanjiGradeInSpan(text) {
  let maxGrade = 0;
  for (const ch of text) {
    if (!isKanjiCharacter(ch)) continue;
    const g = getKanjiMextGrade(ch);
    const effective = g === null ? 7 : g;
    if (effective > maxGrade) maxGrade = effective;
  }
  return maxGrade;
}

export function getGradeSummary(grade) {
  const g = clampElementaryGrade(grade);
  const meta = GRADE_METADATA[g];
  const items = getItemsForGrade(g);
  return {
    ...meta,
    practiceItemCount: items.length,
    mextKanjiCount: mextData.counts[String(g)],
    sampleKanji: mextData.byGrade[String(g)].slice(0, 12),
  };
}

export function getAllGradeSummaries() {
  return VALID_GRADES.map((g) => getGradeSummary(g));
}

export function getMextKanjiForGrade(grade) {
  const g = clampElementaryGrade(grade);
  return [...(mextData.byGrade[String(g)] || [])];
}

export function getItemsForGrade(grade) {
  const g = clampElementaryGrade(grade);
  return ITEMS_BY_GRADE.get(g) || [];
}

export function getAllCurriculumItems() {
  return CURRICULUM_ITEMS;
}

export function getAllSecondaryItems() {
  return SECONDARY_CURRICULUM_ITEMS;
}

export function getAllPracticeItems() {
  return [...CURRICULUM_ITEMS, ...SECONDARY_CURRICULUM_ITEMS];
}

export function getItemById(itemId) {
  return ITEMS_BY_ID.get(itemId) || null;
}

/**
 * Returns the exact list of kanji characters the learner should write for a given item.
 */
export function getWritingTargetsForItem(item) {
  if (!item) return [];
  const chars = item.writingTargetOverride || item.targetKanji;
  return chars.map((ch) => ({
    char: ch,
    grade: getKanjiMextGrade(ch),
    strokes: getStrokeDataForChar(ch),
  }));
}

export function getReadingPromptForItem(item) {
  if (!item) return null;
  const expectedReading = item.readingOverride || item.reading;
  const distractors = item.distractorOverride || item.distractorReadings;
  const targetSurface = item.readingTargetOverride || item.vocab;
  const extraAccepted =
    !item.readingOverride && Array.isArray(item.acceptedReadings) ? item.acceptedReadings : [];
  const acceptedReadings = Array.from(new Set([expectedReading, ...extraAccepted].filter(Boolean)));
  return {
    targetSurface,
    expectedReading,
    acceptedReadings,
    distractors,
  };
}

export function getStrokeDataForChar(char) {
  if (typeof char !== 'string' || !char) return null;
  if (Object.hasOwn(strokeData.characters, char)) {
    return strokeData.characters[char];
  }
  if (SECONDARY_STROKE_CACHE.has(char)) {
    return SECONDARY_STROKE_CACHE.get(char);
  }
  const secPaths = secondaryStrokeData?.paths;
  if (secPaths && Object.hasOwn(secPaths, char) && Array.isArray(secPaths[char])) {
    const rawPaths = secPaths[char];
    const inflated = {
      char,
      unicode: char.codePointAt(0).toString(16).padStart(5, '0'),
      viewBox: '0 0 109 109',
      strokeCount: rawPaths.length,
      strokes: rawPaths.map((d, idx) => {
        const start = extractStrokeStartPoint(d);
        return {
          index: idx + 1,
          d,
          startX: start.x,
          startY: start.y,
        };
      }),
    };
    SECONDARY_STROKE_CACHE.set(char, inflated);
    return inflated;
  }
  return null;
}

export function getMextDatasetMeta() {
  const secondaryCount = secondaryStrokeData?.count || 0;
  return {
    schema: mextData.schema,
    source: mextData.source,
    totalElementaryKanji: mextData.total,
    secondaryKanjiCount: secondaryCount,
    totalJoyoKanji: mextData.total + secondaryCount,
    countsByGrade: mextData.counts,
    strokeAttribution: strokeData.attribution,
    strokeAttributionJa: '書き順データ：KanjiVG（CC BY-SA 3.0）',
    strokeCharacterCount: strokeData.count,
    totalStrokeCharacterCount: strokeData.count + secondaryCount,
  };
}
