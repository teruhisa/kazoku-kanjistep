/**
 * Single-responsibility client helper: Parent Reward Redemption & Coin-Spend Animator.
 *
 * Detects when a parent accepts/redeems a reward (either locally or synced live from
 * the Parent Portal on another device) so the child's Rewards screen can play:
 *  - A smooth coin-spend countdown (`fromCoins -> toCoins`) + `-cost` spend burst badge.
 *  - A celebratory reveal animation of the exact reward item the parent chose.
 *
 * Never fires a false celebration on initial hydration or progress resets.
 */

import { toSafeCoinCount } from './coinEarnAnimator.js';

export const DEFAULT_REDEMPTION_DURATION_MS = 4800;
export const DEFAULT_COIN_SPEND_COUNT_MS = 950;

function normalizePositiveMs(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.max(50, Math.round(n)) : fallback;
}

function easeOutCubic(t) {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - (1 - clamped) ** 3;
}

/**
 * Pure interpolation helper for the coin spend countdown (`fromCoins -> toCoins`).
 */
export function computeAnimatedSpendCoins(snapshot, elapsedMs = snapshot?.elapsedMs || 0) {
  if (!snapshot || !snapshot.active) {
    return toSafeCoinCount(snapshot?.toCoins) ?? 0;
  }
  const from = toSafeCoinCount(snapshot.fromCoins) ?? 0;
  const to = toSafeCoinCount(snapshot.toCoins) ?? 0;
  const countMs = normalizePositiveMs(snapshot.countDurationMs, DEFAULT_COIN_SPEND_COUNT_MS);
  const progress = easeOutCubic(Math.max(0, elapsedMs) / countMs);
  return Math.round(from - (from - to) * progress);
}

export function createRewardRedemptionAnimator({
  durationMs = DEFAULT_REDEMPTION_DURATION_MS,
  countDurationMs = DEFAULT_COIN_SPEND_COUNT_MS,
  nowFn = () => Date.now(),
  setTimeoutFn = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeoutFn = (id) => globalThis.clearTimeout(id),
  onExpire = null,
} = {}) {
  const safeDurationMs = normalizePositiveMs(durationMs, DEFAULT_REDEMPTION_DURATION_MS);
  const safeCountDurationMs = normalizePositiveMs(countDurationMs, DEFAULT_COIN_SPEND_COUNT_MS);

  let initialized = false;
  let lastRedemptionId = null;
  let lastCoins = null;
  let lastSpentCoins = null;
  let seq = 0;
  let active = false;
  let activeRedemption = null;
  let fromCoins = 0;
  let toCoins = 0;
  let spentCost = 0;
  let startedAt = null;
  let timerId = null;
  let disposed = false;

  function stopTimer() {
    if (timerId !== null) {
      clearTimeoutFn(timerId);
      timerId = null;
    }
  }

  function clearActive() {
    stopTimer();
    active = false;
    activeRedemption = null;
    startedAt = null;
  }

  function buildSnapshot({ triggered = false } = {}) {
    const now = nowFn();
    const elapsedMs = active && startedAt !== null ? Math.max(0, now - startedAt) : 0;
    const stillActive = Boolean(active && activeRedemption && elapsedMs < safeDurationMs);
    return {
      initialized,
      active: stillActive,
      triggered: Boolean(triggered && stillActive),
      seq,
      redemption: stillActive ? { ...activeRedemption } : null,
      fromCoins: stillActive ? fromCoins : lastCoins ?? 0,
      toCoins: stillActive ? toCoins : lastCoins ?? 0,
      spentCost: stillActive ? spentCost : 0,
      elapsedMs: stillActive ? elapsedMs : 0,
      durationMs: safeDurationMs,
      countDurationMs: safeCountDurationMs,
    };
  }

  function scheduleExpire(expectedSeq) {
    stopTimer();
    timerId = setTimeoutFn(() => {
      if (disposed || !active || seq !== expectedSeq) return;
      timerId = null;
      clearActive();
      if (typeof onExpire === 'function') {
        onExpire(buildSnapshot());
      }
    }, safeDurationMs);
  }

  function observe(rewards, { reset = false } = {}) {
    if (disposed) return buildSnapshot();

    const nextCoins = toSafeCoinCount(rewards?.coins);
    const nextSpent = toSafeCoinCount(rewards?.spentCoins) ?? 0;
    const latest =
      Array.isArray(rewards?.redemptions) && rewards.redemptions.length > 0
        ? rewards.redemptions[0]
        : null;
    const latestId = typeof latest?.id === 'string' && latest.id ? latest.id : null;

    if (reset || !initialized) {
      clearActive();
      initialized = nextCoins !== null || Boolean(rewards);
      lastRedemptionId = latestId;
      lastCoins = nextCoins;
      lastSpentCoins = nextSpent;
      return buildSnapshot();
    }

    const prevCoins = lastCoins;
    const prevSpent = lastSpentCoins ?? 0;
    const prevId = lastRedemptionId;

    lastRedemptionId = latestId;
    if (nextCoins !== null) lastCoins = nextCoins;
    lastSpentCoins = nextSpent;

    const isNewRedemption = Boolean(latest && latestId && latestId !== prevId);
    const spentIncreased = nextSpent > prevSpent;
    const coinsDecreased = prevCoins !== null && nextCoins !== null && nextCoins < prevCoins;

    if (isNewRedemption && (spentIncreased || coinsDecreased)) {
      const safeCost = Math.max(1, toSafeCoinCount(latest.cost) ?? Math.max(0, (prevCoins ?? 0) - (nextCoins ?? 0)));
      const resolvedTo = nextCoins ?? 0;
      const resolvedFrom =
        prevCoins !== null && prevCoins > resolvedTo ? prevCoins : resolvedTo + safeCost;
      seq += 1;
      active = true;
      activeRedemption = {
        id: latest.id,
        rewardId: String(latest.rewardId || ''),
        titleJa: String(latest.titleJa || latest.titleEn || 'ごほうび'),
        icon: String(latest.icon || '🎁'),
        cost: safeCost,
        redeemedAt: String(latest.redeemedAt || ''),
      };
      fromCoins = resolvedFrom;
      toCoins = resolvedTo;
      spentCost = safeCost;
      startedAt = nowFn();
      scheduleExpire(seq);
      return buildSnapshot({ triggered: true });
    }

    if (active && startedAt !== null && Math.max(0, nowFn() - startedAt) >= safeDurationMs) {
      clearActive();
    }
    return buildSnapshot();
  }

  function dismiss() {
    if (!active) return buildSnapshot();
    clearActive();
    return buildSnapshot();
  }

  function getSnapshot() {
    if (active && startedAt !== null && Math.max(0, nowFn() - startedAt) >= safeDurationMs) {
      clearActive();
    }
    return buildSnapshot();
  }

  function dispose() {
    disposed = true;
    clearActive();
  }

  return {
    observe,
    dismiss,
    getSnapshot,
    dispose,
  };
}

let activeSpendRafId = null;
let activeSpendTargets = null; // { walletBalanceEl, topbarNumEl, toCoins }

function writeWalletElementBalance(walletBalanceEl, val) {
  if (!walletBalanceEl || !walletBalanceEl.isConnected) return;
  const lastNode = walletBalanceEl.lastChild;
  if (lastNode && lastNode.nodeType === 3) {
    lastNode.nodeValue = ` ${val}`;
  } else if (typeof document !== 'undefined' && typeof document.createTextNode === 'function') {
    walletBalanceEl.appendChild(document.createTextNode(` ${val}`));
  }
}

export function stopRewardSpendCountAnimation({ settle = true } = {}) {
  if (activeSpendRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(activeSpendRafId);
  }
  activeSpendRafId = null;
  if (settle && activeSpendTargets) {
    const { walletBalanceEl, topbarNumEl, toCoins } = activeSpendTargets;
    writeWalletElementBalance(walletBalanceEl, toCoins);
    if (topbarNumEl && topbarNumEl.isConnected) {
      topbarNumEl.textContent = String(toCoins);
    }
  }
  activeSpendTargets = null;
}

/**
 * Animates the coin balance number counting down smoothly inside the Student Rewards drawer
 * and top-bar coin pill while the parent-redeemed celebration is active.
 */
export function applyRewardSpendCountAnimation(rootEl, snapshot, { reducedMotion = false } = {}) {
  stopRewardSpendCountAnimation({ settle: true });
  if (!rootEl || !snapshot?.active || reducedMotion || typeof requestAnimationFrame !== 'function') {
    return;
  }

  const countDuration = normalizePositiveMs(snapshot.countDurationMs, DEFAULT_COIN_SPEND_COUNT_MS);
  const initialElapsed = Math.max(0, snapshot.elapsedMs || 0);
  if (initialElapsed >= countDuration) {
    return;
  }

  const walletBalanceEl = rootEl.querySelector('[data-testid="student-wallet-coin-balance"]');
  const topbarNumEl = rootEl.querySelector('[data-testid="topbar-coin-count"]');
  if (!walletBalanceEl && !topbarNumEl) return;

  const finalCoins = toSafeCoinCount(snapshot.toCoins) ?? 0;
  activeSpendTargets = { walletBalanceEl, topbarNumEl, toCoins: finalCoins };

  // Synchronously paint initial interpolated frame to prevent a 1-frame flash of final balance
  const startDisplay = computeAnimatedSpendCoins(snapshot, initialElapsed);
  writeWalletElementBalance(walletBalanceEl, startDisplay);
  if (topbarNumEl && topbarNumEl.isConnected) {
    topbarNumEl.textContent = String(startDisplay);
  }

  const startWallMs = Date.now() - initialElapsed;
  const tick = () => {
    const elapsed = Math.max(0, Date.now() - startWallMs);
    const displayVal = computeAnimatedSpendCoins(snapshot, elapsed);
    writeWalletElementBalance(walletBalanceEl, displayVal);
    if (topbarNumEl && topbarNumEl.isConnected) {
      topbarNumEl.textContent = String(displayVal);
    }
    if (elapsed < countDuration && (walletBalanceEl?.isConnected || topbarNumEl?.isConnected)) {
      activeSpendRafId = requestAnimationFrame(tick);
    } else {
      writeWalletElementBalance(walletBalanceEl, finalCoins);
      if (topbarNumEl && topbarNumEl.isConnected) {
        topbarNumEl.textContent = String(finalCoins);
      }
      activeSpendRafId = null;
      activeSpendTargets = null;
    }
  };

  activeSpendRafId = requestAnimationFrame(tick);
}
