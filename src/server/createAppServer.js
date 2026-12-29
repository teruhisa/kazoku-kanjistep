/**
 * Thin Command-Dispatcher HTTP Server (`createAppServer`).
 *
 * Zero external dependencies. Serves static assets under `public/`, exposes the
 * locked `uibuilder.v1` SDUI contract (`/api/state`, `/api/command`), KanjiVG
 * stroke data (`/api/kanji-strokes/:char`), and the 10-to-3 Design Prototype
 * Studio selection endpoints (`/api/design-candidates`, `/api/design-selection`).
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clampElementaryGrade,
  getMextDatasetMeta,
  getStrokeDataForChar,
  isValidElementaryGrade,
} from '../domain/curriculum.js';
import {
  activateHint,
  advanceToNextItem,
  createInitialAppState,
  giveUpCurrentItem,
  skipCurrentItem,
  startSession,
  submitReadingAnswer,
  submitWritingAttempt,
} from '../domain/sessionEngine.js';
import { buildSduiPayload } from '../domain/sduiPresenter.js';
import {
  DESIGN_CANDIDATES,
  getCandidateBySlug,
  SCORING_RUBRIC,
  TOP_THREE_CANDIDATES,
} from '../data/designCandidates.js';
import { FileStateStore } from './stateStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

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

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 512 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(res, filePath) {
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(PUBLIC_DIR) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(resolved).pipe(res);
}

function applyCommand(state, command, payload = {}) {
  switch (command) {
    case 'select_grade': {
      if (!isValidElementaryGrade(payload.grade)) {
        const err = new Error('Grade must be an integer between 1 and 6 (middle school excluded for MVP).');
        err.statusCode = 400;
        throw err;
      }
      return startSession(state, {
        grade: Number(payload.grade),
        mode: state.mode,
        source: 'curriculum',
      });
    }
    case 'set_mode': {
      const mode = payload.mode === 'writing' ? 'writing' : 'reading';
      return startSession(state, {
        grade: state.grade,
        mode,
        source: payload.source === 'reinforcement' ? 'reinforcement' : 'curriculum',
      });
    }
    case 'start_session': {
      return startSession(state, {
        grade: payload.grade != null ? clampElementaryGrade(payload.grade) : state.grade,
        mode: payload.mode === 'writing' ? 'writing' : payload.mode === 'reading' ? 'reading' : state.mode,
        source: payload.source === 'reinforcement' ? 'reinforcement' : 'curriculum',
      });
    }
    case 'start_reinforcement': {
      return startSession(state, {
        grade: payload.grade != null ? clampElementaryGrade(payload.grade) : state.grade,
        mode: payload.mode === 'writing' ? 'writing' : payload.mode === 'reading' ? 'reading' : state.mode,
        source: 'reinforcement',
      });
    }
    case 'activate_hint':
      return activateHint(state);
    case 'submit_reading':
      return submitReadingAnswer(state, payload.answer ?? '');
    case 'submit_writing':
      return submitWritingAttempt(state, {
        boxStrokes: payload.boxStrokes || [],
        selfApproved: Boolean(payload.selfApproved),
      });
    case 'give_up':
      return giveUpCurrentItem(state);
    case 'skip_item':
      return skipCurrentItem(state);
    case 'next_item':
      return advanceToNextItem(state);
    case 'set_design_candidate': {
      const candidate = getCandidateBySlug(payload.designCandidate);
      return { ...state, designCandidate: candidate.slug };
    }
    case 'set_hand_preference':
      return { ...state, handPreference: payload.handPreference === 'left' ? 'left' : 'right' };
    case 'set_pencil_only':
      return { ...state, pencilOnly: Boolean(payload.pencilOnly) };
    case 'reset_progress':
      return createInitialAppState({
        grade: state.grade,
        mode: state.mode,
        designCandidate: state.designCandidate,
        handPreference: state.handPreference,
        pencilOnly: state.pencilOnly,
      });
    default: {
      const err = new Error(`Unknown command: ${command}`);
      err.statusCode = 400;
      throw err;
    }
  }
}

export function createAppServer({ dataDir = path.join(ROOT_DIR, 'data') } = {}) {
  const store = new FileStateStore(dataDir);

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      // Health endpoint
      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          ok: true,
          app: 'jyouyou-kanji-learner',
          dataset: getMextDatasetMeta(),
        });
      }

      // SDUI State endpoint (supports stateless preview overrides for /prototypes iframes)
      if (req.method === 'GET' && pathname === '/api/state') {
        let state = store.getState();
        const previewDesign = url.searchParams.get('design');
        const previewGrade = url.searchParams.get('grade');
        const previewMode = url.searchParams.get('mode');
        if (previewDesign || previewGrade || previewMode) {
          state = { ...state };
          if (previewDesign) {
            state.designCandidate = getCandidateBySlug(previewDesign).slug;
          }
          if (previewGrade || previewMode) {
            state = startSession(state, {
              grade: previewGrade ? clampElementaryGrade(previewGrade) : state.grade,
              mode: previewMode === 'writing' ? 'writing' : previewMode === 'reading' ? 'reading' : state.mode,
              source: 'curriculum',
            });
          }
        }
        return sendJson(res, 200, buildSduiPayload(state));
      }

      // Thin Command Dispatcher
      if (req.method === 'POST' && pathname === '/api/command') {
        const body = await readJsonBody(req);
        if (!body || typeof body.command !== 'string') {
          return sendJson(res, 400, { error: 'Missing required string field: command' });
        }
        const nextState = applyCommand(store.getState(), body.command, body.payload || {});
        store.setState(nextState);
        return sendJson(res, 200, buildSduiPayload(nextState));
      }

      // KanjiVG stroke order data endpoint
      if (req.method === 'GET' && pathname.startsWith('/api/kanji-strokes/')) {
        const char = decodeURIComponent(pathname.slice('/api/kanji-strokes/'.length));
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
          activeDesignSlug: store.getState().designCandidate,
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
        const nextState = { ...store.getState(), designCandidate: valid.slug };
        store.setState(nextState);
        return sendJson(res, 200, {
          ok: true,
          selection: saved,
          activeDesign: valid,
          sdui: buildSduiPayload(nextState),
        });
      }

      // Page routes & static files
      if (req.method === 'GET') {
        if (pathname === '/' || pathname === '/index.html') {
          return serveStaticFile(res, path.join(PUBLIC_DIR, 'index.html'));
        }
        if (pathname === '/prototypes' || pathname === '/prototypes.html') {
          return serveStaticFile(res, path.join(PUBLIC_DIR, 'prototypes.html'));
        }
        const safeRel = pathname.replace(/^\/+/, '');
        return serveStaticFile(res, path.join(PUBLIC_DIR, safeRel));
      }

      sendJson(res, 405, { error: 'Method Not Allowed' });
    } catch (err) {
      const code = err.statusCode || 500;
      sendJson(res, code, { error: err.message || 'Internal Server Error' });
    }
  });

  return { server, store };
}
