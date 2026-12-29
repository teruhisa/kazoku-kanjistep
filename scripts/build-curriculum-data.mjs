#!/usr/bin/env node
/**
 * Builds two verified, offline-ready curriculum datasets:
 *  1. src/data/mextGrades.json  — Official 2020 MEXT Gakunenbetsu Kanji Haitōhyō (1,026 Kyōiku Kanji, Grades 1–6)
 *  2. src/data/kanjiStrokes.json — Official KanjiVG stroke-order SVG paths (CC BY-SA 3.0) for all practice kanji
 *
 * Also validates every item in src/data/curriculumItems.js against the 2020 MEXT table!
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CURRICULUM_ITEMS } from '../src/data/curriculumItems.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// Official MEXT 2020 revision delta from pre-2020 1,006 list to 1,026 Kyōiku Kanji
const MEXT_2020_NEW_G4 = [...'茨媛岡潟岐熊香佐埼崎滋鹿縄井沖栃奈梨阪阜'];
const MEXT_2020_G5_TO_G4 = [...'賀群徳富'];
const MEXT_2020_G6_TO_G4 = [...'城'];
const MEXT_2020_G4_TO_G5 = [...'囲紀喜救型航告殺士史象賞貯停堂得毒費粉脈歴'];
const MEXT_2020_G4_TO_G6 = [...'胃腸'];
const MEXT_2020_G5_TO_G6 = [...'恩券承舌銭退敵俵預'];

const EXPECTED_COUNTS = { 1: 80, 2: 160, 3: 200, 4: 202, 5: 193, 6: 191 };

async function buildMextGrades() {
  const grades = {};
  for (let g = 1; g <= 6; g += 1) {
    const res = await fetch(`https://kanjiapi.dev/v1/kanji/grade-${g}`);
    if (!res.ok) {
      throw new Error(`Failed fetching grade-${g} from kanjiapi.dev: HTTP ${res.status}`);
    }
    grades[g] = new Set(await res.json());
  }

  // Apply official MEXT 2020 revisions
  for (const ch of MEXT_2020_NEW_G4) grades[4].add(ch);
  for (const ch of MEXT_2020_G5_TO_G4) { grades[5].delete(ch); grades[4].add(ch); }
  for (const ch of MEXT_2020_G6_TO_G4) { grades[6].delete(ch); grades[4].add(ch); }
  for (const ch of MEXT_2020_G4_TO_G5) { grades[4].delete(ch); grades[5].add(ch); }
  for (const ch of MEXT_2020_G4_TO_G6) { grades[4].delete(ch); grades[6].add(ch); }
  for (const ch of MEXT_2020_G5_TO_G6) { grades[5].delete(ch); grades[6].add(ch); }

  const byGrade = {};
  const kanjiToGrade = {};
  let total = 0;

  for (let g = 1; g <= 6; g += 1) {
    const arr = [...grades[g]].sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
    if (arr.length !== EXPECTED_COUNTS[g]) {
      throw new Error(`Grade ${g} count mismatch: got ${arr.length}, expected ${EXPECTED_COUNTS[g]}`);
    }
    byGrade[String(g)] = arr;
    for (const ch of arr) {
      if (kanjiToGrade[ch]) {
        throw new Error(`Duplicate kanji across grades: ${ch} in ${kanjiToGrade[ch]} and ${g}`);
      }
      kanjiToGrade[ch] = g;
    }
    total += arr.length;
  }

  if (total !== 1026) {
    throw new Error(`Total Kyōiku Kanji count mismatch: got ${total}, expected 1026`);
  }

  const out = {
    schema: 'mext-kyoiku-2020.v1',
    source: 'MEXT 2020 Gakunenbetsu Kanji Haitōhyō (1,026 Elementary Kanji, Grades 1–6)',
    total,
    counts: EXPECTED_COUNTS,
    byGrade,
    kanjiToGrade,
  };

  await fs.writeFile(
    path.join(ROOT, 'src/data/mextGrades.json'),
    `${JSON.stringify(out, null, 2)}\n`,
    'utf8'
  );
  console.log(`Wrote src/data/mextGrades.json (${total} kanji: ${Object.values(EXPECTED_COUNTS).join('/')})`);
  return out;
}

function validateCurriculumItems(mextData) {
  const errors = [];
  for (const item of CURRICULUM_ITEMS) {
    const chars = item.writingTargetOverride || item.targetKanji;
    let hasExactGrade = false;
    for (const ch of new Set([...item.targetKanji, ...chars])) {
      const g = mextData.kanjiToGrade[ch];
      if (!g) {
        errors.push(`${item.id} (${item.vocab}): '${ch}' is NOT in MEXT Grades 1–6!`);
      } else if (g > item.grade) {
        errors.push(`${item.id} (${item.vocab}): '${ch}' is Grade ${g}, exceeding item grade ${item.grade}!`);
      } else if (g === item.grade) {
        hasExactGrade = true;
      }
    }
    if (!hasExactGrade) {
      errors.push(`${item.id} (${item.vocab}): none of [${item.targetKanji.join(',')}] is Grade ${item.grade}!`);
    }
  }
  if (errors.length > 0) {
    throw new Error(`Curriculum MEXT grade validation failed:\n - ${errors.join('\n - ')}`);
  }
  console.log(`Validated all ${CURRICULUM_ITEMS.length} curriculum items strictly against MEXT 2020 G1–G6.`);
}

function extractStartPoint(pathD) {
  const match = pathD.match(/^[Mm]\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/);
  if (!match) return { x: 54.5, y: 54.5 };
  return { x: Number(match[1]), y: Number(match[2]) };
}

function parseKanjiVgSvg(svgText) {
  const strokes = [];
  const pathRegex = /<path\b([^>]*)\/>/g;
  let match;
  while ((match = pathRegex.exec(svgText)) !== null) {
    const attrs = match[1];
    const idMatch = attrs.match(/\bid="([^"]+)"/);
    const dMatch = attrs.match(/\bd="([^"]+)"/);
    if (!dMatch) continue;
    // Only capture actual stroke paths (kvg:...-s1, -s2, ...)
    if (idMatch && !/-s\d+$/.test(idMatch[1])) continue;
    const d = dMatch[1].trim();
    const start = extractStartPoint(d);
    strokes.push({
      index: strokes.length + 1,
      d,
      startX: Math.round(start.x * 10) / 10,
      startY: Math.round(start.y * 10) / 10,
    });
  }
  return strokes;
}

async function fetchKanjiVgChar(ch) {
  const hex = ch.codePointAt(0).toString(16).padStart(5, '0');
  const url = `https://raw.githubusercontent.com/KanjiVG/kanjivg/master/kanji/${hex}.svg`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`KanjiVG fetch failed for '${ch}' (${hex}): HTTP ${res.status}`);
  }
  const svgText = await res.text();
  const strokes = parseKanjiVgSvg(svgText);
  if (strokes.length === 0) {
    throw new Error(`KanjiVG parse produced 0 strokes for '${ch}' (${hex})`);
  }
  return {
    char: ch,
    unicode: hex,
    viewBox: '0 0 109 109',
    strokeCount: strokes.length,
    strokes,
  };
}

async function buildKanjiStrokes() {
  const uniqueChars = new Set();
  for (const item of CURRICULUM_ITEMS) {
    for (const ch of item.targetKanji) uniqueChars.add(ch);
    if (item.writingTargetOverride) {
      for (const ch of item.writingTargetOverride) uniqueChars.add(ch);
    }
  }

  const chars = [...uniqueChars].sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
  console.log(`Fetching KanjiVG stroke data for ${chars.length} unique kanji...`);

  const entries = {};
  const batchSize = 12;
  for (let i = 0; i < chars.length; i += batchSize) {
    const batch = chars.slice(i, i + batchSize);
    const results = await Promise.all(batch.map((ch) => fetchKanjiVgChar(ch)));
    for (const r of results) {
      entries[r.char] = r;
    }
  }

  const out = {
    schema: 'kanjivg-strokes.v1',
    attribution: 'Stroke order data from KanjiVG (https://kanjivg.tagaini.net/), licensed under CC BY-SA 3.0.',
    count: Object.keys(entries).length,
    characters: entries,
  };

  await fs.writeFile(
    path.join(ROOT, 'src/data/kanjiStrokes.json'),
    `${JSON.stringify(out, null, 2)}\n`,
    'utf8'
  );
  console.log(`Wrote src/data/kanjiStrokes.json (${out.count} characters with authentic KanjiVG strokes).`);
}

async function main() {
  const mextData = await buildMextGrades();
  validateCurriculumItems(mextData);
  await buildKanjiStrokes();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
