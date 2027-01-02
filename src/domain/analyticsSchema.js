/**
 * Single-responsibility isomorphic domain module: Privacy-Preserving Analytics Schema,
 * Strict Closed-Allowlist Sanitizer, Coarse Bucketers, Zero-ID Cohort Milestone Calculator,
 * and Analytics Engine DataPoint Mapper.
 *
 * Security & COPPA / Zero-PII Guarantees:
 *  - Closed allowlist of event names and field keys per event.
 *  - Structurally rejects PII / tracking / free-text / URL / email / IP / UA / familyId / parentKey.
 *  - Shared identically across Cloudflare Workers, local Node server, and browser clients.
 */

import { getItemById, getStrokeDataForChar } from './curriculum.js';
import { isValidLearningTrack, isValidTrackLevel } from './learningTracks.js';
import { isValidDateKey, shiftDateKey } from './streakCalendar.js';

export const MAX_TELEMETRY_BATCH_SIZE = 20;
export const MAX_TELEMETRY_BODY_BYTES = 16 * 1024;
export const K_ANONYMITY_THRESHOLD = 5;

export const ANALYTICS_EVENT_NAMES = Object.freeze([
  'funnel_step',
  'card_resolved',
  'writing_miss',
  'session_end',
  'engagement_action',
  'cohort_milestone',
  'daily_health',
  'client_health',
]);

const FUNNEL_STEPS = new Set([
  'landing_view',
  'family_created',
  'kid_open',
  'parent_open',
  'first_card',
  'first_session_done',
]);

const UI_LANGS = new Set(['ja', 'en']);
const DEVICE_CLASSES = new Set(['ipad_pencil', 'tablet_touch', 'mobile', 'desktop', 'unknown']);
const STUDY_MODES = new Set(['reading', 'writing']);
const CARD_OUTCOMES = new Set(['clean', 'retry', 'hint', 'give_up', 'skip']);
const HINT_KINDS = new Set(['none', 'en', 'choice', 'both']);
const INPUT_TYPES = new Set(['pencil', 'touch', 'mouse', 'kbd', 'unknown']);
const DURATION_BUCKETS = new Set(['<3s', '3-8s', '8-20s', '20s+']);
const WRITING_MISS_REASONS = new Set(['stroke_count', 'shape']);
const STROKE_DELTA_BUCKETS = new Set(['-2+', '-1', '0', '+1', '+2+']);
const SESSION_SOURCES = new Set(['curriculum', 'reinforcement', 'previous_review', 'rescue']);
const SESSION_STATUSES = new Set(['completed', 'abandoned']);
const DAILY_SLOTS = new Set([1, 2, 3, 4]);
const CARDS_DONE_BUCKETS = new Set(['0', '1-3', '4-7', '8-11', '12+']);
const CLEAN_RATE_BUCKETS = new Set(['0-24', '25-49', '50-74', '75-99', '100']);
const COMPLETION_TIERS = new Set(['hanamaru', 'great', 'good', 'effort', 'skipped_all', 'none']);
const ENGAGEMENT_FEATURES = new Set([
  'daily_quest_clear',
  'daily_chest_open',
  'streak_shield_used',
  'parent_praise_sent',
  'parent_praise_opened',
  'reward_redeemed',
  'mascot_pet',
  'kanji_zukan_open',
  'wardrobe_open',
  'audio_play',
  'companion_change',
  'theme_change',
]);
const ENGAGEMENT_VARIANTS = new Set([
  'none',
  'cat',
  'corgi',
  'auto',
  'off',
  'seasonal',
  'mp3',
  'tts',
  'mask',
  'default',
  'reading',
  'writing',
  'preset_1',
  'preset_2',
  'preset_3',
  'preset_4',
]);
const COHORT_MILESTONES = Object.freeze([
  { id: 'd0', minDays: 0 },
  { id: 'd1', minDays: 1 },
  { id: 'd3', minDays: 3 },
  { id: 'd7', minDays: 7 },
  { id: 'd14', minDays: 14 },
  { id: 'd30', minDays: 30 },
]);
const COHORT_MILESTONE_IDS = new Set(COHORT_MILESTONES.map((m) => m.id));
const SESSIONS_BUCKETS = new Set(['1', '2', '3', '4']);
const STREAK_BUCKETS = new Set(['0', '1-2', '3-6', '7-13', '14-29', '30+']);
const BANK_SIZE_BUCKETS = new Set(['0', '1-5', '6-15', '16+']);
const CLIENT_HEALTH_CODES = new Set([
  'sync_409_recovered',
  'audio_mp3_fallback_tts',
  'qr_scan_fail',
  'storage_quota',
]);

// Explicitly blocked keys (defense-in-depth; unknown keys are also rejected by closed allowlists)
export const FORBIDDEN_TELEMETRY_KEYS = Object.freeze([
  'familyId',
  'family_id',
  'parentKey',
  'parent_key',
  'familyName',
  'family_name',
  'email',
  'ip',
  'ipAddress',
  'ip_address',
  'userAgent',
  'user_agent',
  'ua',
  'referer',
  'referrer',
  'url',
  'href',
  'pathname',
  'query',
  'search',
  'message',
  'text',
  'note',
  'notes',
  'title',
  'titleJa',
  'titleEn',
  'custom',
  'cookie',
  'cookies',
  'deviceId',
  'device_id',
  'userId',
  'user_id',
  'clientId',
  'client_id',
  'token',
  'key',
  'name',
  'kidName',
]);
const FORBIDDEN_KEY_SET = new Set(FORBIDDEN_TELEMETRY_KEYS.map((k) => k.toLowerCase()));

const ISO_WEEK_RE = /^20\d{2}-W(0[1-9]|[1-4]\d|5[0-3])$/;
const TAB_NONCE_RE = /^[a-z0-9]{8,24}$/;
const UNSAFE_STRING_RE = /(https?:\/\/|\/\/|\/f\/|[?&]k=|@|\b\d{1,3}(?:\.\d{1,3}){3}\b)/i;

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function hasUnsafeString(val) {
  return typeof val !== 'string' || val.length > 48 || UNSAFE_STRING_RE.test(val);
}

function validateAllowedKeys(obj, allowedSet) {
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEY_SET.has(key.toLowerCase())) {
      return { ok: false, reason: `forbidden_key:${key}` };
    }
    if (!allowedSet.has(key)) {
      return { ok: false, reason: `unexpected_key:${key}` };
    }
  }
  return { ok: true };
}

function checkEnum(val, set, fieldName) {
  if (typeof val !== 'string' || hasUnsafeString(val) || !set.has(val)) {
    return { ok: false, reason: `invalid_${fieldName}` };
  }
  return { ok: true, value: val };
}

export function validateTabNonce(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  return TAB_NONCE_RE.test(trimmed) ? trimmed : '';
}

export function bucketDurationMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 3_000) return '<3s';
  if (n < 8_000) return '3-8s';
  if (n < 20_000) return '8-20s';
  return '20s+';
}

export function bucketStrokeDelta(userStrokeCount, expectedStrokeCount) {
  const u = Number(userStrokeCount);
  const e = Number(expectedStrokeCount);
  if (!Number.isFinite(u) || !Number.isFinite(e)) return '0';
  const diff = Math.round(u - e);
  if (diff <= -2) return '-2+';
  if (diff === -1) return '-1';
  if (diff === 0) return '0';
  if (diff === 1) return '+1';
  return '+2+';
}

export function bucketCardsDone(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n === 0) return '0';
  if (n <= 3) return '1-3';
  if (n <= 7) return '4-7';
  if (n <= 11) return '8-11';
  return '12+';
}

export function bucketCleanRate(pct) {
  const n = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  if (n === 100) return '100';
  if (n >= 75) return '75-99';
  if (n >= 50) return '50-74';
  if (n >= 25) return '25-49';
  return '0-24';
}

export function bucketSessionsCount(count) {
  const n = Math.max(1, Math.floor(Number(count) || 1));
  if (n >= 4) return '4';
  return String(n);
}

export function bucketStreakDays(days) {
  const n = Math.max(0, Math.floor(Number(days) || 0));
  if (n === 0) return '0';
  if (n <= 2) return '1-2';
  if (n <= 6) return '3-6';
  if (n <= 13) return '7-13';
  if (n <= 29) return '14-29';
  return '30+';
}

export function bucketBankSize(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n === 0) return '0';
  if (n <= 5) return '1-5';
  if (n <= 15) return '6-15';
  return '16+';
}

const EVENT_SCHEMAS = Object.freeze({
  funnel_step: {
    keys: new Set(['event', 'step', 'uiLang', 'deviceClass']),
    validate(raw) {
      const step = checkEnum(raw.step, FUNNEL_STEPS, 'step');
      if (!step.ok) return step;
      const uiLang = raw.uiLang === undefined ? { ok: true, value: 'ja' } : checkEnum(raw.uiLang, UI_LANGS, 'uiLang');
      if (!uiLang.ok) return uiLang;
      const deviceClass =
        raw.deviceClass === undefined
          ? { ok: true, value: 'unknown' }
          : checkEnum(raw.deviceClass, DEVICE_CLASSES, 'deviceClass');
      if (!deviceClass.ok) return deviceClass;
      return {
        ok: true,
        event: {
          event: 'funnel_step',
          step: step.value,
          uiLang: uiLang.value,
          deviceClass: deviceClass.value,
        },
      };
    },
  },

  card_resolved: {
    keys: new Set(['event', 'itemId', 'mode', 'track', 'level', 'outcome', 'hintKind', 'inputType', 'durationBucket']),
    validate(raw) {
      if (typeof raw.itemId !== 'string' || hasUnsafeString(raw.itemId) || !getItemById(raw.itemId)) {
        return { ok: false, reason: 'invalid_itemId' };
      }
      const mode = checkEnum(raw.mode, STUDY_MODES, 'mode');
      if (!mode.ok) return mode;
      if (!isValidLearningTrack(raw.track)) return { ok: false, reason: 'invalid_track' };
      const levelStr = String(raw.level ?? '').trim();
      if (!isValidTrackLevel(raw.track, levelStr)) return { ok: false, reason: 'invalid_level' };
      const outcome = checkEnum(raw.outcome, CARD_OUTCOMES, 'outcome');
      if (!outcome.ok) return outcome;
      const hintKind =
        raw.hintKind === undefined ? { ok: true, value: 'none' } : checkEnum(raw.hintKind, HINT_KINDS, 'hintKind');
      if (!hintKind.ok) return hintKind;
      const inputType =
        raw.inputType === undefined
          ? { ok: true, value: 'unknown' }
          : checkEnum(raw.inputType, INPUT_TYPES, 'inputType');
      if (!inputType.ok) return inputType;
      const durationBucket =
        raw.durationBucket === undefined
          ? { ok: true, value: '3-8s' }
          : checkEnum(raw.durationBucket, DURATION_BUCKETS, 'durationBucket');
      if (!durationBucket.ok) return durationBucket;

      const normalizedLevel = raw.track === 'mext-elem' ? levelStr : levelStr.toUpperCase();
      return {
        ok: true,
        event: {
          event: 'card_resolved',
          itemId: raw.itemId,
          mode: mode.value,
          track: raw.track,
          level: normalizedLevel,
          outcome: outcome.value,
          hintKind: hintKind.value,
          inputType: inputType.value,
          durationBucket: durationBucket.value,
        },
      };
    },
  },

  writing_miss: {
    keys: new Set(['event', 'char', 'reason', 'deltaBucket', 'inputType']),
    validate(raw) {
      if (typeof raw.char !== 'string' || Array.from(raw.char).length !== 1 || !getStrokeDataForChar(raw.char)) {
        return { ok: false, reason: 'invalid_char' };
      }
      const reason = checkEnum(raw.reason, WRITING_MISS_REASONS, 'reason');
      if (!reason.ok) return reason;
      const deltaBucket =
        raw.deltaBucket === undefined
          ? { ok: true, value: '0' }
          : checkEnum(raw.deltaBucket, STROKE_DELTA_BUCKETS, 'deltaBucket');
      if (!deltaBucket.ok) return deltaBucket;
      const inputType =
        raw.inputType === undefined
          ? { ok: true, value: 'unknown' }
          : checkEnum(raw.inputType, INPUT_TYPES, 'inputType');
      if (!inputType.ok) return inputType;
      return {
        ok: true,
        event: {
          event: 'writing_miss',
          char: raw.char,
          reason: reason.value,
          deltaBucket: deltaBucket.value,
          inputType: inputType.value,
        },
      };
    },
  },

  session_end: {
    keys: new Set([
      'event',
      'source',
      'status',
      'dailySlot',
      'cardsDoneBucket',
      'cleanRateBucket',
      'completionTier',
      'track',
      'level',
    ]),
    validate(raw) {
      const source = checkEnum(raw.source, SESSION_SOURCES, 'source');
      if (!source.ok) return source;
      const status = checkEnum(raw.status, SESSION_STATUSES, 'status');
      if (!status.ok) return status;
      const slotNum = Number(raw.dailySlot ?? 1);
      if (!Number.isInteger(slotNum) || !DAILY_SLOTS.has(slotNum)) {
        return { ok: false, reason: 'invalid_dailySlot' };
      }
      const cardsDoneBucket =
        raw.cardsDoneBucket === undefined
          ? { ok: true, value: '0' }
          : checkEnum(raw.cardsDoneBucket, CARDS_DONE_BUCKETS, 'cardsDoneBucket');
      if (!cardsDoneBucket.ok) return cardsDoneBucket;
      const cleanRateBucket =
        raw.cleanRateBucket === undefined
          ? { ok: true, value: '0-24' }
          : checkEnum(raw.cleanRateBucket, CLEAN_RATE_BUCKETS, 'cleanRateBucket');
      if (!cleanRateBucket.ok) return cleanRateBucket;
      const completionTier =
        raw.completionTier === undefined
          ? { ok: true, value: 'none' }
          : checkEnum(raw.completionTier, COMPLETION_TIERS, 'completionTier');
      if (!completionTier.ok) return completionTier;
      const track = raw.track === undefined ? 'mext-elem' : raw.track;
      if (!isValidLearningTrack(track)) return { ok: false, reason: 'invalid_track' };
      const levelRaw = raw.level === undefined ? (track === 'mext-elem' ? '1' : track === 'jlpt' ? 'N5' : 'JH1') : String(raw.level).trim();
      if (!isValidTrackLevel(track, levelRaw)) return { ok: false, reason: 'invalid_level' };
      return {
        ok: true,
        event: {
          event: 'session_end',
          source: source.value,
          status: status.value,
          dailySlot: slotNum,
          cardsDoneBucket: cardsDoneBucket.value,
          cleanRateBucket: cleanRateBucket.value,
          completionTier: completionTier.value,
          track,
          level: track === 'mext-elem' ? levelRaw : levelRaw.toUpperCase(),
        },
      };
    },
  },

  engagement_action: {
    keys: new Set(['event', 'feature', 'variant']),
    validate(raw) {
      const feature = checkEnum(raw.feature, ENGAGEMENT_FEATURES, 'feature');
      if (!feature.ok) return feature;
      const variant =
        raw.variant === undefined
          ? { ok: true, value: 'none' }
          : checkEnum(raw.variant, ENGAGEMENT_VARIANTS, 'variant');
      if (!variant.ok) return variant;
      return {
        ok: true,
        event: {
          event: 'engagement_action',
          feature: feature.value,
          variant: variant.value,
        },
      };
    },
  },

  cohort_milestone: {
    keys: new Set(['event', 'cohortWeek', 'milestone', 'track', 'uiLang']),
    validate(raw) {
      if (typeof raw.cohortWeek !== 'string' || !ISO_WEEK_RE.test(raw.cohortWeek)) {
        return { ok: false, reason: 'invalid_cohortWeek' };
      }
      const milestone = checkEnum(raw.milestone, COHORT_MILESTONE_IDS, 'milestone');
      if (!milestone.ok) return milestone;
      const track = raw.track === undefined ? 'mext-elem' : raw.track;
      if (!isValidLearningTrack(track)) return { ok: false, reason: 'invalid_track' };
      const uiLang = raw.uiLang === undefined ? { ok: true, value: 'ja' } : checkEnum(raw.uiLang, UI_LANGS, 'uiLang');
      if (!uiLang.ok) return uiLang;
      return {
        ok: true,
        event: {
          event: 'cohort_milestone',
          cohortWeek: raw.cohortWeek,
          milestone: milestone.value,
          track,
          uiLang: uiLang.value,
        },
      };
    },
  },

  daily_health: {
    keys: new Set(['event', 'sessionsBucket', 'streakBucket', 'bankSizeBucket', 'parentActive7d', 'track']),
    validate(raw) {
      const sessionsBucket = checkEnum(raw.sessionsBucket, SESSIONS_BUCKETS, 'sessionsBucket');
      if (!sessionsBucket.ok) return sessionsBucket;
      const streakBucket = checkEnum(raw.streakBucket, STREAK_BUCKETS, 'streakBucket');
      if (!streakBucket.ok) return streakBucket;
      const bankSizeBucket = checkEnum(raw.bankSizeBucket, BANK_SIZE_BUCKETS, 'bankSizeBucket');
      if (!bankSizeBucket.ok) return bankSizeBucket;
      const pActive = Number(raw.parentActive7d ?? 0);
      if (pActive !== 0 && pActive !== 1) return { ok: false, reason: 'invalid_parentActive7d' };
      const track = raw.track === undefined ? 'mext-elem' : raw.track;
      if (!isValidLearningTrack(track)) return { ok: false, reason: 'invalid_track' };
      return {
        ok: true,
        event: {
          event: 'daily_health',
          sessionsBucket: sessionsBucket.value,
          streakBucket: streakBucket.value,
          bankSizeBucket: bankSizeBucket.value,
          parentActive7d: pActive,
          track,
        },
      };
    },
  },

  client_health: {
    keys: new Set(['event', 'code']),
    validate(raw) {
      const code = checkEnum(raw.code, CLIENT_HEALTH_CODES, 'code');
      if (!code.ok) return code;
      return {
        ok: true,
        event: {
          event: 'client_health',
          code: code.value,
        },
      };
    },
  },
});

/**
 * Strictly validates a single telemetry event against the closed allowlist schema.
 * Structurally rejects any unknown/forbidden key, free-text string, URL, email, or invalid enum.
 */
export function validateTelemetryEvent(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: 'event_not_object' };
  }
  const name = raw.event;
  if (typeof name !== 'string' || !Object.hasOwn(EVENT_SCHEMAS, name)) {
    return { ok: false, reason: 'unknown_event' };
  }
  const schema = EVENT_SCHEMAS[name];
  const keyCheck = validateAllowedKeys(raw, schema.keys);
  if (!keyCheck.ok) return keyCheck;
  return schema.validate(raw);
}

/**
 * Validates an incoming client telemetry batch envelope `{ events: [...], tabNonce? }`.
 * Client-facing endpoint may optionally reject server-only events (`cohort_milestone`, `daily_health`)
 * via `{ allowInternalEvents: false }`.
 */
export function validateTelemetryBatch(raw, { allowInternalEvents = false } = {}) {
  if (!isPlainObject(raw)) {
    return { ok: false, statusCode: 400, error: 'Telemetry body must be a JSON object', acceptedEvents: [], rejectedCount: 1, tabNonce: '' };
  }
  const topAllowed = new Set(['events', 'tabNonce']);
  const topCheck = validateAllowedKeys(raw, topAllowed);
  if (!topCheck.ok) {
    return { ok: false, statusCode: 400, error: `Invalid batch key: ${topCheck.reason}`, acceptedEvents: [], rejectedCount: 1, tabNonce: '' };
  }
  if (!Array.isArray(raw.events)) {
    return { ok: false, statusCode: 400, error: 'events must be an array', acceptedEvents: [], rejectedCount: 1, tabNonce: '' };
  }
  if (raw.events.length === 0) {
    return { ok: true, statusCode: 204, acceptedEvents: [], rejectedCount: 0, tabNonce: validateTabNonce(raw.tabNonce) };
  }
  if (raw.events.length > MAX_TELEMETRY_BATCH_SIZE) {
    return { ok: false, statusCode: 400, error: `Batch exceeds max ${MAX_TELEMETRY_BATCH_SIZE} events`, acceptedEvents: [], rejectedCount: raw.events.length, tabNonce: '' };
  }
  const acceptedEvents = [];
  let rejectedCount = 0;
  const reasons = [];
  for (const candidate of raw.events) {
    if (!allowInternalEvents && (candidate?.event === 'cohort_milestone' || candidate?.event === 'daily_health')) {
      rejectedCount += 1;
      reasons.push('internal_event_forbidden');
      continue;
    }
    const res = validateTelemetryEvent(candidate);
    if (res.ok) {
      acceptedEvents.push(res.event);
    } else {
      rejectedCount += 1;
      if (reasons.length < 5) reasons.push(res.reason);
    }
  }
  if (acceptedEvents.length === 0 && rejectedCount > 0) {
    return {
      ok: false,
      statusCode: 400,
      error: `All events rejected (${reasons.join(', ')})`,
      acceptedEvents: [],
      rejectedCount,
      tabNonce: '',
    };
  }
  return {
    ok: true,
    statusCode: 204,
    acceptedEvents,
    rejectedCount,
    tabNonce: validateTabNonce(raw.tabNonce),
  };
}

/**
 * Computes ISO-8601 week key (`YYYY-Www`) in UTC from a date string or ISO timestamp.
 */
export function toIsoWeekKey(input) {
  let d;
  if (typeof input === 'string' && isValidDateKey(input)) {
    const [y, m, day] = input.split('-').map(Number);
    d = new Date(Date.UTC(y, m - 1, day));
  } else {
    const parsed = input instanceof Date ? input : new Date(String(input || ''));
    if (Number.isNaN(parsed.getTime())) return '2026-W01';
    d = new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()));
  }
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d - yearStart) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function diffIsoDateDays(earlierKey, laterKey) {
  if (!isValidDateKey(earlierKey) || !isValidDateKey(laterKey)) return -1;
  const [y1, m1, d1] = earlierKey.split('-').map(Number);
  const [y2, m2, d2] = laterKey.split('-').map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/**
 * Computes zero-ID cohort milestones (`d0`/`d1`/`d3`/`d7`/`d14`/`d30`) to emit locally inside
 * `FamilySpaceDO.saveSync` using `family_analytics_flags` (never emits `familyId`).
 */
export function computeCohortMilestonesToEmit({
  createdAtIso,
  studyHistory = {},
  existingFlags = new Set(),
  track = 'mext-elem',
  uiLang = 'ja',
  analyticsEnabled = true,
} = {}) {
  if (analyticsEnabled === false) return { events: [], newFlags: [] };
  const createdDateKey = typeof createdAtIso === 'string' && createdAtIso.length >= 10
    ? createdAtIso.slice(0, 10)
    : '';
  if (!isValidDateKey(createdDateKey)) return { events: [], newFlags: [] };
  if (!studyHistory || typeof studyHistory !== 'object') return { events: [], newFlags: [] };

  const activeDates = Object.entries(studyHistory)
    .filter(([k, entry]) => isValidDateKey(k) && entry && (Number(entry.itemsAnswered) > 0 || Number(entry.sessionsCompleted) > 0))
    .map(([k]) => k)
    .sort();
  if (activeDates.length === 0) return { events: [], newFlags: [] };

  const latestActiveDate = activeDates[activeDates.length - 1];
  const daysSinceCreated = diffIsoDateDays(createdDateKey, latestActiveDate);
  if (daysSinceCreated < 0) return { events: [], newFlags: [] };

  const cohortWeek = toIsoWeekKey(createdDateKey);
  const safeTrack = isValidLearningTrack(track) ? track : 'mext-elem';
  const safeLang = UI_LANGS.has(uiLang) ? uiLang : 'ja';

  const events = [];
  const newFlags = [];
  for (const ms of COHORT_MILESTONES) {
    const flagKey = `ms:${ms.id}`;
    if (daysSinceCreated >= ms.minDays && !existingFlags.has(flagKey)) {
      const candidate = {
        event: 'cohort_milestone',
        cohortWeek,
        milestone: ms.id,
        track: safeTrack,
        uiLang: safeLang,
      };
      const check = validateTelemetryEvent(candidate);
      if (check.ok) {
        events.push(check.event);
        newFlags.push({ key: flagKey, value: latestActiveDate });
      }
    }
  }
  return { events, newFlags };
}

/**
 * Computes a once-per-day anonymous health snapshot for `FamilySpaceDO.saveSync`.
 */
export function computeDailyHealthEvent({
  dateKey,
  sessionsToday = 0,
  itemsToday = 0,
  currentStreak = 0,
  activeBankCount = 0,
  lastParentVisitDate = '',
  track = 'mext-elem',
  existingFlags = new Set(),
  analyticsEnabled = true,
} = {}) {
  if (analyticsEnabled === false) return { event: null, newFlag: null };
  if (!isValidDateKey(dateKey)) return { event: null, newFlag: null };
  if ((Number(sessionsToday) || 0) <= 0 && (Number(itemsToday) || 0) <= 0) {
    return { event: null, newFlag: null };
  }
  const flagKey = `dau:${dateKey}`;
  if (existingFlags.has(flagKey)) return { event: null, newFlag: null };

  const cutoff7d = shiftDateKey(dateKey, -6);
  const parentActive7d =
    isValidDateKey(lastParentVisitDate) && lastParentVisitDate >= cutoff7d && lastParentVisitDate <= dateKey
      ? 1
      : 0;
  const safeTrack = isValidLearningTrack(track) ? track : 'mext-elem';

  const candidate = {
    event: 'daily_health',
    sessionsBucket: bucketSessionsCount(sessionsToday > 0 ? sessionsToday : 1),
    streakBucket: bucketStreakDays(currentStreak),
    bankSizeBucket: bucketBankSize(activeBankCount),
    parentActive7d,
    track: safeTrack,
  };
  const check = validateTelemetryEvent(candidate);
  if (!check.ok) return { event: null, newFlag: null };
  return { event: check.event, newFlag: { key: flagKey, value: '1' } };
}

/**
 * Maps a validated event into a Cloudflare Workers Analytics Engine data point.
 * `blobs` (strings), `doubles` (numbers), `indexes` (sampling key = event name).
 * Never emits PII, IP, UA, URL, or familyId.
 */
export function toAnalyticsEngineDataPoint(event, { tabNonce = '', dateKey = '' } = {}) {
  const safeNonce = validateTabNonce(tabNonce);
  const safeDay = isValidDateKey(dateKey) ? dateKey : '';
  switch (event.event) {
    case 'funnel_step':
      return {
        blobs: [event.event, event.step, event.uiLang, event.deviceClass, safeNonce, safeDay],
        doubles: [1],
        indexes: [event.event],
      };
    case 'card_resolved':
      return {
        blobs: [
          event.event,
          event.itemId,
          event.mode,
          event.track,
          event.level,
          event.outcome,
          event.hintKind,
          event.inputType,
          event.durationBucket,
          safeNonce,
          safeDay,
        ],
        doubles: [1],
        indexes: [event.event],
      };
    case 'writing_miss':
      return {
        blobs: [event.event, event.char, event.reason, event.deltaBucket, event.inputType, safeNonce, safeDay],
        doubles: [1],
        indexes: [event.event],
      };
    case 'session_end':
      return {
        blobs: [
          event.event,
          event.source,
          event.status,
          event.cardsDoneBucket,
          event.cleanRateBucket,
          event.completionTier,
          event.track,
          event.level,
          safeNonce,
          safeDay,
        ],
        doubles: [1, event.dailySlot],
        indexes: [event.event],
      };
    case 'engagement_action':
      return {
        blobs: [event.event, event.feature, event.variant, safeNonce, safeDay],
        doubles: [1],
        indexes: [event.event],
      };
    case 'cohort_milestone':
      return {
        blobs: [event.event, event.cohortWeek, event.milestone, event.track, event.uiLang, safeDay],
        doubles: [1],
        indexes: [event.event],
      };
    case 'daily_health':
      return {
        blobs: [event.event, event.sessionsBucket, event.streakBucket, event.bankSizeBucket, event.track, safeDay],
        doubles: [1, event.parentActive7d],
        indexes: [event.event],
      };
    case 'client_health':
      return {
        blobs: [event.event, event.code, safeNonce, safeDay],
        doubles: [1],
        indexes: [event.event],
      };
    default:
      return null;
  }
}

/**
 * Safely writes validated events to optional Cloudflare Workers Analytics Engine (`env.ANALYTICS`).
 * Non-blocking and graceful no-op when `env.ANALYTICS` is unbound in local dev, previews, or tests.
 */
export function writeToAnalyticsEngine(env, events, { tabNonce = '', dateKey = '' } = {}) {
  const binding = env?.ANALYTICS;
  if (!binding || typeof binding.writeDataPoint !== 'function' || !Array.isArray(events)) {
    return 0;
  }
  let written = 0;
  for (const ev of events) {
    try {
      const point = toAnalyticsEngineDataPoint(ev, { tabNonce, dateKey });
      if (point) {
        binding.writeDataPoint(point);
        written += 1;
      }
    } catch {
      // Non-blocking best-effort: never fail user requests on optional Analytics Engine errors
    }
  }
  return written;
}
