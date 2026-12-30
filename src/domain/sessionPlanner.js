/**
 * Single-responsibility domain module: Non-Overlapping Kanji Split & Chained Session Planner.
 *
 * Guarantees:
 *  1. For every elementary grade (1–6), Reading and Writing item halves share ZERO target kanji.
 *  2. Chained learning sessions always combine both halves into a single continuous
 *     alternating step queue (`interleaved`: R, W, R, W…). Legacy chained values
 *     (`reading_first`, `writing_first`) normalize to `interleaved`.
 *  3. Optional `splitFlipped` swaps Set A / Set B so learners can practice every kanji
 *     in both modes across replays without ever overlapping inside a session.
 *  4. Preserves standalone `reading_only` and `writing_only` quick options.
 */

import { clampElementaryGrade, getItemById, getItemsForGrade } from './curriculum.js';

export const DEFAULT_CHAINED_SESSION_ORDER = 'interleaved';

export const SESSION_ORDERS = Object.freeze([
  'interleaved',
  'reading_only',
  'writing_only',
]);

export const CHAINED_SESSION_ORDERS = Object.freeze([
  'interleaved',
]);

const SESSION_ORDER_SET = new Set(SESSION_ORDERS);
const CHAINED_ORDER_SET = new Set(CHAINED_SESSION_ORDERS);
const LEGACY_CHAINED_ORDER_SET = new Set(['reading_first', 'writing_first']);

export const AVAILABLE_SESSION_ORDERS = Object.freeze([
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

export function isLegacyChainedSessionOrder(value) {
  return typeof value === 'string' && LEGACY_CHAINED_ORDER_SET.has(value);
}

export function sanitizeSessionOrder(value, fallback = DEFAULT_CHAINED_SESSION_ORDER) {
  if (value === 'reading_only' || value === 'writing_only') {
    return value;
  }
  if (value === 'interleaved' || isLegacyChainedSessionOrder(value)) {
    return DEFAULT_CHAINED_SESSION_ORDER;
  }
  if (fallback === 'reading_only' || fallback === 'writing_only') {
    return fallback;
  }
  return DEFAULT_CHAINED_SESSION_ORDER;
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
 * Orders a list of reading steps and writing steps by strictly alternating R, W, R, W….
 * Any legacy `sessionOrder` argument is ignored so chained sessions always alternate.
 */
export function chainReadingAndWritingSteps(readingSteps, writingSteps, _sessionOrder = DEFAULT_CHAINED_SESSION_ORDER) {
  const combined = [];
  const maxLen = Math.max(readingSteps.length, writingSteps.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (i < readingSteps.length) combined.push(readingSteps[i]);
    if (i < writingSteps.length) combined.push(writingSteps[i]);
  }
  return combined;
}

function seededShuffleList(list, seedInput) {
  const arr = [...list];
  if (arr.length <= 1) return arr;
  const seedStr = String(seedInput || 'shuffle');
  let seed = 2166136261 >>> 0;
  for (let i = 0; i < seedStr.length; i += 1) {
    seed ^= seedStr.charCodeAt(i);
    seed = Math.imul(seed, 16777619) >>> 0;
  }
  for (let i = arr.length - 1; i > 0; i -= 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  // Ensure shuffled list actually differs from original when length >= 2
  if (arr.length >= 2 && arr[0]?.itemId === list[0]?.itemId && arr[0]?.mode === list[0]?.mode) {
    const first = arr.shift();
    arr.push(first);
  }
  return arr;
}

/**
 * Builds the step queue `Array<{ itemId: string, mode: 'reading' | 'writing' }>` for a
 * curriculum session in the selected grade and order.
 */
export function buildCurriculumSessionSteps({
  grade,
  sessionOrder = DEFAULT_CHAINED_SESSION_ORDER,
  splitFlipped = false,
  shuffle = false,
  shuffleSeed = '',
} = {}) {
  const safeGrade = clampElementaryGrade(grade);
  const safeOrder = sanitizeSessionOrder(sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);

  if (safeOrder === 'reading_only') {
    const steps = getItemsForGrade(safeGrade).map((item) => ({ itemId: item.id, mode: 'reading' }));
    return shuffle ? seededShuffleList(steps, `${safeGrade}:r:${shuffleSeed}`) : steps;
  }
  if (safeOrder === 'writing_only') {
    const steps = getItemsForGrade(safeGrade).map((item) => ({ itemId: item.id, mode: 'writing' }));
    return shuffle ? seededShuffleList(steps, `${safeGrade}:w:${shuffleSeed}`) : steps;
  }

  const split = partitionGradeItemsDisjoint(safeGrade, { splitFlipped });
  let readingSteps = split.readingItems.map((item) => ({ itemId: item.id, mode: 'reading' }));
  let writingSteps = split.writingItems.map((item) => ({ itemId: item.id, mode: 'writing' }));
  if (shuffle) {
    readingSteps = seededShuffleList(readingSteps, `${safeGrade}:cr:${splitFlipped}:${shuffleSeed}`);
    writingSteps = seededShuffleList(writingSteps, `${safeGrade}:cw:${splitFlipped}:${shuffleSeed}`);
  }
  return chainReadingAndWritingSteps(readingSteps, writingSteps, safeOrder);
}

/**
 * Builds a chained step queue for a Previous-Session Review (復習) session from
 * flagged `{ itemId, mode }` entries, deduplicated and strictly alternating R, W, R, W….
 */
export function buildPreviousReviewSteps(flaggedSteps, _sessionOrder = DEFAULT_CHAINED_SESSION_ORDER) {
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

  return chainReadingAndWritingSteps(readingSteps, writingSteps, DEFAULT_CHAINED_SESSION_ORDER);
}
