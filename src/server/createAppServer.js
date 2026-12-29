/**
 * Thin Static + Design-Studio + Stateless SDUI HTTP Server (`createAppServer`).
 *
 * Zero external dependencies.
 *  - Serves `public/` plus strictly allowlisted read-only `/src/domain/*.js` and `/src/data/*.js`
 *    (blocking `/src/server/*`, `/data/*`, dotfiles, and traversal with 404).
 *  - Persists ONLY `data/design-selection.json` via `FileStateStore` (zero `learner-state.json` I/O).
 *  - Exposes `/api/health`, `/api/design-candidates`, `/api/design-selection`, `/api/kanji-strokes/:char`,
 *    and strictly stateless `/api/state` + `/api/command` endpoints.
 */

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
import { hydrateLearnerState } from '../domain/stateHydrator.js';
import { applyCommand } from '../domain/commandDispatcher.js';
import { buildSduiPayload } from '../domain/sduiPresenter.js';
import {
  DEFAULT_DESIGN_CANDIDATE_SLUG,
  DESIGN_CANDIDATES,
  isFinalistSlug,
  SCORING_RUBRIC,
  TOP_THREE_CANDIDATES,
} from '../data/designCandidates.js';
import { FileStateStore } from './stateStore.js';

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
});

const MAX_JSON_BODY_BYTES = 512 * 1024;
const MAX_OVERSIZED_DRAIN_BYTES = 4 * 1024 * 1024;
const OVERSIZED_DRAIN_GRACE_MS = 150;
const REQUEST_BASE_ORIGIN = 'http://127.0.0.1';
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
  if (decoded === '/prototypes' || decoded === '/prototypes.html') {
    return path.join(PUBLIC_DIR, 'prototypes.html');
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

function serveStaticFile(res, rawPathname) {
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
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    stream.pipe(res);
  });
}

export function createAppServer({ dataDir = path.join(ROOT_DIR, 'data') } = {}) {
  const store = new FileStateStore(dataDir);

  function getDefaultDesignSlug() {
    const savedSlug = store.getDesignSelection()?.candidateSlug;
    return isFinalistSlug(savedSlug) ? savedSlug : DEFAULT_DESIGN_CANDIDATE_SLUG;
  }

  const server = http.createServer(async (req, res) => {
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
          app: 'jyouyou-kanji-learner',
          dataset: getMextDatasetMeta(),
        });
      }

      // Stateless SDUI State endpoint (supports optional ?design=&grade=&mode= overrides)
      if (req.method === 'GET' && pathname === '/api/state') {
        let state = hydrateLearnerState(null, { defaultDesignCandidate: getDefaultDesignSlug() });
        const previewDesign = url.searchParams.get('design');
        const previewGrade = url.searchParams.get('grade');
        const previewMode = url.searchParams.get('mode');
        if (previewDesign || previewGrade || previewMode) {
          state = { ...state };
          if (previewDesign) {
            state.designCandidate = isFinalistSlug(previewDesign)
              ? previewDesign
              : getDefaultDesignSlug();
          }
          if (previewGrade || previewMode) {
            state = startSession(state, {
              grade: previewGrade ? clampElementaryGrade(previewGrade) : state.grade,
              mode: previewMode === 'writing' ? 'writing' : previewMode === 'reading' ? 'reading' : state.mode,
              source: 'curriculum',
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
        const body = await readJsonBody(req);
        if (!isPlainObject(body) || typeof body.command !== 'string') {
          return sendJson(res, 400, { error: 'Missing required string field: command' });
        }
        if (body.payload !== undefined && !isPlainObject(body.payload)) {
          return sendJson(res, 400, { error: 'Invalid command payload: must be a plain object' });
        }
        const baseState = hydrateLearnerState(body.state, {
          defaultDesignCandidate: getDefaultDesignSlug(),
        });
        const nextState = applyCommand(baseState, body.command, body.payload ?? {});
        return sendJson(res, 200, {
          ...buildSduiPayload(nextState),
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
          return sendJson(res, 404, { error: `No stroke data found for '${char}'` });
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

      // Page routes & static files (including allowlisted /src/domain/*.js and /src/data/*.js)
      if (req.method === 'GET') {
        return serveStaticFile(res, pathname);
      }

      sendJson(res, 405, { error: 'Method Not Allowed' });
    } catch (err) {
      if (err?.aborted || res.writableEnded || res.destroyed) {
        return;
      }
      const code = err?.statusCode || 500;
      const extraHeaders = err?.closeConnection || code === 413 ? { Connection: 'close' } : {};
      sendJson(
        res,
        code,
        { ok: false, error: err?.message || 'Internal Server Error' },
        extraHeaders
      );
    }
  });

  return { server, store };
}
