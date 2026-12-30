/**
 * In-App Region-Selection Feedback & Autonomous Publish Overlay.
 *
 * Mounts inside a dedicated sibling root (`#feedback-root`) so selecting UI
 * regions, composing feature requests, and monitoring live Subagent -> EGM ->
 * Test -> Publish progress NEVER tears down `#app` canvases or typing drafts.
 */

const ACTIVE_STATUSES = new Set(['queued', 'dispatching', 'implementing', 'egm_review', 'verifying']);
const CANCELLABLE_ACTIVE_STATUSES = new Set(['dispatching', 'implementing', 'egm_review', 'verifying']);
const POLL_INTERVAL_MS = 2500;
const BUILD_BUMP_MAX_WAIT_MS = 45_000;
const DRAG_THRESHOLD_PX = 10;

export const FEEDBACK_STAGE_META = Object.freeze({
  queued: { label: 'Queued', step: 0, tone: 'neutral' },
  dispatching: { label: 'Launching Worker', step: 1, tone: 'active' },
  implementing: { label: 'Subagent Coding', step: 1, tone: 'active' },
  egm_review: { label: 'EGM Review', step: 2, tone: 'active' },
  verifying: { label: 'Running Tests', step: 3, tone: 'active' },
  published: { label: 'Published', step: 4, tone: 'success' },
  failed: { label: 'Failed', step: -1, tone: 'error' },
});

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeDragRect(start, end) {
  const x1 = Number(start?.x) || 0;
  const y1 = Number(start?.y) || 0;
  const x2 = Number(end?.x) || 0;
  const y2 = Number(end?.y) || 0;
  const left = Math.min(x1, x2);
  const top = Math.min(y1, y2);
  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.max(1, Math.round(Math.abs(x2 - x1))),
    height: Math.max(1, Math.round(Math.abs(y2 - y1))),
  };
}

export function buildCssSelector(el) {
  if (!el || typeof el.tagName !== 'string') return '';
  const testId = el.getAttribute?.('data-testid');
  if (testId) return `[data-testid="${testId}"]`;
  if (el.id) return `#${el.id}`;
  const tag = el.tagName.toLowerCase();
  const classes =
    typeof el.className === 'string'
      ? el.className
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 2)
      : [];
  if (classes.length > 0) {
    return `${tag}.${classes.join('.')}`;
  }
  return tag;
}

export function describeDomElement(el) {
  if (!el || typeof el.tagName !== 'string') return null;
  const rawRect = el.getBoundingClientRect?.();
  if (!rawRect || rawRect.width <= 0 || rawRect.height <= 0) return null;
  const tag = el.tagName.toLowerCase();
  const testId = el.getAttribute?.('data-testid') || null;
  const id = el.id || null;
  const className =
    typeof el.className === 'string' ? el.className.trim().slice(0, 160) || null : null;
  const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140) || null;
  return {
    tag,
    testId,
    id,
    className,
    selector: buildCssSelector(el),
    text,
    rect: {
      x: Math.round(rawRect.left),
      y: Math.round(rawRect.top),
      width: Math.round(rawRect.width),
      height: Math.round(rawRect.height),
    },
  };
}

function rectsIntersect(a, b) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

export function collectElementsInRegion(rect, containerEl, { ignoreRoot = null, maxItems = 8 } = {}) {
  if (!rect || !containerEl || typeof containerEl.querySelectorAll !== 'function') return [];
  const candidates = containerEl.querySelectorAll(
    '[data-testid], button, a, input, textarea, select, canvas, h1, h2, h3, section, header, form'
  );
  const scored = [];
  const seenSelectors = new Set();

  for (const el of candidates) {
    if (ignoreRoot && ignoreRoot.contains(el)) continue;
    const info = describeDomElement(el);
    if (!info || !info.rect) continue;
    if (!rectsIntersect(rect, info.rect)) continue;
    const dedupeKey = info.testId
      ? `tid:${info.testId}`
      : `${info.selector}:${info.rect.x},${info.rect.y}`;
    if (seenSelectors.has(dedupeKey)) continue;
    seenSelectors.add(dedupeKey);
    const priority = info.testId ? 0 : ['button', 'input', 'canvas', 'a'].includes(info.tag) ? 1 : 2;
    const area = info.rect.width * info.rect.height;
    scored.push({ info, priority, area });
  }

  scored.sort((a, b) => a.priority - b.priority || a.area - b.area);
  return scored.slice(0, maxItems).map((s) => s.info);
}

export function formatRegionSummary(region) {
  if (!region) return 'Selected region';
  const dims = `${Math.round(region.width)}×${Math.round(region.height)}px`;
  if (region.label) return `${region.label} (${dims})`;
  if (region.selector) return `${region.selector} (${dims})`;
  const count = Array.isArray(region.elements) ? region.elements.length : 0;
  if (count > 0) {
    return `Region · ${count} element${count === 1 ? '' : 's'} (${dims})`;
  }
  return `Region (${dims})`;
}

function getFocusableElements(container) {
  if (!container) return [];
  const nodes = container.querySelectorAll(
    'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
  );
  return [...nodes].filter((el) => {
    if (el.hidden || el.closest('[hidden], [inert]')) return false;
    const style = window.getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden' && el.getClientRects().length > 0;
  });
}

function renderPipelineStepper(status) {
  const meta = FEEDBACK_STAGE_META[status] || FEEDBACK_STAGE_META.queued;
  const steps = [
    { key: 1, label: 'Subagent' },
    { key: 2, label: 'EGM Review' },
    { key: 3, label: 'Tests' },
    { key: 4, label: 'Published' },
  ];
  return `
    <div class="fb-stepper" aria-label="Pipeline progress">
      ${steps
        .map((st) => {
          let cls = 'fb-step';
          if (status === 'failed') {
            cls += ' is-failed';
          } else if (meta.step > st.key || status === 'published') {
            cls += ' is-done';
          } else if (meta.step === st.key) {
            cls += ' is-active';
          }
          return `<span class="${cls}">${escapeHtml(st.label)}</span>`;
        })
        .join('')}
    </div>`;
}

export function createFeedbackOverlay({
  mountEl,
  appRootEl,
  getAppContext,
  onBadgeChange = null,
  onOpenChange = null,
  apiBase = '',
}) {
  let mode = 'idle'; // 'idle' | 'selecting' | 'composing' | 'queue'
  let items = [];
  let dispatcherConfigured = true;
  let csrfToken = '';
  let initialBuildId = null;
  let latestBuildId = null;
  let publishedToastItem = null;
  let publishedObservedAt = 0;
  let toastDismissedId = null;
  let seenPublishedIds = new Set();
  let initializedItems = false;

  let selectedRegion = null;
  let hoveredElement = null;
  let dragStart = null;
  let dragCurrent = null;
  let composerTitle = '';
  let composerDescription = '';
  let composerError = '';
  let submitting = false;
  let queueError = '';

  let pollTimer = null;
  let activePointerId = null;
  let refreshSeq = 0;
  let lastQueueSignature = '';
  let lastToastSignature = '';
  let lastEmittedOpen = false;

  function isReloadReady() {
    if (!publishedToastItem) return false;
    if (initialBuildId && latestBuildId && latestBuildId !== initialBuildId) return true;
    // Allow fallback reload after brief grace window (e.g. non-supervised server or instant reload)
    return publishedObservedAt > 0 && Date.now() - publishedObservedAt >= 3000;
  }

  function isAwaitingBuildBump() {
    if (!publishedToastItem || publishedToastItem.id === toastDismissedId) return false;
    if (!initialBuildId || !latestBuildId || latestBuildId !== initialBuildId) return false;
    if (!publishedObservedAt) return false;
    return Date.now() - publishedObservedAt < BUILD_BUMP_MAX_WAIT_MS;
  }

  function computeQueueSignature() {
    return JSON.stringify({
      dispatcherConfigured,
      queueError,
      reloadBanner: publishedToastItem
        ? {
            id: publishedToastItem.id,
            dismissed: publishedToastItem.id === toastDismissedId,
            reloaded: Boolean(initialBuildId && latestBuildId && latestBuildId !== initialBuildId),
            ready: isReloadReady(),
          }
        : null,
      items: items.map((it) => ({
        id: it.id,
        status: it.status,
        updatedAt: it.updatedAt,
        egmVerdict: it.egmVerdict,
        egmSummary: it.egmSummary,
        commitSha: it.commitSha,
        summary: it.summary,
        error: it.error,
        dispatchWarning: it.dispatchWarning,
      })),
    });
  }

  function computeToastSignature() {
    if (!publishedToastItem || publishedToastItem.id === toastDismissedId) return 'none';
    return JSON.stringify({
      id: publishedToastItem.id,
      sha: publishedToastItem.commitSha,
      reloaded: Boolean(initialBuildId && latestBuildId && latestBuildId !== initialBuildId),
      ready: isReloadReady(),
    });
  }

  function emitBadge() {
    const activeCount = items.filter((it) => ACTIVE_STATUSES.has(it.status)).length;
    const hasUpdateReady = Boolean(publishedToastItem && publishedToastItem.id !== toastDismissedId);
    if (typeof onBadgeChange === 'function') {
      onBadgeChange({
        activeCount,
        totalCount: items.length,
        hasUpdateReady,
        isOpen: mode !== 'idle',
      });
    }
  }

  function syncModalIsolation() {
    const isOpen = mode !== 'idle';
    const modalOpen = mode === 'composing' || mode === 'queue';
    document.body.classList.toggle('feedback-modal-open', modalOpen);
    document.body.classList.toggle('feedback-selecting', mode === 'selecting');
    if (appRootEl) {
      if (modalOpen) {
        appRootEl.setAttribute('aria-hidden', 'true');
        appRootEl.inert = true;
      } else {
        appRootEl.removeAttribute('aria-hidden');
        appRootEl.inert = false;
      }
    }
    if (isOpen !== lastEmittedOpen) {
      lastEmittedOpen = isOpen;
      if (typeof onOpenChange === 'function') {
        onOpenChange(isOpen, mode);
      }
    }
  }

  function restoreTriggerFocus() {
    const trigger = document.querySelector('[data-testid="feedback-trigger-btn"]');
    if (trigger && typeof trigger.focus === 'function') {
      trigger.focus();
    }
  }

  function stopPolling() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function schedulePollIfNeeded() {
    stopPolling();
    const hasActive = items.some((it) => ACTIVE_STATUSES.has(it.status));
    if (hasActive || isAwaitingBuildBump()) {
      pollTimer = setTimeout(() => {
        void refresh({ silent: true });
      }, POLL_INTERVAL_MS);
    }
  }

  async function ensureCsrfToken() {
    if (csrfToken) return csrfToken;
    await refresh({ silent: true });
    return csrfToken;
  }

  async function postFeedbackJson(path, body, { retried = false } = {}) {
    const token = await ensureCsrfToken();
    const res = await fetch(`${apiBase}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Feedback-Token': token,
      },
      body: JSON.stringify(body),
    });
    // If supervisor restarted with a new CSRF token, refresh once and retry
    if (res.status === 403 && !retried) {
      csrfToken = '';
      await refresh({ silent: true });
      if (csrfToken) {
        return postFeedbackJson(path, body, { retried: true });
      }
    }
    return res;
  }

  async function refresh({ silent = false } = {}) {
    const seq = ++refreshSeq;
    try {
      const res = await fetch(`${apiBase}/api/feedback`, { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = await res.json();
      if (seq !== refreshSeq) return;
      if (!data || !Array.isArray(data.items)) return;

      if (typeof data.csrfToken === 'string' && data.csrfToken) {
        csrfToken = data.csrfToken;
      }
      if (!initialBuildId && data.buildId) {
        initialBuildId = data.buildId;
      }
      if (data.buildId) {
        latestBuildId = data.buildId;
      }
      dispatcherConfigured = Boolean(data.dispatcherConfigured);

      if (!initializedItems) {
        for (const it of data.items) {
          if (it.status === 'published') seenPublishedIds.add(it.id);
        }
        initializedItems = true;
      } else {
        // data.items is newest-first: pick the newest unseen published item
        let newestUnseen = null;
        for (const it of data.items) {
          if (it.status === 'published' && !seenPublishedIds.has(it.id)) {
            seenPublishedIds.add(it.id);
            if (!newestUnseen) newestUnseen = it;
          }
        }
        if (newestUnseen) {
          publishedToastItem = newestUnseen;
          publishedObservedAt = Date.now();
        }
      }

      if (
        initialBuildId &&
        latestBuildId &&
        latestBuildId !== initialBuildId &&
        !publishedToastItem
      ) {
        const newestPublished = data.items.find((it) => it.status === 'published');
        if (newestPublished) {
          publishedToastItem = newestPublished;
          publishedObservedAt = Date.now();
        }
      }

      items = data.items;
      queueError = '';
      emitBadge();

      if (mode === 'queue') {
        const nextSig = computeQueueSignature();
        if (nextSig !== lastQueueSignature) {
          render({ preserveQueueState: true });
        }
      } else if (mode === 'idle') {
        const nextToastSig = computeToastSignature();
        if (nextToastSig !== lastToastSignature) {
          render();
        }
      }
      schedulePollIfNeeded();
    } catch (err) {
      if (seq !== refreshSeq) return;
      if (!silent && mode === 'queue') {
        queueError = `Could not refresh feedback status: ${err?.message || 'network error'}`;
        render({ preserveQueueState: true });
      }
      schedulePollIfNeeded();
    }
  }

  function findUnderlyingElement(clientX, clientY) {
    if (typeof document.elementsFromPoint !== 'function') return null;
    const stack = document.elementsFromPoint(clientX, clientY);
    for (const el of stack) {
      if (!el || mountEl.contains(el)) continue;
      if (el === document.documentElement || el === document.body) continue;
      return el;
    }
    return null;
  }

  function updateHoverBox(el) {
    const hoverBox = mountEl.querySelector('[data-testid="feedback-hover-box"]');
    if (!hoverBox) return;
    if (!el) {
      hoverBox.hidden = true;
      return;
    }
    const info = describeDomElement(el);
    if (!info || !info.rect) {
      hoverBox.hidden = true;
      return;
    }
    hoverBox.hidden = false;
    hoverBox.style.left = `${info.rect.x}px`;
    hoverBox.style.top = `${info.rect.y}px`;
    hoverBox.style.width = `${info.rect.width}px`;
    hoverBox.style.height = `${info.rect.height}px`;
    const labelEl = hoverBox.querySelector('.fb-hover-label');
    if (labelEl) {
      labelEl.textContent = `${info.testId || info.selector} · ${info.rect.width}×${info.rect.height}`;
    }
  }

  function updateMarqueeBox(rect) {
    const marqueeEl = mountEl.querySelector('[data-testid="feedback-marquee-box"]');
    if (!marqueeEl) return;
    if (!rect) {
      marqueeEl.hidden = true;
      return;
    }
    marqueeEl.hidden = false;
    marqueeEl.style.left = `${rect.x}px`;
    marqueeEl.style.top = `${rect.y}px`;
    marqueeEl.style.width = `${rect.width}px`;
    marqueeEl.style.height = `${rect.height}px`;
  }

  function finalizeRegionSelection(rawRect, selectionMode, primaryElement = null) {
    const elements = collectElementsInRegion(rawRect, appRootEl || document.body, {
      ignoreRoot: mountEl,
      maxItems: 8,
    });
    const primaryInfo = primaryElement ? describeDomElement(primaryElement) : elements[0] || null;
    if (
      primaryInfo &&
      !elements.some((e) => e.selector === primaryInfo.selector && e.testId === primaryInfo.testId)
    ) {
      elements.unshift(primaryInfo);
    }

    const label =
      selectionMode === 'click' && primaryInfo
        ? primaryInfo.testId || primaryInfo.selector
        : elements.length > 0
          ? `${elements.length} element${elements.length === 1 ? '' : 's'} in region`
          : 'Custom region';

    selectedRegion = {
      x: rawRect.x,
      y: rawRect.y,
      width: rawRect.width,
      height: rawRect.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      selectionMode,
      selector: primaryInfo?.selector || null,
      label,
      elements: elements.slice(0, 8),
    };
    composerError = '';
    mode = 'composing';
    render({ focusComposer: true });
  }

  function closeAll({ restoreFocus = true } = {}) {
    mode = 'idle';
    hoveredElement = null;
    dragStart = null;
    dragCurrent = null;
    activePointerId = null;
    composerError = '';
    queueError = '';
    lastQueueSignature = '';
    render();
    if (restoreFocus) {
      restoreTriggerFocus();
    }
  }

  function openPicker() {
    selectedRegion = null;
    hoveredElement = null;
    dragStart = null;
    dragCurrent = null;
    activePointerId = null;
    composerError = '';
    lastQueueSignature = '';
    mode = 'selecting';
    render({ focusPicker: true });
    void refresh({ silent: true });
  }

  function openQueue() {
    mode = 'queue';
    queueError = '';
    lastQueueSignature = '';
    render({ focusDrawer: true });
    void refresh();
  }

  async function submitFeedback() {
    if (submitting || !selectedRegion) return;
    const desc = composerDescription.trim();
    if (!desc) {
      composerError = 'Please describe the improvement or feature you want.';
      render({ focusComposer: true });
      return;
    }

    submitting = true;
    composerError = '';
    render();

    try {
      const ctx = typeof getAppContext === 'function' ? getAppContext() : {};
      const res = await postFeedbackJson('/api/feedback', {
        title: composerTitle.trim(),
        description: desc,
        region: selectedRegion,
        context: {
          ...ctx,
          pathname: window.location.pathname,
        },
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      // Invalidate any stale in-flight refresh() from before submission
      refreshSeq += 1;
      if (typeof data.csrfToken === 'string' && data.csrfToken) {
        csrfToken = data.csrfToken;
      }
      if (!initialBuildId && data.buildId) {
        initialBuildId = data.buildId;
      }
      if (data.buildId) {
        latestBuildId = data.buildId;
      }
      initializedItems = true;
      if (Array.isArray(data.items)) {
        items = data.items;
      } else if (data.item) {
        items = [data.item, ...items.filter((i) => i.id !== data.item.id)];
      }
      dispatcherConfigured = Boolean(data.dispatcherConfigured);
      composerTitle = '';
      composerDescription = '';
      selectedRegion = null;
      submitting = false;
      mode = 'queue';
      lastQueueSignature = '';
      emitBadge();
      render({ focusDrawer: true });
      schedulePollIfNeeded();
    } catch (err) {
      submitting = false;
      composerError = `Could not submit feedback: ${err?.message || 'unexpected error'}`;
      render({ focusComposer: true });
    }
  }

  async function retryItem(id) {
    try {
      const res = await postFeedbackJson(`/api/feedback/${encodeURIComponent(id)}/retry`, {});
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      refreshSeq += 1;
      if (Array.isArray(data.items)) {
        items = data.items;
      }
      queueError = '';
      emitBadge();
      render({ preserveQueueState: true });
      schedulePollIfNeeded();
    } catch (err) {
      queueError = `Could not retry ${id}: ${err?.message || 'network error'}`;
      render({ preserveQueueState: true });
    }
  }

  async function cancelItem(id) {
    try {
      const res = await postFeedbackJson(`/api/feedback/${encodeURIComponent(id)}/cancel`, {
        reason: 'Cancelled from Feedback Queue to unblock active slot',
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      refreshSeq += 1;
      if (data.item) {
        items = items.map((it) => (it.id === data.item.id ? data.item : it));
      }
      queueError = '';
      emitBadge();
      render({ preserveQueueState: true });
      void refresh({ silent: true });
    } catch (err) {
      queueError = `Could not cancel ${id}: ${err?.message || 'network error'}`;
      render({ preserveQueueState: true });
    }
  }

  function renderPublishToast() {
    if (!publishedToastItem || publishedToastItem.id === toastDismissedId) return '';
    const isReloaded = Boolean(initialBuildId && latestBuildId && latestBuildId !== initialBuildId);
    const ready = isReloadReady();
    const sha = publishedToastItem.commitSha ? ` (${publishedToastItem.commitSha})` : '';
    return `
      <aside class="fb-publish-toast" data-testid="feedback-publish-toast" role="status" aria-live="polite">
        <div class="fb-toast-copy">
          <strong>✨ ${escapeHtml(publishedToastItem.id)} Published${escapeHtml(sha)}</strong>
          <span>${
            isReloaded
              ? 'New build is live after EGM verification.'
              : ready
                ? 'Committed after EGM PASS · Reload to load the latest build.'
                : 'Committed after EGM PASS · Restarting server…'
          }</span>
        </div>
        <div class="fb-toast-actions">
          <button
            type="button"
            class="btn btn-primary fb-toast-btn"
            data-fb-action="reload-app"
            data-testid="feedback-reload-btn"
            ${ready ? '' : 'disabled'}
            aria-disabled="${ready ? 'false' : 'true'}"
          >
            ${ready ? '🔄 Reload App' : '⏳ Restarting…'}
          </button>
          <button type="button" class="btn fb-toast-btn" data-fb-action="dismiss-toast" data-testid="feedback-dismiss-toast-btn" aria-label="Dismiss publish notice">
            ✕
          </button>
        </div>
      </aside>`;
  }

  function renderSelectingHtml() {
    const activeCount = items.filter((it) => ACTIVE_STATUSES.has(it.status)).length;
    const queueLabel =
      activeCount > 0 ? `📋 Queue (${activeCount} active)` : `📋 Queue (${items.length})`;
    return `
      <div class="fb-selection-layer" data-testid="feedback-selection-layer" role="region" aria-label="Select UI region for feedback">
        <div class="fb-picker-bar" data-testid="feedback-picker-bar">
          <div class="fb-picker-copy">
            <strong>🎯 Select a Region for Improvement</strong>
            <span>Click any element or drag a box · Press Esc to cancel</span>
          </div>
          <div class="fb-picker-actions">
            <button type="button" class="btn" data-fb-action="open-queue" data-testid="feedback-open-queue-btn">
              ${escapeHtml(queueLabel)}
            </button>
            <button type="button" class="btn" data-fb-action="cancel-pick" data-testid="feedback-cancel-pick-btn">
              ✕ Cancel
            </button>
          </div>
        </div>
        <div class="fb-hover-box" data-testid="feedback-hover-box" hidden>
          <span class="fb-hover-label"></span>
        </div>
        <div class="fb-marquee-box" data-testid="feedback-marquee-box" hidden></div>
      </div>`;
  }

  function renderComposingHtml() {
    const region = selectedRegion;
    const ctx = typeof getAppContext === 'function' ? getAppContext() : {};
    const ctxParts = [
      ctx.grade ? `Grade ${ctx.grade}` : null,
      ctx.mode ? (ctx.mode === 'writing' ? 'Writing' : 'Reading') : null,
      ctx.designCandidate || null,
      ctx.vocab || null,
    ].filter(Boolean);
    const canSubmit = !submitting && composerDescription.trim().length > 0;
    const lockedBoxStyle = region
      ? `left:${region.x}px;top:${region.y}px;width:${region.width}px;height:${region.height}px;`
      : '';

    return `
      <div class="fb-modal-backdrop" data-fb-action="close-modal-backdrop" data-testid="feedback-composer-backdrop">
        ${
          region
            ? `<div class="fb-locked-region" data-testid="feedback-locked-region" style="${lockedBoxStyle}" aria-hidden="true"></div>`
            : ''
        }
        <section class="fb-composer-modal" data-testid="feedback-composer-modal" role="dialog" aria-modal="true" aria-labelledby="fb-composer-title" tabindex="-1">
          <div class="fb-modal-head">
            <div>
              <h2 id="fb-composer-title">💬 Request Improvement</h2>
              <p class="fb-modal-sub">Auto-implemented in a subagent → verified via Elephant-Goldfish → committed &amp; published.</p>
            </div>
            <button type="button" class="btn" data-fb-action="close-modal" data-testid="feedback-composer-close-btn" aria-label="Close feedback dialog">
              ✕ Close
            </button>
          </div>

          <div class="fb-region-chips">
            <span class="fb-chip" data-testid="feedback-region-summary">📍 ${escapeHtml(formatRegionSummary(region))}</span>
            ${ctxParts.length ? `<span class="fb-chip fb-chip-muted">${escapeHtml(ctxParts.join(' · '))}</span>` : ''}
          </div>

          ${
            composerError
              ? `<div class="fb-alert-error" role="alert" data-testid="feedback-composer-error">${escapeHtml(composerError)}</div>`
              : ''
          }

          <form class="fb-composer-form" data-fb-action="composer-form">
            <label class="fb-field-label" for="fb-title-input">Short title (optional)</label>
            <input
              id="fb-title-input"
              type="text"
              class="fb-input"
              data-testid="feedback-title-input"
              maxlength="120"
              placeholder="e.g., Make English hint text larger on iPad"
              value="${escapeHtml(composerTitle)}"
            />

            <label class="fb-field-label" for="fb-desc-input">What would you like improved in this region?</label>
            <textarea
              id="fb-desc-input"
              class="fb-textarea"
              data-testid="feedback-description-input"
              rows="4"
              maxlength="4000"
              required
              placeholder="Describe the behavior, visual change, or feature request for this selected area..."
            >${escapeHtml(composerDescription)}</textarea>

            <div class="fb-modal-footer">
              <button type="button" class="btn" data-fb-action="reselect-region" data-testid="feedback-reselect-btn">
                ↺ Re-select Region
              </button>
              <div class="fb-modal-footer-right">
                <button type="button" class="btn" data-fb-action="close-modal" data-testid="feedback-cancel-btn">
                  Cancel
                </button>
                <button
                  type="submit"
                  class="btn btn-primary"
                  data-testid="feedback-submit-btn"
                  ${canSubmit ? '' : 'disabled'}
                  aria-disabled="${canSubmit ? 'false' : 'true'}"
                >
                  ${submitting ? 'Submitting…' : '🚀 Submit & Auto-Implement'}
                </button>
              </div>
            </div>
          </form>
        </section>
      </div>`;
  }

  function renderQueueHtml() {
    const showReloadBanner =
      Boolean(publishedToastItem) &&
      (publishedToastItem.id !== toastDismissedId ||
        Boolean(initialBuildId && latestBuildId && latestBuildId !== initialBuildId));
    const ready = isReloadReady();

    const cardsHtml =
      items.length === 0
        ? `<div class="fb-empty-state" data-testid="feedback-empty-state">
             <p>No improvement requests yet.</p>
             <p class="fb-empty-sub">Click <strong>+ Select Region</strong> to highlight any area of the app and request an improvement.</p>
           </div>`
        : items
            .map((it) => {
              const meta = FEEDBACK_STAGE_META[it.status] || FEEDBACK_STAGE_META.queued;
              const canRetry = it.status === 'failed' || (it.status === 'queued' && it.dispatchWarning);
              const canCancel = CANCELLABLE_ACTIVE_STATUSES.has(it.status);
              const egmClass = it.egmVerdict === 'PASS' ? 'pass' : it.egmVerdict === 'FAIL' ? 'fail' : '';
              return `
                <article class="fb-item-card" data-testid="feedback-item-${escapeHtml(it.id)}">
                  <div class="fb-item-head">
                    <div class="fb-item-title-row">
                      <span class="fb-id-pill">${escapeHtml(it.id)}</span>
                      <strong class="fb-item-title">${escapeHtml(it.title)}</strong>
                    </div>
                    <span class="fb-status-pill tone-${escapeHtml(meta.tone)}" data-testid="feedback-status-${escapeHtml(it.id)}">
                      ${escapeHtml(meta.label)}
                    </span>
                  </div>
                  ${renderPipelineStepper(it.status)}
                  <p class="fb-item-desc">${escapeHtml(it.description)}</p>
                  <div class="fb-item-meta">
                    <span>📍 ${escapeHtml(formatRegionSummary(it.region))}</span>
                    ${egmClass ? `<span class="fb-egm-pill egm-${egmClass}">EGM: ${escapeHtml(it.egmVerdict)}</span>` : ''}
                    ${it.commitSha ? `<span class="fb-commit-pill">commit ${escapeHtml(it.commitSha)}</span>` : ''}
                  </div>
                  ${it.summary ? `<p class="fb-item-summary"><strong>Summary:</strong> ${escapeHtml(it.summary)}</p>` : ''}
                  ${it.egmSummary ? `<p class="fb-item-egm-note"><strong>EGM Verification:</strong> ${escapeHtml(it.egmSummary)}</p>` : ''}
                  ${
                    it.error
                      ? `<div class="fb-alert-error" role="alert">${escapeHtml(it.error)}</div>`
                      : ''
                  }
                  ${
                    it.dispatchWarning && !it.error
                      ? `<div class="fb-alert-warn" role="status">${escapeHtml(it.dispatchWarning)}</div>`
                      : ''
                  }
                  ${
                    canRetry || canCancel
                      ? `<div class="fb-item-actions">
                           ${
                             canRetry
                               ? `<button type="button" class="btn" data-fb-action="retry-item" data-fb-id="${escapeHtml(it.id)}" data-testid="feedback-retry-${escapeHtml(it.id)}">
                                    ↻ Retry Auto-Implement
                                  </button>`
                               : ''
                           }
                           ${
                             canCancel
                               ? `<button type="button" class="btn" data-fb-action="cancel-item" data-fb-id="${escapeHtml(it.id)}" data-testid="feedback-cancel-${escapeHtml(it.id)}">
                                    ✕ Cancel &amp; Unblock
                                  </button>`
                               : ''
                           }
                         </div>`
                      : ''
                  }
                </article>`;
            })
            .join('');

    return `
      <div class="fb-drawer-backdrop" data-fb-action="close-modal-backdrop" data-testid="feedback-drawer-backdrop">
        <aside class="fb-drawer" data-testid="feedback-drawer" role="dialog" aria-modal="true" aria-labelledby="fb-drawer-title" tabindex="-1">
          <div class="fb-drawer-head">
            <div>
              <h2 id="fb-drawer-title">💬 Feedback &amp; Auto-Publish</h2>
              <p class="fb-modal-sub">Subagent → Elephant-Goldfish Review → Tests → Commit &amp; Live Reload</p>
            </div>
            <button type="button" class="btn" data-fb-action="close-modal" data-testid="feedback-drawer-close-btn">
              ✕ Close
            </button>
          </div>

          <div class="fb-drawer-toolbar">
            <button type="button" class="btn btn-primary" data-fb-action="new-region" data-testid="feedback-new-region-btn">
              🎯 + Select Region
            </button>
            <span class="fb-dispatcher-pill ${dispatcherConfigured ? 'is-ready' : 'is-warn'}" data-testid="feedback-dispatcher-status">
              ${dispatcherConfigured ? '● Autonomous Worker Ready' : '○ Worker Env Pending'}
            </span>
          </div>

          ${
            showReloadBanner
              ? `<div class="fb-reload-banner" role="status" aria-live="polite" data-testid="feedback-drawer-reload-banner">
                   <div>
                     <strong>✨ ${escapeHtml(publishedToastItem.id)} is published!</strong>
                     <span>${
                       ready
                         ? 'Reload the app to load the latest verified update.'
                         : 'Server is restarting with the verified commit…'
                     }</span>
                   </div>
                   <button
                     type="button"
                     class="btn btn-primary"
                     data-fb-action="reload-app"
                     data-testid="feedback-drawer-reload-btn"
                     ${ready ? '' : 'disabled'}
                     aria-disabled="${ready ? 'false' : 'true'}"
                   >
                     ${ready ? '🔄 Reload App' : '⏳ Restarting…'}
                   </button>
                 </div>`
              : ''
          }

          ${
            queueError
              ? `<div class="fb-alert-error" role="alert">${escapeHtml(queueError)}</div>`
              : ''
          }

          <div class="fb-items-list" data-testid="feedback-items-list">
            ${cardsHtml}
          </div>
        </aside>
      </div>`;
  }

  function wireDom() {
    if (mode === 'selecting') {
      const layer = mountEl.querySelector('[data-testid="feedback-selection-layer"]');
      const bar = mountEl.querySelector('[data-testid="feedback-picker-bar"]');

      layer?.addEventListener('pointermove', (e) => {
        if (!dragStart && bar && bar.contains(e.target)) {
          updateHoverBox(null);
          return;
        }
        if (dragStart && activePointerId === e.pointerId) {
          dragCurrent = { x: e.clientX, y: e.clientY };
          const dist = Math.hypot(dragCurrent.x - dragStart.x, dragCurrent.y - dragStart.y);
          if (dist >= DRAG_THRESHOLD_PX) {
            updateHoverBox(null);
            updateMarqueeBox(normalizeDragRect(dragStart, dragCurrent));
          }
          return;
        }
        hoveredElement = findUnderlyingElement(e.clientX, e.clientY);
        updateHoverBox(hoveredElement);
      });

      layer?.addEventListener('pointerdown', (e) => {
        if (bar && bar.contains(e.target)) return;
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        activePointerId = e.pointerId;
        dragStart = { x: e.clientX, y: e.clientY };
        dragCurrent = { x: e.clientX, y: e.clientY };
        hoveredElement = findUnderlyingElement(e.clientX, e.clientY);
        try {
          layer.setPointerCapture(e.pointerId);
        } catch {
          // ignore synthetic pointer events
        }
      });

      const finishSelection = (e) => {
        if (!dragStart || (activePointerId !== null && e.pointerId !== activePointerId)) return;
        const endPt = { x: e.clientX, y: e.clientY };
        const dist = Math.hypot(endPt.x - dragStart.x, endPt.y - dragStart.y);
        const startPt = dragStart;
        const snappedEl = hoveredElement || findUnderlyingElement(endPt.x, endPt.y);

        dragStart = null;
        dragCurrent = null;
        activePointerId = null;

        if (dist >= DRAG_THRESHOLD_PX) {
          const rect = normalizeDragRect(startPt, endPt);
          finalizeRegionSelection(rect, 'drag', null);
        } else if (snappedEl) {
          const info = describeDomElement(snappedEl);
          if (info?.rect) {
            finalizeRegionSelection(info.rect, 'click', snappedEl);
          }
        }
      };

      layer?.addEventListener('pointerup', finishSelection);
      layer?.addEventListener('pointercancel', () => {
        dragStart = null;
        dragCurrent = null;
        activePointerId = null;
        updateMarqueeBox(null);
      });

      mountEl.querySelector('[data-fb-action="cancel-pick"]')?.addEventListener('click', () => {
        closeAll({ restoreFocus: true });
      });
      mountEl.querySelector('[data-fb-action="open-queue"]')?.addEventListener('click', () => {
        openQueue();
      });
    }

    if (mode === 'composing') {
      const backdrop = mountEl.querySelector('[data-fb-action="close-modal-backdrop"]');
      backdrop?.addEventListener('click', (e) => {
        if (e.target === backdrop) closeAll({ restoreFocus: true });
      });
      mountEl.querySelectorAll('[data-fb-action="close-modal"]').forEach((btn) => {
        btn.addEventListener('click', () => closeAll({ restoreFocus: true }));
      });
      mountEl.querySelector('[data-fb-action="reselect-region"]')?.addEventListener('click', () => {
        openPicker();
      });

      const titleInput = mountEl.querySelector('[data-testid="feedback-title-input"]');
      const descInput = mountEl.querySelector('[data-testid="feedback-description-input"]');
      const submitBtn = mountEl.querySelector('[data-testid="feedback-submit-btn"]');

      const syncSubmitBtn = () => {
        if (!submitBtn || !descInput) return;
        const enabled = !submitting && descInput.value.trim().length > 0;
        submitBtn.disabled = !enabled;
        submitBtn.setAttribute('aria-disabled', enabled ? 'false' : 'true');
      };

      titleInput?.addEventListener('input', () => {
        composerTitle = titleInput.value;
      });
      descInput?.addEventListener('input', () => {
        composerDescription = descInput.value;
        syncSubmitBtn();
      });
      mountEl.querySelector('[data-fb-action="composer-form"]')?.addEventListener('submit', (e) => {
        e.preventDefault();
        void submitFeedback();
      });
    }

    if (mode === 'queue') {
      const backdrop = mountEl.querySelector('[data-fb-action="close-modal-backdrop"]');
      backdrop?.addEventListener('click', (e) => {
        if (e.target === backdrop) closeAll({ restoreFocus: true });
      });
      mountEl.querySelectorAll('[data-fb-action="close-modal"]').forEach((btn) => {
        btn.addEventListener('click', () => closeAll({ restoreFocus: true }));
      });
      mountEl.querySelector('[data-fb-action="new-region"]')?.addEventListener('click', () => {
        openPicker();
      });
      mountEl.querySelectorAll('[data-fb-action="retry-item"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.fbId;
          if (id) void retryItem(id);
        });
      });
      mountEl.querySelectorAll('[data-fb-action="cancel-item"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.dataset.fbId;
          if (id) void cancelItem(id);
        });
      });
    }

    mountEl.querySelectorAll('[data-fb-action="reload-app"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        window.location.reload();
      });
    });
    mountEl.querySelector('[data-fb-action="dismiss-toast"]')?.addEventListener('click', () => {
      if (publishedToastItem) {
        toastDismissedId = publishedToastItem.id;
      }
      emitBadge();
      render();
    });
  }

  function render({
    focusPicker = false,
    focusComposer = false,
    focusDrawer = false,
    preserveQueueState = false,
  } = {}) {
    syncModalIsolation();

    let prevDrawerScrollTop = 0;
    let prevFocusedTestId = null;
    if (preserveQueueState && mode === 'queue') {
      const existingDrawer = mountEl.querySelector('[data-testid="feedback-drawer"]');
      if (existingDrawer) {
        prevDrawerScrollTop = existingDrawer.scrollTop;
        if (document.activeElement && existingDrawer.contains(document.activeElement)) {
          prevFocusedTestId = document.activeElement.getAttribute?.('data-testid') || null;
        }
      }
    }

    if (mode === 'selecting') {
      mountEl.innerHTML = renderSelectingHtml();
    } else if (mode === 'composing') {
      mountEl.innerHTML = renderComposingHtml();
    } else if (mode === 'queue') {
      mountEl.innerHTML = renderQueueHtml();
      lastQueueSignature = computeQueueSignature();
    } else {
      mountEl.innerHTML = renderPublishToast();
      lastToastSignature = computeToastSignature();
    }

    wireDom();

    if (preserveQueueState && mode === 'queue') {
      const nextDrawer = mountEl.querySelector('[data-testid="feedback-drawer"]');
      if (nextDrawer) {
        nextDrawer.scrollTop = prevDrawerScrollTop;
        if (prevFocusedTestId) {
          const match = [...nextDrawer.querySelectorAll('[data-testid]')].find(
            (el) => el.getAttribute('data-testid') === prevFocusedTestId
          );
          if (match && !match.disabled && typeof match.focus === 'function') {
            match.focus();
          } else {
            nextDrawer.focus();
          }
        }
      }
      return;
    }

    if (focusPicker) {
      mountEl.querySelector('[data-testid="feedback-cancel-pick-btn"]')?.focus?.();
    } else if (focusComposer) {
      const desc = mountEl.querySelector('[data-testid="feedback-description-input"]');
      desc?.focus?.();
    } else if (focusDrawer) {
      mountEl.querySelector('[data-testid="feedback-drawer-close-btn"]')?.focus?.();
    }
  }

  function handleKeydown(e) {
    if (mode === 'idle') return;
    if (e.isComposing || e.keyCode === 229) return;

    if (e.key === 'Tab' && (mode === 'selecting' || mode === 'composing' || mode === 'queue')) {
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const container =
        mode === 'selecting'
          ? mountEl.querySelector('[data-testid="feedback-picker-bar"]')
          : mountEl.querySelector('[role="dialog"]');
      if (!container) return;
      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const active = document.activeElement;
      const idx = focusables.indexOf(active);
      e.preventDefault();
      if (e.shiftKey) {
        const nextIdx = idx <= 0 ? focusables.length - 1 : idx - 1;
        focusables[nextIdx].focus();
      } else {
        const nextIdx = idx === -1 || idx >= focusables.length - 1 ? 0 : idx + 1;
        focusables[nextIdx].focus();
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      closeAll({ restoreFocus: true });
    }
  }

  function handleVisibilityChange() {
    if (document.visibilityState === 'visible') {
      void refresh({ silent: true });
    }
  }

  window.addEventListener('keydown', handleKeydown, true);
  document.addEventListener('visibilitychange', handleVisibilityChange);

  // Initial background status fetch so CSRF token, buildId & badge are ready
  void refresh({ silent: true });

  return {
    openPicker,
    openQueue,
    close: () => closeAll({ restoreFocus: true }),
    refresh,
    isOpen: () => mode !== 'idle',
    getMode: () => mode,
    getItems: () => items,
    destroy: () => {
      stopPolling();
      window.removeEventListener('keydown', handleKeydown, true);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      mode = 'idle';
      syncModalIsolation();
      mountEl.innerHTML = '';
    },
  };
}
