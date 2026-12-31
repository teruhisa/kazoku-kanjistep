/**
 * Single-responsibility visual module: Custom Kid-Friendly Companion SVGs.
 *
 * Pure inline SVG generators (zero external assets/dependencies):
 *  - Chubby Cute Cat (`cat`): plump mochi silhouette, rosy cheeks, tabby stripes, stubby paws
 *  - Red & White Corgi (`corgi`): rich red-fawn coat + iconic snowy-white blaze, muzzle, chest ruff & mittens
 *  - Companion Hanamaru Stamps (`cat_paw`, `corgi_paw`, `hanamaru`)
 */

const CLASSIC_HANAMARU_SVG = `
<svg class="hanamaru-stamp" viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <circle cx="32" cy="32" r="21" stroke="#C94A38" stroke-width="3.2" stroke-dasharray="3 2" />
  <path d="M32 6 C37 12, 45 10, 47 17 C54 19, 52 27, 58 32 C52 37, 54 45, 47 47 C45 54, 37 52, 32 58 C27 52, 19 54, 17 47 C10 45, 12 37, 6 32 C12 27, 10 19, 17 17 C19 10, 27 12, 32 6 Z" stroke="#C94A38" stroke-width="2.6" fill="#FDECE9"/>
  <path d="M23 33 L29 39 L42 25" stroke="#C94A38" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

const CAT_PAW_HANAMARU_SVG = `
<svg class="hanamaru-stamp companion-stamp-cat" viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <path d="M32 5 C37 11, 45 9, 48 16 C55 18, 53 26, 59 32 C53 38, 55 46, 48 48 C45 55, 37 53, 32 59 C27 53, 19 55, 16 48 C9 46, 11 38, 5 32 C11 26, 9 18, 16 16 C19 9, 27 11, 32 5 Z" stroke="#C94A38" stroke-width="2.5" fill="#FFF0EB"/>
  <ellipse cx="32" cy="39" rx="10" ry="8" fill="#E05A47"/>
  <ellipse cx="21" cy="28" rx="4.2" ry="5" transform="rotate(-18 21 28)" fill="#E05A47"/>
  <ellipse cx="32" cy="23.5" rx="4.2" ry="5" fill="#E05A47"/>
  <ellipse cx="43" cy="28" rx="4.2" ry="5" transform="rotate(18 43 28)" fill="#E05A47"/>
  <circle cx="32" cy="39" r="3" fill="#FFD6CE" opacity="0.65"/>
</svg>`;

const CORGI_PAW_HANAMARU_SVG = `
<svg class="hanamaru-stamp companion-stamp-corgi" viewBox="0 0 64 64" fill="none" aria-hidden="true">
  <path d="M32 5 C37 11, 45 9, 48 16 C55 18, 53 26, 59 32 C53 38, 55 46, 48 48 C45 55, 37 53, 32 59 C27 53, 19 55, 16 48 C9 46, 11 38, 5 32 C11 26, 9 18, 16 16 C19 9, 27 11, 32 5 Z" stroke="#C95B1C" stroke-width="2.5" fill="#FFF6EC"/>
  <path d="M18 27 C15 17, 17 11, 22.5 12 C26.5 12.6, 29 18.5, 29.5 24 Z" fill="#EB8B3E" stroke="#5A331F" stroke-width="1.6" stroke-linejoin="round"/>
  <path d="M19.8 24.5 C18.2 18.5, 19.3 15, 22.4 15.5 C24.8 16, 26.5 19.6, 27 23 Z" fill="#FFC6CE"/>
  <path d="M46 27 C49 17, 47 11, 41.5 12 C37.5 12.6, 35 18.5, 34.5 24 Z" fill="#EB8B3E" stroke="#5A331F" stroke-width="1.6" stroke-linejoin="round"/>
  <path d="M44.2 24.5 C45.8 18.5, 44.7 15, 41.6 15.5 C39.2 16, 37.5 19.6, 37 23 Z" fill="#FFC6CE"/>
  <ellipse cx="32" cy="35.5" rx="14.8" ry="12" fill="#EB8B3E" stroke="#5A331F" stroke-width="1.6"/>
  <path d="M29.4 23.8 C30.6 23.4, 33.4 23.4, 34.6 23.8 L35.8 33.2 C40.8 34.2, 43.2 38.5, 40.6 42.8 C38.2 46.5, 35.2 47.4, 32 47.4 C28.8 47.4, 25.8 46.5, 23.4 42.8 C20.8 38.5, 23.2 34.2, 28.2 33.2 Z" fill="#FFFFFF"/>
  <ellipse cx="23.5" cy="38.2" rx="2.7" ry="1.7" fill="#FF9EB5" opacity="0.72"/>
  <ellipse cx="40.5" cy="38.2" rx="2.7" ry="1.7" fill="#FF9EB5" opacity="0.72"/>
  <circle cx="26" cy="33.2" r="2.25" fill="#3B2318"/>
  <circle cx="25.2" cy="32.3" r="0.85" fill="#FFFFFF"/>
  <circle cx="38" cy="33.2" r="2.25" fill="#3B2318"/>
  <circle cx="37.2" cy="32.3" r="0.85" fill="#FFFFFF"/>
  <ellipse cx="32" cy="36.6" rx="2.3" ry="1.65" fill="#3B2318"/>
  <path d="M28.8 39.4 Q30.4 41.6 32 39.8 Q33.6 41.6 35.2 39.4" stroke="#3B2318" stroke-width="1.5" stroke-linecap="round" fill="none"/>
</svg>`;

const CORGI_MINI_ICON_SVG = `<svg class="companion-mini-icon companion-mini-icon-corgi" width="20" height="20" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
  <path d="M6.2 14.5 C4 8.2, 5.5 3.6, 9.6 4.2 C12.4 4.7, 14.2 8.8, 14.6 12 Z" fill="#EB8B3E" stroke="#5A331F" stroke-width="1.6" stroke-linejoin="round"/>
  <path d="M7.6 12.8 C6.4 9, 7.3 6.4, 9.6 6.8 C11.3 7.2, 12.4 9.5, 12.8 11.6 Z" fill="#FFC6CE"/>
  <path d="M25.8 14.5 C28 8.2, 26.5 3.6, 22.4 4.2 C19.6 4.7, 17.8 8.8, 17.4 12 Z" fill="#EB8B3E" stroke="#5A331F" stroke-width="1.6" stroke-linejoin="round"/>
  <path d="M24.4 12.8 C25.6 9, 24.7 6.4, 22.4 6.8 C20.7 7.2, 19.6 9.5, 19.2 11.6 Z" fill="#FFC6CE"/>
  <path d="M5.2 19 C5.2 13.4, 9.8 10.6, 16 10.6 C22.2 10.6, 26.8 13.4, 26.8 19 C26.8 24.8, 22.2 28.4, 16 28.4 C9.8 28.4, 5.2 24.8, 5.2 19 Z" fill="#EB8B3E" stroke="#5A331F" stroke-width="1.6"/>
  <path d="M14.1 10.8 C15 10.5, 17 10.5, 17.9 10.8 L18.7 17.8 C22.8 18.5, 25.1 21.3, 23.6 24.6 C22 27.6, 19.2 28.3, 16 28.3 C12.8 28.3, 10 27.6, 8.4 24.6 C6.9 21.3, 9.2 18.5, 13.3 17.8 Z" fill="#FFFFFF"/>
  <ellipse cx="9.6" cy="21.4" rx="2.3" ry="1.4" fill="#FF9EB5" opacity="0.78"/>
  <ellipse cx="22.4" cy="21.4" rx="2.3" ry="1.4" fill="#FF9EB5" opacity="0.78"/>
  <circle cx="11.5" cy="17.8" r="1.95" fill="#3B2318"/>
  <circle cx="10.8" cy="17.1" r="0.75" fill="#FFFFFF"/>
  <circle cx="20.5" cy="17.8" r="1.95" fill="#3B2318"/>
  <circle cx="19.8" cy="17.1" r="0.75" fill="#FFFFFF"/>
  <ellipse cx="16" cy="20.5" rx="2" ry="1.45" fill="#3B2318"/>
  <ellipse cx="15.4" cy="20" rx="0.6" ry="0.35" fill="#FFFFFF" opacity="0.8"/>
  <path d="M13.3 22.8 Q14.6 24.6 16 23.1 Q17.4 24.6 18.7 22.8" stroke="#3B2318" stroke-width="1.35" stroke-linecap="round" fill="none"/>
  <path d="M14.7 23.8 Q16 26.2 17.3 23.8 Z" fill="#FF8FA3"/>
</svg>`;

const CAT_MINI_ICON_SVG = `<svg class="companion-mini-icon companion-mini-icon-cat" width="20" height="20" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
  <path d="M7.5 14.2 L6.5 6.2 L13.4 10.6 Z" fill="#F8C89C" stroke="#5A3A2B" stroke-width="1.6" stroke-linejoin="round"/>
  <path d="M8.5 12.6 L8 8.3 L11.8 10.8 Z" fill="#FFC5D0"/>
  <path d="M24.5 14.2 L25.5 6.2 L18.6 10.6 Z" fill="#F8C89C" stroke="#5A3A2B" stroke-width="1.6" stroke-linejoin="round"/>
  <path d="M23.5 12.6 L24 8.3 L20.2 10.8 Z" fill="#FFC5D0"/>
  <ellipse cx="16" cy="19" rx="11.2" ry="9.4" fill="#FFE6CC" stroke="#5A3A2B" stroke-width="1.6"/>
  <path d="M13.5 10.8 V13.6 M16 10.2 V14.1 M18.5 10.8 V13.6" stroke="#C97F49" stroke-width="1.5" stroke-linecap="round"/>
  <ellipse cx="9.6" cy="21" rx="2.2" ry="1.35" fill="#FF9EB5" opacity="0.72"/>
  <ellipse cx="22.4" cy="21" rx="2.2" ry="1.35" fill="#FF9EB5" opacity="0.72"/>
  <circle cx="11.6" cy="18" r="1.9" fill="#3B2722"/>
  <circle cx="10.9" cy="17.3" r="0.7" fill="#FFFFFF"/>
  <circle cx="20.4" cy="18" r="1.9" fill="#3B2722"/>
  <circle cx="19.7" cy="17.3" r="0.7" fill="#FFFFFF"/>
  <polygon points="14.7,20.2 17.3,20.2 16,21.7" fill="#E87A90"/>
  <path d="M13.5 22.8 Q14.8 24.3 16 22.8 Q17.2 24.3 18.5 22.8" stroke="#4A342E" stroke-width="1.35" stroke-linecap="round" fill="none"/>
</svg>`;

export function renderCompanionMiniIconSvg(mode) {
  if (mode === 'corgi') return CORGI_MINI_ICON_SVG;
  if (mode === 'cat') return CAT_MINI_ICON_SVG;
  return '';
}

export function renderCompanionStampSvg(stampKind = 'hanamaru') {
  if (stampKind === 'cat_paw') return CAT_PAW_HANAMARU_SVG;
  if (stampKind === 'corgi_paw') return CORGI_PAW_HANAMARU_SVG;
  return CLASSIC_HANAMARU_SVG;
}

/**
 * Chubby Cute Cat (ぽっちゃりねこ) — round mochi body, warm apricot-cream coat,
 * tabby forehead stripes, rosy cheeks, stubby paws & expressive eyes.
 */
export function renderChubbyCatSvg(mood = 'study') {
  const safeMood = ['study', 'hint', 'encourage', 'celebrate'].includes(mood) ? mood : 'study';

  const eyesMarkup =
    safeMood === 'celebrate'
      ? `
        <path d="M32 41 Q36 36 40 41" stroke="#4A342E" stroke-width="2.8" stroke-linecap="round" fill="none"/>
        <path d="M56 41 Q60 36 64 41" stroke="#4A342E" stroke-width="2.8" stroke-linecap="round" fill="none"/>
      `
      : safeMood === 'encourage'
        ? `
          <path d="M32 40 Q36 37 40 40" stroke="#4A342E" stroke-width="2.6" stroke-linecap="round" fill="none"/>
          <path d="M56 40 Q60 37 64 40" stroke="#4A342E" stroke-width="2.6" stroke-linecap="round" fill="none"/>
        `
        : `
          <circle cx="36" cy="40" r="3.6" fill="#3B2722"/>
          <circle cx="34.8" cy="38.6" r="1.3" fill="#FFFFFF"/>
          <circle cx="37.2" cy="41.2" r="0.7" fill="#FFFFFF"/>
          <circle cx="60" cy="40" r="3.6" fill="#3B2722"/>
          <circle cx="58.8" cy="38.6" r="1.3" fill="#FFFFFF"/>
          <circle cx="61.2" cy="41.2" r="0.7" fill="#FFFFFF"/>
        `;

  const mouthMarkup =
    safeMood === 'celebrate'
      ? `
        <path d="M44 46.5 Q46.5 49.5 48 47 Q49.5 49.5 52 46.5" stroke="#4A342E" stroke-width="2.1" stroke-linecap="round" fill="none"/>
        <path d="M45.8 48.2 Q48 53 50.2 48.2 Z" fill="#F472B6" stroke="#4A342E" stroke-width="1.2"/>
      `
      : `
        <path d="M43.5 46.5 Q46 49.5 48 47 Q50 49.5 52.5 46.5" stroke="#4A342E" stroke-width="2.1" stroke-linecap="round" fill="none"/>
      `;

  const pawsMarkup =
    safeMood === 'celebrate'
      ? `
        <ellipse cx="26" cy="60" rx="7.5" ry="6" transform="rotate(-24 26 60)" fill="#FFF8EE" stroke="#4A342E" stroke-width="2.2"/>
        <ellipse cx="70" cy="60" rx="7.5" ry="6" transform="rotate(24 70 60)" fill="#FFF8EE" stroke="#4A342E" stroke-width="2.2"/>
      `
      : safeMood === 'encourage'
        ? `
          <ellipse cx="35" cy="77" rx="7.5" ry="5.5" fill="#FFF8EE" stroke="#4A342E" stroke-width="2.2"/>
          <ellipse cx="70" cy="61" rx="7.5" ry="5.8" transform="rotate(22 70 61)" fill="#FFF8EE" stroke="#4A342E" stroke-width="2.2"/>
        `
        : `
          <ellipse cx="35" cy="77" rx="7.5" ry="5.2" fill="#FFF8EE" stroke="#4A342E" stroke-width="2.2"/>
          <ellipse cx="61" cy="77" rx="7.5" ry="5.2" fill="#FFF8EE" stroke="#4A342E" stroke-width="2.2"/>
        `;

  const accentDecor =
    safeMood === 'celebrate'
      ? `
        <path d="M14 20 L16 14 L18 20 L24 22 L18 24 L16 30 L14 24 L8 22 Z" fill="#F59E0B"/>
        <path d="M80 14 L81.5 10 L83 14 L87 15.5 L83 17 L81.5 21 L80 17 L76 15.5 Z" fill="#F59E0B"/>
        <path d="M80 34 C80 31.5 83.5 31.5 83.5 34 C83.5 36.5 80 38.5 80 38.5 C80 38.5 76.5 36.5 76.5 34 C76.5 31.5 80 31.5 80 34 Z" fill="#F43F5E"/>
      `
      : safeMood === 'hint'
        ? `
          <circle cx="81" cy="20" r="7" fill="#FEF08A" stroke="#D97706" stroke-width="1.8"/>
          <path d="M81 15.5 L81 21.5 M81 24 L81 24.5" stroke="#B45309" stroke-width="2" stroke-linecap="round"/>
        `
        : '';

  return `
<svg class="companion-svg companion-svg-cat mood-${safeMood}" viewBox="0 0 96 96" fill="none" role="img" aria-label="ぽっちゃりねこ">
  ${accentDecor}
  <!-- Curled fluffy chubby cat tail (dark outer outline first, apricot fill on top) -->
  <path class="companion-tail" d="M76 70 C89 68, 92 52, 83 48 C77 45, 75 53, 80 57" stroke="#4A342E" stroke-width="12" stroke-linecap="round" fill="none"/>
  <path class="companion-tail" d="M76 70 C89 68, 92 52, 83 48 C77 45, 75 53, 80 57" stroke="#E5A268" stroke-width="7.6" stroke-linecap="round" fill="none"/>
  <!-- Plump mochi body -->
  <ellipse cx="48" cy="61" rx="33" ry="24.5" fill="#FBE2C4" stroke="#4A342E" stroke-width="2.4"/>
  <!-- Soft cream chubby belly -->
  <ellipse cx="48" cy="66" rx="22" ry="16" fill="#FFF9F0"/>
  <!-- Ears -->
  <path d="M24 31 L20 14 L36 22 Z" fill="#FBE2C4" stroke="#4A342E" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M25 27 L23.2 18.5 L32 23 Z" fill="#F9A8B8"/>
  <path d="M72 31 L76 14 L60 22 Z" fill="#FBE2C4" stroke="#4A342E" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M71 27 L72.8 18.5 L64 23 Z" fill="#F9A8B8"/>
  <!-- Wide chubby round head -->
  <ellipse cx="48" cy="40" rx="28" ry="22" fill="#FBE2C4" stroke="#4A342E" stroke-width="2.4"/>
  <!-- Tabby forehead stripes -->
  <path d="M48 19 L48 26" stroke="#D98A4E" stroke-width="3.2" stroke-linecap="round"/>
  <path d="M41.5 20.5 L42.5 26" stroke="#D98A4E" stroke-width="2.8" stroke-linecap="round"/>
  <path d="M54.5 20.5 L53.5 26" stroke="#D98A4E" stroke-width="2.8" stroke-linecap="round"/>
  <!-- Cute side tabby marks -->
  <path d="M22 39 L27 40 M22 44 L27 44" stroke="#D98A4E" stroke-width="2.2" stroke-linecap="round"/>
  <path d="M74 39 L69 40 M74 44 L69 44" stroke="#D98A4E" stroke-width="2.2" stroke-linecap="round"/>
  <!-- Rosy chubby cheeks -->
  <ellipse cx="29" cy="46.5" rx="5.2" ry="3.2" fill="#FDA4AF" opacity="0.72"/>
  <ellipse cx="67" cy="46.5" rx="5.2" ry="3.2" fill="#FDA4AF" opacity="0.72"/>
  <!-- Tiny pink nose -->
  <ellipse cx="48" cy="44" rx="2.4" ry="1.7" fill="#EC7A8C"/>
  <!-- Eyes & mouth -->
  ${eyesMarkup}
  ${mouthMarkup}
  <!-- Delicate whiskers -->
  <path d="M16 43 L25 44 M17 48 L25 47.5" stroke="#4A342E" stroke-width="1.5" stroke-linecap="round"/>
  <path d="M80 43 L71 44 M79 48 L71 47.5" stroke="#4A342E" stroke-width="1.5" stroke-linecap="round"/>
  <!-- Stubby little paws -->
  ${pawsMarkup}
</svg>`;
}

/**
 * Adorable Plump Red & White Corgi (ぷっくり愛らしいあかしろコーギー) —
 * soft honey-cinnamon red coat paired with fluffy snowy-white blaze, puffy mochi cheeks,
 * scalloped chest ruff, sparkling kawaii eyes, rosy blush & stubby white mittens.
 */
export function renderRedWhiteCorgiSvg(mood = 'study') {
  const safeMood = ['study', 'hint', 'encourage', 'celebrate'].includes(mood) ? mood : 'study';

  const eyesMarkup =
    safeMood === 'celebrate'
      ? `
        <path d="M31.5 41.2 Q35.5 35.6 39.5 41.2" stroke="#3B2318" stroke-width="2.9" stroke-linecap="round" fill="none"/>
        <path d="M56.5 41.2 Q60.5 35.6 64.5 41.2" stroke="#3B2318" stroke-width="2.9" stroke-linecap="round" fill="none"/>
      `
      : safeMood === 'encourage'
        ? `
          <path d="M31.5 40.5 Q35.5 37.2 39.5 40.5" stroke="#3B2318" stroke-width="2.7" stroke-linecap="round" fill="none"/>
          <path d="M56.5 40.5 Q60.5 37.2 64.5 40.5" stroke="#3B2318" stroke-width="2.7" stroke-linecap="round" fill="none"/>
        `
        : `
          <circle cx="35.5" cy="40.5" r="4.2" fill="#2E1A11"/>
          <circle cx="34" cy="39" r="1.5" fill="#FFFFFF"/>
          <circle cx="36.8" cy="41.9" r="0.75" fill="#FFFFFF"/>
          <circle cx="60.5" cy="40.5" r="4.2" fill="#2E1A11"/>
          <circle cx="59" cy="39" r="1.5" fill="#FFFFFF"/>
          <circle cx="61.8" cy="41.9" r="0.75" fill="#FFFFFF"/>
        `;

  const mouthMarkup =
    safeMood === 'celebrate'
      ? `
        <path d="M42.5 48.2 Q45.2 51.6 48 48.8 Q50.8 51.6 53.5 48.2" stroke="#3B2318" stroke-width="2.1" stroke-linecap="round" fill="none"/>
        <path d="M44.8 49.8 C44.8 56.2, 51.2 56.2, 51.2 49.8 Z" fill="#FF8FA3" stroke="#3B2318" stroke-width="1.25"/>
      `
      : safeMood === 'encourage'
        ? `
          <path d="M43 48.4 Q45.5 51.2 48 48.9 Q50.5 51.2 53 48.4" stroke="#3B2318" stroke-width="2.05" stroke-linecap="round" fill="none"/>
        `
        : `
          <path d="M42.8 48.2 Q45.4 51.4 48 48.8 Q50.6 51.4 53.2 48.2" stroke="#3B2318" stroke-width="2.05" stroke-linecap="round" fill="none"/>
          <path d="M45.8 49.9 Q48 53.6 50.2 49.9 Z" fill="#FF9EB5" stroke="#3B2318" stroke-width="1"/>
        `;

  const pawsMarkup =
    safeMood === 'celebrate'
      ? `
        <ellipse cx="25.5" cy="60.5" rx="7.6" ry="5.6" transform="rotate(-24 25.5 60.5)" fill="#FFFFFF" stroke="#5A331F" stroke-width="2.2"/>
        <ellipse cx="70.5" cy="60.5" rx="7.6" ry="5.6" transform="rotate(24 70.5 60.5)" fill="#FFFFFF" stroke="#5A331F" stroke-width="2.2"/>
      `
      : safeMood === 'encourage'
        ? `
          <ellipse cx="35.5" cy="78.5" rx="7.6" ry="5.2" fill="#FFFFFF" stroke="#5A331F" stroke-width="2.2"/>
          <ellipse cx="70.5" cy="61" rx="7.6" ry="5.6" transform="rotate(22 70.5 61)" fill="#FFFFFF" stroke="#5A331F" stroke-width="2.2"/>
        `
        : `
          <ellipse cx="35.5" cy="78.5" rx="7.6" ry="5.2" fill="#FFFFFF" stroke="#5A331F" stroke-width="2.2"/>
          <ellipse cx="60.5" cy="78.5" rx="7.6" ry="5.2" fill="#FFFFFF" stroke="#5A331F" stroke-width="2.2"/>
        `;

  const accentDecor =
    safeMood === 'celebrate'
      ? `
        <path d="M12 20 L14 14 L16 20 L22 22 L16 24 L14 30 L12 24 L6 22 Z" fill="#F59E0B"/>
        <path d="M82 15 L83.5 10.5 L85 15 L89.5 16.5 L85 18 L83.5 22.5 L82 18 L77.5 16.5 Z" fill="#F59E0B"/>
        <path d="M82 32 C82 29.8 85.4 29.8 85.4 32 C85.4 34.4 82 36.2 82 36.2 C82 36.2 78.6 34.4 78.6 32 C78.6 29.8 82 29.8 82 32 Z" fill="#FB7185"/>
      `
      : safeMood === 'hint'
        ? `
          <circle cx="82" cy="19" r="6.8" fill="#FEF08A" stroke="#D97706" stroke-width="1.7"/>
          <path d="M82 14.8 L82 20.4 M82 22.8 L82 23.3" stroke="#B45309" stroke-width="2" stroke-linecap="round"/>
        `
        : '';

  return `
<svg class="companion-svg companion-svg-corgi mood-${safeMood}" viewBox="0 0 96 96" fill="none" role="img" aria-label="あかしろコーギー">
  ${accentDecor}
  <!-- Bouncy fluffy pom-pom corgi tail (honey-red with snowy white tip) -->
  <ellipse class="companion-tail" cx="79.5" cy="64" rx="8.2" ry="6.2" transform="rotate(-20 79.5 64)" fill="#EB8B3E" stroke="#5A331F" stroke-width="2.2"/>
  <circle class="companion-tail" cx="84.5" cy="61.5" r="3.8" fill="#FFFFFF"/>
  <!-- Plump honey-red loaf body -->
  <ellipse cx="48" cy="63.5" rx="31" ry="22.5" fill="#EB8B3E" stroke="#5A331F" stroke-width="2.3"/>
  <!-- Fluffy scalloped snowy-white chest ruff & belly -->
  <path d="M27.5 56 C32 49.5, 40 50, 48 51.5 C56 50, 64 49.5, 68.5 56 C71 64.5, 65.5 82, 48 84 C30.5 82, 25 64.5, 27.5 56 Z" fill="#FFFFFF"/>
  <!-- Cozy red neck scarf accent for extra kawaii charm -->
  <path d="M31 55.5 Q48 63 65 55.5" stroke="#FB7185" stroke-width="3.6" stroke-linecap="round" opacity="0.9"/>
  <circle cx="48" cy="59.8" r="2.7" fill="#FDE047" stroke="#B45309" stroke-width="1.1"/>
  <!-- Plump rounded upright corgi ears (soft caramel outer + strawberry-peach inner) -->
  <path d="M23 35.5 C14.5 21, 16.5 8.5, 26 9 C33.5 9.4, 38 19, 39 27.5 Z" fill="#EB8B3E" stroke="#5A331F" stroke-width="2.3" stroke-linejoin="round"/>
  <path d="M24.8 31.5 C19.5 21.5, 21 14, 26.2 14.3 C30.4 14.6, 33.8 20.8, 34.8 26.2 Z" fill="#FFC6CE"/>
  <path d="M73 35.5 C81.5 21, 79.5 8.5, 70 9 C62.5 9.4, 58 19, 57 27.5 Z" fill="#EB8B3E" stroke="#5A331F" stroke-width="2.3" stroke-linejoin="round"/>
  <path d="M71.2 31.5 C76.5 21.5, 75 14, 69.8 14.3 C65.6 14.6, 62.2 20.8, 61.2 26.2 Z" fill="#FFC6CE"/>
  <!-- Wide squishable mochi-cheek corgi head -->
  <path d="M19.5 42.5 C19.5 29.5, 31 20.5, 48 20.5 C65 20.5, 76.5 29.5, 76.5 42.5 C76.5 54.5, 65.5 61.5, 48 61.5 C30.5 61.5, 19.5 54.5, 19.5 42.5 Z" fill="#EB8B3E" stroke="#5A331F" stroke-width="2.3"/>
  <!-- Iconic snowy-white forehead blaze flowing into puffy white cheek muffs & chin -->
  <path d="M43.8 21.2 C45.8 20.7, 50.2 20.7, 52.2 21.2 L53.8 38.8 C63.5 39.8, 70 46, 66.5 53.8 C63.2 60, 56 61.2, 48 61.2 C40 61.2, 32.8 60, 29.5 53.8 C26 46, 32.5 39.8, 42.2 38.8 Z" fill="#FFFFFF"/>
  <!-- Sweet soft cream eyebrow beans -->
  <ellipse cx="35.5" cy="33.2" rx="3.1" ry="1.9" transform="rotate(-8 35.5 33.2)" fill="#FFF3E0" opacity="0.92"/>
  <ellipse cx="60.5" cy="33.2" rx="3.1" ry="1.9" transform="rotate(8 60.5 33.2)" fill="#FFF3E0" opacity="0.92"/>
  <!-- Rosy strawberry cheeks -->
  <ellipse cx="29.5" cy="47.2" rx="5.2" ry="3.1" fill="#FF9EB5" opacity="0.72"/>
  <ellipse cx="66.5" cy="47.2" rx="5.2" ry="3.1" fill="#FF9EB5" opacity="0.72"/>
  <!-- Cute glossy button nose -->
  <ellipse cx="48" cy="44.8" rx="3.6" ry="2.55" fill="#3B2318"/>
  <ellipse cx="46.8" cy="43.9" rx="1.15" ry="0.65" fill="#FFFFFF" opacity="0.82"/>
  <!-- Sparkling kawaii eyes & happy smile -->
  ${eyesMarkup}
  ${mouthMarkup}
  <!-- Stubby snowy-white mittens -->
  ${pawsMarkup}
</svg>`;
}

export function renderCompanionMascotSvg(mode, mood = 'study') {
  if (mode === 'cat') return renderChubbyCatSvg(mood);
  if (mode === 'corgi') return renderRedWhiteCorgiSvg(mood);
  return '';
}
