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
      for (const action of ['replay', 'prev', 'next', 'speed']) {
        const tagRe = new RegExp(`<button[^>]*data-action="${action}"[^>]*>`);
        const tagMatch = String(html).match(tagRe);
        if (tagMatch) {
          const btn = createMockElement('button');
          btn.setAttribute('data-action', action);
          const ariaMatch = tagMatch[0].match(/aria-label="([^"]+)"/);
          if (ariaMatch) btn.setAttribute('aria-label', ariaMatch[1]);
          children.push(btn);
        }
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
