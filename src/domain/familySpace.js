/**
 * Single-responsibility isomorphic domain module: Multi-Family Space Routing,
 * Cryptographic ID/Key Generation, URL Parsing, and Constant-Time Key Verification.
 *
 * Runs identically in Node.js, Cloudflare Workers, and Browser ES Modules with zero dependencies.
 */

export const FAMILY_ID_RE = /^[a-z0-9]{10,32}$/;
export const PARENT_KEY_RE = /^[A-Za-z0-9_-]{16,48}$/;

const FAMILY_ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // 31 unambiguous lowercase/digit chars
const PARENT_KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_';

export const CUTE_FAMILY_PREFIXES = Object.freeze([
  'ぽかぽか',
  'ふわふわ',
  'にこにこ',
  'きらきら',
  'もこもこ',
  'ころころ',
  'るんるん',
  'すやすや',
  'ぴょんぴょん',
  'わくわく',
  'ほっこり',
  'そよそよ',
  'ぷかぷか',
  'とことこ',
  'のびのび',
  'うきうき',
  'さらさら',
  'ぴかぴか',
  'ふんわり',
  'ほんわか',
  'ゆるゆる',
  'ぱちぱち',
  'てくてく',
  'ぐんぐん',
]);

export const CUTE_FAMILY_ANIMALS = Object.freeze([
  'うさぎ',
  'こぐま',
  'りす',
  'ひよこ',
  'ひつじ',
  'ぱんだ',
  'こいぬ',
  'こねこ',
  'きつね',
  'たぬき',
  'あひる',
  'こあら',
  'ぺんぎん',
  'いるか',
  'かめ',
  'ふくろう',
  'きりん',
  'ぞう',
  'らっこ',
  'あるぱか',
  'はりねずみ',
  'ももんが',
  'しか',
  'あざらし',
]);

function randomIndex(maxExclusive) {
  const limit = Math.floor(256 / maxExclusive) * maxExclusive;
  const buf = new Uint8Array(4);
  while (true) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length; i += 1) {
      if (buf[i] < limit) return buf[i] % maxExclusive;
    }
  }
}

/**
 * Auto-generates an anonymous, cute all-hiragana family nickname (e.g. `ぽかぽか・うさぎ`)
 * using Web Crypto so zero personal names (PII) are ever entered or stored.
 */
export function generateCuteFamilyNickname() {
  const prefix = CUTE_FAMILY_PREFIXES[randomIndex(CUTE_FAMILY_PREFIXES.length)];
  const animal = CUTE_FAMILY_ANIMALS[randomIndex(CUTE_FAMILY_ANIMALS.length)];
  return `${prefix}・${animal}`;
}

export function isValidFamilyId(raw) {
  return typeof raw === 'string' && FAMILY_ID_RE.test(raw);
}

export function isValidParentKey(raw) {
  return typeof raw === 'string' && PARENT_KEY_RE.test(raw);
}

function randomFromAlphabet(alphabet, length) {
  const bytes = new Uint8Array(length * 2);
  crypto.getRandomValues(bytes);
  let out = '';
  const limit = Math.floor(256 / alphabet.length) * alphabet.length;
  for (let i = 0; i < bytes.length && out.length < length; i += 1) {
    if (bytes[i] < limit) {
      out += alphabet[bytes[i] % alphabet.length];
    }
  }
  while (out.length < length) {
    const extra = new Uint8Array(1);
    crypto.getRandomValues(extra);
    if (extra[0] < limit) out += alphabet[extra[0] % alphabet.length];
  }
  return out;
}

/**
 * Generates an unguessable 16-char lowercase alphanumeric family ID (~80 bits entropy).
 */
export function generateFamilyId() {
  return randomFromAlphabet(FAMILY_ID_ALPHABET, 16);
}

/**
 * Generates an unguessable 24-char URL-safe parent access key (~140 bits entropy).
 */
export function generateParentKey() {
  return randomFromAlphabet(PARENT_KEY_ALPHABET, 24);
}

/**
 * SHA-256 hex digest using standard Web Crypto API (works in Node 20+, Workers, & Browsers).
 */
export async function sha256Hex(value) {
  const data = new TextEncoder().encode(String(value ?? ''));
  const digest = await crypto.subtle.digest('SHA-256', data);
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i += 1) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Constant-time string comparison for fixed-length hex hashes.
 */
export function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length || a.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function sanitizeFamilyName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 30);
}

/**
 * Parses `/f/<familyId>/<role>` or `?family=<familyId>&k=<parentKey>` from pathname + search.
 */
export function parseFamilyRoute(pathname = '/', search = '') {
  const params = new URLSearchParams(search || '');
  const pathMatch = String(pathname || '').match(/^\/f\/([a-z0-9]{10,32})(?:\/(kid|wardrobe|parent|design-review))?\/?$/);
  const rawFamilyId = pathMatch ? pathMatch[1] : params.get('family') || '';
  const familyId = isValidFamilyId(rawFamilyId) ? rawFamilyId : null;
  const role = pathMatch ? pathMatch[2] || 'kid' : null;
  const rawKey = params.get('k') || '';
  const parentKey = isValidParentKey(rawKey) ? rawKey : null;
  return { familyId, role, parentKey };
}

/**
 * Parses any user-pasted or QR-scanned string (full URL, relative path, or bare family ID)
 * into a structured `{ valid, familyId, role, parentKey }`.
 */
export function parseFamilyInput(rawInput) {
  const text = String(rawInput ?? '').trim();
  if (!text) return { valid: false, familyId: null, role: null, parentKey: null };

  // Bare family ID
  const lower = text.toLowerCase();
  if (isValidFamilyId(lower)) {
    return { valid: true, familyId: lower, role: 'kid', parentKey: null };
  }

  // Full URL or path
  try {
    const parsed = text.startsWith('http://') || text.startsWith('https://')
      ? new URL(text)
      : new URL(text.startsWith('/') ? text : `/${text}`, 'https://example.invalid');
    const route = parseFamilyRoute(parsed.pathname, parsed.search);
    if (route.familyId) {
      return {
        valid: true,
        familyId: route.familyId,
        role: route.role || (parsed.pathname.includes('parent') ? 'parent' : 'kid'),
        parentKey: route.parentKey,
      };
    }
  } catch {
    // ignore malformed URL
  }
  return { valid: false, familyId: null, role: null, parentKey: null };
}

export function buildFamilyApiBase(familyId) {
  return isValidFamilyId(familyId) ? `/api/f/${familyId}` : '/api';
}

export function buildFamilyUrls(origin, familyId, parentKey = null) {
  const safeOrigin = String(origin || '').replace(/\/+$/, '');
  const kidPath = `/f/${familyId}/kid`;
  const wardrobePath = `/f/${familyId}/wardrobe`;
  const parentPath = `/f/${familyId}/parent${parentKey ? `?k=${encodeURIComponent(parentKey)}` : ''}`;
  const designReviewPath = `/f/${familyId}/design-review${parentKey ? `?k=${encodeURIComponent(parentKey)}` : ''}`;
  return {
    kidPath,
    wardrobePath,
    parentPath,
    designReviewPath,
    kidUrl: `${safeOrigin}${kidPath}`,
    wardrobeUrl: `${safeOrigin}${wardrobePath}`,
    parentUrl: `${safeOrigin}${parentPath}`,
    designReviewUrl: `${safeOrigin}${designReviewPath}`,
  };
}
