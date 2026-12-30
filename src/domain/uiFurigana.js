/**
 * Single-responsibility domain module: Grade-Aware UI Furigana & Adaptive Kanji Formatter.
 *
 * Ensures ALL kid-facing Japanese UI text obeys the exact MEXT 2020 grade progression:
 *  - Kanji above `learnerGrade` receive `<ruby>` furigana annotations.
 *  - As `learnerGrade` increases (Grades 2–6), unambiguous hiragana UI chrome words whose
 *    kanji have already been learned (`getMaxKanjiGradeInSpan(kanji) <= learnerGrade`)
 *    automatically upgrade from hiragana to Kanji — while NEVER mutating text inside
 *    Japanese quotes `「...」` (preserving hiragana reading answers & literal labels) and
 *    NEVER converting auxiliary verbs (`〜てみる`, `〜でみる`) or colliding substrings.
 */

import { clampElementaryGrade, getMaxKanjiGradeInSpan } from './curriculum.js';
import { tokenizeSentenceForGrade } from './furiganaTokenizer.js';

const ANNOTATED_PAIR_RE = /\{([^|{}]+)\|([^{}]+)\}/g;
const MASCOT_ENDING_RE = /(ワン[！!？?]*|にゃ〜[！!？?]*|にゃ[！!？?]*)$/u;
const QUOTED_SEGMENT_RE = /(「[^」]*」)/g;

/**
 * Unambiguous, boundary-safe hiragana -> Kanji UI upgrade rules (longest match first).
 * Each entry's minimum grade is verified via `getMaxKanjiGradeInSpan(kanji)` so unlearned
 * kanji can NEVER appear without furigana.
 */
const ADAPTIVE_KANJI_UPGRADES = Object.freeze([
  // Grade 5+
  ['いちじていし', '一時停止'],
  ['ふくしゅう', '復習'],
  ['せいかい', '正解'],
  ['さいかい', '再開'],
  ['かくにん', '確認'],
  // Grade 4+
  ['かきじゅん', '書き順'],
  ['れんぞく', '連続'],
  ['えいご', '英語'],
  ['きろく', '記録'],
  ['ひょうじ', '表示'],
  ['がめん', '画面'],
  // Grade 3+
  ['れんしゅう', '練習'],
  ['もんだい', '問題'],
  ['かんじ', '漢字'],
  ['ことば', '言葉'],
  ['ぜんぶみる', '全部見る'],
  ['ぜんぶ', '全部'],
  ['おわり', '終わり'],
  ['じどう', '自動'],
  ['すすむ', '進む'],
  ['つぎの', '次の'],
  ['つぎへ', '次へ'],
  ['つぎは', '次は'],
  // Grade 2+ (strictly context-scoped to avoid substring collisions like おとな/ほしい/てみる/おおきく)
  ['きょうの', '今日の'],
  ['きょうは', '今日は'],
  ['あした', '明日'],
  ['こたえを みる', '答えを見る'],
  ['こたえをみる', '答えを見る'],
  ['こたえ', '答え'],
  ['ごほうびを みる', 'ごほうびを見る'],
  ['カレンダーを みる', 'カレンダーを見る'],
  ['ぶんを きく', '文を聞く'],
  ['いまの', '今の'],
  ['いま ', '今 '],
  ['よみかたを みる', '読み方を見る'],
  ['よみかたをみる', '読み方を見る'],
  ['よみかた', '読み方'],
  ['よみと', '読みと'],
  ['よみを', '読みを'],
  ['かきを', '書きを'],
  ['かいめ', '回目'],
  ['もじ', '文字'],
].map(([kana, kanji]) => Object.freeze({
  kana,
  kanji,
  requiredGrade: getMaxKanjiGradeInSpan(kanji),
})));

function upgradePlainUnquotedChunk(chunk, safeGrade) {
  let out = chunk;
  for (const rule of ADAPTIVE_KANJI_UPGRADES) {
    if (safeGrade >= rule.requiredGrade && out.includes(rule.kana)) {
      out = out.split(rule.kana).join(rule.kanji);
    }
  }
  // Safe boundary rules: `まえの` only at start or after space/punctuation/emoji (never `なまえの`)
  if (safeGrade >= 2) {
    out = out.replace(/(^|[\s・（(🔁✨])まえの/gu, '$1前の');
    out = out.replace(/(\d+)\s*かい(?![め])/g, '$1回');
  }
  if (safeGrade >= 3) {
    out = out.replace(/(\d+)\s*もんめ/g, '$1問目').replace(/(\d+)\s*もん/g, '$1問');
  }
  return out;
}

/**
 * Upgrades learned hiragana UI words to Kanji for Grades 2–6 while leaving Grade 1
 * untouched in gentle hiragana and NEVER modifying text inside `「...」` quotes.
 */
export function upgradeLearnedKanjiForGrade(text, learnerGrade = 1) {
  if (typeof text !== 'string' || text.length === 0) return '';
  const safeGrade = clampElementaryGrade(learnerGrade);
  if (safeGrade <= 1) return text;

  const segments = text.split(QUOTED_SEGMENT_RE);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || (seg.startsWith('「') && seg.endsWith('」'))) continue;
    segments[i] = upgradePlainUnquotedChunk(seg, safeGrade);
  }
  return segments.join('');
}

/**
 * Strips `{漢字|ふりがな}` annotations down to clean plain Japanese text
 * (used for `aria-label`, plain text fields, and unit test assertions).
 */
export function stripFuriganaAnnotations(annotatedText) {
  if (typeof annotatedText !== 'string' || annotatedText.length === 0) return '';
  return annotatedText.replace(ANNOTATED_PAIR_RE, '$1');
}

/**
 * Converts `{漢字|ふりがな}` annotated text into pure hiragana/kana reading text
 * (used for browser Web Speech API fallback so iPadOS Safari never misreads kanji).
 */
export function toPureKanaReading(annotatedText) {
  if (typeof annotatedText !== 'string' || annotatedText.length === 0) return '';
  return annotatedText
    .replace(/\[\[\{[^|{}]+\|([^{}]+)\}\]\]/g, '$1')
    .replace(ANNOTATED_PAIR_RE, '$2');
}

function defaultEscapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function wrapMascotEndingHtml(escapedText) {
  return escapedText.replace(MASCOT_ENDING_RE, '<span class="jp-nowrap">$1</span>');
}

/**
 * Renders an annotated Japanese UI string into HTML with `<ruby>` furigana
 * strictly on kanji above `learnerGrade`, automatically upgrades already-learned
 * hiragana UI words to Kanji for Grades 2–6 (preserving quoted readings), and wraps
 * mascot endings in `.jp-nowrap`.
 */
export function renderGradeAwareUiJaHtml(
  annotatedText,
  learnerGrade = 1,
  escapeFn = defaultEscapeHtml
) {
  if (typeof annotatedText !== 'string' || annotatedText.length === 0) return '';
  const { tokens } = tokenizeSentenceForGrade(annotatedText, {
    learnerGrade,
    mode: 'reading',
    revealTarget: false,
  });

  const parts = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    const isLast = i === tokens.length - 1;
    if (tok.kind === 'plain') {
      const upgraded = upgradeLearnedKanjiForGrade(tok.text, learnerGrade);
      const escaped = escapeFn(upgraded);
      parts.push(isLast ? wrapMascotEndingHtml(escaped) : escaped);
    } else if (tok.kind === 'kanji_span') {
      if (tok.showFurigana && tok.reading) {
        parts.push(
          `<ruby class="ui-ruby">${escapeFn(tok.surface)}<rt>${escapeFn(tok.reading)}</rt></ruby>`
        );
      } else {
        parts.push(escapeFn(tok.surface));
      }
    } else if (tok.surface) {
      parts.push(escapeFn(tok.surface));
    }
  }
  return parts.join('');
}
