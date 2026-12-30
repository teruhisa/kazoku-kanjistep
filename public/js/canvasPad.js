/**
 * Single-responsibility client module: Free-Form 4x4 Dotted Square Kanji Writing Pad.
 *
 * Features:
 *  - Square aspect ratio with crisp Retina HiDPI backing canvas
 *  - 4x4 sub-grid rendered using light dotted lines (3 vertical + 3 horizontal dotted guides)
 *  - Full Pointer Events (`pointerdown/move/up/cancel`) with `touch-action: none`
 *  - Apple Pencil pressure sensitivity (`e.pressure`) & optional Pencil-only palm rejection
 *  - Smooth quadratic midpoint curve interpolation
 *  - Optional faint KanjiVG teacher overlay painted behind learner strokes when grading or after Give Up
 *  - Captures normalized [0..100] x [0..100] stroke polylines for evaluation
 */

const DEFAULT_CSS_SIZE = 220;
const MIN_CSS_SIZE = 120;
const DEFAULT_PRESSURE = 0.52;
const MAX_COORD_ABS = 1000;

function isValidStrokePoint(pt) {
  return (
    Boolean(pt) &&
    typeof pt === 'object' &&
    typeof pt.x === 'number' &&
    typeof pt.y === 'number' &&
    Number.isFinite(pt.x) &&
    Number.isFinite(pt.y) &&
    Math.abs(pt.x) <= MAX_COORD_ABS &&
    Math.abs(pt.y) <= MAX_COORD_ABS
  );
}

function isGradableStroke(stroke) {
  if (!Array.isArray(stroke) || stroke.length < 2) return false;
  let validCount = 0;
  for (let i = 0; i < stroke.length; i += 1) {
    if (isValidStrokePoint(stroke[i])) {
      validCount += 1;
      if (validCount >= 2) return true;
    }
  }
  return false;
}

function sanitizeStrokeForPad(stroke) {
  if (!Array.isArray(stroke) || stroke.length < 2) return null;
  const clean = [];
  for (let i = 0; i < stroke.length; i += 1) {
    const pt = stroke[i];
    if (!isValidStrokePoint(pt)) continue;
    const pressure =
      typeof pt.p === 'number' && Number.isFinite(pt.p) && pt.p > 0 ? pt.p : DEFAULT_PRESSURE;
    clean.push({
      x: Math.max(0, Math.min(100, pt.x)),
      y: Math.max(0, Math.min(100, pt.y)),
      p: pressure,
    });
  }
  return clean.length >= 2 ? clean : null;
}

function sanitizeStrokeListForPad(strokes) {
  if (!Array.isArray(strokes)) return [];
  const clean = [];
  for (let i = 0; i < strokes.length; i += 1) {
    const valid = sanitizeStrokeForPad(strokes[i]);
    if (valid) clean.push(valid);
  }
  return clean;
}

export class KanjiCanvasPad {
  constructor(
    canvas,
    {
      onChange = null,
      onTouchRejected = null,
      pencilOnly = false,
      gridColor = '#3A7D7C',
      inkColor = '#1E2430',
      teacherColor = '#C94A38',
      teacherAlpha = 0.28,
    } = {}
  ) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onChange = onChange;
    this.onTouchRejected = typeof onTouchRejected === 'function' ? onTouchRejected : null;
    this.pencilOnly = Boolean(pencilOnly);
    this.gridColor = gridColor;
    this.inkColor = inkColor;
    this.teacherColor = teacherColor;
    this.teacherAlpha = typeof teacherAlpha === 'number' ? teacherAlpha : 0.28;

    this.strokes = []; // Array<Array<{x, y, p}>> in [0..100] coords
    this.activeStroke = null;
    this.activePointerId = null;
    this.activePointerType = null;
    this.ghostStrokePaths = null; // optional KanjiVG stroke objects [{ d }]
    this.lastPointerType = null;

    this._handlePointerDown = this._handlePointerDown.bind(this);
    this._handlePointerMove = this._handlePointerMove.bind(this);
    this._handlePointerUp = this._handlePointerUp.bind(this);
    this._handlePointerCancel = this._handlePointerCancel.bind(this);
    this._handleViewportResize = this._handleViewportResize.bind(this);
    this._handlePreventSelection = (e) => {
      e.preventDefault();
    };

    this.canvas.style.touchAction = 'none';
    this.canvas.addEventListener('pointerdown', this._handlePointerDown);
    this.canvas.addEventListener('pointermove', this._handlePointerMove);
    this.canvas.addEventListener('pointerup', this._handlePointerUp);
    this.canvas.addEventListener('pointercancel', this._handlePointerCancel);
    this.canvas.addEventListener('touchstart', this._handlePreventSelection, { passive: false });
    this.canvas.addEventListener('selectstart', this._handlePreventSelection);
    this.canvas.addEventListener('contextmenu', this._handlePreventSelection);

    this._lastObservedWidth = null;
    this._lastObservedDpr = null;
    this._resizeObserver = null;
    this._windowResizeTarget = null;
    this.resize();

    if (typeof ResizeObserver !== 'undefined') {
      this._resizeObserver = new ResizeObserver(this._handleViewportResize);
      this._resizeObserver.observe(this.canvas);
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', this._handleViewportResize);
      window.addEventListener('orientationchange', this._handleViewportResize);
      this._windowResizeTarget = window;
    }
  }

  setOptions({ pencilOnly, gridColor, inkColor, teacherColor, teacherAlpha } = {}) {
    if (typeof pencilOnly === 'boolean') this.pencilOnly = pencilOnly;
    if (gridColor) this.gridColor = gridColor;
    if (inkColor) this.inkColor = inkColor;
    if (teacherColor) this.teacherColor = teacherColor;
    if (typeof teacherAlpha === 'number') this.teacherAlpha = teacherAlpha;
    this.redraw();
  }

  setGhostStrokes(strokeObjects) {
    this.ghostStrokePaths = Array.isArray(strokeObjects) && strokeObjects.length > 0 ? strokeObjects : null;
    this.redraw();
  }

  hasGhostStrokes() {
    return Array.isArray(this.ghostStrokePaths) && this.ghostStrokePaths.length > 0;
  }

  _getDevicePixelRatio() {
    const rawDpr =
      typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
        ? window.devicePixelRatio
        : 1;
    return Math.min(rawDpr, 3);
  }

  _handleViewportResize() {
    const nextWidth = Math.round(this.canvas.getBoundingClientRect().width || 0);
    if (nextWidth <= 0) return;
    const nextDpr = this._getDevicePixelRatio();
    if (nextWidth !== this._lastObservedWidth || nextDpr !== this._lastObservedDpr) {
      this.resize();
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const measuredWidth = Math.round(rect.width || 0);
    const cssSize = Math.max(MIN_CSS_SIZE, measuredWidth || DEFAULT_CSS_SIZE);
    const dpr = this._getDevicePixelRatio();
    const targetWidth = Math.round(cssSize * dpr);
    const targetHeight = Math.round(cssSize * dpr);

    this._lastObservedWidth = measuredWidth;
    this._lastObservedDpr = dpr;

    if (
      this.cssSize === cssSize &&
      this.dpr === dpr &&
      this.canvas.width === targetWidth &&
      this.canvas.height === targetHeight
    ) {
      return;
    }

    this.cssSize = cssSize;
    this.dpr = dpr;
    this.canvas.width = targetWidth;
    this.canvas.height = targetHeight;
    this.redraw();
  }

  _getNormalizedPoint(e) {
    const rect = this.canvas.getBoundingClientRect();
    const width = rect.width || this.cssSize || DEFAULT_CSS_SIZE;
    const height = rect.height || this.cssSize || DEFAULT_CSS_SIZE;
    const x = Math.max(0, Math.min(100, ((e.clientX - rect.left) / width) * 100));
    const y = Math.max(0, Math.min(100, ((e.clientY - rect.top) / height) * 100));
    const pressure = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.52;
    return { x, y, p: pressure };
  }

  _releasePointerCaptureSafe(pointerId) {
    if (pointerId === null || typeof this.canvas.releasePointerCapture !== 'function') return;
    try {
      this.canvas.releasePointerCapture(pointerId);
    } catch {
      // Ignore synthetic pointer events or uncaptured pointers
    }
  }

  _discardActiveStroke() {
    let removedGradable = false;
    if (this.activeStroke) {
      removedGradable = isGradableStroke(this.activeStroke);
      const idx = this.strokes.lastIndexOf(this.activeStroke);
      if (idx !== -1) {
        this.strokes.splice(idx, 1);
      }
    }
    this._releasePointerCaptureSafe(this.activePointerId);
    this.activeStroke = null;
    this.activePointerId = null;
    this.activePointerType = null;
    return removedGradable;
  }

  _handlePointerDown(e) {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (this.pencilOnly && e.pointerType === 'touch') {
      // Palm rejection: prevent iPadOS Safari selection/callout/scroll while ignoring touch strokes
      e.preventDefault();
      if (this.onTouchRejected) {
        this.onTouchRejected();
      }
      return;
    }
    let discardedGradableStroke = false;
    if (this.activePointerId !== null) {
      if (this.activePointerType === 'touch' && e.pointerType === 'pen') {
        // Apple Pencil arriving right after a resting palm touch: cancel touch stroke and promote pen
        discardedGradableStroke = this._discardActiveStroke();
      } else {
        // Ignore secondary touches/pointers so the primary active stroke finishes uninterrupted
        return;
      }
    }
    e.preventDefault();
    try {
      window.getSelection?.()?.removeAllRanges?.();
    } catch {
      // ignore non-DOM environments
    }
    this.lastPointerType = e.pointerType;
    this.activePointerId = e.pointerId;
    this.activePointerType = e.pointerType;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events in headless tests
    }
    const pt = this._getNormalizedPoint(e);
    this.activeStroke = [pt];
    this.strokes.push(this.activeStroke);
    this.redraw();
    if (discardedGradableStroke) {
      this._emitChange();
    }
  }

  _handlePointerMove(e) {
    if (this.activePointerId !== e.pointerId || !this.activeStroke) return;
    e.preventDefault();
    const pt = this._getNormalizedPoint(e);
    const prev = this.activeStroke[this.activeStroke.length - 1];
    if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.45) return;
    this.activeStroke.push(pt);
    this.redraw();
    if (this.activeStroke.length === 2) {
      this._emitChange();
    }
  }

  _handlePointerUp(e) {
    if (this.activePointerId !== e.pointerId) return;
    e.preventDefault();
    if (this.activeStroke && this.activeStroke.length === 1) {
      // Ensure tiny taps/dots still register a short 2-point segment
      const p0 = this.activeStroke[0];
      const offsetX = p0.x <= 99.4 ? p0.x + 0.6 : p0.x - 0.6;
      const offsetY = p0.y <= 99.4 ? p0.y + 0.6 : p0.y - 0.6;
      this.activeStroke.push({ x: offsetX, y: offsetY, p: p0.p });
    }
    this._releasePointerCaptureSafe(this.activePointerId);
    this.activeStroke = null;
    this.activePointerId = null;
    this.activePointerType = null;
    this.redraw();
    this._emitChange();
  }

  _handlePointerCancel(e) {
    if (this.activePointerId !== e.pointerId) return;
    e.preventDefault();
    this._discardActiveStroke();
    this.redraw();
    this._emitChange();
  }

  undo() {
    if (this.activeStroke !== null || this.activePointerId !== null) {
      this._discardActiveStroke();
      this.redraw();
      this._emitChange();
      return;
    }
    if (this.strokes.length === 0) return;
    this.strokes.pop();
    this.redraw();
    this._emitChange();
  }

  clear() {
    this._releasePointerCaptureSafe(this.activePointerId);
    this.strokes = [];
    this.activeStroke = null;
    this.activePointerId = null;
    this.activePointerType = null;
    this.redraw();
    this._emitChange();
  }

  getNormalizedStrokes() {
    const out = [];
    for (let i = 0; i < this.strokes.length; i += 1) {
      const stroke = this.strokes[i];
      if (!Array.isArray(stroke) || stroke.length < 2) continue;
      const pts = [];
      for (let j = 0; j < stroke.length; j += 1) {
        const pt = stroke[j];
        if (!isValidStrokePoint(pt)) continue;
        pts.push({
          x: Math.round(pt.x * 100) / 100,
          y: Math.round(pt.y * 100) / 100,
        });
      }
      if (pts.length >= 2) {
        out.push(pts);
      }
    }
    return out;
  }

  getStrokesSnapshot() {
    return sanitizeStrokeListForPad(this.strokes);
  }

  restoreStrokes(strokes) {
    this._releasePointerCaptureSafe(this.activePointerId);
    this.activeStroke = null;
    this.activePointerId = null;
    this.activePointerType = null;
    this.strokes = sanitizeStrokeListForPad(strokes);
    this.redraw();
    return this.getStrokeCount();
  }

  getStrokeCount() {
    let count = 0;
    for (let i = 0; i < this.strokes.length; i += 1) {
      if (isGradableStroke(this.strokes[i])) {
        count += 1;
      }
    }
    return count;
  }

  _emitChange() {
    if (typeof this.onChange === 'function') {
      this.onChange({
        strokeCount: this.getStrokeCount(),
        lastPointerType: this.lastPointerType,
      });
    }
  }

  _draw4x4DottedGrid(ctx, size) {
    ctx.save();
    // Subtle paper interior
    ctx.clearRect(0, 0, size, size);

    // 4x4 subdivisions: lines at 1/4, 2/4, 3/4 vertically and horizontally
    for (let i = 1; i <= 3; i += 1) {
      const pos = (size * i) / 4;
      const isCenter = i === 2;

      ctx.beginPath();
      ctx.strokeStyle = this.gridColor;
      ctx.globalAlpha = isCenter ? 0.42 : 0.24;
      ctx.lineWidth = isCenter ? 1.35 : 1.0;
      ctx.setLineDash(isCenter ? [4, 4] : [2, 5]);

      // Vertical dotted line
      ctx.moveTo(pos, 0);
      ctx.lineTo(pos, size);
      // Horizontal dotted line
      ctx.moveTo(0, pos);
      ctx.lineTo(size, pos);
      ctx.stroke();
    }

    ctx.setLineDash([]);
    ctx.restore();
  }

  _drawGhostKanji(ctx, size) {
    if (!this.hasGhostStrokes() || typeof Path2D === 'undefined') return;
    ctx.save();
    const scale = size / 109;
    ctx.scale(scale, scale);
    ctx.strokeStyle = this.teacherColor;
    ctx.globalAlpha = this.teacherAlpha;
    ctx.lineWidth = 4.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const combined = new Path2D();
    if (typeof combined.addPath === 'function') {
      let addedAny = false;
      for (const s of this.ghostStrokePaths) {
        try {
          combined.addPath(new Path2D(s.d));
          addedAny = true;
        } catch {
          // ignore invalid SVG path
        }
      }
      if (addedAny) {
        ctx.stroke(combined);
      }
    } else {
      for (const s of this.ghostStrokePaths) {
        try {
          ctx.stroke(new Path2D(s.d));
        } catch {
          // ignore invalid SVG path
        }
      }
    }
    ctx.restore();
  }

  _drawUserStrokes(ctx, size) {
    ctx.save();
    ctx.strokeStyle = this.inkColor;
    ctx.fillStyle = this.inkColor;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const baseWidth = Math.max(4.5, size * 0.032);

    for (const stroke of this.strokes) {
      if (stroke.length === 0) continue;
      if (stroke.length === 1) {
        const p = stroke[0];
        ctx.beginPath();
        ctx.arc((p.x / 100) * size, (p.y / 100) * size, baseWidth * 0.5, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }

      for (let i = 1; i < stroke.length; i += 1) {
        const pPrev = stroke[i - 1];
        const pCurr = stroke[i];
        const pNext = stroke[i + 1] || pCurr;
        const x0 = (pPrev.x / 100) * size;
        const y0 = (pPrev.y / 100) * size;
        const x1 = (pCurr.x / 100) * size;
        const y1 = (pCurr.y / 100) * size;
        const midX = (x1 + (pNext.x / 100) * size) / 2;
        const midY = (y1 + (pNext.y / 100) * size) / 2;

        const pressure = (pPrev.p + pCurr.p) / 2;
        ctx.lineWidth = baseWidth * (0.65 + pressure * 0.85);
        ctx.beginPath();
        ctx.moveTo(i === 1 ? x0 : (x0 + x1) / 2, i === 1 ? y0 : (y0 + y1) / 2);
        ctx.quadraticCurveTo(x1, y1, i === stroke.length - 1 ? x1 : midX, i === stroke.length - 1 ? y1 : midY);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  redraw() {
    const size = this.cssSize || DEFAULT_CSS_SIZE;
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr || 1, 0, 0, this.dpr || 1, 0, 0);
    this._draw4x4DottedGrid(ctx, size);
    this._drawGhostKanji(ctx, size);
    this._drawUserStrokes(ctx, size);
    ctx.restore();
  }

  destroy() {
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }
    if (this._windowResizeTarget && typeof this._windowResizeTarget.removeEventListener === 'function') {
      this._windowResizeTarget.removeEventListener('resize', this._handleViewportResize);
      this._windowResizeTarget.removeEventListener('orientationchange', this._handleViewportResize);
      this._windowResizeTarget = null;
    }
    if (this.activeStroke && !isGradableStroke(this.activeStroke)) {
      const idx = this.strokes.lastIndexOf(this.activeStroke);
      if (idx !== -1) {
        this.strokes.splice(idx, 1);
      }
    }
    this._releasePointerCaptureSafe(this.activePointerId);
    this.activeStroke = null;
    this.activePointerId = null;
    this.activePointerType = null;
    this.canvas.removeEventListener('pointerdown', this._handlePointerDown);
    this.canvas.removeEventListener('pointermove', this._handlePointerMove);
    this.canvas.removeEventListener('pointerup', this._handlePointerUp);
    this.canvas.removeEventListener('pointercancel', this._handlePointerCancel);
    this.canvas.removeEventListener('touchstart', this._handlePreventSelection);
    this.canvas.removeEventListener('selectstart', this._handlePreventSelection);
    this.canvas.removeEventListener('contextmenu', this._handlePreventSelection);
  }
}
