/**
 * Single-responsibility client helper: Celebratory Hanamaru (はなまる) Stamp Renderer & Animator.
 *
 * Renders an authentic Japanese teacher's hanamaru stamp (double spiral + scalloped
 * 8-petal flower ring + subtle sparkles + visible `はなまる` label) for the
 * Session Complete card, and tracks monotonic animation triggers so that:
 *  - Entering a newly completed session draws the stamp once cleanly.
 *  - Unrelated re-renders while remaining on the same completed session do not restart
 *    it (preserving mid-flight progress via negative `animationDelay`).
 *  - Tapping/clicking the hanamaru stamp replays the stroke-draw animation from 0%.
 *  - `skipped_all` sessions and resets clear cleanly with zero lingering timers.
 */

export const DEFAULT_HANAMARU_ANIMATION_MS = 1350;

export const HANAMARU_VARIANTS = Object.freeze(['hanamaru', 'cat_paw', 'corgi_paw']);

export const HANAMARU_PETALS_PATH =
  'M 60.0 25.0 C 67.0 4.4, 94.3 15.8, 84.7 35.3 C 104.2 25.7, 115.6 53.0, 95.0 60.0 C 115.6 67.0, 104.2 94.3, 84.7 84.7 C 94.3 104.2, 67.0 115.6, 60.0 95.0 C 53.0 115.6, 25.7 104.2, 35.3 84.7 C 15.8 94.3, 4.4 67.0, 25.0 60.0 C 4.4 53.0, 15.8 25.7, 35.3 35.3 C 25.7 15.8, 53.0 4.4, 60.0 25.0 Z';

export const HANAMARU_SPIRAL_PATH =
  'M 60.6 56.0 Q 62.0 55.9, 62.7 56.1 Q 63.5 56.2, 64.2 56.7 Q 64.9 57.1, 65.5 57.8 Q 66.0 58.5, 66.4 59.4 Q 66.8 60.3, 66.8 61.4 Q 66.9 62.5, 66.6 63.6 Q 66.4 64.7, 65.7 65.7 Q 65.1 66.8, 64.1 67.6 Q 63.1 68.5, 61.8 69.0 Q 60.5 69.6, 59.1 69.7 Q 57.6 69.8, 56.1 69.5 Q 54.6 69.2, 53.2 68.4 Q 51.8 67.7, 50.6 66.4 Q 49.4 65.2, 48.6 63.6 Q 47.8 62.0, 47.5 60.2 Q 47.2 58.3, 47.5 56.4 Q 47.7 54.5, 48.6 52.7 Q 49.4 50.8, 50.8 49.2 Q 52.2 47.7, 54.1 46.5 Q 55.9 45.4, 58.1 44.9 Q 60.3 44.3, 62.7 44.4 Q 65.0 44.5, 67.3 45.4 Q 69.6 46.2, 71.6 47.7 Q 73.6 49.2, 75.1 51.3 Q 76.7 53.4, 77.5 55.9 Q 78.4 58.4, 78.5 61.2 Q 78.6 63.9, 77.9 66.7 Q 77.2 69.4, 75.7 71.9 Q 74.1 74.3, 71.9 76.3 Q 69.7 78.3, 66.9 79.6 Q 64.1 80.9, 60.9 81.3 Q 57.8 81.7, 54.6 81.2 Q 51.4 80.7, 48.5 79.2 Q 45.5 77.8, 43.0 75.4 Q 40.5 73.1, 38.8 70.1 Q 37.0 67.1, 36.2 63.6 Q 35.4 60.2, 35.6 56.5 Q 35.9 52.9, 37.2 49.4 Q 38.5 45.9, 40.8 42.9 Q 43.1 39.9, 46.2 37.6 Q 49.4 35.4, 53.1 34.1 Q 56.9 32.8, 60.9 32.6 Q 65.0 32.5, 69.0 33.6 T 72.9 34.6';

const VARIANT_SET = new Set(HANAMARU_VARIANTS);
const TIER_SET = new Set(['hanamaru', 'effort']);

function escapeAttrAndText(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeDurationMs(rawDuration) {
  const num = Number(rawDuration);
  if (!Number.isFinite(num) || num <= 0) {
    return DEFAULT_HANAMARU_ANIMATION_MS;
  }
  return Math.max(50, Math.round(num));
}

export function sanitizeHanamaruVariant(variant) {
  return typeof variant === 'string' && VARIANT_SET.has(variant) ? variant : 'hanamaru';
}

export function sanitizeHanamaruTier(tier) {
  return typeof tier === 'string' && TIER_SET.has(tier) ? tier : 'hanamaru';
}

export function buildHanamaruCompletionKey(payload) {
  const sp = payload?.sessionProgress;
  if (!sp?.finished || sp.completionTier === 'skipped_all') {
    return null;
  }
  const stamp = sp.completionStamp;
  if (stamp === null) {
    return null;
  }
  const tier = sanitizeHanamaruTier(stamp?.tier || sp.completionTier);
  const source = String(sp.source || 'curriculum');
  const order = String(sp.sessionOrder || 'interleaved');
  const total = Number.isFinite(sp.totalItems) ? sp.totalItems : 0;
  const clean = Number.isFinite(sp.cleanCorrectCount) ? sp.cleanCorrectCount : 0;
  const hinted = Number.isFinite(sp.hintedCount) ? sp.hintedCount : 0;
  const giveUp = Number.isFinite(sp.giveUpCount) ? sp.giveUpCount : 0;
  const skipped = Number.isFinite(sp.skipCount) ? sp.skipCount : 0;
  const coins = Number.isFinite(sp.coinsEarnedThisSession) ? sp.coinsEarnedThisSession : 0;
  return `${source}:${order}:${tier}:${total}:${clean}:${hinted}:${giveUp}:${skipped}:${coins}`;
}

function renderCenterArtwork(variant) {
  if (variant === 'cat_paw') {
    return `
      <circle class="hanamaru-inner-ring" cx="60" cy="60" r="29" pathLength="100" fill="none" stroke="var(--hanamaru-ink, #B92B20)" stroke-width="2.2" stroke-dasharray="4 3" />
      <g class="hanamaru-center-emblem">
        <ellipse cx="60" cy="67" rx="11.5" ry="9" fill="#D9483B" />
        <ellipse cx="47" cy="54" rx="4.8" ry="5.8" transform="rotate(-18 47 54)" fill="#D9483B" />
        <ellipse cx="60" cy="49" rx="4.8" ry="5.8" fill="#D9483B" />
        <ellipse cx="73" cy="54" rx="4.8" ry="5.8" transform="rotate(18 73 54)" fill="#D9483B" />
        <circle cx="60" cy="67" r="3.4" fill="#FFD6CE" opacity="0.75" />
      </g>`;
  }

  if (variant === 'corgi_paw') {
    return `
      <circle class="hanamaru-inner-ring" cx="60" cy="60" r="29" pathLength="100" fill="none" stroke="#B44314" stroke-width="2.2" stroke-dasharray="4 3" />
      <g class="hanamaru-center-emblem">
        <path d="M43 52.5 C39.5 41, 41.8 34, 48.2 35 C53 35.8, 56 42.5, 56.8 49 Z" fill="#EB8B3E" stroke="#5A331F" stroke-width="2" stroke-linejoin="round" />
        <path d="M45 49.5 C43.2 42.6, 44.5 38.4, 48.2 39 C51 39.5, 53 43.8, 53.6 48 Z" fill="#FFC6CE" />
        <path d="M77 52.5 C80.5 41, 78.2 34, 71.8 35 C67 35.8, 64 42.5, 63.2 49 Z" fill="#EB8B3E" stroke="#5A331F" stroke-width="2" stroke-linejoin="round" />
        <path d="M75 49.5 C76.8 42.6, 75.5 38.4, 71.8 39 C69 39.5, 67 43.8, 66.4 48 Z" fill="#FFC6CE" />
        <ellipse cx="60" cy="63.5" rx="17.5" ry="14" fill="#EB8B3E" stroke="#5A331F" stroke-width="2" />
        <path d="M56.8 49.8 C58.2 49.3, 61.8 49.3, 63.2 49.8 L64.8 61 C70.5 62.2, 73 67.2, 70 72.2 C67.2 76.4, 63.6 77.5, 60 77.5 C56.4 77.5, 52.8 76.4, 50 72.2 C47 67.2, 49.5 62.2, 55.2 61 Z" fill="#FFFFFF" />
        <ellipse cx="49.8" cy="66.8" rx="3.2" ry="2" fill="#FF9EB5" opacity="0.72" />
        <ellipse cx="70.2" cy="66.8" rx="3.2" ry="2" fill="#FF9EB5" opacity="0.72" />
        <circle cx="53" cy="61" r="2.6" fill="#3B2318" />
        <circle cx="52" cy="60" r="0.95" fill="#FFFFFF" />
        <circle cx="67" cy="61" r="2.6" fill="#3B2318" />
        <circle cx="66" cy="60" r="0.95" fill="#FFFFFF" />
        <ellipse cx="60" cy="65" rx="2.7" ry="1.95" fill="#3B2318" />
        <path d="M56.2 68.4 Q58.1 71 60 68.9 Q61.9 71 63.8 68.4" stroke="#3B2318" stroke-width="1.8" stroke-linecap="round" fill="none" />
      </g>`;
  }

  return `
      <path class="hanamaru-spiral" pathLength="100" d="${HANAMARU_SPIRAL_PATH}" fill="none" stroke="var(--hanamaru-ink, #B92B20)" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round" />`;
}

export function renderHanamaruSvg({ variant = 'hanamaru', tier = 'hanamaru' } = {}) {
  const safeVariant = sanitizeHanamaruVariant(variant);
  const safeTier = sanitizeHanamaruTier(tier);
  const ringStroke = safeVariant === 'corgi_paw' ? '#B44314' : 'var(--hanamaru-ink, #B92B20)';
  const sparklesMarkup =
    safeTier === 'hanamaru'
      ? `
      <g class="hanamaru-sparkles">
        <path class="hanamaru-sparkle hanamaru-sparkle-1" d="M15 7 L17 13 L23 15 L17 17 L15 23 L13 17 L7 15 L13 13 Z" fill="var(--hanamaru-sparkle, #C26D04)" />
        <path class="hanamaru-sparkle hanamaru-sparkle-2" d="M104 8 L105.6 12.4 L110 14 L105.6 15.6 L104 20 L102.4 15.6 L98 14 L102.4 12.4 Z" fill="var(--hanamaru-ink, #B92B20)" />
        <path class="hanamaru-sparkle hanamaru-sparkle-3" d="M105 95 L106.6 99.4 L111 101 L106.6 102.6 L105 107 L103.4 102.6 L99 101 L103.4 99.4 Z" fill="var(--hanamaru-sparkle, #C26D04)" />
      </g>`
      : `
      <g class="hanamaru-sparkles">
        <path class="hanamaru-sparkle hanamaru-sparkle-2" d="M104 9 L105.5 13 L109.5 14.5 L105.5 16 L104 20 L102.5 16 L98.5 14.5 L102.5 13 Z" fill="var(--hanamaru-sparkle, #C26D04)" />
      </g>`;

  return `<svg class="hanamaru-stamp-svg variant-${safeVariant} tier-${safeTier}" viewBox="0 0 120 120" fill="none" aria-hidden="true" focusable="false">
      <path class="hanamaru-wash" d="${HANAMARU_PETALS_PATH}" fill="var(--hanamaru-wash, #FFF1EE)" />
      <path class="hanamaru-petal-ring" pathLength="100" d="${HANAMARU_PETALS_PATH}" fill="none" stroke="${ringStroke}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" />
      ${renderCenterArtwork(safeVariant)}
      ${sparklesMarkup}
    </svg>`;
}

export function renderHanamaruStampMarkup(completionStamp) {
  const safeVariant = sanitizeHanamaruVariant(completionStamp?.variant);
  const safeTier = sanitizeHanamaruTier(completionStamp?.tier);
  const rawJa =
    typeof completionStamp?.labelJa === 'string' && completionStamp.labelJa.trim()
      ? completionStamp.labelJa.trim()
      : 'はなまる';
  const labelJa = escapeAttrAndText(rawJa);
  const ariaLabel = `${labelJa} — タップして アニメーションを もう1回みる`;

  return `
    <div class="hanamaru-stamp-stage">
      <button type="button"
        class="hanamaru-stamp-btn variant-${safeVariant} tier-${safeTier}"
        data-action="replay-hanamaru"
        data-testid="hanamaru-stamp"
        data-hanamaru-variant="${safeVariant}"
        data-hanamaru-tier="${safeTier}"
        aria-label="${ariaLabel}"
        title="タップして はなまるアニメーションを もう1回みる">
        <span class="hanamaru-svg-wrap" aria-hidden="true">
          ${renderHanamaruSvg({ variant: safeVariant, tier: safeTier })}
        </span>
        <span class="hanamaru-label" data-testid="hanamaru-label">
          <span class="hanamaru-label-ja">${labelJa}</span>
        </span>
      </button>
    </div>`;
}

export function createHanamaruStampAnimator({
  durationMs = DEFAULT_HANAMARU_ANIMATION_MS,
  nowFn = () => Date.now(),
  setTimeoutFn = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeoutFn = (id) => globalThis.clearTimeout(id),
  onExpire = null,
} = {}) {
  const safeDurationMs = normalizeDurationMs(durationMs);

  let lastCompletionKey = null;
  let seq = 0;
  let active = false;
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
    startedAt = null;
  }

  function buildSnapshot({ triggered = false } = {}) {
    const now = nowFn();
    const rawElapsed = active && startedAt !== null ? Math.max(0, now - startedAt) : 0;
    const stillActive = active && rawElapsed < safeDurationMs;
    return {
      completionKey: lastCompletionKey,
      active: stillActive,
      triggered: Boolean(triggered && stillActive),
      seq,
      elapsedMs: stillActive ? rawElapsed : 0,
      durationMs: safeDurationMs,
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

  function startAnimation() {
    seq += 1;
    active = true;
    startedAt = nowFn();
    scheduleExpire(seq);
    return buildSnapshot({ triggered: true });
  }

  function observe(nextCompletionKey, { reset = false } = {}) {
    if (disposed) {
      return {
        completionKey: lastCompletionKey,
        active: false,
        triggered: false,
        seq,
        elapsedMs: 0,
        durationMs: safeDurationMs,
      };
    }

    const normalizedKey = typeof nextCompletionKey === 'string' && nextCompletionKey ? nextCompletionKey : null;

    if (reset) {
      clearActiveState();
      lastCompletionKey = normalizedKey;
      return buildSnapshot();
    }

    if (!normalizedKey) {
      clearActiveState();
      lastCompletionKey = null;
      return buildSnapshot();
    }

    if (normalizedKey !== lastCompletionKey) {
      lastCompletionKey = normalizedKey;
      return startAnimation();
    }

    if (active && startedAt !== null && Math.max(0, nowFn() - startedAt) >= safeDurationMs) {
      clearActiveState();
    }

    return buildSnapshot();
  }

  function replay() {
    if (disposed || !lastCompletionKey) {
      return buildSnapshot();
    }
    return startAnimation();
  }

  function getSnapshot() {
    if (active && startedAt !== null && Math.max(0, nowFn() - startedAt) >= safeDurationMs) {
      return {
        completionKey: lastCompletionKey,
        active: false,
        triggered: false,
        seq,
        elapsedMs: 0,
        durationMs: safeDurationMs,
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
    replay,
    getSnapshot,
    clear,
    dispose,
  };
}

function setElapsedCssVar(el, value) {
  if (!el?.style) return;
  if (typeof el.style.setProperty === 'function' && typeof el.style.removeProperty === 'function') {
    if (value) {
      el.style.setProperty('--hanamaru-elapsed', value);
    } else {
      el.style.removeProperty('--hanamaru-elapsed');
    }
  } else if (value) {
    el.style['--hanamaru-elapsed'] = value;
  } else {
    delete el.style['--hanamaru-elapsed'];
  }
}

export function applyHanamaruAnimation(rootEl, snapshot) {
  if (!rootEl || typeof rootEl.querySelector !== 'function') return false;
  const stampBtn = rootEl.querySelector('[data-testid="hanamaru-stamp"]');
  if (!stampBtn) return false;

  if (!snapshot?.active) {
    stampBtn.classList.remove('is-hanamaru-animating');
    delete stampBtn.dataset.hanamaruAnimating;
    delete stampBtn.dataset.hanamaruSeq;
    setElapsedCssVar(stampBtn, '');
    return false;
  }

  const seqText = String(snapshot.seq);
  if (
    !snapshot.triggered &&
    stampBtn.classList.contains('is-hanamaru-animating') &&
    stampBtn.dataset.hanamaruSeq === seqText
  ) {
    return true;
  }

  const wasAnimating = stampBtn.classList.contains('is-hanamaru-animating');
  if (wasAnimating || snapshot.triggered) {
    stampBtn.classList.remove('is-hanamaru-animating');
    if (wasAnimating) {
      // Force layout reflow so consecutive replays restart CSS keyframes from 0%.
      void stampBtn.offsetWidth;
    }
  }

  const delayMs = snapshot.triggered ? 0 : Math.max(0, Math.round(snapshot.elapsedMs || 0));
  const delayValue = delayMs > 0 ? `-${delayMs}ms` : '';

  setElapsedCssVar(stampBtn, delayValue);
  stampBtn.dataset.hanamaruAnimating = 'true';
  stampBtn.dataset.hanamaruSeq = seqText;
  stampBtn.classList.add('is-hanamaru-animating');
  return true;
}

export function clearHanamaruAnimation(rootEl) {
  return applyHanamaruAnimation(rootEl, null);
}
