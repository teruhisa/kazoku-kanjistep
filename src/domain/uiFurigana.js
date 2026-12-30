/**
 * Single-responsibility domain module: Grade-Aware UI Furigana Formatter.
 *
 * Ensures ALL kid-facing Japanese UI text (feedback banners, mascot speech,
 * buttons, Practice List labels) obeys the exact same MEXT grade-aware furigana
 * rule as curriculum sentences — never showing unreadable Grade 3-7+ kanji
 * without `<ruby>` annotations to younger learners.
 */

import { tokenizeSentenceForGrade } from './furiganaTokenizer.js';

const ANNOTATED_PAIR_RE = /\{([^|{}]+)\|([^{}]+)\}/g;
const MASCOT_ENDING_RE = /(ワン[！!？?]*|にゃ〜[！!？?]*|にゃ[！!？?]*)$/u;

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
 * strictly on kanji above `learnerGrade` (using the canonical `furiganaTokenizer`),
 * and wraps mascot endings (`ワン！`, `にゃ〜！`, `にゃ！`) in `.jp-nowrap`
 * to prevent awkward mid-word line breaks (`かけるワ / ン！`, `みるに / ゃ〜！`).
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
      const escaped = escapeFn(tok.text);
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
