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
import { getDefaultLearningTrackForUiLang } from '../domain/learningTracks.js';
import { createInitialAppState, startSession } from '../domain/sessionEngine.js';
import {
  MAX_FEEDBACK_SUBMISSIONS_PER_FAMILY_PER_DAY,
  MAX_FEEDBACK_SUBMISSIONS_PER_IP_PER_DAY,
  TURNSTILE_FEEDBACK_ACTION,
  formatGitHubIssuePayload,
  formatTelegramNotificationText,
  generateCommunityFeedbackId,
  isValidCommunityFeedbackId,
  normalizeFeedbackForDedup,
  validateCommunityFeedbackSubmission,
  validateStatusUpdate,
  validateTriageDecision,
} from '../domain/communityFeedback.js';
import { resolvePreservedDailyDateKey } from '../domain/dailySessionTracker.js';
import { hydrateLearnerState } from '../domain/stateHydrator.js';
import { computeStreakStats, isValidDateKey, shiftDateKey, toLocalDateKey } from '../domain/streakCalendar.js';
import { enforceLearnerSyncAuthority } from '../domain/syncAuthority.js';
import {
  K_ANONYMITY_THRESHOLD,
  MAX_TELEMETRY_BODY_BYTES,
  computeCohortMilestonesToEmit,
  computeDailyHealthEvent,
  validateTelemetryBatch,
  validateTelemetryEvent,
  writeToAnalyticsEngine,
} from '../domain/analyticsSchema.js';
import {
  METRICS_RETENTION_DAYS,
  buildMetricsReport,
  decomposeEventToIncrements,
} from '../domain/metricsAggregator.js';
import {
  APP_LOGO_CANDIDATES,
  COIN_ICON_OPTIONS,
  CORGI_NAME_OPTIONS,
  HOME_LAYOUT_OPTIONS,
  WARDROBE_LAYOUT_OPTIONS,
  KANJI_DETAIL_STYLE_OPTIONS,
  PARENT_KANJI_LAYOUT_OPTIONS,
  TOP_THREE_APP_LOGOS,
  isValidAnalyticsEnabled,
  isValidAppLogoStyle,
  isValidCatName,
  isValidCoinIconStyle,
  isValidCorgiName,
  isValidEventMode,
  isValidHomeLayout,
  isValidWardrobeLayout,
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

const PARENT_TURNSTILE_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self' https://challenges.cloudflare.com",
  "frame-src 'self' https://challenges.cloudflare.com",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

const DEFAULT_GITHUB_FEEDBACK_REPO = 'teruhisa/kazoku-kanjistep';
const MAX_STORED_COMMUNITY_FEEDBACK = 500;
const ADMIN_VERIFY_MAX_FAILURES = 15;
const PREVIEW_UNVERIFIED_PARENT_KEY_SENTINEL = '__PREVIEW_UNVERIFIED__';

function resolvePreviewSeedOrigin(env, requestUrl) {
  const raw = String(env?.PREVIEW_SEED_ORIGIN || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return null;
    if (requestUrl && parsed.origin.toLowerCase() === requestUrl.origin.toLowerCase()) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

async function fetchJsonWithTimeout(env, targetUrl, init = {}, timeoutMs = 5_000) {
  try {
    const useServiceBinding =
      Boolean(env?.PROD_SEED_SERVICE) && typeof env.PROD_SEED_SERVICE.fetch === 'function';
    const res = useServiceBinding
      ? await env.PROD_SEED_SERVICE.fetch(targetUrl, {
          ...init,
          signal: AbortSignal.timeout(timeoutMs),
        })
      : await fetch(targetUrl, {
          ...init,
          signal: AbortSignal.timeout(timeoutMs),
        });
    if (!res.ok) return { ok: false, status: res.status, data: null };
    const data = await res.json().catch(() => null);
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

/**
 * Preview-only read-only snapshot seeder:
 * When `env.PREVIEW_SEED_ORIGIN` is configured (never set in production), opening an existing
 * production family ID on a Preview automatically clones its metadata, UI preferences, and
 * learner state into the Preview's isolated `FamilySpaceDO` without ever writing to production.
 */
async function ensurePreviewFamilySeeded(env, requestUrl, familyId, stub) {
  const seedOrigin = resolvePreviewSeedOrigin(env, requestUrl);
  if (!seedOrigin) return false;
  const existing = await stub.getInfo();
  if (existing?.exists) return false;

  const infoRes = await fetchJsonWithTimeout(env, `${seedOrigin}/api/f/${familyId}/info`, {
    headers: { Accept: 'application/json' },
  });
  if (!infoRes.ok || !infoRes.data?.exists) return false;

  const [prefsRes, syncRes] = await Promise.all([
    fetchJsonWithTimeout(env, `${seedOrigin}/api/f/${familyId}/ui-preferences`, {
      headers: { Accept: 'application/json' },
    }),
    fetchJsonWithTimeout(env, `${seedOrigin}/api/f/${familyId}/learner-sync`, {
      headers: { Accept: 'application/json' },
    }),
  ]);

  const seeded = await stub.seedPreviewFamily({
    familyId,
    familyName: typeof infoRes.data.familyName === 'string' ? infoRes.data.familyName : '',
    createdAt: typeof infoRes.data.createdAt === 'string' ? infoRes.data.createdAt : new Date().toISOString(),
    preferences: prefsRes.ok && isPlainObject(prefsRes.data?.preferences) ? prefsRes.data.preferences : null,
    learnerState: syncRes.ok && syncRes.data?.hasData && isPlainObject(syncRes.data?.state) ? syncRes.data.state : null,
    nowIso: new Date().toISOString(),
  });
  return Boolean(seeded?.seeded);
}

async function verifyParentKeyWithPreviewSupport(
  env,
  requestUrl,
  familyId,
  stub,
  candidateKey,
  { clientIp = 'unknown', countFailure = true } = {}
) {
  const result = await stub.verifyParentKey(candidateKey, { clientIp, countFailure });
  if (!result?.needsPreviewUpstreamVerify) return result;

  const seedOrigin = resolvePreviewSeedOrigin(env, requestUrl);
  if (!seedOrigin || !isValidParentKey(candidateKey)) {
    if (countFailure) await stub.recordParentVerifyFailure({ clientIp });
    return { exists: true, verified: false, rateLimited: false };
  }

  const upstream = await fetchJsonWithTimeout(env, `${seedOrigin}/api/f/${familyId}/verify-parent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: seedOrigin,
    },
    body: JSON.stringify({ parentKey: candidateKey }),
  });

  if (upstream.ok && upstream.data?.verified === true) {
    const hash = await sha256Hex(candidateKey);
    await stub.bindPreviewParentKeyHash(hash);
    return { exists: true, verified: true, rateLimited: false };
  }

  if (countFailure) await stub.recordParentVerifyFailure({ clientIp });
  return { exists: true, verified: false, rateLimited: false };
}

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
        CREATE TABLE IF NOT EXISTS family_analytics_flags (
          flag_key TEXT PRIMARY KEY,
          flag_value TEXT NOT NULL DEFAULT ''
        );
      `);
    });
  }

  _getAnalyticsFlagsSync() {
    const rows = this.ctx.storage.sql
      .exec('SELECT flag_key, flag_value FROM family_analytics_flags')
      .toArray();
    const map = new Map();
    for (const row of rows) {
      map.set(String(row.flag_key), String(row.flag_value || ''));
    }
    return map;
  }

  _recordParentVisitSync(dateKey) {
    if (isValidDateKey(dateKey)) {
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO family_analytics_flags (flag_key, flag_value) VALUES ('last_parent_visit', ?)",
        dateKey
      );
    }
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

  async initFamily({
    familyId,
    familyName = '',
    parentKeyHash,
    nowIso = new Date().toISOString(),
    uiLang = 'ja',
  }) {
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
      const defaultTrack = getDefaultLearningTrackForUiLang(uiLang);
      if (defaultTrack.learningTrack === 'jlpt') {
        const initialState = createInitialAppState({
          learningTrack: defaultTrack.learningTrack,
          trackLevel: defaultTrack.trackLevel,
          todayDateKey: toLocalDateKey(nowIso),
        });
        this.ctx.storage.sql.exec(
          'INSERT OR REPLACE INTO family_sync (id, revision, updated_at, state_json) VALUES (1, 1, ?, ?)',
          nowIso,
          JSON.stringify(initialState)
        );
      }
      return {
        created: true,
        familyId,
        familyName: cleanName,
        createdAt: nowIso,
      };
    });
  }

  async seedPreviewFamily({
    familyId,
    familyName = '',
    createdAt = new Date().toISOString(),
    preferences = null,
    learnerState = null,
    nowIso = new Date().toISOString(),
  }) {
    return this.ctx.storage.transactionSync(() => {
      const existing = this._getMetaRow();
      if (existing) return { seeded: false, alreadyExists: true };

      const cleanName = sanitizeFamilyName(familyName);
      const cleanPrefs = sanitizeUiPreferences({
        ...(isPlainObject(preferences) ? preferences : {}),
        updatedAt: nowIso,
      });
      this.ctx.storage.sql.exec(
        'INSERT INTO family_meta (id, family_id, family_name, parent_key_hash, created_at) VALUES (1, ?, ?, ?, ?)',
        familyId,
        cleanName,
        PREVIEW_UNVERIFIED_PARENT_KEY_SENTINEL,
        createdAt
      );
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO family_ui_prefs (id, prefs_json, updated_at) VALUES (1, ?, ?)',
        JSON.stringify(cleanPrefs),
        nowIso
      );
      if (isPlainObject(learnerState)) {
        const hydrated = hydrateLearnerState(learnerState, {
          defaultDesignCandidate: DEFAULT_DESIGN_CANDIDATE_SLUG,
          todayDateKey: resolvePreservedDailyDateKey(learnerState, String(nowIso).slice(0, 10)),
        });
        this.ctx.storage.sql.exec(
          'INSERT OR REPLACE INTO family_sync (id, revision, updated_at, state_json) VALUES (1, 1, ?, ?)',
          nowIso,
          JSON.stringify(hydrated)
        );
      }
      return { seeded: true, familyId, familyName: cleanName, createdAt };
    });
  }

  async bindPreviewParentKeyHash(parentKeyHash) {
    if (typeof parentKeyHash !== 'string' || !/^[0-9a-f]{64}$/.test(parentKeyHash)) {
      return { bound: false };
    }
    return this.ctx.storage.transactionSync(() => {
      const meta = this._getMetaRow();
      if (!meta || meta.parent_key_hash !== PREVIEW_UNVERIFIED_PARENT_KEY_SENTINEL) {
        return { bound: false };
      }
      this.ctx.storage.sql.exec(
        'UPDATE family_meta SET parent_key_hash = ? WHERE id = 1',
        parentKeyHash
      );
      return { bound: true };
    });
  }

  async recordParentVerifyFailure({ clientIp = 'unknown' } = {}) {
    const ipKey = String(clientIp || 'unknown').slice(0, 64);
    this._recordVerifyFailure(ipKey, Date.now());
    return { recorded: true };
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

    if (meta.parent_key_hash === PREVIEW_UNVERIFIED_PARENT_KEY_SENTINEL) {
      return {
        exists: true,
        verified: false,
        rateLimited: false,
        needsPreviewUpstreamVerify: true,
      };
    }

    if (!isValidParentKey(candidateKey) || !meta.parent_key_hash) {
      if (countFailure) this._recordVerifyFailure(ipKey, now);
      return { exists: true, verified: false, rateLimited: false };
    }
    const hash = await sha256Hex(candidateKey);
    const verified = timingSafeEqualHex(hash, String(meta.parent_key_hash));
    if (verified) {
      this._verifyFailuresByIp.delete(ipKey);
      this._recordParentVisitSync(toLocalDateKey());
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
      this._recordParentVisitSync(String(nowIso).slice(0, 10));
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
      const utcDate = String(nowIso || new Date().toISOString()).slice(0, 10);
      const existingHydrated =
        existing.hasData && existing.state
          ? hydrateLearnerState(existing.state, {
              defaultDesignCandidate: DEFAULT_DESIGN_CANDIDATE_SLUG,
              todayDateKey: resolvePreservedDailyDateKey(existing.state, utcDate),
            })
          : null;
      const dailyKidCoinsUsed = isParentAuthorized ? 0 : this._getKidCoinBudgetUsed(utcDate);
      const { state: authorizedState, coinGain, adjusted } = enforceLearnerSyncAuthority({
        incomingState: state,
        existingState: existingHydrated,
        isParentAuthorized,
        dailyKidCoinsUsed,
        defaultDesignCandidate: DEFAULT_DESIGN_CANDIDATE_SLUG,
        utcDate,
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

      // Zero-ID cohort milestones & once-per-day health snapshot (never emits familyId)
      const dateKey = resolvePreservedDailyDateKey(authorizedState, utcDate);
      if (isParentAuthorized) {
        this._recordParentVisitSync(dateKey);
      }
      const analyticsEvents = [];
      const prefs = this._getUiPreferencesSync().preferences;
      const analyticsEnabled = prefs?.analyticsEnabled !== false;
      if (analyticsEnabled) {
        const meta = this._getMetaRow();
        const flagsMap = this._getAnalyticsFlagsSync();
        const existingFlagSet = new Set(flagsMap.keys());
        const track = typeof authorizedState?.learningTrack === 'string' ? authorizedState.learningTrack : 'mext-elem';
        const uiLang = track === 'jlpt' ? 'en' : 'ja';
        const cohortRes = computeCohortMilestonesToEmit({
          createdAtIso: meta?.created_at || '',
          studyHistory: authorizedState?.studyHistory,
          existingFlags: existingFlagSet,
          track,
          uiLang,
          analyticsEnabled,
        });
        for (const ev of cohortRes.events) analyticsEvents.push(ev);
        for (const f of cohortRes.newFlags) {
          this.ctx.storage.sql.exec(
            'INSERT OR IGNORE INTO family_analytics_flags (flag_key, flag_value) VALUES (?, ?)',
            f.key,
            f.value
          );
          existingFlagSet.add(f.key);
        }

        const dayEntry = authorizedState?.studyHistory?.[dateKey];
        const streakStats = computeStreakStats(authorizedState?.studyHistory, dateKey);
        const activeBankCount =
          authorizedState?.learningBank && typeof authorizedState.learningBank === 'object'
            ? Object.values(authorizedState.learningBank).filter((e) => e && e.status === 'active').length
            : 0;
        const healthRes = computeDailyHealthEvent({
          dateKey,
          sessionsToday: Number(dayEntry?.sessionsCompleted) || 0,
          itemsToday: Number(dayEntry?.itemsAnswered) || 0,
          currentStreak: streakStats.currentStreak,
          activeBankCount,
          lastParentVisitDate: flagsMap.get('last_parent_visit') || '',
          track,
          existingFlags: existingFlagSet,
          analyticsEnabled,
        });
        if (healthRes.event) analyticsEvents.push(healthRes.event);
        if (healthRes.newFlag) {
          this.ctx.storage.sql.exec(
            'INSERT OR IGNORE INTO family_analytics_flags (flag_key, flag_value) VALUES (?, ?)',
            healthRes.newFlag.key,
            healthRes.newFlag.value
          );
        }
      }

      return {
        exists: true,
        conflict: false,
        adjusted: Boolean(adjusted),
        revision: nextRevision,
        updatedAt: nowIso,
        state: authorizedState,
        analyticsEvents,
        analyticsDateKey: dateKey,
      };
    });
  }
}

async function verifyTurnstileIfConfigured(env, token, clientIp, requestUrl) {
  const siteKey = String(env.TURNSTILE_SITEKEY || '').trim();
  const secret = String(env.TURNSTILE_SECRET || '').trim();
  if (!siteKey && !secret) {
    return { checked: false, ok: true };
  }
  if (!siteKey || !secret) {
    console.error(JSON.stringify({ level: 'warn', event: 'turnstile_partial_config', hasSiteKey: Boolean(siteKey), hasSecret: Boolean(secret) }));
    return { checked: true, ok: false, error: 'ボット対策の設定が不完全なため送信を一時停止しています。' };
  }
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    return { checked: true, ok: false, error: 'ボット対策の確認が完了していません。もう一度お試しください。' };
  }
  const configuredHosts = String(env.TURNSTILE_HOSTNAMES || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  const expectedHostnames = new Set(
    configuredHosts.length > 0 ? configuredHosts : [requestUrl.hostname.toLowerCase()]
  );

  try {
    const formParams = new URLSearchParams({
      secret,
      response: token,
    });
    if (clientIp && clientIp !== 'unknown') {
      formParams.set('remoteip', clientIp);
    }
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: AbortSignal.timeout(10_000),
      body: formParams,
    });
    if (!res.ok) {
      return { checked: true, ok: false, error: 'ボット確認サーバーに接続できませんでした。' };
    }
    const result = await res.json();
    const hostOk =
      typeof result?.hostname === 'string' &&
      expectedHostnames.has(result.hostname.toLowerCase());
    if (!result?.success || result.action !== TURNSTILE_FEEDBACK_ACTION || !hostOk) {
      return { checked: true, ok: false, error: 'ボット対策の確認に失敗しました。ページを再読み込みしてお試しください。' };
    }
    return { checked: true, ok: true };
  } catch {
    return { checked: true, ok: false, error: 'ボット確認に失敗しました。しばらくしてからお試しください。' };
  }
}

async function sendTelegramFeedbackAlert(env, item, triageUrl) {
  const botToken = String(env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = String(env.TELEGRAM_CHAT_ID || '').trim();
  if (!botToken || !chatId) return { sent: false };
  try {
    const text = formatTelegramNotificationText(item, triageUrl);
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
      }),
    });
    if (!res.ok) {
      console.error(JSON.stringify({ level: 'warn', event: 'telegram_alert_failed', status: res.status }));
      return { sent: false };
    }
    return { sent: true };
  } catch (err) {
    console.error(JSON.stringify({ level: 'warn', event: 'telegram_alert_error', error: err?.message || String(err) }));
    return { sent: false };
  }
}

async function createGitHubIssueForFeedback(env, item) {
  const token = String(env.GITHUB_FEEDBACK_TOKEN || '').trim();
  const repo = String(env.GITHUB_FEEDBACK_REPO || DEFAULT_GITHUB_FEEDBACK_REPO).trim();
  if (!token || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return { created: false, configured: false };
  }
  const payload = formatGitHubIssuePayload(item);
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'kazoku-kanjistep-worker',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(10_000),
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.number || !data?.html_url) {
      return {
        created: false,
        configured: true,
        error: data?.message || `GitHub API returned ${res.status}`,
      };
    }
    return {
      created: true,
      configured: true,
      issueNumber: Number(data.number),
      issueUrl: String(data.html_url),
    };
  } catch (err) {
    return { created: false, configured: true, error: err?.message || String(err) };
  }
}

/**
 * SQLite-backed Durable Object for Private Community Feedback Intake, Anti-Spam Rate/Dedup
 * Controls, and Owner Triage Decisions (`FeedbackInboxDO`).
 */
export class FeedbackInboxDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this._adminFailuresByIp = new Map();
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS community_feedback (
          id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          category TEXT NOT NULL,
          message TEXT NOT NULL,
          public_summary TEXT NOT NULL DEFAULT '',
          context_json TEXT NOT NULL,
          implementation_plan TEXT NOT NULL DEFAULT '',
          reject_reason TEXT NOT NULL DEFAULT '',
          priority TEXT NOT NULL DEFAULT 'P1',
          github_issue_number INTEGER,
          github_issue_url TEXT NOT NULL DEFAULT '',
          github_pr_url TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS submit_rate_limits (
          scope_key TEXT NOT NULL,
          day_key TEXT NOT NULL,
          count INTEGER NOT NULL,
          PRIMARY KEY (scope_key, day_key)
        );
        CREATE TABLE IF NOT EXISTS content_dedup (
          content_hash TEXT PRIMARY KEY,
          created_ms INTEGER NOT NULL
        );
      `);
    });
  }

  _rowToItem(row) {
    let context = { sourcePage: 'unknown', grade: null, deviceHint: '' };
    try {
      context = JSON.parse(row.context_json);
    } catch {
      // ignore
    }
    return {
      id: row.id,
      status: row.status,
      category: row.category,
      message: row.message,
      publicSummary: row.public_summary || '',
      context,
      implementationPlan: row.implementation_plan || '',
      rejectReason: row.reject_reason || '',
      priority: row.priority || 'P1',
      githubIssueNumber: Number.isInteger(row.github_issue_number) ? row.github_issue_number : null,
      githubIssueUrl: row.github_issue_url || '',
      githubPrUrl: row.github_pr_url || '',
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async verifyAdminKey(candidateKey, expectedKey, { clientIp = 'unknown' } = {}) {
    if (!expectedKey) return { configured: false, verified: false, rateLimited: false };
    const ipKey = String(clientIp || 'unknown').slice(0, 64);
    const nowMs = Date.now();
    const rec = this._adminFailuresByIp.get(ipKey);
    if (rec && nowMs - rec.windowStart < VERIFY_RATE_WINDOW_MS && rec.count >= ADMIN_VERIFY_MAX_FAILURES) {
      return { configured: true, verified: false, rateLimited: true };
    }
    const [candHash, expHash] = await Promise.all([
      sha256Hex(`admin:${String(candidateKey || '')}`),
      sha256Hex(`admin:${String(expectedKey)}`),
    ]);
    const verified = timingSafeEqualHex(candHash, expHash);
    if (verified) {
      this._adminFailuresByIp.delete(ipKey);
      return { configured: true, verified: true, rateLimited: false };
    }
    if (!rec || nowMs - rec.windowStart >= VERIFY_RATE_WINDOW_MS) {
      if (this._adminFailuresByIp.size >= VERIFY_MAX_TRACKED_IPS) {
        const oldestKey = this._adminFailuresByIp.keys().next().value;
        if (oldestKey !== undefined) this._adminFailuresByIp.delete(oldestKey);
      }
      this._adminFailuresByIp.set(ipKey, { count: 1, windowStart: nowMs });
    } else {
      rec.count += 1;
    }
    return { configured: true, verified: false, rateLimited: false };
  }

  async submitFeedback(rawBody, { clientIp = 'unknown', familyId = null, nowIso = new Date().toISOString() } = {}) {
    const validated = validateCommunityFeedbackSubmission(rawBody);
    if (!validated.ok) {
      return {
        ok: false,
        statusCode: validated.spam ? 202 : 400,
        spam: Boolean(validated.spam),
        error: validated.error,
      };
    }

    const dayKey = String(nowIso).slice(0, 10);
    const nowMs = Date.parse(nowIso) || Date.now();
    const ipScopeKey = `ip:${(await sha256Hex(`cf-fb-ip:${clientIp || 'unknown'}`)).slice(0, 24)}`;
    const famScopeKey = familyId
      ? `fam:${(await sha256Hex(`cf-fb-fam:${familyId}`)).slice(0, 24)}`
      : null;
    const contentHash = (
      await sha256Hex(`cf-fb-msg:${normalizeFeedbackForDedup(validated.value.message)}`)
    ).slice(0, 32);

    return this.ctx.storage.transactionSync(() => {
      const ipRow = this.ctx.storage.sql
        .exec('SELECT count FROM submit_rate_limits WHERE scope_key = ? AND day_key = ?', ipScopeKey, dayKey)
        .toArray()[0];
      const ipCount = Number(ipRow?.count) || 0;
      if (ipCount >= MAX_FEEDBACK_SUBMISSIONS_PER_IP_PER_DAY) {
        return {
          ok: false,
          statusCode: 429,
          error: '本日の送信上限（5件）に達しました。また明日お試しください。',
        };
      }

      let famCount = 0;
      if (famScopeKey) {
        const famRow = this.ctx.storage.sql
          .exec('SELECT count FROM submit_rate_limits WHERE scope_key = ? AND day_key = ?', famScopeKey, dayKey)
          .toArray()[0];
        famCount = Number(famRow?.count) || 0;
        if (famCount >= MAX_FEEDBACK_SUBMISSIONS_PER_FAMILY_PER_DAY) {
          return {
            ok: false,
            statusCode: 429,
            error: 'ご家族からの本日の送信上限（3件）に達しました。また明日お試しください。',
          };
        }
      }

      const dedupRow = this.ctx.storage.sql
        .exec('SELECT created_ms FROM content_dedup WHERE content_hash = ?', contentHash)
        .toArray()[0];
      if (dedupRow && nowMs - Number(dedupRow.created_ms) < 24 * 60 * 60 * 1000) {
        return {
          ok: false,
          statusCode: 409,
          error: '同じ内容のご意見がすでに送信されています。ありがとうございます！',
        };
      }

      const id = generateCommunityFeedbackId(nowIso);
      this.ctx.storage.sql.exec(
        `INSERT INTO community_feedback
          (id, status, category, message, public_summary, context_json, created_at, updated_at)
         VALUES (?, 'pending', ?, ?, ?, ?, ?, ?)`,
        id,
        validated.value.category,
        validated.value.message,
        validated.value.publicSummary,
        JSON.stringify(validated.value.context),
        nowIso,
        nowIso
      );
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO submit_rate_limits (scope_key, day_key, count) VALUES (?, ?, ?)',
        ipScopeKey,
        dayKey,
        ipCount + 1
      );
      if (famScopeKey) {
        this.ctx.storage.sql.exec(
          'INSERT OR REPLACE INTO submit_rate_limits (scope_key, day_key, count) VALUES (?, ?, ?)',
          famScopeKey,
          dayKey,
          famCount + 1
        );
      }
      this.ctx.storage.sql.exec(
        'INSERT OR REPLACE INTO content_dedup (content_hash, created_ms) VALUES (?, ?)',
        contentHash,
        nowMs
      );

      // Prune stale rate limits (>3 days) and old dedup entries (>24h)
      const rateCutoff = new Date(nowMs - 3 * 86_400_000).toISOString().slice(0, 10);
      this.ctx.storage.sql.exec('DELETE FROM submit_rate_limits WHERE day_key < ?', rateCutoff);
      this.ctx.storage.sql.exec('DELETE FROM content_dedup WHERE created_ms < ?', nowMs - 86_400_000);
      this.ctx.storage.sql.exec(
        `DELETE FROM community_feedback WHERE id NOT IN (
           SELECT id FROM community_feedback ORDER BY created_at DESC LIMIT ?
         )`,
        MAX_STORED_COMMUNITY_FEEDBACK
      );

      const savedRow = this.ctx.storage.sql
        .exec('SELECT * FROM community_feedback WHERE id = ?', id)
        .toArray()[0];
      return { ok: true, statusCode: 201, item: this._rowToItem(savedRow) };
    });
  }

  async listFeedback({ status = 'all' } = {}) {
    const allRows = this.ctx.storage.sql
      .exec('SELECT * FROM community_feedback ORDER BY created_at DESC LIMIT ?', MAX_STORED_COMMUNITY_FEEDBACK)
      .toArray();
    const counts = { all: allRows.length, pending: 0, approved: 0, rejected: 0, pr_opened: 0, shipped: 0 };
    const items = [];
    for (const row of allRows) {
      if (Object.prototype.hasOwnProperty.call(counts, row.status)) {
        counts[row.status] += 1;
      }
      if (!status || status === 'all' || row.status === status) {
        items.push(this._rowToItem(row));
      }
    }
    return { items, counts };
  }

  async triageFeedback(id, rawBody, nowIso = new Date().toISOString()) {
    if (!isValidCommunityFeedbackId(id)) {
      return { ok: false, statusCode: 400, error: '無効なフィードバックIDです。' };
    }
    const validated = validateTriageDecision(rawBody);
    if (!validated.ok) return { ok: false, statusCode: 400, error: validated.error };

    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql
        .exec('SELECT * FROM community_feedback WHERE id = ?', id)
        .toArray()[0];
      if (!row) return { ok: false, statusCode: 404, error: '対象のフィードバックが見つかりません。' };

      const nextStatus =
        validated.value.decision === 'approve'
          ? row.status === 'pr_opened' || row.status === 'shipped'
            ? row.status
            : 'approved'
          : 'rejected';
      const nextPlan =
        validated.value.decision === 'approve'
          ? validated.value.implementationPlan
          : row.implementation_plan;
      const nextSummary = validated.value.publicSummary || row.public_summary;
      const nextReject = validated.value.decision === 'reject' ? validated.value.rejectReason : '';

      this.ctx.storage.sql.exec(
        `UPDATE community_feedback
         SET status = ?, priority = ?, implementation_plan = ?, public_summary = ?, reject_reason = ?, updated_at = ?
         WHERE id = ?`,
        nextStatus,
        validated.value.priority,
        nextPlan,
        nextSummary,
        nextReject,
        nowIso,
        id
      );
      const updated = this.ctx.storage.sql
        .exec('SELECT * FROM community_feedback WHERE id = ?', id)
        .toArray()[0];
      return {
        ok: true,
        statusCode: 200,
        item: this._rowToItem(updated),
        createGitHubIssue: validated.value.createGitHubIssue,
      };
    });
  }

  async updateFeedbackStatus(id, rawBody, nowIso = new Date().toISOString()) {
    if (!isValidCommunityFeedbackId(id)) {
      return { ok: false, statusCode: 400, error: '無効なフィードバックIDです。' };
    }
    const validated = validateStatusUpdate(rawBody);
    if (!validated.ok) return { ok: false, statusCode: 400, error: validated.error };

    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql
        .exec('SELECT * FROM community_feedback WHERE id = ?', id)
        .toArray()[0];
      if (!row) return { ok: false, statusCode: 404, error: '対象のフィードバックが見つかりません。' };

      const nextStatus = validated.value.status !== undefined ? validated.value.status : row.status;
      const nextIssueNum =
        validated.value.githubIssueNumber !== undefined
          ? validated.value.githubIssueNumber
          : row.github_issue_number;
      const nextIssueUrl =
        validated.value.githubIssueUrl !== undefined
          ? validated.value.githubIssueUrl
          : row.github_issue_url;
      const nextPrUrl =
        validated.value.githubPrUrl !== undefined ? validated.value.githubPrUrl : row.github_pr_url;

      this.ctx.storage.sql.exec(
        `UPDATE community_feedback
         SET status = ?, github_issue_number = ?, github_issue_url = ?, github_pr_url = ?, updated_at = ?
         WHERE id = ?`,
        nextStatus,
        nextIssueNum,
        nextIssueUrl,
        nextPrUrl,
        nowIso,
        id
      );
      const updated = this.ctx.storage.sql
        .exec('SELECT * FROM community_feedback WHERE id = ?', id)
        .toArray()[0];
      return { ok: true, statusCode: 200, item: this._rowToItem(updated) };
    });
  }
}

async function recordAnalyticsEvents(env, events, { tabNonce = '', dayKey = toLocalDateKey() } = {}) {
  if (!Array.isArray(events) || events.length === 0) return;
  const safeDay = isValidDateKey(dayKey) ? dayKey : toLocalDateKey();
  // Optional Cloudflare Workers Analytics Engine (non-blocking, graceful no-op when unbound)
  writeToAnalyticsEngine(env, events, { tabNonce, dateKey: safeDay });
  if (env?.METRICS_AGGREGATE && typeof env.METRICS_AGGREGATE.getByName === 'function') {
    try {
      const aggStub = env.METRICS_AGGREGATE.getByName('global-metrics');
      await aggStub.ingestEvents(events, { dayKey: safeDay });
    } catch (err) {
      console.error(
        JSON.stringify({ level: 'warn', event: 'metrics_ingest_error', error: err?.message || String(err) })
      );
    }
  }
}

/**
 * SQLite-backed Durable Object storing ONLY pre-aggregated anonymous metrics (`MetricsAggregateDO`).
 * Raw individual events, family IDs, IPs, and User-Agent strings never touch disk.
 */
export class MetricsAggregateDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS daily_counters (
          day_key TEXT NOT NULL,
          metric_key TEXT NOT NULL,
          dim_key TEXT NOT NULL,
          count INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (day_key, metric_key, dim_key)
        );
        CREATE TABLE IF NOT EXISTS daily_item_difficulty (
          day_key TEXT NOT NULL,
          item_id TEXT NOT NULL,
          mode TEXT NOT NULL,
          track TEXT NOT NULL,
          level TEXT NOT NULL,
          clean_cnt INTEGER NOT NULL DEFAULT 0,
          retry_cnt INTEGER NOT NULL DEFAULT 0,
          hint_cnt INTEGER NOT NULL DEFAULT 0,
          give_up_cnt INTEGER NOT NULL DEFAULT 0,
          skip_cnt INTEGER NOT NULL DEFAULT 0,
          total_cnt INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (day_key, item_id, mode)
        );
        CREATE TABLE IF NOT EXISTS daily_writing_misses (
          day_key TEXT NOT NULL,
          char TEXT NOT NULL,
          reason TEXT NOT NULL,
          delta_bucket TEXT NOT NULL,
          input_type TEXT NOT NULL,
          count INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (day_key, char, reason, delta_bucket, input_type)
        );
        CREATE TABLE IF NOT EXISTS cohort_milestones (
          cohort_week TEXT NOT NULL,
          milestone TEXT NOT NULL,
          track TEXT NOT NULL,
          ui_lang TEXT NOT NULL,
          count INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (cohort_week, milestone, track, ui_lang)
        );
      `);
    });
  }

  async ingestEvents(events, { dayKey = toLocalDateKey() } = {}) {
    if (!Array.isArray(events) || events.length === 0) return { applied: 0 };
    const safeDay = isValidDateKey(dayKey) ? dayKey : toLocalDateKey();
    const cutoff = shiftDateKey(safeDay, -METRICS_RETENTION_DAYS);

    return this.ctx.storage.transactionSync(() => {
      let applied = 0;
      for (const rawEv of events) {
        const checked = validateTelemetryEvent(rawEv);
        if (!checked.ok) continue;
        const inc = decomposeEventToIncrements(checked.event, safeDay);
        if (inc.counters) {
          for (const c of inc.counters) {
            this.ctx.storage.sql.exec(
              `INSERT INTO daily_counters (day_key, metric_key, dim_key, count)
               VALUES (?, ?, ?, ?)
               ON CONFLICT(day_key, metric_key, dim_key) DO UPDATE SET count = count + excluded.count`,
              c.dayKey,
              c.metricKey,
              c.dimKey,
              c.delta
            );
          }
        }
        if (inc.itemDifficulty) {
          for (const it of inc.itemDifficulty) {
            const clean = it.outcome === 'clean' ? 1 : 0;
            const retry = it.outcome === 'retry' ? 1 : 0;
            const hint = it.outcome === 'hint' ? 1 : 0;
            const giveUp = it.outcome === 'give_up' ? 1 : 0;
            const skip = it.outcome === 'skip' ? 1 : 0;
            this.ctx.storage.sql.exec(
              `INSERT INTO daily_item_difficulty
                 (day_key, item_id, mode, track, level, clean_cnt, retry_cnt, hint_cnt, give_up_cnt, skip_cnt, total_cnt)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
               ON CONFLICT(day_key, item_id, mode) DO UPDATE SET
                 clean_cnt = clean_cnt + excluded.clean_cnt,
                 retry_cnt = retry_cnt + excluded.retry_cnt,
                 hint_cnt = hint_cnt + excluded.hint_cnt,
                 give_up_cnt = give_up_cnt + excluded.give_up_cnt,
                 skip_cnt = skip_cnt + excluded.skip_cnt,
                 total_cnt = total_cnt + 1`,
              it.dayKey,
              it.itemId,
              it.mode,
              it.track,
              it.level,
              clean,
              retry,
              hint,
              giveUp,
              skip
            );
          }
        }
        if (inc.writingMisses) {
          for (const wm of inc.writingMisses) {
            this.ctx.storage.sql.exec(
              `INSERT INTO daily_writing_misses (day_key, char, reason, delta_bucket, input_type, count)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(day_key, char, reason, delta_bucket, input_type) DO UPDATE SET count = count + excluded.count`,
              wm.dayKey,
              wm.char,
              wm.reason,
              wm.deltaBucket,
              wm.inputType,
              wm.delta
            );
          }
        }
        if (inc.cohortMilestones) {
          for (const cm of inc.cohortMilestones) {
            this.ctx.storage.sql.exec(
              `INSERT INTO cohort_milestones (cohort_week, milestone, track, ui_lang, count)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(cohort_week, milestone, track, ui_lang) DO UPDATE SET count = count + excluded.count`,
              cm.cohortWeek,
              cm.milestone,
              cm.track,
              cm.uiLang,
              cm.delta
            );
          }
        }
        applied += 1;
      }

      this.ctx.storage.sql.exec('DELETE FROM daily_counters WHERE day_key < ?', cutoff);
      this.ctx.storage.sql.exec('DELETE FROM daily_item_difficulty WHERE day_key < ?', cutoff);
      this.ctx.storage.sql.exec('DELETE FROM daily_writing_misses WHERE day_key < ?', cutoff);
      return { applied };
    });
  }

  async getReport({ days = 30, k = K_ANONYMITY_THRESHOLD, todayDateKey = toLocalDateKey() } = {}) {
    const safeDays = Math.max(1, Math.min(365, Math.floor(Number(days) || 30)));
    const safeToday = isValidDateKey(todayDateKey) ? todayDateKey : toLocalDateKey();
    const sinceDateKey = shiftDateKey(safeToday, -(safeDays - 1));

    const counterRows = this.ctx.storage.sql
      .exec(
        'SELECT day_key, metric_key, dim_key, count FROM daily_counters WHERE day_key >= ? AND day_key <= ?',
        sinceDateKey,
        safeToday
      )
      .toArray();
    const itemRows = this.ctx.storage.sql
      .exec(
        'SELECT day_key, item_id, mode, track, level, clean_cnt, retry_cnt, hint_cnt, give_up_cnt, skip_cnt, total_cnt FROM daily_item_difficulty WHERE day_key >= ? AND day_key <= ?',
        sinceDateKey,
        safeToday
      )
      .toArray();
    const writingMissRows = this.ctx.storage.sql
      .exec(
        'SELECT day_key, char, reason, delta_bucket, input_type, count FROM daily_writing_misses WHERE day_key >= ? AND day_key <= ?',
        sinceDateKey,
        safeToday
      )
      .toArray();
    const cohortRows = this.ctx.storage.sql
      .exec('SELECT cohort_week, milestone, track, ui_lang, count FROM cohort_milestones')
      .toArray();

    return buildMetricsReport(
      { counterRows, itemRows, writingMissRows, cohortRows },
      { days: safeDays, k, todayDateKey: safeToday }
    );
  }
}

export default {
  async fetch(request, env, ctx) {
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

        const uiLang = typeof parsed.body?.uiLang === 'string' ? parsed.body.uiLang : 'ja';
        const parentKey = generateParentKey();
        const parentKeyHash = await sha256Hex(parentKey);
        const nowIso = new Date().toISOString();

        for (let attempt = 0; attempt < 5; attempt += 1) {
          const familyId = generateFamilyId();
          const stub = env.FAMILY_SPACE.getByName(familyId);
          const created = await stub.initFamily({ familyId, familyName, parentKeyHash, nowIso, uiLang });
          if (created?.created) {
            console.log(JSON.stringify({ level: 'info', event: 'family_created' }));
            if (ctx?.waitUntil) {
              const safeLang = uiLang === 'en' ? 'en' : 'ja';
              ctx.waitUntil(
                recordAnalyticsEvents(
                  env,
                  [{ event: 'funnel_step', step: 'family_created', uiLang: safeLang, deviceClass: 'unknown' }],
                  { dayKey: toLocalDateKey(nowIso) }
                )
              );
            }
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

      // First-party anonymous batched telemetry intake (Zero-PII, no cookies, no IP/UA/familyId)
      if (request.method === 'POST' && pathname === '/api/telemetry') {
        const csrfErr = assertSameOriginJsonPost(request, url);
        if (csrfErr) return csrfErr;
        const parsed = await readBoundedJson(request, MAX_TELEMETRY_BODY_BYTES);
        if (parsed.errorResponse) return parsed.errorResponse;
        const checked = validateTelemetryBatch(parsed.body, { allowInternalEvents: false });
        if (!checked.ok) {
          return respondJson({ ok: false, error: checked.error }, checked.statusCode || 400);
        }
        if (checked.acceptedEvents.length > 0) {
          const dayKey = toLocalDateKey();
          const work = recordAnalyticsEvents(env, checked.acceptedEvents, {
            tabNonce: checked.tabNonce,
            dayKey,
          });
          if (ctx?.waitUntil) {
            ctx.waitUntil(work);
          } else {
            await work;
          }
        }
        return new Response(null, {
          status: 204,
          headers: {
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            ...(isHttps ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
          },
        });
      }

      // Owner Privacy-Preserving Metrics API (`/api/admin/metrics`, protected by ADMIN_TRIAGE_KEY)
      if (request.method === 'GET' && pathname === '/api/admin/metrics') {
        const expectedAdminKey = String(env.ADMIN_TRIAGE_KEY || '').trim();
        if (!expectedAdminKey) {
          return respondJson(
            {
              ok: false,
              error: 'ADMIN_TRIAGE_KEY secret is not configured on this Worker.',
              setupHint: 'Run: wrangler secret put ADMIN_TRIAGE_KEY',
            },
            503
          );
        }
        const inboxStub = env.FEEDBACK_INBOX.getByName('global-inbox');
        const suppliedAdminKey = (request.headers.get('x-admin-key') || '').trim();
        const auth = await inboxStub.verifyAdminKey(suppliedAdminKey, expectedAdminKey, { clientIp });
        if (auth.rateLimited) {
          return respondJson(
            { ok: false, error: 'Too many failed admin authentication attempts. Please retry later.' },
            429,
            { 'Retry-After': '60' }
          );
        }
        if (!auth.verified) {
          return respondJson({ ok: false, error: 'Valid X-Admin-Key header required' }, 403);
        }
        const daysParam = Number(url.searchParams.get('days') || '30');
        const aggStub = env.METRICS_AGGREGATE.getByName('global-metrics');
        const report = await aggStub.getReport({
          days: Number.isFinite(daysParam) ? daysParam : 30,
          k: K_ANONYMITY_THRESHOLD,
          todayDateKey: toLocalDateKey(),
        });
        return respondJson({
          ok: true,
          analyticsEngineBound: Boolean(env?.ANALYTICS && typeof env.ANALYTICS.writeDataPoint === 'function'),
          report,
        });
      }

      // Family-scoped API endpoints routed directly to the family's SQLite Durable Object
      if (request.method === 'GET' && pathname === '/api/feedback-config') {
        const siteKey = String(env.TURNSTILE_SITEKEY || '').trim();
        const hasSecret = Boolean(String(env.TURNSTILE_SECRET || '').trim());
        return respondJson({
          ok: true,
          turnstileEnabled: Boolean(siteKey && hasSecret),
          turnstileSiteKey: siteKey && hasSecret ? siteKey : '',
          parentAuthRequired: true,
          maxPerFamilyPerDay: MAX_FEEDBACK_SUBMISSIONS_PER_FAMILY_PER_DAY,
        });
      }

      // Owner Private Triage API (`/api/admin/feedback`, `/api/admin/feedback/:id/triage`, `/api/admin/feedback/:id/status`)
      if (pathname === '/api/admin/feedback' || pathname.startsWith('/api/admin/feedback/')) {
        const expectedAdminKey = String(env.ADMIN_TRIAGE_KEY || '').trim();
        if (!expectedAdminKey) {
          return respondJson(
            {
              ok: false,
              error: 'ADMIN_TRIAGE_KEY secret is not configured on this Worker.',
              setupHint: 'Run: wrangler secret put ADMIN_TRIAGE_KEY',
            },
            503
          );
        }
        const inboxStub = env.FEEDBACK_INBOX.getByName('global-inbox');
        const suppliedAdminKey = (request.headers.get('x-admin-key') || '').trim();
        const auth = await inboxStub.verifyAdminKey(suppliedAdminKey, expectedAdminKey, { clientIp });
        if (auth.rateLimited) {
          return respondJson(
            { ok: false, error: 'Too many failed admin authentication attempts. Please retry later.' },
            429,
            { 'Retry-After': '60' }
          );
        }
        if (!auth.verified) {
          return respondJson({ ok: false, error: 'Valid X-Admin-Key header required' }, 403);
        }

        if (request.method === 'GET' && pathname === '/api/admin/feedback') {
          const statusFilter = (url.searchParams.get('status') || 'all').trim();
          const data = await inboxStub.listFeedback({ status: statusFilter });
          return respondJson({
            ok: true,
            items: data.items,
            counts: data.counts,
            integrations: {
              githubConfigured: Boolean(String(env.GITHUB_FEEDBACK_TOKEN || '').trim()),
              githubRepo: String(env.GITHUB_FEEDBACK_REPO || DEFAULT_GITHUB_FEEDBACK_REPO).trim(),
              telegramConfigured: Boolean(
                String(env.TELEGRAM_BOT_TOKEN || '').trim() && String(env.TELEGRAM_CHAT_ID || '').trim()
              ),
              turnstileConfigured: Boolean(
                String(env.TURNSTILE_SITEKEY || '').trim() && String(env.TURNSTILE_SECRET || '').trim()
              ),
            },
          });
        }

        const triageMatch = pathname.match(/^\/api\/admin\/feedback\/([^/]+)\/(triage|status)$/);
        if (request.method === 'POST' && triageMatch) {
          const guardErr = assertSameOriginJsonPost(request, url);
          if (guardErr) return guardErr;
          let fbId;
          try {
            fbId = decodeURIComponent(triageMatch[1]);
          } catch {
            return respondJson({ ok: false, error: 'Invalid feedback ID encoding' }, 400);
          }
          const parsed = await readBoundedJson(request);
          if (parsed.errorResponse) return parsed.errorResponse;
          const body = parsed.body;
          const action = triageMatch[2];

          if (action === 'triage') {
            const res = await inboxStub.triageFeedback(fbId, body, new Date().toISOString());
            if (!res.ok) return respondJson({ ok: false, error: res.error }, res.statusCode || 400);
            let finalItem = res.item;
            let githubIssueResult = null;
            if (
              finalItem.status === 'approved' &&
              res.createGitHubIssue &&
              !finalItem.githubIssueNumber
            ) {
              githubIssueResult = await createGitHubIssueForFeedback(env, finalItem);
              if (githubIssueResult.created) {
                const linked = await inboxStub.updateFeedbackStatus(
                  finalItem.id,
                  {
                    githubIssueNumber: githubIssueResult.issueNumber,
                    githubIssueUrl: githubIssueResult.issueUrl,
                  },
                  new Date().toISOString()
                );
                if (linked.ok) finalItem = linked.item;
              }
            }
            return respondJson({
              ok: true,
              item: finalItem,
              githubIssue: githubIssueResult,
            });
          }

          if (action === 'status') {
            const res = await inboxStub.updateFeedbackStatus(fbId, body, new Date().toISOString());
            if (!res.ok) return respondJson({ ok: false, error: res.error }, res.statusCode || 400);
            return respondJson({ ok: true, item: res.item });
          }
        }

        return respondJson({ ok: false, error: 'Method Not Allowed' }, 405);
      }

      const familyApiMatch = pathname.match(
        /^\/api\/f\/([a-z0-9]{10,32})\/(info|verify-parent|ui-preferences|learner-sync|community-feedback)$/
      );
      if (familyApiMatch && isValidFamilyId(familyApiMatch[1])) {
        const familyId = familyApiMatch[1];
        const resource = familyApiMatch[2];
        const stub = env.FAMILY_SPACE.getByName(familyId);
        await ensurePreviewFamilySeeded(env, url, familyId, stub);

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
          const result = await verifyParentKeyWithPreviewSupport(
            env,
            url,
            familyId,
            stub,
            candidateKey,
            { clientIp, countFailure: true }
          );
          if (!result.exists) {
            return respondJson({ ok: false, exists: false, error: 'Family not found' }, 404);
          }
          if (result.rateLimited) {
            console.warn(JSON.stringify({ level: 'warn', event: 'parent_verify_rate_limited' }));
            return respondJson(
              { ok: false, verified: false, error: 'Too many failed verification attempts. Please retry later.' },
              429,
              { 'Retry-After': '60' }
            );
          }
          if (!result.verified) {
            console.warn(JSON.stringify({ level: 'warn', event: 'parent_verify_failed' }));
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
          const auth = await verifyParentKeyWithPreviewSupport(env, url, familyId, stub, parentKey, {
            clientIp,
            countFailure: true,
          });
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

        if (request.method === 'POST' && resource === 'community-feedback') {
          const guardErr = assertSameOriginJsonPost(request, url);
          if (guardErr) return guardErr;
          const parentKey = (request.headers.get('x-parent-key') || '').trim();
          const auth = await verifyParentKeyWithPreviewSupport(env, url, familyId, stub, parentKey, {
            clientIp,
            countFailure: true,
          });
          if (!auth.exists) return respondJson({ ok: false, error: 'Family not found' }, 404);
          if (auth.rateLimited) {
            return respondJson(
              { ok: false, error: 'Too many failed authentication attempts. Please retry later.' },
              429,
              { 'Retry-After': '60' }
            );
          }
          if (!auth.verified) {
            return respondJson(
              { ok: false, error: 'フィードバックの送信には保護者専用ポータルの認証が必要です。' },
              403
            );
          }
          const parsed = await readBoundedJson(request);
          if (parsed.errorResponse) return parsed.errorResponse;
          const body = parsed.body;

          const tsResult = await verifyTurnstileIfConfigured(
            env,
            body?.turnstileToken,
            clientIp,
            url
          );
          if (!tsResult.ok) {
            return respondJson({ ok: false, error: tsResult.error }, 403);
          }

          const inboxStub = env.FEEDBACK_INBOX.getByName('global-inbox');
          const saved = await inboxStub.submitFeedback(body, {
            clientIp,
            familyId,
            nowIso: new Date().toISOString(),
          });
          if (!saved.ok) {
            if (saved.spam) {
              return respondJson({ ok: true, accepted: true, messageJa: 'ご意見を受け付けました。' }, 202);
            }
            return respondJson({ ok: false, error: saved.error }, saved.statusCode || 400);
          }
          if (ctx?.waitUntil) {
            ctx.waitUntil(
              sendTelegramFeedbackAlert(env, saved.item, `${url.origin}/admin/feedback`)
            );
          }
          return respondJson(
            {
              ok: true,
              id: saved.item.id,
              status: saved.item.status,
              messageJa: 'ご意見ありがとうございます！大切に確認いたします。',
            },
            201
          );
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
            todayDateKey: resolvePreservedDailyDateKey(synced.state),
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
            const auth = await verifyParentKeyWithPreviewSupport(env, url, familyId, stub, parentKey, {
              clientIp,
              countFailure: true,
            });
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
            todayDateKey: resolvePreservedDailyDateKey(body.state),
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
          if (Array.isArray(saved.analyticsEvents) && saved.analyticsEvents.length > 0 && ctx?.waitUntil) {
            ctx.waitUntil(
              recordAnalyticsEvents(env, saved.analyticsEvents, {
                dayKey: saved.analyticsDateKey || toLocalDateKey(),
              })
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

        // Private Owner Feedback Triage Console (including direct /admin-feedback.html)
        if (
          pathname === '/admin/feedback' ||
          pathname === '/admin/feedback/' ||
          pathname === '/admin/feedback.html' ||
          pathname === '/admin-feedback.html'
        ) {
          return serveHtmlAsset(
            env,
            url,
            '/admin-feedback.html',
            {
              'Cache-Control': 'no-store',
              'Referrer-Policy': 'no-referrer',
              'X-Robots-Tag': 'noindex, nofollow',
            },
            request.method
          );
        }

        // Private Owner Privacy-Preserving Metrics Dashboard
        if (
          pathname === '/admin/metrics' ||
          pathname === '/admin/metrics/' ||
          pathname === '/admin/metrics.html' ||
          pathname === '/admin-metrics.html'
        ) {
          return serveHtmlAsset(
            env,
            url,
            '/admin-metrics.html',
            {
              'Cache-Control': 'no-store',
              'Referrer-Policy': 'no-referrer',
              'X-Robots-Tag': 'noindex, nofollow',
            },
            request.method
          );
        }

        if (pathname === '/wardrobe-review' || pathname === '/wardrobe-review.html') {
          return serveHtmlAsset(
            env,
            url,
            '/wardrobe-review.html',
            {
              'Cache-Control': 'no-store',
              'Referrer-Policy': 'no-referrer',
              'X-Robots-Tag': 'noindex, nofollow',
            },
            request.method
          );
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

        const familyPageMatch = pathname.match(/^\/f\/([a-z0-9]{10,32})\/(kid|wardrobe|parent|design-review)\/?$/);
        if (familyPageMatch && isValidFamilyId(familyPageMatch[1])) {
          const role = familyPageMatch[2];
          const targetHtml =
            role === 'parent'
              ? '/parent.html'
              : role === 'design-review'
                ? '/design-review.html'
                : '/index.html';
          const turnstileConfigured = Boolean(
            String(env.TURNSTILE_SITEKEY || '').trim() && String(env.TURNSTILE_SECRET || '').trim()
          );
          const pageHeaders =
            role === 'kid' || role === 'wardrobe'
              ? {
                  'Referrer-Policy': 'no-referrer',
                  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
                }
              : {
                  'Referrer-Policy': 'no-referrer',
                  'Cache-Control': 'no-store',
                  ...(role === 'parent' && turnstileConfigured
                    ? { 'Content-Security-Policy': PARENT_TURNSTILE_CONTENT_SECURITY_POLICY }
                    : {}),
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
