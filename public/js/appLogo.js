/**
 * Single-responsibility visual module: 10 App Logo Concepts (Narrowed to Top 3 Finalists).
 *
 * Pure inline SVG generators (zero external dependencies, crisp from 28px topbar mark to 120px hero lockup).
 */

import {
  APP_LOGO_CANDIDATES,
  DEFAULT_APP_LOGO_STYLE,
  TOP_THREE_APP_LOGOS,
  sanitizeAppLogoStyle,
} from '../../src/domain/uiPreferences.js';

export { APP_LOGO_CANDIDATES, DEFAULT_APP_LOGO_STYLE, TOP_THREE_APP_LOGOS, sanitizeAppLogoStyle };

const LOGO_SVGS = Object.freeze({
  // Finalist #1: 筆もじ × はなまる紋 (Brushstroke Kanji + Hanamaru Crest)
  'fude-hanamaru': `
    <rect x="3" y="3" width="58" height="58" rx="16" fill="#FFFDF8" stroke="#E7C9BE" stroke-width="2"/>
    <rect x="11" y="11" width="42" height="42" rx="8" fill="#FFF6F0" stroke="#F0D0C4" stroke-width="1.2"/>
    <path d="M32 11 V53 M11 32 H53" stroke="#E9BDB0" stroke-width="1" stroke-dasharray="2.5 2.5"/>
    <path d="M32 6.5 C36 10.5, 42.5 9.2, 44.6 14.4 C49.8 16.5, 48.5 23, 52.5 27 C57.2 29.8, 57.2 34.2, 52.5 37 C48.5 41, 49.8 47.5, 44.6 49.6 C42.5 54.8, 36 53.5, 32 57.5 C28 53.5, 21.5 54.8, 19.4 49.6 C14.2 47.5, 15.5 41, 11.5 37 C6.8 34.2, 6.8 29.8, 11.5 27 C15.5 23, 14.2 16.5, 19.4 14.4 C21.5 9.2, 28 10.5, 32 6.5 Z" fill="none" stroke="#C94A38" stroke-width="2.4" stroke-linejoin="round" opacity="0.9"/>
    <text x="32" y="42.5" text-anchor="middle" font-family="'Hiragino Mincho ProN', 'Yu Mincho', 'Noto Serif JP', serif" font-size="30" font-weight="900" fill="#1F2937">漢</text>
    <circle cx="51" cy="13" r="4.2" fill="#F59E0B" stroke="#FFFDF8" stroke-width="1.5"/>`,

  // Finalist #2: 4×4マス × えんぴつバッジ (4×4 Drill Grid & Pencil Emblem)
  'grid-pencil-emblem': `
    <rect x="3" y="3" width="58" height="58" rx="16" fill="#2563EB"/>
    <rect x="8.5" y="8.5" width="47" height="47" rx="11" fill="#FFFDF7" stroke="#93C5FD" stroke-width="1.4"/>
    <path d="M32 9 V55 M9 32 H55" stroke="#BFDBFE" stroke-width="1.3" stroke-dasharray="3 2.5"/>
    <path d="M20.5 9 V55 M43.5 9 V55 M9 20.5 H55 M9 43.5 H55" stroke="#DBEAFE" stroke-width="0.9" stroke-dasharray="2 3"/>
    <text x="30.5" y="42" text-anchor="middle" font-family="'Hiragino Maru Gothic ProN', 'Yu Gothic', sans-serif" font-size="29" font-weight="900" fill="#1E3A8A">漢</text>
    <g transform="translate(39 36) rotate(-38)">
      <rect x="0" y="0" width="16" height="6.8" rx="1.6" fill="#F59E0B" stroke="#78350F" stroke-width="1.2"/>
      <polygon points="0,0 -5.5,3.4 0,6.8" fill="#FDE68A" stroke="#78350F" stroke-width="1.1" stroke-linejoin="round"/>
      <polygon points="-3.6,2.3 -5.5,3.4 -3.6,4.5" fill="#1E293B"/>
      <rect x="13" y="0" width="3.5" height="6.8" rx="1" fill="#FB7185" stroke="#78350F" stroke-width="1.1"/>
    </g>
    <path d="M51 11 L52.3 14.2 L55.5 15.5 L52.3 16.8 L51 20 L49.7 16.8 L46.5 15.5 L49.7 14.2 Z" fill="#F59E0B"/>`,

  // Finalist #3: さくら朱印スクエア (Sakura Seal & Minimalist Mark)
  'sakura-hanko': `
    <rect x="4" y="4" width="56" height="56" rx="16" fill="#C94A38"/>
    <rect x="8.5" y="8.5" width="47" height="47" rx="12" fill="none" stroke="#FFE4DE" stroke-width="1.8" opacity="0.82"/>
    <text x="32" y="42.5" text-anchor="middle" font-family="'Hiragino Maru Gothic ProN', 'Yu Gothic', sans-serif" font-size="30" font-weight="900" fill="#FFFDF9">漢</text>
    <g transform="translate(49 15)">
      <circle cx="0" cy="-4.5" r="3.2" fill="#FFD1DC"/>
      <circle cx="4.3" cy="-1.4" r="3.2" fill="#FFD1DC"/>
      <circle cx="2.7" cy="3.6" r="3.2" fill="#FFD1DC"/>
      <circle cx="-2.7" cy="3.6" r="3.2" fill="#FFD1DC"/>
      <circle cx="-4.3" cy="-1.4" r="3.2" fill="#FFD1DC"/>
      <circle cx="0" cy="0" r="2.1" fill="#FDE047"/>
    </g>`,

  // Concept #4: ひらきノート紋
  'origami-book': `
    <rect x="4" y="4" width="56" height="56" rx="15" fill="#1E40AF"/>
    <path d="M12 18 Q22 14 32 19 Q42 14 52 18 V47 Q42 43 32 48 Q22 43 12 47 Z" fill="#FFFDF7" stroke="#93C5FD" stroke-width="1.6"/>
    <path d="M32 19 V48" stroke="#93C5FD" stroke-width="1.5"/>
    <text x="22" y="38" text-anchor="middle" font-size="16" font-weight="900" fill="#1E3A8A">漢</text>
    <path d="M37 26 H47 M37 32 H47 M37 38 H44" stroke="#60A5FA" stroke-width="2" stroke-linecap="round"/>`,

  // Concept #5: あさひ富士かんじ
  'sunrise-fuji': `
    <rect x="4" y="4" width="56" height="56" rx="15" fill="#FFF7ED" stroke="#FDBA74" stroke-width="2"/>
    <circle cx="43" cy="18" r="8" fill="#FB7185"/>
    <path d="M8 52 L28 24 L36 24 L56 52 Z" fill="#2563EB"/>
    <path d="M23.5 30.5 L28 24 L36 24 L40.5 30.5 Q36 33 32 30 Q28 33 23.5 30.5 Z" fill="#FFFFFF"/>
    <text x="32" y="48.5" text-anchor="middle" font-size="18" font-weight="900" fill="#FFFFFF">漢</text>`,

  // Concept #6: すみ筆リボン
  'brush-ribbon': `
    <rect x="4" y="4" width="56" height="56" rx="15" fill="#1F2937"/>
    <path d="M12 46 C18 16, 46 16, 52 46" fill="none" stroke="#F59E0B" stroke-width="5" stroke-linecap="round" opacity="0.85"/>
    <circle cx="32" cy="34" r="18" fill="#111827" stroke="#FDE68A" stroke-width="1.6"/>
    <text x="32" y="43" text-anchor="middle" font-family="'Hiragino Mincho ProN', serif" font-size="25" font-weight="900" fill="#FFFBEB">漢</text>`,

  // Concept #7: きら星ごほうび紋
  'star-ribbon': `
    <rect x="4" y="4" width="56" height="56" rx="15" fill="#FEF3C7" stroke="#F59E0B" stroke-width="2"/>
    <path d="M32 9 L38 22 L52 24 L42 34 L44 48 L32 41 L20 48 L22 34 L12 24 L26 22 Z" fill="#F59E0B" stroke="#92400E" stroke-width="1.6" stroke-linejoin="round"/>
    <text x="32" y="38.5" text-anchor="middle" font-size="19" font-weight="900" fill="#FFFBEB">漢</text>`,

  // Concept #8: ひのき漢字つみき
  'wooden-block': `
    <rect x="6" y="8" width="52" height="50" rx="12" fill="#D97706"/>
    <rect x="6" y="5" width="52" height="46" rx="12" fill="#FDE68A" stroke="#B45309" stroke-width="2"/>
    <rect x="11" y="10" width="42" height="36" rx="8" fill="#FEF3C7" stroke="#D97706" stroke-width="1.2"/>
    <text x="32" y="37" text-anchor="middle" font-size="25" font-weight="900" fill="#78350F">漢</text>`,

  // Concept #9: がんばるだるま紋
  'daruma-crest': `
    <rect x="4" y="4" width="56" height="56" rx="15" fill="#FFF1F2" stroke="#FDA4AF" stroke-width="2"/>
    <ellipse cx="32" cy="34" rx="20" ry="19" fill="#DC2626" stroke="#991B1B" stroke-width="2"/>
    <ellipse cx="32" cy="26" rx="13" ry="8" fill="#FEF3C7"/>
    <circle cx="27" cy="26" r="2.2" fill="#1F2937"/>
    <circle cx="37" cy="26" r="2.2" fill="#1F2937"/>
    <text x="32" y="46.5" text-anchor="middle" font-size="16" font-weight="900" fill="#FDE047">漢</text>`,

  // Concept #10: まなびフクロウ
  'owl-scholar': `
    <rect x="4" y="4" width="56" height="56" rx="15" fill="#ECFDF5" stroke="#6EE7B7" stroke-width="2"/>
    <ellipse cx="32" cy="35" rx="18" ry="17" fill="#0F766E"/>
    <circle cx="25" cy="27" r="6" fill="#FFFFFF"/>
    <circle cx="39" cy="27" r="6" fill="#FFFFFF"/>
    <circle cx="25.5" cy="27" r="2.6" fill="#0F172A"/>
    <circle cx="38.5" cy="27" r="2.6" fill="#0F172A"/>
    <polygon points="32,30 29,34 35,34" fill="#F59E0B"/>
    <text x="32" y="48" text-anchor="middle" font-size="14" font-weight="900" fill="#FEF08A">漢</text>`,
});

function sanitizeClassName(raw) {
  return String(raw ?? '')
    .replace(/[^A-Za-z0-9_\-\s]/g, '')
    .trim();
}

export function renderAppLogoSvg(style = DEFAULT_APP_LOGO_STYLE, { size = 40, className = '' } = {}) {
  const normalized = sanitizeAppLogoStyle(style, DEFAULT_APP_LOGO_STYLE);
  const safeStyle = Object.hasOwn(LOGO_SVGS, normalized) ? normalized : DEFAULT_APP_LOGO_STYLE;
  const body = LOGO_SVGS[safeStyle];
  const px = Number.isFinite(Number(size)) && Number(size) > 0 ? Math.round(Number(size)) : 40;
  const cleanCls = sanitizeClassName(className);
  const extraCls = cleanCls ? ` ${cleanCls}` : '';
  return `<svg class="app-logo-svg app-logo-${safeStyle}${extraCls}" width="${px}" height="${px}" viewBox="0 0 64 64" fill="none" aria-hidden="true" focusable="false">${body}</svg>`;
}
