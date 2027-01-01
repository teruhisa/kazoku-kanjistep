/**
 * Single-responsibility visual module: Pluggable 4-Slot Seasonal Home Screen Decorator.
 *
 * Renders lightweight, CSP-safe inline SVG banners and hero corner ornaments for all 12
 * annual events registered in `src/domain/seasonalEvents.js`:
 *   Slot 1: Theme class / data attribute (`data-seasonal-event="<id>"`) on `<main>` & `<body>`
 *   Slot 2: Top Home Banner Strip (`renderSeasonalTopBanner`)
 *   Slot 3: Hero Card Corner Ornament (`renderSeasonalHeroCorner`)
 *   Slot 4: Seasonal Companion Greeting (`getSeasonalCompanionGreeting`)
 *
 * Strictly decorates the Home Screen so active Reading/Writing sessions stay 100% focused.
 */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderSeasonalBannerIconSvg(eventId) {
  switch (eventId) {
    // 案B: わモダン・富士山＆初日の出
    case 'new-year':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <circle cx="57" cy="17" r="10.5" fill="#FB7185"/>
        <circle cx="57" cy="17" r="15" fill="#FB7185" fill-opacity="0.18"/>
        <path d="M6 42 L31 12 L41 12 L66 42 Z" fill="#2563EB"/>
        <path d="M23.5 21 L31 12 L41 12 L48.5 21 L42 18 L36 22 L30 18 Z" fill="#FFFFFF"/>
        <path d="M4 42 H80" stroke="#F59E0B" stroke-width="2" stroke-linecap="round"/>
        <rect x="11" y="7" width="4.5" height="4.5" transform="rotate(24 11 7)" fill="#F59E0B"/>
        <rect x="73" y="9" width="4.5" height="4.5" transform="rotate(-18 73 9)" fill="#F59E0B"/>
      </svg>`;

    case 'setsubun':
      return `<svg class="se-banner-svg" width="72" height="44" viewBox="0 0 78 46" fill="none" aria-hidden="true">
        <rect x="40" y="21" width="28" height="20" rx="4" fill="#FDE68A" stroke="#B45309" stroke-width="1.8"/>
        <circle cx="48" cy="19" r="3.4" fill="#F59E0B"/><circle cx="55" cy="17" r="3.4" fill="#FBBF24"/><circle cx="61" cy="19.5" r="3.2" fill="#F59E0B"/>
        <circle cx="22" cy="26" r="13" fill="#EF4444" stroke="#991B1B" stroke-width="1.6"/>
        <polygon points="15,15 18,6 22,14" fill="#FDE047" stroke="#A16207" stroke-width="1.2"/>
        <polygon points="29,15 26,6 22,14" fill="#FDE047" stroke="#A16207" stroke-width="1.2"/>
        <circle cx="17.5" cy="25" r="2.2" fill="#0F172A"/><circle cx="26.5" cy="25" r="2.2" fill="#0F172A"/>
        <path d="M17 31 Q22 35 27 31" stroke="#FFFBEB" stroke-width="2" stroke-linecap="round"/>
      </svg>`;

    case 'lunar-new-year':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <path d="M4 8 Q42 15 80 8" stroke="#D97706" stroke-width="1.8" fill="none"/>
        <g transform="translate(14 8)">
          <rect x="7" y="0" width="8" height="3" rx="1" fill="#F59E0B"/>
          <ellipse cx="11" cy="14" rx="10" ry="11" fill="#DC2626" stroke="#FBBF24" stroke-width="1.5"/>
          <ellipse cx="11" cy="14" rx="4.5" ry="11" fill="none" stroke="#FBBF24" stroke-width="1.1"/>
          <rect x="7" y="24" width="8" height="3" rx="1" fill="#F59E0B"/>
          <path d="M11 27 V34 M8 27 L7 33 M14 27 L15 33" stroke="#F59E0B" stroke-width="1.5" stroke-linecap="round"/>
        </g>
        <g transform="translate(46 9)">
          <rect x="7" y="0" width="8" height="3" rx="1" fill="#F59E0B"/>
          <ellipse cx="11" cy="14" rx="10" ry="11" fill="#B91C1C" stroke="#FBBF24" stroke-width="1.5"/>
          <ellipse cx="11" cy="14" rx="4.5" ry="11" fill="none" stroke="#FBBF24" stroke-width="1.1"/>
          <rect x="7" y="24" width="8" height="3" rx="1" fill="#F59E0B"/>
          <path d="M11 27 V34 M8 27 L7 33 M14 27 L15 33" stroke="#F59E0B" stroke-width="1.5" stroke-linecap="round"/>
        </g>
      </svg>`;

    case 'valentine':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <path d="M26 39 C12 29 8 20 12 13 C16 7 23 9 26 15 C29 9 36 7 40 13 C44 20 40 29 26 39 Z" fill="#EC4899" stroke="#BE185D" stroke-width="1.6"/>
        <path d="M56 36 C46 28 43 21 46 16 C49 11 54 13 56 17 C58 13 63 11 66 16 C69 21 66 28 56 36 Z" fill="#78350F" stroke="#451A03" stroke-width="1.5"/>
        <path d="M50 22 Q56 17 62 22" stroke="#F9A8D4" stroke-width="2" stroke-linecap="round" fill="none"/>
        <circle cx="74" cy="12" r="3" fill="#F472B6"/><circle cx="8" cy="34" r="2.5" fill="#FBCFE8"/>
      </svg>`;

    case 'hinamatsuri':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <polygon points="42,8 70,18 42,26 14,18" fill="#F472B6" stroke="#DB2777" stroke-width="1.2"/>
        <polygon points="14,18 42,26 70,18 70,26 42,34 14,26" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="1.2"/>
        <polygon points="14,26 42,34 70,26 70,34 42,42 14,34" fill="#86EFAC" stroke="#16A34A" stroke-width="1.2"/>
        <circle cx="13" cy="11" r="4" fill="#F9A8D4"/><circle cx="72" cy="12" r="4" fill="#F9A8D4"/>
      </svg>`;

    case 'sakura':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <g transform="translate(26 22)">
          <ellipse cx="0" cy="-10" rx="5" ry="9" fill="#FBCFE8" stroke="#EC4899" stroke-width="1.2"/>
          <ellipse cx="9.5" cy="-3" rx="5" ry="9" transform="rotate(72 9.5 -3)" fill="#FBCFE8" stroke="#EC4899" stroke-width="1.2"/>
          <ellipse cx="6" cy="8" rx="5" ry="9" transform="rotate(144 6 8)" fill="#FBCFE8" stroke="#EC4899" stroke-width="1.2"/>
          <ellipse cx="-6" cy="8" rx="5" ry="9" transform="rotate(216 -6 8)" fill="#FBCFE8" stroke="#EC4899" stroke-width="1.2"/>
          <ellipse cx="-9.5" cy="-3" rx="5" ry="9" transform="rotate(288 -9.5 -3)" fill="#FBCFE8" stroke="#EC4899" stroke-width="1.2"/>
          <circle cx="0" cy="0" r="3.5" fill="#FDE047"/>
        </g>
        <path d="M56 14 Q64 9 68 18 Q60 22 56 14 Z" fill="#F9A8D4"/>
        <path d="M62 31 Q71 27 74 35 Q66 38 62 31 Z" fill="#F472B6"/>
        <path d="M46 34 Q52 30 55 37 Q49 39 46 34 Z" fill="#FBCFE8"/>
      </svg>`;

    case 'kodomo-no-hi':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <line x1="12" y1="6" x2="12" y2="43" stroke="#64748B" stroke-width="2.6" stroke-linecap="round"/>
        <circle cx="12" cy="6" r="3.5" fill="#F59E0B"/>
        <path d="M16 11 C32 6 52 9 72 13 L65 18 L72 23 C52 24 32 23 16 19 Z" fill="#0284C7"/>
        <circle cx="24" cy="14.5" r="2.2" fill="#FFFFFF"/><circle cx="24.4" cy="14.5" r="1.1" fill="#0F172A"/>
        <path d="M16 26 C30 23 46 25 62 28 L56 32 L62 36 C46 37 30 36 16 33 Z" fill="#EF4444"/>
        <circle cx="23" cy="29.5" r="1.9" fill="#FFFFFF"/><circle cx="23.4" cy="29.5" r="0.9" fill="#0F172A"/>
      </svg>`;

    case 'tanabata':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <path d="M6 12 Q42 6 78 14" stroke="#16A34A" stroke-width="2.6" fill="none" stroke-linecap="round"/>
        <rect x="18" y="12" width="11" height="22" rx="2" fill="#38BDF8" stroke="#0284C7" stroke-width="1.2"/>
        <rect x="37" y="10" width="11" height="24" rx="2" fill="#F472B6" stroke="#DB2777" stroke-width="1.2"/>
        <rect x="56" y="13" width="11" height="21" rx="2" fill="#FDE047" stroke="#CA8A04" stroke-width="1.2"/>
        <path d="M72 5 l1.8 4 4 1.8 -4 1.8 -1.8 4 -1.8-4 -4-1.8 4-1.8z" fill="#F59E0B"/>
        <path d="M10 26 l1.4 3 3 1.4 -3 1.4 -1.4 3 -1.4-3 -3-1.4 3-1.4z" fill="#6366F1"/>
      </svg>`;

    case 'summer-festival':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <g stroke-width="2" stroke-linecap="round">
          <path d="M24 22 L24 8 M24 22 L36 14 M24 22 L38 24 M24 22 L33 34 M24 22 L22 36 M24 22 L12 31 M24 22 L10 20 M24 22 L15 11" stroke="#F43F5E"/>
          <circle cx="24" cy="22" r="3" fill="#FDE047"/>
        </g>
        <g stroke-width="1.8" stroke-linecap="round">
          <path d="M60 18 L60 8 M60 18 L69 12 M60 18 L70 21 M60 18 L66 28 M60 18 L54 28 M60 18 L50 20 M60 18 L52 11" stroke="#0EA5E9"/>
          <circle cx="60" cy="18" r="2.6" fill="#F59E0B"/>
        </g>
      </svg>`;

    case 'otsukimi':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <circle cx="25" cy="22" r="15" fill="#FDE047" stroke="#EAB308" stroke-width="1.5"/>
        <circle cx="25" cy="22" r="19" fill="#FDE047" fill-opacity="0.18"/>
        <rect x="46" y="34" width="28" height="6" rx="2" fill="#B45309"/>
        <circle cx="53" cy="30" r="4.5" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.2"/>
        <circle cx="60" cy="30" r="4.5" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.2"/>
        <circle cx="67" cy="30" r="4.5" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.2"/>
        <circle cx="56.5" cy="23" r="4.5" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.2"/>
        <circle cx="63.5" cy="23" r="4.5" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.2"/>
        <circle cx="60" cy="16" r="4.5" fill="#FFFFFF" stroke="#CBD5E1" stroke-width="1.2"/>
      </svg>`;

    case 'halloween':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <ellipse cx="32" cy="27" rx="16" ry="13" fill="#F97316" stroke="#C2410C" stroke-width="1.6"/>
        <ellipse cx="32" cy="27" rx="8" ry="13" fill="#FB923C" stroke="#C2410C" stroke-width="1.2"/>
        <rect x="29.5" y="10" width="5" height="6" rx="1.5" fill="#15803D"/>
        <polygon points="24,24 28,21 28,26" fill="#431407"/>
        <polygon points="40,24 36,21 36,26" fill="#431407"/>
        <path d="M24 31 Q32 36 40 31" stroke="#431407" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M62 12 L54 30 H72 Z" fill="#7C3AED" stroke="#5B21B6" stroke-width="1.4"/>
        <ellipse cx="63" cy="30" rx="13" ry="3.5" fill="#7C3AED" stroke="#5B21B6" stroke-width="1.4"/>
        <path d="M62 21 l1.3 2.5 2.7 0.5 -2 2 0.5 2.7 -2.5-1.3 -2.5 1.3 0.5-2.7 -2-2 2.7-0.5z" fill="#FDE047"/>
      </svg>`;

    case 'christmas':
      return `<svg class="se-banner-svg" width="76" height="44" viewBox="0 0 84 46" fill="none" aria-hidden="true">
        <polygon points="30,7 16,25 44,25" fill="#16A34A"/>
        <polygon points="30,15 12,35 48,35" fill="#15803D"/>
        <rect x="26.5" y="35" width="7" height="7" rx="1.5" fill="#92400E"/>
        <circle cx="25" cy="22" r="2.6" fill="#EF4444"/><circle cx="35" cy="28" r="2.6" fill="#FDE047"/><circle cx="23" cy="31" r="2.4" fill="#38BDF8"/>
        <path d="M30 2 l1.6 3.5 3.8 0.5 -2.8 2.6 0.7 3.8 -3.3-1.8 -3.3 1.8 0.7-3.8 -2.8-2.6 3.8-0.5z" fill="#F59E0B"/>
        <rect x="54" y="22" width="18" height="18" rx="3" fill="#EF4444" stroke="#B91C1C" stroke-width="1.4"/>
        <path d="M63 22 V40 M54 31 H72" stroke="#FDE047" stroke-width="2.6"/>
      </svg>`;

    default:
      return '';
  }
}

export function renderSeasonalHeroCornerSvg(eventId) {
  switch (eventId) {
    // 案B: 水引＋金箔アクセント
    case 'new-year':
      return `<svg class="se-hero-corner" width="80" height="44" viewBox="0 0 88 48" fill="none" aria-hidden="true">
        <path d="M12 16 Q26 6 40 16 Q54 26 76 14" stroke="#DC2626" stroke-width="2.2" fill="none" stroke-linecap="round"/>
        <path d="M14 21 Q28 11 42 21 Q56 31 78 19" stroke="#F59E0B" stroke-width="2.2" fill="none" stroke-linecap="round"/>
        <circle cx="42" cy="18" r="5" fill="#FDE68A" stroke="#DC2626" stroke-width="1.5"/>
        <rect x="66" y="30" width="5" height="5" transform="rotate(20 66 30)" fill="#F59E0B" fill-opacity="0.72"/>
        <rect x="20" y="32" width="4" height="4" transform="rotate(-15 20 32)" fill="#FB7185" fill-opacity="0.62"/>
      </svg>`;

    case 'setsubun':
      return `<svg class="se-hero-corner" width="64" height="44" viewBox="0 0 68 48" fill="none" aria-hidden="true">
        <circle cx="18" cy="18" r="5" fill="#F59E0B" fill-opacity="0.85"/>
        <circle cx="34" cy="12" r="4.5" fill="#FBBF24"/>
        <circle cx="49" cy="21" r="5" fill="#D97706" fill-opacity="0.8"/>
        <circle cx="28" cy="30" r="4" fill="#F59E0B" fill-opacity="0.65"/>
        <circle cx="56" cy="34" r="3.5" fill="#EF4444" fill-opacity="0.6"/>
      </svg>`;

    case 'lunar-new-year':
      return `<svg class="se-hero-corner" width="68" height="46" viewBox="0 0 72 48" fill="none" aria-hidden="true">
        <rect x="26" y="10" width="20" height="20" rx="4" transform="rotate(45 36 20)" fill="#DC2626" stroke="#FBBF24" stroke-width="2"/>
        <circle cx="36" cy="20" r="4" fill="#FDE047"/>
        <path d="M36 34 V44 M32 36 L30 43 M40 36 L42 43" stroke="#F59E0B" stroke-width="1.8" stroke-linecap="round"/>
      </svg>`;

    case 'valentine':
      return `<svg class="se-hero-corner" width="68" height="46" viewBox="0 0 72 48" fill="none" aria-hidden="true">
        <path d="M46 34 C36 26 33 19 36 14 C39 10 44 12 46 16 C48 12 53 10 56 14 C59 19 56 26 46 34 Z" fill="#F472B6" fill-opacity="0.85"/>
        <path d="M22 28 C16 23 14 19 16 16 C18 13 21 14 22 17 C23 14 26 13 28 16 C30 19 28 23 22 28 Z" fill="#FB7185" fill-opacity="0.65"/>
      </svg>`;

    case 'hinamatsuri':
      return `<svg class="se-hero-corner" width="68" height="46" viewBox="0 0 72 48" fill="none" aria-hidden="true">
        <circle cx="46" cy="18" r="7" fill="#FBCFE8"/><circle cx="54" cy="24" r="6" fill="#F9A8D4"/>
        <circle cx="44" cy="28" r="6" fill="#FBCFE8"/><circle cx="48" cy="22" r="3" fill="#FDE047"/>
        <circle cx="24" cy="20" r="4" fill="#86EFAC" fill-opacity="0.8"/>
      </svg>`;

    case 'sakura':
      return `<svg class="se-hero-corner" width="76" height="46" viewBox="0 0 80 48" fill="none" aria-hidden="true">
        <path d="M18 16 Q28 10 32 20 Q23 24 18 16 Z" fill="#F9A8D4"/>
        <path d="M46 10 Q56 6 60 16 Q50 19 46 10 Z" fill="#FBCFE8" stroke="#F472B6" stroke-width="1"/>
        <path d="M56 28 Q66 24 70 34 Q60 37 56 28 Z" fill="#F472B6" fill-opacity="0.78"/>
        <path d="M32 32 Q40 28 43 36 Q35 38 32 32 Z" fill="#FBCFE8"/>
      </svg>`;

    case 'kodomo-no-hi':
      return `<svg class="se-hero-corner" width="68" height="46" viewBox="0 0 72 48" fill="none" aria-hidden="true">
        <polygon points="36,8 14,34 58,34" fill="#0284C7" stroke="#0369A1" stroke-width="1.5"/>
        <polygon points="36,14 20,34 52,34" fill="#38BDF8"/>
        <path d="M22 18 L36 8 L50 18" stroke="#F59E0B" stroke-width="2.4" fill="none" stroke-linecap="round"/>
      </svg>`;

    case 'tanabata':
      return `<svg class="se-hero-corner" width="74" height="46" viewBox="0 0 78 48" fill="none" aria-hidden="true">
        <path d="M52 6 l2.5 5.5 5.5 2.5 -5.5 2.5 -2.5 5.5 -2.5-5.5 -5.5-2.5 5.5-2.5z" fill="#F59E0B"/>
        <path d="M24 18 l1.8 4 4 1.8 -4 1.8 -1.8 4 -1.8-4 -4-1.8 4-1.8z" fill="#6366F1" fill-opacity="0.75"/>
        <circle cx="64" cy="32" r="3" fill="#38BDF8"/>
      </svg>`;

    case 'summer-festival':
      return `<svg class="se-hero-corner" width="68" height="46" viewBox="0 0 72 48" fill="none" aria-hidden="true">
        <circle cx="44" cy="20" r="14" fill="#BAE6FD" stroke="#0284C7" stroke-width="1.6"/>
        <path d="M34 22 Q44 14 54 22" stroke="#F43F5E" stroke-width="2.2" fill="none"/>
        <rect x="42" y="34" width="4" height="10" rx="2" fill="#0369A1"/>
      </svg>`;

    case 'otsukimi':
      return `<svg class="se-hero-corner" width="68" height="46" viewBox="0 0 72 48" fill="none" aria-hidden="true">
        <circle cx="46" cy="20" r="13" fill="#FEF08A" stroke="#EAB308" stroke-width="1.4"/>
        <ellipse cx="43" cy="23" rx="5" ry="4" fill="#FFFFFF" fill-opacity="0.88"/>
        <ellipse cx="41" cy="16" rx="1.6" ry="4" fill="#FFFFFF" fill-opacity="0.88"/>
        <ellipse cx="45" cy="16" rx="1.6" ry="4" fill="#FFFFFF" fill-opacity="0.88"/>
      </svg>`;

    case 'halloween':
      return `<svg class="se-hero-corner" width="68" height="46" viewBox="0 0 72 48" fill="none" aria-hidden="true">
        <path d="M44 10 C35 10 30 18 30 28 C30 34 34 36 37 33 C40 36 44 36 47 33 C50 36 56 34 56 28 C56 18 51 10 44 10 Z" fill="#EDE9FE" stroke="#8B5CF6" stroke-width="1.5"/>
        <circle cx="40" cy="22" r="2" fill="#4C1D95"/><circle cx="47" cy="22" r="2" fill="#4C1D95"/>
        <circle cx="43.5" cy="27" r="2.2" fill="#F97316"/>
      </svg>`;

    case 'christmas':
      return `<svg class="se-hero-corner" width="68" height="46" viewBox="0 0 72 48" fill="none" aria-hidden="true">
        <circle cx="44" cy="24" r="14" fill="none" stroke="#16A34A" stroke-width="5.5"/>
        <circle cx="44" cy="10" r="3" fill="#EF4444"/><circle cx="56" cy="24" r="2.6" fill="#F59E0B"/><circle cx="32" cy="24" r="2.6" fill="#F59E0B"/>
        <circle cx="44" cy="38" r="3" fill="#EF4444"/>
      </svg>`;

    default:
      return '';
  }
}

const SEASONAL_BANNER_COPY_EN = Object.freeze({
  'new-year': {
    titleEn: 'First Sunrise · Mt. Fuji Mode',
    subtitleEn: 'A crisp modern Japanese gold-leaf theme to start the year strong!',
    badgeEn: 'New Year Goal: Daily Kanji!',
  },
  setsubun: {
    titleEn: 'Setsubun · Good Fortune Mode',
    subtitleEn: 'Chase away tricky kanji with lucky bean power!',
    badgeEn: 'Good Luck In!',
  },
  'lunar-new-year': {
    titleEn: 'Lunar New Year · Lantern Mode',
    subtitleEn: 'Warm red & gold lanterns light up your new-year study!',
    badgeEn: 'Happy Lunar New Year!',
  },
  valentine: {
    titleEn: "Happy Valentine's Mode",
    subtitleEn: 'Cozy strawberry-chocolate & ribbon accents for fun practice!',
    badgeEn: 'Practice with Heart!',
  },
  hinamatsuri: {
    titleEn: 'Hinamatsuri · Peach Blossom Mode',
    subtitleEn: 'Pastel peach, white & fresh-green hues welcome spring!',
    badgeEn: 'Spring Peach Festival',
  },
  sakura: {
    titleEn: 'Sakura · New School Year Mode',
    subtitleEn: 'Step up to new grade kanji alongside drifting cherry blossoms!',
    badgeEn: 'Spring Step-Up!',
  },
  'kodomo-no-hi': {
    titleEn: "Children's Day · Blue Sky Mode",
    subtitleEn: 'Grow your kanji skills tall and strong like flying koinobori!',
    badgeEn: 'Keep Growing Strong!',
  },
  tanabata: {
    titleEn: 'Tanabata · Starry Sky Mode',
    subtitleEn: 'Make a kanji wish beneath the sparkling Milky Way!',
    badgeEn: 'Wish Upon a Star',
  },
  'summer-festival': {
    titleEn: 'Summer Festival · Fireworks Mode',
    subtitleEn: 'Pastel fireworks and fans make daily summer study fun!',
    badgeEn: 'Summer Daily Challenge!',
  },
  otsukimi: {
    titleEn: 'Otsukimi · Full Moon Mode',
    subtitleEn: 'Calm autumn moonlight and sweet dango for focused study.',
    badgeEn: 'Autumn Moon Study',
  },
  halloween: {
    titleEn: 'Happy Halloween Mode',
    subtitleEn: 'Smiling pumpkins and starry skies for Trick-or-Kanji!',
    badgeEn: 'Trick or Kanji!',
  },
  christmas: {
    titleEn: 'Merry Christmas Mode',
    subtitleEn: 'Sparkling wreaths and holiday cheer for daily kanji goals!',
    badgeEn: 'Holiday Kanji Cheer!',
  },
});

/**
 * Slot 2: Renders the seasonal top strip placed directly above the Home Screen cards.
 */
export function renderSeasonalTopBanner(
  event,
  { year = new Date().getFullYear(), previewLabel = '', lang = 'ja' } = {}
) {
  if (!event) return '';
  const en = lang === 'en';
  const enCopy = en ? SEASONAL_BANNER_COPY_EN[event.id] : null;
  const heading = en && enCopy
    ? event.id === 'new-year'
      ? `${year} ${enCopy.titleEn}`
      : enCopy.titleEn
    : event.id === 'new-year'
      ? `${year}年 ${event.titleJa}`
      : event.titleJa;
  const subtitle = en && enCopy ? enCopy.subtitleEn : event.subtitleJa;
  const iconSvg = renderSeasonalBannerIconSvg(event.id);
  const badgeText = previewLabel || (en && enCopy ? enCopy.badgeEn : event.badgeJa);

  return `
    <div class="se-top-banner se-theme-${escapeHtml(event.id)}" data-testid="seasonal-event-banner" data-seasonal-event="${escapeHtml(event.id)}">
      <div class="se-top-banner-left">
        ${iconSvg}
        <div class="se-top-banner-copy">
          <div class="se-top-banner-title">${escapeHtml(heading)}</div>
          <div class="se-top-banner-sub">${escapeHtml(subtitle)}</div>
        </div>
      </div>
      <span class="se-top-banner-badge">${escapeHtml(badgeText)}</span>
    </div>`;
}

/**
 * Slot 3: Renders the subtle corner ornament inside `.home-hero-card`.
 */
export function renderSeasonalHeroCorner(event) {
  if (!event) return '';
  return renderSeasonalHeroCornerSvg(event.id);
}

/**
 * Slot 4: Returns the seasonal companion greeting for Moko (`cat`) or Komugi (`corgi`).
 */
export function getSeasonalCompanionGreeting(event, companionMode) {
  if (!event) return '';
  if (companionMode === 'corgi') return event.greetingCorgiJa || '';
  if (companionMode === 'cat') return event.greetingCatJa || '';
  return '';
}
