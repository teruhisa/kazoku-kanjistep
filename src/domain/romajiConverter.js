/**
 * Single-responsibility domain module: Pure Romaji-to-Hiragana Converter.
 *
 * Zero external dependencies, browser-safe ESM.
 * Supports Hepburn, Kunrei-shiki, Nihon-shiki, and common Japanese IME spellings:
 *  - Basic gojūon, dakuten/handakuten, and yōon (kya/sha/sya/cha/tya/ja/zya/jya/...)
 *  - Extended kana (fa/fi/fe/fo, tsa/tsi/tse/tso, va/vi/vu/ve/vo, small kana x/l)
 *  - Sokuon (double consonants kk/ss/tt/pp/..., plus Hepburn tch → っch)
 *  - Syllabic n (n', nn, n before consonant/end-of-string, and Hepburn m before b/p/m)
 *  - Preserves Hiragana, converts Katakana to Hiragana, strips whitespace, lowercases ASCII.
 */

const VOWELS = new Set(['a', 'i', 'u', 'e', 'o']);

const SOKUON_CONSONANTS = new Set([
  'b', 'c', 'd', 'f', 'g', 'h', 'j', 'k', 'p', 'q', 'r', 's', 't', 'v', 'w', 'z',
]);

const ROMAJI_TABLE = Object.freeze({
  // 4-letter small tsu
  ltsu: 'っ',
  xtsu: 'っ',

  // 3-letter Hepburn / Kunrei / Nihon-shiki / Yōon / Extended kana
  shi: 'し',
  chi: 'ち',
  tsu: 'つ',

  sha: 'しゃ', shu: 'しゅ', she: 'しぇ', sho: 'しょ',
  sya: 'しゃ', syi: 'しぃ', syu: 'しゅ', sye: 'しぇ', syo: 'しょ',

  cha: 'ちゃ', chu: 'ちゅ', che: 'ちぇ', cho: 'ちょ',
  tya: 'ちゃ', tyi: 'ちぃ', tyu: 'ちゅ', tye: 'ちぇ', tyo: 'ちょ',
  cya: 'ちゃ', cyi: 'ちぃ', cyu: 'ちゅ', cye: 'ちぇ', cyo: 'ちょ',

  jya: 'じゃ', jyi: 'じぃ', jyu: 'じゅ', jye: 'じぇ', jyo: 'じょ',
  zya: 'じゃ', zyi: 'じぃ', zyu: 'じゅ', zye: 'じぇ', zyo: 'じょ',

  kya: 'きゃ', kyi: 'きぃ', kyu: 'きゅ', kye: 'きぇ', kyo: 'きょ',
  gya: 'ぎゃ', gyi: 'ぎぃ', gyu: 'ぎゅ', gye: 'ぎぇ', gyo: 'ぎょ',
  nya: 'にゃ', nyi: 'にぃ', nyu: 'にゅ', nye: 'にぇ', nyo: 'にょ',
  hya: 'ひゃ', hyi: 'ひぃ', hyu: 'ひゅ', hye: 'ひぇ', hyo: 'ひょ',
  bya: 'びゃ', byi: 'びぃ', byu: 'びゅ', bye: 'びぇ', byo: 'びょ',
  pya: 'ぴゃ', pyi: 'ぴぃ', pyu: 'ぴゅ', pye: 'ぴぇ', pyo: 'ぴょ',
  mya: 'みゃ', myi: 'みぃ', myu: 'みゅ', mye: 'みぇ', myo: 'みょ',
  rya: 'りゃ', ryi: 'りぃ', ryu: 'りゅ', rye: 'りぇ', ryo: 'りょ',

  dya: 'ぢゃ', dyi: 'ぢぃ', dyu: 'ぢゅ', dye: 'ぢぇ', dyo: 'ぢょ',
  dha: 'でゃ', dhi: 'でぃ', dhu: 'でゅ', dhe: 'でぇ', dho: 'でょ',
  dzu: 'づ',
  dji: 'ぢ',

  tsa: 'つぁ', tsi: 'つぃ', tse: 'つぇ', tso: 'つぉ',
  tha: 'てゃ', thi: 'てぃ', thu: 'てゅ', the: 'てぇ', tho: 'てょ',
  twu: 'とぅ',

  fya: 'ふゃ', fyu: 'ふゅ', fyo: 'ふょ',
  wha: 'うぁ', whi: 'うぃ', whu: 'う', whe: 'うぇ', who: 'うぉ',

  lya: 'ゃ', lyu: 'ゅ', lyo: 'ょ', ltu: 'っ', lwa: 'ゎ', lka: 'ゕ', lke: 'ゖ',
  xya: 'ゃ', xyu: 'ゅ', xyo: 'ょ', xtu: 'っ', xwa: 'ゎ', xka: 'ゕ', xke: 'ゖ',

  // 2-letter gojūon, dakuten, handakuten, and extended kana
  ka: 'か', ki: 'き', ku: 'く', ke: 'け', ko: 'こ',
  sa: 'さ', si: 'し', su: 'す', se: 'せ', so: 'そ',
  ta: 'た', ti: 'ち', tu: 'つ', te: 'て', to: 'と',
  na: 'な', ni: 'に', nu: 'ぬ', ne: 'ね', no: 'の',
  ha: 'は', hi: 'ひ', hu: 'ふ', he: 'へ', ho: 'ほ',
  fu: 'ふ', fa: 'ふぁ', fi: 'ふぃ', fe: 'ふぇ', fo: 'ふぉ',
  ma: 'ま', mi: 'み', mu: 'む', me: 'め', mo: 'も',
  ya: 'や', yu: 'ゆ', yo: 'よ',
  ra: 'ら', ri: 'り', ru: 'る', re: 'れ', ro: 'ろ',
  wa: 'わ', wi: 'ゐ', we: 'ゑ', wo: 'を',

  ga: 'が', gi: 'ぎ', gu: 'ぐ', ge: 'げ', go: 'ご',
  za: 'ざ', zi: 'じ', zu: 'ず', ze: 'ぜ', zo: 'ぞ',
  ja: 'じゃ', ji: 'じ', ju: 'じゅ', je: 'じぇ', jo: 'じょ',
  da: 'だ', di: 'ぢ', du: 'づ', de: 'で', do: 'ど',
  ba: 'ば', bi: 'び', bu: 'ぶ', be: 'べ', bo: 'ぼ',
  pa: 'ぱ', pi: 'ぴ', pu: 'ぷ', pe: 'ぺ', po: 'ぽ',

  va: 'ゔぁ', vi: 'ゔぃ', vu: 'ゔ', ve: 'ゔぇ', vo: 'ゔぉ',
  la: 'ぁ', li: 'ぃ', lu: 'ぅ', le: 'ぇ', lo: 'ぉ',
  xa: 'ぁ', xi: 'ぃ', xu: 'ぅ', xe: 'ぇ', xo: 'ぉ',

  // 1-letter vowels
  a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お',
});

const ASCII_OR_FULLWIDTH_LETTER_RE = /[A-Za-z\uff21-\uff3a\uff41-\uff5a]/;

function prenormalizeInput(input) {
  return input
    .replace(/[\uff21-\uff3a\uff41-\uff5a]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\u2019\uff07]/g, "'")
    .replace(/\s+/g, '')
    .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .toLowerCase();
}

export function containsRomaji(input) {
  return typeof input === 'string' && ASCII_OR_FULLWIDTH_LETTER_RE.test(input);
}

/**
 * Converts Romaji (and/or Katakana) into normalized Hiragana.
 * Existing Hiragana is preserved untouched; spaces are stripped and ASCII is lowercased.
 */
export function romajiToHiragana(input) {
  if (typeof input !== 'string' || input.length === 0) return '';

  const s = prenormalizeInput(input);
  let out = '';
  let i = 0;

  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];

    // 1. Syllabic n: n', nn, and n before consonant / non-vowel / end-of-string
    if (ch === 'n') {
      if (next === "'") {
        out += 'ん';
        i += 2;
        continue;
      }
      if (next === 'n') {
        const after = s[i + 2];
        if (after === "'") {
          out += 'ん';
          i += 3;
          continue;
        }
        // Keep the second 'n' for na/ni/nu/ne/no/ny* (e.g. minna -> みんな, konnichiwa -> こんにちは)
        if (after && (VOWELS.has(after) || after === 'y')) {
          out += 'ん';
          i += 1;
          continue;
        }
        // Otherwise consume both 'n's as single ん (e.g. nn -> ん, sennsei -> せんせい, minnna -> みんな)
        out += 'ん';
        i += 2;
        continue;
      }
      if (!next || (!VOWELS.has(next) && next !== 'y')) {
        out += 'ん';
        i += 1;
        continue;
      }
    }

    // 2. Traditional Hepburn labial m before b / p / m (e.g. shimbun -> しんぶん, kempou -> けんぽう, samma -> さんま)
    if (ch === 'm' && (next === 'b' || next === 'p' || next === 'm')) {
      out += 'ん';
      i += 1;
      continue;
    }

    // 3. Sokuon (geminate consonant -> っ), including Hepburn tch -> っch
    if (ch === 't' && next === 'c' && s[i + 2] === 'h') {
      out += 'っ';
      i += 1;
      continue;
    }
    if (SOKUON_CONSONANTS.has(ch) && next === ch) {
      out += 'っ';
      i += 1;
      continue;
    }

    // 4. Longest-match Romaji table lookup (4 -> 3 -> 2 -> 1)
    let matched = false;
    for (let len = 4; len >= 1; len -= 1) {
      if (i + len <= s.length) {
        const kana = ROMAJI_TABLE[s.slice(i, i + len)];
        if (kana) {
          out += kana;
          i += len;
          matched = true;
          break;
        }
      }
    }

    if (!matched) {
      out += ch;
      i += 1;
    }
  }

  return out;
}
