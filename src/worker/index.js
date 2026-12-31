/**
 * Cloudflare Worker + SQLite Durable Object (`FamilySpaceDO`) entrypoint.
 *
 * Architecture:
 *  - One SQLite-backed Durable Object per family (`env.FAMILY_SPACE.getByName(familyId)`)
 *    providing strong-consistency optimistic-lock learner sync, parent-key auth, and UI prefs.
 *  - Root `/` serves the multi-family Landing Page (`landing.html`) where any family can
 *    generate isolated Kid iPad + Parent URLs & QR codes with zero registration.
 *  - Static assets (`public/**`, allowlisted `src/domain/*.js`, `src/data/*.js`) are served
 *    via `env.ASSETS`.
 */

import { DurableObject } from 'cloudflare:workers';
import {
  clampElementaryGrade,
  getMextDatasetMeta,
  getStrokeDataForChar,
} from '../domain/curriculum.js';
import { applyCommand } from '../domain/commandDispatcher.js';
import {
  generateCuteFamilyNickname,
  generateFamilyId,
  generateParentKey,
  isValidFamilyId,
  isValidParentKey,
  sanitizeFamilyName,
  sha256Hex,
  timingSafeEqualHex,
} from '../domain/familySpace.js';
import { buildSduiPayload } from '../domain/sduiPresenter.js';
import { startSession } from '../domain/sessionEngine.js';
import { hydrateLearnerState } from '../domain/stateHydrator.js';
import { toLocalDateKey } from '../domain/streakCalendar.js';
import { enforceLearnerSyncAuthority } from '../domain/syncAuthority.js';
import {
  APP_LOGO_CANDIDATES,
  COIN_ICON_OPTIONS,
  CORGI_NAME_OPTIONS,
  HOME_LAYOUT_OPTIONS,
  KANJI_DETAIL_STYLE_OPTIONS,
  PARENT_KANJI_LAYOUT_OPTIONS,
  TOP_THREE_APP_LOGOS,
  isValidAppLogoStyle,
  isValidCatName,
  isValidCoinIconStyle,
  isValidCorgiName,
  isValidEventMode,
  isValidHomeLayout,
  isValidKanjiDetailStyle,
  isValidParentKanjiLayout,
  sanitizeUiPreferences,
} from '../domain/uiPreferences.js';
import {
  DEFAULT_DESIGN_CANDIDATE_SLUG,
  DESIGN_CANDIDATES,
  isFinalistSlug,
  SCORING_RUBRIC,
  TOP_THREE_CANDIDATES,
} from '../data/designCandidates.js';

const MAX_JSON_BODY_BYTES = 512 * 1024;
const VERIFY_RATE_WINDOW_MS = 60_000;
const VERIFY_MAX_FAILURES_PER_WINDOW = 20;
const VERIFY_MAX_TRACKED_IPS = 256;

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

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function getClientIp(request) {
  const cfIp = (request?.headers?.get('cf-connecting-ip') || '').trim();
  if (cfIp) return cfIp.slice(0, 64);
  const xff = (request?.headers?.get('x-forwarded-for') || '').split(',')[0].trim();
  if (xff) return xff.slice(0, 64);
  return 'unknown';
}

function jsonResponse(payload, status = 200, extraHeaders = {}, isHttps = false) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...(isHttps ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    ...extraHeaders,
  };
  return new Response(JSON.stringify(payload), { status, headers });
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
    appLogoCandidates: APP_LOGO_CANDIDATES,
    topThreeAppLogos: TOP_THREE_APP_LOGOS,
    corgiNameOptions: CORGI_NAME_OPTIONS,
  };
}

function assertSameOriginJsonPost(request, requestUrl) {
  const secFetchSite = (request.headers.get('sec-fetch-site') || '').toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return jsonResponse({ ok: false, error: 'Cross-site requests are forbidden' }, 403);
  }
  const origin = request.headers.get('origin');
  if (origin) {
    try {
      const parsedOrigin = new URL(origin);
      if (parsedOrigin.origin.toLowerCase() !== requestUrl.origin.toLowerCase()) {
        return jsonResponse({ ok: false, error: 'Untrusted Origin header' }, 403);
      }
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid Origin header' }, 403);
    }
  } else {
    const referer = request.headers.get('referer');
    if (referer) {
      try {
        const parsedReferer = new URL(referer);
        if (parsedReferer.origin.toLowerCase() !== requestUrl.origin.toLowerCase()) {
          return jsonResponse({ ok: false, error: 'Untrusted Referer header' }, 403);
        }
      } catch {
        return jsonResponse({ ok: false, error: 'Invalid Referer header' }, 403);
      }
    }
  }
  const mediaType = (request.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return jsonResponse({ ok: false, error: 'Content-Type must be application/json' }, 415);
  }
  return null;
}

async function readBoundedJson(request, maxBytes = MAX_JSON_BODY_BYTES) {
  const declaredLen = Number(request.headers.get('content-length') || '');
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    return { errorResponse: jsonResponse({ ok: false, error: 'Request body too large' }, 413) };
  }
  if (!request.body) {
    return { body: {} };
  }
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { errorResponse: jsonResponse({ ok: false, error: 'Request body too large' }, 413) };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return { body: {} };
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    const text = new TextDecoder().decode(merged);
    return { body: JSON.parse(text) };
  } catch {
    return { errorResponse: jsonResponse({ ok: false, error: 'Invalid JSON payload' }, 400) };
  }
}

async function serveHtmlAsset(env, requestUrl, assetPath, extraHeaders = {}, method = 'GET') {
  const safeMethod = method === 'HEAD' ? 'HEAD' : 'GET';
  const assetReq = new Request(new URL(assetPath, requestUrl.origin).toString(), {
    method: safeMethod,
  });
  const res = await env.ASSETS.fetch(assetReq);
  if (!res.ok) {
    if (res.body) await res.body.cancel().catch(() => {});
    return new Response('Not Found', { status: 404 });
  }
  const headers = new Headers(res.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-cache');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'SAMEORIGIN');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Content-Security-Policy', HTML_CONTENT_SECURITY_POLICY);
  headers.set('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  if (requestUrl.protocol === 'https:') {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }
  if (safeMethod === 'HEAD') {
    if (res.body) await res.body.cancel().catch(() => {});
    return new Response(null, { status: 200, headers });
  }
  return new Response(res.body, { status: 200, headers });
}

export class FamilySpaceDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this._verifyFailuresByIp = new Map();
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS family_meta (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          family_id TEXT NOT NULL,
          family_name TEXT NOT NULL DEFAULT '',
          parent_key_hash TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS family_sync (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          revision INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT,
          state_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS family_ui_prefs (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          prefs_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS family_kid_budget (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          utc_date TEXT NOT NULL,
          coins_used INTEGER NOT NULL DEFAULT 0
        );
      `);
    });
  }

  _getMetaRow() {
    const rows = this.ctx.storage.sql
      .exec('SELECT family_id, family_name, parent_key_hash, created_at FROM family_meta WHERE id = 1')
      .toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  _getUiPreferencesSync() {
    const meta = this._getMetaRow();
    if (!meta) return { exists: false, preferences: null };
    const rows = this.ctx.storage.sql
      .exec('SELECT prefs_json FROM family_ui_prefs WHERE id = 1')
      .toArray();
    if (rows.length === 0) {
      return { exists: true, preferences: sanitizeUiPreferences(null) };
    }
    try {
      return { exists: true, preferences: sanitizeUiPreferences(JSON.parse(rows[0].prefs_json)) };
    } catch {
      return { exists: true, preferences: sanitizeUiPreferences(null) };
    }
  }

  _getSyncSync() {
    const meta = this._getMetaRow();
    if (!meta) return { exists: false, hasData: false, revision: 0, updatedAt: null, state: null };
    const rows = this.ctx.storage.sql
      .exec('SELECT revision, updated_at, state_json FROM family_sync WHERE id = 1')
      .toArray();
    if (rows.length === 0) {
      return { exists: true, hasData: false, revision: 0, updatedAt: null, state: null };
    }
    const row = rows[0];
    try {
      return {
        exists: true,
        hasData: true,
        revision: Number(row.revision) || 1,
        updatedAt: row.updated_at || null,
        state: JSON.parse(row.state_json),
      };
    } catch {
      return { exists: true, hasData: false, revision: 0, updatedAt: null, state: null };
    }
  }

  async initFamily({ familyId, familyName = '', parentKeyHash, nowIso = new Date().toISOString() }) {
    return this.ctx.storage.transactionSync(() => {
      const existing = this._getMetaRow();
      if (existing) {
        return { created: false };
      }
      const cleanName = sanitizeFamilyName(familyName);
      const defaultPrefs = sanitizeUiPreferences({ updatedAt: nowIso });
      this.ctx.storage.sql.exec(
        'INSERT INTO family_meta (id, family_id, family_name, parent_key_hash, created_at) VALUES (1, ?, ?, ?, ?)',
        familyId,
        cleanName,
        parentKeyHash,
        nowIso
      );
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO family_ui_prefs (id, prefs_json, updated_at) VALUES (1, ?, ?)',
        JSON.stringify(defaultPrefs),
        nowIso
      );
      return {
        created: true,
        familyId,
        familyName: cleanName,
        createdAt: nowIso,
      };
    });
  }

  async getInfo() {
    const meta = this._getMetaRow();
    if (!meta) return { exists: false };
    return {
      exists: true,
      familyId: meta.family_id,
      familyName: meta.family_name || '',
      createdAt: meta.created_at,
    };
  }

  _recordVerifyFailure(ipKey, now) {
    let list = this._verifyFailuresByIp.get(ipKey) || [];
    list = list.filter((ts) => now - ts < VERIFY_RATE_WINDOW_MS);
    list.push(now);
    this._verifyFailuresByIp.delete(ipKey);
    this._verifyFailuresByIp.set(ipKey, list);
    while (this._verifyFailuresByIp.size > VERIFY_MAX_TRACKED_IPS) {
      const oldestKey = this._verifyFailuresByIp.keys().next().value;
      if (oldestKey === undefined) break;
      this._verifyFailuresByIp.delete(oldestKey);
    }
  }

  async verifyParentKey(candidateKey, { clientIp = 'unknown', countFailure = true } = {}) {
    const meta = this._getMetaRow();
    if (!meta) return { exists: false, verified: false, rateLimited: false };

    const ipKey = String(clientIp || 'unknown').slice(0, 64);
    const now = Date.now();
    const recentFailures = (this._verifyFailuresByIp.get(ipKey) || []).filter(
      (ts) => now - ts < VERIFY_RATE_WINDOW_MS
    );
    if (recentFailures.length > 0) {
      this._verifyFailuresByIp.set(ipKey, recentFailures);
    } else {
      this._verifyFailuresByIp.delete(ipKey);
    }

    if (countFailure && recentFailures.length >= VERIFY_MAX_FAILURES_PER_WINDOW) {
      return { exists: true, verified: false, rateLimited: true };
    }

    if (!isValidParentKey(candidateKey) || !meta.parent_key_hash) {
      if (countFailure) this._recordVerifyFailure(ipKey, now);
      return { exists: true, verified: false, rateLimited: false };
    }
    const hash = await sha256Hex(candidateKey);
    const verified = timingSafeEqualHex(hash, String(meta.parent_key_hash));
    if (verified) {
      this._verifyFailuresByIp.delete(ipKey);
    } else if (countFailure) {
      this._recordVerifyFailure(ipKey, now);
    }
    return {
      exists: true,
      verified,
      rateLimited: false,
    };
  }

  async getUiPreferences() {
    return this._getUiPreferencesSync();
  }

  async saveUiPreferences(patch = {}, nowIso = new Date().toISOString()) {
    return this.ctx.storage.transactionSync(() => {
      const current = this._getUiPreferencesSync();
      if (!current.exists) return { exists: false, preferences: null };
      const merged = sanitizeUiPreferences({
        ...current.preferences,
        ...(isPlainObject(patch) ? patch : {}),
        updatedAt: nowIso,
      });
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO family_ui_prefs (id, prefs_json, updated_at) VALUES (1, ?, ?)',
        JSON.stringify(merged),
        nowIso
      );
      return { exists: true, preferences: merged };
    });
  }

  async getSync() {
    return this._getSyncSync();
  }

  _getKidCoinBudgetUsed(utcDate) {
    const rows = this.ctx.storage.sql
      .exec('SELECT utc_date, coins_used FROM family_kid_budget WHERE id = 1')
      .toArray();
    if (rows.length === 0 || rows[0].utc_date !== utcDate) return 0;
    const used = Number(rows[0].coins_used);
    return Number.isInteger(used) && used >= 0 ? used : 0;
  }

  async saveSync(
    state,
    { baseRevision = null, nowIso = new Date().toISOString(), isParentAuthorized = false } = {}
  ) {
    return this.ctx.storage.transactionSync(() => {
      const existing = this._getSyncSync();
      if (!existing.exists) return { exists: false, conflict: false };
      const currentRevision = existing.hasData ? existing.revision : 0;
      if (
        baseRevision !== null &&
        Number.isInteger(baseRevision) &&
        baseRevision >= 0 &&
        baseRevision !== currentRevision
      ) {
        return {
          exists: true,
          conflict: true,
          revision: currentRevision,
          updatedAt: existing.updatedAt,
          state: existing.state,
        };
      }
      const existingHydrated =
        existing.hasData && existing.state
          ? hydrateLearnerState(existing.state, {
              defaultDesignCandidate: DEFAULT_DESIGN_CANDIDATE_SLUG,
            })
          : null;
      const utcDate = String(nowIso || new Date().toISOString()).slice(0, 10);
      const dailyKidCoinsUsed = isParentAuthorized ? 0 : this._getKidCoinBudgetUsed(utcDate);
      const { state: authorizedState, coinGain, adjusted } = enforceLearnerSyncAuthority({
        incomingState: state,
        existingState: existingHydrated,
        isParentAuthorized,
        dailyKidCoinsUsed,
        defaultDesignCandidate: DEFAULT_DESIGN_CANDIDATE_SLUG,
      });
      if (!isParentAuthorized && coinGain > 0) {
        this.ctx.storage.sql.exec(
          'INSERT OR REPLACE INTO family_kid_budget (id, utc_date, coins_used) VALUES (1, ?, ?)',
          utcDate,
          dailyKidCoinsUsed + coinGain
        );
      }
      const nextRevision = currentRevision + 1;
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO family_sync (id, revision, updated_at, state_json) VALUES (1, ?, ?, ?)',
        nextRevision,
        nowIso,
        JSON.stringify(authorizedState)
      );
      return {
        exists: true,
        conflict: false,
        adjusted: Boolean(adjusted),
        revision: nextRevision,
        updatedAt: nowIso,
        state: authorizedState,
      };
    });
  }
}

export default {
  async fetch(request, env) {
    try {
      const url = new URL(request.url);
      const pathname = url.pathname;
      const isHttps = url.protocol === 'https:';
      const clientIp = getClientIp(request);
      const respondJson = (payload, status = 200, extraHeaders = {}) =>
        jsonResponse(payload, status, extraHeaders, isHttps);

      if (request.method === 'GET' && pathname === '/api/health') {
        return jsonResponse({
          ok: true,
          app: 'kazoku-kanjistep',
          runtime: 'cloudflare-workers',
          dataset: getMextDatasetMeta(),
        });
      }

      if (request.method === 'GET' && pathname === '/api/design-candidates') {
        return jsonResponse({
          rubric: SCORING_RUBRIC,
          allCandidates: DESIGN_CANDIDATES,
          topThree: TOP_THREE_CANDIDATES,
          activeDesignSlug: DEFAULT_DESIGN_CANDIDATE_SLUG,
          savedSelection: null,
        });
      }

      if (request.method === 'GET' && pathname.startsWith('/api/kanji-strokes/')) {
        let char;
        try {
          char = decodeURIComponent(pathname.slice('/api/kanji-strokes/'.length));
        } catch {
          return jsonResponse({ error: 'Invalid kanji character encoding' }, 400);
        }
        const strokes = getStrokeDataForChar(char);
        if (!strokes) {
          return jsonResponse({ error: `No stroke data found for '${char.slice(0, 8)}'` }, 404);
        }
        return jsonResponse(strokes, 200);
      }

      if (request.method === 'GET' && pathname === '/api/state') {
        let state = hydrateLearnerState(null, { defaultDesignCandidate: DEFAULT_DESIGN_CANDIDATE_SLUG });
        const previewDesign = url.searchParams.get('design');
        const previewGrade = url.searchParams.get('grade');
        const previewMode = url.searchParams.get('mode');
        const previewView = url.searchParams.get('view');
        if (previewDesign || previewGrade || previewMode || previewView) {
          state = { ...state };
          if (previewDesign) {
            state.designCandidate = isFinalistSlug(previewDesign)
              ? previewDesign
              : DEFAULT_DESIGN_CANDIDATE_SLUG;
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
        return jsonResponse({ ...buildSduiPayload(state), clientState: state }, 200);
      }

      if (request.method === 'POST' && pathname === '/api/command') {
        const csrfErr = assertSameOriginJsonPost(request, url);
        if (csrfErr) return csrfErr;
        const parsed = await readBoundedJson(request);
        if (parsed.errorResponse) return parsed.errorResponse;
        const body = parsed.body;
        if (!isPlainObject(body) || typeof body.command !== 'string') {
          return jsonResponse({ error: 'Missing required string field: command' }, 400);
        }
        if (body.payload !== undefined && !isPlainObject(body.payload)) {
          return jsonResponse({ error: 'Invalid command payload: must be a plain object' }, 400);
        }
        const todayDateKey = toLocalDateKey();
        const baseState = hydrateLearnerState(body.state, {
          defaultDesignCandidate: DEFAULT_DESIGN_CANDIDATE_SLUG,
          todayDateKey,
        });
        const nextState = applyCommand(baseState, body.command, body.payload ?? {}, { todayDateKey });
        return jsonResponse({ ...buildSduiPayload(nextState, { todayDateKey }), clientState: nextState }, 200);
      }

      // Create new isolated family space in its own SQLite Durable Object
      if (request.method === 'POST' && pathname === '/api/families') {
        const csrfErr = assertSameOriginJsonPost(request, url);
        if (csrfErr) return csrfErr;
        const parsed = await readBoundedJson(request);
        if (parsed.errorResponse) return parsed.errorResponse;
        // Zero PII: ignore any client-supplied personal name and auto-generate a cute hiragana nickname
        const familyName = generateCuteFamilyNickname();

        const parentKey = generateParentKey();
        const parentKeyHash = await sha256Hex(parentKey);
        const nowIso = new Date().toISOString();

        for (let attempt = 0; attempt < 5; attempt += 1) {
          const familyId = generateFamilyId();
          const stub = env.FAMILY_SPACE.getByName(familyId);
          const created = await stub.initFamily({ familyId, familyName, parentKeyHash, nowIso });
          if (created?.created) {
            console.log(JSON.stringify({ level: 'info', event: 'family_created', familyId }));
            return jsonResponse(
              {
                ok: true,
                familyId,
                familyName: created.familyName,
                parentKey,
                createdAt: created.createdAt,
                kidPath: `/f/${familyId}/kid`,
                parentPath: `/f/${familyId}/parent?k=${encodeURIComponent(parentKey)}`,
              },
              201
            );
          }
        }
        return jsonResponse({ ok: false, error: 'Failed to allocate unique family space' }, 500);
      }

      // Family-scoped API endpoints routed directly to the family's SQLite Durable Object
      const familyApiMatch = pathname.match(
        /^\/api\/f\/([a-z0-9]{10,32})\/(info|verify-parent|ui-preferences|learner-sync)$/
      );
      if (familyApiMatch && isValidFamilyId(familyApiMatch[1])) {
        const familyId = familyApiMatch[1];
        const resource = familyApiMatch[2];
        const stub = env.FAMILY_SPACE.getByName(familyId);

        if (request.method === 'GET' && resource === 'info') {
          const info = await stub.getInfo();
          if (!info.exists) {
            return jsonResponse({ ok: false, exists: false, error: 'Family not found' }, 404);
          }
          return jsonResponse({ ok: true, ...info }, 200);
        }

        if (request.method === 'POST' && resource === 'verify-parent') {
          const csrfErr = assertSameOriginJsonPost(request, url);
          if (csrfErr) return csrfErr;
          const parsed = await readBoundedJson(request);
          if (parsed.errorResponse) return parsed.errorResponse;
          const candidateKey =
            (isPlainObject(parsed.body) && typeof parsed.body.parentKey === 'string'
              ? parsed.body.parentKey
              : '') ||
            request.headers.get('x-parent-key') ||
            '';
          const result = await stub.verifyParentKey(candidateKey, { clientIp, countFailure: true });
          if (!result.exists) {
            return respondJson({ ok: false, exists: false, error: 'Family not found' }, 404);
          }
          if (result.rateLimited) {
            console.warn(JSON.stringify({ level: 'warn', event: 'parent_verify_rate_limited', familyId }));
            return respondJson(
              { ok: false, verified: false, error: 'Too many failed verification attempts. Please retry later.' },
              429,
              { 'Retry-After': '60' }
            );
          }
          if (!result.verified) {
            console.warn(JSON.stringify({ level: 'warn', event: 'parent_verify_failed', familyId }));
          }
          return respondJson({ ok: true, verified: result.verified }, 200);
        }

        if (request.method === 'GET' && resource === 'ui-preferences') {
          const res = await stub.getUiPreferences();
          if (!res.exists) {
            return respondJson({ ok: false, error: 'Family not found' }, 404);
          }
          return respondJson(buildUiPreferencesCatalogPayload(res.preferences), 200);
        }

        if (request.method === 'POST' && resource === 'ui-preferences') {
          const csrfErr = assertSameOriginJsonPost(request, url);
          if (csrfErr) return csrfErr;
          const parentKey = request.headers.get('x-parent-key') || '';
          const auth = await stub.verifyParentKey(parentKey, { clientIp, countFailure: true });
          if (!auth.exists) {
            return respondJson({ ok: false, error: 'Family not found' }, 404);
          }
          if (auth.rateLimited) {
            return respondJson(
              { ok: false, error: 'Too many failed authentication attempts. Please retry later.' },
              429,
              { 'Retry-After': '60' }
            );
          }
          if (!auth.verified) {
            return respondJson({ ok: false, error: 'Valid X-Parent-Key header required' }, 403);
          }
          const parsed = await readBoundedJson(request);
          if (parsed.errorResponse) return parsed.errorResponse;
          const { patch, error } = validateUiPreferencesPatch(parsed.body);
          if (error) {
            return respondJson({ ok: false, error }, 400);
          }
          const saved = await stub.saveUiPreferences(patch, new Date().toISOString());
          return respondJson({ ok: true, preferences: saved.preferences }, 200);
        }

        if (request.method === 'GET' && resource === 'learner-sync') {
          const synced = await stub.getSync();
          if (!synced.exists) {
            return jsonResponse({ ok: false, error: 'Family not found' }, 404);
          }
          if (!synced.hasData || !synced.state) {
            return jsonResponse({
              ok: true,
              hasData: false,
              revision: 0,
              updatedAt: null,
              state: null,
            });
          }
          const hydrated = hydrateLearnerState(synced.state, {
            defaultDesignCandidate: DEFAULT_DESIGN_CANDIDATE_SLUG,
          });
          return jsonResponse({
            ok: true,
            hasData: true,
            revision: synced.revision,
            updatedAt: synced.updatedAt,
            state: hydrated,
          });
        }

        if (request.method === 'POST' && resource === 'learner-sync') {
          const csrfErr = assertSameOriginJsonPost(request, url);
          if (csrfErr) return csrfErr;
          const parsed = await readBoundedJson(request);
          if (parsed.errorResponse) return parsed.errorResponse;
          const body = parsed.body;
          if (!isPlainObject(body) || !isPlainObject(body.state)) {
            return respondJson({ ok: false, error: 'state object is required' }, 400);
          }
          const rawBaseRev = body.baseRevision;
          const hasValidBaseRev = Number.isInteger(rawBaseRev) && rawBaseRev >= 0;
          if (rawBaseRev !== undefined && rawBaseRev !== null && !hasValidBaseRev) {
            return respondJson({ ok: false, error: 'baseRevision must be a non-negative integer' }, 400);
          }
          const parentKey = (request.headers.get('x-parent-key') || '').trim();
          let isParentAuthorized = false;
          if (parentKey) {
            const auth = await stub.verifyParentKey(parentKey, { clientIp, countFailure: true });
            if (!auth.exists) {
              return respondJson({ ok: false, error: 'Family not found' }, 404);
            }
            if (auth.rateLimited) {
              return respondJson(
                { ok: false, error: 'Too many failed authentication attempts. Please retry later.' },
                429,
                { 'Retry-After': '60' }
              );
            }
            if (!auth.verified) {
              return respondJson({ ok: false, error: 'Invalid X-Parent-Key header' }, 403);
            }
            isParentAuthorized = true;
          } else if (!hasValidBaseRev) {
            return respondJson(
              { ok: false, error: 'baseRevision is required for unprivileged learner sync' },
              400
            );
          }
          const baseRevision = hasValidBaseRev ? rawBaseRev : null;
          const hydrated = hydrateLearnerState(body.state, {
            defaultDesignCandidate: DEFAULT_DESIGN_CANDIDATE_SLUG,
          });
          const saved = await stub.saveSync(hydrated, {
            baseRevision,
            nowIso: new Date().toISOString(),
            isParentAuthorized,
          });
          if (!saved.exists) {
            return respondJson({ ok: false, error: 'Family not found' }, 404);
          }
          if (saved.conflict) {
            console.log(
              JSON.stringify({
                level: 'info',
                event: 'sync_conflict',
                familyId,
                baseRevision,
                serverRevision: saved.revision,
              })
            );
            return respondJson(
              {
                ok: false,
                conflict: true,
                error: 'Stale learner sync revision',
                revision: saved.revision,
                updatedAt: saved.updatedAt,
                state: saved.state,
              },
              409
            );
          }
          return respondJson({
            ok: true,
            adjusted: Boolean(saved.adjusted),
            revision: saved.revision,
            updatedAt: saved.updatedAt,
            state: saved.state,
          });
        }
      }

      if (pathname.startsWith('/api/')) {
        return jsonResponse({ ok: false, error: 'Not Found' }, 404);
      }

      if (request.method === 'GET' || request.method === 'HEAD') {
        // Multi-family Landing Page at `/` and `/landing`
        if (pathname === '/' || pathname === '/landing' || pathname === '/landing.html') {
          return serveHtmlAsset(env, url, '/landing.html', {}, request.method);
        }

        // Legacy single-family & dev-only routes redirect cleanly to multi-family landing page
        if (
          pathname === '/index.html' ||
          pathname === '/parent' ||
          pathname === '/parent.html' ||
          pathname === '/design-review' ||
          pathname === '/design-review.html' ||
          pathname === '/prototypes' ||
          pathname === '/prototypes.html'
        ) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: '/',
              'Referrer-Policy': 'no-referrer',
              'Cache-Control': 'no-store',
              ...(isHttps ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
            },
          });
        }

        // Family pages with Referrer-Policy: no-referrer to protect ?k=
        const bareFamilyMatch = pathname.match(/^\/f\/([a-z0-9]{10,32})\/?$/);
        if (bareFamilyMatch && isValidFamilyId(bareFamilyMatch[1])) {
          return new Response(null, {
            status: 302,
            headers: {
              Location: `/f/${bareFamilyMatch[1]}/kid`,
              'Referrer-Policy': 'no-referrer',
              'Cache-Control': 'no-store',
            },
          });
        }

        const familyPageMatch = pathname.match(/^\/f\/([a-z0-9]{10,32})\/(kid|parent|design-review)\/?$/);
        if (familyPageMatch && isValidFamilyId(familyPageMatch[1])) {
          const role = familyPageMatch[2];
          const targetHtml =
            role === 'parent'
              ? '/parent.html'
              : role === 'design-review'
                ? '/design-review.html'
                : '/index.html';
          const pageHeaders =
            role === 'kid'
              ? {
                  'Referrer-Policy': 'no-referrer',
                  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
                }
              : {
                  'Referrer-Policy': 'no-referrer',
                  'Cache-Control': 'no-store',
                };
          return serveHtmlAsset(env, url, targetHtml, pageHeaders, request.method);
        }

        // Strictly block private directories if someone probes them
        if (
          pathname.startsWith('/src/server/') ||
          pathname.startsWith('/src/worker/') ||
          pathname.startsWith('/data/')
        ) {
          return new Response('Not Found', { status: 404 });
        }

        return env.ASSETS.fetch(request);
      }

      return jsonResponse({ ok: false, error: 'Method Not Allowed' }, 405);
    } catch (err) {
      const code =
        Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 500
          ? err.statusCode
          : 500;
      if (code >= 500) {
        console.error(JSON.stringify({ level: 'error', msg: 'worker_unhandled_error', error: err?.message || String(err) }));
        return jsonResponse({ ok: false, error: 'Internal Server Error' }, 500);
      }
      return jsonResponse(
        {
          ok: false,
          error: err?.message || 'Bad Request',
          ...(typeof err?.code === 'string' && err.code ? { code: err.code } : {}),
        },
        code
      );
    }
  },
};
