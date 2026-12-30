/**
 * Single-responsibility domain module: Non-Overlapping Kanji Split & Chained Session Planner.
 *
 * Guarantees:
 *  1. For every elementary grade (1–6), Reading and Writing item halves share ZERO target kanji.
 *  2. Chained learning sessions combine both halves into a single continuous step queue
 *     supporting 3 selectable orders:
 *       - `reading_first`  : Reading section → Writing section
 *       - `writing_first`  : Writing section → Reading section
 *       - `interleaved`    : Alternating R, W, R, W…
 *  3. Optional `splitFlipped` swaps Set A / Set B so learners can practice every kanji
 *     in both modes across replays without ever overlapping inside a session.
 *  4. Preserves standalone `reading_only` and `writing_only` quick options.
 */

import { clampElementaryGrade, getItemById, getItemsForGrade } from './curriculum.js';

export const SESSION_ORDERS = Object.freeze([
  'reading_first',
  'writing_first',
  'interleaved',
  'reading_only',
  'writing_only',
]);

export const CHAINED_SESSION_ORDERS = Object.freeze([
  'reading_first',
  'writing_first',
  'interleaved',
]);

const SESSION_ORDER_SET = new Set(SESSION_ORDERS);
const CHAINED_ORDER_SET = new Set(CHAINED_SESSION_ORDERS);

export const AVAILABLE_SESSION_ORDERS = Object.freeze([
  Object.freeze({
    id: 'reading_first',
    labelJa: '読み→書き',
    labelEn: 'Read → Write',
    icon: '📖→✍️',
    chained: true,
  }),
  Object.freeze({
    id: 'writing_first',
    labelJa: '書き→読み',
    labelEn: 'Write → Read',
    icon: '✍️→📖',
    chained: true,
  }),
  Object.freeze({
    id: 'interleaved',
    labelJa: 'こうご',
    labelEn: 'Interleaved',
    icon: '🔀',
    chained: true,
  }),
]);

export function isValidSessionOrder(value) {
  return typeof value === 'string' && SESSION_ORDER_SET.has(value);
}

export function sanitizeSessionOrder(value, fallback = 'reading_first') {
  return isValidSessionOrder(value) ? value : fallback;
}

export function isChainedSessionOrder(order) {
  return typeof order === 'string' && CHAINED_ORDER_SET.has(order);
}

function getItemAllTargetKanji(item) {
  if (!item) return [];
  const chars = new Set();
  if (Array.isArray(item.targetKanji)) {
    for (const ch of item.targetKanji) {
      if (typeof ch === 'string' && ch) chars.add(ch);
    }
  }
  if (Array.isArray(item.writingTargetOverride)) {
    for (const ch of item.writingTargetOverride) {
      if (typeof ch === 'string' && ch) chars.add(ch);
    }
  }
  return [...chars];
}

/**
 * Deterministically partitions a grade's curriculum items into two balanced halves
 * (`setA` and `setB`) that share ZERO target kanji characters.
 *
 * Uses connected components over shared target kanji so any items sharing a kanji
 * (e.g. Grade 3 `運動`/`動物` sharing 動, Grade 4 `努力`/`協力` sharing 力) are always
 * kept in the same half, guaranteeing strict zero-overlap between Reading and Writing.
 */
export function partitionGradeItemsDisjoint(grade, { splitFlipped = false } = {}) {
  const safeGrade = clampElementaryGrade(grade);
  const items = getItemsForGrade(safeGrade);
  const n = items.length;
  const itemKanji = items.map((it) => getItemAllTargetKanji(it));

  // Build connected components of items sharing any target kanji
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      if (ra < rb) parent[rb] = ra;
      else parent[ra] = rb;
    }
  };

  const kanjiFirstOwner = new Map();
  for (let i = 0; i < n; i += 1) {
    for (const ch of itemKanji[i]) {
      if (kanjiFirstOwner.has(ch)) {
        union(kanjiFirstOwner.get(ch), i);
      } else {
        kanjiFirstOwner.set(ch, i);
      }
    }
  }

  // Group item indices by root component, preserving original curriculum order
  const compMap = new Map();
  for (let i = 0; i < n; i += 1) {
    const r = find(i);
    if (!compMap.has(r)) compMap.set(r, []);
    compMap.get(r).push(i);
  }
  const components = [...compMap.values()];

  // Fill setA up to targetHalf preserving curriculum order (keeps g1-01..g1-06 in setA)
  const targetHalf = Math.ceil(n / 2);
  const setAIndices = [];
  const setBIndices = [];

  for (const comp of components) {
    if (setAIndices.length + comp.length <= targetHalf) {
      setAIndices.push(...comp);
    } else {
      setBIndices.push(...comp);
    }
  }

  // Re-sort both sets by original curriculum index for predictable study order
  setAIndices.sort((a, b) => a - b);
  setBIndices.sort((a, b) => a - b);

  const setA = setAIndices.map((i) => items[i]);
  const setB = setBIndices.map((i) => items[i]);

  const readingItems = splitFlipped ? setB : setA;
  const writingItems = splitFlipped ? setA : setB;

  const readingKanjiSet = new Set();
  for (const it of readingItems) {
    for (const ch of getItemAllTargetKanji(it)) readingKanjiSet.add(ch);
  }
  const writingKanjiSet = new Set();
  for (const it of writingItems) {
    for (const ch of getItemAllTargetKanji(it)) writingKanjiSet.add(ch);
  }
  const overlapKanji = [...readingKanjiSet].filter((ch) => writingKanjiSet.has(ch));

  return {
    grade: safeGrade,
    splitFlipped: Boolean(splitFlipped),
    readingItems,
    writingItems,
    readingKanji: [...readingKanjiSet],
    writingKanji: [...writingKanjiSet],
    overlapKanji,
  };
}

/**
 * Orders a list of reading steps and writing steps according to the requested session order.
 */
export function chainReadingAndWritingSteps(readingSteps, writingSteps, sessionOrder = 'reading_first') {
  const safeOrder = sanitizeSessionOrder(sessionOrder, 'reading_first');
  if (safeOrder === 'writing_first') {
    return [...writingSteps, ...readingSteps];
  }
  if (safeOrder === 'interleaved') {
    const combined = [];
    const maxLen = Math.max(readingSteps.length, writingSteps.length);
    for (let i = 0; i < maxLen; i += 1) {
      if (i < readingSteps.length) combined.push(readingSteps[i]);
      if (i < writingSteps.length) combined.push(writingSteps[i]);
    }
    return combined;
  }
  // Default (`reading_first`, or fallback for chained review when single-mode was selected)
  return [...readingSteps, ...writingSteps];
}

/**
 * Builds the step queue `Array<{ itemId: string, mode: 'reading' | 'writing' }>` for a
 * curriculum session in the selected grade and order.
 */
export function buildCurriculumSessionSteps({
  grade,
  sessionOrder = 'reading_first',
  splitFlipped = false,
} = {}) {
  const safeGrade = clampElementaryGrade(grade);
  const safeOrder = sanitizeSessionOrder(sessionOrder, 'reading_first');

  if (safeOrder === 'reading_only') {
    return getItemsForGrade(safeGrade).map((item) => ({ itemId: item.id, mode: 'reading' }));
  }
  if (safeOrder === 'writing_only') {
    return getItemsForGrade(safeGrade).map((item) => ({ itemId: item.id, mode: 'writing' }));
  }

  const split = partitionGradeItemsDisjoint(safeGrade, { splitFlipped });
  const readingSteps = split.readingItems.map((item) => ({ itemId: item.id, mode: 'reading' }));
  const writingSteps = split.writingItems.map((item) => ({ itemId: item.id, mode: 'writing' }));
  return chainReadingAndWritingSteps(readingSteps, writingSteps, safeOrder);
}

/**
 * Builds a chained step queue for a Previous-Session Review (復習) session from
 * flagged `{ itemId, mode }` entries, deduplicated and ordered according to `sessionOrder`.
 */
export function buildPreviousReviewSteps(flaggedSteps, sessionOrder = 'reading_first') {
  if (!Array.isArray(flaggedSteps) || flaggedSteps.length === 0) return [];
  const seen = new Set();
  const readingSteps = [];
  const writingSteps = [];

  for (const entry of flaggedSteps) {
    if (!entry || typeof entry.itemId !== 'string') continue;
    if (!getItemById(entry.itemId)) continue;
    const mode = entry.mode === 'writing' ? 'writing' : entry.mode === 'reading' ? 'reading' : null;
    if (!mode) continue;
    const key = `${mode}:${entry.itemId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (mode === 'reading') {
      readingSteps.push({ itemId: entry.itemId, mode: 'reading' });
    } else {
      writingSteps.push({ itemId: entry.itemId, mode: 'writing' });
    }
  }

  const effectiveOrder = isChainedSessionOrder(sessionOrder) ? sessionOrder : 'reading_first';
  return chainReadingAndWritingSteps(readingSteps, writingSteps, effectiveOrder);
}
