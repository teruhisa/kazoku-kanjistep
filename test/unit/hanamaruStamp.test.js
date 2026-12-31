import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyHanamaruAnimation,
  buildHanamaruCompletionKey,
  clearHanamaruAnimation,
  createHanamaruStampAnimator,
  DEFAULT_HANAMARU_ANIMATION_MS,
  HANAMARU_PETALS_PATH,
  HANAMARU_SPIRAL_PATH,
  renderHanamaruStampMarkup,
  renderHanamaruSvg,
  sanitizeHanamaruTier,
  sanitizeHanamaruVariant,
} from '../../public/js/hanamaruStamp.js';
import {
  advanceToNextItem,
  createInitialAppState,
  giveUpCurrentItem,
  skipCurrentItem,
  submitReadingAnswer,
} from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';

function createFakeClock() {
  let now = 2000;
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
  };
}

function createFakeStampButton() {
  const classes = new Set();
  const dataset = {};
  const cssVars = new Map();
  let offsetWidthReads = 0;

  const btn = {
    dataset,
    style: {
      setProperty(name, value) {
        cssVars.set(name, String(value));
      },
      removeProperty(name) {
        cssVars.delete(name);
      },
      getPropertyValue(name) {
        return cssVars.get(name) || '';
      },
    },
    get offsetWidth() {
      offsetWidthReads += 1;
      return 120;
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
  };

  return {
    btn,
    rootEl: {
      querySelector(selector) {
        return selector === '[data-testid="hanamaru-stamp"]' ? btn : null;
      },
    },
  };
}

test('SDUI completionStamp emits hanamaru descriptor on finished non-skipped sessions and null otherwise', () => {
  // Active unfinished session -> null
  const activeState = createInitialAppState({ grade: 1, mode: 'reading' });
  const activePayload = buildSduiPayload(activeState);
  assert.equal(activePayload.sessionProgress.completionStamp, null);
  assert.equal(buildHanamaruCompletionKey(activePayload), null);

  // Completed via all clean answers -> tier 'hanamaru', variant 'hanamaru'
  let cleanState = createInitialAppState({ grade: 1, mode: 'reading' });
  for (let i = 0; i < 12; i += 1) {
    const expected = buildSduiPayload(cleanState).card.readingExercise.expectedReading;
    cleanState = submitReadingAnswer(cleanState, expected);
    if (!cleanState.session.finished) {
      cleanState = advanceToNextItem(cleanState);
    }
  }
  const cleanPayload = buildSduiPayload(cleanState);
  assert.equal(cleanPayload.sessionProgress.finished, true);
  assert.equal(cleanPayload.sessionProgress.completionTier, 'hanamaru');
  assert.deepEqual(cleanPayload.sessionProgress.completionStamp, {
    type: 'hanamaru',
    labelJa: 'はなまる',
    labelEn: 'hanamaru',
    variant: 'cat_paw',
    tier: 'hanamaru',
    animateOnEnter: true,
    replayable: true,
  });
  assert.ok(buildHanamaruCompletionKey(cleanPayload));

  // Effort tier (all give-ups) still awards hanamaru stamp
  let effortState = createInitialAppState({ grade: 1, mode: 'writing' });
  for (let i = 0; i < 12; i += 1) {
    effortState = giveUpCurrentItem(effortState);
    if (!effortState.session.finished) {
      effortState = advanceToNextItem(effortState);
    }
  }
  const effortPayload = buildSduiPayload(effortState);
  assert.equal(effortPayload.sessionProgress.completionTier, 'effort');
  assert.equal(effortPayload.sessionProgress.completionStamp.type, 'hanamaru');
  assert.equal(effortPayload.sessionProgress.completionStamp.tier, 'effort');
  assert.equal(effortPayload.sessionProgress.completionStamp.labelEn, 'hanamaru');
  assert.notEqual(
    buildHanamaruCompletionKey(effortPayload),
    buildHanamaruCompletionKey(cleanPayload)
  );

  // Companion modes preserve hanamaru label while switching visual variant
  const noneComplete = buildSduiPayload(applyCommand(cleanState, 'set_companion_mode', { companionMode: 'none' }));
  assert.equal(noneComplete.sessionProgress.completionStamp.variant, 'hanamaru');
  assert.equal(noneComplete.sessionProgress.completionStamp.labelEn, 'hanamaru');

  const catComplete = buildSduiPayload(applyCommand(cleanState, 'set_companion_mode', { companionMode: 'cat' }));
  assert.equal(catComplete.sessionProgress.completionStamp.variant, 'cat_paw');
  assert.equal(catComplete.sessionProgress.completionStamp.labelEn, 'hanamaru');

  const corgiComplete = buildSduiPayload(applyCommand(cleanState, 'set_companion_mode', { companionMode: 'corgi' }));
  assert.equal(corgiComplete.sessionProgress.completionStamp.variant, 'corgi_paw');
  assert.equal(corgiComplete.sessionProgress.completionStamp.labelJa, 'はなまる');

  // Skipped all -> null completionStamp
  let skipState = createInitialAppState({ grade: 1, mode: 'reading' });
  for (let i = 0; i < 12; i += 1) {
    skipState = skipCurrentItem(skipState);
  }
  const skipPayload = buildSduiPayload(skipState);
  assert.equal(skipPayload.sessionProgress.completionTier, 'skipped_all');
  assert.equal(skipPayload.sessionProgress.completionStamp, null);
  assert.equal(buildHanamaruCompletionKey(skipPayload), null);
});

test('renderHanamaruSvg and renderHanamaruStampMarkup produce authentic, accessible, XSS-safe markup', () => {
  assert.equal(sanitizeHanamaruVariant('cat_paw'), 'cat_paw');
  assert.equal(sanitizeHanamaruVariant('__proto__'), 'hanamaru');
  assert.equal(sanitizeHanamaruTier('effort'), 'effort');
  assert.equal(sanitizeHanamaruTier('bad'), 'hanamaru');

  const classicSvg = renderHanamaruSvg({ variant: 'hanamaru', tier: 'hanamaru' });
  assert.ok(classicSvg.includes('viewBox="0 0 120 120"'));
  assert.ok(classicSvg.includes('class="hanamaru-spiral" pathLength="100"'));
  assert.ok(classicSvg.includes('class="hanamaru-petal-ring" pathLength="100"'));
  assert.ok(classicSvg.includes(HANAMARU_PETALS_PATH));
  assert.ok(classicSvg.includes(HANAMARU_SPIRAL_PATH));
  assert.ok(classicSvg.includes('hanamaru-sparkle-1'));
  assert.ok(classicSvg.includes('hanamaru-sparkle-3'));

  const effortSvg = renderHanamaruSvg({ variant: 'hanamaru', tier: 'effort' });
  assert.equal(effortSvg.includes('hanamaru-sparkle-1'), false);
  assert.ok(effortSvg.includes('hanamaru-sparkle-2'));

  const catSvg = renderHanamaruSvg({ variant: 'cat_paw', tier: 'hanamaru' });
  assert.ok(catSvg.includes('variant-cat_paw'));
  assert.ok(catSvg.includes('hanamaru-center-emblem'));
  assert.ok(catSvg.includes('hanamaru-inner-ring'));
  assert.equal(catSvg.includes('hanamaru-spiral'), false);

  const corgiSvg = renderHanamaruSvg({ variant: 'corgi_paw', tier: 'hanamaru' });
  assert.ok(corgiSvg.includes('variant-corgi_paw'));
  assert.ok(corgiSvg.includes('#B44314'));
  assert.ok(corgiSvg.includes('#EB8B3E'));

  const markup = renderHanamaruStampMarkup({
    type: 'hanamaru',
    labelJa: 'はなまる',
    labelEn: 'hanamaru',
    variant: 'hanamaru',
    tier: 'hanamaru',
  });
  assert.ok(markup.includes('<button type="button"'));
  assert.ok(markup.includes('data-testid="hanamaru-stamp"'));
  assert.ok(markup.includes('data-action="replay-hanamaru"'));
  assert.ok(markup.includes('data-testid="hanamaru-label"'));
  assert.ok(markup.includes('はなまる'));
  assert.equal(markup.includes('hanamaru-label-en'), false);
  assert.ok(markup.includes('aria-label="はなまる — タップして アニメーションを もう1回みる"'));

  // XSS payloads in variant, tier, and labels are sanitized/escaped
  const unsafe = renderHanamaruStampMarkup({
    variant: '"><script>alert(1)</script>',
    tier: '"><img onerror=1>',
    labelJa: '<b>はなまる</b>',
    labelEn: '" onmouseover="x()',
  });
  assert.ok(unsafe.includes('data-hanamaru-variant="hanamaru"'));
  assert.ok(unsafe.includes('data-hanamaru-tier="hanamaru"'));
  assert.equal(unsafe.includes('<script>'), false);
  assert.equal(unsafe.includes('<img'), false);
  assert.equal(unsafe.includes('<b>'), false);
  assert.ok(unsafe.includes('&lt;b&gt;はなまる&lt;/b&gt;'));
  assert.equal(unsafe.includes('onmouseover'), false);
});

test('createHanamaruStampAnimator tracks enter, idempotent re-render, expiry, replay, re-entry, reset, and dispose', () => {
  const clock = createFakeClock();
  const expirations = [];
  const animator = createHanamaruStampAnimator({
    nowFn: clock.now,
    setTimeoutFn: clock.setTimeoutFn,
    clearTimeoutFn: clock.clearTimeoutFn,
    onExpire: (snap) => expirations.push(snap),
  });

  // Active session key (null) never triggers
  const idle = animator.observe(null);
  assert.equal(idle.active, false);
  assert.equal(idle.triggered, false);
  assert.equal(idle.seq, 0);
  assert.equal(animator.replay().active, false, 'replay must be a no-op with no completion key');

  // Entering completed session triggers seq 1
  const keyA = 'curriculum:writing_first:hanamaru:12:10:1:1:0:95';
  const enter = animator.observe(keyA);
  assert.equal(enter.active, true);
  assert.equal(enter.triggered, true);
  assert.equal(enter.seq, 1);
  assert.equal(enter.elapsedMs, 0);
  assert.equal(enter.durationMs, DEFAULT_HANAMARU_ANIMATION_MS);
  assert.equal(clock.activeTimerCount(), 1);

  // Mid-flight re-render on same key preserves active seq & elapsedMs without restarting
  clock.advance(420);
  const midRender = animator.observe(keyA);
  assert.equal(midRender.active, true);
  assert.equal(midRender.triggered, false);
  assert.equal(midRender.seq, 1);
  assert.equal(midRender.elapsedMs, 420);

  // Expiry clears active state and invokes onExpire
  clock.advance(DEFAULT_HANAMARU_ANIMATION_MS);
  clock.flushDue();
  assert.equal(expirations.length, 1);
  assert.equal(expirations[0].active, false);
  assert.equal(animator.getSnapshot().active, false);

  // Re-render after expiry does NOT restart animation
  const afterExpiry = animator.observe(keyA);
  assert.equal(afterExpiry.active, false);
  assert.equal(afterExpiry.seq, 1);

  // Manual replay restarts animation from 0ms with seq 2
  const replayed = animator.replay();
  assert.equal(replayed.active, true);
  assert.equal(replayed.triggered, true);
  assert.equal(replayed.seq, 2);
  assert.equal(replayed.elapsedMs, 0);

  // Starting a new active session (null) cancels active timer; completing identical session re-triggers seq 3
  const leftComplete = animator.observe(null);
  assert.equal(leftComplete.active, false);
  assert.equal(clock.activeTimerCount(), 0);
  const reentered = animator.observe(keyA);
  assert.equal(reentered.active, true);
  assert.equal(reentered.triggered, true);
  assert.equal(reentered.seq, 3);

  // Reset clears animation immediately
  const afterReset = animator.observe(null, { reset: true });
  assert.equal(afterReset.active, false);
  assert.equal(clock.activeTimerCount(), 0);

  // Dispose prevents subsequent triggers
  animator.dispose();
  assert.equal(animator.observe(keyA).active, false);
  assert.equal(animator.replay().active, false);
});

test('applyHanamaruAnimation preserves mid-flight offset via --hanamaru-elapsed, forces reflow on replay, and clears cleanly', () => {
  const { btn, rootEl } = createFakeStampButton();

  // Triggered fresh animation sets class, dataset, no negative elapsed var
  assert.equal(
    applyHanamaruAnimation(rootEl, { active: true, triggered: true, seq: 1, elapsedMs: 0 }),
    true
  );
  assert.equal(btn.classList.contains('is-hanamaru-animating'), true);
  assert.equal(btn.dataset.hanamaruAnimating, 'true');
  assert.equal(btn.dataset.hanamaruSeq, '1');
  assert.equal(btn.style.getPropertyValue('--hanamaru-elapsed'), '');

  // Same active seq non-triggered is idempotent (no redundant reflow)
  const readsBefore = btn.offsetWidthReads;
  assert.equal(
    applyHanamaruAnimation(rootEl, { active: true, triggered: false, seq: 1, elapsedMs: 300 }),
    true
  );
  assert.equal(btn.offsetWidthReads, readsBefore);

  // Mid-flight remount onto fresh DOM applies negative --hanamaru-elapsed
  const { btn: remountBtn, rootEl: remountRoot } = createFakeStampButton();
  assert.equal(
    applyHanamaruAnimation(remountRoot, { active: true, triggered: false, seq: 1, elapsedMs: 380 }),
    true
  );
  assert.equal(remountBtn.style.getPropertyValue('--hanamaru-elapsed'), '-380ms');

  // Replay on mounted node forces layout reflow and resets elapsed var
  assert.equal(
    applyHanamaruAnimation(rootEl, { active: true, triggered: true, seq: 2, elapsedMs: 0 }),
    true
  );
  assert.equal(btn.offsetWidthReads, readsBefore + 1);
  assert.equal(btn.dataset.hanamaruSeq, '2');
  assert.equal(btn.style.getPropertyValue('--hanamaru-elapsed'), '');

  // Clear removes class, dataset, and CSS var
  assert.equal(clearHanamaruAnimation(rootEl), false);
  assert.equal(btn.classList.contains('is-hanamaru-animating'), false);
  assert.equal(btn.dataset.hanamaruAnimating, undefined);
  assert.equal(btn.dataset.hanamaruSeq, undefined);
  assert.equal(btn.style.getPropertyValue('--hanamaru-elapsed'), '');
});
