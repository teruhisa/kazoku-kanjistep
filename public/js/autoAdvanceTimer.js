/**
 * Single-responsibility client helper: Keyed Auto-Advance Countdown Controller.
 *
 * Manages an idempotent per-second countdown inside `[data-testid="attempt-feedback"]`
 * strictly when the active card has `attempt.status === 'correct'` and a valid
 * next step (or session summary) exists.
 *
 * Invariants:
 *  - Zero external dependencies; injectable timers & storage for deterministic tests.
 *  - At most one active interval timer at any time.
 *  - Re-rendering the exact same correct card key never resets or double-schedules.
 *  - Fires `onAdvance(firedKey)` at most once per card key.
 *  - Automatically pauses when blocked (drawers, feedback overlay, hidden tab)
 *    and clears immediately on navigation, non-correct status, `cancel()`, or `dispose()`.
 */

import { buildCardSessionKey } from './cardDraftSync.js';

export const DEFAULT_AUTO_ADVANCE_SECONDS = 2;
export const AUTO_ADVANCE_STORAGE_KEY = 'jyouyou_kanji_learner.autoAdvance.v1';

/**
 * Reads the persisted auto-advance preference (`true` by default when absent/unreadable).
 */
export function readAutoAdvancePreference(
  storage = null,
  storageKey = AUTO_ADVANCE_STORAGE_KEY,
  fallback = true
) {
  if (!storage || typeof storage.getItem !== 'function') {
    return Boolean(fallback);
  }
  try {
    const raw = storage.getItem(storageKey);
    if (raw == null || raw === '') return Boolean(fallback);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && typeof parsed.enabled === 'boolean') {
      return parsed.enabled;
    }
    if (typeof parsed === 'boolean') return parsed;
    return Boolean(fallback);
  } catch {
    return Boolean(fallback);
  }
}

/**
 * Persists the auto-advance preference safely (swallows storage quota/security errors).
 */
export function writeAutoAdvancePreference(
  storage,
  enabled,
  storageKey = AUTO_ADVANCE_STORAGE_KEY
) {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    storage.setItem(storageKey, JSON.stringify({ enabled: Boolean(enabled) }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns a deterministic key for a resolved-correct card eligible for auto-advance,
 * or `null` when the card is pending, incorrect, gave up, finished, or missing.
 */
export function buildAutoAdvanceKey(payload) {
  const cardKey = buildCardSessionKey(payload);
  if (!cardKey) return null;
  const attempt = payload?.card?.attempt;
  if (!attempt || attempt.status !== 'correct' || !attempt.canAdvance) {
    return null;
  }
  return `${cardKey}|correct`;
}

/**
 * Describes what the next advance action will lead to, or returns `null` if
 * auto-advance must not run for this payload.
 */
export function resolveAutoAdvanceTarget(payload) {
  const key = buildAutoAdvanceKey(payload);
  if (!key) return null;

  const sp = payload?.sessionProgress;
  if (!sp || sp.finished) return null;
  if (!Number.isInteger(sp.totalItems) || sp.totalItems <= 0) return null;
  if (!Number.isInteger(sp.currentIndex) || sp.currentIndex < 0 || sp.currentIndex >= sp.totalItems) {
    return null;
  }

  const nextIndex = sp.currentIndex + 1;
  if (nextIndex >= sp.totalItems) {
    return {
      key,
      targetKind: 'complete',
      labelJa: 'おわりの画面まで',
      labelJaAnnotated: 'おわりの{画面|がめん}まで',
      labelEn: 'Summary in',
      pausedLabelEn: 'Summary paused',
      disabledLabelEn: 'Auto-advance off',
    };
  }

  const currentMode = payload.card.mode === 'writing' ? 'writing' : 'reading';
  const nextOverviewStep = Array.isArray(sp.stepsOverview) ? sp.stepsOverview[nextIndex] : null;
  const nextMode =
    nextOverviewStep?.mode === 'writing' || nextOverviewStep?.mode === 'reading'
      ? nextOverviewStep.mode
      : currentMode;

  if (nextMode === 'writing') {
    const isTransitionFromReading = currentMode === 'reading';
    return {
      key,
      targetKind: 'writing',
      labelJa: isTransitionFromReading ? 'つぎの書き問題まで' : 'つぎの漢字まで',
      labelJaAnnotated: isTransitionFromReading
        ? 'つぎの{書|か}き{問題|もんだい}まで'
        : 'つぎの{漢字|かんじ}まで',
      labelEn: isTransitionFromReading ? 'Writing challenge in' : 'Next word in',
      pausedLabelEn: isTransitionFromReading ? 'Writing challenge paused' : 'Next word paused',
      disabledLabelEn: 'Auto-advance off',
    };
  }

  return {
    key,
    targetKind: 'reading',
    labelJa: 'つぎの文まで',
    labelJaAnnotated: 'つぎの{文|ぶん}まで',
    labelEn: 'Next sentence in',
    pausedLabelEn: 'Next sentence paused',
    disabledLabelEn: 'Auto-advance off',
  };
}

function normalizeDurationSeconds(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_AUTO_ADVANCE_SECONDS;
  return Math.max(1, Math.round(num));
}

function serializeSnapshotKey(snap) {
  return [
    snap.activeKey || '',
    snap.status,
    snap.enabled ? '1' : '0',
    snap.remainingSeconds,
    snap.durationSeconds,
    snap.pauseReason || '',
    snap.targetMeta?.targetKind || '',
    snap.targetMeta?.labelJa || '',
  ].join('|');
}

/**
 * Creates a single-responsibility auto-advance countdown controller.
 */
export function createAutoAdvanceController({
  durationSeconds = DEFAULT_AUTO_ADVANCE_SECONDS,
  enabled,
  storage = null,
  storageKey = AUTO_ADVANCE_STORAGE_KEY,
  setIntervalFn = (fn, ms) => globalThis.setInterval(fn, ms),
  clearIntervalFn = (id) => globalThis.clearInterval(id),
  nowFn = () => Date.now(),
  isBlocked = () => false,
  onChange = null,
  onAdvance = null,
} = {}) {
  const safeDuration = normalizeDurationSeconds(durationSeconds);
  let isEnabled =
    typeof enabled === 'boolean'
      ? enabled
      : readAutoAdvancePreference(storage, storageKey, true);

  let activeKey = null;
  let targetMeta = null;
  let status = 'idle'; // 'idle' | 'running' | 'paused' | 'disabled' | 'fired'
  let remainingSeconds = safeDuration;
  let pauseReason = null; // null | 'user' | 'overlay' | 'hint' | 'guide' | 'blocked'
  let intervalId = null;
  let segmentStartedAt = null;
  let pausedCarryMs = 0;
  let disposed = false;
  let lastEmittedKey = '';

  function clearTimer() {
    if (intervalId !== null) {
      clearIntervalFn(intervalId);
      intervalId = null;
    }
  }

  function getSmoothProgressRatio(now = nowFn()) {
    const totalMs = safeDuration * 1000;
    if (totalMs <= 0) return 0;
    if (status === 'fired') return 0;
    if (status === 'idle' || status === 'disabled') return 1;
    let carryMs = pausedCarryMs;
    if (status === 'running' && segmentStartedAt !== null) {
      const elapsed = Math.max(0, Number(now) - segmentStartedAt);
      carryMs = Math.min(1000, pausedCarryMs + elapsed);
    }
    const exactRemainingMs = Math.max(0, remainingSeconds * 1000 - carryMs);
    return Math.max(0, Math.min(1, exactRemainingMs / totalMs));
  }

  function getSnapshot() {
    const visible = Boolean(activeKey && targetMeta && status !== 'idle');
    const progressRatio =
      safeDuration > 0 ? Math.max(0, Math.min(1, remainingSeconds / safeDuration)) : 0;
    return {
      activeKey,
      targetMeta,
      status,
      enabled: isEnabled,
      remainingSeconds,
      durationSeconds: safeDuration,
      progressRatio,
      smoothProgressRatio: getSmoothProgressRatio(),
      pauseReason,
      visible,
    };
  }

  function emit({ force = false } = {}) {
    if (typeof onChange !== 'function') return;
    const snap = getSnapshot();
    const sig = serializeSnapshotKey(snap);
    if (!force && sig === lastEmittedKey) return;
    lastEmittedKey = sig;
    onChange(snap);
  }

  function checkBlocked(overrideBlocked) {
    if (overrideBlocked === true) return true;
    try {
      return Boolean(isBlocked());
    } catch {
      return false;
    }
  }

  function handleTick() {
    if (disposed || status !== 'running' || !activeKey) {
      clearTimer();
      return;
    }
    if (checkBlocked(false)) {
      pause('overlay');
      return;
    }

    remainingSeconds = Math.max(0, remainingSeconds - 1);
    pausedCarryMs = 0;
    if (remainingSeconds > 0) {
      segmentStartedAt = nowFn();
      emit();
      return;
    }

    clearTimer();
    segmentStartedAt = null;
    const firedKey = activeKey;
    status = 'fired';
    pauseReason = null;
    emit();
    if (typeof onAdvance === 'function') {
      let advanced = true;
      try {
        advanced = onAdvance(firedKey) !== false;
      } catch {
        advanced = false;
      }
      if (!advanced && !disposed && activeKey === firedKey && status === 'fired') {
        status = 'paused';
        pauseReason = 'blocked';
        remainingSeconds = 1;
        pausedCarryMs = 0;
        segmentStartedAt = null;
        emit();
      }
    }
  }

  function startTimer() {
    clearTimer();
    if (disposed || !activeKey || !isEnabled || remainingSeconds <= 0) return;
    status = 'running';
    pauseReason = null;
    pausedCarryMs = 0;
    segmentStartedAt = nowFn();
    intervalId = setIntervalFn(handleTick, 1000);
  }

  function sync(payload, { blocked = false } = {}) {
    if (disposed) return getSnapshot();

    const nextTarget = resolveAutoAdvanceTarget(payload);
    if (!nextTarget) {
      if (activeKey !== null || status !== 'idle' || intervalId !== null) {
        clearTimer();
        activeKey = null;
        targetMeta = null;
        status = 'idle';
        remainingSeconds = safeDuration;
        pausedCarryMs = 0;
        segmentStartedAt = null;
        pauseReason = null;
        emit();
      }
      return getSnapshot();
    }

    const currentlyBlocked = checkBlocked(blocked);

    if (nextTarget.key !== activeKey) {
      clearTimer();
      activeKey = nextTarget.key;
      targetMeta = nextTarget;
      remainingSeconds = safeDuration;
      pausedCarryMs = 0;
      segmentStartedAt = null;
      pauseReason = null;

      if (!isEnabled) {
        status = 'disabled';
      } else if (currentlyBlocked) {
        status = 'paused';
        pauseReason = 'overlay';
      } else {
        startTimer();
      }
      emit();
      return getSnapshot();
    }

    // Same active correct card key — preserve timer state without double-scheduling or resetting.
    targetMeta = nextTarget;
    if (!isEnabled && status !== 'disabled' && status !== 'fired') {
      clearTimer();
      status = 'disabled';
      pauseReason = null;
      emit();
    } else if (currentlyBlocked && status === 'running') {
      pause('overlay');
    }

    return getSnapshot();
  }

  function pause(reason = 'user') {
    if (disposed || status !== 'running') {
      if (!disposed && status === 'paused' && reason === 'user' && pauseReason !== 'user') {
        pauseReason = 'user';
        emit();
      }
      return false;
    }
    if (segmentStartedAt !== null) {
      pausedCarryMs = Math.min(950, pausedCarryMs + Math.max(0, nowFn() - segmentStartedAt));
      segmentStartedAt = null;
    }
    clearTimer();
    status = 'paused';
    pauseReason = reason;
    emit();
    return true;
  }

  function resume() {
    if (
      disposed ||
      !activeKey ||
      !isEnabled ||
      status !== 'paused' ||
      remainingSeconds <= 0 ||
      checkBlocked(false)
    ) {
      return false;
    }
    startTimer();
    emit();
    return true;
  }

  function togglePaused() {
    if (status === 'running') return pause('user');
    if (status === 'paused') return resume();
    return false;
  }

  function setEnabled(nextEnabled, { blocked = false } = {}) {
    if (disposed) return getSnapshot();
    const flag = Boolean(nextEnabled);
    isEnabled = flag;
    writeAutoAdvancePreference(storage, flag, storageKey);

    if (!activeKey || status === 'idle') {
      emit();
      return getSnapshot();
    }

    if (!flag) {
      clearTimer();
      if (status !== 'fired') {
        status = 'disabled';
        pauseReason = null;
      }
      emit();
      return getSnapshot();
    }

    // Re-enabling on the current eligible card resets a fresh full countdown when coming from disabled.
    if (status === 'disabled') {
      remainingSeconds = safeDuration;
      pausedCarryMs = 0;
      segmentStartedAt = null;
      if (checkBlocked(blocked)) {
        status = 'paused';
        pauseReason = 'overlay';
      } else {
        startTimer();
      }
      emit();
    }
    return getSnapshot();
  }

  function toggleEnabled({ blocked = false } = {}) {
    return setEnabled(!isEnabled, { blocked });
  }

  function cancel() {
    if (activeKey === null && status === 'idle' && intervalId === null) {
      return;
    }
    clearTimer();
    activeKey = null;
    targetMeta = null;
    status = 'idle';
    remainingSeconds = safeDuration;
    pausedCarryMs = 0;
    segmentStartedAt = null;
    pauseReason = null;
    emit();
  }

  function dispose() {
    clearTimer();
    disposed = true;
    activeKey = null;
    targetMeta = null;
    status = 'idle';
    pausedCarryMs = 0;
    segmentStartedAt = null;
    pauseReason = null;
  }

  return {
    sync,
    pause,
    resume,
    togglePaused,
    setEnabled,
    toggleEnabled,
    cancel,
    dispose,
    getSnapshot,
    getSmoothProgressRatio,
  };
}
