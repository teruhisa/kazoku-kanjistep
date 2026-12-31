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
import { createDefaultCatalog } from './rewardEngine.js';
import { createInitialAppState } from './sessionEngine.js';
import { hydrateLearnerState } from './stateHydrator.js';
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
} = {}) {
  if (isParentAuthorized || !incomingState || typeof incomingState !== 'object') {
    return { state: incomingState, coinGain: 0, adjusted: false };
  }

  const lockedGrade = existingState ? existingState.grade : 1;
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

  const sessionGradeMismatch =
    incomingState.session?.source === 'curriculum' && incomingState.session?.grade !== lockedGrade;
  const gradeTampered = incomingState.grade !== lockedGrade || sessionGradeMismatch;
  const lowerGradesTampered = incomingState.includeLowerGrades !== lockedIncludeLowerGrades;

  let adjusted =
    gradeTampered ||
    lowerGradesTampered ||
    incomingState.companionMode !== lockedCompanionMode ||
    incomingState.designCandidate !== lockedDesignCandidate ||
    incomingCoins !== nextCoins ||
    incomingState.rewards?.spentCoins !== lockedSpentCoins ||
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
    companionMode: lockedCompanionMode,
    includeLowerGrades: lockedIncludeLowerGrades,
    designCandidate: lockedDesignCandidate,
    activeView: safeActiveView,
    mode: safeMode,
    source: safeSource,
    sessionOrder: safeSessionOrder,
    splitFlipped: safeSplitFlipped,
    session: safeSession,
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

  // Re-hydrate whenever curriculum constraints were tampered so session.queueSteps & savedSessions
  // are strictly re-filtered under the locked grade & includeLowerGrades policy.
  const finalState =
    gradeTampered || lowerGradesTampered
      ? hydrateLearnerState(candidate, { defaultDesignCandidate: lockedDesignCandidate })
      : candidate;

  return { state: finalState, coinGain, adjusted };
}
