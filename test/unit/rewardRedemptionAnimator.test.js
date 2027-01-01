import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyRewardSpendCountAnimation,
  computeAnimatedSpendCoins,
  createRewardRedemptionAnimator,
  stopRewardSpendCountAnimation,
} from '../../public/js/rewardRedemptionAnimator.js';
import { renderStudentRewardsDrawer } from '../../public/js/studentRewardsView.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { awardCoins, redeemParentReward } from '../../src/domain/rewardEngine.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';

test('rewardRedemptionAnimator ignores initial hydration and triggers celebration + spend countdown on new parent redemption', () => {
  let now = 10_000;
  let scheduledFn = null;
  let expiredCalled = false;

  const animator = createRewardRedemptionAnimator({
    durationMs: 4000,
    countDurationMs: 1000,
    nowFn: () => now,
    setTimeoutFn: (fn) => {
      scheduledFn = fn;
      return 99;
    },
    clearTimeoutFn: () => {
      scheduledFn = null;
    },
    onExpire: () => {
      expiredCalled = true;
    },
  });

  // Initial hydration with existing coins + redemption must NOT fire a false celebration
  const initialRewards = {
    coins: 120,
    spentCoins: 30,
    redemptions: [
      { id: 'red-1', rewardId: 'tv-15', titleJa: 'テレビ15分', icon: '📺', cost: 30, redeemedAt: '2026-12-30T00:00:00Z' },
    ],
  };
  const snap0 = animator.observe(initialRewards);
  assert.equal(snap0.active, false);
  assert.equal(snap0.triggered, false);

  // Parent redeems a 40-coin reward -> coins drop 120 -> 80, new redemption at index 0
  now = 12_000;
  const afterRedeem = {
    coins: 80,
    spentCoins: 70,
    redemptions: [
      { id: 'red-2', rewardId: 'game-20', titleJa: 'ゲーム20分', icon: '🎮', cost: 40, redeemedAt: '2026-12-31T01:00:00Z' },
      ...initialRewards.redemptions,
    ],
  };
  const snap1 = animator.observe(afterRedeem);
  assert.equal(snap1.active, true);
  assert.equal(snap1.triggered, true);
  assert.equal(snap1.fromCoins, 120);
  assert.equal(snap1.toCoins, 80);
  assert.equal(snap1.spentCost, 40);
  assert.equal(snap1.redemption.rewardId, 'game-20');
  assert.equal(snap1.redemption.titleJa, 'ゲーム20分');

  // Pure ease-out countdown interpolation checks
  assert.equal(computeAnimatedSpendCoins(snap1, 0), 120);
  const mid = computeAnimatedSpendCoins(snap1, 500);
  assert.ok(mid < 120 && mid > 80, `Mid-countdown coins should be between 80 and 120 (got ${mid})`);
  assert.equal(computeAnimatedSpendCoins(snap1, 1000), 80);

  // Subsequent re-render with unchanged state keeps active without re-triggering
  now = 13_000;
  const snap2 = animator.observe(afterRedeem);
  assert.equal(snap2.active, true);
  assert.equal(snap2.triggered, false);
  assert.equal(snap2.elapsedMs, 1000);

  // Expire callback clears active celebration cleanly
  now = 16_500;
  assert.ok(typeof scheduledFn === 'function');
  scheduledFn();
  assert.equal(expiredCalled, true);
  assert.equal(animator.getSnapshot().active, false);

  // Dismiss early works cleanly
  now = 20_000;
  const snap3 = animator.observe({
    coins: 40,
    spentCoins: 110,
    redemptions: [
      { id: 'red-3', rewardId: 'ice-cream', titleJa: 'アイス', icon: '🍨', cost: 40, redeemedAt: '2026-12-31T02:00:00Z' },
      ...afterRedeem.redemptions,
    ],
  });
  assert.equal(snap3.active, true);
  const dismissed = animator.dismiss();
  assert.equal(dismissed.active, false);
});

test('renderStudentRewardsDrawer renders celebration card, -cost spend badge, and highlighted parent-chosen item', () => {
  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  state = {
    ...state,
    rewards: awardCoins(state.rewards, { delta: 120, reason: 'study' }),
  };
  const target = state.rewards.catalog[0];
  state = {
    ...state,
    rewards: redeemParentReward(state.rewards, { rewardId: target.id }),
  };
  const payload = buildSduiPayload(state);
  const html = renderStudentRewardsDrawer(payload, {
    open: true,
    redemptionCelebration: {
      active: true,
      redemption: state.rewards.redemptions[0],
      fromCoins: 120,
      toCoins: state.rewards.coins,
      spentCost: target.cost,
    },
  });

  assert.ok(html.includes('data-testid="student-reward-celebration"'));
  assert.ok(html.includes(target.titleJa));
  assert.ok(html.includes(`data-testid="reward-coin-spend-badge">-${target.cost}<`));
  assert.ok(html.includes('is-just-redeemed'));
  assert.ok(html.includes('data-testid="dismiss-reward-celebration-btn"'));
});

test('rewardRedemptionAnimator reset suppresses false celebration, drawer escapes XSS titles, and spend countdown settles on cancel', () => {
  const animator = createRewardRedemptionAnimator({ durationMs: 4000, countDurationMs: 1000 });
  animator.observe({ coins: 0, spentCoins: 0, redemptions: [] });
  // Initial server hydration with { reset: true } must NOT trigger celebration for past redemptions
  const hydratedSnap = animator.observe(
    {
      coins: 80,
      spentCoins: 40,
      redemptions: [{ id: 'old-red-1', rewardId: 'tv-15', titleJa: 'テレビ15分', icon: '📺', cost: 40 }],
    },
    { reset: true }
  );
  assert.equal(hydratedSnap.active, false);
  assert.equal(hydratedSnap.triggered, false);

  // XSS escaping for custom reward titles/icons
  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  const payload = buildSduiPayload(state);
  const xssHtml = renderStudentRewardsDrawer(payload, {
    open: true,
    redemptionCelebration: {
      active: true,
      redemption: {
        id: 'red-xss',
        rewardId: 'custom-1',
        titleJa: '<img src=x onerror=alert(1)>',
        icon: '<script>evil()</script>',
        cost: 20,
      },
      fromCoins: 50,
      toCoins: 30,
      spentCost: 20,
    },
  });
  assert.ok(!xssHtml.includes('<img src=x'));
  assert.ok(!xssHtml.includes('<script>evil()'));
  assert.ok(xssHtml.includes('&lt;img src=x onerror=alert(1)&gt;'));

  // applyRewardSpendCountAnimation paints frame-0 synchronously & stopRewardSpendCountAnimation settles to exact toCoins
  const textNode = { nodeType: 3, nodeValue: ' 80' };
  const walletEl = { isConnected: true, lastChild: textNode };
  const topbarEl = { isConnected: true, textContent: '80' };
  const fakeRoot = {
    querySelector: (sel) => {
      if (sel === '[data-testid="student-wallet-coin-balance"]') return walletEl;
      if (sel === '[data-testid="topbar-coin-count"]') return topbarEl;
      return null;
    },
  };
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  let cancelledId = null;
  globalThis.requestAnimationFrame = () => 777;
  globalThis.cancelAnimationFrame = (id) => {
    cancelledId = id;
  };
  try {
    applyRewardSpendCountAnimation(fakeRoot, {
      active: true,
      fromCoins: 120,
      toCoins: 80,
      elapsedMs: 0,
      countDurationMs: 1000,
    });
    // Synchronously paints starting 120 before first rAF frame (zero flash!)
    assert.equal(textNode.nodeValue, ' 120');
    assert.equal(topbarEl.textContent, '120');

    // Stopping mid-flight snaps connected elements cleanly to exact final 80
    stopRewardSpendCountAnimation({ settle: true });
    assert.equal(cancelledId, 777);
    assert.equal(textNode.nodeValue, ' 80');
    assert.equal(topbarEl.textContent, '80');
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
  }
});
