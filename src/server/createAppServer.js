/**
 * Thin Static + Design-Studio + Stateless SDUI HTTP Server (`createAppServer`).
 *
 * Zero external dependencies.
 *  - Serves `public/` plus strictly allowlisted read-only `/src/domain/*.js` and `/src/data/*.js`
 *    (blocking `/src/server/*`, `/data/*`, dotfiles, and traversal with 404).
 *  - Persists `data/design-selection.json`, `data/ui-preferences.json`, and optional
 *    Parent Portal cross-device sync `data/shared-sync.json` via `FileStateStore`
 *    (zero `learner-state.json` I/O).
 *  - Exposes `/api/health`, `/api/design-candidates`, `/api/design-selection`, `/api/ui-preferences`,
 *    `/api/learner-sync`, `/api/kanji-strokes/:char`, and stateless `/api/state` + `/api/command`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clampElementaryGrade,
  getMextDatasetMeta,
  getStrokeDataForChar,
} from '../domain/curriculum.js';
import { createInitialAppState, startSession } from '../domain/sessionEngine.js';
import { resolvePreservedDailyDateKey } from '../domain/dailySessionTracker.js';
import { hydrateLearnerState } from '../domain/stateHydrator.js';
import { applyCommand } from '../domain/commandDispatcher.js';
import { buildSduiPayload } from '../domain/sduiPresenter.js';
import { toLocalDateKey } from '../domain/streakCalendar.js';
import {
  DEFAULT_DESIGN_CANDIDATE_SLUG,
  DESIGN_CANDIDATES,
  isFinalistSlug,
  SCORING_RUBRIC,
  TOP_THREE_CANDIDATES,
} from '../data/designCandidates.js';
import {
  MAX_FEEDBACK_SUBMISSIONS_PER_FAMILY_PER_DAY,
  isValidCommunityFeedbackId,
} from '../domain/communityFeedback.js';
import {
  APP_LOGO_CANDIDATES,
  COIN_ICON_OPTIONS,
  CORGI_NAME_OPTIONS,
  HOME_LAYOUT_OPTIONS,
  WARDROBE_LAYOUT_OPTIONS,
  KANJI_DETAIL_STYLE_OPTIONS,
  PARENT_KANJI_LAYOUT_OPTIONS,
  TOP_THREE_APP_LOGOS,
  isValidAppLogoStyle,
  isValidAnalyticsEnabled,
  isValidCatName,
  isValidCoinIconStyle,
  isValidCorgiName,
  isValidEventMode,
  isValidHomeLayout,
  isValidWardrobeLayout,
  isValidKanjiDetailStyle,
  isValidParentKanjiLayout,
} from '../domain/uiPreferences.js';
import { isValidFamilyId } from '../domain/familySpace.js';
import { enforceLearnerSyncAuthority } from '../domain/syncAuthority.js';
import {
  K_ANONYMITY_THRESHOLD,
  MAX_TELEMETRY_BODY_BYTES,
  validateTelemetryBatch,
} from '../domain/analyticsSchema.js';
import { FileStateStore } from './stateStore.js';
import { FileMetricsStore } from './metricsStore.js';
import { FileCommunityFeedbackStore } from './communityFeedbackStore.js';
import { FeedbackStore } from './feedbackStore.js';
import { FeedbackDispatcher } from './feedbackDispatcher.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const SRC_DIR = path.join(ROOT_DIR, 'src');

const ALLOWLISTED_SRC_MODULE_RE = /^\/src\/(domain|data)\/([A-Za-z0-9_-]+\.js)$/;

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
});

const MAX_JSON_BODY_BYTES = 512 * 1024;
const MAX_OVERSIZED_DRAIN_BYTES = 4 * 1024 * 1024;
const OVERSIZED_DRAIN_GRACE_MS = 150;
const REQUEST_BASE_ORIGIN = 'http://127.0.0.1';
const LOCALHOST_ORIGIN_RE = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/i;

const HTML_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self'",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

function isLoopbackRemoteAddress(addr) {
  if (typeof addr !== 'string') return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function assertLoopbackOnly(req) {
  const remote = req?.socket?.remoteAddress;
  if (!isLoopbackRemoteAddress(remote)) {
    const err = new Error('Worker feedback endpoints are restricted to localhost');
    err.statusCode = 403;
    throw err;
  }
}

function isAllowedSameHostOrigin(originHeader, hostHeader) {
  if (typeof originHeader !== 'string' || !originHeader) return false;
  try {
    const parsedOrigin = new URL(originHeader);
    if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') return false;
    if (typeof hostHeader === 'string' && hostHeader.trim()) {
      return parsedOrigin.host.toLowerCase() === hostHeader.trim().toLowerCase();
    }
    return LOCALHOST_ORIGIN_RE.test(originHeader);
  } catch {
    return false;
  }
}

function timingSafeStringEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function assertLocalJsonFeedbackRequest(req) {
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    const err = new Error('Cross-site requests to feedback endpoints are forbidden');
    err.statusCode = 403;
    throw err;
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    if (!isAllowedSameHostOrigin(String(origin), req.headers.host)) {
      const err = new Error('Untrusted Origin header for feedback endpoint');
      err.statusCode = 403;
      throw err;
    }
  } else if (req.headers.referer !== undefined) {
    if (!isAllowedSameHostOrigin(String(req.headers.referer), req.headers.host)) {
      const err = new Error('Untrusted Referer header');
      err.statusCode = 403;
      throw err;
    }
  }
  const mediaType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    const err = new Error('Content-Type must be application/json');
    err.statusCode = 415;
    throw err;
  }
}

function extractBearerToken(req) {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string') return '';
  const match = auth.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : '';
}
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export function parseRequestUrl(rawUrl) {
  const target = rawUrl == null || rawUrl === '' ? '/' : rawUrl;
  if (
    typeof target !== 'string' ||
    !target.startsWith('/') ||
    target.startsWith('//') ||
    target.startsWith('/\\') ||
    CONTROL_CHAR_RE.test(target)
  ) {
    return null;
  }

  try {
    const parsed = new URL(target, REQUEST_BASE_ORIGIN);
    if (parsed.origin !== REQUEST_BASE_ORIGIN) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function createHttpError(message, statusCode, extra = {}) {
  return Object.assign(new Error(message), { statusCode, ...extra });
}

function parseContentLength(req) {
  const raw = req.headers?.['content-length'];
  if (typeof raw !== 'string') return NaN;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return NaN;
  return Number(trimmed);
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...extraHeaders,
  });
  res.end(body);
}

export function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  const maxDrainBytes = Math.max(maxBytes * 8, MAX_OVERSIZED_DRAIN_BYTES);

  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    let settled = false;
    let drainTimer = null;
    const ignoreError = () => {};

    function clearDrainTimer() {
      if (drainTimer !== null) {
        clearTimeout(drainTimer);
        drainTimer = null;
      }
    }

    function cleanupListeners() {
      clearDrainTimer();
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('error', onError);
      req.off('aborted', onAborted);
      req.off('close', onClose);
    }

    function ensureSilentErrorListener() {
      if (typeof req.listenerCount === 'function' ? req.listenerCount('error') === 0 : true) {
        req.on('error', ignoreError);
      }
    }

    function settleResolve(value) {
      if (settled) return;
      settled = true;
      cleanupListeners();
      resolve(value);
    }

    function settleReject(err) {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      cleanupListeners();
      // Always guard against trailing/nextTick 'error' events while !req.complete
      // (e.g., IncomingMessage._destroy emits 'aborted' synchronously and 'error' on nextTick).
      if (!req.complete) {
        ensureSilentErrorListener();
      }
      // Keep draining silently without tearing down the socket early so HTTP clients
      // can flush and read the 413 JSON response cleanly without ECONNRESET/EPIPE.
      if (err.statusCode === 413 && !req.complete && !req.destroyed) {
        req.resume();
      }
      reject(err);
    }

    function rejectTooLarge() {
      settleReject(
        createHttpError('Request body too large', 413, { closeConnection: true })
      );
    }

    function markTooLarge() {
      if (tooLarge) return;
      tooLarge = true;
      chunks.length = 0;
      drainTimer = setTimeout(rejectTooLarge, OVERSIZED_DRAIN_GRACE_MS);
      drainTimer.unref?.();
    }

    function onData(chunk) {
      total += chunk.length;
      if (!tooLarge && total > maxBytes) {
        markTooLarge();
      }
      if (tooLarge) {
        if (total > maxDrainBytes) {
          rejectTooLarge();
        }
        return;
      }
      chunks.push(chunk);
    }

    function onEnd() {
      if (tooLarge) {
        rejectTooLarge();
        return;
      }
      if (chunks.length === 0) {
        settleResolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        chunks.length = 0;
        settleResolve(parsed);
      } catch {
        settleReject(createHttpError('Invalid JSON payload', 400));
      }
    }

    function onError(err) {
      settleReject(err);
    }

    function onAborted() {
      settleReject(createHttpError('Request aborted by client', 400, { aborted: true }));
    }

    function onClose() {
      if (!settled && !req.complete) {
        settleReject(createHttpError('Request closed before completion', 400, { aborted: true }));
      }
    }

    const declaredLength = parseContentLength(req);
    const hasOversizedHeader = !Number.isNaN(declaredLength) && declaredLength > maxBytes;

    if (req.readableEnded) {
      if (hasOversizedHeader) {
        rejectTooLarge();
      } else {
        settleResolve({});
      }
      return;
    }

    if (req.destroyed) {
      settleReject(createHttpError('Request closed before completion', 400, { aborted: true }));
      return;
    }

    if (hasOversizedHeader) {
      if (declaredLength > maxDrainBytes) {
        rejectTooLarge();
        return;
      }
      markTooLarge();
    }

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
    req.on('close', onClose);
  });
}

function resolveStaticAssetPath(rawPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }

  if (!decoded || decoded.includes('\0') || decoded.includes('\\')) {
    return null;
  }

  const segments = decoded.split('/').filter(Boolean);
  for (const seg of segments) {
    if (seg === '.' || seg === '..' || seg.startsWith('.')) {
      return null;
    }
  }

  if (decoded === '/' || decoded === '/index.html') {
    return path.join(PUBLIC_DIR, 'index.html');
  }
  if (decoded === '/landing' || decoded === '/landing.html') {
    return path.join(PUBLIC_DIR, 'landing.html');
  }
  if (decoded === '/prototypes' || decoded === '/prototypes.html') {
    return path.join(PUBLIC_DIR, 'prototypes.html');
  }
  if (decoded === '/parent' || decoded === '/parent.html') {
    return path.join(PUBLIC_DIR, 'parent.html');
  }
  if (decoded === '/admin/feedback' || decoded === '/admin/feedback/' || decoded === '/admin/feedback.html') {
    return path.join(PUBLIC_DIR, 'admin-feedback.html');
  }
  if (decoded === '/admin/metrics' || decoded === '/admin/metrics/' || decoded === '/admin/metrics.html' || decoded === '/admin-metrics.html') {
    return path.join(PUBLIC_DIR, 'admin-metrics.html');
  }
  if (decoded === '/design-review' || decoded === '/design-review.html') {
    return path.join(PUBLIC_DIR, 'design-review.html');
  }
  if (decoded === '/wardrobe-review' || decoded === '/wardrobe-review.html') {
    return path.join(PUBLIC_DIR, 'wardrobe-review.html');
  }
  if (decoded === '/wardrobe' || decoded === '/wardrobe/') {
    return path.join(PUBLIC_DIR, 'index.html');
  }

  const familyMatch = decoded.match(/^\/f\/([a-z0-9]{10,32})\/(kid|wardrobe|parent|design-review)\/?$/);
  if (familyMatch && isValidFamilyId(familyMatch[1])) {
    if (familyMatch[2] === 'parent') return path.join(PUBLIC_DIR, 'parent.html');
    if (familyMatch[2] === 'design-review') return path.join(PUBLIC_DIR, 'design-review.html');
    return path.join(PUBLIC_DIR, 'index.html');
  }

  // Strictly block /data/* and anything under /src/* except allowlisted /src/(domain|data)/*.js
  if (decoded === '/data' || decoded.startsWith('/data/')) {
    return null;
  }

  if (decoded === '/src' || decoded.startsWith('/src/')) {
    const match = decoded.match(ALLOWLISTED_SRC_MODULE_RE);
    if (!match) return null;
    const allowedDir = path.resolve(SRC_DIR, match[1]);
    const resolved = path.resolve(allowedDir, match[2]);
    if (!resolved.startsWith(`${allowedDir}${path.sep}`)) return null;
    return resolved;
  }

  const safeRel = decoded.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, safeRel);
  if (!resolved.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    return null;
  }
  return resolved;
}

function serveStaticFile(res, rawPathname, extraHeaders = {}) {
  const resolved = resolveStaticAssetPath(rawPathname);
  if (!resolved || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const stream = fs.createReadStream(resolved);
  stream.on('error', (err) => {
    if (!res.headersSent) {
      const status = err && err.code === 'ENOENT' ? 404 : 500;
      res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(status === 404 ? 'Not Found' : 'Internal Server Error');
    } else {
      res.destroy();
    }
  });
  stream.on('open', () => {
    const htmlSecurityHeaders =
      ext === '.html'
        ? {
            'Content-Security-Policy': HTML_CONTENT_SECURITY_POLICY,
            'X-Frame-Options': 'SAMEORIGIN',
            'Referrer-Policy': 'no-referrer',
            'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
          }
        : {};
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      ...htmlSecurityHeaders,
      ...extraHeaders,
    });
    stream.pipe(res);
  });
}

function validateUiPreferencesPatch(body) {
  if (!isPlainObject(body)) {
    return { error: 'Request body must be a JSON object' };
  }
  const patch = {};
  if (body.coinIconStyle !== undefined) {
    if (!isValidCoinIconStyle(body.coinIconStyle)) return { error: 'Invalid coinIconStyle' };
    patch.coinIconStyle = body.coinIconStyle;
  }
  if (body.parentKanjiLayout !== undefined) {
    if (!isValidParentKanjiLayout(body.parentKanjiLayout)) return { error: 'Invalid parentKanjiLayout' };
    patch.parentKanjiLayout = body.parentKanjiLayout;
  }
  if (body.kanjiDetailStyle !== undefined) {
    if (!isValidKanjiDetailStyle(body.kanjiDetailStyle)) return { error: 'Invalid kanjiDetailStyle' };
    patch.kanjiDetailStyle = body.kanjiDetailStyle;
  }
  if (body.appLogoStyle !== undefined) {
    if (!isValidAppLogoStyle(body.appLogoStyle)) return { error: 'Invalid appLogoStyle' };
    patch.appLogoStyle = body.appLogoStyle;
  }
  if (body.homeLayout !== undefined) {
    if (!isValidHomeLayout(body.homeLayout)) return { error: 'Invalid homeLayout' };
    patch.homeLayout = body.homeLayout;
  }
  if (body.wardrobeLayout !== undefined) {
    if (!isValidWardrobeLayout(body.wardrobeLayout)) return { error: 'Invalid wardrobeLayout' };
    patch.wardrobeLayout = body.wardrobeLayout;
  }
  if (body.corgiName !== undefined) {
    if (!isValidCorgiName(body.corgiName)) return { error: 'Invalid corgiName' };
    patch.corgiName = body.corgiName;
  }
  if (body.catName !== undefined) {
    if (!isValidCatName(body.catName)) return { error: 'Invalid catName' };
    patch.catName = body.catName;
  }
  if (body.eventMode !== undefined) {
    if (!isValidEventMode(body.eventMode)) return { error: 'Invalid eventMode' };
    patch.eventMode = body.eventMode;
  }
  if (body.analyticsEnabled !== undefined) {
    if (!isValidAnalyticsEnabled(body.analyticsEnabled)) return { error: 'Invalid analyticsEnabled' };
    patch.analyticsEnabled = body.analyticsEnabled;
  }
  return { patch };
}

function buildUiPreferencesCatalogPayload(preferences) {
  return {
    ok: true,
    preferences,
    coinIconOptions: COIN_ICON_OPTIONS,
    parentKanjiLayoutOptions: PARENT_KANJI_LAYOUT_OPTIONS,
    kanjiDetailStyleOptions: KANJI_DETAIL_STYLE_OPTIONS,
    homeLayoutOptions: HOME_LAYOUT_OPTIONS,
    wardrobeLayoutOptions: WARDROBE_LAYOUT_OPTIONS,
    appLogoCandidates: APP_LOGO_CANDIDATES,
    topThreeAppLogos: TOP_THREE_APP_LOGOS,
    corgiNameOptions: CORGI_NAME_OPTIONS,
  };
}

export function createAppServer({
  dataDir = path.join(ROOT_DIR, 'data'),
  feedbackStore = null,
  feedbackDispatcher = null,
  communityFeedbackStore = null,
  metricsStore = null,
  adminTriageKey = process.env.ADMIN_TRIAGE_KEY || 'local-dev-admin-key',
  buildId = `dev-${Date.now()}`,
  onPublishReload = null,
} = {}) {
  const store = new FileStateStore(dataDir);
  const aggMetricsStore = metricsStore || new FileMetricsStore(dataDir);
  const fbStore = feedbackStore || new FeedbackStore(dataDir);
  const communityFbStore =
    communityFeedbackStore ||
    new FileCommunityFeedbackStore(path.join(dataDir, 'community-feedback.json'));
  const resolvedAdminTriageKey = String(adminTriageKey || '').trim();
  const feedbackCsrfToken = crypto.randomBytes(24).toString('hex');
  let reloadScheduled = false;
  let deferredKickTimer = null;

  function scheduleDeferredKickFallback() {
    if (deferredKickTimer) clearTimeout(deferredKickTimer);
    deferredKickTimer = setTimeout(() => {
      deferredKickTimer = null;
      if (!reloadScheduled) {
        void fbDispatcher.kick();
      }
    }, 10_000);
    deferredKickTimer.unref?.();
  }

  function assertBrowserCsrf(req) {
    assertLocalJsonFeedbackRequest(req);
    const headerToken = String(req.headers['x-feedback-token'] || '');
    if (!timingSafeStringEqual(headerToken, feedbackCsrfToken)) {
      const err = new Error('Missing or invalid X-Feedback-Token');
      err.statusCode = 403;
      throw err;
    }
  }

  function getDefaultDesignSlug() {
    const savedSlug = store.getDesignSelection()?.candidateSlug;
    return isFinalistSlug(savedSlug) ? savedSlug : DEFAULT_DESIGN_CANDIDATE_SLUG;
  }

  let server;
  const fbDispatcher =
    feedbackDispatcher ||
    new FeedbackDispatcher({
      store: fbStore,
      workspaceDir: ROOT_DIR,
      getAppBaseUrl: () => {
        const addr = server?.address?.();
        const port = typeof addr === 'object' && addr?.port ? addr.port : Number(process.env.PORT || 3456);
        return `http://127.0.0.1:${port}`;
      },
    });

  server = http.createServer(async (req, res) => {
    try {
      const url = parseRequestUrl(req.url);
      if (!url) {
        return sendJson(res, 400, { ok: false, error: 'Invalid request URL' });
      }
      const pathname = url.pathname;

      // Health endpoint
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          app: 'kazoku-kanjistep',
          buildId,
          dataset: getMextDatasetMeta(),
        });
      }

      // Stateless SDUI State endpoint (supports optional ?design=&grade=&mode= overrides)
      if (req.method === 'GET' && pathname === '/api/state') {
        let state = hydrateLearnerState(null, { defaultDesignCandidate: getDefaultDesignSlug() });
        const previewDesign = url.searchParams.get('design');
        const previewGrade = url.searchParams.get('grade');
        const previewMode = url.searchParams.get('mode');
        const previewView = url.searchParams.get('view');
        if (previewDesign || previewGrade || previewMode || previewView) {
          state = { ...state };
          if (previewDesign) {
            state.designCandidate = isFinalistSlug(previewDesign)
              ? previewDesign
              : getDefaultDesignSlug();
          }
          if (previewView === 'study' || previewView === 'home') {
            state.activeView = previewView;
          }
          if (previewGrade || previewMode) {
            const explicitPreviewMode =
              previewMode === 'writing' ? 'writing' : previewMode === 'reading' ? 'reading' : undefined;
            state = startSession(state, {
              grade: previewGrade ? clampElementaryGrade(previewGrade) : state.grade,
              ...(explicitPreviewMode ? { mode: explicitPreviewMode } : {}),
              source: 'curriculum',
              activeView: previewView === 'home' ? 'home' : previewView === 'study' ? 'study' : state.activeView,
            });
          }
        }
        return sendJson(res, 200, {
          ...buildSduiPayload(state),
          clientState: state,
        });
      }

      // Stateless Command Dispatcher (zero learner-state.json disk writes)
      if (req.method === 'POST' && pathname === '/api/command') {
        const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
        if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
          return sendJson(res, 403, { ok: false, error: 'Cross-site requests are forbidden' });
        }
        if (req.headers.origin !== undefined) {
          if (!isAllowedSameHostOrigin(String(req.headers.origin), req.headers.host)) {
            return sendJson(res, 403, { ok: false, error: 'Untrusted Origin header' });
          }
        } else if (req.headers.referer !== undefined) {
          if (!isAllowedSameHostOrigin(String(req.headers.referer), req.headers.host)) {
            return sendJson(res, 403, { ok: false, error: 'Untrusted Referer header' });
          }
        }
        const body = await readJsonBody(req);
        if (!isPlainObject(body) || typeof body.command !== 'string') {
          return sendJson(res, 400, { error: 'Missing required string field: command' });
        }
        if (body.payload !== undefined && !isPlainObject(body.payload)) {
          return sendJson(res, 400, { error: 'Invalid command payload: must be a plain object' });
        }
        const todayDateKey = toLocalDateKey();
        const baseState = hydrateLearnerState(body.state, {
          defaultDesignCandidate: getDefaultDesignSlug(),
          todayDateKey,
        });
        const nextState = applyCommand(baseState, body.command, body.payload ?? {}, {
          todayDateKey,
        });
        return sendJson(res, 200, {
          ...buildSduiPayload(nextState, { todayDateKey }),
          clientState: nextState,
        });
      }

      // KanjiVG stroke order data endpoint
      if (req.method === 'GET' && pathname.startsWith('/api/kanji-strokes/')) {
        let char;
        try {
          char = decodeURIComponent(pathname.slice('/api/kanji-strokes/'.length));
        } catch {
          return sendJson(res, 400, { error: 'Invalid kanji character encoding' });
        }
        const strokes = getStrokeDataForChar(char);
        if (!strokes) {
          return sendJson(res, 404, { error: `No stroke data found for '${char.slice(0, 8)}'` });
        }
        return sendJson(res, 200, strokes);
      }

      // 10-to-3 Design Tournament Catalog & Selection
      if (req.method === 'GET' && pathname === '/api/design-candidates') {
        return sendJson(res, 200, {
          rubric: SCORING_RUBRIC,
          allCandidates: DESIGN_CANDIDATES,
          topThree: TOP_THREE_CANDIDATES,
          activeDesignSlug: getDefaultDesignSlug(),
          savedSelection: store.getDesignSelection(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/design-selection') {
        assertLocalJsonFeedbackRequest(req);
        const body = await readJsonBody(req);
        const slug = body?.candidateSlug;
        const valid = TOP_THREE_CANDIDATES.find((c) => c.slug === slug);
        if (!valid) {
          return sendJson(res, 400, {
            error: 'candidateSlug must be one of the Top 3 finalists: kokugo-notebook, pencil-workbench, bento-garden',
          });
        }
        const saved = store.saveDesignSelection({
          candidateSlug: valid.slug,
          notes: body.notes || '',
        });
        const previewState = createInitialAppState({ designCandidate: valid.slug });
        return sendJson(res, 200, {
          ok: true,
          selection: saved,
          activeDesign: valid,
          sdui: buildSduiPayload(previewState),
        });
      }

      if (req.method === 'GET' && pathname === '/api/ui-preferences') {
        return sendJson(res, 200, buildUiPreferencesCatalogPayload(store.getUiPreferences()));
      }

      if (req.method === 'POST' && pathname === '/api/ui-preferences') {
        assertLocalJsonFeedbackRequest(req);
        const body = await readJsonBody(req);
        const { patch, error } = validateUiPreferencesPatch(body);
        if (error) {
          return sendJson(res, 400, { ok: false, error });
        }
        const saved = store.saveUiPreferences(patch);
        return sendJson(res, 200, {
          ok: true,
          preferences: saved,
        });
      }

      // Multi-Family Space API (`/api/families`, `/api/f/:familyId/*`)
      if (req.method === 'POST' && pathname === '/api/families') {
        assertLocalJsonFeedbackRequest(req);
        const body = await readJsonBody(req);
        const uiLang = typeof body?.uiLang === 'string' ? body.uiLang : 'ja';
        // Never accept user-supplied personal family names; auto-generate cute anonymous hiragana nickname
        const created = await store.createFamily({ uiLang });
        aggMetricsStore.ingestEvents(
          [{ event: 'funnel_step', step: 'family_created', uiLang: uiLang === 'en' ? 'en' : 'ja', deviceClass: 'unknown' }],
          { dayKey: toLocalDateKey(created.createdAt) }
        );
        return sendJson(res, 201, {
          ok: true,
          familyId: created.familyId,
          familyName: created.familyName,
          parentKey: created.parentKey,
          createdAt: created.createdAt,
          kidPath: `/f/${created.familyId}/kid`,
          parentPath: `/f/${created.familyId}/parent?k=${encodeURIComponent(created.parentKey)}`,
        });
      }

      if (req.method === 'GET' && pathname === '/api/feedback-config') {
        return sendJson(res, 200, {
          ok: true,
          turnstileEnabled: false,
          turnstileSiteKey: '',
          parentAuthRequired: true,
          maxPerFamilyPerDay: MAX_FEEDBACK_SUBMISSIONS_PER_FAMILY_PER_DAY,
        });
      }

      // First-party anonymous batched telemetry intake (Zero-PII, no cookies, no IP/UA/familyId)
      if (req.method === 'POST' && pathname === '/api/telemetry') {
        assertLocalJsonFeedbackRequest(req);
        const body = await readJsonBody(req, MAX_TELEMETRY_BODY_BYTES);
        const checked = validateTelemetryBatch(body, { allowInternalEvents: false });
        if (!checked.ok) {
          return sendJson(res, checked.statusCode || 400, { ok: false, error: checked.error });
        }
        if (checked.acceptedEvents.length > 0) {
          aggMetricsStore.ingestEvents(checked.acceptedEvents, { dayKey: toLocalDateKey() });
        }
        res.writeHead(204, {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        });
        res.end();
        return;
      }

      // Owner Privacy-Preserving Metrics API (local parity with Worker MetricsAggregateDO — loopback only)
      if (req.method === 'GET' && pathname === '/api/admin/metrics') {
        assertLoopbackOnly(req);
        if (!resolvedAdminTriageKey) {
          return sendJson(res, 503, { ok: false, error: 'ADMIN_TRIAGE_KEY is not configured' });
        }
        const suppliedKey = String(req.headers['x-admin-key'] || '').trim();
        if (!timingSafeStringEqual(suppliedKey, resolvedAdminTriageKey)) {
          return sendJson(res, 403, { ok: false, error: 'Valid X-Admin-Key header required' });
        }
        const daysParam = Number(url.searchParams.get('days') || '30');
        const report = aggMetricsStore.getReport({
          days: Number.isFinite(daysParam) ? daysParam : 30,
          k: K_ANONYMITY_THRESHOLD,
          todayDateKey: toLocalDateKey(),
        });
        return sendJson(res, 200, {
          ok: true,
          analyticsEngineBound: false,
          report,
        });
      }

      // Local single-family Parent Portal feedback submission (same-origin JSON)
      if (req.method === 'POST' && pathname === '/api/community-feedback') {
        assertLocalJsonFeedbackRequest(req);
        const body = await readJsonBody(req);
        const clientIp = req.socket?.remoteAddress || '127.0.0.1';
        const saved = await communityFbStore.submit(body, {
          clientIp,
          familyId: 'local-single-family',
          nowIso: new Date().toISOString(),
        });
        if (!saved.ok) {
          if (saved.spam) {
            return sendJson(res, 202, { ok: true, accepted: true, messageJa: 'ご意見を受け付けました。' });
          }
          return sendJson(res, saved.statusCode || 400, { ok: false, error: saved.error });
        }
        return sendJson(res, 201, {
          ok: true,
          id: saved.item.id,
          status: saved.item.status,
          messageJa: 'ご意見ありがとうございます！大切に確認いたします。',
        });
      }

      // Owner Private Feedback Triage API (local parity with Worker FeedbackInboxDO — loopback only)
      if (pathname === '/api/admin/feedback' || pathname.startsWith('/api/admin/feedback/')) {
        assertLoopbackOnly(req);
        if (!resolvedAdminTriageKey) {
          return sendJson(res, 503, { ok: false, error: 'ADMIN_TRIAGE_KEY is not configured' });
        }
        const suppliedKey = String(req.headers['x-admin-key'] || '').trim();
        if (!timingSafeStringEqual(suppliedKey, resolvedAdminTriageKey)) {
          return sendJson(res, 403, { ok: false, error: 'Valid X-Admin-Key header required' });
        }
        if (req.method === 'GET' && pathname === '/api/admin/feedback') {
          const statusFilter = (url.searchParams.get('status') || 'all').trim();
          const data = communityFbStore.list({ status: statusFilter });
          return sendJson(res, 200, {
            ok: true,
            items: data.items,
            counts: data.counts,
            integrations: {
              githubConfigured: false,
              githubRepo: 'teruhisa/kazoku-kanjistep',
              telegramConfigured: false,
              turnstileConfigured: false,
            },
          });
        }
        const triageMatch = pathname.match(/^\/api\/admin\/feedback\/([^/]+)\/(triage|status)$/);
        if (req.method === 'POST' && triageMatch) {
          assertLocalJsonFeedbackRequest(req);
          let fbId;
          try {
            fbId = decodeURIComponent(triageMatch[1]);
          } catch {
            return sendJson(res, 400, { ok: false, error: 'Invalid feedback ID encoding' });
          }
          if (!isValidCommunityFeedbackId(fbId)) {
            return sendJson(res, 400, { ok: false, error: '無効なフィードバックIDです。' });
          }
          const body = await readJsonBody(req);
          const action = triageMatch[2];
          const result =
            action === 'triage'
              ? communityFbStore.triage(fbId, body, new Date().toISOString())
              : communityFbStore.updateStatus(fbId, body, new Date().toISOString());
          if (!result.ok) {
            return sendJson(res, result.statusCode || 400, { ok: false, error: result.error });
          }
          return sendJson(res, 200, { ok: true, item: result.item, githubIssue: null });
        }
        return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
      }

      const familyApiMatch = pathname.match(
        /^\/api\/f\/([a-z0-9]{10,32})\/(info|verify-parent|ui-preferences|learner-sync|community-feedback)$/
      );
      if (familyApiMatch && isValidFamilyId(familyApiMatch[1])) {
        const familyId = familyApiMatch[1];
        const resource = familyApiMatch[2];

        if (req.method === 'GET' && resource === 'info') {
          const meta = store.getFamilyMeta(familyId);
          if (!meta) {
            return sendJson(res, 404, { ok: false, exists: false, error: 'Family not found' });
          }
          return sendJson(res, 200, { ok: true, exists: true, ...meta });
        }

        if (req.method === 'POST' && resource === 'verify-parent') {
          assertLocalJsonFeedbackRequest(req);
          const body = await readJsonBody(req);
          const candidateKey =
            (isPlainObject(body) && typeof body.parentKey === 'string' ? body.parentKey : '') ||
            String(req.headers['x-parent-key'] || '');
          const result = await store.verifyFamilyParentKey(familyId, candidateKey);
          if (!result.exists) {
            return sendJson(res, 404, { ok: false, exists: false, error: 'Family not found' });
          }
          return sendJson(res, 200, { ok: true, verified: result.verified });
        }

        if (req.method === 'GET' && resource === 'ui-preferences') {
          const prefs = store.getFamilyUiPreferences(familyId);
          if (!prefs) {
            return sendJson(res, 404, { ok: false, error: 'Family not found' });
          }
          return sendJson(res, 200, buildUiPreferencesCatalogPayload(prefs));
        }

        if (req.method === 'POST' && resource === 'ui-preferences') {
          assertLocalJsonFeedbackRequest(req);
          const parentKey = String(req.headers['x-parent-key'] || '');
          const auth = await store.verifyFamilyParentKey(familyId, parentKey);
          if (!auth.exists) {
            return sendJson(res, 404, { ok: false, error: 'Family not found' });
          }
          if (!auth.verified) {
            return sendJson(res, 403, { ok: false, error: 'Valid X-Parent-Key header required' });
          }
          const body = await readJsonBody(req);
          const { patch, error } = validateUiPreferencesPatch(body);
          if (error) {
            return sendJson(res, 400, { ok: false, error });
          }
          const saved = store.saveFamilyUiPreferences(familyId, patch);
          return sendJson(res, 200, { ok: true, preferences: saved });
        }

        if (req.method === 'POST' && resource === 'community-feedback') {
          assertLocalJsonFeedbackRequest(req);
          const parentKey = String(req.headers['x-parent-key'] || '');
          const auth = await store.verifyFamilyParentKey(familyId, parentKey);
          if (!auth.exists) {
            return sendJson(res, 404, { ok: false, error: 'Family not found' });
          }
          if (!auth.verified) {
            return sendJson(res, 403, {
              ok: false,
              error: 'フィードバックの送信には保護者専用ポータルの認証が必要です。',
            });
          }
          const body = await readJsonBody(req);
          const clientIp = req.socket?.remoteAddress || '127.0.0.1';
          const saved = await communityFbStore.submit(body, {
            clientIp,
            familyId,
            nowIso: new Date().toISOString(),
          });
          if (!saved.ok) {
            if (saved.spam) {
              return sendJson(res, 202, { ok: true, accepted: true, messageJa: 'ご意見を受け付けました。' });
            }
            return sendJson(res, saved.statusCode || 400, { ok: false, error: saved.error });
          }
          return sendJson(res, 201, {
            ok: true,
            id: saved.item.id,
            status: saved.item.status,
            messageJa: 'ご意見ありがとうございます！大切に確認いたします。',
          });
        }

        if (req.method === 'GET' && resource === 'learner-sync') {
          const found = store.getFamilySharedSync(familyId);
          if (!found.exists) {
            return sendJson(res, 404, { ok: false, error: 'Family not found' });
          }
          if (!found.sync) {
            return sendJson(res, 200, {
              ok: true,
              hasData: false,
              revision: 0,
              updatedAt: null,
              state: null,
            });
          }
          const hydrated = hydrateLearnerState(found.sync.state, {
            defaultDesignCandidate: getDefaultDesignSlug(),
            todayDateKey: resolvePreservedDailyDateKey(found.sync.state),
          });
          return sendJson(res, 200, {
            ok: true,
            hasData: true,
            revision: found.sync.revision,
            updatedAt: found.sync.updatedAt,
            state: hydrated,
          });
        }

        if (req.method === 'POST' && resource === 'learner-sync') {
          assertLocalJsonFeedbackRequest(req);
          const body = await readJsonBody(req);
          if (!isPlainObject(body) || !isPlainObject(body.state)) {
            return sendJson(res, 400, { ok: false, error: 'state object is required' });
          }
          const rawBaseRev = body.baseRevision;
          const hasValidBaseRev = Number.isInteger(rawBaseRev) && rawBaseRev >= 0;
          if (rawBaseRev !== undefined && rawBaseRev !== null && !hasValidBaseRev) {
            return sendJson(res, 400, { ok: false, error: 'baseRevision must be a non-negative integer' });
          }
          const parentKey = String(req.headers['x-parent-key'] || '').trim();
          let isParentAuthorized = false;
          if (parentKey) {
            const auth = await store.verifyFamilyParentKey(familyId, parentKey);
            if (!auth.exists) {
              return sendJson(res, 404, { ok: false, error: 'Family not found' });
            }
            if (!auth.verified) {
              return sendJson(res, 403, { ok: false, error: 'Invalid X-Parent-Key header' });
            }
            isParentAuthorized = true;
          } else if (!hasValidBaseRev) {
            return sendJson(res, 400, {
              ok: false,
              error: 'baseRevision is required for unprivileged learner sync',
            });
          }
          const baseRevision = hasValidBaseRev ? rawBaseRev : null;
          const nowIso = new Date().toISOString();
          const utcDate = nowIso.slice(0, 10);
          const hydrated = hydrateLearnerState(body.state, {
            defaultDesignCandidate: getDefaultDesignSlug(),
            todayDateKey: resolvePreservedDailyDateKey(body.state, utcDate),
          });
          const foundExisting = store.getFamilySharedSync(familyId);
          if (!foundExisting.exists) {
            return sendJson(res, 404, { ok: false, error: 'Family not found' });
          }
          const existingHydrated = foundExisting.sync?.state
            ? hydrateLearnerState(foundExisting.sync.state, {
                defaultDesignCandidate: getDefaultDesignSlug(),
                todayDateKey: resolvePreservedDailyDateKey(foundExisting.sync.state, utcDate),
              })
            : null;
          const dailyKidCoinsUsed = isParentAuthorized
            ? 0
            : store.getFamilyKidCoinBudgetUsed(familyId, utcDate);
          const { state: authorizedState, coinGain, adjusted } = enforceLearnerSyncAuthority({
            incomingState: hydrated,
            existingState: existingHydrated,
            isParentAuthorized,
            dailyKidCoinsUsed,
            defaultDesignCandidate: getDefaultDesignSlug(),
            utcDate,
          });
          const saved = store.saveFamilySharedSync(familyId, authorizedState, {
            baseRevision,
            nowIso,
            kidCoinGain: isParentAuthorized ? 0 : coinGain,
            isParentAuthorized,
            todayDateKey: resolvePreservedDailyDateKey(authorizedState, utcDate),
          });
          if (!saved.exists) {
            return sendJson(res, 404, { ok: false, error: 'Family not found' });
          }
          if (saved.conflict) {
            return sendJson(res, 409, {
              ok: false,
              conflict: true,
              error: 'Stale learner sync revision',
              revision: saved.revision,
              updatedAt: saved.updatedAt,
              state: saved.state,
            });
          }
          if (Array.isArray(saved.analyticsEvents) && saved.analyticsEvents.length > 0) {
            aggMetricsStore.ingestEvents(saved.analyticsEvents, {
              dayKey: resolvePreservedDailyDateKey(authorizedState, utcDate),
            });
          }
          return sendJson(res, 200, {
            ok: true,
            adjusted: Boolean(adjusted),
            revision: saved.revision,
            updatedAt: saved.updatedAt,
            state: saved.state,
          });
        }
      }

      if (req.method === 'GET' && pathname === '/api/learner-sync') {
        const synced = store.getSharedSync();
        if (!synced) {
          return sendJson(res, 200, { ok: true, hasData: false, revision: 0, updatedAt: null, state: null });
        }
        const hydrated = hydrateLearnerState(synced.state, {
          defaultDesignCandidate: getDefaultDesignSlug(),
          todayDateKey: resolvePreservedDailyDateKey(synced.state),
        });
        return sendJson(res, 200, {
          ok: true,
          hasData: true,
          revision: synced.revision,
          updatedAt: synced.updatedAt,
          state: hydrated,
        });
      }

      if (req.method === 'POST' && pathname === '/api/learner-sync') {
        assertLocalJsonFeedbackRequest(req);
        const body = await readJsonBody(req);
        if (!isPlainObject(body) || !isPlainObject(body.state)) {
          return sendJson(res, 400, { ok: false, error: 'state object is required' });
        }
        const baseRevision =
          Number.isInteger(body.baseRevision) && body.baseRevision >= 0 ? body.baseRevision : null;
        const hydrated = hydrateLearnerState(body.state, {
          defaultDesignCandidate: getDefaultDesignSlug(),
          todayDateKey: resolvePreservedDailyDateKey(body.state),
        });
        const saved = store.saveSharedSync(hydrated, { baseRevision });
        if (saved.conflict) {
          return sendJson(res, 409, {
            ok: false,
            conflict: true,
            error: 'Stale learner sync revision',
            revision: saved.revision,
            updatedAt: saved.updatedAt,
            state: saved.state,
          });
        }
        return sendJson(res, 200, {
          ok: true,
          revision: saved.revision,
          updatedAt: saved.updatedAt,
          state: saved.state,
        });
      }

      // In-App Region Feedback & Autonomous Implementation / EGM / Publish Pipeline
      if (req.method === 'GET' && pathname === '/api/feedback') {
        const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
        if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
          return sendJson(res, 403, { ok: false, error: 'Cross-site requests to feedback endpoints are forbidden' });
        }
        const active = fbStore.getActiveItem();
        return sendJson(res, 200, {
          ok: true,
          buildId,
          csrfToken: feedbackCsrfToken,
          dispatcherConfigured: fbDispatcher.isConfigured(),
          activeId: active ? active.id : null,
          items: fbStore.list(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/feedback') {
        assertBrowserCsrf(req);
        const body = await readJsonBody(req);
        const created = fbStore.create(body);
        if (!reloadScheduled && !deferredKickTimer) {
          void fbDispatcher.kick();
        }
        const latest = fbStore.getById(created.id) || created;
        return sendJson(res, 201, {
          ok: true,
          buildId,
          csrfToken: feedbackCsrfToken,
          dispatcherConfigured: fbDispatcher.isConfigured(),
          item: latest,
          items: fbStore.list(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/feedback/publish-reload') {
        assertLoopbackOnly(req);
        assertLocalJsonFeedbackRequest(req);
        const body = await readJsonBody(req);
        const feedbackId = typeof body?.feedbackId === 'string' ? body.feedbackId.trim() : '';
        const bearerToken = extractBearerToken(req);
        if (!feedbackId || !fbStore.verifyWorkerToken(feedbackId, bearerToken)) {
          return sendJson(res, 403, { ok: false, error: 'Unauthorized publish-reload request' });
        }
        const item = fbStore.getById(feedbackId);
        if (!item || item.status !== 'published' || item.egmVerdict !== 'PASS' || !item.commitSha) {
          return sendJson(res, 409, {
            ok: false,
            error: 'Feedback item must be published with EGM PASS and commitSha before publish-reload',
          });
        }
        if (
          typeof body?.commitSha === 'string' &&
          body.commitSha.trim() &&
          body.commitSha.trim() !== item.commitSha
        ) {
          return sendJson(res, 409, {
            ok: false,
            error: 'commitSha does not match published feedback record',
          });
        }
        if (deferredKickTimer) {
          clearTimeout(deferredKickTimer);
          deferredKickTimer = null;
        }
        const willReload = typeof onPublishReload === 'function' && !reloadScheduled;
        if (willReload) {
          reloadScheduled = true;
          res.once('finish', () => {
            setTimeout(() => {
              try {
                onPublishReload();
              } catch {
                reloadScheduled = false;
              }
            }, 30);
          });
        }
        return sendJson(res, 200, {
          ok: true,
          reloading: willReload,
          buildId,
        });
      }

      if (req.method === 'POST' && pathname.startsWith('/api/feedback/') && pathname.endsWith('/status')) {
        assertLoopbackOnly(req);
        assertLocalJsonFeedbackRequest(req);
        let id;
        try {
          id = decodeURIComponent(pathname.slice('/api/feedback/'.length, -'/status'.length));
        } catch {
          return sendJson(res, 400, { ok: false, error: 'Invalid feedback ID encoding' });
        }
        const bearerToken = extractBearerToken(req);
        if (!fbStore.verifyWorkerToken(id, bearerToken)) {
          return sendJson(res, 403, { ok: false, error: 'Unauthorized feedback status update' });
        }
        const body = await readJsonBody(req);
        const updated = fbStore.updateStatus(id, body);
        if (updated.status === 'failed') {
          void fbDispatcher.kick();
        } else if (updated.status === 'published') {
          if (typeof onPublishReload === 'function') {
            // Defer next-item dispatch to freshly reloaded worker so reload never interrupts CreateConversation
            scheduleDeferredKickFallback();
          } else {
            void fbDispatcher.kick();
          }
        }
        return sendJson(res, 200, {
          ok: true,
          item: updated,
        });
      }

      if (req.method === 'POST' && pathname.startsWith('/api/feedback/') && pathname.endsWith('/retry')) {
        assertBrowserCsrf(req);
        let id;
        try {
          id = decodeURIComponent(pathname.slice('/api/feedback/'.length, -'/retry'.length));
        } catch {
          return sendJson(res, 400, { ok: false, error: 'Invalid feedback ID encoding' });
        }
        await readJsonBody(req);
        const requeued = fbStore.requeue(id);
        if (!reloadScheduled && !deferredKickTimer) {
          void fbDispatcher.kick();
        }
        const latest = fbStore.getById(requeued.id) || requeued;
        return sendJson(res, 200, {
          ok: true,
          item: latest,
          items: fbStore.list(),
        });
      }

      if (req.method === 'POST' && pathname.startsWith('/api/feedback/') && pathname.endsWith('/cancel')) {
        assertBrowserCsrf(req);
        let id;
        try {
          id = decodeURIComponent(pathname.slice('/api/feedback/'.length, -'/cancel'.length));
        } catch {
          return sendJson(res, 400, { ok: false, error: 'Invalid feedback ID encoding' });
        }
        const body = await readJsonBody(req);
        const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim() : undefined;
        const cancelled = fbStore.cancel(id, reason);
        if (!reloadScheduled && !deferredKickTimer) {
          void fbDispatcher.kick();
        }
        return sendJson(res, 200, {
          ok: true,
          item: cancelled,
          items: fbStore.list(),
        });
      }

      // Page routes & static files (including allowlisted /src/domain/*.js and /src/data/*.js)
      if (req.method === 'GET') {
        const bareFamilyMatch = pathname.match(/^\/f\/([a-z0-9]{10,32})\/?$/);
        if (bareFamilyMatch && isValidFamilyId(bareFamilyMatch[1])) {
          res.writeHead(302, {
            Location: `/f/${bareFamilyMatch[1]}/kid`,
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store',
          });
          res.end();
          return;
        }
        const extraHeaders =
          pathname === '/admin/feedback' ||
          pathname === '/admin/feedback/' ||
          pathname === '/admin/feedback.html' ||
          pathname === '/admin-feedback.html' ||
          pathname === '/admin/metrics' ||
          pathname === '/admin/metrics/' ||
          pathname === '/admin/metrics.html' ||
          pathname === '/admin-metrics.html'
            ? {
                'Referrer-Policy': 'no-referrer',
                'Cache-Control': 'no-store',
                'X-Robots-Tag': 'noindex, nofollow',
              }
            : pathname === '/parent' ||
          pathname === '/parent.html' ||
          /^\/f\/[a-z0-9]{10,32}\/(parent|design-review)\/?$/.test(pathname)
            ? { 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' }
            : /^\/f\/[a-z0-9]{10,32}\/kid\/?$/.test(pathname)
              ? {
                  'Referrer-Policy': 'no-referrer',
                  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
                }
              : pathname.startsWith('/f/')
                ? { 'Referrer-Policy': 'no-referrer' }
                : {};
        return serveStaticFile(res, pathname, extraHeaders);
      }

      sendJson(res, 405, { error: 'Method Not Allowed' });
    } catch (err) {
      if (err?.aborted || res.writableEnded || res.destroyed) {
        return;
      }
      const code = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;
      const extraHeaders = err?.closeConnection || code === 413 ? { Connection: 'close' } : {};
      const publicError = code >= 500 ? 'Internal Server Error' : err?.message || 'Request Failed';
      sendJson(
        res,
        code,
        {
          ok: false,
          error: publicError,
          ...(code < 500 && typeof err?.code === 'string' && err.code ? { code: err.code } : {}),
        },
        extraHeaders
      );
    }
  });

  return {
    server,
    store,
    metricsStore: aggMetricsStore,
    feedbackStore: fbStore,
    feedbackDispatcher: fbDispatcher,
    feedbackCsrfToken,
  };
}
