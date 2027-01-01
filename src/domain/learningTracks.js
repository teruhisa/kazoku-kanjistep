/**
 * Single-responsibility domain module: Curriculum Track Registry (`mext-elem` & `jlpt`).
 *
 * Abstracts learning tracks so families can choose between:
 *  - `mext-elem`: Japanese Elementary School MEXT 2020 (Grades 1–6, 1,026 kanji)
 *  - `jlpt`: Overseas / JLPT Kanji Course (N5, N4, N3, N2 — 100% KanjiVG-verified)
 *
 * Designed for future extensibility (e.g., Junior/Senior High Jōyō, Kanken) without
 * breaking existing MEXT state or single-responsibility domain boundaries.
 */

import {
  clampElementaryGrade,
  getAllCurriculumItems,
  getAllGradeSummaries,
  getGradeSummary,
  getItemsForGrade,
  getMextKanjiForGrade,
  VALID_GRADES,
} from './curriculum.js';
import {
  JLPT_KANJI_BY_LEVEL,
  JLPT_LEVEL_METADATA,
  JLPT_LEVELS,
} from '../data/jlptKanjiCatalog.js';

export const DEFAULT_LEARNING_TRACK = 'mext-elem';
export const DEFAULT_JLPT_LEVEL = 'N5';

export const LEARNING_TRACK_IDS = Object.freeze(['mext-elem', 'jlpt']);

export const LEARNING_TRACK_DEFINITIONS = Object.freeze({
  'mext-elem': Object.freeze({
    id: 'mext-elem',
    badgeEmoji: '🇯🇵',
    nameJa: '日本の小学校（文科省）',
    nameEn: 'Japanese Elementary (MEXT)',
    shortJa: '小学校',
    shortEn: 'MEXT',
    subtitleJa: '文科省 小1〜小6（全1,026字）',
    subtitleEn: 'MEXT Grades 1–6 (1,026 kanji)',
    levels: Object.freeze(VALID_GRADES.map(String)),
    defaultLevel: '1',
  }),
  jlpt: Object.freeze({
    id: 'jlpt',
    badgeEmoji: '🌍',
    nameJa: 'JLPT 漢字コース',
    nameEn: 'JLPT Kanji Track',
    shortJa: 'JLPT',
    shortEn: 'JLPT',
    subtitleJa: 'N5〜N2 海外・検定向け（全1,026字）',
    subtitleEn: 'N5–N2 for overseas learners (1,026 kanji)',
    levels: JLPT_LEVELS,
    defaultLevel: DEFAULT_JLPT_LEVEL,
  }),
});

const JLPT_LEVEL_CHAR_SETS = new Map(
  JLPT_LEVELS.map((lv) => [lv, new Set(JLPT_KANJI_BY_LEVEL[lv] || [])])
);

const JLPT_ITEMS_BY_LEVEL = (() => {
  const map = new Map(JLPT_LEVELS.map((lv) => [lv, []]));
  const allItems = getAllCurriculumItems();

  for (const item of allItems) {
    const targets = Array.isArray(item.targetKanji) ? item.targetKanji : [];
    if (targets.length === 0) continue;

    // Assign an item to the highest JLPT level among its target kanji so an N5 learner
    // never gets a compound word requiring an N2 kanji as a primary target!
    let highestIdx = -1;
    for (const ch of targets) {
      const idx = JLPT_LEVELS.findIndex((lv) => JLPT_LEVEL_CHAR_SETS.get(lv).has(ch));
      if (idx > highestIdx) highestIdx = idx;
    }
    if (highestIdx >= 0) {
      map.get(JLPT_LEVELS[highestIdx]).push(item);
    }
  }

  for (const [lv, list] of map.entries()) {
    map.set(lv, Object.freeze(list));
  }
  return map;
})();

export function isValidLearningTrack(raw) {
  return typeof raw === 'string' && Object.hasOwn(LEARNING_TRACK_DEFINITIONS, raw);
}

export function sanitizeLearningTrack(raw, fallback = DEFAULT_LEARNING_TRACK) {
  if (isValidLearningTrack(raw)) return raw;
  return isValidLearningTrack(fallback) ? fallback : DEFAULT_LEARNING_TRACK;
}

export function isValidTrackLevel(trackId, rawLevel) {
  const safeTrack = sanitizeLearningTrack(trackId);
  if (safeTrack === 'mext-elem') {
    const s = String(rawLevel ?? '').trim();
    return /^[1-6]$/.test(s);
  }
  const norm = String(rawLevel ?? '').trim().toUpperCase();
  return JLPT_LEVELS.includes(norm);
}

export function sanitizeTrackLevel(trackId, rawLevel, fallbackGrade = 1) {
  const safeTrack = sanitizeLearningTrack(trackId);
  if (safeTrack === 'mext-elem') {
    if (isValidTrackLevel('mext-elem', rawLevel)) {
      return String(clampElementaryGrade(rawLevel));
    }
    return String(clampElementaryGrade(fallbackGrade));
  }
  const norm = String(rawLevel ?? '').trim().toUpperCase();
  return JLPT_LEVELS.includes(norm) ? norm : DEFAULT_JLPT_LEVEL;
}

export function getTrackDefinition(trackId) {
  return LEARNING_TRACK_DEFINITIONS[sanitizeLearningTrack(trackId)];
}

export function getAllLearningTracks() {
  return LEARNING_TRACK_IDS.map((id) => LEARNING_TRACK_DEFINITIONS[id]);
}

export function getTrackLevels(trackId) {
  return [...getTrackDefinition(trackId).levels];
}

export function getKanjiCharsForTrackLevel(trackId, level) {
  const safeTrack = sanitizeLearningTrack(trackId);
  const safeLevel = sanitizeTrackLevel(safeTrack, level);
  if (safeTrack === 'mext-elem') {
    return getMextKanjiForGrade(Number(safeLevel));
  }
  return [...(JLPT_KANJI_BY_LEVEL[safeLevel] || [])];
}

export function getItemsForTrackLevel(trackId, level) {
  const safeTrack = sanitizeLearningTrack(trackId);
  const safeLevel = sanitizeTrackLevel(safeTrack, level);
  if (safeTrack === 'mext-elem') {
    return getItemsForGrade(Number(safeLevel));
  }
  return JLPT_ITEMS_BY_LEVEL.get(safeLevel) || [];
}

/**
 * Returns lower levels preceding `level` in the same track (for cumulative spaced review).
 * E.g. for JLPT N4 -> ['N5']; for MEXT Grade 3 -> ['1', '2'].
 */
export function getPriorTrackLevels(trackId, level) {
  const safeTrack = sanitizeLearningTrack(trackId);
  const safeLevel = sanitizeTrackLevel(safeTrack, level);
  const levels = getTrackDefinition(safeTrack).levels;
  const idx = levels.indexOf(safeLevel);
  if (idx <= 0) return [];
  return levels.slice(0, idx);
}

/**
 * Maps a track + level to the effective MEXT furigana threshold grade (1–6)
 * so furigana remains accessible for overseas learners on JLPT tracks.
 */
export function getEffectiveFuriganaGradeForTrack(trackId, level) {
  const safeTrack = sanitizeLearningTrack(trackId);
  const safeLevel = sanitizeTrackLevel(safeTrack, level);
  if (safeTrack === 'mext-elem') {
    return Number(safeLevel);
  }
  return JLPT_LEVEL_METADATA[safeLevel]?.furiganaGrade || 1;
}

export function getTrackLevelSummary(trackId, level) {
  const safeTrack = sanitizeLearningTrack(trackId);
  const safeLevel = sanitizeTrackLevel(safeTrack, level);

  if (safeTrack === 'mext-elem') {
    const g = Number(safeLevel);
    const meta = getGradeSummary(g);
    return {
      trackId: 'mext-elem',
      level: safeLevel,
      grade: g,
      labelJa: meta.labelJa,
      labelEn: `Grade ${g}`,
      shortJa: `小${g}`,
      shortEn: `G${g}`,
      kanjiCount: meta.mextKanjiCount,
      practiceItemCount: meta.practiceItemCount,
      furiganaGrade: g,
    };
  }

  const meta = JLPT_LEVEL_METADATA[safeLevel];
  const chars = JLPT_KANJI_BY_LEVEL[safeLevel] || [];
  const items = JLPT_ITEMS_BY_LEVEL.get(safeLevel) || [];
  return {
    trackId: 'jlpt',
    level: safeLevel,
    grade: meta.furiganaGrade,
    labelJa: meta.labelJa,
    labelEn: meta.labelEn,
    shortJa: meta.shortJa,
    shortEn: meta.shortEn,
    descriptionJa: meta.descriptionJa,
    descriptionEn: meta.descriptionEn,
    kanjiCount: chars.length,
    practiceItemCount: items.length,
    furiganaGrade: meta.furiganaGrade,
  };
}

export function getAllTrackLevelSummaries(trackId) {
  const safeTrack = sanitizeLearningTrack(trackId);
  if (safeTrack === 'mext-elem') {
    return getAllGradeSummaries().map((g) => getTrackLevelSummary('mext-elem', String(g.grade)));
  }
  return JLPT_LEVELS.map((lv) => getTrackLevelSummary('jlpt', lv));
}

export function formatTrackLevelBadge(trackId, level, lang = 'ja') {
  const safeTrack = sanitizeLearningTrack(trackId);
  const safeLevel = sanitizeTrackLevel(safeTrack, level);
  if (safeTrack === 'jlpt') {
    return `JLPT ${safeLevel}`;
  }
  return lang === 'en' ? `Grade ${safeLevel}` : `小学${safeLevel}年生`;
}

/**
 * Returns the default learning track & level for a fresh user/family based on UI language:
 *  - English (`en`) -> JLPT N5 (`{ learningTrack: 'jlpt', trackLevel: 'N5' }`)
 *  - Japanese (`ja`, default) -> MEXT Grade 1 (`{ learningTrack: 'mext-elem', trackLevel: '1' }`)
 */
export function getDefaultLearningTrackForUiLang(uiLang = 'ja') {
  const norm = typeof uiLang === 'string' ? uiLang.trim().toLowerCase() : 'ja';
  if (norm === 'en' || norm.startsWith('en-') || norm.startsWith('en_')) {
    return { learningTrack: 'jlpt', trackLevel: DEFAULT_JLPT_LEVEL };
  }
  return { learningTrack: DEFAULT_LEARNING_TRACK, trackLevel: '1' };
}
