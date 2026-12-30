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
  buildSessionSequenceSignature,
  buildSessionSignature,
  ensureDailyProgressForDate,
  formatSetLabelJa,
} from './dailySessionTracker.js';
import { toLocalDateKey } from './streakCalendar.js';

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

/**
 * Deterministically partitions a grade's curriculum items into two balanced halves
 * (`setA` and `setB`) that share ZERO target kanji characters for the given `variant`.
 *
 * Variant 0 = standard A/B, Variant 1 = flipped B/A (0 step-key overlap with Variant 0),
 * Variant 2 = mixed C/D, Variant 3 = flipped D/C (0 step-key overlap with Variant 2).
 */
export function partitionGradeItemsVariant(
  grade,
  { variant = 0, splitFlipped = false } = {}
) {
  const safeGrade = clampElementaryGrade(grade);
  const safeVariant = Number.isInteger(variant) && variant >= 0 ? variant : 0;
  const variantBase = Math.floor(safeVariant / 2);
  const effectiveFlipped = safeVariant % 2 === 1 ? !splitFlipped : Boolean(splitFlipped);

  const items = getItemsForGrade(safeGrade);
  const n = items.length;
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

  const setA = setAIndices.map((i) => items[i]);
  const setB = setBIndices.map((i) => items[i]);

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
    grade: safeGrade,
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
  const baseSplit = partitionGradeItemsVariant(safeGrade, {
    variant: variantBase * 2,
    splitFlipped: false,
  });

  const lowerPerHalf = getCumulativeLowerQuotaPerHalf(safeGrade);
  const curPerHalf = Math.max(1, 6 - lowerPerHalf);

  const rotateSlice = (arr, count, offset) => {
    if (arr.length === 0 || count <= 0) return [];
    const start = ((offset % arr.length) + arr.length) % arr.length;
    const out = [];
    for (let i = 0; i < Math.min(count, arr.length); i += 1) {
      out.push(arr[(start + i) % arr.length]);
    }
    return out;
  };

  const setA = rotateSlice(baseSplit.readingItems, curPerHalf, variantBase * 2);
  const setB = rotateSlice(baseSplit.writingItems, curPerHalf, variantBase * 2);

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

function buildRefreshedSingleModePlan({
  items,
  mode,
  variant = 0,
  sessionSize = null,
  excludeStepKeys = [],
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
  const avoidSigs = new Set(Array.isArray(avoidSignatures) ? avoidSignatures : []);
  const avoidSeqSigs = new Set(Array.isArray(avoidSequenceSignatures) ? avoidSequenceSignatures : []);

  const unpracticed = pool.filter((it) => !excluded.has(`${safeMode}:${it.id}`));
  const practiced = pool.filter((it) => excluded.has(`${safeMode}:${it.id}`));

  const makeSteps = (orderedItems) => orderedItems.map((item) => ({ itemId: item.id, mode: safeMode }));

  if (unpracticed.length >= targetSize && targetSize < pool.length) {
    const baseVar = Number.isInteger(variant) && variant >= 0 ? variant : 0;
    const startOffset = (baseVar * targetSize) % unpracticed.length;
    const rotated = [...unpracticed.slice(startOffset), ...unpracticed.slice(0, startOffset)];
    let candidate = makeSteps(rotated.slice(0, targetSize));
    if (shuffle) {
      candidate = seededShuffleList(candidate, `${safeMode}:u:${shuffleSeed}`);
    }
    return { steps: candidate, variant: baseVar, hasAlternative: true };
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
    if (
      safeVariant === 0 &&
      !sessionSize &&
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
      sessionSize,
      excludeStepKeys,
      avoidSignatures,
      avoidSequenceSignatures,
      shuffle,
      shuffleSeed: `${safeGrade}:${mode[0]}:${shuffleSeed}`,
    });
  }

  const split = partitionCumulativeGradeItemsVariant(safeGrade, {
    variant: safeVariant,
    splitFlipped: false,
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

/**
 * Selects a fresh, non-repeating curriculum session plan for the given day and grade.
 *
 * For chained alternating (`interleaved`) sessions:
 *  - Evaluates deterministic zero-overlap 6R + 6W partitions (`variant` 0..11).
 *  - Strictly skips any unordered `(mode, itemId)` signature already completed today.
 *  - Among unused signatures, selects the one with the fewest overlapping `(mode, itemId)`
 *    step keys compared to today's practiced items (so Session 2 is always the flipped Set B/A
 *    with 0 step-key overlap against Session 1, and Sessions 3 & 4 are distinct Sets C/D & D/C).
 *
 * For standalone `reading_only` / `writing_only` sessions:
 *  - Excludes already-practiced items first when a subset is requested, and rotates/shuffles
 *    deterministically so the sequence signature never repeats on the same day.
 */
export function selectFreshCurriculumPlan({
  grade,
  sessionOrder = DEFAULT_CHAINED_SESSION_ORDER,
  splitFlipped = false,
  includeLowerGrades = true,
  preferredSplitFlipped = null,
  dailyProgress = null,
  excludeSignatures = [],
  excludeSequenceSignatures = [],
  todayDateKey = toLocalDateKey(),
  forceRefresh = false,
  shuffle = false,
  shuffleSeed = '',
} = {}) {
  const safeGrade = clampElementaryGrade(grade);
  const safeOrder = sanitizeSessionOrder(sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);
  const daily = ensureDailyProgressForDate(dailyProgress, todayDateKey);
  const completedSigSet = new Set(daily.completedSignatures);
  const blockedSigSet = new Set([
    ...daily.completedSignatures,
    ...(Array.isArray(excludeSignatures) ? excludeSignatures.filter((s) => typeof s === 'string' && s) : []),
  ]);
  const blockedSeqSigSet = new Set([
    ...daily.completedSequenceSignatures,
    ...(Array.isArray(excludeSequenceSignatures)
      ? excludeSequenceSignatures.filter((s) => typeof s === 'string' && s)
      : []),
  ]);
  const practicedStepSet = new Set(daily.practicedStepKeys);

  if (safeOrder === 'reading_only' || safeOrder === 'writing_only') {
    const mode = safeOrder === 'writing_only' ? 'writing' : 'reading';
    const baseVariant = forceRefresh ? daily.setIndex : 0;
    const plan = buildRefreshedSingleModePlan({
      items: getItemsForGrade(safeGrade),
      mode,
      variant: baseVariant,
      excludeStepKeys: daily.practicedStepKeys,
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

  // Prefer deterministic exact variant when no refresh requested and nothing completed/excluded yet
  if (!forceRefresh && blockedSigSet.size === 0) {
    const variant = splitFlipped ? 1 : 0;
    const split = partitionCumulativeGradeItemsVariant(safeGrade, {
      variant,
      splitFlipped: false,
      includeLowerGrades,
    });
    let readingSteps = split.readingItems.map((item) => ({ itemId: item.id, mode: 'reading' }));
    let writingSteps = split.writingItems.map((item) => ({ itemId: item.id, mode: 'writing' }));
    if (shuffle) {
      readingSteps = seededShuffleList(readingSteps, `${safeGrade}:cr:${variant}:${shuffleSeed}`);
      writingSteps = seededShuffleList(writingSteps, `${safeGrade}:cw:${variant}:${shuffleSeed}`);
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

  // Search deterministic zero-overlap variants for an unseen signature with minimal overlap
  // (and matching `preferredSplitFlipped` when caller explicitly flipped Set A/B).
  const MAX_VARIANTS = 12;
  const hasPreferredFlip = typeof preferredSplitFlipped === 'boolean';
  let best = null;
  const seenLocal = new Set();

  for (let v = 0; v < MAX_VARIANTS; v += 1) {
    const split = partitionCumulativeGradeItemsVariant(safeGrade, {
      variant: v,
      splitFlipped: false,
      includeLowerGrades,
    });
    const rawSteps = [
      ...split.readingItems.map((item) => ({ itemId: item.id, mode: 'reading' })),
      ...split.writingItems.map((item) => ({ itemId: item.id, mode: 'writing' })),
    ];
    const sig = buildSessionSignature(rawSteps);
    if (seenLocal.has(sig)) continue;
    seenLocal.add(sig);
    if (blockedSigSet.has(sig)) continue;

    let stepOverlap = 0;
    for (const st of rawSteps) {
      if (practicedStepSet.has(`${st.mode}:${st.itemId}`)) {
        stepOverlap += 1;
      }
    }
    const flipMatches = hasPreferredFlip && split.splitFlipped === preferredSplitFlipped;

    const isBetter =
      !best ||
      (flipMatches && !best.flipMatches && stepOverlap <= best.stepOverlap) ||
      (flipMatches === best.flipMatches && stepOverlap < best.stepOverlap);

    if (isBetter) {
      best = { variant: v, split, sig, stepOverlap, flipMatches };
      if (
        stepOverlap === 0 &&
        (!hasPreferredFlip || flipMatches) &&
        (completedSigSet.size === 0 || v === 1 || hasPreferredFlip)
      ) {
        break;
      }
    }
  }

  const chosenVariant = best ? best.variant : daily.setIndex % 4;
  const chosenSplit = best
    ? best.split
    : partitionCumulativeGradeItemsVariant(safeGrade, {
        variant: chosenVariant,
        splitFlipped: false,
        includeLowerGrades,
      });
  let readingSteps = chosenSplit.readingItems.map((item) => ({ itemId: item.id, mode: 'reading' }));
  let writingSteps = chosenSplit.writingItems.map((item) => ({ itemId: item.id, mode: 'writing' }));

  if (shuffle) {
    readingSteps = seededShuffleList(readingSteps, `${safeGrade}:cr:${chosenVariant}:${shuffleSeed}`);
    writingSteps = seededShuffleList(writingSteps, `${safeGrade}:cw:${chosenVariant}:${shuffleSeed}`);
  }
  let queueSteps = chainReadingAndWritingSteps(readingSteps, writingSteps, safeOrder);
  let seqSig = buildSessionSequenceSignature(queueSteps);
  if (!best && blockedSeqSigSet.has(seqSig)) {
    readingSteps = seededShuffleList(readingSteps, `${safeGrade}:cr:fb:${daily.setIndex}:${shuffleSeed}`);
    writingSteps = seededShuffleList(writingSteps, `${safeGrade}:cw:fb:${daily.setIndex}:${shuffleSeed}`);
    queueSteps = chainReadingAndWritingSteps(readingSteps, writingSteps, safeOrder);
    seqSig = buildSessionSequenceSignature(queueSteps);
  }

  return {
    variant: chosenVariant,
    setLabelJa: formatSetLabelJa(chosenVariant),
    splitFlipped: chosenSplit.splitFlipped,
    queueSteps,
    sessionSignature: buildSessionSignature(queueSteps),
    sequenceSignature: seqSig,
    overlapKanji: chosenSplit.overlapKanji,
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
