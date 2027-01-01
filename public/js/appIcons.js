/**
 * Single-responsibility UI module: Unified Option C ("ぷっくり丸バッジ" / Soft Badge Sticker)
 * SVG Icon Library (`appIcons.js`).
 *
 * Replaces scattered OS emojis & inconsistent glyphs across Kid Hub (`/`) and Parent Portal (`/parent`)
 * with a cohesive, zero-dependency, ID-collision-free set of plump circular badge SVGs that harmonize
 * with App Logo #2 (`grid-pencil-emblem`), Crown Gold Coin #5 (`crown-gold`), and Cat/Corgi mascots.
 */

const TONES = Object.freeze({
  blue: '#2563EB',
  sky: '#0284C7',
  emerald: '#10B981',
  teal: '#0D9488',
  amber: '#F59E0B',
  orange: '#F97316',
  pink: '#EC4899',
  violet: '#8B5CF6',
  rose: '#EF4444',
  indigo: '#4F46E5',
  slate: '#64748B',
});

/**
 * Icon definitions on a 24x24 inner pictogram coordinate system, rendered inside a 28x28 plump badge.
 */
const ICON_DEFS = Object.freeze({
  // Navigation & Controls
  home: {
    tone: 'blue',
    paths: '<path d="M3.5 11L12 4l8.5 7"/><path d="M6 9.5V19.5h12V9.5"/><path d="M10 19.5v-5.5h4v5.5"/>',
  },
  'sound-on': {
    tone: 'sky',
    paths: '<path d="M4.5 9.5h3.5l4.5-4v13l-4.5-4H4.5z" fill="#FFFFFF" fill-opacity="0.22"/><path d="M16 9a4.5 4.5 0 0 1 0 6"/><path d="M18.8 6.5a8 8 0 0 1 0 11"/>',
  },
  'sound-off': {
    tone: 'slate',
    paths: '<path d="M4.5 9.5h3.5l4.5-4v13l-4.5-4H4.5z" fill="#FFFFFF" fill-opacity="0.22"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
  },
  play: {
    tone: 'blue',
    paths: '<polygon points="8.5,5.5 19,12 8.5,18.5" fill="#FFFFFF"/>',
  },
  pause: {
    tone: 'indigo',
    paths: '<rect x="7" y="6" width="3.5" height="12" rx="1.2" fill="#FFFFFF" stroke="none"/><rect x="13.5" y="6" width="3.5" height="12" rx="1.2" fill="#FFFFFF" stroke="none"/>',
  },
  skip: {
    tone: 'slate',
    paths: '<polygon points="5.5,6.5 14,12 5.5,17.5" fill="#FFFFFF"/><path d="M17.5 6.5v11"/>',
  },
  sync: {
    tone: 'teal',
    paths: '<path d="M20 11a8 8 0 0 0-13.7-4.7L4.5 8"/><path d="M4.5 4.5V8H8"/><path d="M4 13a8 8 0 0 0 13.7 4.7L19.5 16"/><path d="M19.5 19.5V16H16"/>',
  },
  repeat: {
    tone: 'violet',
    paths: '<path d="M17 4.5l3 3-3 3"/><path d="M4.5 11.5V10a2.5 2.5 0 0 1 2.5-2.5h13"/><path d="M7 19.5l-3-3 3-3"/><path d="M19.5 12.5V14a2.5 2.5 0 0 1-2.5 2.5H4"/>',
  },
  shuffle: {
    tone: 'indigo',
    paths: '<path d="M16 5h4v4"/><path d="M4.5 19L20 5"/><path d="M16 19h4v-4"/><path d="M4.5 5l5 5"/><path d="M14.5 14.5L20 19"/>',
  },
  close: {
    tone: 'slate',
    paths: '<path d="M7 7l10 10M17 7L7 17"/>',
  },
  plus: {
    tone: 'blue',
    paths: '<path d="M12 5.5v13M5.5 12h13"/>',
  },
  trash: {
    tone: 'rose',
    paths: '<path d="M5 7.5h14"/><path d="M9.5 7.5V5.5h5v2"/><path d="M7 7.5l1 12h8l1-12"/><path d="M10.5 11v5.5M13.5 11v5.5"/>',
  },
  settings: {
    tone: 'slate',
    paths: '<circle cx="12" cy="12" r="3.2"/><path d="M12 4v2.2M12 17.8V20M4 12h2.2M17.8 12H20M6.3 6.3l1.6 1.6M16.1 16.1l1.6 1.6M17.7 6.3l-1.6 1.6M7.9 16.1l-1.6 1.6"/>',
  },
  search: {
    tone: 'blue',
    paths: '<circle cx="10.8" cy="10.8" r="5.6"/><path d="M15.2 15.2L19.5 19.5"/>',
  },
  qr: {
    tone: 'indigo',
    paths: '<rect x="4.5" y="4.5" width="5.5" height="5.5" rx="1"/><rect x="14" y="4.5" width="5.5" height="5.5" rx="1"/><rect x="4.5" y="14" width="5.5" height="5.5" rx="1"/><path d="M14 14h2.2v2.2H14zM17.5 17.5H19.5V19.5H17.5zM14 18.2h1.6M18.2 14v1.6"/>',
  },
  camera: {
    tone: 'sky',
    paths: '<path d="M4.5 9.5a2 2 0 0 1 2-2h2l1.2-2h4.6l1.2 2h2a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2z"/><circle cx="12" cy="13.2" r="3"/>',
  },
  lock: {
    tone: 'slate',
    paths: '<rect x="5.5" y="10.5" width="13" height="9" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"/>',
  },
  unlock: {
    tone: 'emerald',
    paths: '<rect x="5.5" y="10.5" width="13" height="9" rx="2"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 6.7-1.4"/>',
  },

  // Learning & Reading / Writing
  book: {
    tone: 'emerald',
    paths: '<path d="M3.5 6A2.2 2.2 0 0 1 5.7 4H12v15.5H5.7a2.2 2.2 0 0 0-2.2 1.8V6Z"/><path d="M20.5 6A2.2 2.2 0 0 0 18.3 4H12v15.5h6.3a2.2 2.2 0 0 1 2.2 1.8V6Z"/>',
  },
  pencil: {
    tone: 'amber',
    paths: '<path d="M16.2 4.5a2.1 2.1 0 0 1 3 3L8.5 18.2l-4 1 1-4L16.2 4.5Z"/><path d="M14 6.7l3 3"/>',
  },
  brush: {
    tone: 'indigo',
    paths: '<path d="M18.5 4.5l-7.5 7.5"/><path d="M11 12c-1.8 0-3.2 1.4-3.2 3.2 0 1.2-.8 2.2-2.3 2.8 1.6 1 3.7 1.2 5.4.2 1.7-1 2.3-2.9 1.6-4.7-.3-.9-.8-1.5-1.5-1.5Z"/>',
  },
  hint: {
    tone: 'amber',
    paths: '<path d="M9.5 17.8h5M10.5 20.5h3"/><path d="M12 4a5.5 5.5 0 0 0-3.3 9.9c.7.5 1.1 1.2 1.1 2h4.4c0-.8.4-1.5 1.1-2A5.5 5.5 0 0 0 12 4Z"/>',
  },
  target: {
    tone: 'rose',
    paths: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="12" r="1.4" fill="#FFFFFF" stroke="none"/>',
  },
  flag: {
    tone: 'orange',
    paths: '<path d="M6.5 4.5v15"/><path d="M6.5 5.5h11l-2.3 3.8 2.3 3.7h-11" fill="#FFFFFF" fill-opacity="0.22"/>',
  },
  guide: {
    tone: 'violet',
    paths: '<path d="M3.5 12s3.5-5.5 8.5-5.5S20.5 12 20.5 12s-3.5 5.5-8.5 5.5S3.5 12 3.5 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  },
  'hand-right': {
    tone: 'sky',
    paths: '<path d="M7 13V7.5a1.2 1.2 0 0 1 2.4 0V11M9.4 10V6a1.2 1.2 0 0 1 2.4 0v4.5M11.8 10.5V6.8a1.2 1.2 0 0 1 2.4 0v4.2M14.2 11.2V8.8a1.2 1.2 0 0 1 2.4 0V14c0 3.2-2.2 5.5-5.3 5.5-2.6 0-4.3-1.6-4.3-4.2V13Z"/>',
  },
  'hand-left': {
    tone: 'indigo',
    paths: '<path d="M17 13V7.5a1.2 1.2 0 0 0-2.4 0V11M14.6 10V6a1.2 1.2 0 0 0-2.4 0v4.5M12.2 10.5V6.8a1.2 1.2 0 0 0-2.4 0v4.2M9.8 11.2V8.8a1.2 1.2 0 0 0-2.4 0V14c0 3.2 2.2 5.5 5.3 5.5 2.6 0 4.3-1.6 4.3-4.2V13Z"/>',
  },
  stylus: {
    tone: 'sky',
    paths: '<path d="M17.5 4.5l2 2-10 10-3.5 1 1-3.5 10.5-9.5Z"/><path d="M5 19.5h14"/>',
  },

  // Progress & Gamification
  flame: {
    tone: 'orange',
    paths: '<path d="M12.4 3.5c2.2 2.7 5.6 5.2 5.6 9.5a6 6 0 1 1-12 0c0-2.2 1.1-4.3 2.7-5.8.2 1.5 1.1 2.5 2.3 2.5.9-2.2.7-4.1 1.4-6.2Z" fill="#FFFFFF" fill-opacity="0.22"/>',
  },
  star: {
    tone: 'amber',
    paths: '<polygon points="12,4 14.5,9.2 20,10 16,13.9 17,19.5 12,16.8 7,19.5 8,13.9 4,10 9.5,9.2" fill="#FFFFFF" fill-opacity="0.25"/>',
  },
  sparkle: {
    tone: 'amber',
    paths: '<path d="M12 3.5l1.8 5.2 5.2 1.8-5.2 1.8L12 17.5l-1.8-5.2L5 10.5l5.2-1.8L12 3.5Z" fill="#FFFFFF" fill-opacity="0.25"/><path d="M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z"/>',
  },
  gift: {
    tone: 'pink',
    paths: '<rect x="4.5" y="9.5" width="15" height="10" rx="1.8"/><path d="M12 9.5v10M4.5 13h15"/><path d="M12 9.5c-1.5-3.2-5-3.2-5-1s2.5 1 5 1Zm0 0c1.5-3.2 5-3.2 5-1s-2.5 1-5 1Z"/>',
  },
  wardrobe: {
    tone: 'indigo',
    paths: '<path d="M8.5 5.5L5 8.2l2.2 2.8 1.8-1.2V19h6V9.8l1.8 1.2L19 8.2l-3.5-2.7a3.6 3.6 0 0 1-7 0Z" fill="#FFFFFF" fill-opacity="0.22"/>',
  },
  ticket: {
    tone: 'amber',
    paths: '<path d="M4.5 8.5a1.5 1.5 0 0 1 1.5-1.5h12a1.5 1.5 0 0 1 1.5 1.5v2a1.8 1.8 0 0 0 0 3.6v2a1.5 1.5 0 0 1-1.5 1.5H6a1.5 1.5 0 0 1-1.5-1.5v-2a1.8 1.8 0 0 0 0-3.6v-2Z" fill="#FFFFFF" fill-opacity="0.22"/><path d="M12 7.5v9" stroke-dasharray="2 2"/>',
  },
  calendar: {
    tone: 'blue',
    paths: '<rect x="4.5" y="6" width="15" height="13.5" rx="2"/><path d="M8.5 4v3.5M15.5 4v3.5M4.5 10.5h15"/><circle cx="9.5" cy="14.5" r="1" fill="#FFFFFF" stroke="none"/><circle cx="14.5" cy="14.5" r="1" fill="#FFFFFF" stroke="none"/>',
  },
  trophy: {
    tone: 'amber',
    paths: '<path d="M7.5 5h9v5.5a4.5 4.5 0 0 1-9 0V5Z"/><path d="M7.5 6.5H5a2 2 0 0 0 0 4h2.5M16.5 6.5H19a2 2 0 0 1 0 4h-2.5"/><path d="M12 15v4M8.5 19h7"/>',
  },
  history: {
    tone: 'slate',
    paths: '<circle cx="12" cy="12" r="7.5"/><path d="M12 8v4.5l3 1.8"/>',
  },
  hanamaru: {
    tone: 'rose',
    paths: '<circle cx="12" cy="12" r="4.8"/><path d="M12 4.2a2.2 2.2 0 0 1 3 1.8 2.2 2.2 0 0 1 3.2 2.5 2.2 2.2 0 0 1 1 3.5 2.2 2.2 0 0 1-1 3.5 2.2 2.2 0 0 1-3.2 2.5 2.2 2.2 0 0 1-3 1.8 2.2 2.2 0 0 1-3-1.8 2.2 2.2 0 0 1-3.2-2.5 2.2 2.2 0 0 1-1-3.5 2.2 2.2 0 0 1 1-3.5A2.2 2.2 0 0 1 9 6a2.2 2.2 0 0 1 3-1.8Z"/>',
  },
  celebrate: {
    tone: 'amber',
    paths: '<path d="M5 19l4-10 6 6-10 4Z" fill="#FFFFFF" fill-opacity="0.22"/><path d="M14 5.5l1.2-1.5M18 9l1.8-.5M16 12.5l2 1"/>',
  },
  sprout: {
    tone: 'emerald',
    paths: '<path d="M12 19.5V10"/><path d="M12 12c0-4 3-6.5 6.5-6.5 0 3.5-2.5 6.5-6.5 6.5Z"/><path d="M12 14c0-3.2-2.5-5.5-5.8-5.5 0 3 2.3 5.5 5.8 5.5Z"/>',
  },
  bolt: {
    tone: 'amber',
    paths: '<polygon points="13,3.5 6,13 11.5,13 10.5,20.5 18,10.5 12.5,10.5" fill="#FFFFFF"/>',
  },

  // Parent Portal & Status
  chart: {
    tone: 'blue',
    paths: '<path d="M5 19h14"/><rect x="6.5" y="12" width="2.8" height="7" rx="0.8" fill="#FFFFFF" stroke="none"/><rect x="10.6" y="8.5" width="2.8" height="10.5" rx="0.8" fill="#FFFFFF" stroke="none"/><rect x="14.7" y="5.5" width="2.8" height="13.5" rx="0.8" fill="#FFFFFF" stroke="none"/>',
  },
  list: {
    tone: 'indigo',
    paths: '<path d="M9 7.5h10M9 12h10M9 16.5h10"/><circle cx="5.5" cy="7.5" r="1.1" fill="#FFFFFF" stroke="none"/><circle cx="5.5" cy="12" r="1.1" fill="#FFFFFF" stroke="none"/><circle cx="5.5" cy="16.5" r="1.1" fill="#FFFFFF" stroke="none"/>',
  },
  'grad-cap': {
    tone: 'blue',
    paths: '<polygon points="12,5 3.5,9.5 12,14 20.5,9.5" fill="#FFFFFF" fill-opacity="0.22"/><path d="M7 11.5v4.5c0 1.4 2.2 2.5 5 2.5s5-1.1 5-2.5v-4.5"/><path d="M20 10v5"/>',
  },
  kid: {
    tone: 'orange',
    paths: '<circle cx="12" cy="12.5" r="6.5"/><circle cx="9.8" cy="11.5" r="0.9" fill="#FFFFFF" stroke="none"/><circle cx="14.2" cy="11.5" r="0.9" fill="#FFFFFF" stroke="none"/><path d="M9.8 14.8c.7.9 1.4 1.2 2.2 1.2s1.5-.3 2.2-1.2"/><path d="M9.5 6.3c1-1.3 4-1.3 5 0"/>',
  },
  family: {
    tone: 'teal',
    paths: '<circle cx="8.5" cy="8.5" r="2.5"/><path d="M4.5 18.5v-1.2a3.5 3.5 0 0 1 7 0v1.2"/><circle cx="16" cy="10" r="2"/><path d="M13 18.5v-1a2.8 2.8 0 0 1 5.6 0v1"/>',
  },
  paw: {
    tone: 'orange',
    paths: '<circle cx="7.5" cy="9.5" r="1.6" fill="#FFFFFF" stroke="none"/><circle cx="12" cy="7.5" r="1.6" fill="#FFFFFF" stroke="none"/><circle cx="16.5" cy="9.5" r="1.6" fill="#FFFFFF" stroke="none"/><path d="M8 15.5c0-2 1.8-3.5 4-3.5s4 1.5 4 3.5c0 1.6-1.3 2.7-4 2.7s-4-1.1-4-2.7Z" fill="#FFFFFF"/>',
  },
  warning: {
    tone: 'rose',
    paths: '<path d="M12 4.5L3.8 18.5h16.4L12 4.5Z" fill="#FFFFFF" fill-opacity="0.18"/><path d="M12 10v4"/><circle cx="12" cy="16.4" r="0.9" fill="#FFFFFF" stroke="none"/>',
  },
  check: {
    tone: 'emerald',
    paths: '<path d="M6 12.5l4 4 8-8.5"/>',
  },
  message: {
    tone: 'violet',
    paths: '<path d="M5 6.5h14a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 3V16.5H5A1.5 1.5 0 0 1 3.5 15V8A1.5 1.5 0 0 1 5 6.5Z"/>',
  },
  strength: {
    tone: 'orange',
    paths: '<path d="M7 16.5c1.5 1.5 4.2 2 6.8 1.2 2.4-.7 4.2-2.7 4.2-5.2 0-2.5-1.5-4.5-3.8-4.5-1.7 0-2.8 1-3.2 2.2l-1.5-4.2-3 1.2 2 5.3"/>',
  },

  // 10 Reward Catalog Sticker Badges
  'reward-tv': {
    tone: 'blue',
    paths: '<rect x="4.5" y="7" width="15" height="10.5" rx="2"/><path d="M9 19.5h6M9.5 4.5L12 7l2.5-2.5"/>',
  },
  'reward-game': {
    tone: 'violet',
    paths: '<rect x="4" y="8" width="16" height="9" rx="4.2"/><path d="M8.5 10.5v4M6.5 12.5h4"/><circle cx="15.5" cy="11.5" r="0.9" fill="#FFFFFF" stroke="none"/><circle cx="17.5" cy="13.5" r="0.9" fill="#FFFFFF" stroke="none"/>',
  },
  'reward-icecream': {
    tone: 'pink',
    paths: '<path d="M8 11a4 4 0 0 1 8 0"/><path d="M7.5 11.5h9l-4.5 8.5-4.5-8.5Z"/>',
  },
  'reward-art': {
    tone: 'orange',
    paths: '<path d="M12 4.5a7.5 7.5 0 1 0 0 15c1.3 0 2-.8 2-1.8 0-.9-.5-1.5-.5-2.1 0-.9.7-1.6 1.6-1.6H17a2.5 2.5 0 0 0 2.5-2.5c0-3.9-3.4-7-7.5-7Z"/><circle cx="8.5" cy="10.5" r="1" fill="#FFFFFF" stroke="none"/><circle cx="12" cy="8.5" r="1" fill="#FFFFFF" stroke="none"/><circle cx="15.5" cy="10.5" r="1" fill="#FFFFFF" stroke="none"/>',
  },
  'reward-bike': {
    tone: 'teal',
    paths: '<circle cx="6.8" cy="15.8" r="3"/><circle cx="17.2" cy="15.8" r="3"/><path d="M6.8 15.8l3.5-6h4.2l2.7 6M10.3 9.8l2 6h-5.5M14 7.5h2.5"/>',
  },
  'reward-pizza': {
    tone: 'amber',
    paths: '<path d="M12 4.5L19.5 18a12 12 0 0 1-15 0L12 4.5Z"/><circle cx="12" cy="12" r="1.1" fill="#FFFFFF" stroke="none"/><circle cx="9.8" cy="15.2" r="1.1" fill="#FFFFFF" stroke="none"/><circle cx="14.2" cy="15.2" r="1.1" fill="#FFFFFF" stroke="none"/>',
  },
  'reward-movie': {
    tone: 'indigo',
    paths: '<rect x="4.5" y="6" width="15" height="12" rx="2"/><path d="M4.5 10h15M8.5 6l1.5 4M14 6l1.5 4"/>',
  },
  'reward-music': {
    tone: 'pink',
    paths: '<path d="M10 17.5V7l8-2v10.5"/><circle cx="7.8" cy="17.5" r="2.2"/><circle cx="15.8" cy="15.5" r="2.2"/>',
  },
  'reward-soccer': {
    tone: 'emerald',
    paths: '<circle cx="12" cy="12" r="7.5"/><polygon points="12,8.5 15.2,10.8 14,14.5 10,14.5 8.8,10.8" fill="#FFFFFF" fill-opacity="0.25"/><path d="M12 4.5v4M15.2 10.8l3.6-1.2M14 14.5l2.2 3.2M10 14.5l-2.2 3.2M8.8 10.8L5.2 9.6"/>',
  },
});

export const REWARD_EMOJI_TO_ICON = Object.freeze({
  '📺': 'reward-tv',
  '🎮': 'reward-game',
  '🍨': 'reward-icecream',
  '📚': 'book',
  '🎁': 'gift',
  '⭐': 'star',
  '🎨': 'reward-art',
  '🚲': 'reward-bike',
  '🍕': 'reward-pizza',
  '🎬': 'reward-movie',
  '🎵': 'reward-music',
  '⚽': 'reward-soccer',
  '🎟️': 'ticket',
});

export const APP_ICON_NAMES = Object.freeze(Object.keys(ICON_DEFS));

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Renders a unified Option C ("ぷっくり丸バッジ") inline SVG badge icon.
 */
export function renderAppIcon(name, { size = 20, className = '', tone = null, label = '' } = {}) {
  const safeName = typeof name === 'string' && Object.hasOwn(ICON_DEFS, name) ? name : 'star';
  const def = ICON_DEFS[safeName];
  const requestedTone = typeof tone === 'string' && Object.hasOwn(TONES, tone) ? tone : def.tone;
  const fill = Object.hasOwn(TONES, requestedTone) ? TONES[requestedTone] : TONES.blue;
  const px = Math.max(12, Math.min(64, Number(size) || 20));
  const extraCls = className ? ` ${escapeHtml(className)}` : '';
  const a11y = label ? `role="img" aria-label="${escapeHtml(label)}"` : 'aria-hidden="true"';

  return `<svg class="app-icon-badge app-icon-${escapeHtml(safeName)}${extraCls}" viewBox="0 0 28 28" width="${px}" height="${px}" fill="none" ${a11y} focusable="false"><circle cx="14" cy="14" r="13" fill="${fill}"/><path d="M6.2 9.2A9.8 9.8 0 0 1 21.8 9.2" stroke="#FFFFFF" stroke-opacity="0.26" stroke-width="1.4" stroke-linecap="round"/><g transform="translate(4 4) scale(0.8333)" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${def.paths}</g></svg>`;
}

/**
 * Renders any reward catalog icon (saved emoji like '📺' or icon key like 'reward-tv')
 * as a matching Option C circular badge SVG, falling back cleanly for custom symbols.
 */
export function renderRewardIcon(iconOrEmoji, { size = 28, className = '' } = {}) {
  const raw = typeof iconOrEmoji === 'string' ? iconOrEmoji.trim() : '';
  const mapped =
    (raw && Object.hasOwn(REWARD_EMOJI_TO_ICON, raw) && REWARD_EMOJI_TO_ICON[raw]) ||
    (raw && Object.hasOwn(ICON_DEFS, raw) && raw) ||
    null;
  if (mapped) {
    return renderAppIcon(mapped, { size, className: `reward-badge-icon ${className}`.trim() });
  }
  if (!raw) {
    return renderAppIcon('gift', { size, className: `reward-badge-icon ${className}`.trim() });
  }
  return `<span class="reward-emoji-fallback ${escapeHtml(className)}" aria-hidden="true">${escapeHtml(raw)}</span>`;
}
