/**
 * Single-responsibility domain module: Learner Sync Authorization Policy.
 *
 * Enforces privilege separation between:
 *  - Parent Portal (`isParentAuthorized = true`, verified via `X-Parent-Key`):
 *    Full authority over grade, companion mascot, study/writing rules, reward catalog,
 *    reward redemptions, and coin balance.
 *  - Kid iPad (`isParentAuthorized = false`, family-ID-only sync):
 *    Can sync study progress, Learning Bank, mastery, daily sessions, streak calendar,
 *    ergonomic local input aids (`handPreference`, `pencilOnly`), and legitimately earned
 *    coins (bounded both per push AND per UTC day), but CANNOT alter parent-locked
 *    curriculum settings (`grade`, `companionMode`, `includeLowerGrades`, `designCandidate`),
 *    edit/redeem rewards, or forge arbitrary coin balances.
 */

import { DEFAULT_COMPANION_MODE } from './companionPresenter.js';
import {
  DEFAULT_LEARNING_TRACK,
  sanitizeLearningTrack,
  sanitizeTrackLevel,
} from './learningTracks.js';
import {
  createEmptyDailyProgress,
  isDateKeyWithinUtcWindow,
  resolvePreservedDailyDateKey,
} from './dailySessionTracker.js';
import { createDefaultCatalog } from './rewardEngine.js';
import {
  DEFAULT_COSTUME_ID,
  MASCOT_COSTUMES,
  sanitizeWardrobeState,
} from './mascotWardrobe.js';
import { createInitialAppState } from './sessionEngine.js';
import { hydrateLearnerState } from './stateHydrator.js';
import { isValidDateKey } from './streakCalendar.js';
import { DEFAULT_DESIGN_CANDIDATE_SLUG } from '../data/designCandidates.js';

export const MAX_KID_COIN_DELTA_PER_SYNC = 250;
export const MAX_KID_COINS_PER_DAY = 700;

/**
 * Enforces server-side authority boundaries on a hydrated incoming learner state.
 * Returns `{ state, coinGain, adjusted }`.
 */
export function enforceLearnerSyncAuthority({
  incomingState,
  existingState = null,
  isParentAuthorized = false,
  dailyKidCoinsUsed = 0,
  defaultDesignCandidate = DEFAULT_DESIGN_CANDIDATE_SLUG,
  utcDate = null,
} = {}) {
  if (isParentAuthorized || !incomingState || typeof incomingState !== 'object') {
    return { state: incomingState, coinGain: 0, adjusted: false };
  }

  const lockedGrade = existingState ? existingState.grade : 1;
  const lockedLearningTrack = existingState
    ? sanitizeLearningTrack(existingState.learningTrack)
    : DEFAULT_LEARNING_TRACK;
  const lockedTrackLevel = existingState
    ? sanitizeTrackLevel(lockedLearningTrack, existingState.trackLevel, lockedGrade)
    : String(lockedGrade);
  const lockedShowEnglishHintOnCard = existingState ? Boolean(existingState.showEnglishHintOnCard) : false;
  const lockedCompanionMode = existingState ? existingState.companionMode : DEFAULT_COMPANION_MODE;
  const lockedIncludeLowerGrades = existingState ? existingState.includeLowerGrades !== false : true;
  const lockedDesignCandidate = existingState
    ? existingState.designCandidate
    : defaultDesignCandidate;

  const existingRewards = existingState?.rewards || null;
  const lockedCatalog = existingRewards ? existingRewards.catalog : createDefaultCatalog();
  const lockedRedemptions = existingRewards ? existingRewards.redemptions : [];
  const lockedSpentCoins = existingRewards ? existingRewards.spentCoins : 0;
  const prevCoins = existingRewards ? existingRewards.coins : 0;
  const prevLifetimeCoins = existingRewards ? existingRewards.lifetimeCoins : 0;

  // Enforce strict ticket authority for Kid Wardrobe:
  //  - Kids can NEVER mint/increase tickets (parent reward redemption only).
  //  - Kids CAN spend existing parent-granted tickets (1 ticket = 1 costume) and
  //    freely equip any unlocked costume without parental approval.
  const existingWardrobe = sanitizeWardrobeState(existingState?.wardrobe);
  const incomingWardrobe = sanitizeWardrobeState(incomingState.wardrobe);
  const existingUnlockedSet = new Set(existingWardrobe.unlockedCostumes);
  const requestedNewUnlocks = incomingWardrobe.unlockedCostumes.filter(
    (id) => !existingUnlockedSet.has(id)
  );
  const maxSpendableTickets = existingWardrobe.tickets;
  const kidReportedTicketSpend = Math.max(
    0,
    existingWardrobe.tickets - Math.min(existingWardrobe.tickets, incomingWardrobe.tickets)
  );
  const allowedNewUnlockCount = Math.min(
    requestedNewUnlocks.length,
    kidReportedTicketSpend,
    maxSpendableTickets
  );
  const acceptedNewUnlocks = requestedNewUnlocks.slice(0, allowedNewUnlockCount);
  const finalUnlockedSet = new Set([...existingWardrobe.unlockedCostumes, ...acceptedNewUnlocks]);
  const safeUnlockedCostumes = MASCOT_COSTUMES.filter((c) => finalUnlockedSet.has(c.id)).map(
    (c) => c.id
  );
  const safeWardrobeTickets = Math.max(0, existingWardrobe.tickets - acceptedNewUnlocks.length);
  const safeEquippedByCompanion = {
    cat: finalUnlockedSet.has(incomingWardrobe.equippedByCompanion.cat)
      ? incomingWardrobe.equippedByCompanion.cat
      : existingWardrobe.equippedByCompanion.cat || DEFAULT_COSTUME_ID,
    corgi: finalUnlockedSet.has(incomingWardrobe.equippedByCompanion.corgi)
      ? incomingWardrobe.equippedByCompanion.corgi
      : existingWardrobe.equippedByCompanion.corgi || DEFAULT_COSTUME_ID,
  };
  const safeWardrobe = {
    tickets: safeWardrobeTickets,
    unlockedCostumes: safeUnlockedCostumes,
    equippedByCompanion: safeEquippedByCompanion,
  };
  const wardrobeTampered =
    incomingWardrobe.tickets !== safeWardrobe.tickets ||
    JSON.stringify(incomingWardrobe.unlockedCostumes) !== JSON.stringify(safeWardrobe.unlockedCostumes) ||
    JSON.stringify(incomingWardrobe.equippedByCompanion) !==
      JSON.stringify(safeWardrobe.equippedByCompanion);

  const safeDailyUsed =
    Number.isInteger(dailyKidCoinsUsed) && dailyKidCoinsUsed >= 0 ? dailyKidCoinsUsed : 0;
  const remainingDailyBudget = Math.max(0, MAX_KID_COINS_PER_DAY - safeDailyUsed);
  const maxAllowedGain = Math.min(MAX_KID_COIN_DELTA_PER_SYNC, remainingDailyBudget);

  const incomingCoins = Number.isSafeInteger(incomingState.rewards?.coins)
    ? incomingState.rewards.coins
    : prevCoins;
  // Kids can only gain coins (bounded per sync push AND per UTC day) and never deduct or forge.
  const nextCoins = Math.max(prevCoins, Math.min(incomingCoins, prevCoins + maxAllowedGain));
  const coinGain = nextCoins - prevCoins;
  const nextLifetimeCoins = Math.max(prevLifetimeCoins + coinGain, nextCoins + lockedSpentCoins);

  const incomingTrack = sanitizeLearningTrack(incomingState.learningTrack);
  const incomingTrackLevel = sanitizeTrackLevel(incomingTrack, incomingState.trackLevel, incomingState.grade);
  const sessionGradeMismatch =
    incomingState.session?.source === 'curriculum' &&
    ((lockedLearningTrack === 'mext-elem' && incomingState.session?.grade !== lockedGrade) ||
      (incomingState.session?.learningTrack && incomingState.session.learningTrack !== lockedLearningTrack) ||
      (incomingState.session?.trackLevel && incomingState.session.trackLevel !== lockedTrackLevel));
  const trackTampered =
    incomingTrack !== lockedLearningTrack || incomingTrackLevel !== lockedTrackLevel;
  const gradeTampered = incomingState.grade !== lockedGrade || trackTampered || sessionGradeMismatch;
  const lowerGradesTampered = incomingState.includeLowerGrades !== lockedIncludeLowerGrades;
  const englishHintTampered = Boolean(incomingState.showEnglishHintOnCard) !== lockedShowEnglishHintOnCard;

  // Protect daily session count & dateKey on unprivileged kid syncs:
  //  - Never allow lowering `sessionsCompleted` on the same local calendar date.
  //  - Once ≥1 session is completed on a local date, only allow rolling forward to a
  //    strictly newer date within ±1 day of server UTC (preventing clock-rewind or
  //    far-future spoofing to bypass the 4/4 daily cap while supporting all timezones).
  //  - When the existing record has 0 completed sessions (e.g., fresh family or a prior
  //    UTC-dated 0/4 placeholder), allow adopting the kid's real local date within ±1 day.
  const hasUtcGuard = typeof utcDate === 'string' && isValidDateKey(utcDate);
  const existingDaily =
    existingState?.dailyProgress && isValidDateKey(existingState.dailyProgress.dateKey)
      ? existingState.dailyProgress
      : null;
  const incomingDaily =
    incomingState.dailyProgress && isValidDateKey(incomingState.dailyProgress.dateKey)
      ? incomingState.dailyProgress
      : null;

  let safeDailyProgress = incomingState.dailyProgress;
  let dailyTampered = false;

  if (existingDaily) {
    const existingCount = Number(existingDaily.sessionsCompleted) || 0;
    const incomingCount = Number(incomingDaily?.sessionsCompleted) || 0;
    if (!incomingDaily) {
      safeDailyProgress = existingDaily;
      dailyTampered = true;
    } else if (incomingDaily.dateKey === existingDaily.dateKey) {
      if (incomingCount < existingCount) {
        safeDailyProgress = existingDaily;
        dailyTampered = true;
      }
    } else if (existingCount > 0) {
      const validNextDay =
        incomingDaily.dateKey > existingDaily.dateKey &&
        (!hasUtcGuard || isDateKeyWithinUtcWindow(incomingDaily.dateKey, utcDate));
      if (!validNextDay) {
        safeDailyProgress = existingDaily;
        dailyTampered = true;
      }
    } else if (hasUtcGuard && !isDateKeyWithinUtcWindow(incomingDaily.dateKey, utcDate)) {
      safeDailyProgress = existingDaily;
      dailyTampered = true;
    }
  } else if (
    hasUtcGuard &&
    (!incomingDaily || !isDateKeyWithinUtcWindow(incomingDaily.dateKey, utcDate))
  ) {
    safeDailyProgress = createEmptyDailyProgress(utcDate);
    dailyTampered = true;
  }

  let adjusted =
    gradeTampered ||
    lowerGradesTampered ||
    englishHintTampered ||
    dailyTampered ||
    incomingState.companionMode !== lockedCompanionMode ||
    incomingState.designCandidate !== lockedDesignCandidate ||
    incomingCoins !== nextCoins ||
    incomingState.rewards?.spentCoins !== lockedSpentCoins ||
    wardrobeTampered ||
    JSON.stringify(incomingState.rewards?.catalog || []) !== JSON.stringify(lockedCatalog) ||
    JSON.stringify(incomingState.rewards?.redemptions || []) !== JSON.stringify(lockedRedemptions);

  let safeSession = incomingState.session;
  let safeActiveView = incomingState.activeView;
  let safeMode = incomingState.mode;
  let safeSource = incomingState.source;
  let safeSessionOrder = incomingState.sessionOrder;
  let safeSplitFlipped = incomingState.splitFlipped;

  if (gradeTampered) {
    const fallback =
      existingState ||
      createInitialAppState({
        grade: lockedGrade,
        learningTrack: lockedLearningTrack,
        trackLevel: lockedTrackLevel,
        showEnglishHintOnCard: lockedShowEnglishHintOnCard,
        designCandidate: lockedDesignCandidate,
        companionMode: lockedCompanionMode,
      });
    safeSession = fallback.session;
    safeActiveView = fallback.activeView;
    safeMode = fallback.mode;
    safeSource = fallback.source;
    safeSessionOrder = fallback.sessionOrder;
    safeSplitFlipped = fallback.splitFlipped;
  }

  let safeLastCoinEvent = incomingState.rewards?.lastCoinEvent || null;
  if (safeLastCoinEvent && typeof safeLastCoinEvent === 'object') {
    const clampedDelta = Math.min(safeLastCoinEvent.delta || 0, Math.max(0, coinGain));
    if (clampedDelta <= 0) {
      safeLastCoinEvent = existingRewards?.lastCoinEvent || null;
    } else if (clampedDelta !== safeLastCoinEvent.delta) {
      safeLastCoinEvent = { ...safeLastCoinEvent, delta: clampedDelta };
    }
  }

  const candidate = {
    ...incomingState,
    grade: lockedGrade,
    learningTrack: lockedLearningTrack,
    trackLevel: lockedTrackLevel,
    showEnglishHintOnCard: lockedShowEnglishHintOnCard,
    companionMode: lockedCompanionMode,
    includeLowerGrades: lockedIncludeLowerGrades,
    designCandidate: lockedDesignCandidate,
    activeView: safeActiveView,
    mode: safeMode,
    source: safeSource,
    sessionOrder: safeSessionOrder,
    splitFlipped: safeSplitFlipped,
    dailyProgress: safeDailyProgress,
    session: safeSession,
    wardrobe: safeWardrobe,
    rewards: {
      ...incomingState.rewards,
      coins: nextCoins,
      lifetimeCoins: nextLifetimeCoins,
      spentCoins: lockedSpentCoins,
      catalog: lockedCatalog,
      redemptions: lockedRedemptions,
      lastCoinEvent: safeLastCoinEvent,
    },
  };

  // Re-hydrate whenever curriculum constraints or dailyProgress were tampered so session.queueSteps,
  // savedSessions, and 4/4 daily cap lock are strictly enforced under the learner's preserved dateKey.
  const finalState =
    gradeTampered || lowerGradesTampered || dailyTampered
      ? hydrateLearnerState(candidate, {
          defaultDesignCandidate: lockedDesignCandidate,
          todayDateKey: resolvePreservedDailyDateKey(candidate, utcDate || undefined),
        })
      : candidate;

  return { state: finalState, coinGain, adjusted };
}
