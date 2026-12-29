import test from 'node:test';
import assert from 'node:assert/strict';
import { KanjiCanvasPad } from '../../public/js/canvasPad.js';

function createMockCanvasEnv() {
  const drawOps = [];
  const listeners = new Map();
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

  const canvas = {
    width: 0,
    height: 0,
    style: {},
    getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 240, height: 240 }),
    addEventListener: (type, fn) => listeners.set(type, fn),
    removeEventListener: (type) => listeners.delete(type),
    setPointerCapture: () => {},
  };

  return { canvas, ctx, drawOps, listeners };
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
