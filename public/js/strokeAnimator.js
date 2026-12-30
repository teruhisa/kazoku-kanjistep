/**
 * Single-responsibility client module: Stroke-by-Stroke Kanji Order Animator.
 *
 * Renders an interactive 4x4 dotted square SVG stage driven by authentic KanjiVG
 * stroke paths. Used whenever the learner gives up in Writing Mode (or inspects
 * stroke order after completing a character).
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

export class KanjiStrokeAnimator {
  constructor(
    container,
    strokeData,
    {
      accentColor = '#C94A38',
      gridColor = '#3A7D7C',
      autoPlay = true,
      initialStep = null,
      onManualInteract = null,
    } = {}
  ) {
    this.container = container;
    this.strokeData = strokeData;
    this.accentColor = accentColor;
    this.gridColor = gridColor;
    this.strokes = strokeData?.strokes || [];
    this.currentStep = 0; // 0..strokes.length
    this.playing = false;
    this.slowMode = false;
    this.cardEl = null;
    this.prevBtn = null;
    this.nextBtn = null;
    this.onManualInteract = typeof onManualInteract === 'function' ? onManualInteract : null;
    this._timerId = null;
    this._onComplete = null;

    this._renderShell();
    if (autoPlay && this.strokes.length > 0) {
      this.play();
    } else if (typeof initialStep === 'number' && Number.isFinite(initialStep)) {
      this.setStep(initialStep, false);
    } else {
      this.setStep(0, false);
    }
  }

  _renderShell() {
    this.container.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'stroke-demo-card';
    card.dataset.testid = `stroke-animator-${this.strokeData?.char || 'unknown'}`;
    this.cardEl = card;

    const header = document.createElement('div');
    header.className = 'stroke-demo-header';
    header.innerHTML = `
      <span class="stroke-demo-char">${escapeHtml(this.strokeData?.char || '?')}</span>
      <span class="stroke-demo-meta">
        <strong data-role="step-label">0 / ${this.strokes.length}</strong> かく
      </span>
    `;
    this.stepLabelEl = header.querySelector('[data-role="step-label"]');

    const svg = svgEl('svg', {
      viewBox: '0 0 109 109',
      class: 'stroke-demo-svg',
      role: 'img',
      'aria-label': `「${this.strokeData?.char || 'かんじ'}」のかきじゅん`,
    });

    // 4x4 dotted square reference grid matching the writing pad
    for (let i = 1; i <= 3; i += 1) {
      const pos = (109 * i) / 4;
      const isCenter = i === 2;
      const attrs = {
        stroke: this.gridColor,
        'stroke-opacity': isCenter ? '0.42' : '0.24',
        'stroke-width': isCenter ? '0.9' : '0.65',
        'stroke-dasharray': isCenter ? '2.4 2.4' : '1.4 3.0',
      };
      svg.appendChild(svgEl('line', { x1: pos, y1: 0, x2: pos, y2: 109, ...attrs }));
      svg.appendChild(svgEl('line', { x1: 0, y1: pos, x2: 109, y2: pos, ...attrs }));
    }

    // Faint complete kanji silhouette underlay
    const bgGroup = svgEl('g', {
      fill: 'none',
      stroke: '#CBD5E1',
      'stroke-width': '4.4',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
    for (const s of this.strokes) {
      bgGroup.appendChild(svgEl('path', { d: s.d }));
    }
    svg.appendChild(bgGroup);

    // Animated foreground strokes
    this.pathEls = [];
    const fgGroup = svgEl('g', {
      fill: 'none',
      'stroke-width': '5.2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
    for (const s of this.strokes) {
      const p = svgEl('path', {
        d: s.d,
        stroke: '#1E2430',
        class: 'stroke-demo-path',
        'data-stroke-index': s.index,
      });
      fgGroup.appendChild(p);
      this.pathEls.push(p);
    }
    svg.appendChild(fgGroup);

    // Numbered start badges
    this.badgeEls = [];
    const badgeGroup = svgEl('g', { class: 'stroke-demo-badges' });
    for (const s of this.strokes) {
      const g = svgEl('g', { class: 'stroke-badge', opacity: '0' });
      g.appendChild(
        svgEl('circle', {
          cx: s.startX,
          cy: s.startY,
          r: '4.6',
          fill: this.accentColor,
        })
      );
      const t = svgEl('text', {
        x: s.startX,
        y: s.startY + 1.6,
        'text-anchor': 'middle',
        'font-size': '5.2',
        'font-weight': '700',
        fill: '#FFFFFF',
      });
      t.textContent = String(s.index);
      g.appendChild(t);
      badgeGroup.appendChild(g);
      this.badgeEls.push(g);
    }
    svg.appendChild(badgeGroup);

    // Measure SVG path lengths once inserted
    const controls = document.createElement('div');
    controls.className = 'stroke-demo-controls';
    controls.innerHTML = `
      <button type="button" class="mini-btn" data-action="prev" title="まえの かく" aria-label="まえの かく">◀</button>
      <button type="button" class="mini-btn" data-action="next" title="つぎの かく" aria-label="つぎの かく">▶</button>
      <button type="button" class="mini-btn" data-action="replay" title="かきじゅんを もう1かい みる">↻ もう1かい</button>
      <button type="button" class="mini-btn" data-action="speed" title="はやさを かえる" aria-pressed="false">1× ふつう</button>
    `;

    this.prevBtn = controls.querySelector('[data-action="prev"]');
    this.nextBtn = controls.querySelector('[data-action="next"]');

    controls.querySelector('[data-action="replay"]').addEventListener('click', () => {
      if (this.onManualInteract) this.onManualInteract(this);
      this.play();
    });
    this.prevBtn.addEventListener('click', () => {
      if (this.onManualInteract) this.onManualInteract(this);
      this.stop();
      this.setStep(Math.max(0, this.currentStep - 1));
    });
    this.nextBtn.addEventListener('click', () => {
      if (this.onManualInteract) this.onManualInteract(this);
      this.stop();
      this.setStep(Math.min(this.strokes.length, this.currentStep + 1));
    });
    const speedBtn = controls.querySelector('[data-action="speed"]');
    speedBtn.setAttribute('aria-pressed', this.slowMode ? 'true' : 'false');
    speedBtn.addEventListener('click', () => {
      this.slowMode = !this.slowMode;
      speedBtn.textContent = this.slowMode ? '0.5× ゆっくり' : '1× ふつう';
      speedBtn.setAttribute('aria-pressed', this.slowMode ? 'true' : 'false');
    });

    card.appendChild(header);
    card.appendChild(svg);
    card.appendChild(controls);
    this.container.appendChild(card);

    this.pathLengths = this.pathEls.map((p) => {
      try {
        return Math.max(10, p.getTotalLength());
      } catch {
        return 140;
      }
    });
  }

  setActiveHighlight(isActive) {
    if (this.cardEl) {
      this.cardEl.classList.toggle('is-playing', Boolean(isActive));
    }
  }

  resetToStart() {
    this.stop();
    this.setStep(0, false);
  }

  stop() {
    this.playing = false;
    this._onComplete = null;
    if (this._timerId) {
      clearTimeout(this._timerId);
      this._timerId = null;
    }
    this.setActiveHighlight(false);
  }

  _syncNavButtons() {
    const atStart = this.currentStep <= 0;
    const atEnd = this.currentStep >= this.strokes.length;

    if (this.prevBtn) {
      this.prevBtn.disabled = atStart;
      this.prevBtn.setAttribute('aria-disabled', atStart ? 'true' : 'false');
    }
    if (this.nextBtn) {
      this.nextBtn.disabled = atEnd;
      this.nextBtn.setAttribute('aria-disabled', atEnd ? 'true' : 'false');
    }
  }

  setStep(stepCount, animateLast = false) {
    const clamped = Math.max(0, Math.min(this.strokes.length, stepCount));
    this.currentStep = clamped;
    const durationMs = this.slowMode ? 900 : 480;

    for (let i = 0; i < this.pathEls.length; i += 1) {
      const p = this.pathEls[i];
      const len = this.pathLengths[i];
      const badge = this.badgeEls[i];
      const isActive = i === clamped - 1;
      const isDone = i < clamped;

      p.style.transition = 'none';
      p.setAttribute('stroke-dasharray', `${len}`);
      if (!isDone) {
        p.setAttribute('stroke-dashoffset', `${len}`);
        p.setAttribute('stroke', '#1E2430');
        badge.setAttribute('opacity', '0');
      } else if (isActive && animateLast) {
        p.setAttribute('stroke', this.accentColor);
        p.setAttribute('stroke-dashoffset', `${len}`);
        badge.setAttribute('opacity', '1');
        // Force reflow so CSS transition draws the stroke smoothly from start to end
        void p.getBoundingClientRect();
        p.style.transition = `stroke-dashoffset ${durationMs}ms cubic-bezier(0.22, 0.61, 0.36, 1)`;
        p.setAttribute('stroke-dashoffset', '0');
      } else {
        p.setAttribute('stroke', isActive ? this.accentColor : '#1E2430');
        p.setAttribute('stroke-dashoffset', '0');
        badge.setAttribute('opacity', isActive ? '1' : '0.45');
      }
    }

    if (this.stepLabelEl) {
      this.stepLabelEl.textContent = `${clamped} / ${this.strokes.length}`;
    }

    this._syncNavButtons();
  }

  play({ onComplete = null } = {}) {
    this.stop();
    if (this.strokes.length === 0) {
      this._syncNavButtons();
      if (typeof onComplete === 'function') onComplete();
      return;
    }
    this.playing = true;
    this._onComplete = typeof onComplete === 'function' ? onComplete : null;
    this.setActiveHighlight(true);
    this.setStep(0, false);

    const advance = (nextStep) => {
      if (!this.playing) return;
      this.setStep(nextStep, true);
      if (nextStep < this.strokes.length) {
        const stepMs = this.slowMode ? 1050 : 620;
        this._timerId = setTimeout(() => advance(nextStep + 1), stepMs);
      } else {
        const finishMs = this.slowMode ? 900 : 480;
        this._timerId = setTimeout(() => {
          if (!this.playing) return;
          this.playing = false;
          this._timerId = null;
          this.setActiveHighlight(false);
          const cb = this._onComplete;
          this._onComplete = null;
          if (cb) cb();
        }, finishMs);
      }
    };
    this._timerId = setTimeout(() => advance(1), 80);
  }

  destroy() {
    this.stop();
  }
}
