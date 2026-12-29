/**
 * Single-responsibility domain module: Reinforcement Learning Bank Engine.
 *
 * Tracks every Reading and Writing item where the learner:
 *  - activated Hint Mode (English translation),
 *  - gave up (showed answer / stroke-by-stroke animation),
 *  - skipped the item, or
 *  - submitted an incorrect answer.
 *
 * Uses a transparent Leitner-inspired reinforcement priority queue:
 *  - Active weak items stay in the Learning Bank until the learner achieves
 *    `GRADUATION_CLEAN_STREAK` (2) consecutive clean, unassisted recalls.
 *  - Reading and Writing mastery are tracked independently per `(itemId, mode)`.
 */

export const GRADUATION_CLEAN_STREAK = 2;

export function makeBankKey(itemId, mode) {
  return `${mode}:${itemId}`;
}

export function createEmptyLearningBank() {
  return {};
}

function createInitialEntry({ itemId, mode, grade, nowIso }) {
  return {
    key: makeBankKey(itemId, mode),
    itemId,
    mode,
    grade,
    status: 'active', // 'active' | 'graduated'
    box: 1, // 1 = urgent, 2 = reinforcing, 3 = graduated
    cleanStreak: 0,
    hintCount: 0,
    giveUpCount: 0,
    skipCount: 0,
    wrongCount: 0,
    correctCount: 0,
    lastReason: null,
    addedAt: nowIso,
    updatedAt: nowIso,
  };
}

/**
 * Records a learner outcome for `(itemId, mode)` and returns a new immutable bank snapshot.
 *
 * @param {Record<string, object>} bank - Existing learning bank map.
 * @param {object} event
 * @param {string} event.itemId
 * @param {'reading'|'writing'} event.mode
 * @param {number} event.grade
 * @param {'hint_used'|'gave_up'|'skipped'|'wrong'|'correct_with_hint'|'correct_after_retry'|'clean_correct'} event.outcome
 * @param {string} [event.nowIso]
 */
export function recordLearningEvent(bank, { itemId, mode, grade, outcome, nowIso = new Date().toISOString() }) {
  const key = makeBankKey(itemId, mode);
  const existing = bank[key];

  // Clean correct on an item never in the bank keeps the bank uncluttered
  if (outcome === 'clean_correct' && !existing) {
    return bank;
  }

  const entry = existing
    ? { ...existing }
    : createInitialEntry({ itemId, mode, grade, nowIso });

  entry.grade = grade ?? entry.grade;
  entry.updatedAt = nowIso;

  switch (outcome) {
    case 'hint_used':
      entry.hintCount += 1;
      entry.status = 'active';
      entry.box = 1;
      entry.cleanStreak = 0;
      entry.lastReason = 'hint_used';
      break;
    case 'gave_up':
      entry.giveUpCount += 1;
      entry.status = 'active';
      entry.box = 1;
      entry.cleanStreak = 0;
      entry.lastReason = 'gave_up';
      break;
    case 'skipped':
      entry.skipCount += 1;
      entry.status = 'active';
      entry.box = 1;
      entry.cleanStreak = 0;
      entry.lastReason = 'skipped';
      break;
    case 'wrong':
      entry.wrongCount += 1;
      entry.status = 'active';
      entry.box = 1;
      entry.cleanStreak = 0;
      entry.lastReason = 'wrong';
      break;
    case 'correct_with_hint':
      entry.correctCount += 1;
      entry.status = 'active';
      entry.box = 1;
      entry.cleanStreak = 0;
      entry.lastReason = 'hint_used';
      break;
    case 'correct_after_retry':
      entry.correctCount += 1;
      entry.status = 'active';
      entry.box = 1;
      entry.cleanStreak = 0;
      entry.lastReason = 'correct_after_retry';
      break;
    case 'clean_correct':
      entry.correctCount += 1;
      entry.cleanStreak += 1;
      entry.lastReason = 'clean_correct';
      if (entry.cleanStreak >= GRADUATION_CLEAN_STREAK) {
        entry.status = 'graduated';
        entry.box = 3;
      } else {
        entry.status = 'active';
        entry.box = 2;
      }
      break;
    default:
      return bank;
  }

  return {
    ...bank,
    [key]: entry,
  };
}

/**
 * Deterministic priority score for reinforcement ordering (higher = practice sooner).
 */
export function computeReinforcementPriority(entry) {
  if (!entry || entry.status !== 'active') return 0;
  const urgency =
    entry.giveUpCount * 40 +
    entry.skipCount * 30 +
    entry.wrongCount * 25 +
    entry.hintCount * 15;
  const boxWeight = entry.box === 1 ? 20 : 5;
  return urgency + boxWeight;
}

/**
 * Returns active Learning Bank entries sorted by reinforcement priority (highest first).
 */
export function getActiveBankEntries(bank, { grade = null, mode = null } = {}) {
  return Object.values(bank || {})
    .filter((entry) => {
      if (entry.status !== 'active') return false;
      if (grade !== null && entry.grade !== grade) return false;
      if (mode !== null && entry.mode !== mode) return false;
      return true;
    })
    .map((entry) => ({
      ...entry,
      priority: computeReinforcementPriority(entry),
    }))
    .sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      return String(a.updatedAt).localeCompare(String(b.updatedAt));
    });
}

export function getGraduatedBankEntries(bank, { grade = null, mode = null } = {}) {
  return Object.values(bank || {}).filter((entry) => {
    if (entry.status !== 'graduated') return false;
    if (grade !== null && entry.grade !== grade) return false;
    if (mode !== null && entry.mode !== mode) return false;
    return true;
  });
}

export function summarizeLearningBank(bank, grade = null) {
  const allActive = getActiveBankEntries(bank, { grade });
  const readingActive = allActive.filter((e) => e.mode === 'reading');
  const writingActive = allActive.filter((e) => e.mode === 'writing');
  const graduated = getGraduatedBankEntries(bank, { grade });

  const totalHints = allActive.reduce((sum, e) => sum + e.hintCount, 0);
  const totalGiveUps = allActive.reduce((sum, e) => sum + e.giveUpCount, 0);
  const totalSkips = allActive.reduce((sum, e) => sum + e.skipCount, 0);

  return {
    activeCount: allActive.length,
    readingCount: readingActive.length,
    writingCount: writingActive.length,
    graduatedCount: graduated.length,
    totalHints,
    totalGiveUps,
    totalSkips,
    entries: allActive,
  };
}
