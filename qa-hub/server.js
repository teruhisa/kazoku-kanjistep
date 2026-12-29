/**
 * Separate QA Issues Tracker Server (`http://127.0.0.1:3457`).
 *
 * Tracks QA rounds, human review pass decisions (Flag for Fix vs Skip),
 * learned preference profile for Round 2+ auto-flagging, per-issue fix subagent
 * progress, and Elephant-Goldfish Model (EGM) verification verdicts.
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUND_1_ISSUES } from './seedRound1Issues.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_FILE = path.join(DATA_DIR, 'qa-tracker.json');

fs.mkdirSync(DATA_DIR, { recursive: true });

function loadOrInitDb() {
  if (fs.existsSync(DB_FILE)) {
    try {
      return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    } catch {
      // fall through to seed
    }
  }
  const initial = {
    schemaVersion: 'qa-hub.v1',
    targetAppUrl: 'http://127.0.0.1:3456',
    finalist: {
      slug: 'pencil-workbench',
      name: 'Finalist B — Dual-Pane iPad Pencil Workbench',
      notes: [
        "Reading: always have learners type (don't show 4 options up front); provide a separate 4-option Hint Mode to reduce difficulty.",
        'Stroke order: always animate sequentially in reading order (1st kanji, then 2nd kanji).',
        "Grading: show teacher's example behind learner's strokes in a faded color to demonstrate recommended writing style.",
      ],
    },
    currentRound: 1,
    round1ReviewSubmitted: false,
    round1SubmittedAt: null,
    learnedPreferences: null,
    rounds: [
      {
        round: 1,
        mode: 'human_review',
        startedAt: new Date().toISOString(),
        summary: '3 parallel QA subagents (Product & Curriculum, Correctness & Engine, Live Browser & Usability) audited pencil-workbench.',
      },
    ],
    issues: ROUND_1_ISSUES.map((it) => ({
      ...it,
      status: 'open', // open | flagged | skipped | fixing | egm_review | verified
      decision: null, // 'flag' | 'skip' | null
      decisionSource: null, // 'human' | 'auto_preference'
      humanNote: '',
      fixSubagentId: null,
      fixSummary: null,
      fixCommit: null,
      egmReview: null, // { verdict: 'PASS'|'FAIL', reviewers: [...], summary }
      updatedAt: new Date().toISOString(),
    })),
  };
  saveDb(initial);
  return initial;
}

function saveDb(db) {
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(db, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, DB_FILE);
}

/**
 * Derives a transparent, deterministic preference profile from Round 1 human decisions
 * so Round 2+ QA issues can be auto-flagged consistently with what the user values.
 */
function computeLearnedPreferences(issues) {
  const round1 = issues.filter((i) => i.round === 1);
  const flagged = round1.filter((i) => i.decision === 'flag');
  const skipped = round1.filter((i) => i.decision === 'skip');

  const countBy = (list, key) => {
    const out = {};
    for (const item of list) {
      const val = item[key];
      out[val] = (out[val] || 0) + 1;
    }
    return out;
  };

  const categories = [...new Set(round1.map((i) => i.category))];
  const severities = ['Critical', 'High', 'Medium', 'Low'];
  const areas = [...new Set(round1.map((i) => i.area))];

  const calcRates = (keys, field) => {
    const res = {};
    for (const k of keys) {
      const f = flagged.filter((i) => i[field] === k).length;
      const s = skipped.filter((i) => i[field] === k).length;
      const total = f + s;
      res[k] = {
        flagged: f,
        skipped: s,
        flagRate: total > 0 ? Math.round((f / total) * 100) / 100 : null,
      };
    }
    return res;
  };

  const categoryPrefs = calcRates(categories, 'category');
  const severityPrefs = calcRates(severities, 'severity');
  const areaPrefs = calcRates(areas, 'area');

  const preferredCategories = Object.entries(categoryPrefs)
    .filter(([, v]) => v.flagRate !== null && v.flagRate >= 0.5)
    .map(([k]) => k);
  const deprioritizedCategories = Object.entries(categoryPrefs)
    .filter(([, v]) => v.flagRate !== null && v.flagRate < 0.5)
    .map(([k]) => k);

  const preferredSeverities = Object.entries(severityPrefs)
    .filter(([, v]) => v.flagRate !== null && v.flagRate >= 0.5)
    .map(([k]) => k);

  const humanNotes = round1
    .filter((i) => i.humanNote && i.humanNote.trim())
    .map((i) => ({ id: i.id, decision: i.decision, note: i.humanNote.trim() }));

  return {
    derivedAt: new Date().toISOString(),
    round1FlaggedCount: flagged.length,
    round1SkippedCount: skipped.length,
    categoryPrefs,
    severityPrefs,
    areaPrefs,
    preferredCategories,
    deprioritizedCategories,
    preferredSeverities,
    humanNotes,
    flaggedByArea: countBy(flagged, 'area'),
    skippedByArea: countBy(skipped, 'area'),
  };
}

let db = loadOrInitDb();

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;

    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      fs.createReadStream(path.join(PUBLIC_DIR, 'index.html')).pipe(res);
      return;
    }

    if (req.method === 'GET' && p === '/api/tracker') {
      return sendJson(res, 200, db);
    }

    // Update human decision (flag / skip / reset + note) for a single issue
    if (req.method === 'POST' && p.startsWith('/api/issues/') && p.endsWith('/decision')) {
      const id = decodeURIComponent(p.slice('/api/issues/'.length, -'/decision'.length));
      const issue = db.issues.find((i) => i.id === id);
      if (!issue) return sendJson(res, 404, { error: `Issue ${id} not found` });
      const body = await readBody(req);
      if (body.decision === 'flag' || body.decision === 'skip' || body.decision === null) {
        issue.decision = body.decision;
        issue.decisionSource = body.decision ? 'human' : null;
        if (issue.status === 'open' || issue.status === 'flagged' || issue.status === 'skipped') {
          issue.status = body.decision === 'flag' ? 'flagged' : body.decision === 'skip' ? 'skipped' : 'open';
        }
      }
      if (typeof body.humanNote === 'string') {
        issue.humanNote = body.humanNote.slice(0, 600);
      }
      issue.updatedAt = new Date().toISOString();
      saveDb(db);
      return sendJson(res, 200, { ok: true, issue, tracker: db });
    }

    // Bulk decision helper for convenience during human review pass
    if (req.method === 'POST' && p === '/api/issues/bulk-decision') {
      const body = await readBody(req);
      const { mode } = body;
      const now = new Date().toISOString();
      for (const issue of db.issues) {
        if (issue.round !== db.currentRound) continue;
        if (issue.status === 'verified' || issue.status === 'fixing') continue;
        if (mode === 'flag_critical_high') {
          if (issue.severity === 'Critical' || issue.severity === 'High') {
            issue.decision = 'flag';
            issue.decisionSource = 'human';
            issue.status = 'flagged';
            issue.updatedAt = now;
          }
        } else if (mode === 'flag_product_expectations') {
          if (issue.category === 'Product Expectation') {
            issue.decision = 'flag';
            issue.decisionSource = 'human';
            issue.status = 'flagged';
            issue.updatedAt = now;
          }
        } else if (mode === 'flag_all') {
          issue.decision = 'flag';
          issue.decisionSource = 'human';
          issue.status = 'flagged';
          issue.updatedAt = now;
        } else if (mode === 'skip_unreviewed') {
          if (!issue.decision) {
            issue.decision = 'skip';
            issue.decisionSource = 'human';
            issue.status = 'skipped';
            issue.updatedAt = now;
          }
        } else if (mode === 'reset') {
          issue.decision = null;
          issue.decisionSource = null;
          issue.status = 'open';
          issue.updatedAt = now;
        }
      }
      saveDb(db);
      return sendJson(res, 200, { ok: true, tracker: db });
    }

    // Submit Round 1 Human Review -> locks decisions & derives learned preference profile
    if (req.method === 'POST' && p === '/api/review/submit') {
      const now = new Date().toISOString();
      // Any unreviewed items in Round 1 default to skipped upon explicit Submit
      for (const issue of db.issues) {
        if (issue.round === 1 && !issue.decision) {
          issue.decision = 'skip';
          issue.decisionSource = 'human';
          issue.status = 'skipped';
          issue.updatedAt = now;
        }
      }
      db.round1ReviewSubmitted = true;
      db.round1SubmittedAt = now;
      db.learnedPreferences = computeLearnedPreferences(db.issues);
      saveDb(db);
      return sendJson(res, 200, { ok: true, tracker: db });
    }

    // Update fix/EGM progress (called by orchestrator during fix + EGM loop)
    if (req.method === 'POST' && p.startsWith('/api/issues/') && p.endsWith('/progress')) {
      const id = decodeURIComponent(p.slice('/api/issues/'.length, -'/progress'.length));
      const issue = db.issues.find((i) => i.id === id);
      if (!issue) return sendJson(res, 404, { error: `Issue ${id} not found` });
      const body = await readBody(req);
      for (const k of ['status', 'fixSubagentId', 'fixSummary', 'fixCommit', 'egmReview']) {
        if (body[k] !== undefined) issue[k] = body[k];
      }
      issue.updatedAt = new Date().toISOString();
      saveDb(db);
      return sendJson(res, 200, { ok: true, issue });
    }

    // Append a new QA Round (Round 2+ auto-flagging loop)
    if (req.method === 'POST' && p === '/api/rounds') {
      const body = await readBody(req);
      const nextRound = (db.currentRound || 1) + 1;
      db.currentRound = nextRound;
      db.rounds.push({
        round: nextRound,
        mode: 'auto_preference',
        startedAt: new Date().toISOString(),
        summary: body.summary || `Round ${nextRound} automated QA + preference-guided auto-flagging`,
      });
      if (Array.isArray(body.issues)) {
        for (const it of body.issues) {
          db.issues.push({
            ...it,
            round: nextRound,
            updatedAt: new Date().toISOString(),
          });
        }
      }
      saveDb(db);
      return sendJson(res, 200, { ok: true, tracker: db });
    }

    sendJson(res, 404, { error: 'Not Found' });
  } catch (err) {
    sendJson(res, err.statusCode || 500, { error: err.message || 'Internal Error' });
  }
});

const PORT = Number(process.env.QA_HUB_PORT || 3457);
server.listen(PORT, '127.0.0.1', () => {
  console.log(`QA Issues Tracker running at http://127.0.0.1:${PORT}`);
});
