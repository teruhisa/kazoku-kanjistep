import test from 'node:test';
import assert from 'node:assert/strict';
import { KanjiStrokeAnimator } from '../../public/js/strokeAnimator.js';

function createMockElement(tagName) {
  const classes = new Set();
  const attrs = new Map();
  const listeners = new Map();
  const children = [];

  const el = {
    tagName: tagName.toUpperCase(),
    dataset: {},
    style: {},
    textContent: '',
    children,
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      contains: (name) => classes.has(name),
      toggle: (name, force) => {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
    },
    set className(val) {
      classes.clear();
      String(val || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classes.add(c));
    },
    get className() {
      return [...classes].join(' ');
    },
    set innerHTML(html) {
      children.length = 0;
      const roleMatch = String(html).match(/data-role="step-label"/);
      if (roleMatch) {
        const label = createMockElement('strong');
        label.setAttribute('data-role', 'step-label');
        children.push(label);
      }
      for (const tagMatch of String(html).matchAll(/<button[^>]*data-action="([^"]+)"[^>]*>/g)) {
        const btn = createMockElement('button');
        btn.setAttribute('data-action', tagMatch[1]);
        const ariaLabelMatch = tagMatch[0].match(/aria-label="([^"]+)"/);
        if (ariaLabelMatch) btn.setAttribute('aria-label', ariaLabelMatch[1]);
        const ariaPressedMatch = tagMatch[0].match(/aria-pressed="([^"]+)"/);
        if (ariaPressedMatch) btn.setAttribute('aria-pressed', ariaPressedMatch[1]);
        children.push(btn);
      }
    },
    get innerHTML() {
      return '';
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.get(k) ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      for (const fn of listeners.get('click') || []) fn();
    },
    querySelector(selector) {
      const m = selector.match(/^\[([^=]+)="([^"]+)"\]$/);
      if (!m) return null;
      const [, attr, val] = m;
      const queue = [...children];
      while (queue.length > 0) {
        const node = queue.shift();
        if (node.getAttribute(attr) === val) return node;
        if (node.children) queue.push(...node.children);
      }
      return null;
    },
    getTotalLength() {
      return 120;
    },
    getBoundingClientRect() {
      return { width: 100, height: 100 };
    },
  };
  return el;
}

function withMockDocument(fn) {
  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement: (tag) => createMockElement(tag),
    createElementNS: (_ns, tag) => createMockElement(tag),
  };
  try {
    return fn();
  } finally {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
}

const SAMPLE_STROKE_DATA = {
  char: '山',
  strokes: [
    { index: 1, d: 'M50 10 L50 85', startX: 50, startY: 10 },
    { index: 2, d: 'M20 45 L20 85 L85 85', startX: 20, startY: 45 },
    { index: 3, d: 'M85 40 L85 88', startX: 85, startY: 40 },
  ],
};

test('QA-002: KanjiStrokeAnimator autoPlay=false starts at step 0 (unless initialStep is provided)', () => {
  withMockDocument(() => {
    const c1 = createMockElement('div');
    const a1 = new KanjiStrokeAnimator(c1, SAMPLE_STROKE_DATA, { autoPlay: false });
    assert.equal(a1.currentStep, 0);
    assert.equal(a1.stepLabelEl.textContent, '0 / 3');
    assert.equal(a1.playing, false);
    a1.destroy();

    const c2 = createMockElement('div');
    const a2 = new KanjiStrokeAnimator(c2, SAMPLE_STROKE_DATA, { autoPlay: false, initialStep: 2 });
    assert.equal(a2.currentStep, 2);
    assert.equal(a2.stepLabelEl.textContent, '2 / 3');
    a2.destroy();
  });
});

test('QA-002: KanjiStrokeAnimator.play({ onComplete }) owns .is-playing, fires after final stroke, and stop() clears both', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  withMockDocument(() => {
    const container = createMockElement('div');
    const animator = new KanjiStrokeAnimator(container, SAMPLE_STROKE_DATA, { autoPlay: false });

    let completedCount = 0;
    let isPlayingAtComplete = null;
    assert.equal(animator.cardEl.classList.contains('is-playing'), false);

    animator.play({
      onComplete: () => {
        completedCount += 1;
        isPlayingAtComplete = animator.cardEl.classList.contains('is-playing');
      },
    });
    assert.equal(animator.cardEl.classList.contains('is-playing'), true, 'play() must automatically add .is-playing');

    // Stroke 1 at 80ms, stroke 2 at +620ms, stroke 3 at +620ms
    t.mock.timers.tick(80);
    assert.equal(animator.currentStep, 1);
    assert.equal(completedCount, 0);

    // Toggle slowMode mid-playback -> remaining ticks must respect dynamic slowMode!
    animator.slowMode = true;
    t.mock.timers.tick(620);
    assert.equal(animator.currentStep, 2); // stroke 1->2 was scheduled before toggle

    t.mock.timers.tick(700);
    assert.equal(animator.currentStep, 2, 'Dynamic slowMode must extend stroke 2->3 delay to 1050ms');
    t.mock.timers.tick(350);
    assert.equal(animator.currentStep, 3);
    assert.equal(completedCount, 0, 'onComplete must wait until final stroke finishes animating');

    // Final stroke finish delay in slowMode is 900ms
    t.mock.timers.tick(899);
    assert.equal(completedCount, 0);
    assert.equal(animator.cardEl.classList.contains('is-playing'), true);
    t.mock.timers.tick(1);
    assert.equal(completedCount, 1);
    assert.equal(isPlayingAtComplete, false, '.is-playing must be cleared before onComplete fires');
    assert.equal(animator.playing, false);
    assert.equal(animator.cardEl.classList.contains('is-playing'), false);

    // Verify stop() cancels pending onComplete AND clears .is-playing automatically
    animator.slowMode = false;
    let cancelledCalled = false;
    animator.play({
      onComplete: () => {
        cancelledCalled = true;
      },
    });
    assert.equal(animator.cardEl.classList.contains('is-playing'), true);
    t.mock.timers.tick(80);
    t.mock.timers.tick(620);
    t.mock.timers.tick(620);
    t.mock.timers.tick(200);
    assert.equal(animator.currentStep, 3);
    assert.equal(cancelledCalled, false);
    animator.stop();
    assert.equal(animator.cardEl.classList.contains('is-playing'), false, 'stop() must automatically clear .is-playing');
    t.mock.timers.tick(2000);
    assert.equal(cancelledCalled, false, 'stop() must cancel pending onComplete callback');

    // Verify resetToStart() resets step to 0 and clears active highlight
    animator.setActiveHighlight(true);
    animator.resetToStart();
    assert.equal(animator.currentStep, 0);
    assert.equal(animator.cardEl.classList.contains('is-playing'), false);

    animator.destroy();
  });
});

test('QA-002: KanjiStrokeAnimator controls have aria-labels, prev clamps at 0, and notify onManualInteract', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  withMockDocument(() => {
    const container = createMockElement('div');
    let manualHits = 0;
    const animator = new KanjiStrokeAnimator(container, SAMPLE_STROKE_DATA, {
      autoPlay: false,
      onManualInteract: () => {
        manualHits += 1;
      },
    });

    const prevBtn = animator.cardEl.querySelector('[data-action="prev"]');
    const nextBtn = animator.cardEl.querySelector('[data-action="next"]');
    assert.equal(prevBtn.getAttribute('aria-label'), 'Previous stroke');
    assert.equal(nextBtn.getAttribute('aria-label'), 'Next stroke');

    // Clicking prev on a waiting card at step 0 must stay strictly at 0
    prevBtn.click();
    assert.equal(manualHits, 1);
    assert.equal(animator.currentStep, 0);

    nextBtn.click();
    assert.equal(manualHits, 2);
    assert.equal(animator.currentStep, 1);

    prevBtn.click();
    assert.equal(manualHits, 3);
    assert.equal(animator.currentStep, 0);

    animator.cardEl.querySelector('[data-action="replay"]').click();
    assert.equal(manualHits, 4);
    assert.equal(animator.cardEl.classList.contains('is-playing'), true);

    t.mock.timers.tick(80);
    t.mock.timers.tick(620);
    t.mock.timers.tick(620);
    t.mock.timers.tick(480);
    assert.equal(animator.currentStep, 3);
    assert.equal(animator.cardEl.classList.contains('is-playing'), false);

    animator.destroy();
  });
});

test('QA-022: Clicking 0.5x Slow speed button mid-playback immediately changes next tick delay from 620ms to 1050ms (and back)', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const FOUR_STROKE_DATA = {
    char: '火',
    strokes: [
      { index: 1, d: 'M25 32 L32 48', startX: 25, startY: 32 },
      { index: 2, d: 'M82 28 L68 46', startX: 82, startY: 28 },
      { index: 3, d: 'M53 16 L32 88', startX: 53, startY: 16 },
      { index: 4, d: 'M53 50 L82 88', startX: 53, startY: 50 },
    ],
  };

  withMockDocument(() => {
    const container = createMockElement('div');
    let manualHits = 0;
    let completed = 0;
    const animator = new KanjiStrokeAnimator(container, FOUR_STROKE_DATA, {
      autoPlay: false,
      onManualInteract: () => {
        manualHits += 1;
      },
    });

    const speedBtn = animator.cardEl.querySelector('[data-action="speed"]');
    assert.equal(animator.slowMode, false);

    animator.play({
      onComplete: () => {
        completed += 1;
      },
    });

    // Stroke 1 starts at 80ms with 1x Speed (schedules stroke 2 at +620ms)
    t.mock.timers.tick(80);
    assert.equal(animator.currentStep, 1);

    // Click speed button mid-playback to enable 0.5x Slow without stopping playback
    speedBtn.click();
    assert.equal(animator.slowMode, true);
    assert.equal(speedBtn.textContent, '0.5× Slow');
    assert.equal(animator.playing, true);
    assert.equal(manualHits, 0, 'Speed toggle must not cancel sequential playback via onManualInteract');

    // Already-scheduled stroke 1->2 completes at 620ms, then schedules stroke 2->3 at 1050ms!
    t.mock.timers.tick(620);
    assert.equal(animator.currentStep, 2);

    // Verify NEXT tick delay changed from 620ms to 1050ms immediately
    t.mock.timers.tick(620);
    assert.equal(animator.currentStep, 2, 'QA-022: At +620ms after toggling slowMode, stroke 3 must NOT have fired yet');
    t.mock.timers.tick(429);
    assert.equal(animator.currentStep, 2, 'QA-022: At +1049ms, stroke 3 must still wait until exact 1050ms boundary');

    // Toggle back to 1x Speed before stroke 3 triggers so stroke 3->4 switches back to 620ms
    speedBtn.click();
    assert.equal(animator.slowMode, false);
    assert.equal(speedBtn.textContent, '1× Speed');

    t.mock.timers.tick(1);
    assert.equal(animator.currentStep, 3, 'QA-022: Stroke 3 must fire at exact 1050ms');

    // Stroke 3->4 must now use 620ms immediately
    t.mock.timers.tick(619);
    assert.equal(animator.currentStep, 3);
    t.mock.timers.tick(1);
    assert.equal(animator.currentStep, 4, 'QA-022: Stroke 4 must fire at exact 620ms after toggling back to 1x Speed');

    // Final stroke completes after 480ms in 1x Speed
    t.mock.timers.tick(479);
    assert.equal(completed, 0);
    t.mock.timers.tick(1);
    assert.equal(completed, 1);
    assert.equal(animator.playing, false);

    animator.destroy();
  });
});

test('QA-031: KanjiStrokeAnimator renders .stroke-demo-controls in paired 2x2 order [prev, next, replay, speed]', () => {
  withMockDocument(() => {
    const container = createMockElement('div');
    const animator = new KanjiStrokeAnimator(container, SAMPLE_STROKE_DATA, { autoPlay: false });
    const controls = animator.cardEl.children.find((c) => c.classList.contains('stroke-demo-controls'));
    assert.ok(controls, 'Expected .stroke-demo-controls container');
    const actions = controls.children.map((btn) => btn.getAttribute('data-action'));
    assert.deepEqual(
      actions,
      ['prev', 'next', 'replay', 'speed'],
      'QA-031: Row 1 must pair [prev, next] and Row 2 must pair [replay, speed]'
    );
    animator.destroy();
  });
});

test('QA-041: KanjiStrokeAnimator speed toggle button exposes accurate aria-pressed on render and click toggles', () => {
  withMockDocument(() => {
    const container = createMockElement('div');
    const animator = new KanjiStrokeAnimator(container, SAMPLE_STROKE_DATA, { autoPlay: false });
    const speedBtn = animator.cardEl.querySelector('[data-action="speed"]');

    assert.ok(speedBtn, 'Expected speed toggle button');
    assert.equal(animator.slowMode, false);
    assert.equal(
      speedBtn.getAttribute('aria-pressed'),
      'false',
      'QA-041: Speed toggle must initialize with aria-pressed="false"'
    );

    speedBtn.click();
    assert.equal(animator.slowMode, true);
    assert.equal(speedBtn.textContent, '0.5× Slow');
    assert.equal(
      speedBtn.getAttribute('aria-pressed'),
      'true',
      'QA-041: Clicking speed toggle must set aria-pressed="true"'
    );

    speedBtn.click();
    assert.equal(animator.slowMode, false);
    assert.equal(speedBtn.textContent, '1× Speed');
    assert.equal(
      speedBtn.getAttribute('aria-pressed'),
      'false',
      'QA-041: Clicking speed toggle again must flip aria-pressed back to "false"'
    );

    animator.destroy();
  });
});

test('QA-048: KanjiStrokeAnimator disables Prev at step 0, enables both at middle steps, and disables Next at final step N', () => {
  withMockDocument(() => {
    const container = createMockElement('div');
    const animator = new KanjiStrokeAnimator(container, SAMPLE_STROKE_DATA, { autoPlay: false });
    const prevBtn = animator.cardEl.querySelector('[data-action="prev"]');
    const nextBtn = animator.cardEl.querySelector('[data-action="next"]');

    // Step 0 (start boundary)
    assert.equal(animator.currentStep, 0);
    assert.equal(prevBtn.disabled, true);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'true');
    assert.equal(nextBtn.disabled, false);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');

    // Step 1 (middle step via manual next click)
    nextBtn.click();
    assert.equal(animator.currentStep, 1);
    assert.equal(prevBtn.disabled, false);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'false');
    assert.equal(nextBtn.disabled, false);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');

    // Step 2 (middle step via manual next click)
    nextBtn.click();
    assert.equal(animator.currentStep, 2);
    assert.equal(prevBtn.disabled, false);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'false');
    assert.equal(nextBtn.disabled, false);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');

    // Step 3 (final step N = 3)
    nextBtn.click();
    assert.equal(animator.currentStep, 3);
    assert.equal(prevBtn.disabled, false);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'false');
    assert.equal(nextBtn.disabled, true);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'true');

    // Stepping back from N to N - 1 re-enables Next
    prevBtn.click();
    assert.equal(animator.currentStep, 2);
    assert.equal(prevBtn.disabled, false);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'false');
    assert.equal(nextBtn.disabled, false);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');

    // resetToStart() returns to step 0 and re-disables Prev
    animator.resetToStart();
    assert.equal(animator.currentStep, 0);
    assert.equal(prevBtn.disabled, true);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'true');
    assert.equal(nextBtn.disabled, false);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');

    animator.destroy();
  });
});

test('QA-048: KanjiStrokeAnimator disables both Prev and Next when strokes array is empty', () => {
  withMockDocument(() => {
    const emptyData = { char: '？', strokes: [] };
    const container = createMockElement('div');
    const animator = new KanjiStrokeAnimator(container, emptyData, { autoPlay: false });
    const prevBtn = animator.cardEl.querySelector('[data-action="prev"]');
    const nextBtn = animator.cardEl.querySelector('[data-action="next"]');

    assert.equal(animator.currentStep, 0);
    assert.equal(prevBtn.disabled, true);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'true');
    assert.equal(nextBtn.disabled, true);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'true');

    let completed = false;
    animator.play({
      onComplete: () => {
        completed = true;
      },
    });
    assert.equal(completed, true);
    assert.equal(prevBtn.disabled, true);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'true');
    assert.equal(nextBtn.disabled, true);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'true');

    animator.destroy();
  });
});

test('QA-048: KanjiStrokeAnimator.play() dynamically updates Prev/Next disabled states from 0 through N and on Replay', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });

  withMockDocument(() => {
    const container = createMockElement('div');
    const animator = new KanjiStrokeAnimator(container, SAMPLE_STROKE_DATA, { autoPlay: false });
    const prevBtn = animator.cardEl.querySelector('[data-action="prev"]');
    const nextBtn = animator.cardEl.querySelector('[data-action="next"]');
    const replayBtn = animator.cardEl.querySelector('[data-action="replay"]');

    animator.play();

    // Immediately after play() starts at step 0: Prev disabled, Next enabled
    assert.equal(animator.currentStep, 0);
    assert.equal(prevBtn.disabled, true);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'true');
    assert.equal(nextBtn.disabled, false);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');

    // Step 1 (80ms): both enabled
    t.mock.timers.tick(80);
    assert.equal(animator.currentStep, 1);
    assert.equal(prevBtn.disabled, false);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'false');
    assert.equal(nextBtn.disabled, false);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');

    // Step 2 (+620ms): both enabled
    t.mock.timers.tick(620);
    assert.equal(animator.currentStep, 2);
    assert.equal(prevBtn.disabled, false);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'false');
    assert.equal(nextBtn.disabled, false);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');

    // Step 3 (+620ms, final step N): Prev enabled, Next disabled
    t.mock.timers.tick(620);
    assert.equal(animator.currentStep, 3);
    assert.equal(prevBtn.disabled, false);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'false');
    assert.equal(nextBtn.disabled, true);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'true');

    // Complete final stroke (+480ms): states remain Prev enabled, Next disabled
    t.mock.timers.tick(480);
    assert.equal(animator.playing, false);
    assert.equal(prevBtn.disabled, false);
    assert.equal(nextBtn.disabled, true);

    // Clicking Replay resets to step 0: Prev disabled, Next enabled
    replayBtn.click();
    assert.equal(animator.currentStep, 0);
    assert.equal(prevBtn.disabled, true);
    assert.equal(prevBtn.getAttribute('aria-disabled'), 'true');
    assert.equal(nextBtn.disabled, false);
    assert.equal(nextBtn.getAttribute('aria-disabled'), 'false');

    animator.destroy();
  });
});
