/**
 * Single-responsibility domain module: Daily Session Progress, Set Deduplication & Cap.
 *
 * Tracks per-day session completion keyed by local calendar date (`YYYY-MM-DD`):
 *  - Enforces a healthy daily cap of `DAILY_SESSION_LIMIT` (4) completed sessions.
 *  - Records practiced item IDs, `(mode, itemId)` step keys, and session signatures
 *    so subsequent sessions on the same day refresh the kanji set without repeating.
 *  - Resets automatically when the local calendar date rolls over to a new day.
 */

import { clampElementaryGrade, getItemById } from './curriculum.js';
import {
  DEFAULT_LEARNING_TRACK,
  sanitizeLearningTrack,
  sanitizeTrackLevel,
} from './learningTracks.js';
import { isValidDateKey, shiftDateKey, toLocalDateKey } from './streakCalendar.js';

export const DAILY_SESSION_LIMIT = 4;

const VALID_STEP_KEY_RE = /^(reading|writing):(.+)$/;
const VALID_STEP_OUTCOMES = new Set(['clean', 'effort', 'wrong', 'gave_up', 'skipped']);
const VALID_COMPLETED_SOURCES = new Set(['curriculum', 'reinforcement', 'previous_review']);
const MAX_TRACKED_SIGNATURES = 16;
const MAX_TRACKED_ITEMS = 200;
const MAX_TRACKED_COMPLETED_SESSIONS = 8;
const MAX_STEPS_PER_COMPLETED_SESSION = 32;

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function toSafeNonNegInt(val, fallback = 0) {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? Math.floor(val) : fallback;
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    const n = Number(val.trim());
    return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
  }
  return fallback;
}

function sanitizeStringList(rawList, { maxItems = MAX_TRACKED_SIGNATURES, filter = null } = {}) {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of rawList) {
    if (typeof entry !== 'string') continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    if (filter && !filter(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

function normalizeDateKey(dateKey) {
  if (typeof dateKey === 'string' && isValidDateKey(dateKey)) {
    return dateKey;
  }
  return toLocalDateKey();
}

/**
 * Resolves the calendar date key to use when hydrating a synced learner state on a
 * timezone-agnostic server (e.g., Cloudflare Workers running in UTC while families
 * live in UTC-12..UTC+14). Preserves a valid `rawState.dailyProgress.dateKey` so
 * server-side sanitization never wipes a client's local-day count across UTC midnight.
 */
export function resolvePreservedDailyDateKey(rawState, fallbackDateKey = toLocalDateKey()) {
  const candidate = rawState?.dailyProgress?.dateKey;
  if (typeof candidate === 'string' && isValidDateKey(candidate)) {
    return candidate;
  }
  return normalizeDateKey(fallbackDateKey);
}

/**
 * Returns `true` when `dateKey` falls within ±1 calendar day of `utcDate`
 * (covering every real-world IANA timezone from UTC-12 to UTC+14).
 */
export function isDateKeyWithinUtcWindow(dateKey, utcDate) {
  if (!isValidDateKey(dateKey) || !isValidDateKey(utcDate)) return false;
  const minDate = shiftDateKey(utcDate, -1);
  const maxDate = shiftDateKey(utcDate, 1);
  return dateKey >= minDate && dateKey <= maxDate;
}

/**
 * Builds a canonical unordered signature for a session step queue based on
 * sorted unique `${mode}:${itemId}` pairs.
 */
export function buildSessionSignature(queueSteps) {
  if (!Array.isArray(queueSteps) || queueSteps.length === 0) return '';
  const uniqueKeys = new Set();
  for (const step of queueSteps) {
    if (!step || typeof step.itemId !== 'string') continue;
    const mode = step.mode === 'writing' ? 'writing' : step.mode === 'reading' ? 'reading' : null;
    if (!mode) continue;
    uniqueKeys.add(`${mode}:${step.itemId}`);
  }
  return [...uniqueKeys].sort().join(',');
}

/**
 * Builds an ordered signature preserving the exact sequence of `${mode}:${itemId}` steps.
 */
export function buildSessionSequenceSignature(queueSteps) {
  if (!Array.isArray(queueSteps) || queueSteps.length === 0) return '';
  return queueSteps
    .filter((step) => step && typeof step.itemId === 'string' && (step.mode === 'reading' || step.mode === 'writing'))
    .map((step) => `${step.mode}:${step.itemId}`)
    .join('>');
}

function sanitizeCompletedSessionRecord(raw, fallbackNumber = 1) {
  if (!isPlainObject(raw)) return null;
  const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
  const steps = [];
  for (const st of rawSteps) {
    if (!isPlainObject(st) || typeof st.itemId !== 'string') continue;
    if (!getItemById(st.itemId)) continue;
    const mode = st.mode === 'writing' ? 'writing' : st.mode === 'reading' ? 'reading' : null;
    if (!mode) continue;
    const outcome =
      typeof st.outcome === 'string' && VALID_STEP_OUTCOMES.has(st.outcome) ? st.outcome : 'clean';
    steps.push({
      itemId: st.itemId,
      mode,
      outcome,
      ...(st.isWeakRetry ? { isWeakRetry: true } : {}),
    });
    if (steps.length >= MAX_STEPS_PER_COMPLETED_SESSION) break;
  }
  if (steps.length === 0) return null;

  const learningTrack = sanitizeLearningTrack(raw.learningTrack ?? DEFAULT_LEARNING_TRACK);
  const grade = clampElementaryGrade(raw.grade ?? 1);
  const trackLevel = sanitizeTrackLevel(learningTrack, raw.trackLevel, grade);
  const source = VALID_COMPLETED_SOURCES.has(raw.source) ? raw.source : 'curriculum';
  const rawVariant = raw.setVariant;
  const setVariant =
    Number.isInteger(rawVariant) && rawVariant >= 0 && rawVariant <= 255 ? rawVariant : null;
  const setLabelJa =
    typeof raw.setLabelJa === 'string' && raw.setLabelJa.trim()
      ? raw.setLabelJa.trim().slice(0, 20)
      : setVariant !== null
        ? formatSetLabelJa(setVariant)
        : null;

  return {
    sessionNumber: Math.max(1, toSafeNonNegInt(raw.sessionNumber, fallbackNumber)),
    source,
    grade,
    learningTrack,
    trackLevel,
    setVariant,
    setLabelJa,
    completedAt:
      typeof raw.completedAt === 'string' && raw.completedAt.length > 0
        ? raw.completedAt.slice(0, 40)
        : null,
    answeredCount: toSafeNonNegInt(raw.answeredCount, steps.length),
    cleanCorrectCount: toSafeNonNegInt(raw.cleanCorrectCount, 0),
    hintedCount: toSafeNonNegInt(raw.hintedCount, 0),
    giveUpCount: toSafeNonNegInt(raw.giveUpCount, 0),
    skipCount: toSafeNonNegInt(raw.skipCount, 0),
    steps,
  };
}

function sanitizeCompletedSessionsList(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const rec = sanitizeCompletedSessionRecord(rawList[i], out.length + 1);
    if (rec) out.push(rec);
    if (out.length >= MAX_TRACKED_COMPLETED_SESSIONS) break;
  }
  return out;
}

/**
 * Returns a fresh empty daily progress snapshot for the given local calendar date key.
 */
export function createEmptyDailyProgress(todayDateKey = toLocalDateKey()) {
  return {
    dateKey: normalizeDateKey(todayDateKey),
    sessionsCompleted: 0,
    setIndex: 0,
    practicedItemIds: [],
    practicedStepKeys: [],
    completedSignatures: [],
    completedSequenceSignatures: [],
    completedSessions: [],
    lastCompletedAt: null,
  };
}

/**
 * Validates and sanitizes persisted daily progress, rolling over cleanly to a fresh
 * 0/4 snapshot whenever the stored `dateKey` does not match `todayDateKey`.
 */
export function sanitizeDailyProgress(raw, { todayDateKey = toLocalDateKey() } = {}) {
  const safeToday = normalizeDateKey(todayDateKey);
  if (!isPlainObject(raw)) {
    return createEmptyDailyProgress(safeToday);
  }
  if (raw.dateKey !== safeToday) {
    return createEmptyDailyProgress(safeToday);
  }

  const sessionsCompleted = Math.min(99, toSafeNonNegInt(raw.sessionsCompleted, 0));
  const setIndex = Math.min(99, toSafeNonNegInt(raw.setIndex, sessionsCompleted));

  const practicedItemIds = sanitizeStringList(raw.practicedItemIds, {
    maxItems: MAX_TRACKED_ITEMS,
    filter: (id) => Boolean(getItemById(id)),
  });

  const practicedStepKeys = sanitizeStringList(raw.practicedStepKeys, {
    maxItems: MAX_TRACKED_ITEMS * 2,
    filter: (key) => {
      const m = VALID_STEP_KEY_RE.exec(key);
      return Boolean(m && getItemById(m[2]));
    },
  });

  const completedSignatures = sanitizeStringList(raw.completedSignatures, {
    maxItems: MAX_TRACKED_SIGNATURES,
  });

  const completedSequenceSignatures = sanitizeStringList(raw.completedSequenceSignatures, {
    maxItems: MAX_TRACKED_SIGNATURES,
  });

  const completedSessions = sanitizeCompletedSessionsList(raw.completedSessions);

  const lastCompletedAt =
    typeof raw.lastCompletedAt === 'string' && raw.lastCompletedAt.length > 0
      ? raw.lastCompletedAt.slice(0, 40)
      : null;

  return {
    dateKey: safeToday,
    sessionsCompleted,
    setIndex,
    practicedItemIds,
    practicedStepKeys,
    completedSignatures,
    completedSequenceSignatures,
    completedSessions,
    lastCompletedAt,
  };
}

/**
 * Ensures daily progress matches `todayDateKey`, resetting on calendar day rollover.
 */
export function ensureDailyProgressForDate(dailyProgress, todayDateKey = toLocalDateKey()) {
  return sanitizeDailyProgress(dailyProgress, { todayDateKey });
}

/**
 * Records a completed session (answeredCount > 0) into today's daily progress.
 */
export function recordCompletedDailySession(
  dailyProgress,
  {
    queueSteps = [],
    sessionSummary = null,
    nowIso = new Date().toISOString(),
    todayDateKey = toLocalDateKey(nowIso),
  } = {}
) {
  const current = ensureDailyProgressForDate(dailyProgress, todayDateKey);
  const signature = buildSessionSignature(queueSteps);
  const seqSignature = buildSessionSequenceSignature(queueSteps);

  const itemSet = new Set(current.practicedItemIds);
  const stepKeySet = new Set(current.practicedStepKeys);
  for (const step of Array.isArray(queueSteps) ? queueSteps : []) {
    if (!step || typeof step.itemId !== 'string') continue;
    if (getItemById(step.itemId)) {
      itemSet.add(step.itemId);
    }
    if ((step.mode === 'reading' || step.mode === 'writing') && getItemById(step.itemId)) {
      stepKeySet.add(`${step.mode}:${step.itemId}`);
    }
  }

  const sigSet = new Set(current.completedSignatures);
  if (signature) sigSet.add(signature);

  const seqSigSet = new Set(current.completedSequenceSignatures);
  if (seqSignature) seqSigSet.add(seqSignature);

  const nextCompletedAt = typeof nowIso === 'string' ? nowIso : new Date().toISOString();
  const nextSessionNumber = current.sessionsCompleted + 1;
  let nextCompletedSessions = [...current.completedSessions];
  if (Array.isArray(queueSteps) && queueSteps.length > 0) {
    const rawStepOutcomes = isPlainObject(sessionSummary?.stepOutcomes)
      ? sessionSummary.stepOutcomes
      : {};
    const recordCandidate = sanitizeCompletedSessionRecord(
      {
        sessionNumber: nextSessionNumber,
        source: sessionSummary?.source || 'curriculum',
        grade: sessionSummary?.grade ?? 1,
        learningTrack: sessionSummary?.learningTrack ?? DEFAULT_LEARNING_TRACK,
        trackLevel: sessionSummary?.trackLevel ?? null,
        setVariant: sessionSummary?.setVariant ?? null,
        setLabelJa: sessionSummary?.setLabelJa ?? null,
        completedAt: nextCompletedAt,
        answeredCount: sessionSummary?.answeredCount ?? queueSteps.length,
        cleanCorrectCount: sessionSummary?.cleanCorrectCount ?? 0,
        hintedCount: sessionSummary?.hintedCount ?? 0,
        giveUpCount: sessionSummary?.giveUpCount ?? 0,
        skipCount: sessionSummary?.skipCount ?? 0,
        steps: queueSteps.map((st, idx) => ({
          itemId: st?.itemId,
          mode: st?.mode,
          outcome: rawStepOutcomes[String(idx)] || 'clean',
          ...(st?.isWeakRetry ? { isWeakRetry: true } : {}),
        })),
      },
      nextSessionNumber
    );
    if (recordCandidate) {
      nextCompletedSessions.push(recordCandidate);
      if (nextCompletedSessions.length > MAX_TRACKED_COMPLETED_SESSIONS) {
        nextCompletedSessions = nextCompletedSessions.slice(-MAX_TRACKED_COMPLETED_SESSIONS);
      }
    }
  }

  return {
    dateKey: current.dateKey,
    sessionsCompleted: nextSessionNumber,
    setIndex: current.setIndex + 1,
    practicedItemIds: [...itemSet].slice(0, MAX_TRACKED_ITEMS),
    practicedStepKeys: [...stepKeySet].slice(0, MAX_TRACKED_ITEMS * 2),
    completedSignatures: [...sigSet].slice(-MAX_TRACKED_SIGNATURES),
    completedSequenceSignatures: [...seqSigSet].slice(-MAX_TRACKED_SIGNATURES),
    completedSessions: nextCompletedSessions,
    lastCompletedAt: nextCompletedAt,
  };
}

/**
 * Formats a concise kid-friendly Japanese label for a session set variant (`セット1`..`セット4`).
 */
export function formatSetLabelJa(variantIndex = 0) {
  const idx = Number.isInteger(variantIndex) && variantIndex >= 0 ? variantIndex : 0;
  return `セット${idx + 1}`;
}

/**
 * Returns `true` when the learner has reached or exceeded today's daily session limit.
 */
export function isDailyLimitReached(dailyProgress, todayDateKey = toLocalDateKey()) {
  const current = ensureDailyProgressForDate(dailyProgress, todayDateKey);
  return current.sessionsCompleted >= DAILY_SESSION_LIMIT;
}

/**
 * Creates a standardized HTTP 400 domain error for daily limit enforcement.
 */
export function createDailyLimitError(limit = DAILY_SESSION_LIMIT) {
  const err = new Error(
    `Daily session limit reached (${limit}/${limit}). Great job today! Come back tomorrow.`
  );
  err.statusCode = 400;
  err.code = 'DAILY_LIMIT_REACHED';
  return err;
}

/**
 * Throws `createDailyLimitError` if the learner has already completed `DAILY_SESSION_LIMIT`
 * sessions today.
 */
export function assertDailySessionAllowed(dailyProgress, { todayDateKey = toLocalDateKey() } = {}) {
  if (isDailyLimitReached(dailyProgress, todayDateKey)) {
    throw createDailyLimitError(DAILY_SESSION_LIMIT);
  }
}

/**
 * Builds the declarative SDUI view model for daily session progress and 4-slot meter.
 */
export function getDailySessionStatus(
  dailyProgress,
  {
    todayDateKey = toLocalDateKey(),
    hasInProgressSession = false,
    nextSetVariant = 0,
  } = {}
) {
  const current = ensureDailyProgressForDate(dailyProgress, todayDateKey);
  const completed = current.sessionsCompleted;
  const remaining = Math.max(0, DAILY_SESSION_LIMIT - completed);
  const limitReached = completed >= DAILY_SESSION_LIMIT;
  const safeVariant = Number.isInteger(nextSetVariant) && nextSetVariant >= 0 ? nextSetVariant : 0;

  const slots = [];
  for (let i = 0; i < DAILY_SESSION_LIMIT; i += 1) {
    let status;
    if (i < completed) {
      status = 'completed';
    } else if (i === completed && !limitReached && hasInProgressSession) {
      status = 'in_progress';
    } else if (i === completed && !limitReached) {
      status = 'next';
    } else {
      status = 'upcoming';
    }
    slots.push({
      index: i,
      number: i + 1,
      status,
    });
  }

  let statusMessageJa;
  let statusMessageJaAnnotated;
  let statusMessageEn;

  if (limitReached) {
    statusMessageJa = `きょうの ${DAILY_SESSION_LIMIT}かい ぜんぶ おわったよ！すごく がんばったね。また あした れんしゅうしよう！`;
    statusMessageJaAnnotated = `きょうの ${DAILY_SESSION_LIMIT}かい ぜんぶ おわったよ！すごく がんばったね。また あした れんしゅうしよう！`;
    statusMessageEn = `All ${DAILY_SESSION_LIMIT} sessions for today are complete! Great job — come back tomorrow.`;
  } else if (completed === 0) {
    statusMessageJa = `きょうは あと ${remaining}かい れんしゅう できるよ！`;
    statusMessageJaAnnotated = `きょうは あと ${remaining}かい れんしゅう できるよ！`;
    statusMessageEn = `You can practice ${remaining} ${remaining === 1 ? 'session' : 'sessions'} today!`;
  } else {
    statusMessageJa = `すごい！あたらしい かんじセットで あと ${remaining}かい できるよ！`;
    statusMessageJaAnnotated = `すごい！あたらしい かんじセットで あと ${remaining}かい できるよ！`;
    statusMessageEn = `Awesome! ${remaining} more ${remaining === 1 ? 'session' : 'sessions'} left today with a refreshed kanji set.`;
  }

  return {
    dateKey: current.dateKey,
    limit: DAILY_SESSION_LIMIT,
    sessionsCompletedToday: completed,
    remainingSessionsToday: remaining,
    dailyLimitReached: limitReached,
    practicedItemIdsToday: [...current.practicedItemIds],
    practicedStepKeysToday: [...current.practicedStepKeys],
    completedSessionSignaturesToday: [...current.completedSignatures],
    nextSetVariant: safeVariant,
    nextSetLabelJa: formatSetLabelJa(safeVariant),
    slots,
    statusMessageJa,
    statusMessageJaAnnotated,
    statusMessageEn,
  };
}
