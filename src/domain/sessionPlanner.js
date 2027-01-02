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
import {
  DEFAULT_LEARNING_TRACK,
  getEffectiveFuriganaGradeForTrack,
  getItemsForTrackLevel,
  getPriorTrackLevels,
  sanitizeLearningTrack,
  sanitizeTrackLevel,
} from './learningTracks.js';
import {
  buildSessionSequenceSignature,
  buildSessionSignature,
  ensureDailyProgressForDate,
  formatSetLabelJa,
} from './dailySessionTracker.js';
import { toLocalDateKey } from './streakCalendar.js';

export const DEFAULT_CHAINED_SESSION_ORDER = 'interleaved';
export const MAX_ITEMS_PER_HALF = 6;
export const DEFAULT_STANDALONE_SESSION_SIZE = 12;
export const MAX_WEAK_CARRYOVER_PER_SESSION = 2;
export const MAX_SAME_DAY_STEP_ATTEMPTS = 2;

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

export function getItemAllTargetKanji(item) {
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

function buildKanjiComponents(items) {
  const n = items.length;
  const itemKanji = items.map((it) => getItemAllTargetKanji(it));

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

  const compMap = new Map();
  for (let i = 0; i < n; i += 1) {
    const r = find(i);
    if (!compMap.has(r)) compMap.set(r, []);
    compMap.get(r).push(i);
  }
  return [...compMap.values()];
}

function orderComponentsForVariant(components, variantBase) {
  if (variantBase === 0 || components.length <= 2) {
    return components;
  }
  if (variantBase === 1) {
    const evens = [];
    const odds = [];
    for (let i = 0; i < components.length; i += 1) {
      if (i % 2 === 0) evens.push(components[i]);
      else odds.push(components[i]);
    }
    return [...evens, ...odds];
  }
  const offset = (variantBase * 2 + 1) % components.length;
  const rotated = [...components.slice(offset), ...components.slice(0, offset)];
  if (variantBase % 2 === 1) {
    const evens = [];
    const odds = [];
    for (let i = 0; i < rotated.length; i += 1) {
      if (i % 2 === 0) evens.push(rotated[i]);
      else odds.push(rotated[i]);
    }
    return [...evens, ...odds];
  }
  return rotated;
}

function partitionItemPoolVariant(
  items,
  { variant = 0, splitFlipped = false, poolStep = null } = {}
) {
  const safeVariant = Number.isInteger(variant) && variant >= 0 ? variant : 0;
  const variantBase = Math.floor(safeVariant / 2);
  const effectiveFlipped = safeVariant % 2 === 1 ? !splitFlipped : Boolean(splitFlipped);

  const n = items.length;
  let setA = [];
  let setB = [];

  if (n <= MAX_ITEMS_PER_HALF * 2) {
    const components = orderComponentsForVariant(buildKanjiComponents(items), variantBase);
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

    setA = setAIndices.map((i) => items[i]);
    setB = setBIndices.map((i) => items[i]);
  } else if (variantBase === 0) {
    // Variant 0/1 deterministically partitions the core 12 curated items into 6+6 disjoint halves
    const core = items.slice(0, MAX_ITEMS_PER_HALF * 2);
    const components = buildKanjiComponents(core);
    const setAIndices = [];
    const setBIndices = [];
    for (const comp of components) {
      if (setAIndices.length + comp.length <= MAX_ITEMS_PER_HALF) {
        setAIndices.push(...comp);
      } else {
        setBIndices.push(...comp);
      }
    }
    setAIndices.sort((a, b) => a - b);
    setBIndices.sort((a, b) => a - b);
    setA = setAIndices.map((i) => core[i]);
    setB = setBIndices.map((i) => core[i]);
  } else {
    // Variant 2+ rotates cleanly across the full expanded pool (6 + 6 = 12, 0 cross-half kanji overlap).
    const step =
      Number.isInteger(poolStep) && poolStep > 0 ? poolStep : MAX_ITEMS_PER_HALF * 2;
    const startOffset = (variantBase * step) % n;
    const rotated = [...items.slice(startOffset), ...items.slice(0, startOffset)];
    const setAKanji = new Set();
    const setBKanji = new Set();
    const usedIds = new Set();

    const tryAssign = (allowSameHalfReuse) => {
      for (const cand of rotated) {
        if (setA.length >= MAX_ITEMS_PER_HALF && setB.length >= MAX_ITEMS_PER_HALF) break;
        if (usedIds.has(cand.id)) continue;
        const candKanji = getItemAllTargetKanji(cand);
        const fitsA =
          setA.length < MAX_ITEMS_PER_HALF &&
          !candKanji.some((ch) => setBKanji.has(ch)) &&
          (allowSameHalfReuse || !candKanji.some((ch) => setAKanji.has(ch)));
        const fitsB =
          setB.length < MAX_ITEMS_PER_HALF &&
          !candKanji.some((ch) => setAKanji.has(ch)) &&
          (allowSameHalfReuse || !candKanji.some((ch) => setBKanji.has(ch)));
        if (!fitsA && !fitsB) continue;
        const pickA = fitsA && (!fitsB || setA.length <= setB.length);
        if (pickA) {
          setA.push(cand);
          usedIds.add(cand.id);
          for (const ch of candKanji) setAKanji.add(ch);
        } else {
          setB.push(cand);
          usedIds.add(cand.id);
          for (const ch of candKanji) setBKanji.add(ch);
        }
      }
    };

    tryAssign(false);
    if (setA.length < MAX_ITEMS_PER_HALF || setB.length < MAX_ITEMS_PER_HALF) {
      tryAssign(true);
    }
  }

  const readingItems = effectiveFlipped ? setB : setA;
  const writingItems = effectiveFlipped ? setA : setB;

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
    variant: safeVariant,
    splitFlipped: effectiveFlipped,
    readingItems,
    writingItems,
    readingKanji: [...readingKanjiSet],
    writingKanji: [...writingKanjiSet],
    overlapKanji,
  };
}

/**
 * Deterministically partitions a grade's curriculum items into two balanced halves
 * (`setA` and `setB`) that share ZERO target kanji characters for the given `variant`.
 */
export function partitionGradeItemsVariant(
  grade,
  { variant = 0, splitFlipped = false, poolStep = null } = {}
) {
  const safeGrade = clampElementaryGrade(grade);
  const res = partitionItemPoolVariant(getItemsForGrade(safeGrade), {
    variant,
    splitFlipped,
    poolStep,
  });
  return {
    grade: safeGrade,
    ...res,
  };
}

/**
 * Track-aware zero-overlap session partitioner (supports both `mext-elem` and `jlpt`).
 * Delegates directly to `partitionCumulativeGradeItemsVariant` for `mext-elem` so existing
 * MEXT elementary behavior is 100% unchanged.
 */
export function partitionTrackItemsVariant({
  trackId = DEFAULT_LEARNING_TRACK,
  level = '1',
  variant = 0,
  splitFlipped = false,
  includeLowerGrades = true,
} = {}) {
  const safeTrack = sanitizeLearningTrack(trackId);
  const safeLevel = sanitizeTrackLevel(safeTrack, level);
  if (safeTrack === 'mext-elem') {
    const res = partitionCumulativeGradeItemsVariant(Number(safeLevel), {
      variant,
      splitFlipped,
      includeLowerGrades,
    });
    return { trackId: 'mext-elem', level: safeLevel, ...res };
  }

  const safeVariant = Number.isInteger(variant) && variant >= 0 ? variant : 0;
  const currentItems = getItemsForTrackLevel(safeTrack, safeLevel);
  const priorLevels = includeLowerGrades ? getPriorTrackLevels(safeTrack, safeLevel) : [];

  if (priorLevels.length === 0) {
    const res = partitionItemPoolVariant(currentItems, { variant: safeVariant, splitFlipped });
    return {
      trackId: safeTrack,
      level: safeLevel,
      grade: getEffectiveFuriganaGradeForTrack(safeTrack, safeLevel),
      includeLowerGrades: false,
      ...res,
    };
  }

  const variantBase = Math.floor(safeVariant / 2);
  const effectiveFlipped = safeVariant % 2 === 1 ? !splitFlipped : Boolean(splitFlipped);
  const lowerPerHalf = priorLevels.length >= 2 ? 3 : 2;
  const curPerHalf = Math.max(1, MAX_ITEMS_PER_HALF - lowerPerHalf);
  const baseSplit = partitionItemPoolVariant(currentItems, {
    variant: variantBase * 2,
    splitFlipped: false,
    poolStep: currentItems.length > MAX_ITEMS_PER_HALF * 2 ? curPerHalf * 2 : null,
  });

  const setA = baseSplit.readingItems.slice(0, curPerHalf);
  const setB = baseSplit.writingItems.slice(0, curPerHalf);
  const usedIds = new Set([...setA, ...setB].map((it) => it.id));
  const setAKanji = new Set();
  const setBKanji = new Set();
  for (const it of setA) for (const ch of getItemAllTargetKanji(it)) setAKanji.add(ch);
  for (const it of setB) for (const ch of getItemAllTargetKanji(it)) setBKanji.add(ch);

  const pickDisjointFromPrior = (priorLv, oppositeKanjiSet, slotOffset) => {
    const pool = getItemsForTrackLevel(safeTrack, priorLv);
    if (pool.length === 0) return null;
    const start = ((slotOffset % pool.length) + pool.length) % pool.length;
    for (let i = 0; i < pool.length; i += 1) {
      const cand = pool[(start + i) % pool.length];
      if (usedIds.has(cand.id)) continue;
      if (getItemAllTargetKanji(cand).some((ch) => oppositeKanjiSet.has(ch))) continue;
      return cand;
    }
    return null;
  };

  for (let slot = 0; slot < lowerPerHalf; slot += 1) {
    const lvA = priorLevels[(slot + variantBase) % priorLevels.length];
    const candA =
      pickDisjointFromPrior(lvA, setBKanji, variantBase * 3 + slot * 2) ||
      priorLevels.map((lv) => pickDisjointFromPrior(lv, setBKanji, variantBase * 3 + slot * 2)).find(Boolean);
    if (candA) {
      setA.push(candA);
      usedIds.add(candA.id);
      for (const ch of getItemAllTargetKanji(candA)) setAKanji.add(ch);
    }

    const lvB = priorLevels[(slot + variantBase) % priorLevels.length];
    const candB =
      pickDisjointFromPrior(lvB, setAKanji, variantBase * 3 + slot * 2 + 1) ||
      priorLevels.map((lv) => pickDisjointFromPrior(lv, setAKanji, variantBase * 3 + slot * 2 + 1)).find(Boolean);
    if (candB) {
      setB.push(candB);
      usedIds.add(candB.id);
      for (const ch of getItemAllTargetKanji(candB)) setBKanji.add(ch);
    }
  }

  for (const it of baseSplit.readingItems) {
    if (setA.length >= MAX_ITEMS_PER_HALF) break;
    if (usedIds.has(it.id)) continue;
    if (getItemAllTargetKanji(it).some((ch) => setBKanji.has(ch))) continue;
    setA.push(it);
    usedIds.add(it.id);
    for (const ch of getItemAllTargetKanji(it)) setAKanji.add(ch);
  }
  for (const it of baseSplit.writingItems) {
    if (setB.length >= MAX_ITEMS_PER_HALF) break;
    if (usedIds.has(it.id)) continue;
    if (getItemAllTargetKanji(it).some((ch) => setAKanji.has(ch))) continue;
    setB.push(it);
    usedIds.add(it.id);
    for (const ch of getItemAllTargetKanji(it)) setBKanji.add(ch);
  }

  const readingItems = effectiveFlipped ? setB : setA;
  const writingItems = effectiveFlipped ? setA : setB;
  const readingKanjiSet = effectiveFlipped ? setBKanji : setAKanji;
  const writingKanjiSet = effectiveFlipped ? setAKanji : setBKanji;
  const overlapKanji = [...readingKanjiSet].filter((ch) => writingKanjiSet.has(ch));

  return {
    trackId: safeTrack,
    level: safeLevel,
    grade: getEffectiveFuriganaGradeForTrack(safeTrack, safeLevel),
    variant: safeVariant,
    splitFlipped: effectiveFlipped,
    includeLowerGrades: true,
    readingItems,
    writingItems,
    readingKanji: [...readingKanjiSet],
    writingKanji: [...writingKanjiSet],
    overlapKanji,
  };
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
  return partitionGradeItemsVariant(grade, {
    variant: splitFlipped ? 1 : 0,
    splitFlipped: false,
  });
}

function getCumulativeLowerQuotaPerHalf(grade) {
  if (grade <= 1) return 0;
  if (grade <= 3) return 2; // G2: 4+2 (G1), G3: 4+2 (G2, G1)
  return 3; // G4..G6: 3 current + 3 lower grades per half (6+6 total)
}

/**
 * Deterministically partitions a cumulative spiral curriculum session (6R + 6W = 12) for Grades 2–6:
 * mixes current-grade items with lower-grade review items (e.g., Grade 3 mixes Grade 2 & Grade 1)
 * while strictly guaranteeing:
 *  - ZERO shared target kanji between Reading and Writing halves
 *  - ZERO duplicate item IDs
 *  - Symmetric flip between even/odd variants (0 step-key overlap between Session 1 & Session 2)
 */
export function partitionCumulativeGradeItemsVariant(
  grade,
  { variant = 0, splitFlipped = false, includeLowerGrades = true } = {}
) {
  const safeGrade = clampElementaryGrade(grade);
  const safeVariant = Number.isInteger(variant) && variant >= 0 ? variant : 0;
  if (!includeLowerGrades || safeGrade <= 1) {
    return partitionGradeItemsVariant(safeGrade, { variant: safeVariant, splitFlipped });
  }

  const variantBase = Math.floor(safeVariant / 2);
  const effectiveFlipped = safeVariant % 2 === 1 ? !splitFlipped : Boolean(splitFlipped);
  const lowerPerHalf = getCumulativeLowerQuotaPerHalf(safeGrade);
  const curPerHalf = Math.max(1, 6 - lowerPerHalf);
  const currentPoolSize = getItemsForGrade(safeGrade).length;
  const baseSplit = partitionGradeItemsVariant(safeGrade, {
    variant: variantBase * 2,
    splitFlipped: false,
    poolStep: currentPoolSize > MAX_ITEMS_PER_HALF * 2 ? curPerHalf * 2 : null,
  });

  const rotateSlice = (arr, count, offset) => {
    if (arr.length === 0 || count <= 0) return [];
    const start = ((offset % arr.length) + arr.length) % arr.length;
    const out = [];
    for (let i = 0; i < Math.min(count, arr.length); i += 1) {
      out.push(arr[(start + i) % arr.length]);
    }
    return out;
  };

  const sliceOffset = currentPoolSize > MAX_ITEMS_PER_HALF * 2 ? 0 : variantBase * 2;
  const setA = rotateSlice(baseSplit.readingItems, curPerHalf, sliceOffset);
  const setB = rotateSlice(baseSplit.writingItems, curPerHalf, sliceOffset);

  const usedIds = new Set([...setA, ...setB].map((it) => it.id));
  const setAKanji = new Set();
  for (const it of setA) {
    for (const ch of getItemAllTargetKanji(it)) setAKanji.add(ch);
  }
  const setBKanji = new Set();
  for (const it of setB) {
    for (const ch of getItemAllTargetKanji(it)) setBKanji.add(ch);
  }

  const lowerGrades = [];
  for (let g = safeGrade - 1; g >= 1; g -= 1) {
    lowerGrades.push(g);
  }

  const pickDisjointFromGrade = (targetGrade, oppositeKanjiSet, slotOffset) => {
    const pool = getItemsForGrade(targetGrade);
    if (pool.length === 0) return null;
    const start = ((slotOffset % pool.length) + pool.length) % pool.length;
    for (let i = 0; i < pool.length; i += 1) {
      const cand = pool[(start + i) % pool.length];
      if (usedIds.has(cand.id)) continue;
      const candKanji = getItemAllTargetKanji(cand);
      if (candKanji.some((ch) => oppositeKanjiSet.has(ch))) continue;
      return cand;
    }
    return null;
  };

  // Pick balanced lower-grade review items for Set A and Set B
  for (let slot = 0; slot < lowerPerHalf; slot += 1) {
    const lgIdxA = (slot + variantBase) % lowerGrades.length;
    const lgA = lowerGrades[lgIdxA];
    const candA =
      pickDisjointFromGrade(lgA, setBKanji, variantBase * 3 + slot * 2) ||
      lowerGrades
        .map((lg) => pickDisjointFromGrade(lg, setBKanji, variantBase * 3 + slot * 2))
        .find(Boolean) ||
      null;
    if (candA) {
      setA.push(candA);
      usedIds.add(candA.id);
      for (const ch of getItemAllTargetKanji(candA)) setAKanji.add(ch);
    }

    const lgIdxB = (slot + variantBase) % lowerGrades.length;
    const lgB = lowerGrades[lgIdxB];
    const candB =
      pickDisjointFromGrade(lgB, setAKanji, variantBase * 3 + slot * 2 + 1) ||
      lowerGrades
        .map((lg) => pickDisjointFromGrade(lg, setAKanji, variantBase * 3 + slot * 2 + 1))
        .find(Boolean) ||
      null;
    if (candB) {
      setB.push(candB);
      usedIds.add(candB.id);
      for (const ch of getItemAllTargetKanji(candB)) setBKanji.add(ch);
    }
  }

  // Safety backfill from remaining current-grade disjoint halves so each half always has 6 items
  for (const it of baseSplit.readingItems) {
    if (setA.length >= 6) break;
    if (usedIds.has(it.id)) continue;
    if (getItemAllTargetKanji(it).some((ch) => setBKanji.has(ch))) continue;
    setA.push(it);
    usedIds.add(it.id);
    for (const ch of getItemAllTargetKanji(it)) setAKanji.add(ch);
  }
  for (const it of baseSplit.writingItems) {
    if (setB.length >= 6) break;
    if (usedIds.has(it.id)) continue;
    if (getItemAllTargetKanji(it).some((ch) => setAKanji.has(ch))) continue;
    setB.push(it);
    usedIds.add(it.id);
    for (const ch of getItemAllTargetKanji(it)) setBKanji.add(ch);
  }

  const readingItems = effectiveFlipped ? setB : setA;
  const writingItems = effectiveFlipped ? setA : setB;
  const readingKanjiSet = effectiveFlipped ? setBKanji : setAKanji;
  const writingKanjiSet = effectiveFlipped ? setAKanji : setBKanji;
  const overlapKanji = [...readingKanjiSet].filter((ch) => writingKanjiSet.has(ch));

  return {
    grade: safeGrade,
    variant: safeVariant,
    splitFlipped: effectiveFlipped,
    includeLowerGrades: true,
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

export function collectHistoricalStepKeys(state) {
  const keys = new Set();
  if (state?.studiedSteps && typeof state.studiedSteps === 'object') {
    for (const [k, v] of Object.entries(state.studiedSteps)) {
      if (v === true) keys.add(k);
    }
  }
  if (state?.masteredIds && typeof state.masteredIds === 'object') {
    for (const [k, v] of Object.entries(state.masteredIds)) {
      if (v === true) keys.add(k);
    }
  }
  return [...keys];
}

function buildRefreshedSingleModePlan({
  items,
  mode,
  variant = 0,
  sessionSize = null,
  excludeStepKeys = [],
  historicalStepKeys = [],
  avoidSignatures = [],
  avoidSequenceSignatures = [],
  shuffle = false,
  shuffleSeed = '',
} = {}) {
  const safeMode = mode === 'writing' ? 'writing' : 'reading';
  const pool = Array.isArray(items) ? items : [];
  if (pool.length === 0) {
    return { steps: [], variant: 0, hasAlternative: false };
  }

  const targetSize =
    Number.isInteger(sessionSize) && sessionSize > 0
      ? Math.min(sessionSize, pool.length)
      : pool.length;

  const excluded = new Set(Array.isArray(excludeStepKeys) ? excludeStepKeys : []);
  const historical = new Set(Array.isArray(historicalStepKeys) ? historicalStepKeys : []);
  const avoidSigs = new Set(Array.isArray(avoidSignatures) ? avoidSignatures : []);
  const avoidSeqSigs = new Set(Array.isArray(avoidSequenceSignatures) ? avoidSequenceSignatures : []);

  // Prioritize items unseen today AND unseen on previous days first, then seen previously (not today), then seen today
  const neverSeen = pool.filter(
    (it) => !excluded.has(`${safeMode}:${it.id}`) && !historical.has(`${safeMode}:${it.id}`)
  );
  const seenPreviouslyOnly = pool.filter(
    (it) => !excluded.has(`${safeMode}:${it.id}`) && historical.has(`${safeMode}:${it.id}`)
  );
  const unpracticed = [...neverSeen, ...seenPreviouslyOnly];
  const practiced = pool.filter((it) => excluded.has(`${safeMode}:${it.id}`));

  const makeSteps = (orderedItems) => orderedItems.map((item) => ({ itemId: item.id, mode: safeMode }));

  if (unpracticed.length >= targetSize && targetSize < pool.length) {
    const baseVar = Number.isInteger(variant) && variant >= 0 ? variant : 0;
    // When excluded or historical filtering already shifted unpracticed items to the front,
    // start at offset 0 so we never skip 12 unpracticed items; otherwise respect baseVar.
    const initialOffset =
      excluded.size > 0 || (neverSeen.length > 0 && seenPreviouslyOnly.length > 0)
        ? 0
        : (baseVar * targetSize) % unpracticed.length;
    const maxSlices = Math.min(64, Math.max(4, Math.ceil(unpracticed.length / targetSize) + 2));
    let fallbackSteps = null;

    for (let attempt = 0; attempt < maxSlices; attempt += 1) {
      const startOffset = (initialOffset + attempt * targetSize) % unpracticed.length;
      const rotated = [...unpracticed.slice(startOffset), ...unpracticed.slice(0, startOffset)];
      let candidate = makeSteps(rotated.slice(0, targetSize));
      if (shuffle) {
        candidate = seededShuffleList(candidate, `${safeMode}:u:${baseVar}:${attempt}:${shuffleSeed}`);
      }
      if (!fallbackSteps) fallbackSteps = candidate;
      const sig = buildSessionSignature(candidate);
      const seqSig = buildSessionSequenceSignature(candidate);
      if (!avoidSigs.has(sig) && !avoidSeqSigs.has(seqSig)) {
        return { steps: candidate, variant: baseVar + attempt, hasAlternative: true };
      }
    }
    return { steps: fallbackSteps, variant: baseVar, hasAlternative: false };
  }

  const baseOrdered = [...unpracticed, ...practiced];
  const maxAttempts = Math.max(12, baseOrdered.length * 2);
  const safeBaseVariant = Number.isInteger(variant) && variant >= 0 ? variant : 0;
  let fallbackSteps = makeSteps(baseOrdered.slice(0, targetSize));

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const rot = (safeBaseVariant * 3 + attempt) % baseOrdered.length;
    let sliceItems;
    if (attempt === 0 && safeBaseVariant === 0 && !shuffle) {
      sliceItems = baseOrdered.slice(0, targetSize);
    } else if (targetSize < baseOrdered.length) {
      const shifted = [...baseOrdered.slice(rot), ...baseOrdered.slice(0, rot)];
      sliceItems = shifted.slice(0, targetSize);
    } else {
      const shifted = [...baseOrdered.slice(rot), ...baseOrdered.slice(0, rot)];
      sliceItems = shifted;
    }
    let steps = makeSteps(sliceItems);
    if (shuffle || attempt >= baseOrdered.length) {
      steps = seededShuffleList(steps, `${safeMode}:${safeBaseVariant}:${attempt}:${shuffleSeed}`);
    }
    if (attempt === 0) fallbackSteps = steps;
    const sig = buildSessionSignature(steps);
    const seqSig = buildSessionSequenceSignature(steps);
    const sigFree = targetSize < baseOrdered.length ? !avoidSigs.has(sig) : true;
    const seqFree = !avoidSeqSigs.has(seqSig);
    if (sigFree && seqFree) {
      return { steps, variant: safeBaseVariant + attempt, hasAlternative: true };
    }
  }

  return { steps: fallbackSteps, variant: safeBaseVariant, hasAlternative: false };
}

/**
 * Builds a single-mode step list, excluding already-practiced step keys first
 * when a pool is larger than `sessionSize`, and rotating/avoiding previously
 * completed sequence signatures so same-day sessions never repeat verbatim.
 */
export function buildRefreshedSingleModeSteps(options = {}) {
  return buildRefreshedSingleModePlan(options).steps;
}

/**
 * Builds the step queue `Array<{ itemId: string, mode: 'reading' | 'writing' }>` for a
 * curriculum session in the selected grade and order.
 */
export function buildCurriculumSessionSteps({
  grade,
  sessionOrder = DEFAULT_CHAINED_SESSION_ORDER,
  splitFlipped = false,
  includeLowerGrades = true,
  variant = null,
  sessionSize = null,
  excludeStepKeys = [],
  avoidSignatures = [],
  avoidSequenceSignatures = [],
  shuffle = false,
  shuffleSeed = '',
} = {}) {
  const safeGrade = clampElementaryGrade(grade);
  const safeOrder = sanitizeSessionOrder(sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);
  const safeVariant =
    Number.isInteger(variant) && variant >= 0 ? variant : splitFlipped ? 1 : 0;

  if (safeOrder === 'reading_only' || safeOrder === 'writing_only') {
    const mode = safeOrder === 'writing_only' ? 'writing' : 'reading';
    const items = getItemsForGrade(safeGrade);
    const effectiveSize =
      Number.isInteger(sessionSize) && sessionSize > 0
        ? sessionSize
        : items.length > DEFAULT_STANDALONE_SESSION_SIZE
          ? DEFAULT_STANDALONE_SESSION_SIZE
          : null;
    if (
      safeVariant === 0 &&
      !effectiveSize &&
      (!excludeStepKeys || excludeStepKeys.length === 0) &&
      (!avoidSequenceSignatures || avoidSequenceSignatures.length === 0)
    ) {
      const steps = items.map((item) => ({ itemId: item.id, mode }));
      return shuffle ? seededShuffleList(steps, `${safeGrade}:${mode[0]}:${shuffleSeed}`) : steps;
    }
    return buildRefreshedSingleModeSteps({
      items,
      mode,
      variant: safeVariant,
      sessionSize: effectiveSize,
      excludeStepKeys,
      avoidSignatures,
      avoidSequenceSignatures,
      shuffle,
      shuffleSeed: `${safeGrade}:${mode[0]}:${shuffleSeed}`,
    });
  }

  const split = partitionCumulativeGradeItemsVariant(safeGrade, {
    variant: safeVariant,
    splitFlipped: Number.isInteger(variant) && variant >= 0 ? Boolean(splitFlipped) : false,
    includeLowerGrades,
  });
  let readingSteps = split.readingItems.map((item) => ({ itemId: item.id, mode: 'reading' }));
  let writingSteps = split.writingItems.map((item) => ({ itemId: item.id, mode: 'writing' }));
  if (shuffle) {
    readingSteps = seededShuffleList(readingSteps, `${safeGrade}:cr:${safeVariant}:${shuffleSeed}`);
    writingSteps = seededShuffleList(writingSteps, `${safeGrade}:cw:${safeVariant}:${shuffleSeed}`);
  }
  return chainReadingAndWritingSteps(readingSteps, writingSteps, safeOrder);
}

function computeDayIndex(dateKey) {
  if (typeof dateKey !== 'string') return 0;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim());
  if (!m) return 0;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) ? Math.floor(ms / 86400000) : 0;
}

function parseStepKeysFromSignature(sig) {
  if (typeof sig !== 'string' || !sig) return [];
  return sig
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^(reading|writing):.+$/.test(part));
}

function extractItemIdFromStepKey(stepKey) {
  if (typeof stepKey !== 'string') return null;
  const idx = stepKey.indexOf(':');
  return idx > 0 ? stepKey.slice(idx + 1) : null;
}

function buildSameDayStepCounts(daily) {
  const counts = new Map();
  const completed = Array.isArray(daily?.completedSessions) ? daily.completedSessions : [];
  if (completed.length > 0) {
    for (const sess of completed) {
      for (const st of Array.isArray(sess?.steps) ? sess.steps : []) {
        if (!st || typeof st.itemId !== 'string') continue;
        const mode = st.mode === 'writing' ? 'writing' : st.mode === 'reading' ? 'reading' : null;
        if (!mode) continue;
        const key = `${mode}:${st.itemId}`;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
  }
  for (const key of Array.isArray(daily?.practicedStepKeys) ? daily.practicedStepKeys : []) {
    if (!counts.has(key)) counts.set(key, 1);
  }
  return counts;
}

function buildAllowedItemIdsForScope({ trackId, level, grade, includeLowerGrades }) {
  const allowed = new Set();
  if (trackId === 'mext-elem') {
    const startGrade = includeLowerGrades ? 1 : grade;
    for (let g = startGrade; g <= grade; g += 1) {
      for (const it of getItemsForGrade(g)) allowed.add(it.id);
    }
    return allowed;
  }
  for (const it of getItemsForTrackLevel(trackId, level)) allowed.add(it.id);
  if (includeLowerGrades) {
    for (const priorLv of getPriorTrackLevels(trackId, level)) {
      for (const it of getItemsForTrackLevel(trackId, priorLv)) allowed.add(it.id);
    }
  }
  return allowed;
}

/**
 * Gently injects at most `MAX_WEAK_CARRYOVER_PER_SESSION` (2: max 1 Reading + 1 Writing)
 * missed (`wrong` or `gave_up`) active Learning Bank items into a fresh interleaved set while:
 *  - strictly preserving 0 Reading↔Writing shared target kanji,
 *  - never repeating any `(mode, itemId)` step more than `MAX_SAME_DAY_STEP_ATTEMPTS` (2) times today,
 *  - never duplicating an item already in the session or colliding with a blocked signature.
 */
function applyCappedWeakCarryover({
  readingItems,
  writingItems,
  learningBank,
  daily,
  allowedItemIds,
  blockedSigSet,
  excludedStepKeys,
} = {}) {
  if (!learningBank || typeof learningBank !== 'object') {
    return {
      readingSteps: readingItems.map((item) => ({ itemId: item.id, mode: 'reading' })),
      writingSteps: writingItems.map((item) => ({ itemId: item.id, mode: 'writing' })),
    };
  }

  const sameDayCounts = buildSameDayStepCounts(daily);
  const excludedSet = new Set(Array.isArray(excludedStepKeys) ? excludedStepKeys : []);
  const eligible = Object.values(learningBank)
    .filter((entry) => {
      if (!entry || entry.status !== 'active') return false;
      if (entry.mode !== 'reading' && entry.mode !== 'writing') return false;
      if (!allowedItemIds.has(entry.itemId)) return false;
      // Only carry over items actually missed or given up — not simple hint peeks — to keep fatigue minimal
      const missCount = (entry.wrongCount || 0) + (entry.giveUpCount || 0);
      if (missCount <= 0) return false;
      const stepKey = `${entry.mode}:${entry.itemId}`;
      if (excludedSet.has(stepKey)) return false;
      if ((sameDayCounts.get(stepKey) || 0) >= MAX_SAME_DAY_STEP_ATTEMPTS) return false;
      return Boolean(getItemById(entry.itemId));
    })
    .sort((a, b) => {
      const aToday = sameDayCounts.get(`${a.mode}:${a.itemId}`) || 0;
      const bToday = sameDayCounts.get(`${b.mode}:${b.itemId}`) || 0;
      // Prefer items not yet seen today first (e.g., missed yesterday), then missed once today
      if (aToday !== bToday) return aToday - bToday;
      const aScore = (a.giveUpCount || 0) * 40 + (a.wrongCount || 0) * 30 + (a.box === 1 ? 20 : 5);
      const bScore = (b.giveUpCount || 0) * 40 + (b.wrongCount || 0) * 30 + (b.box === 1 ? 20 : 5);
      if (bScore !== aScore) return bScore - aScore;
      return String(a.updatedAt || '').localeCompare(String(b.updatedAt || ''));
    });

  if (eligible.length === 0) {
    return {
      readingSteps: readingItems.map((item) => ({ itemId: item.id, mode: 'reading' })),
      writingSteps: writingItems.map((item) => ({ itemId: item.id, mode: 'writing' })),
    };
  }

  let nextReading = readingItems.map((item) => ({ item, isWeakRetry: false }));
  let nextWriting = writingItems.map((item) => ({ item, isWeakRetry: false }));

  const tryInjectForMode = (mode) => {
    const targetList = mode === 'reading' ? nextReading : nextWriting;
    const oppositeList = mode === 'reading' ? nextWriting : nextReading;
    if (targetList.length === 0) return false;

    const currentItemIds = new Set([
      ...nextReading.map((x) => x.item.id),
      ...nextWriting.map((x) => x.item.id),
    ]);
    const oppositeKanji = new Set();
    for (const entry of oppositeList) {
      for (const ch of getItemAllTargetKanji(entry.item)) oppositeKanji.add(ch);
    }

    for (const bankEntry of eligible) {
      if (bankEntry.mode !== mode) continue;
      if (currentItemIds.has(bankEntry.itemId)) continue;
      const candItem = getItemById(bankEntry.itemId);
      if (!candItem) continue;
      const candKanji = getItemAllTargetKanji(candItem);
      if (candKanji.some((ch) => oppositeKanji.has(ch))) continue;

      // Replace the last non-retry slot so total remains 6R + 6W = 12
      const replaceIdx = targetList.length - 1;
      const prevEntry = targetList[replaceIdx];
      targetList[replaceIdx] = { item: candItem, isWeakRetry: true };

      const testSteps = [
        ...nextReading.map((x) => ({ itemId: x.item.id, mode: 'reading' })),
        ...nextWriting.map((x) => ({ itemId: x.item.id, mode: 'writing' })),
      ];
      const testSig = buildSessionSignature(testSteps);
      if (blockedSigSet.has(testSig)) {
        targetList[replaceIdx] = prevEntry;
        continue;
      }
      return true;
    }
    return false;
  };

  let injectedTotal = 0;
  if (injectedTotal < MAX_WEAK_CARRYOVER_PER_SESSION && tryInjectForMode('reading')) {
    injectedTotal += 1;
  }
  if (injectedTotal < MAX_WEAK_CARRYOVER_PER_SESSION && tryInjectForMode('writing')) {
    injectedTotal += 1;
  }

  return {
    readingSteps: nextReading.map((x) =>
      x.isWeakRetry ? { itemId: x.item.id, mode: 'reading', isWeakRetry: true } : { itemId: x.item.id, mode: 'reading' }
    ),
    writingSteps: nextWriting.map((x) =>
      x.isWeakRetry ? { itemId: x.item.id, mode: 'writing', isWeakRetry: true } : { itemId: x.item.id, mode: 'writing' }
    ),
  };
}

/**
 * Selects a fresh, non-repeating curriculum session plan for the given day and grade.
 *
 * For chained alternating (`interleaved`) sessions:
 *  - Evaluates deterministic zero-overlap 6R + 6W partitions across the full track pool.
 *  - Strictly skips any unordered `(mode, itemId)` signature already completed today.
 *  - Minimizes same-day step overlap, same-day item overlap (preventing back-to-back
 *    R↔W repeats of the same 12 words), same-day kanji overlap, and multi-day historical
 *    overlap, with a deterministic daily cycle cursor so pools keep rotating after a full pass.
 *  - Optionally weaves in up to `MAX_WEAK_CARRYOVER_PER_SESSION` (2) missed Learning Bank
 *    items (capped at `MAX_SAME_DAY_STEP_ATTEMPTS` = 2 per day) while maintaining 0 kanji overlap.
 *
 * For standalone `reading_only` / `writing_only` sessions:
 *  - Excludes already-practiced items first when a subset is requested, and rotates/shuffles
 *    deterministically so the sequence signature never repeats on the same day.
 */
export function selectFreshCurriculumPlan({
  grade,
  learningTrack = DEFAULT_LEARNING_TRACK,
  trackLevel = null,
  sessionOrder = DEFAULT_CHAINED_SESSION_ORDER,
  splitFlipped = false,
  includeLowerGrades = true,
  preferredSplitFlipped = null,
  dailyProgress = null,
  historicalStepKeys = [],
  learningBank = null,
  excludeSignatures = [],
  excludeSequenceSignatures = [],
  todayDateKey = toLocalDateKey(),
  forceRefresh = false,
  shuffle = false,
  shuffleSeed = '',
} = {}) {
  const safeGrade = clampElementaryGrade(grade);
  const safeTrack = sanitizeLearningTrack(learningTrack);
  const safeLevel = sanitizeTrackLevel(safeTrack, trackLevel ?? String(safeGrade), safeGrade);
  const seedScope = safeTrack === 'mext-elem' ? String(safeGrade) : `${safeTrack}:${safeLevel}`;
  const safeOrder = sanitizeSessionOrder(sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);
  const daily = ensureDailyProgressForDate(dailyProgress, todayDateKey);
  const cleanExcludeSigs = Array.isArray(excludeSignatures)
    ? excludeSignatures.filter((s) => typeof s === 'string' && s)
    : [];
  const blockedSigSet = new Set([...daily.completedSignatures, ...cleanExcludeSigs]);
  const blockedSeqSigSet = new Set([
    ...daily.completedSequenceSignatures,
    ...(Array.isArray(excludeSequenceSignatures)
      ? excludeSequenceSignatures.filter((s) => typeof s === 'string' && s)
      : []),
  ]);

  const excludedStepKeysFromSigs = cleanExcludeSigs.flatMap(parseStepKeysFromSignature);
  const practicedStepSet = new Set([...daily.practicedStepKeys, ...excludedStepKeysFromSigs]);
  const practicedItemSet = new Set(daily.practicedItemIds);
  for (const stepKey of practicedStepSet) {
    const id = extractItemIdFromStepKey(stepKey);
    if (id) practicedItemSet.add(id);
  }
  const practicedKanjiSet = new Set();
  for (const id of practicedItemSet) {
    const it = getItemById(id);
    if (it) {
      for (const ch of getItemAllTargetKanji(it)) practicedKanjiSet.add(ch);
    }
  }

  const historicalStepSet = new Set(
    Array.isArray(historicalStepKeys) ? historicalStepKeys.filter((k) => typeof k === 'string' && k) : []
  );
  const historicalItemSet = new Set();
  for (const stepKey of historicalStepSet) {
    const id = extractItemIdFromStepKey(stepKey);
    if (id) historicalItemSet.add(id);
  }

  const trackPoolItems = getItemsForTrackLevel(safeTrack, safeLevel);
  const makeSplit = (variant) =>
    partitionTrackItemsVariant({
      trackId: safeTrack,
      level: safeLevel,
      variant,
      splitFlipped: false,
      includeLowerGrades,
    });

  if (safeOrder === 'reading_only' || safeOrder === 'writing_only') {
    const mode = safeOrder === 'writing_only' ? 'writing' : 'reading';
    const items = trackPoolItems;
    const shouldRotateSingle = Boolean(forceRefresh || blockedSigSet.size > 0);
    const hasCompletedPriorSingleSession =
      historicalStepSet.size >= Math.min(DEFAULT_STANDALONE_SESSION_SIZE, items.length);
    const baseVariant = forceRefresh ? daily.setIndex : 0;
    const plan = buildRefreshedSingleModePlan({
      items,
      mode,
      variant: baseVariant,
      sessionSize: items.length > DEFAULT_STANDALONE_SESSION_SIZE ? DEFAULT_STANDALONE_SESSION_SIZE : null,
      excludeStepKeys: shouldRotateSingle ? [...practicedStepSet] : [],
      historicalStepKeys:
        shouldRotateSingle && hasCompletedPriorSingleSession ? [...historicalStepSet] : [],
      avoidSignatures: [...blockedSigSet],
      avoidSequenceSignatures: [...blockedSeqSigSet],
      shuffle,
      shuffleSeed: shuffleSeed || `${todayDateKey}:${daily.setIndex}`,
    });
    return {
      variant: plan.variant,
      setLabelJa: formatSetLabelJa(plan.variant),
      splitFlipped: false,
      queueSteps: plan.steps,
      sessionSignature: buildSessionSignature(plan.steps),
      sequenceSignature: buildSessionSequenceSignature(plan.steps),
      overlapKanji: [],
      hasAlternative: plan.hasAlternative,
      mode,
    };
  }

  // Prefer deterministic exact variant when no refresh requested, nothing completed/excluded today,
  // and no prior-day studied steps exist yet (fresh learner always starts on Set 1 / Variant 0).
  const poolSize = trackPoolItems.length;
  const hasUnseenExpansion = poolSize > MAX_ITEMS_PER_HALF * 2 && historicalStepSet.size > 0;
  if (!forceRefresh && blockedSigSet.size === 0 && !hasUnseenExpansion) {
    const variant = splitFlipped ? 1 : 0;
    const split = makeSplit(variant);
    let readingSteps = split.readingItems.map((item) => ({ itemId: item.id, mode: 'reading' }));
    let writingSteps = split.writingItems.map((item) => ({ itemId: item.id, mode: 'writing' }));
    if (shuffle) {
      readingSteps = seededShuffleList(readingSteps, `${seedScope}:cr:${variant}:${shuffleSeed}`);
      writingSteps = seededShuffleList(writingSteps, `${seedScope}:cw:${variant}:${shuffleSeed}`);
    }
    const queueSteps = chainReadingAndWritingSteps(readingSteps, writingSteps, safeOrder);
    return {
      variant,
      setLabelJa: formatSetLabelJa(variant),
      splitFlipped: split.splitFlipped,
      queueSteps,
      sessionSignature: buildSessionSignature(queueSteps),
      sequenceSignature: buildSessionSequenceSignature(queueSteps),
      overlapKanji: split.overlapKanji,
      hasAlternative: true,
    };
  }

  // Search deterministic zero-overlap variants minimizing:
  //  1. same-day (mode, itemId) step overlap
  //  2. same-day itemId overlap (prevents repeating the same 12 words in Round 2 via R↔W flip!)
  //  3. same-day target kanji overlap (reduces kanji fatigue across rounds)
  //  4. historical (mode, itemId) step overlap (covers all kanji in both modes across days)
  //  5. historical itemId overlap (shows fresh kanji before flipping R↔W days later)
  //  6. deterministic date-rotated cycle rank (prevents getting stuck on [0,1,2,3] after full pool pass!)
  const MAX_VARIANTS = Math.min(128, Math.max(12, Math.ceil(poolSize / MAX_ITEMS_PER_HALF) * 2));
  const halfMax = Math.max(1, Math.floor(MAX_VARIANTS / 2));
  const dayIndex = computeDayIndex(todayDateKey);
  const dayCycleOffset =
    (((dayIndex * 4) % halfMax) + halfMax) % halfMax * 2 +
    (Math.abs(Math.floor((dayIndex * 4) / halfMax)) % 2);
  const useDayCycleTieBreaker = historicalStepSet.size > 0;

  const hasPreferredFlip = typeof preferredSplitFlipped === 'boolean';
  let best = null;
  const seenLocal = new Set();

  const isCandidateBetter = (cand, curBest) => {
    if (!curBest) return true;
    if (hasPreferredFlip) {
      if (cand.flipMatches && !curBest.flipMatches && cand.stepOverlap <= curBest.stepOverlap) {
        return true;
      }
      if (!cand.flipMatches && curBest.flipMatches && curBest.stepOverlap <= cand.stepOverlap) {
        return false;
      }
    }
    if (cand.stepOverlap !== curBest.stepOverlap) return cand.stepOverlap < curBest.stepOverlap;
    if (cand.sameDayItemOverlap !== curBest.sameDayItemOverlap) {
      return cand.sameDayItemOverlap < curBest.sameDayItemOverlap;
    }
    if (cand.sameDayKanjiOverlap !== curBest.sameDayKanjiOverlap) {
      return cand.sameDayKanjiOverlap < curBest.sameDayKanjiOverlap;
    }
    if (cand.historicalStepOverlap !== curBest.historicalStepOverlap) {
      return cand.historicalStepOverlap < curBest.historicalStepOverlap;
    }
    if (cand.historicalItemOverlap !== curBest.historicalItemOverlap) {
      return cand.historicalItemOverlap < curBest.historicalItemOverlap;
    }
    if (useDayCycleTieBreaker && cand.historicalStepOverlap > 0 && cand.cycleRank !== curBest.cycleRank) {
      return cand.cycleRank < curBest.cycleRank;
    }
    return false;
  };

  for (let v = 0; v < MAX_VARIANTS; v += 1) {
    const split = makeSplit(v);
    const rawSteps = [
      ...split.readingItems.map((item) => ({ itemId: item.id, mode: 'reading' })),
      ...split.writingItems.map((item) => ({ itemId: item.id, mode: 'writing' })),
    ];
    const sig = buildSessionSignature(rawSteps);
    if (seenLocal.has(sig)) continue;
    seenLocal.add(sig);
    if (blockedSigSet.has(sig)) continue;

    let stepOverlap = 0;
    let sameDayItemOverlap = 0;
    let historicalStepOverlap = 0;
    let historicalItemOverlap = 0;
    const candKanjiSet = new Set();

    for (const st of rawSteps) {
      const stepKey = `${st.mode}:${st.itemId}`;
      if (practicedStepSet.has(stepKey)) stepOverlap += 1;
      if (practicedItemSet.has(st.itemId)) sameDayItemOverlap += 1;
      if (historicalStepSet.has(stepKey)) historicalStepOverlap += 1;
      if (historicalItemSet.has(st.itemId)) historicalItemOverlap += 1;
      const it = getItemById(st.itemId);
      if (it) {
        for (const ch of getItemAllTargetKanji(it)) candKanjiSet.add(ch);
      }
    }
    let sameDayKanjiOverlap = 0;
    for (const ch of candKanjiSet) {
      if (practicedKanjiSet.has(ch)) sameDayKanjiOverlap += 1;
    }

    const flipMatches = hasPreferredFlip && split.splitFlipped === preferredSplitFlipped;
    const cycleRank = (((v - dayCycleOffset) % MAX_VARIANTS) + MAX_VARIANTS) % MAX_VARIANTS;
    const cand = {
      variant: v,
      split,
      sig,
      stepOverlap,
      sameDayItemOverlap,
      sameDayKanjiOverlap,
      historicalStepOverlap,
      historicalItemOverlap,
      flipMatches,
      cycleRank,
    };

    if (isCandidateBetter(cand, best)) {
      best = cand;
    }
  }

  const chosenVariant = best ? best.variant : daily.setIndex % MAX_VARIANTS;
  const chosenSplit = best ? best.split : makeSplit(chosenVariant);

  const allowedItemIds = buildAllowedItemIdsForScope({
    trackId: safeTrack,
    level: safeLevel,
    grade: safeGrade,
    includeLowerGrades,
  });
  const carryover = applyCappedWeakCarryover({
    readingItems: chosenSplit.readingItems,
    writingItems: chosenSplit.writingItems,
    learningBank,
    daily,
    allowedItemIds,
    blockedSigSet,
    excludedStepKeys: excludedStepKeysFromSigs,
  });
  let readingSteps = carryover.readingSteps;
  let writingSteps = carryover.writingSteps;

  if (shuffle) {
    readingSteps = seededShuffleList(readingSteps, `${seedScope}:cr:${chosenVariant}:${shuffleSeed}`);
    writingSteps = seededShuffleList(writingSteps, `${seedScope}:cw:${chosenVariant}:${shuffleSeed}`);
  }
  let queueSteps = chainReadingAndWritingSteps(readingSteps, writingSteps, safeOrder);
  let seqSig = buildSessionSequenceSignature(queueSteps);
  if (!best && blockedSeqSigSet.has(seqSig)) {
    readingSteps = seededShuffleList(readingSteps, `${seedScope}:cr:fb:${daily.setIndex}:${shuffleSeed}`);
    writingSteps = seededShuffleList(writingSteps, `${seedScope}:cw:fb:${daily.setIndex}:${shuffleSeed}`);
    queueSteps = chainReadingAndWritingSteps(readingSteps, writingSteps, safeOrder);
    seqSig = buildSessionSequenceSignature(queueSteps);
  }

  const finalReadingKanji = new Set();
  for (const st of readingSteps) {
    const it = getItemById(st.itemId);
    if (it) for (const ch of getItemAllTargetKanji(it)) finalReadingKanji.add(ch);
  }
  const finalWritingKanji = new Set();
  for (const st of writingSteps) {
    const it = getItemById(st.itemId);
    if (it) for (const ch of getItemAllTargetKanji(it)) finalWritingKanji.add(ch);
  }
  const finalOverlapKanji = [...finalReadingKanji].filter((ch) => finalWritingKanji.has(ch));

  return {
    variant: chosenVariant,
    setLabelJa: formatSetLabelJa(chosenVariant),
    splitFlipped: chosenSplit.splitFlipped,
    queueSteps,
    sessionSignature: buildSessionSignature(queueSteps),
    sequenceSignature: seqSig,
    overlapKanji: finalOverlapKanji,
    hasAlternative: Boolean(best),
  };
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
