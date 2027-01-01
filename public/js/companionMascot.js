/**
 * Single-responsibility visual module: Theatrical Storybook Anime Companion Avatars & Hanamaru Stamps.
 *
 * Uses Candidate B (Theatrical Storybook Anime) transparent PNG sprites under `/assets/mascots/`:
 *  - Chubby Cute Cat (`cat` / もこ): warm cream-apricot tabby with teal-mint ribbon bow & expressive brown eyes
 *  - Red & White Corgi (`corgi` / こむぎ): red-orange & snowy-white coat with red knitted scarf & golden bell
 *  - Companion Hanamaru Stamps (`cat_paw`, `corgi_paw`, `hanamaru`) rendered as crisp inline SVGs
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

const VALID_SPRITE_MOODS = Object.freeze({
  study: 'study',
  hint: 'hint',
  encourage: 'encourage',
  celebrate: 'celebrate',
  cheer: 'hero',
  hero: 'hero',
});

function resolveMascotMood(mood) {
  if (typeof mood === 'string' && Object.hasOwn(VALID_SPRITE_MOODS, mood)) {
    return {
      classMood: mood === 'cheer' || mood === 'hero' ? 'celebrate' : mood,
      spriteKey: VALID_SPRITE_MOODS[mood],
    };
  }
  return { classMood: 'study', spriteKey: 'study' };
}

const COSTUME_SPRITE_SUBDIRS = Object.freeze({
  'new-year': 'new-year',
});

function resolveMascotAssetBase(costumeId) {
  if (typeof costumeId === 'string' && Object.hasOwn(COSTUME_SPRITE_SUBDIRS, costumeId)) {
    return `/assets/mascots/${COSTUME_SPRITE_SUBDIRS[costumeId]}`;
  }
  return '/assets/mascots';
}

export function renderCompanionMiniIconSvg(mode, costumeId = 'default') {
  const base = resolveMascotAssetBase(costumeId);
  if (mode === 'corgi') {
    return `<img class="companion-mini-icon companion-mini-icon-corgi" src="${base}/komugi-mini.png" width="22" height="22" alt="" decoding="async" draggable="false" aria-hidden="true" />`;
  }
  if (mode === 'cat') {
    return `<img class="companion-mini-icon companion-mini-icon-cat" src="${base}/moko-mini.png" width="22" height="22" alt="" decoding="async" draggable="false" aria-hidden="true" />`;
  }
  return '';
}

export function renderCompanionStampSvg(stampKind = 'hanamaru') {
  if (stampKind === 'cat_paw') return CAT_PAW_HANAMARU_SVG;
  if (stampKind === 'corgi_paw') return CORGI_PAW_HANAMARU_SVG;
  return CLASSIC_HANAMARU_SVG;
}

/**
 * Chibi SD Anime Chubby Cute Cat (ぽっちゃりねこ「もこ」)
 */
export function renderChubbyCatSvg(mood = 'study', costumeId = 'default') {
  const { classMood, spriteKey } = resolveMascotMood(mood);
  const base = resolveMascotAssetBase(costumeId);
  return `<img class="companion-svg companion-svg-cat mood-${classMood}" src="${base}/moko-${spriteKey}.png" width="96" height="96" alt="ぽっちゃりねこ" aria-label="ぽっちゃりねこ" decoding="async" draggable="false" />`;
}

/**
 * Chibi SD Anime Red & White Corgi (あかしろコーギー「こむぎ」)
 */
export function renderRedWhiteCorgiSvg(mood = 'study', costumeId = 'default') {
  const { classMood, spriteKey } = resolveMascotMood(mood);
  const base = resolveMascotAssetBase(costumeId);
  return `<img class="companion-svg companion-svg-corgi mood-${classMood}" src="${base}/komugi-${spriteKey}.png" width="96" height="96" alt="あかしろコーギー" aria-label="あかしろコーギー" decoding="async" draggable="false" />`;
}

export function renderCompanionMascotSvg(mode, mood = 'study', costumeId = 'default') {
  if (mode === 'cat') return renderChubbyCatSvg(mood, costumeId);
  if (mode === 'corgi') return renderRedWhiteCorgiSvg(mood, costumeId);
  return '';
}
