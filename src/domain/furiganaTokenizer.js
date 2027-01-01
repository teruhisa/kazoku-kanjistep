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

import {
  clampElementaryGrade,
  getKanjiMextGrade,
  getMaxKanjiGradeInSpan,
  getReadingPromptForItem,
  getWritingTargetsForItem,
  isKanjiCharacter,
} from './curriculum.js';
import { getSecondaryStageForKanji } from '../data/secondaryJoyoCatalog.js';

function formatKanjiBadgeJa(char, fallbackGrade, fallbackStage = null) {
  const mextGrade = getKanjiMextGrade(char);
  if (Number.isInteger(mextGrade) && mextGrade >= 1 && mextGrade <= 6) {
    return { grade: mextGrade, stage: null, gradeLabelJa: `小${mextGrade}` };
  }
  const secStage = getSecondaryStageForKanji(char) || fallbackStage || null;
  if (secStage) {
    const gradeLabelJa = secStage === 'HS' ? '高校' : `中${secStage.slice(2)}`;
    return { grade: 7, stage: secStage, gradeLabelJa };
  }
  const safeGrade = Number.isInteger(fallbackGrade) && fallbackGrade >= 1 ? fallbackGrade : 1;
  return {
    grade: safeGrade,
    stage: null,
    gradeLabelJa: safeGrade >= 7 ? '中・高' : `小${safeGrade}`,
  };
}

const TOKEN_REGEX = /(\[\[\{[^|}]+\|[^}]+\}\]\]|\{[^|}]+\|[^}]+\})/g;

const SHORT_WRITING_PARTICLES = Object.freeze([
  'まで',
  'から',
  'には',
  'では',
  'にも',
  'でも',
  'とは',
  'を',
  'に',
  'で',
  'が',
  'は',
  'の',
  'へ',
  'と',
]);

const HIRAGANA_CHAR_RE = /^[\u3040-\u309F\u30FC]/;

/**
 * Extracts a short trailing Japanese particle immediately following a `target_writing`
 * slot ONLY when followed by end-of-token or a non-hiragana character (e.g. punctuation,
 * katakana, whitespace), so it never slices mid-word into longer hiragana words or
 * auxiliaries (`です`, `でした`, `でしょう`, `できました`, `はじめる`, `からだ`, `のぼり`, `までに`).
 *
 * @param {string} text
 * @returns {{ particle: string, rest: string }}
 */
export function extractLeadingWritingParticle(text) {
  if (typeof text !== 'string' || text.length === 0) {
    return { particle: '', rest: '' };
  }
  for (const particle of SHORT_WRITING_PARTICLES) {
    if (text.startsWith(particle)) {
      const rest = text.slice(particle.length);
      if (rest.length === 0 || !HIRAGANA_CHAR_RE.test(rest)) {
        return { particle, rest };
      }
    }
  }
  return { particle: '', rest: text };
}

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

/**
 * Derives mode-specific target surface, reading, meaning, and kanji notes strictly
 * from the active mode's tokenized target(s) so overrides or multi-slot sentences
 * never contradict headers, hints, morpheme tiles, stroke titles, or feedback banners.
 */
export function getActiveTargetForItem(item, mode = 'reading', preTokenizedTokens = null) {
  if (!item) return null;
  const isWriting = mode === 'writing';
  const noteByChar = new Map((item.kanjiNotes || []).map((note) => [note.char, note]));

  if (!isWriting) {
    const readingPrompt = getReadingPromptForItem(item);
    const targetSurface = readingPrompt?.targetSurface || item.vocab;
    const targetReading = readingPrompt?.expectedReading || item.reading;
    const activeChars = [...targetSurface].filter((ch) => isKanjiCharacter(ch));
    const seen = new Set();
    const kanjiNotes = [];

    for (const ch of activeChars) {
      if (seen.has(ch)) continue;
      seen.add(ch);
      const existing = noteByChar.get(ch);
      const badge = formatKanjiBadgeJa(ch, item.grade, item.stage);
      kanjiNotes.push({
        char: ch,
        meaningEn: existing?.meaningEn || '',
        grade: badge.grade,
        stage: badge.stage,
        gradeLabelJa: badge.gradeLabelJa,
      });
    }

    const targetMeaningEn =
      targetSurface === item.vocab
        ? item.vocabMeaningEn
        : kanjiNotes
            .map((n) => n.meaningEn)
            .filter(Boolean)
            .join(' · ') || item.vocabMeaningEn;

    return {
      targetSurface,
      targetReading,
      targetMeaningEn,
      kanjiNotes,
    };
  }

  const tokens = Array.isArray(preTokenizedTokens)
    ? preTokenizedTokens
    : tokenizeSentenceForGrade(item.writingSentence, {
        learnerGrade: item.grade,
        mode: 'writing',
      }).tokens;

  const writingTokens = tokens.filter((t) => t.kind === 'target_writing');
  const writingTargets = getWritingTargetsForItem(item);

  const targetSurface =
    writingTokens.length > 0
      ? writingTokens.map((t) => t.surface).join('・')
      : writingTargets.map((t) => t.char).join('') || item.vocab;
  const targetReading =
    writingTokens.length > 0
      ? writingTokens.map((t) => t.reading).join('・')
      : item.reading;

  const kanjiNotes = writingTargets.map((target) => {
    const existing = noteByChar.get(target.char);
    const badge = formatKanjiBadgeJa(target.char, target.grade ?? item.grade, item.stage);
    return {
      char: target.char,
      meaningEn: existing?.meaningEn || '',
      grade: badge.grade,
      stage: badge.stage,
      gradeLabelJa: badge.gradeLabelJa,
    };
  });

  const targetMeaningEn =
    targetSurface === item.vocab
      ? item.vocabMeaningEn
      : kanjiNotes
          .map((n) => n.meaningEn)
          .filter(Boolean)
          .join(' · ') || item.vocabMeaningEn;

  return {
    targetSurface,
    targetReading,
    targetMeaningEn,
    kanjiNotes,
  };
}
