/**
 * Single-responsibility domain module: Grade-Aware Furigana Sentence Tokenizer.
 *
 * Enforces the Japanese elementary curriculum reading rule:
 *  - Any kanji span whose highest MEXT grade is strictly greater than `learnerGrade`
 *    (including middle-school/Jōyō Grade 7+ kanji) AUTOMATICALLY shows furigana.
 *  - Any kanji span at or below `learnerGrade` hides furigana (clean grade-level reading).
 *  - The target vocabulary span (`[[...]]`):
 *      * Reading mode: highlighted WITHOUT furigana until revealed/answered.
 *      * Writing mode: replaced by numbered blank slots (one per target kanji) with kana guide.
 */

import { clampElementaryGrade, getMaxKanjiGradeInSpan, isKanjiCharacter } from './curriculum.js';

const TOKEN_REGEX = /(\[\[\{[^|}]+\|[^}]+\}\]\]|\{[^|}]+\|[^}]+\})/g;

function parseAnnotatedPair(raw) {
  const inner = raw.startsWith('[[') ? raw.slice(3, -3) : raw.slice(1, -1);
  const sepIdx = inner.indexOf('|');
  if (sepIdx === -1) {
    return { surface: inner, reading: '' };
  }
  return {
    surface: inner.slice(0, sepIdx),
    reading: inner.slice(sepIdx + 1),
  };
}

/**
 * Tokenizes an annotated curriculum sentence into declarative SDUI render tokens.
 *
 * @param {string} sentence - Annotated sentence with `{漢字|ふりがな}` and `[[{target|よみ}]]`.
 * @param {object} options
 * @param {number} options.learnerGrade - Active elementary grade (1..6).
 * @param {'reading'|'writing'} options.mode - Current learning mode.
 * @param {boolean} [options.revealTarget=false] - Whether the target answer has been revealed.
 * @param {boolean} [options.forceAllFurigana=false] - Optional accessibility toggle (default false).
 * @returns {{ tokens: Array<object>, stats: { outOfGradeCount: number, inGradeCount: number, targetCount: number } }}
 */
export function tokenizeSentenceForGrade(
  sentence,
  { learnerGrade, mode = 'reading', revealTarget = false, forceAllFurigana = false } = {}
) {
  const grade = clampElementaryGrade(learnerGrade);
  const tokens = [];
  let outOfGradeCount = 0;
  let inGradeCount = 0;
  let targetCount = 0;
  let writingBoxCursor = 0;

  let lastIndex = 0;
  let match;
  TOKEN_REGEX.lastIndex = 0;

  while ((match = TOKEN_REGEX.exec(sentence)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        kind: 'plain',
        text: sentence.slice(lastIndex, match.index),
      });
    }

    const raw = match[0];
    const isTarget = raw.startsWith('[[');
    const { surface, reading } = parseAnnotatedPair(raw);
    const requiredGrade = getMaxKanjiGradeInSpan(surface);

    if (isTarget) {
      targetCount += 1;
      if (mode === 'writing') {
        const kanjiChars = [...surface].filter((ch) => isKanjiCharacter(ch));
        const slotCount = Math.max(1, kanjiChars.length);
        const boxIndices = [];
        for (let i = 0; i < slotCount; i += 1) {
          boxIndices.push(writingBoxCursor);
          writingBoxCursor += 1;
        }
        tokens.push({
          kind: 'target_writing',
          surface,
          reading,
          requiredGrade,
          slotCount,
          boxIndices,
          revealed: Boolean(revealTarget),
        });
      } else {
        tokens.push({
          kind: 'target_reading',
          surface,
          reading,
          requiredGrade,
          showFurigana: Boolean(revealTarget),
          revealed: Boolean(revealTarget),
        });
      }
    } else {
      const isOutOfGrade = requiredGrade > grade;
      const showFurigana = Boolean(reading) && (isOutOfGrade || forceAllFurigana);
      if (requiredGrade > 0) {
        if (isOutOfGrade) outOfGradeCount += 1;
        else inGradeCount += 1;
      }
      tokens.push({
        kind: 'kanji_span',
        surface,
        reading,
        requiredGrade,
        isOutOfGrade,
        showFurigana,
      });
    }

    lastIndex = match.index + raw.length;
  }

  if (lastIndex < sentence.length) {
    tokens.push({
      kind: 'plain',
      text: sentence.slice(lastIndex),
    });
  }

  return {
    tokens,
    stats: {
      learnerGrade: grade,
      outOfGradeCount,
      inGradeCount,
      targetCount,
    },
  };
}
