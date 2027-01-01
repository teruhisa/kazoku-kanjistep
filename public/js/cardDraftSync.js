/**
 * Single-responsibility client helper: Card Session Identity & Local Draft Sync.
 *
 * Determines whether local ephemeral UI drafts (handwriting canvas strokes,
 * `teacherOverlayHidden` toggle, and in-progress reading text input) belong
 * to the exact same active card attempt or must be cleared when transitioning
 * across sessions, cards, sources, or cross-tab resets.
 */

const MONOTONIC_SESSION_COUNTERS = [
  'completedCount',
  'cleanCorrectCount',
  'hintedCount',
  'giveUpCount',
  'skipCount',
];

function getLearningBankTotalEntries(payload) {
  const allGrades = payload?.learningBank?.allGrades;
  if (!allGrades || typeof allGrades !== 'object') return null;
  const active = Number.isFinite(allGrades.activeCount) ? allGrades.activeCount : 0;
  const graduated = Number.isFinite(allGrades.graduatedCount) ? allGrades.graduatedCount : 0;
  return active + graduated;
}

/**
 * Builds a deterministic session-scoped identity key for the currently active card.
 * Returns `null` when no active card is displayed (e.g. session complete or uninitialized).
 */
export function buildCardSessionKey(payload) {
  if (!payload?.card || payload?.sessionProgress?.finished) {
    return null;
  }

  const sp = payload.sessionProgress || {};
  const source = sp.source ?? payload.preferences?.source ?? 'curriculum';
  const sessionOrder = sp.sessionOrder ?? payload.preferences?.sessionOrder ?? '';
  const splitFlipped = sp.splitFlipped ?? payload.preferences?.splitFlipped ?? false;
  const grade = payload.preferences?.grade ?? payload.card.itemGrade ?? '';
  const learningTrack = payload.preferences?.learningTrack ?? 'mext-elem';
  const trackLevel = payload.preferences?.trackLevel ?? String(grade);
  const mode = payload.card.mode ?? payload.preferences?.mode ?? '';
  const itemId = payload.card.itemId ?? '';
  const currentIndex = Number.isInteger(sp.currentIndex) ? sp.currentIndex : 0;
  const totalItems = Number.isInteger(sp.totalItems) ? sp.totalItems : '';
  const sessionId = sp.sessionId ?? '';
  const reinforcementScope = sp.reinforcementScope ?? '';
  const setVariant = sp.setVariant ?? '';

  return [
    source,
    sessionOrder,
    splitFlipped ? 'flipped' : 'std',
    learningTrack,
    trackLevel,
    grade,
    mode,
    itemId,
    currentIndex,
    totalItems,
    sessionId,
    reinforcementScope,
    setVariant,
  ].join('|');
}

/**
 * Returns `true` when transitioning from `prevPayload` to `nextPayload` represents
 * a new card, a different session/source/scope/index, a Give Up transition, or a
 * reset back to a fresh attempt, meaning local writing strokes, `teacherOverlayHidden`,
 * and reading drafts MUST be cleared instead of carried over.
 *
 * Returns `false` when staying on the exact same active card attempt (e.g., toggling
 * English Hint, 4-Choice Hint, Learning Bank drawer, design switcher, left/right hand,
 * pencil-only mode, or submitting/checking an answer on the current attempt).
 */
export function shouldClearLocalCardDrafts(prevPayload, nextPayload) {
  const nextKey = buildCardSessionKey(nextPayload);
  if (!nextKey) return true;

  const prevKey = buildCardSessionKey(prevPayload);
  if (!prevKey || prevKey !== nextKey) return true;

  const prevAttempt = prevPayload.card.attempt || {};
  const nextAttempt = nextPayload.card.attempt || {};

  // Resolved or failed attempt resetting back to a fresh pending card (or incompatible resolved state)
  const prevStatus = prevAttempt.status ?? 'pending';
  const nextStatus = nextAttempt.status ?? 'pending';
  if (prevStatus !== 'pending' && nextStatus === 'pending') return true;
  if ((prevStatus === 'correct' || prevStatus === 'gave_up') && nextStatus !== prevStatus) {
    return true;
  }
  if (prevAttempt.canAdvance && !nextAttempt.canAdvance) return true;
  if (prevAttempt.gaveUp && !nextAttempt.gaveUp) return true;
  // Transitioning into Give Up clears in-progress reading input and writing strokes
  // (including cross-tab updates), while post-Give-Up preference toggles stay non-destructive.
  if (!prevAttempt.gaveUp && nextAttempt.gaveUp) return true;

  // Attempt-level monotonic flags cannot legitimately flip true -> false on the same attempt
  if (prevPayload.card.hint?.visible && !nextPayload.card.hint?.visible) return true;
  if (prevAttempt.usedHint && !nextAttempt.usedHint) return true;
  if (prevAttempt.choiceHintVisible && !nextAttempt.choiceHintVisible) return true;
  if (
    prevPayload.card.readingExercise?.choiceHintVisible &&
    !nextPayload.card.readingExercise?.choiceHintVisible
  ) {
    return true;
  }
  if (prevAttempt.recordedInBank && !nextAttempt.recordedInBank) return true;
  if (
    prevPayload.card.writingExercise?.showStrokeOrderDemo &&
    !nextPayload.card.writingExercise?.showStrokeOrderDemo &&
    !(prevStatus === 'incorrect' && nextStatus === 'correct')
  ) {
    return true;
  }

  // Session progress counters are strictly non-decreasing within a single session
  const prevSp = prevPayload.sessionProgress || {};
  const nextSp = nextPayload.sessionProgress || {};
  for (const field of MONOTONIC_SESSION_COUNTERS) {
    if (
      Number.isFinite(prevSp[field]) &&
      Number.isFinite(nextSp[field]) &&
      nextSp[field] < prevSp[field]
    ) {
      return true;
    }
  }

  // Global Learning Bank total entries (active + graduated) only decrease on progress reset
  const prevBankTotal = getLearningBankTotalEntries(prevPayload);
  const nextBankTotal = getLearningBankTotalEntries(nextPayload);
  if (prevBankTotal !== null && nextBankTotal !== null && nextBankTotal < prevBankTotal) {
    return true;
  }

  return false;
}
