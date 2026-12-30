/**
 * Single-responsibility client helper: Coin Earn Animation Tracker & DOM Applier.
 *
 * Tracks positive wallet balance deltas across renders so that:
 *  - Initial page hydration never fires a false earn animation.
 *  - Unchanged balances and coin spends/resets never trigger an earn animation.
 *  - Every positive balance increase (reading/writing correct, effort coins, combos,
 *    Learning Bank graduations, session completion bonuses, or cross-tab gains)
 *    increments a monotonic sequence token and triggers a fresh animation + `+N` badge.
 *  - Non-earning re-renders during an active animation preserve it seamlessly using
 *    negative `animationDelay` instead of cutting it off mid-flight.
 */

export const DEFAULT_COIN_EARN_DURATION_MS = 1100;

export function toSafeCoinCount(rawCoins) {
  if (typeof rawCoins !== 'number' || !Number.isFinite(rawCoins)) {
    return null;
  }
  return Math.max(0, Math.floor(rawCoins));
}

function normalizeDurationMs(rawDuration) {
  const num = Number(rawDuration);
  if (!Number.isFinite(num) || num <= 0) {
    return DEFAULT_COIN_EARN_DURATION_MS;
  }
  return Math.max(50, Math.round(num));
}

export function createCoinEarnAnimator({
  durationMs = DEFAULT_COIN_EARN_DURATION_MS,
  nowFn = () => Date.now(),
  setTimeoutFn = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeoutFn = (id) => globalThis.clearTimeout(id),
  onExpire = null,
} = {}) {
  const safeDurationMs = normalizeDurationMs(durationMs);

  let previousCoins = null;
  let seq = 0;
  let active = false;
  let delta = 0;
  let startedAt = null;
  let timerId = null;
  let disposed = false;

  function stopTimer() {
    if (timerId !== null) {
      clearTimeoutFn(timerId);
      timerId = null;
    }
  }

  function clearActiveState() {
    stopTimer();
    active = false;
    delta = 0;
    startedAt = null;
  }

  function buildSnapshot({ triggered = false } = {}) {
    const now = nowFn();
    const rawElapsed = active && startedAt !== null ? Math.max(0, now - startedAt) : 0;
    const stillActive = active && rawElapsed < safeDurationMs;
    return {
      initialized: previousCoins !== null,
      active: stillActive,
      triggered: Boolean(triggered && stillActive),
      delta: stillActive ? delta : 0,
      seq,
      elapsedMs: stillActive ? rawElapsed : 0,
      durationMs: safeDurationMs,
      previousCoins,
    };
  }

  function scheduleExpire(expectedSeq) {
    stopTimer();
    timerId = setTimeoutFn(() => {
      if (disposed || !active || seq !== expectedSeq) return;
      timerId = null;
      clearActiveState();
      if (typeof onExpire === 'function') {
        onExpire(buildSnapshot());
      }
    }, safeDurationMs);
  }

  function observe(rawCoins, { reset = false } = {}) {
    if (disposed) {
      return {
        initialized: previousCoins !== null,
        active: false,
        triggered: false,
        delta: 0,
        seq,
        elapsedMs: 0,
        durationMs: safeDurationMs,
        previousCoins,
      };
    }

    const nextCoins = toSafeCoinCount(rawCoins);

    if (reset) {
      clearActiveState();
      previousCoins = nextCoins;
      return buildSnapshot();
    }

    if (nextCoins === null) {
      if (active && startedAt !== null && Math.max(0, nowFn() - startedAt) >= safeDurationMs) {
        clearActiveState();
      }
      return buildSnapshot();
    }

    if (previousCoins === null) {
      previousCoins = nextCoins;
      return buildSnapshot();
    }

    const diff = nextCoins - previousCoins;
    previousCoins = nextCoins;

    if (diff > 0) {
      seq += 1;
      active = true;
      delta = diff;
      startedAt = nowFn();
      scheduleExpire(seq);
      return buildSnapshot({ triggered: true });
    }

    if (diff < 0) {
      clearActiveState();
      return buildSnapshot();
    }

    if (active && startedAt !== null && Math.max(0, nowFn() - startedAt) >= safeDurationMs) {
      clearActiveState();
    }

    return buildSnapshot();
  }

  function getSnapshot() {
    if (active && startedAt !== null && Math.max(0, nowFn() - startedAt) >= safeDurationMs) {
      return {
        initialized: previousCoins !== null,
        active: false,
        triggered: false,
        delta: 0,
        seq,
        elapsedMs: 0,
        durationMs: safeDurationMs,
        previousCoins,
      };
    }
    return buildSnapshot();
  }

  function clear() {
    clearActiveState();
  }

  function dispose() {
    clearActiveState();
    disposed = true;
  }

  return {
    observe,
    getSnapshot,
    clear,
    dispose,
  };
}

function setElementAnimationDelay(el, delayValue) {
  if (el?.style) {
    el.style.animationDelay = delayValue;
  }
}

export function applyCoinEarnAnimation(rootEl, snapshot) {
  if (!rootEl || typeof rootEl.querySelector !== 'function') return false;
  const walletBtn = rootEl.querySelector('[data-testid="rewards-hub-toggle"]');
  if (!walletBtn) return false;

  const existingFloat = walletBtn.querySelector('[data-testid="coin-earn-float"]');
  const iconEl = walletBtn.querySelector('.coin-wallet-icon');
  const countEl = walletBtn.querySelector('[data-testid="topbar-coin-count"]');

  if (!snapshot?.active || !(snapshot.delta > 0)) {
    walletBtn.classList.remove('is-coin-earning');
    delete walletBtn.dataset.coinEarnActive;
    delete walletBtn.dataset.coinEarnDelta;
    delete walletBtn.dataset.coinEarnSeq;
    setElementAnimationDelay(walletBtn, '');
    setElementAnimationDelay(iconEl, '');
    setElementAnimationDelay(countEl, '');
    existingFloat?.remove();
    return false;
  }

  const seqText = String(snapshot.seq);
  const isSameActiveSeqOnSameNode =
    !snapshot.triggered &&
    walletBtn.classList.contains('is-coin-earning') &&
    walletBtn.dataset.coinEarnSeq === seqText &&
    Boolean(existingFloat);
  if (isSameActiveSeqOnSameNode) {
    return true;
  }

  const wasMountedEarning = walletBtn.classList.contains('is-coin-earning');
  if (wasMountedEarning || snapshot.triggered) {
    walletBtn.classList.remove('is-coin-earning');
    existingFloat?.remove();
    if (wasMountedEarning) {
      // Force layout reflow so consecutive gains on the same DOM node replay CSS keyframes from 0%.
      void walletBtn.offsetWidth;
    }
  } else {
    existingFloat?.remove();
  }

  const delayMs = snapshot.triggered ? 0 : Math.max(0, Math.round(snapshot.elapsedMs || 0));
  const delayValue = delayMs > 0 ? `-${delayMs}ms` : '';

  walletBtn.dataset.coinEarnActive = 'true';
  walletBtn.dataset.coinEarnDelta = String(snapshot.delta);
  walletBtn.dataset.coinEarnSeq = seqText;
  setElementAnimationDelay(walletBtn, delayValue);
  setElementAnimationDelay(iconEl, delayValue);
  setElementAnimationDelay(countEl, delayValue);

  const ownerDoc = walletBtn.ownerDocument || globalThis.document;
  if (ownerDoc && typeof ownerDoc.createElement === 'function') {
    const floatEl = ownerDoc.createElement('span');
    floatEl.className = 'coin-earn-float';
    floatEl.setAttribute('data-testid', 'coin-earn-float');
    floatEl.setAttribute('aria-hidden', 'true');
    floatEl.textContent = `+${snapshot.delta}`;
    setElementAnimationDelay(floatEl, delayValue);
    walletBtn.appendChild(floatEl);
  }

  walletBtn.classList.add('is-coin-earning');
  return true;
}

export function clearCoinEarnVisuals(rootEl) {
  return applyCoinEarnAnimation(rootEl, null);
}
