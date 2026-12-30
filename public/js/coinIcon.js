/**
 * Single-responsibility visual module: Custom Kid-Friendly Coin SVG Icon Variations.
 *
 * Pure inline SVG generators (zero external dependencies, crisp at 14px–64px):
 *  - `star-gold`      : きらきら星コイン (Classic Sparkle Star Gold Coin)
 *  - `hanamaru-medal` : はなまる金メダル (Scalloped Japanese Flower Gold Medal)
 *  - `koban`          : ピカピカ小判 (Playful Cute Golden Koban)
 *  - `gem-star`       : キラキラ星チャーム (Faceted Plump Gold Star Token)
 *  - `crown-gold`     : おうかんコイン (Royal Crown Gold Coin)
 *  - `clover-gold`    : よつばハッピーコイン (Lucky Clover Honey-Gold Coin)
 *  - `classic`        : Legacy emoji fallback (`🪙`)
 */

import {
  COIN_ICON_OPTIONS,
  DEFAULT_COIN_ICON_STYLE,
  sanitizeCoinIconStyle,
} from '../../src/domain/uiPreferences.js';

export { COIN_ICON_OPTIONS, DEFAULT_COIN_ICON_STYLE, sanitizeCoinIconStyle };

const COIN_SVG_BODIES = Object.freeze({
  'star-gold': `
    <circle cx="16" cy="16" r="14.2" fill="#F59E0B" stroke="#9A5207" stroke-width="1.6"/>
    <circle cx="16" cy="16" r="11.4" fill="#FDE047" stroke="#D97706" stroke-width="1.3"/>
    <path d="M8.5 9.2 A10.6 10.6 0 0 1 22.8 8.6" stroke="#FFFBEB" stroke-width="1.8" stroke-linecap="round" opacity="0.88"/>
    <path d="M16 7.8 L18.3 12.6 L23.5 13.3 L19.7 17 L20.6 22.2 L16 19.7 L11.4 22.2 L12.3 17 L8.5 13.3 L13.7 12.6 Z" fill="#F59E0B" stroke="#9A5207" stroke-width="1.15" stroke-linejoin="round"/>
    <path d="M16 9.5 L17.6 12.9 L21.2 13.4 L18.5 15.9 L19.1 19.4 L16 17.7 Z" fill="#FEF08A" opacity="0.85"/>
    <circle cx="24.2" cy="7.4" r="1.5" fill="#FFFBEB"/>`,

  'hanamaru-medal': `
    <path d="M16 2.2 C18.6 5.2, 22.8 4.2, 24.1 7.9 C27.8 9.2, 26.8 13.4, 29.8 16 C26.8 18.6, 27.8 22.8, 24.1 24.1 C22.8 27.8, 18.6 26.8, 16 29.8 C13.4 26.8, 9.2 27.8, 7.9 24.1 C4.2 22.8, 5.2 18.6, 2.2 16 C5.2 13.4, 4.2 9.2, 7.9 7.9 C9.2 4.2, 13.4 5.2, 16 2.2 Z" fill="#F59E0B" stroke="#9A4A08" stroke-width="1.5" stroke-linejoin="round"/>
    <circle cx="16" cy="16" r="9.4" fill="#FEF08A" stroke="#D97706" stroke-width="1.35"/>
    <circle cx="16" cy="16" r="6.7" fill="none" stroke="#F59E0B" stroke-width="1.1" stroke-dasharray="2.1 1.6"/>
    <path d="M16 10.6 L17.6 14 L21.2 14.5 L18.6 17 L19.2 20.6 L16 18.9 L12.8 20.6 L13.4 17 L10.8 14.5 L14.4 14 Z" fill="#EA580C"/>
    <circle cx="11.2" cy="10.2" r="1.4" fill="#FFFBEB" opacity="0.9"/>`,

  koban: `
    <ellipse cx="16" cy="16" rx="10.6" ry="14" fill="#F59E0B" stroke="#8F4907" stroke-width="1.6"/>
    <ellipse cx="16" cy="16" rx="8.1" ry="11.5" fill="#FDE047" stroke="#D97706" stroke-width="1.2"/>
    <path d="M10.4 10.8 H21.6 M9.6 14 H22.4 M9.6 18 H22.4 M10.4 21.2 H21.6" stroke="#D97706" stroke-width="1.1" stroke-linecap="round" opacity="0.58"/>
    <rect x="12.5" y="12.2" width="7" height="7.6" rx="2.2" fill="#F59E0B" stroke="#8F4907" stroke-width="1.15"/>
    <circle cx="16" cy="16" r="1.7" fill="#FEF08A"/>
    <path d="M11.6 7.5 Q14.2 5.4 17.5 6.2" stroke="#FFFBEB" stroke-width="1.7" stroke-linecap="round" opacity="0.9"/>
    <path d="M25.6 5.6 L26.5 8 L28.9 8.9 L26.5 9.8 L25.6 12.2 L24.7 9.8 L22.3 8.9 L24.7 8 Z" fill="#FEF08A" stroke="#B45309" stroke-width="0.6"/>`,

  'gem-star': `
    <path d="M16 2.4 C17.1 2.4, 19.3 8.6, 20.1 9.2 C21 9.8, 27.6 10.1, 28.1 11.2 C28.6 12.2, 23.6 16.5, 23.3 17.6 C23 18.6, 24.8 25.1, 23.9 25.9 C23 26.6, 17.2 23.4, 16 23.4 C14.8 23.4, 9 26.6, 8.1 25.9 C7.2 25.1, 9 18.6, 8.7 17.6 C8.4 16.5, 3.4 12.2, 3.9 11.2 C4.4 10.1, 11 9.8, 11.9 9.2 C12.7 8.6, 14.9 2.4, 16 2.4 Z" fill="#F59E0B" stroke="#9A4A08" stroke-width="1.55" stroke-linejoin="round"/>
    <path d="M16 5.4 L18.6 11.1 L24.7 11.9 L20.2 16.1 L21.3 22.1 L16 19.2 L10.7 22.1 L11.8 16.1 L7.3 11.9 L13.4 11.1 Z" fill="#FDE047"/>
    <path d="M16 5.4 L18.6 11.1 L16 15.8 L13.4 11.1 Z" fill="#FFFBEB" opacity="0.88"/>
    <circle cx="13.4" cy="14.5" r="1.45" fill="#78350F"/>
    <circle cx="18.6" cy="14.5" r="1.45" fill="#78350F"/>
    <path d="M14.3 17.2 Q16 18.8 17.7 17.2" stroke="#78350F" stroke-width="1.35" stroke-linecap="round" fill="none"/>`,

  'crown-gold': `
    <circle cx="16" cy="16" r="14.2" fill="#F59E0B" stroke="#92400E" stroke-width="1.6"/>
    <circle cx="16" cy="16" r="11.3" fill="#FEF08A" stroke="#D97706" stroke-width="1.25"/>
    <path d="M8.8 20.6 L9.9 12.2 L13.5 15.4 L16 10.2 L18.5 15.4 L22.1 12.2 L23.2 20.6 Z" fill="#F59E0B" stroke="#92400E" stroke-width="1.25" stroke-linejoin="round"/>
    <rect x="8.8" y="19.6" width="14.4" height="2.8" rx="1.2" fill="#D97706" stroke="#92400E" stroke-width="1"/>
    <circle cx="16" cy="9.6" r="1.4" fill="#FB7185"/>
    <circle cx="9.8" cy="11.6" r="1.2" fill="#38BDF8"/>
    <circle cx="22.2" cy="11.6" r="1.2" fill="#38BDF8"/>
    <circle cx="16" cy="17.2" r="1.3" fill="#FFFBEB"/>`,

  'clover-gold': `
    <circle cx="16" cy="16" r="14.2" fill="#EAB308" stroke="#854D0E" stroke-width="1.6"/>
    <circle cx="16" cy="16" r="11.3" fill="#FEF9C3" stroke="#CA8A04" stroke-width="1.25"/>
    <circle cx="13.2" cy="12.5" r="3.4" fill="#F59E0B" stroke="#92400E" stroke-width="1.05"/>
    <circle cx="18.8" cy="12.5" r="3.4" fill="#F59E0B" stroke="#92400E" stroke-width="1.05"/>
    <circle cx="13.2" cy="18.1" r="3.4" fill="#F59E0B" stroke="#92400E" stroke-width="1.05"/>
    <circle cx="18.8" cy="18.1" r="3.4" fill="#F59E0B" stroke="#92400E" stroke-width="1.05"/>
    <circle cx="16" cy="15.3" r="2.1" fill="#FEF08A"/>
    <path d="M16 18.4 Q16.2 22.2 18.6 24" stroke="#92400E" stroke-width="1.5" stroke-linecap="round" fill="none"/>
    <path d="M9.6 8.4 A10 10 0 0 1 16.5 5.4" stroke="#FFFFFF" stroke-width="1.7" stroke-linecap="round" opacity="0.9"/>`,
});

function sanitizeClassName(raw) {
  return String(raw ?? '')
    .replace(/[^A-Za-z0-9_\-\s]/g, '')
    .trim();
}

export function renderCoinIconSvg(style = DEFAULT_COIN_ICON_STYLE, { size = 18, className = '' } = {}) {
  const normalized = sanitizeCoinIconStyle(style, DEFAULT_COIN_ICON_STYLE);
  const safeStyle = Object.hasOwn(COIN_SVG_BODIES, normalized) ? normalized : 'crown-gold';
  const body = COIN_SVG_BODIES[safeStyle];
  const cleanCls = sanitizeClassName(className);
  const extraCls = cleanCls ? ` ${cleanCls}` : '';
  const px = Number.isFinite(Number(size)) && Number(size) > 0 ? Math.round(Number(size)) : 18;
  return `<svg class="coin-svg-icon coin-svg-${safeStyle}${extraCls}" width="${px}" height="${px}" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">${body}</svg>`;
}

export function renderCoinIconMarkup(style = DEFAULT_COIN_ICON_STYLE, { size = 18, className = '' } = {}) {
  const safeStyle = sanitizeCoinIconStyle(style, DEFAULT_COIN_ICON_STYLE);
  if (safeStyle === 'classic') {
    const cleanCls = sanitizeClassName(className);
    const clsAttr = cleanCls ? ` class="${cleanCls}"` : '';
    return `<span${clsAttr} aria-hidden="true">🪙</span>`;
  }
  return renderCoinIconSvg(safeStyle, { size, className });
}
