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
  <path d="M32 5 C37 11, 45 9, 48 16 C55 18, 53 26, 59 32 C53 38, 55 46, 48 48 C45 55, 37 53, 32 59 C27 53, 19 55, 16 48 C9 46, 11 38, 5 32 C11 26, 9 18, 16 16 C19 9, 27 11, 32 5 Z" stroke="#C95B1C" stroke-width="2.5" fill="#FFF5E9"/>
  <path d="M19 25 L24 14 L30 23 Z" fill="#D96B27" stroke="#6B3410" stroke-width="1.6" stroke-linejoin="round"/>
  <path d="M45 25 L40 14 L34 23 Z" fill="#D96B27" stroke="#6B3410" stroke-width="1.6" stroke-linejoin="round"/>
  <ellipse cx="32" cy="35" rx="14" ry="11.5" fill="#D96B27" stroke="#6B3410" stroke-width="1.6"/>
  <path d="M29.5 23.5 L34.5 23.5 L36 33 C40 34, 41 39, 38 43 C35 46, 29 46, 26 43 C23 39, 24 34, 28 33 Z" fill="#FFFFFF"/>
  <circle cx="26.5" cy="33" r="1.9" fill="#3B2318"/>
  <circle cx="37.5" cy="33" r="1.9" fill="#3B2318"/>
  <ellipse cx="32" cy="36.5" rx="2.3" ry="1.6" fill="#3B2318"/>
  <path d="M29.2 39.5 Q32 42.2 34.8 39.5" stroke="#3B2318" stroke-width="1.6" stroke-linecap="round" fill="none"/>
</svg>`;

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
<svg class="companion-svg companion-svg-cat mood-${safeMood}" viewBox="0 0 96 96" fill="none" role="img" aria-label="ぽっちゃりねこ (Chubby Cat)">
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
 * Red & White Corgi (あかしろコーギー) — rich red-fawn coat paired with iconic
 * snowy-white forehead blaze, white muzzle, fluffy white chest ruff & white mittens.
 */
export function renderRedWhiteCorgiSvg(mood = 'study') {
  const safeMood = ['study', 'hint', 'encourage', 'celebrate'].includes(mood) ? mood : 'study';

  const eyesMarkup =
    safeMood === 'celebrate'
      ? `
        <path d="M32.5 40.5 Q36 35.5 39.5 40.5" stroke="#3B2318" stroke-width="2.8" stroke-linecap="round" fill="none"/>
        <path d="M56.5 40.5 Q60 35.5 63.5 40.5" stroke="#3B2318" stroke-width="2.8" stroke-linecap="round" fill="none"/>
      `
      : safeMood === 'encourage'
        ? `
          <path d="M32.5 40 Q36 37 39.5 40" stroke="#3B2318" stroke-width="2.6" stroke-linecap="round" fill="none"/>
          <path d="M56.5 40 Q60 37 63.5 40" stroke="#3B2318" stroke-width="2.6" stroke-linecap="round" fill="none"/>
        `
        : `
          <circle cx="36" cy="40" r="3.5" fill="#2E1A11"/>
          <circle cx="34.8" cy="38.7" r="1.25" fill="#FFFFFF"/>
          <circle cx="60" cy="40" r="3.5" fill="#2E1A11"/>
          <circle cx="58.8" cy="38.7" r="1.25" fill="#FFFFFF"/>
        `;

  const mouthMarkup =
    safeMood === 'celebrate'
      ? `
        <path d="M43 48.5 Q45.5 51.5 48 49 Q50.5 51.5 53 48.5" stroke="#3B2318" stroke-width="2.1" stroke-linecap="round" fill="none"/>
        <path d="M45 50.2 C45 56, 51 56, 51 50.2 Z" fill="#F472B6" stroke="#3B2318" stroke-width="1.3"/>
      `
      : `
        <path d="M42.5 48.5 Q45.5 51.8 48 49 Q50.5 51.8 53.5 48.5" stroke="#3B2318" stroke-width="2.1" stroke-linecap="round" fill="none"/>
      `;

  const pawsMarkup =
    safeMood === 'celebrate'
      ? `
        <ellipse cx="26" cy="61" rx="7.5" ry="5.5" transform="rotate(-22 26 61)" fill="#FFFFFF" stroke="#4A2C1D" stroke-width="2.2"/>
        <ellipse cx="70" cy="61" rx="7.5" ry="5.5" transform="rotate(22 70 61)" fill="#FFFFFF" stroke="#4A2C1D" stroke-width="2.2"/>
      `
      : safeMood === 'encourage'
        ? `
          <ellipse cx="36" cy="78" rx="7.5" ry="5" fill="#FFFFFF" stroke="#4A2C1D" stroke-width="2.2"/>
          <ellipse cx="70" cy="61" rx="7.5" ry="5.5" transform="rotate(20 70 61)" fill="#FFFFFF" stroke="#4A2C1D" stroke-width="2.2"/>
        `
        : `
          <ellipse cx="36" cy="78" rx="7.5" ry="5" fill="#FFFFFF" stroke="#4A2C1D" stroke-width="2.2"/>
          <ellipse cx="60" cy="78" rx="7.5" ry="5" fill="#FFFFFF" stroke="#4A2C1D" stroke-width="2.2"/>
        `;

  const accentDecor =
    safeMood === 'celebrate'
      ? `
        <path d="M12 22 L14 16 L16 22 L22 24 L16 26 L14 32 L12 26 L6 24 Z" fill="#F59E0B"/>
        <path d="M82 18 L83.5 13 L85 18 L90 19.5 L85 21 L83.5 26 L82 21 L77 19.5 Z" fill="#F59E0B"/>
      `
      : safeMood === 'hint'
        ? `
          <path d="M82 18 L84 12 L86 18 L92 20 L86 22 L84 28 L82 22 L76 20 Z" fill="#F59E0B"/>
        `
        : '';

  return `
<svg class="companion-svg companion-svg-corgi mood-${safeMood}" viewBox="0 0 96 96" fill="none" role="img" aria-label="あかしろコーギー (Red and White Corgi)">
  ${accentDecor}
  <!-- Fluffy stubby corgi tail (red with snowy white tip) -->
  <ellipse class="companion-tail" cx="80" cy="64" rx="7.5" ry="5.5" transform="rotate(-18 80 64)" fill="#D96B27" stroke="#4A2C1D" stroke-width="2.2"/>
  <circle class="companion-tail" cx="84.5" cy="62" r="3.4" fill="#FFFFFF"/>
  <!-- Red-and-white loaf body -->
  <ellipse cx="48" cy="63" rx="30" ry="22" fill="#D96B27" stroke="#4A2C1D" stroke-width="2.4"/>
  <!-- Fluffy snowy-white chest ruff & belly -->
  <path d="M29 56 C33 50, 63 50, 67 56 C70 64, 65 81, 48 83 C31 81, 26 64, 29 56 Z" fill="#FFFFFF"/>
  <!-- Big upright rounded corgi ears (red outer + peach inner) -->
  <path d="M24 34 C16 20, 17 8, 25 8 C32 8, 37 18, 38 26 Z" fill="#D96B27" stroke="#4A2C1D" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M25 30 C20 20, 21 13, 25.5 13 C29.5 13, 33 19.5, 34 25 Z" fill="#FBC4AB"/>
  <path d="M72 34 C80 20, 79 8, 71 8 C64 8, 59 18, 58 26 Z" fill="#D96B27" stroke="#4A2C1D" stroke-width="2.4" stroke-linejoin="round"/>
  <path d="M71 30 C76 20, 75 13, 70.5 13 C66.5 13, 63 19.5, 62 25 Z" fill="#FBC4AB"/>
  <!-- Red-fawn corgi head -->
  <ellipse cx="48" cy="41" rx="26.5" ry="20.5" fill="#D96B27" stroke="#4A2C1D" stroke-width="2.4"/>
  <!-- Iconic white forehead blaze + white muzzle & chin -->
  <path d="M44 21 C46 20.5, 50 20.5, 52 21 L53.5 39 C61.5 40.5, 66 47, 63 54 C59.5 59.5, 54 61, 48 61 C42 61, 36.5 59.5, 33 54 C30 47, 34.5 40.5, 42.5 39 Z" fill="#FFFFFF"/>
  <!-- Cute eyebrow spots -->
  <ellipse cx="36" cy="33.5" rx="2.8" ry="1.8" fill="#FFF3E6" opacity="0.85"/>
  <ellipse cx="60" cy="33.5" rx="2.8" ry="1.8" fill="#FFF3E6" opacity="0.85"/>
  <!-- Rosy cheeks -->
  <ellipse cx="31" cy="47.5" rx="4.6" ry="2.8" fill="#FCA5A5" opacity="0.68"/>
  <ellipse cx="65" cy="47.5" rx="4.6" ry="2.8" fill="#FCA5A5" opacity="0.68"/>
  <!-- Glossy dark nose -->
  <ellipse cx="48" cy="44.5" rx="4" ry="2.8" fill="#3B2318"/>
  <ellipse cx="46.8" cy="43.6" rx="1.2" ry="0.7" fill="#FFFFFF" opacity="0.75"/>
  <!-- Eyes & smile -->
  ${eyesMarkup}
  ${mouthMarkup}
  <!-- Snowy white front mittens -->
  ${pawsMarkup}
</svg>`;
}

export function renderCompanionMascotSvg(mode, mood = 'study') {
  if (mode === 'cat') return renderChubbyCatSvg(mood);
  if (mode === 'corgi') return renderRedWhiteCorgiSvg(mood);
  return '';
}
