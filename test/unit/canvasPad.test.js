import test from 'node:test';
import assert from 'node:assert/strict';
import { KanjiCanvasPad } from '../../public/js/canvasPad.js';

function createMockCanvasEnv() {
  const drawOps = [];
  const listeners = new Map();
  const listenerOptions = new Map();
  const stateStack = [];

  const ctx = {
    strokeStyle: null,
    fillStyle: null,
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    setTransform: () => {},
    save: () => {
      stateStack.push({
        strokeStyle: ctx.strokeStyle,
        fillStyle: ctx.fillStyle,
        globalAlpha: ctx.globalAlpha,
        lineWidth: ctx.lineWidth,
        lineCap: ctx.lineCap,
        lineJoin: ctx.lineJoin,
      });
      drawOps.push({ op: 'save' });
    },
    restore: () => {
      const prev = stateStack.pop();
      if (prev) {
        ctx.strokeStyle = prev.strokeStyle;
        ctx.fillStyle = prev.fillStyle;
        ctx.globalAlpha = prev.globalAlpha;
        ctx.lineWidth = prev.lineWidth;
        ctx.lineCap = prev.lineCap;
        ctx.lineJoin = prev.lineJoin;
      }
      drawOps.push({ op: 'restore' });
    },
    clearRect: () => {
      drawOps.push({ op: 'clearRect' });
    },
    setLineDash: (dash) => {
      drawOps.push({ op: 'setLineDash', dash: [...dash] });
    },
    beginPath: () => {
      drawOps.push({ op: 'beginPath' });
    },
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    arc: () => {},
    fill: () => {
      drawOps.push({
        op: 'fill',
        fillStyle: ctx.fillStyle,
        globalAlpha: ctx.globalAlpha,
      });
    },
    stroke: (pathArg) => {
      drawOps.push({
        op: 'stroke',
        isPath2D: Boolean(pathArg && pathArg.__isMockPath2D),
        pathData: pathArg?.d || null,
        subPaths: Array.isArray(pathArg?.subPaths) ? pathArg.subPaths.map((p) => p.d) : [],
        strokeStyle: ctx.strokeStyle,
        globalAlpha: ctx.globalAlpha,
        lineWidth: ctx.lineWidth,
      });
    },
    scale: () => {},
  };

  const capturedPointers = [];
  const releasedPointers = [];

  const canvas = {
    width: 0,
    height: 0,
    style: {},
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 240, height: 240 }),
    addEventListener: (type, fn, opts) => {
      listeners.set(type, fn);
      listenerOptions.set(type, opts);
    },
    removeEventListener: (type, fn) => {
      if (!fn || listeners.get(type) === fn) {
        listeners.delete(type);
        listenerOptions.delete(type);
      }
    },
    setPointerCapture: (pointerId) => capturedPointers.push(pointerId),
    releasePointerCapture: (pointerId) => releasedPointers.push(pointerId),
  };

  return { canvas, ctx, drawOps, listeners, listenerOptions, capturedPointers, releasedPointers };
}

class MockPath2D {
  constructor(d = null) {
    this.__isMockPath2D = true;
    this.d = d;
    this.subPaths = [];
  }

  addPath(subPath) {
    this.subPaths.push(subPath);
  }
}

class MockLegacyPath2D {
  constructor(d = null) {
    this.__isMockPath2D = true;
    this.d = d;
  }
}

test('QA-003: KanjiCanvasPad composites teacher overlay as a single Path2D at 0.28 alpha strictly behind learner ink', () => {
  const prevWindow = globalThis.window;
  const prevPath2D = globalThis.Path2D;
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.Path2D = MockPath2D;

  try {
    const { canvas, drawOps } = createMockCanvasEnv();
    const pad = new KanjiCanvasPad(canvas, {
      gridColor: '#3A7D7C',
      inkColor: '#0F172A',
    });

    assert.equal(pad.hasGhostStrokes(), false);
    assert.equal(pad.teacherColor, '#C94A38');
    assert.equal(pad.teacherAlpha, 0.28);

    // Add a user stroke and set teacher ghost strokes
    pad.strokes = [
      [
        { x: 20, y: 20, p: 0.5 },
        { x: 80, y: 80, p: 0.5 },
      ],
    ];
    drawOps.length = 0;

    pad.setGhostStrokes([{ d: 'M10,20 L90,20' }, { d: 'M50,10 L50,90' }]);
    assert.equal(pad.hasGhostStrokes(), true);

    const strokeOps = drawOps.filter((op) => op.op === 'stroke');
    const gridOps = strokeOps.filter((op) => op.strokeStyle === '#3A7D7C' && !op.isPath2D);
    const ghostOps = strokeOps.filter((op) => op.isPath2D);
    const userOps = strokeOps.filter((op) => op.strokeStyle === '#0F172A' && !op.isPath2D);

    assert.equal(gridOps.length, 3, 'Expected 3 grid stroke passes for 4x4 subdivisions');
    assert.equal(ghostOps.length, 1, 'Teacher strokes must be composited into a single ctx.stroke(combined) call');
    assert.deepEqual(ghostOps[0].subPaths, ['M10,20 L90,20', 'M50,10 L50,90']);
    assert.equal(ghostOps[0].strokeStyle, '#C94A38');
    assert.equal(ghostOps[0].globalAlpha, 0.28);

    assert.equal(userOps.length, 1, 'Expected 1 user ink stroke');
    assert.equal(userOps[0].globalAlpha, 1, 'Learner ink must paint at full opacity after ctx.restore()');

    // Verify strict paint order: 4x4 grid -> faded teacher kanji -> learner ink on top
    const lastGridIdx = drawOps.lastIndexOf(gridOps[gridOps.length - 1]);
    const ghostIdx = drawOps.indexOf(ghostOps[0]);
    const firstUserIdx = drawOps.indexOf(userOps[0]);

    assert.ok(lastGridIdx < ghostIdx, 'Teacher overlay must paint AFTER 4x4 dotted grid');
    assert.ok(ghostIdx < firstUserIdx, 'Teacher overlay must paint strictly BEFORE learner strokes');

    // Clearing user strokes preserves teacher overlay cleanly
    pad.clear();
    assert.equal(pad.getStrokeCount(), 0);
    assert.equal(pad.hasGhostStrokes(), true);

    // Turning off teacher overlay clears ghost strokes cleanly
    pad.setGhostStrokes(null);
    assert.equal(pad.hasGhostStrokes(), false);

    // Custom teacher color/alpha via setOptions works cleanly
    pad.setOptions({ teacherColor: '#2563EB', teacherAlpha: 0.2 });
    drawOps.length = 0;
    pad.setGhostStrokes([{ d: 'M15,15 L85,85' }]);
    const customGhost = drawOps.find((op) => op.isPath2D);
    assert.equal(customGhost.strokeStyle, '#2563EB');
    assert.equal(customGhost.globalAlpha, 0.2);

    pad.destroy();
  } finally {
    globalThis.window = prevWindow;
    globalThis.Path2D = prevPath2D;
  }
});

test('QA-003: KanjiCanvasPad falls back cleanly when Path2D.addPath is unavailable', () => {
  const prevWindow = globalThis.window;
  const prevPath2D = globalThis.Path2D;
  globalThis.window = { devicePixelRatio: 1 };
  globalThis.Path2D = MockLegacyPath2D;

  try {
    const { canvas, drawOps } = createMockCanvasEnv();
    const pad = new KanjiCanvasPad(canvas);
    drawOps.length = 0;

    pad.setGhostStrokes([{ d: 'M10,20 L90,20' }, { d: 'M50,10 L50,90' }]);
    const ghostOps = drawOps.filter((op) => op.op === 'stroke' && op.isPath2D);
    assert.equal(ghostOps.length, 2);
    assert.deepEqual(
      ghostOps.map((g) => g.pathData),
      ['M10,20 L90,20', 'M50,10 L50,90']
    );
    pad.destroy();
  } finally {
    globalThis.window = prevWindow;
    globalThis.Path2D = prevPath2D;
  }
});

test('QA-005: KanjiCanvasPad.resize() allows square canvases down to 120px with 220px fallback', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 2 };

  try {
    let mockWidth = 158;
    const { canvas } = createMockCanvasEnv();
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: mockWidth, height: mockWidth });

    const pad = new KanjiCanvasPad(canvas);
    assert.equal(pad.cssSize, 158, '3-char box at 158px must not be forced up to 180px');
    assert.equal(canvas.width, 316);
    assert.equal(canvas.height, 316);

    mockWidth = 96;
    pad.resize();
    assert.equal(pad.cssSize, 120, 'Very small rect must clamp to 120px minimum floor');
    assert.equal(canvas.width, 240);
    assert.equal(canvas.height, 240);

    mockWidth = 0;
    pad.resize();
    assert.equal(pad.cssSize, 220, 'Zero/unmeasured rect must fall back to 220px');
    assert.equal(canvas.width, 440);
    assert.equal(canvas.height, 440);

    pad.destroy();
  } finally {
    globalThis.window = prevWindow;
  }
});

test('QA-005: KanjiCanvasPad attaches live ResizeObserver, updates backing buffer on width change, and disconnects on destroy', () => {
  const prevWindow = globalThis.window;
  const prevResizeObserver = globalThis.ResizeObserver;
  globalThis.window = { devicePixelRatio: 2 };

  const observed = [];
  let observerCallback = null;
  let disconnectCalls = 0;

  class MockResizeObserver {
    constructor(cb) {
      observerCallback = cb;
    }
    observe(target) {
      observed.push(target);
    }
    disconnect() {
      disconnectCalls += 1;
    }
  }

  globalThis.ResizeObserver = MockResizeObserver;

  try {
    let mockWidth = 165;
    const { canvas, drawOps } = createMockCanvasEnv();
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: mockWidth, height: mockWidth });

    const pad = new KanjiCanvasPad(canvas);
    assert.equal(observed.length, 1);
    assert.equal(observed[0], canvas);
    assert.equal(canvas.width, 330);
    assert.equal(canvas.height, 330);

    // Unchanged width callback must not trigger redundant redraw
    drawOps.length = 0;
    observerCallback();
    assert.equal(drawOps.length, 0, 'Unchanged width must skip redundant resize/redraw');

    // Live resize to wider desktop/mobile box updates backing canvas immediately
    mockWidth = 255;
    observerCallback();
    assert.equal(pad.cssSize, 255);
    assert.equal(canvas.width, 510);
    assert.equal(canvas.height, 510);
    assert.ok(drawOps.length > 0, 'Width change must trigger live redraw');

    // Hidden element (width 0) must not reset canvas to fallback
    mockWidth = 0;
    drawOps.length = 0;
    observerCallback();
    assert.equal(pad.cssSize, 255);
    assert.equal(canvas.width, 510);
    assert.equal(drawOps.length, 0);

    // destroy() disconnects ResizeObserver cleanly
    pad.destroy();
    assert.equal(disconnectCalls, 1);
  } finally {
    globalThis.window = prevWindow;
    globalThis.ResizeObserver = prevResizeObserver;
  }
});

function createPointerEvent({
  pointerId = 1,
  pointerType = 'pen',
  clientX = 24,
  clientY = 24,
  button = 0,
  pressure = 0.6,
} = {}) {
  let defaultPrevented = false;
  return {
    pointerId,
    pointerType,
    clientX,
    clientY,
    button,
    pressure,
    preventDefault() {
      defaultPrevented = true;
    },
    get defaultPrevented() {
      return defaultPrevented;
    },
  };
}

test('QA-013: Pen stroke ignores secondary palm touch mid-stroke and completes with full end coordinate', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };

  try {
    const changes = [];
    const { canvas, listeners } = createMockCanvasEnv();
    const pad = new KanjiCanvasPad(canvas, {
      pencilOnly: false,
      onChange: (evt) => changes.push(evt),
    });

    // Pen starts stroke at (10%, 10%) -> (24, 24) on 240x240 canvas
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 24, clientY: 24 }));
    listeners.get('pointermove')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 120, clientY: 24 }));

    // Resting palm touch arrives mid-stroke and moves/lifts/cancels
    const palmDown = createPointerEvent({ pointerId: 2, pointerType: 'touch', clientX: 200, clientY: 200 });
    listeners.get('pointerdown')(palmDown);
    listeners.get('pointermove')(createPointerEvent({ pointerId: 2, pointerType: 'touch', clientX: 210, clientY: 210 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 2, pointerType: 'touch', clientX: 210, clientY: 210 }));
    listeners.get('pointercancel')(createPointerEvent({ pointerId: 2, pointerType: 'touch', clientX: 210, clientY: 210 }));

    // Active pointer must still be the pen
    assert.equal(pad.activePointerId, 1);
    assert.equal(pad.activePointerType, 'pen');
    assert.equal(pad.getStrokeCount(), 1);

    // Pen continues to end coordinate (90%, 10%) -> (216, 24) and lifts cleanly
    listeners.get('pointermove')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 216, clientY: 24 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 216, clientY: 24 }));

    assert.equal(pad.getStrokeCount(), 1);
    assert.equal(pad.activePointerId, null);
    assert.equal(pad.activePointerType, null);

    const strokes = pad.getNormalizedStrokes();
    assert.equal(strokes.length, 1);
    assert.deepEqual(strokes[0][0], { x: 10, y: 10 });
    assert.deepEqual(strokes[0][strokes[0].length - 1], { x: 90, y: 10 });
    assert.equal(changes[changes.length - 1].strokeCount, 1);
    assert.equal(changes[changes.length - 1].lastPointerType, 'pen');

    pad.destroy();
  } finally {
    globalThis.window = prevWindow;
  }
});

test('QA-013: Resting palm touch promoted to Apple Pencil cancels touch stroke and records only pen stroke', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };

  try {
    const changes = [];
    const { canvas, listeners, capturedPointers, releasedPointers } = createMockCanvasEnv();
    const pad = new KanjiCanvasPad(canvas, {
      pencilOnly: false,
      onChange: (evt) => changes.push(evt),
    });

    // Resting palm touches down first in Pencil+Finger mode
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 2, pointerType: 'touch', clientX: 216, clientY: 216 }));
    listeners.get('pointermove')(createPointerEvent({ pointerId: 2, pointerType: 'touch', clientX: 204, clientY: 204 }));
    assert.equal(pad.getStrokeCount(), 1);
    assert.equal(pad.activePointerId, 2);
    assert.equal(pad.activePointerType, 'touch');

    // Apple Pencil arrives while palm touch is still down -> touch stroke is discarded, pen promoted
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 48, clientY: 48 }));
    assert.equal(pad.getStrokeCount(), 0, 'QA-044: Unmoved 1-point pen pointerdown must not count as gradable yet');
    assert.equal(pad.activeStroke?.length, 1);
    assert.equal(pad.activePointerId, 1);
    assert.equal(pad.activePointerType, 'pen');
    assert.equal(changes[changes.length - 1].strokeCount, 0, 'Discarding a 2-point touch stroke on pen promotion must emit strokeCount: 0');
    assert.ok(capturedPointers.includes(2));
    assert.ok(releasedPointers.includes(2), 'Cancelled touch pointer capture must be released safely');
    assert.ok(capturedPointers.includes(1));

    // Subsequent palm events must be ignored completely
    listeners.get('pointermove')(createPointerEvent({ pointerId: 2, pointerType: 'touch', clientX: 192, clientY: 192 }));
    listeners.get('pointercancel')(createPointerEvent({ pointerId: 2, pointerType: 'touch', clientX: 192, clientY: 192 }));

    // Pen completes stroke cleanly
    listeners.get('pointermove')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 48, clientY: 192 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 48, clientY: 192 }));

    assert.equal(pad.getStrokeCount(), 1);
    assert.equal(pad.activePointerId, null);
    assert.equal(pad.activePointerType, null);

    const strokes = pad.getNormalizedStrokes();
    assert.equal(strokes.length, 1);
    assert.deepEqual(strokes[0][0], { x: 20, y: 20 });
    assert.deepEqual(strokes[0][strokes[0].length - 1], { x: 20, y: 80 });
    assert.equal(changes[changes.length - 1].strokeCount, 1);
    assert.equal(changes[changes.length - 1].lastPointerType, 'pen');

    pad.destroy();
  } finally {
    globalThis.window = prevWindow;
  }
});

test('QA-013: pointercancel discards active stroke cleanly without creating a 2-point dot and cleans up listener on destroy', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };

  try {
    const changes = [];
    const { canvas, listeners, releasedPointers } = createMockCanvasEnv();
    const pad = new KanjiCanvasPad(canvas, {
      pencilOnly: false,
      onChange: (evt) => changes.push(evt),
    });

    // Ensure pointercancel is bound to a dedicated handler (NOT pointerup)
    assert.notEqual(listeners.get('pointercancel'), listeners.get('pointerup'));

    // Single-point tap cancelled via pointercancel must discard completely (never extend to 2-point dot)
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 5, pointerType: 'touch', clientX: 120, clientY: 120 }));
    assert.equal(pad.getStrokeCount(), 0, 'QA-044: 1-point pointerdown must not count as a gradable stroke');
    assert.equal(pad.activeStroke?.length, 1);
    assert.equal(pad.activePointerId, 5);

    listeners.get('pointercancel')(createPointerEvent({ pointerId: 5, pointerType: 'touch', clientX: 120, clientY: 120 }));
    assert.equal(pad.getStrokeCount(), 0);
    assert.equal(pad.strokes.length, 0);
    assert.deepEqual(pad.getNormalizedStrokes(), []);
    assert.equal(pad.activeStroke, null);
    assert.equal(pad.activePointerId, null);
    assert.equal(pad.activePointerType, null);
    assert.ok(releasedPointers.includes(5));
    assert.equal(changes[changes.length - 1].strokeCount, 0);

    // Completed stroke is preserved when a subsequent stroke is cancelled
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 6, pointerType: 'pen', clientX: 24, clientY: 48 }));
    listeners.get('pointermove')(createPointerEvent({ pointerId: 6, pointerType: 'pen', clientX: 192, clientY: 48 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 6, pointerType: 'pen', clientX: 192, clientY: 48 }));
    assert.equal(pad.getStrokeCount(), 1);

    listeners.get('pointerdown')(createPointerEvent({ pointerId: 7, pointerType: 'touch', clientX: 120, clientY: 168 }));
    listeners.get('pointermove')(createPointerEvent({ pointerId: 7, pointerType: 'touch', clientX: 144, clientY: 168 }));
    assert.equal(pad.getStrokeCount(), 2);

    listeners.get('pointercancel')(createPointerEvent({ pointerId: 7, pointerType: 'touch', clientX: 144, clientY: 168 }));
    assert.equal(pad.getStrokeCount(), 1);
    assert.equal(pad.activePointerId, null);
    assert.equal(pad.activePointerType, null);

    // destroy() must remove all pointer listeners including pointercancel with exact handler match
    pad.destroy();
    assert.equal(listeners.has('pointerdown'), false);
    assert.equal(listeners.has('pointermove'), false);
    assert.equal(listeners.has('pointerup'), false);
    assert.equal(listeners.has('pointercancel'), false);
  } finally {
    globalThis.window = prevWindow;
  }
});

test('QA-013: pencilOnly mode still rejects touch pointers cleanly while accepting pen strokes', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };

  try {
    const changes = [];
    const { canvas, listeners } = createMockCanvasEnv();
    const pad = new KanjiCanvasPad(canvas, {
      pencilOnly: true,
      onChange: (evt) => changes.push(evt),
    });

    // Touch events are ignored in pencilOnly mode
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 10, pointerType: 'touch', clientX: 60, clientY: 60 }));
    listeners.get('pointermove')(createPointerEvent({ pointerId: 10, pointerType: 'touch', clientX: 120, clientY: 120 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 10, pointerType: 'touch', clientX: 120, clientY: 120 }));

    assert.equal(pad.getStrokeCount(), 0);
    assert.equal(pad.activePointerId, null);
    assert.equal(pad.activePointerType, null);
    assert.equal(changes.length, 0);

    // Pen events still work normally in pencilOnly mode
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 11, pointerType: 'pen', clientX: 24, clientY: 24 }));
    listeners.get('pointermove')(createPointerEvent({ pointerId: 11, pointerType: 'pen', clientX: 144, clientY: 144 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 11, pointerType: 'pen', clientX: 144, clientY: 144 }));

    assert.equal(pad.getStrokeCount(), 1);
    assert.equal(pad.activePointerId, null);
    assert.equal(pad.activePointerType, null);
    assert.equal(changes[changes.length - 1].strokeCount, 1);
    assert.equal(changes[changes.length - 1].lastPointerType, 'pen');

    pad.destroy();
  } finally {
    globalThis.window = prevWindow;
  }
});

test('QA-013: undo() and clear() mid-stroke reset active pointer state, release capture, ignore trailing events, and allow immediate new strokes', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };

  try {
    const changes = [];
    const { canvas, listeners, releasedPointers } = createMockCanvasEnv();
    const pad = new KanjiCanvasPad(canvas, {
      pencilOnly: false,
      onChange: (evt) => changes.push(evt),
    });

    // Draw 1 completed stroke first
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 20, pointerType: 'pen', clientX: 24, clientY: 24 }));
    listeners.get('pointermove')(createPointerEvent({ pointerId: 20, pointerType: 'pen', clientX: 96, clientY: 24 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 20, pointerType: 'pen', clientX: 96, clientY: 24 }));
    assert.equal(pad.getStrokeCount(), 1);

    // Start a 2nd stroke and call undo() mid-stroke
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 21, pointerType: 'pen', clientX: 48, clientY: 96 }));
    listeners.get('pointermove')(createPointerEvent({ pointerId: 21, pointerType: 'pen', clientX: 120, clientY: 96 }));
    assert.equal(pad.getStrokeCount(), 2);
    assert.equal(pad.activePointerId, 21);

    pad.undo();
    assert.equal(pad.getStrokeCount(), 1, 'undo() mid-stroke must remove only the active stroke');
    assert.equal(pad.activeStroke, null);
    assert.equal(pad.activePointerId, null);
    assert.equal(pad.activePointerType, null);
    assert.ok(releasedPointers.includes(21), 'undo() mid-stroke must release active pointer capture');
    assert.equal(changes[changes.length - 1].strokeCount, 1);

    // Trailing move/up from old pointer 21 must be ignored
    const changeCountAfterUndo = changes.length;
    listeners.get('pointermove')(createPointerEvent({ pointerId: 21, pointerType: 'pen', clientX: 192, clientY: 96 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 21, pointerType: 'pen', clientX: 192, clientY: 96 }));
    assert.equal(pad.getStrokeCount(), 1);
    assert.equal(changes.length, changeCountAfterUndo);

    // New stroke draws immediately after mid-stroke undo()
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 22, pointerType: 'pen', clientX: 24, clientY: 168 }));
    listeners.get('pointermove')(createPointerEvent({ pointerId: 22, pointerType: 'pen', clientX: 168, clientY: 168 }));
    assert.equal(pad.getStrokeCount(), 2);
    assert.equal(pad.activePointerId, 22);

    // Call clear() mid-stroke on pointer 22
    pad.clear();
    assert.equal(pad.getStrokeCount(), 0);
    assert.equal(pad.activeStroke, null);
    assert.equal(pad.activePointerId, null);
    assert.equal(pad.activePointerType, null);
    assert.ok(releasedPointers.includes(22), 'clear() mid-stroke must release active pointer capture');
    assert.equal(changes[changes.length - 1].strokeCount, 0);

    // Trailing move/up from old pointer 22 must be ignored
    const changeCountAfterClear = changes.length;
    listeners.get('pointermove')(createPointerEvent({ pointerId: 22, pointerType: 'pen', clientX: 216, clientY: 168 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 22, pointerType: 'pen', clientX: 216, clientY: 168 }));
    assert.equal(pad.getStrokeCount(), 0);
    assert.equal(changes.length, changeCountAfterClear);

    // New stroke draws immediately after mid-stroke clear()
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 23, pointerType: 'touch', clientX: 48, clientY: 48 }));
    listeners.get('pointermove')(createPointerEvent({ pointerId: 23, pointerType: 'touch', clientX: 192, clientY: 192 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 23, pointerType: 'touch', clientX: 192, clientY: 192 }));
    assert.equal(pad.getStrokeCount(), 1);
    assert.deepEqual(pad.getNormalizedStrokes()[0][0], { x: 20, y: 20 });
    assert.deepEqual(pad.getNormalizedStrokes()[0][1], { x: 80, y: 80 });

    // destroy() mid-stroke releases capture and clears active pointer state
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 24, pointerType: 'pen', clientX: 72, clientY: 72 }));
    assert.equal(pad.activePointerId, 24);
    pad.destroy();
    assert.ok(releasedPointers.includes(24), 'destroy() mid-stroke must release active pointer capture');
    assert.equal(pad.activeStroke, null);
    assert.equal(pad.activePointerId, null);
    assert.equal(pad.activePointerType, null);
  } finally {
    globalThis.window = prevWindow;
  }
});

function createMockWindow({ devicePixelRatio = 1 } = {}) {
  const windowListeners = new Map();
  const mockWin = {
    devicePixelRatio,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) {
        windowListeners.set(type, new Set());
      }
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
      if (windowListeners.get(type)?.size === 0) {
        windowListeners.delete(type);
      }
    },
    dispatch(type) {
      for (const fn of [...(windowListeners.get(type) || [])]) {
        fn({ type });
      }
    },
  };
  return { mockWin, windowListeners };
}

test('QA-020: KanjiCanvasPad falls back to window resize/orientationchange when ResizeObserver is absent, syncs DPR changes, and removes listeners on destroy', () => {
  const prevWindow = globalThis.window;
  const prevResizeObserver = globalThis.ResizeObserver;
  const { mockWin, windowListeners } = createMockWindow({ devicePixelRatio: 1 });
  globalThis.window = mockWin;
  globalThis.ResizeObserver = undefined;

  try {
    let mockWidth = 180;
    const { canvas, drawOps } = createMockCanvasEnv();
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: mockWidth, height: mockWidth });

    const pad = new KanjiCanvasPad(canvas);
    assert.equal(pad._resizeObserver, null);
    assert.equal(windowListeners.get('resize')?.size, 1, 'Must attach window resize fallback listener');
    assert.equal(windowListeners.get('orientationchange')?.size, 1, 'Must attach window orientationchange listener');
    assert.equal(pad.cssSize, 180);
    assert.equal(pad.dpr, 1);
    assert.equal(canvas.width, 180);
    assert.equal(canvas.height, 180);

    // Unchanged width and DPR must skip redundant redraw
    drawOps.length = 0;
    mockWin.dispatch('resize');
    mockWin.dispatch('orientationchange');
    assert.equal(drawOps.length, 0, 'Unchanged width and DPR must not trigger redundant redraw');

    // Window resize updates backing buffer cleanly
    mockWidth = 240;
    mockWin.dispatch('resize');
    assert.equal(pad.cssSize, 240);
    assert.equal(canvas.width, 240);
    assert.equal(canvas.height, 240);
    assert.ok(drawOps.length > 0, 'Window resize width change must redraw');

    // Orientation change updates backing buffer cleanly (e.g. rotating iPad)
    mockWidth = 200;
    drawOps.length = 0;
    mockWin.dispatch('orientationchange');
    assert.equal(pad.cssSize, 200);
    assert.equal(canvas.width, 200);
    assert.equal(canvas.height, 200);
    assert.ok(drawOps.length > 0, 'orientationchange width change must redraw');

    // DPR change with same CSS width (moving across Retina/non-Retina displays) re-syncs backing dimensions
    mockWin.devicePixelRatio = 2;
    drawOps.length = 0;
    mockWin.dispatch('resize');
    assert.equal(pad.cssSize, 200);
    assert.equal(pad.dpr, 2);
    assert.equal(canvas.width, 400);
    assert.equal(canvas.height, 400);
    assert.ok(drawOps.length > 0, 'DPR change must re-sync backing canvas and redraw');

    // Direct resize() also detects DPR changes and skips redundant redraw when unchanged
    mockWin.devicePixelRatio = 1;
    drawOps.length = 0;
    pad.resize();
    assert.equal(pad.dpr, 1);
    assert.equal(canvas.width, 200);
    assert.equal(canvas.height, 200);
    assert.ok(drawOps.length > 0);

    drawOps.length = 0;
    pad.resize();
    assert.equal(drawOps.length, 0, 'Direct resize() with unchanged size and DPR must skip redundant redraw');

    // Hidden element (width 0) on viewport events must not reset backing dimensions
    mockWidth = 0;
    drawOps.length = 0;
    mockWin.dispatch('resize');
    mockWin.dispatch('orientationchange');
    assert.equal(pad.cssSize, 200);
    assert.equal(canvas.width, 200);
    assert.equal(drawOps.length, 0);

    // destroy() removes both window listeners cleanly and is idempotent
    pad.destroy();
    assert.equal(windowListeners.has('resize'), false, 'destroy() must remove window resize listener');
    assert.equal(windowListeners.has('orientationchange'), false, 'destroy() must remove window orientationchange listener');
    pad.destroy();

    // Events fired after destroy() must not mutate canvas
    mockWidth = 260;
    mockWin.devicePixelRatio = 2;
    drawOps.length = 0;
    mockWin.dispatch('resize');
    mockWin.dispatch('orientationchange');
    assert.equal(pad.cssSize, 200);
    assert.equal(canvas.width, 200);
    assert.equal(drawOps.length, 0);
  } finally {
    globalThis.window = prevWindow;
    globalThis.ResizeObserver = prevResizeObserver;
  }
});

test('QA-020: KanjiCanvasPad keeps ResizeObserver intact alongside window orientationchange/resize DPR sync and cleans up all listeners on destroy', () => {
  const prevWindow = globalThis.window;
  const prevResizeObserver = globalThis.ResizeObserver;
  const { mockWin, windowListeners } = createMockWindow({ devicePixelRatio: 1 });
  globalThis.window = mockWin;

  let observerCallback = null;
  let disconnectCalls = 0;
  class MockResizeObserver {
    constructor(cb) {
      observerCallback = cb;
    }
    observe() {}
    disconnect() {
      disconnectCalls += 1;
    }
  }
  globalThis.ResizeObserver = MockResizeObserver;

  try {
    let mockWidth = 210;
    const { canvas, drawOps } = createMockCanvasEnv();
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: mockWidth, height: mockWidth });

    const pad = new KanjiCanvasPad(canvas);
    assert.ok(pad._resizeObserver);
    assert.equal(windowListeners.get('resize')?.size, 1);
    assert.equal(windowListeners.get('orientationchange')?.size, 1);
    assert.equal(canvas.width, 210);

    // ResizeObserver handles layout resize, and subsequent window resize with same size does not double-redraw
    mockWidth = 250;
    drawOps.length = 0;
    observerCallback();
    assert.equal(canvas.width, 250);
    assert.ok(drawOps.length > 0);

    drawOps.length = 0;
    mockWin.dispatch('resize');
    assert.equal(drawOps.length, 0, 'Duplicate window resize after ResizeObserver must not double-redraw');

    // Moving window across Retina display (DPR 1 -> 2) with unchanged CSS width re-syncs via window resize/orientationchange
    mockWin.devicePixelRatio = 2;
    drawOps.length = 0;
    mockWin.dispatch('orientationchange');
    assert.equal(pad.dpr, 2);
    assert.equal(canvas.width, 500);
    assert.equal(canvas.height, 500);
    assert.ok(drawOps.length > 0);

    pad.destroy();
    assert.equal(disconnectCalls, 1);
    assert.equal(windowListeners.has('resize'), false);
    assert.equal(windowListeners.has('orientationchange'), false);
  } finally {
    globalThis.window = prevWindow;
    globalThis.ResizeObserver = prevResizeObserver;
  }
});

test('QA-044: pointerdown alone does not count as gradable; pointermove emits immediately at 2nd point; intentional dot tap finalizes on pointerup', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };

  try {
    const changes = [];
    const { canvas, listeners } = createMockCanvasEnv();
    const pad = new KanjiCanvasPad(canvas, {
      pencilOnly: false,
      onChange: (evt) => changes.push(evt),
    });

    // 1. pointerdown alone (1 point) reports 0 gradable strokes and does NOT fire onChange
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 48, clientY: 48 }));
    assert.equal(pad.getStrokeCount(), 0);
    assert.deepEqual(pad.getNormalizedStrokes(), []);
    assert.deepEqual(pad.getStrokesSnapshot(), []);
    assert.equal(changes.length, 0, 'pointerdown alone must not emit onChange');

    // Tiny sub-threshold jitter (< 0.45 normalized units) must still keep stroke count at 0
    listeners.get('pointermove')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 48.5, clientY: 48.5 }));
    assert.equal(pad.getStrokeCount(), 0);
    assert.equal(changes.length, 0);

    // 2. Real pointermove adding 2nd point immediately transitions to 1 gradable stroke and fires onChange
    listeners.get('pointermove')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 120, clientY: 48 }));
    assert.equal(pad.getStrokeCount(), 1);
    assert.equal(changes.length, 1);
    assert.deepEqual(changes[0], { strokeCount: 1, lastPointerType: 'pen' });
    assert.equal(pad.getNormalizedStrokes().length, 1);
    assert.equal(pad.getNormalizedStrokes()[0].length, 2);

    // Additional move points do not spam redundant onChange events before pointerup
    listeners.get('pointermove')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 192, clientY: 48 }));
    assert.equal(changes.length, 1);
    assert.equal(pad.getNormalizedStrokes()[0].length, 3);

    // pointerup completes the stroke cleanly
    listeners.get('pointerup')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 192, clientY: 48 }));
    assert.equal(pad.getStrokeCount(), 1);
    assert.equal(changes.length, 2);
    assert.deepEqual(changes[1], { strokeCount: 1, lastPointerType: 'pen' });

    // 3. Intentional quick dot tap (pointerdown + pointerup without pointermove, e.g. 丶) finalizes to 2 points
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 2, pointerType: 'pen', clientX: 120, clientY: 120 }));
    assert.equal(pad.getStrokeCount(), 1, 'Pending 2nd stroke 1-point tap must not count until pointerup');
    assert.equal(changes.length, 2);

    listeners.get('pointerup')(createPointerEvent({ pointerId: 2, pointerType: 'pen', clientX: 120, clientY: 120 }));
    assert.equal(pad.getStrokeCount(), 2);
    assert.equal(changes.length, 3);
    assert.deepEqual(changes[2], { strokeCount: 2, lastPointerType: 'pen' });
    const normalized = pad.getNormalizedStrokes();
    assert.equal(normalized.length, 2);
    assert.equal(normalized[1].length, 2);
    assert.deepEqual(normalized[1][0], { x: 50, y: 50 });
    assert.deepEqual(normalized[1][1], { x: 50.6, y: 50.6 });

    // Corner dot tap at (100%, 100%) still produces a non-zero 2-point segment inside [0..100]
    listeners.get('pointerdown')(createPointerEvent({ pointerId: 3, pointerType: 'pen', clientX: 240, clientY: 240 }));
    listeners.get('pointerup')(createPointerEvent({ pointerId: 3, pointerType: 'pen', clientX: 240, clientY: 240 }));
    const cornerDot = pad.getNormalizedStrokes()[2];
    assert.equal(cornerDot.length, 2);
    assert.deepEqual(cornerDot[0], { x: 100, y: 100 });
    assert.deepEqual(cornerDot[1], { x: 99.4, y: 99.4 });

    pad.destroy();
  } finally {
    globalThis.window = prevWindow;
  }
});

test('QA-044: mid-stroke re-render (pointerdown -> snapshot/getNormalizedStrokes -> destroy -> restoreStrokes) discards 1-point stroke cleanly', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };

  try {
    const env1 = createMockCanvasEnv();
    const pad1 = new KanjiCanvasPad(env1.canvas);

    // Draw 1 completed stroke first, then rest Apple Pencil on canvas (pointerdown without move/up)
    env1.listeners.get('pointerdown')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 24, clientY: 48 }));
    env1.listeners.get('pointermove')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 192, clientY: 48 }));
    env1.listeners.get('pointerup')(createPointerEvent({ pointerId: 1, pointerType: 'pen', clientX: 192, clientY: 48 }));

    env1.listeners.get('pointerdown')(createPointerEvent({ pointerId: 2, pointerType: 'pen', clientX: 120, clientY: 168 }));
    assert.equal(pad1.getStrokeCount(), 1, 'Only completed stroke counts before pointermove/pointerup');

    const normalizedSnapshot = pad1.getNormalizedStrokes();
    const rawSnapshot = pad1.getStrokesSnapshot();
    assert.equal(normalizedSnapshot.length, 1);
    assert.equal(rawSnapshot.length, 1);

    // Simulate re-render teardown before pointerup
    pad1.destroy();
    assert.equal(pad1.strokes.length, 1, 'destroy() must discard unfinalized 1-point activeStroke from internal array');
    assert.equal(pad1.getStrokeCount(), 1);
    assert.equal(pad1.activeStroke, null);
    assert.equal(pad1.activePointerId, null);

    // Mount fresh pad and restore snapshot -> zero trapped 1-point strokes
    const env2 = createMockCanvasEnv();
    const pad2 = new KanjiCanvasPad(env2.canvas);
    const restoredCount = pad2.restoreStrokes(normalizedSnapshot);
    assert.equal(restoredCount, 1);
    assert.equal(pad2.getStrokeCount(), 1);
    assert.equal(pad2.getNormalizedStrokes().length, 1);
    assert.deepEqual(pad2.getNormalizedStrokes()[0], [
      { x: 10, y: 20 },
      { x: 80, y: 20 },
    ]);

    // Also test empty canvas resting pen-down -> snapshot -> destroy -> restore stays strictly 0
    const env3 = createMockCanvasEnv();
    const pad3 = new KanjiCanvasPad(env3.canvas);
    env3.listeners.get('pointerdown')(createPointerEvent({ pointerId: 3, pointerType: 'pen', clientX: 100, clientY: 100 }));
    assert.equal(pad3.getStrokeCount(), 0);
    const emptySnap = pad3.getStrokesSnapshot();
    assert.deepEqual(emptySnap, []);
    pad3.destroy();
    assert.deepEqual(pad3.strokes, []);

    const env4 = createMockCanvasEnv();
    const pad4 = new KanjiCanvasPad(env4.canvas);
    assert.equal(pad4.restoreStrokes(emptySnap), 0);
    assert.equal(pad4.getStrokeCount(), 0);
    assert.deepEqual(pad4.getNormalizedStrokes(), []);

    pad2.destroy();
    pad4.destroy();
  } finally {
    globalThis.window = prevWindow;
  }
});

test('QA-044: restoreStrokes(), getStrokeCount(), and getNormalizedStrokes() ignore malformed <2-point and non-finite strokes', () => {
  const prevWindow = globalThis.window;
  globalThis.window = { devicePixelRatio: 1 };

  try {
    const { canvas } = createMockCanvasEnv();
    const pad = new KanjiCanvasPad(canvas);

    const restored = pad.restoreStrokes([
      [],
      null,
      undefined,
      'not-a-stroke',
      [{ x: 20, y: 20 }], // 1-point stroke
      [{ x: 10, y: 10 }, { x: NaN, y: 30 }], // only 1 finite point
      [{ x: 10, y: 10 }, { x: Infinity, y: 30 }], // only 1 finite point
      [{ x: 10, y: 10 }, { x: 5000, y: 30 }], // exceeds MAX_COORD_ABS -> only 1 valid point
      [{ x: 15, y: 25 }, { x: 85, y: 75 }], // valid 2-point stroke without pressure
      [{ x: 50, y: 10, p: 0.8 }, { x: NaN, y: 50 }, { x: 50, y: 90, p: 0.7 }], // 2 valid points + 1 bad point
    ]);

    assert.equal(restored, 2);
    assert.equal(pad.getStrokeCount(), 2);
    assert.deepEqual(pad.getNormalizedStrokes(), [
      [
        { x: 15, y: 25 },
        { x: 85, y: 75 },
      ],
      [
        { x: 50, y: 10 },
        { x: 50, y: 90 },
      ],
    ]);

    // Default pressure applied when restoring normalized {x, y} points
    assert.equal(pad.strokes[0][0].p, 0.52);
    assert.equal(pad.strokes[1][0].p, 0.8);

    // Non-array restoreStrokes clears cleanly
    assert.equal(pad.restoreStrokes(null), 0);
    assert.equal(pad.getStrokeCount(), 0);
    assert.deepEqual(pad.getNormalizedStrokes(), []);

    pad.destroy();
  } finally {
    globalThis.window = prevWindow;
  }
});


test('Writing Mode selection shield: prevents touchstart/selectstart/contextmenu and palm-rejected pointerdown default, and cleans up on destroy', () => {
  const prevWindow = globalThis.window;
  let selectionCleared = 0;
  globalThis.window = {
    devicePixelRatio: 2,
    getSelection: () => ({
      removeAllRanges: () => {
        selectionCleared += 1;
      },
    }),
  };
  try {
    const { canvas, listeners, listenerOptions } = createMockCanvasEnv();
    const pad = new KanjiCanvasPad(canvas, { pencilOnly: true });

    assert.equal(
      listenerOptions.get('touchstart')?.passive,
      false,
      'touchstart must register with { passive: false } so preventDefault() is honored on iPadOS Safari'
    );

    for (const evtName of ['touchstart', 'selectstart', 'contextmenu']) {
      assert.ok(listeners.has(evtName), `Expected ${evtName} listener on canvas`);
      let prevented = false;
      listeners.get(evtName)({ preventDefault: () => { prevented = true; } });
      assert.equal(prevented, true, `Expected ${evtName} to call preventDefault()`);
    }

    let palmPrevented = false;
    listeners.get('pointerdown')({
      ...createPointerEvent({ pointerId: 31, pointerType: 'touch', clientX: 60, clientY: 60 }),
      preventDefault: () => { palmPrevented = true; },
    });
    assert.equal(palmPrevented, true, 'Palm-rejected touch pointerdown must still preventDefault to block iPadOS selection/scroll');
    assert.equal(pad.getStrokeCount(), 0);

    listeners.get('pointerdown')(createPointerEvent({ pointerId: 32, pointerType: 'pen', clientX: 60, clientY: 60 }));
    assert.equal(selectionCleared, 1);

    pad.destroy();
    for (const evtName of ['touchstart', 'selectstart', 'contextmenu']) {
      assert.equal(listeners.has(evtName), false, `Expected ${evtName} listener removed on destroy()`);
    }
  } finally {
    globalThis.window = prevWindow;
  }
});
