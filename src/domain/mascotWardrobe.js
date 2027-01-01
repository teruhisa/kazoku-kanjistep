/**
 * Single-responsibility domain module: Mascot Dress-Up Wardrobe & Ticket Economy.
 *
 * Design principles:
 *  - Parents keep 100% authority over coin spending by approving the built-in
 *    `きせかえチケット 1まい` reward (`1,500` coins ≈ 3 days of 4/4 completion,
 *    reachable even during the shortest 3-day seasonal event).
 *  - Once a ticket enters the child's account (`wardrobe.tickets >= 1`), the child
 *    can unlock any available costume (`1 ticket = 1 costume`) and freely switch
 *    among collected outfits inside the dedicated Kid Wardrobe page with ZERO
 *    parental approval required.
 *  - Data-driven catalog keyed to `seasonalEvents.js` IDs so future seasonal
 *    outfits drop in with zero logic changes.
 */

export const WARDROBE_TICKET_REWARD_ID = 'wardrobe-ticket';
export const DEFAULT_WARDROBE_TICKET_COST = 1500;
export const DEFAULT_COSTUME_ID = 'default';
export const MAX_WARDROBE_TICKETS = 999;

export const MASCOT_COSTUMES = Object.freeze([
  Object.freeze({
    id: DEFAULT_COSTUME_ID,
    seasonalEventId: null,
    labelJa: 'いつもの ようふく',
    labelEn: 'Classic Outfit',
    seasonLabelJa: 'つうじょう',
    seasonLabelEn: 'Standard',
    badgeEmoji: '✨',
    spriteSubdir: '',
    ticketCost: 0,
    available: true,
    isDefault: true,
    speechCatJa: 'いつもの リボンで がんばるにゃ〜！',
    speechCorgiJa: 'あかい マフラーで げんきいっぱい ワン！',
  }),
  Object.freeze({
    id: 'new-year',
    seasonalEventId: 'new-year',
    labelJa: 'お正月 はれぎ・はかま',
    labelEn: 'New Year Kimono & Hakama',
    seasonLabelJa: 'お正月（1/1〜1/10）',
    seasonLabelEn: 'New Year (Jan 1–10)',
    badgeEmoji: '🎍',
    spriteSubdir: 'new-year',
    ticketCost: 1,
    available: true,
    isDefault: false,
    speechCatJa: 'あけまして おめでとうにゃ！はれぎ、にあうかにゃ〜？',
    speechCorgiJa: 'はかまが ビシッと きまってるワン！ことしも がんばるワン！',
  }),
  Object.freeze({
    id: 'sakura',
    seasonalEventId: 'sakura',
    labelJa: 'さくら・しんがっき',
    labelEn: 'Sakura Spring',
    seasonLabelJa: 'さくら（3/25〜4/12）',
    seasonLabelEn: 'Sakura (Mar 25–Apr 12)',
    badgeEmoji: '🌸',
    spriteSubdir: 'sakura',
    ticketCost: 1,
    available: false,
    isDefault: false,
    speechCatJa: '',
    speechCorgiJa: '',
  }),
  Object.freeze({
    id: 'kodomo-no-hi',
    seasonalEventId: 'kodomo-no-hi',
    labelJa: 'こどもの日 かぶと',
    labelEn: "Children's Day",
    seasonLabelJa: 'こどもの日（5/1〜5/6）',
    seasonLabelEn: "Children's Day (May 1–6)",
    badgeEmoji: '🎏',
    spriteSubdir: 'kodomo-no-hi',
    ticketCost: 1,
    available: false,
    isDefault: false,
    speechCatJa: '',
    speechCorgiJa: '',
  }),
  Object.freeze({
    id: 'summer-festival',
    seasonalEventId: 'summer-festival',
    labelJa: 'なつまつり ゆかた',
    labelEn: 'Summer Festival Yukata',
    seasonLabelJa: 'なつまつり（8/1〜8/16）',
    seasonLabelEn: 'Summer Festival (Aug 1–16)',
    badgeEmoji: '🎆',
    spriteSubdir: 'summer-festival',
    ticketCost: 1,
    available: false,
    isDefault: false,
    speechCatJa: '',
    speechCorgiJa: '',
  }),
  Object.freeze({
    id: 'halloween',
    seasonalEventId: 'halloween',
    labelJa: 'ハロウィン かそう',
    labelEn: 'Halloween Costume',
    seasonLabelJa: 'ハロウィン（10/25〜11/1）',
    seasonLabelEn: 'Halloween (Oct 25–Nov 1)',
    badgeEmoji: '🎃',
    spriteSubdir: 'halloween',
    ticketCost: 1,
    available: false,
    isDefault: false,
    speechCatJa: '',
    speechCorgiJa: '',
  }),
  Object.freeze({
    id: 'christmas',
    seasonalEventId: 'christmas',
    labelJa: 'クリスマス サンタ',
    labelEn: 'Christmas Holiday',
    seasonLabelJa: 'クリスマス（12/18〜12/26）',
    seasonLabelEn: 'Christmas (Dec 18–26)',
    badgeEmoji: '🎄',
    spriteSubdir: 'christmas',
    ticketCost: 1,
    available: false,
    isDefault: false,
    speechCatJa: '',
    speechCorgiJa: '',
  }),
]);

const COSTUMES_BY_ID = new Map(MASCOT_COSTUMES.map((c) => [c.id, c]));
const VALID_COMPANION_KEYS = Object.freeze(['cat', 'corgi']);

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function toSafeNonNegInt(val, fallback = 0, max = MAX_WARDROBE_TICKETS) {
  if (typeof val === 'number') {
    return Number.isSafeInteger(val) && val >= 0 ? Math.min(max, val) : fallback;
  }
  if (typeof val === 'string' && /^\d+$/.test(val.trim())) {
    const n = Number(val.trim());
    return Number.isSafeInteger(n) && n >= 0 ? Math.min(max, n) : fallback;
  }
  return fallback;
}

export function getCostumeById(costumeId) {
  if (typeof costumeId !== 'string') return null;
  return COSTUMES_BY_ID.get(costumeId) || null;
}

export function isAvailableCostumeId(costumeId) {
  const c = getCostumeById(costumeId);
  return Boolean(c && c.available);
}

export function createInitialWardrobeState() {
  return {
    tickets: 0,
    unlockedCostumes: [DEFAULT_COSTUME_ID],
    equippedByCompanion: {
      cat: DEFAULT_COSTUME_ID,
      corgi: DEFAULT_COSTUME_ID,
    },
  };
}

export function sanitizeWardrobeState(raw) {
  if (!isPlainObject(raw)) {
    return createInitialWardrobeState();
  }

  const tickets = toSafeNonNegInt(raw.tickets, 0, MAX_WARDROBE_TICKETS);
  const unlockedSet = new Set([DEFAULT_COSTUME_ID]);
  if (Array.isArray(raw.unlockedCostumes)) {
    for (const id of raw.unlockedCostumes) {
      if (isAvailableCostumeId(id)) {
        unlockedSet.add(id);
      }
    }
  }
  const unlockedCostumes = MASCOT_COSTUMES.filter((c) => unlockedSet.has(c.id)).map((c) => c.id);

  const rawEquipped = isPlainObject(raw.equippedByCompanion) ? raw.equippedByCompanion : {};
  const equippedByCompanion = {};
  for (const key of VALID_COMPANION_KEYS) {
    const candidate = typeof rawEquipped[key] === 'string' ? rawEquipped[key] : DEFAULT_COSTUME_ID;
    equippedByCompanion[key] = unlockedSet.has(candidate) ? candidate : DEFAULT_COSTUME_ID;
  }

  return {
    tickets,
    unlockedCostumes,
    equippedByCompanion,
  };
}

/**
 * Grants `count` wardrobe tickets (invoked when a parent approves the wardrobe-ticket reward).
 */
export function grantWardrobeTicket(wardrobeState, count = 1) {
  const safe = sanitizeWardrobeState(wardrobeState);
  const delta = toSafeNonNegInt(count, 0, MAX_WARDROBE_TICKETS);
  if (delta <= 0) return safe;
  return {
    ...safe,
    tickets: Math.min(MAX_WARDROBE_TICKETS, safe.tickets + delta),
  };
}

/**
 * Unlocks an available seasonal costume using 1 wardrobe ticket (NO parental approval required)
 * and equips it immediately on the active companion.
 */
export function unlockWardrobeCostume(wardrobeState, { costumeId, companionMode = null } = {}) {
  const safe = sanitizeWardrobeState(wardrobeState);
  const costume = getCostumeById(costumeId);
  if (!costume || !costume.available) {
    const err = new Error('Selected costume is not available yet.');
    err.statusCode = 400;
    throw err;
  }
  if (safe.unlockedCostumes.includes(costume.id)) {
    return equipWardrobeCostume(safe, { costumeId: costume.id, companionMode });
  }
  const needed = Math.max(1, costume.ticketCost || 1);
  if (safe.tickets < needed) {
    const err = new Error(`Not enough wardrobe tickets (need ${needed}, have ${safe.tickets}).`);
    err.statusCode = 400;
    throw err;
  }

  const nextUnlockedSet = new Set([...safe.unlockedCostumes, costume.id]);
  const nextUnlocked = MASCOT_COSTUMES.filter((c) => nextUnlockedSet.has(c.id)).map((c) => c.id);
  const nextEquipped = { ...safe.equippedByCompanion };
  if (companionMode === 'cat' || companionMode === 'corgi') {
    nextEquipped[companionMode] = costume.id;
  } else {
    nextEquipped.cat = costume.id;
    nextEquipped.corgi = costume.id;
  }

  return {
    tickets: safe.tickets - needed,
    unlockedCostumes: nextUnlocked,
    equippedByCompanion: nextEquipped,
  };
}

/**
 * Equips an already-unlocked costume for a companion (0 tickets, NO parental approval required).
 */
export function equipWardrobeCostume(wardrobeState, { costumeId, companionMode = null } = {}) {
  const safe = sanitizeWardrobeState(wardrobeState);
  const costume = getCostumeById(costumeId);
  if (!costume || !costume.available || !safe.unlockedCostumes.includes(costume.id)) {
    const err = new Error('Costume must be unlocked before equipping.');
    err.statusCode = 400;
    throw err;
  }
  const nextEquipped = { ...safe.equippedByCompanion };
  if (companionMode === 'cat' || companionMode === 'corgi') {
    nextEquipped[companionMode] = costume.id;
  } else {
    nextEquipped.cat = costume.id;
    nextEquipped.corgi = costume.id;
  }
  return {
    ...safe,
    equippedByCompanion: nextEquipped,
  };
}

export function getEquippedCostumeId(wardrobeState, companionMode) {
  if (companionMode !== 'cat' && companionMode !== 'corgi') {
    return DEFAULT_COSTUME_ID;
  }
  const safe = sanitizeWardrobeState(wardrobeState);
  return safe.equippedByCompanion[companionMode] || DEFAULT_COSTUME_ID;
}

export function buildWardrobePayload(wardrobeState, { companionMode = 'cat' } = {}) {
  const safe = sanitizeWardrobeState(wardrobeState);
  const unlockedSet = new Set(safe.unlockedCostumes);
  const activeCostumeId = getEquippedCostumeId(safe, companionMode);
  return {
    tickets: safe.tickets,
    ticketRewardId: WARDROBE_TICKET_REWARD_ID,
    defaultTicketCost: DEFAULT_WARDROBE_TICKET_COST,
    unlockedCostumes: safe.unlockedCostumes,
    equippedByCompanion: safe.equippedByCompanion,
    activeCostumeId,
    catalog: MASCOT_COSTUMES.map((c) => ({
      ...c,
      unlocked: unlockedSet.has(c.id),
      equipped: activeCostumeId === c.id,
      canUnlock: Boolean(c.available && !unlockedSet.has(c.id) && safe.tickets >= Math.max(1, c.ticketCost || 1)),
    })),
  };
}
