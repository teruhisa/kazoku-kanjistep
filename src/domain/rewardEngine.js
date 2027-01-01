/**
 * Single-responsibility domain module: Positive Coin Gamification & Parent Reward Exchange.
 *
 * Design principles:
 *  - Strictly positive reinforcement: learners earn coins for clean answers, effort after
 *    hints/retries, combo streaks, Learning Bank graduations, and completing sessions.
 *    Wallet balance is never deducted on mistakes, hints, give-ups, or skips; in Reading
 *    mode, repeated wrong attempts (2+) incrementally reduce that card's effort coin
 *    award down to a positive floor (`MIN_EFFORT_COINS`).
 *  - Parents can exchange earned coins for real-world rewards (TV time, treats, stories,
 *    or custom rewards) and review the redemption history ledger.
 */

import {
  DEFAULT_WARDROBE_TICKET_COST,
  WARDROBE_TICKET_REWARD_ID,
} from './mascotWardrobe.js';

export const COIN_RULES = Object.freeze({
  CLEAN_CORRECT: 10,
  EFFORT_CORRECT: 5,
  READING_RETRY_PENALTY: 1,
  MIN_EFFORT_COINS: 1,
  COMBO_EVERY: 3,
  COMBO_BONUS: 5,
  BANK_GRADUATION_BONUS: 15,
  CHAINED_SESSION_BONUS: 20,
  SHORT_SESSION_BONUS: 10,
});

export const DEFAULT_PARENT_REWARDS = Object.freeze([
  Object.freeze({
    id: 'tv-15',
    titleJa: 'テレビ 15ふん',
    titleEn: '15 min TV Time',
    icon: '📺',
    cost: 50,
    isDefault: true,
  }),
  Object.freeze({
    id: 'tv-30',
    titleJa: 'テレビ・ゲーム 30ふん',
    titleEn: '30 min TV / Game Time',
    icon: '🎮',
    cost: 100,
    isDefault: true,
  }),
  Object.freeze({
    id: 'snack-treat',
    titleJa: 'すきなおやつ 1つ',
    titleEn: 'Pick a Favorite Snack',
    icon: '🍨',
    cost: 80,
    isDefault: true,
  }),
  Object.freeze({
    id: 'bedtime-story',
    titleJa: 'よみきかせ もう1さつ',
    titleEn: 'Extra Bedtime Story',
    icon: '📚',
    cost: 40,
    isDefault: true,
  }),
  Object.freeze({
    id: WARDROBE_TICKET_REWARD_ID,
    titleJa: 'マスコットきせかえチケット 1まい',
    titleEn: '1 Mascot Dress-Up Ticket',
    icon: '🎟️',
    cost: DEFAULT_WARDROBE_TICKET_COST,
    kind: 'wardrobe_ticket',
    isDefault: true,
  }),
]);

const MAX_CATALOG_ITEMS = 24;
const MAX_REDEMPTIONS = 100;
const MAX_SAFE_COINS = 999_999_999;
const ALLOWED_ICONS = new Set(['📺', '🎮', '🍨', '📚', '🎁', '⭐', '🎨', '🚲', '🍕', '🎬', '🎵', '⚽', '🎟️']);

export function isWardrobeTicketReward(reward) {
  if (!reward || typeof reward !== 'object') return false;
  return reward.kind === 'wardrobe_ticket' || reward.id === WARDROBE_TICKET_REWARD_ID;
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function toSafeNonNegInt(val, fallback = 0, max = Number.MAX_SAFE_INTEGER) {
  if (typeof val === 'number') {
    return Number.isSafeInteger(val) && val >= 0 ? Math.min(max, val) : fallback;
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    const n = Number(val.trim());
    return Number.isSafeInteger(n) && n >= 0 ? Math.min(max, n) : fallback;
  }
  return fallback;
}

function sanitizeText(val, maxLen = 60) {
  if (typeof val !== 'string') return '';
  return val.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function sanitizeIcon(val) {
  return typeof val === 'string' && ALLOWED_ICONS.has(val) ? val : '🎁';
}

function normalizeCoinBreakdownLabelJa(label) {
  const clean = sanitizeText(label, 60);
  return clean.replace(/^がんばりコイン(?=$|\s*[（(])/, 'がんばり').slice(0, 40);
}

function normalizeCoinBreakdownLabelEn(label) {
  const clean = sanitizeText(label, 70);
  return clean.replace(/^Effort Coin(?=$|\s*\()/, 'Effort').slice(0, 50);
}

/**
 * Sanitizes coin award breakdown entries and migrates legacy effort-coin labels
 * so `コイン` / Coins remains the single user-facing currency.
 */
export function sanitizeCoinBreakdown(rawBreakdown) {
  if (!Array.isArray(rawBreakdown)) return [];
  return rawBreakdown
    .filter((b) => isPlainObject(b) && toSafeNonNegInt(b.amount, 0) > 0)
    .map((b) => ({
      labelJa: normalizeCoinBreakdownLabelJa(b.labelJa),
      labelEn: normalizeCoinBreakdownLabelEn(b.labelEn),
      amount: toSafeNonNegInt(b.amount, 0),
    }));
}

export function createDefaultCatalog() {
  return DEFAULT_PARENT_REWARDS.map((item) => ({ ...item }));
}

export function createInitialRewardsState() {
  return {
    coins: 0,
    lifetimeCoins: 0,
    spentCoins: 0,
    catalog: createDefaultCatalog(),
    redemptions: [],
    lastCoinEvent: null,
  };
}

/**
 * Computes positive effort coins for a resolved attempt that used a hint or retry.
 * In Reading mode, each additional wrong attempt beyond the first reduces the
 * effort award by `READING_RETRY_PENALTY`, floored at `MIN_EFFORT_COINS`.
 */
export function computeEffortCoinAmount({ mode = 'reading', failedAttempts = 0 } = {}) {
  if (mode !== 'reading') {
    return COIN_RULES.EFFORT_CORRECT;
  }
  const safeFailures = toSafeNonNegInt(failedAttempts, 0);
  const extraErrors = Math.max(0, safeFailures - 1);
  return Math.max(
    COIN_RULES.MIN_EFFORT_COINS,
    COIN_RULES.EFFORT_CORRECT - extraErrors * COIN_RULES.READING_RETRY_PENALTY
  );
}

/**
 * Pure positive-only coin award. Ignores non-positive deltas.
 */
export function awardCoins(rewardsState, { delta = 0, reason = 'study', breakdown = [], nowIso = new Date().toISOString() } = {}) {
  const safeState = sanitizeRewardsState(rewardsState);
  const safeDelta = toSafeNonNegInt(delta, 0);
  if (safeDelta <= 0) return safeState;

  const safeBreakdown = sanitizeCoinBreakdown(breakdown);

  return {
    ...safeState,
    coins: Math.min(MAX_SAFE_COINS, safeState.coins + safeDelta),
    lifetimeCoins: Math.min(MAX_SAFE_COINS, safeState.lifetimeCoins + safeDelta),
    lastCoinEvent: {
      delta: safeDelta,
      reason: sanitizeText(reason, 40) || 'study',
      breakdown: safeBreakdown,
      timestamp: typeof nowIso === 'string' ? nowIso : new Date().toISOString(),
    },
  };
}

/**
 * Exchanges earned coins for a parent reward in the catalog.
 */
export function redeemParentReward(rewardsState, { rewardId, nowIso = new Date().toISOString() } = {}) {
  const safeState = sanitizeRewardsState(rewardsState);
  const id = sanitizeText(rewardId, 60);
  const reward = safeState.catalog.find((r) => r.id === id);
  if (!reward) {
    const err = new Error('Selected reward was not found.');
    err.statusCode = 400;
    throw err;
  }
  if (safeState.coins < reward.cost) {
    const err = new Error(`Not enough coins (need ${reward.cost}, have ${safeState.coins}).`);
    err.statusCode = 400;
    throw err;
  }

  const stamp = typeof nowIso === 'string' ? nowIso : new Date().toISOString();
  const entry = {
    id: `red-${safeState.redemptions.length + 1}-${Date.parse(stamp) || 0}`,
    rewardId: reward.id,
    titleJa: reward.titleJa,
    titleEn: reward.titleEn,
    icon: reward.icon,
    cost: reward.cost,
    kind: isWardrobeTicketReward(reward) ? 'wardrobe_ticket' : 'standard',
    redeemedAt: stamp,
  };

  return {
    ...safeState,
    coins: safeState.coins - reward.cost,
    spentCoins: safeState.spentCoins + reward.cost,
    redemptions: [entry, ...safeState.redemptions].slice(0, MAX_REDEMPTIONS),
  };
}

/**
 * Exchanges earned coins for 1 Dress-Up Ticket even if an existing family's saved
 * catalog predates the built-in `wardrobe-ticket` item.
 */
export function redeemStandaloneWardrobeTicket(
  rewardsState,
  { cost = DEFAULT_WARDROBE_TICKET_COST, nowIso = new Date().toISOString() } = {}
) {
  const safeState = sanitizeRewardsState(rewardsState);
  const existingItem = safeState.catalog.find((r) => isWardrobeTicketReward(r));
  if (existingItem) {
    return redeemParentReward(safeState, { rewardId: existingItem.id, nowIso });
  }
  const parsedCost = toSafeNonNegInt(cost, DEFAULT_WARDROBE_TICKET_COST);
  if (parsedCost < 1 || parsedCost > 9999) {
    const err = new Error('Ticket coin cost must be an integer between 1 and 9999.');
    err.statusCode = 400;
    throw err;
  }
  if (safeState.coins < parsedCost) {
    const err = new Error(`Not enough coins (need ${parsedCost}, have ${safeState.coins}).`);
    err.statusCode = 400;
    throw err;
  }
  const stamp = typeof nowIso === 'string' ? nowIso : new Date().toISOString();
  const entry = {
    id: `red-${safeState.redemptions.length + 1}-${Date.parse(stamp) || 0}`,
    rewardId: WARDROBE_TICKET_REWARD_ID,
    titleJa: 'マスコットきせかえチケット 1まい',
    titleEn: '1 Mascot Dress-Up Ticket',
    icon: '🎟️',
    cost: parsedCost,
    kind: 'wardrobe_ticket',
    redeemedAt: stamp,
  };
  return {
    ...safeState,
    coins: safeState.coins - parsedCost,
    spentCoins: safeState.spentCoins + parsedCost,
    redemptions: [entry, ...safeState.redemptions].slice(0, MAX_REDEMPTIONS),
  };
}

/**
 * Adds a custom parent reward to the exchange catalog.
 */
export function addParentReward(rewardsState, { titleJa, titleEn, icon = '🎁', cost } = {}) {
  const safeState = sanitizeRewardsState(rewardsState);
  if (safeState.catalog.length >= MAX_CATALOG_ITEMS) {
    const err = new Error(`Reward catalog is full (max ${MAX_CATALOG_ITEMS} items).`);
    err.statusCode = 400;
    throw err;
  }

  const cleanJa = sanitizeText(titleJa, 60);
  const cleanEn = sanitizeText(titleEn, 60);
  const resolvedJa = cleanJa || cleanEn;
  const resolvedEn = cleanEn || cleanJa;
  if (!resolvedJa) {
    const err = new Error('Reward title is required.');
    err.statusCode = 400;
    throw err;
  }

  const parsedCost = toSafeNonNegInt(cost, 0);
  if (parsedCost < 1 || parsedCost > 9999) {
    const err = new Error('Reward coin cost must be an integer between 1 and 9999.');
    err.statusCode = 400;
    throw err;
  }

  const existingIds = new Set(safeState.catalog.map((r) => r.id));
  let seq = safeState.catalog.length + 1;
  let newId = `custom-${seq}`;
  while (existingIds.has(newId)) {
    seq += 1;
    newId = `custom-${seq}`;
  }

  return {
    ...safeState,
    catalog: [
      ...safeState.catalog,
      {
        id: newId,
        titleJa: resolvedJa,
        titleEn: resolvedEn,
        icon: sanitizeIcon(icon),
        cost: parsedCost,
        isDefault: false,
      },
    ],
  };
}

/**
 * Removes a reward from the parent exchange catalog.
 */
export function removeParentReward(rewardsState, { rewardId } = {}) {
  const safeState = sanitizeRewardsState(rewardsState);
  const id = sanitizeText(rewardId, 60);
  const nextCatalog = safeState.catalog.filter((r) => r.id !== id);
  if (nextCatalog.length === safeState.catalog.length) {
    return safeState;
  }
  return {
    ...safeState,
    catalog: nextCatalog,
  };
}

/**
 * Restores default parent rewards while preserving coin balance and redemption history.
 */
export function resetParentRewardsCatalog(rewardsState) {
  const safeState = sanitizeRewardsState(rewardsState);
  return {
    ...safeState,
    catalog: createDefaultCatalog(),
  };
}

/**
 * Sanitizes raw persisted reward state safely for hydration.
 */
export function sanitizeRewardsState(raw) {
  if (!isPlainObject(raw)) {
    return createInitialRewardsState();
  }

  const coins = toSafeNonNegInt(raw.coins, 0, MAX_SAFE_COINS);
  const spentCoins = toSafeNonNegInt(raw.spentCoins, 0, MAX_SAFE_COINS);
  const lifetimeCoins = Math.min(
    MAX_SAFE_COINS,
    Math.max(coins + spentCoins, toSafeNonNegInt(raw.lifetimeCoins, coins + spentCoins, MAX_SAFE_COINS))
  );

  let catalog;
  if (Array.isArray(raw.catalog)) {
    const seen = new Set();
    catalog = [];
    for (const item of raw.catalog.slice(0, MAX_CATALOG_ITEMS)) {
      if (!isPlainObject(item)) continue;
      const id = sanitizeText(item.id, 60);
      const titleJa = sanitizeText(item.titleJa || item.titleEn, 60);
      const titleEn = sanitizeText(item.titleEn || item.titleJa, 60);
      const cost = toSafeNonNegInt(item.cost, 0);
      if (!id || seen.has(id) || !titleJa || cost < 1 || cost > 9999) continue;
      seen.add(id);
      catalog.push({
        id,
        titleJa,
        titleEn,
        icon: sanitizeIcon(item.icon),
        cost,
        ...(isWardrobeTicketReward(item) ? { kind: 'wardrobe_ticket' } : {}),
        isDefault: Boolean(item.isDefault),
      });
    }
  } else {
    catalog = createDefaultCatalog();
  }

  const redemptions = [];
  if (Array.isArray(raw.redemptions)) {
    for (const r of raw.redemptions.slice(0, MAX_REDEMPTIONS)) {
      if (!isPlainObject(r)) continue;
      const id = sanitizeText(r.id, 80);
      const titleJa = sanitizeText(r.titleJa || r.titleEn, 60);
      const titleEn = sanitizeText(r.titleEn || r.titleJa, 60);
      const cost = toSafeNonNegInt(r.cost, 0);
      if (!id || !titleJa || cost < 1) continue;
      redemptions.push({
        id,
        rewardId: sanitizeText(r.rewardId, 60) || id,
        titleJa,
        titleEn,
        icon: sanitizeIcon(r.icon),
        cost,
        ...(r.kind === 'wardrobe_ticket' || r.rewardId === WARDROBE_TICKET_REWARD_ID
          ? { kind: 'wardrobe_ticket' }
          : {}),
        redeemedAt: typeof r.redeemedAt === 'string' ? r.redeemedAt : '1970-01-01T00:00:00.000Z',
      });
    }
  }

  let lastCoinEvent = null;
  if (isPlainObject(raw.lastCoinEvent)) {
    const delta = toSafeNonNegInt(raw.lastCoinEvent.delta, 0);
    if (delta > 0) {
      const breakdown = sanitizeCoinBreakdown(raw.lastCoinEvent.breakdown);
      lastCoinEvent = {
        delta,
        reason: sanitizeText(raw.lastCoinEvent.reason, 40) || 'study',
        breakdown,
        timestamp:
          typeof raw.lastCoinEvent.timestamp === 'string'
            ? raw.lastCoinEvent.timestamp
            : '1970-01-01T00:00:00.000Z',
      };
    }
  }

  return {
    coins,
    lifetimeCoins,
    spentCoins,
    catalog,
    redemptions,
    lastCoinEvent,
  };
}
