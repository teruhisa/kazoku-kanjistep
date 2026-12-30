import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCoinEarnAnimation,
  clearCoinEarnVisuals,
  createCoinEarnAnimator,
  DEFAULT_COIN_EARN_DURATION_MS,
  toSafeCoinCount,
} from '../../public/js/coinEarnAnimator.js';

function createFakeClock() {
  let now = 1000;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    advance(ms) {
      now += ms;
    },
    activeTimerCount: () => timers.size,
    setTimeoutFn(fn, ms) {
      const id = nextId++;
      timers.set(id, { id, fn, runAt: now + ms, ms });
      return id;
    },
    clearTimeoutFn(id) {
      timers.delete(id);
    },
    flushDue() {
      const due = [...timers.values()].filter((t) => t.runAt <= now);
      for (const entry of due) {
        if (!timers.has(entry.id)) continue;
        timers.delete(entry.id);
        entry.fn();
      }
    },
    fireStale(fn) {
      fn();
    },
  };
}

function createFakeElement(tagName, attrs = {}) {
  const classes = new Set();
  const attributes = new Map(Object.entries(attrs));
  const dataset = {};
  const style = {};
  const children = [];
  let parent = null;
  let textContent = '';
  let offsetWidthReads = 0;

  const el = {
    tagName: tagName.toUpperCase(),
    dataset,
    style,
    children,
    get textContent() {
      return textContent;
    },
    set textContent(v) {
      textContent = String(v);
    },
    get offsetWidth() {
      offsetWidthReads += 1;
      return 84;
    },
    get offsetWidthReads() {
      return offsetWidthReads;
    },
    classList: {
      add(...names) {
        names.forEach((n) => classes.add(n));
      },
      remove(...names) {
        names.forEach((n) => classes.delete(n));
      },
      contains(name) {
        return classes.has(name);
      },
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    getAttribute(name) {
      return attributes.has(name) ? attributes.get(name) : null;
    },
    appendChild(child) {
      child.parent = el;
      children.push(child);
      return child;
    },
    remove() {
      if (!parent) return;
      const idx = parent.children.indexOf(el);
      if (idx !== -1) parent.children.splice(idx, 1);
      parent = null;
    },
    querySelector(selector) {
      const match = (node) => {
        if (selector === '[data-testid="coin-earn-float"]') {
          return node.getAttribute('data-testid') === 'coin-earn-float';
        }
        if (selector === '[data-testid="topbar-coin-count"]') {
          return node.getAttribute('data-testid') === 'topbar-coin-count';
        }
        if (selector === '[data-testid="rewards-hub-toggle"]') {
          return node.getAttribute('data-testid') === 'rewards-hub-toggle';
        }
        if (selector === '.coin-wallet-icon') {
          return node.classList.contains('coin-wallet-icon');
        }
        return false;
      };
      for (const child of children) {
        if (match(child)) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    },
    get parent() {
      return parent;
    },
    set parent(value) {
      parent = value;
    },
  };
  return el;
}

function createFakeWalletRoot({ includeWallet = true } = {}) {
  const root = createFakeElement('div');
  const doc = {
    createElement: (tag) => createFakeElement(tag),
  };
  if (includeWallet) {
    const walletBtn = createFakeElement('button', { 'data-testid': 'rewards-hub-toggle' });
    walletBtn.ownerDocument = doc;
    const icon = createFakeElement('span');
    icon.classList.add('coin-wallet-icon');
    const count = createFakeElement('strong', { 'data-testid': 'topbar-coin-count' });
    count.textContent = '10';
    walletBtn.appendChild(icon);
    walletBtn.appendChild(count);
    root.appendChild(walletBtn);
    return { root, walletBtn, icon, count };
  }
  return { root, walletBtn: null, icon: null, count: null };
}

test('toSafeCoinCount safely normalizes valid numbers and rejects invalid values', () => {
  assert.equal(toSafeCoinCount(0), 0);
  assert.equal(toSafeCoinCount(42), 42);
  assert.equal(toSafeCoinCount(19.9), 19);
  assert.equal(toSafeCoinCount(-5), 0);
  assert.equal(toSafeCoinCount(Number.NaN), null);
  assert.equal(toSafeCoinCount(Number.POSITIVE_INFINITY), null);
  assert.equal(toSafeCoinCount(null), null);
  assert.equal(toSafeCoinCount(undefined), null);
  assert.equal(toSafeCoinCount('10'), null);
});

test('coinEarnAnimator skips initial hydration, 0 delta, and spends, and triggers cleanly on every positive gain', () => {
  const clock = createFakeClock();
  let expireCount = 0;
  const animator = createCoinEarnAnimator({
    nowFn: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    onExpire: () => {
      expireCount += 1;
    },
  });

  // Initial hydration with saved balance (50) must NOT animate
  const initSnap = animator.observe(50);
  assert.equal(initSnap.initialized, true);
  assert.equal(initSnap.active, false);
  assert.equal(initSnap.triggered, false);
  assert.equal(initSnap.delta, 0);
  assert.equal(initSnap.seq, 0);
  assert.equal(clock.activeTimerCount(), 0);

  // Unchanged balance must NOT animate
  const sameSnap = animator.observe(50);
  assert.equal(sameSnap.active, false);
  assert.equal(sameSnap.triggered, false);
  assert.equal(sameSnap.seq, 0);

  // Spending coins (50 -> 10) must NOT animate
  const spendSnap = animator.observe(10);
  assert.equal(spendSnap.active, false);
  assert.equal(spendSnap.triggered, false);
  assert.equal(spendSnap.delta, 0);
  assert.equal(spendSnap.previousCoins, 10);

  // Earning after spending (10 -> 15) MUST animate +5
  const gain1 = animator.observe(15);
  assert.equal(gain1.active, true);
  assert.equal(gain1.triggered, true);
  assert.equal(gain1.delta, 5);
  assert.equal(gain1.seq, 1);
  assert.equal(gain1.elapsedMs, 0);
  assert.equal(clock.activeTimerCount(), 1);

  // Non-earning re-render at +300ms preserves active state without incrementing seq
  clock.advance(300);
  const midRender = animator.observe(15);
  assert.equal(midRender.active, true);
  assert.equal(midRender.triggered, false);
  assert.equal(midRender.delta, 5);
  assert.equal(midRender.seq, 1);
  assert.equal(midRender.elapsedMs, 300);

  // Expire cleanly after full duration
  clock.advance(DEFAULT_COIN_EARN_DURATION_MS - 300);
  clock.flushDue();
  assert.equal(expireCount, 1);
  const afterExpire = animator.getSnapshot();
  assert.equal(afterExpire.active, false);
  assert.equal(afterExpire.delta, 0);
  assert.equal(afterExpire.seq, 1);

  // Next earn after expiry re-triggers with incremented seq
  const gain2 = animator.observe(25);
  assert.equal(gain2.active, true);
  assert.equal(gain2.triggered, true);
  assert.equal(gain2.delta, 10);
  assert.equal(gain2.seq, 2);

  animator.dispose();
  assert.equal(clock.activeTimerCount(), 0);
});

test('coinEarnAnimator handles back-to-back consecutive earns, mid-flight spend cancellation, reset, and invalid reads', () => {
  const clock = createFakeClock();
  let expireCount = 0;
  const capturedCallbacks = [];
  const animator = createCoinEarnAnimator({
    durationMs: 1000,
    nowFn: clock.now,
    setTimeoutFn: (fn, ms) => {
      capturedCallbacks.push(fn);
      return clock.setTimeoutFn(fn, ms);
    },
    clearTimeoutFn: clock.clearTimeoutFn,
    onExpire: () => {
      expireCount += 1;
    },
  });

  animator.observe(0);

  // Earn +10 at t=0
  const earn1 = animator.observe(10);
  assert.equal(earn1.seq, 1);
  assert.equal(earn1.delta, 10);

  // Earn +20 at t=250ms before first animation finishes
  clock.advance(250);
  const earn2 = animator.observe(30);
  assert.equal(earn2.seq, 2);
  assert.equal(earn2.delta, 20);
  assert.equal(earn2.triggered, true);
  assert.equal(earn2.elapsedMs, 0);
  assert.equal(clock.activeTimerCount(), 1);

  // Even if the stale timer callback fires unexpectedly, it must NOT clear seq 2
  clock.fireStale(capturedCallbacks[0]);
  assert.equal(expireCount, 0);
  assert.equal(animator.getSnapshot().active, true);
  assert.equal(animator.getSnapshot().seq, 2);

  // At t=1000ms (only 750ms after earn2), earn2 must still be active
  clock.advance(750);
  clock.flushDue();
  assert.equal(animator.getSnapshot().active, true);
  assert.equal(animator.getSnapshot().delta, 20);

  // Invalid raw coin value mid-flight does not corrupt previousCoins baseline
  const invalidSnap = animator.observe(undefined);
  assert.equal(invalidSnap.previousCoins, 30);
  assert.equal(invalidSnap.active, true);

  // Mid-flight coin spend cancels active earn animation cleanly
  const cancelBySpend = animator.observe(5);
  assert.equal(cancelBySpend.active, false);
  assert.equal(cancelBySpend.triggered, false);
  assert.equal(cancelBySpend.delta, 0);
  assert.equal(clock.activeTimerCount(), 0);

  // Reset re-anchors baseline cleanly without animating
  animator.observe(20); // +15 active
  const resetSnap = animator.observe(0, { reset: true });
  assert.equal(resetSnap.active, false);
  assert.equal(resetSnap.triggered, false);
  assert.equal(resetSnap.previousCoins, 0);
  assert.equal(clock.activeTimerCount(), 0);

  // Gain after reset animates cleanly
  const postResetGain = animator.observe(4);
  assert.equal(postResetGain.active, true);
  assert.equal(postResetGain.triggered, true);
  assert.equal(postResetGain.delta, 4);

  // Dispose stops future triggers and cancels timer
  animator.dispose();
  const afterDispose = animator.observe(99);
  assert.equal(afterDispose.active, false);
  assert.equal(afterDispose.triggered, false);
  assert.equal(clock.activeTimerCount(), 0);
});

test('applyCoinEarnAnimation manages classes, float badge, mid-flight delay, same-node replay, and embed mode', () => {
  // Embed mode (no wallet button in DOM) safely no-ops
  const embedRoot = createFakeWalletRoot({ includeWallet: false });
  assert.equal(
    applyCoinEarnAnimation(embedRoot.root, { active: true, triggered: true, delta: 10, seq: 1, elapsedMs: 0 }),
    false
  );

  // First earn trigger on fresh button
  const first = createFakeWalletRoot();
  assert.equal(
    applyCoinEarnAnimation(first.root, { active: true, triggered: true, delta: 10, seq: 1, elapsedMs: 0 }),
    true
  );
  assert.equal(first.walletBtn.classList.contains('is-coin-earning'), true);
  assert.equal(first.walletBtn.dataset.coinEarnActive, 'true');
  assert.equal(first.walletBtn.dataset.coinEarnDelta, '10');
  assert.equal(first.walletBtn.dataset.coinEarnSeq, '1');
  const float1 = first.walletBtn.querySelector('[data-testid="coin-earn-float"]');
  assert.ok(float1);
  assert.equal(float1.textContent, '+10');
  assert.equal(float1.getAttribute('aria-hidden'), 'true');
  assert.equal(first.count.textContent, '10');
  assert.equal(float1.style.animationDelay, '');

  // Same active seq on same mounted node does NOT duplicate float or force reflow
  const readsBefore = first.walletBtn.offsetWidthReads;
  assert.equal(
    applyCoinEarnAnimation(first.root, { active: true, triggered: false, delta: 10, seq: 1, elapsedMs: 250 }),
    true
  );
  assert.equal(first.walletBtn.offsetWidthReads, readsBefore);
  assert.equal(first.walletBtn.children.filter((c) => c.getAttribute('data-testid') === 'coin-earn-float').length, 1);

  // Consecutive earn on SAME mounted node forces reflow and replaces float badge with new delta
  assert.equal(
    applyCoinEarnAnimation(first.root, { active: true, triggered: true, delta: 20, seq: 2, elapsedMs: 0 }),
    true
  );
  assert.ok(first.walletBtn.offsetWidthReads > readsBefore);
  assert.equal(first.walletBtn.dataset.coinEarnDelta, '20');
  assert.equal(first.walletBtn.dataset.coinEarnSeq, '2');
  const floats = first.walletBtn.children.filter((c) => c.getAttribute('data-testid') === 'coin-earn-float');
  assert.equal(floats.length, 1);
  assert.equal(floats[0].textContent, '+20');
  assert.equal(floats[0].style.animationDelay, '');

  // Fresh node re-render mid-flight applies negative animationDelay so motion continues smoothly
  const rerendered = createFakeWalletRoot();
  applyCoinEarnAnimation(rerendered.root, { active: true, triggered: false, delta: 20, seq: 2, elapsedMs: 320 });
  assert.equal(rerendered.walletBtn.classList.contains('is-coin-earning'), true);
  assert.equal(rerendered.walletBtn.style.animationDelay, '-320ms');
  assert.equal(rerendered.icon.style.animationDelay, '-320ms');
  assert.equal(rerendered.count.style.animationDelay, '-320ms');
  const floatMid = rerendered.walletBtn.querySelector('[data-testid="coin-earn-float"]');
  assert.equal(floatMid.style.animationDelay, '-320ms');
  assert.equal(floatMid.textContent, '+20');

  // Cleanup removes class, data attributes, inline animation delays, and floating badge
  assert.equal(clearCoinEarnVisuals(rerendered.root), false);
  assert.equal(rerendered.walletBtn.classList.contains('is-coin-earning'), false);
  assert.equal(rerendered.walletBtn.dataset.coinEarnActive, undefined);
  assert.equal(rerendered.walletBtn.dataset.coinEarnDelta, undefined);
  assert.equal(rerendered.walletBtn.dataset.coinEarnSeq, undefined);
  assert.equal(rerendered.walletBtn.style.animationDelay, '');
  assert.equal(rerendered.icon.style.animationDelay, '');
  assert.equal(rerendered.count.style.animationDelay, '');
  assert.equal(rerendered.walletBtn.querySelector('[data-testid="coin-earn-float"]'), null);
});
