/**
 * Single-responsibility client module: First-Party Privacy-Preserving Telemetry Client.
 *
 * Guarantees:
 *  - ZERO cookies, ZERO localStorage/sessionStorage tracking IDs, ZERO third-party SDKs.
 *  - Generates an ephemeral in-memory `tabNonce` that vanishes immediately when the tab closes.
 *  - Pre-validates every event against `validateTelemetryEvent` (`src/domain/analyticsSchema.js`).
 *  - Buffers up to 20 events in memory and flushes via `fetch('/api/telemetry', { keepalive: true })`.
 *  - Strictly honors parent opt-out (`setEnabled(false)` drops queue immediately and blocks emission).
 */

import {
  MAX_TELEMETRY_BATCH_SIZE,
  validateTelemetryEvent,
} from '../../src/domain/analyticsSchema.js';

function createEphemeralTabNonce(randomFn = Math.random) {
  let out = '';
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    globalThis.crypto.getRandomValues(bytes);
    out = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return out;
  }
  while (out.length < 16) {
    out += Math.floor(randomFn() * 36).toString(36);
  }
  return out.slice(0, 16);
}

/**
 * Coarse privacy-safe device class enum (`ipad_pencil` | `tablet_touch` | `mobile` | `desktop` | `unknown`).
 * Never transmits raw User-Agent strings or screen resolutions.
 */
export function detectDeviceClass({ nav = globalThis.navigator, win = globalThis.window } = {}) {
  try {
    const ua = String(nav?.userAgent || '');
    const maxTouch = Number(nav?.maxTouchPoints) || 0;
    const width = Number(win?.innerWidth) || 0;
    const isIpad = /iPad/i.test(ua) || (/Macintosh/i.test(ua) && maxTouch > 1);
    if (isIpad) return 'ipad_pencil';
    if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return 'tablet_touch';
    if (/iPhone|Android.*Mobile|Mobile/i.test(ua) || (width > 0 && width < 640 && maxTouch > 0)) {
      return 'mobile';
    }
    if (width >= 768 && width <= 1180 && maxTouch > 0) return 'tablet_touch';
    if (width >= 640 || /Macintosh|Windows|Linux/i.test(ua)) return 'desktop';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export function createTelemetryClient({
  endpoint = '/api/telemetry',
  enabled = true,
  maxBatchSize = MAX_TELEMETRY_BATCH_SIZE,
  fetchFn = typeof fetch === 'function' ? (...args) => fetch(...args) : null,
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  randomFn = Math.random,
} = {}) {
  const safeMax = Math.max(1, Math.min(MAX_TELEMETRY_BATCH_SIZE, Number(maxBatchSize) || MAX_TELEMETRY_BATCH_SIZE));
  const tabNonce = createEphemeralTabNonce(randomFn);
  let isEnabled = enabled !== false;
  let queue = [];
  let listenersAttached = false;

  function flush() {
    if (!isEnabled || queue.length === 0 || typeof fetchFn !== 'function') {
      queue = [];
      return Promise.resolve(false);
    }
    const batch = queue.splice(0, safeMax);
    const body = JSON.stringify({ events: batch, tabNonce });
    try {
      const p = fetchFn(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
        credentials: 'omit',
      });
      if (p && typeof p.then === 'function') {
        return p.then((res) => Boolean(res?.ok)).catch(() => false);
      }
      return Promise.resolve(true);
    } catch {
      return Promise.resolve(false);
    }
  }

  function track(rawEvent) {
    if (!isEnabled) return false;
    const checked = validateTelemetryEvent(rawEvent);
    if (!checked.ok) return false;
    // Never accept server-only zero-ID events from client queue
    if (checked.event.event === 'cohort_milestone' || checked.event.event === 'daily_health') {
      return false;
    }
    queue.push(checked.event);
    if (queue.length >= safeMax) {
      void flush();
    }
    return true;
  }

  function setEnabled(nextEnabled) {
    const next = nextEnabled !== false;
    isEnabled = next;
    if (!isEnabled) {
      queue = [];
    }
    return isEnabled;
  }

  function attachLifecycleListeners() {
    if (listenersAttached) return;
    listenersAttached = true;
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener('visibilitychange', () => {
        if (doc.visibilityState === 'hidden') {
          void flush();
        }
      });
    }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('pagehide', () => {
        void flush();
      });
    }
  }

  attachLifecycleListeners();

  return {
    track,
    flush,
    setEnabled,
    isEnabled: () => isEnabled,
    getQueueLength: () => queue.length,
    getTabNonce: () => tabNonce,
  };
}
