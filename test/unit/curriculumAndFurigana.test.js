import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CURRICULUM_ITEMS,
} from '../../src/data/curriculumItems.js';
import {
  getAllGradeSummaries,
  getKanjiMextGrade,
  getMextDatasetMeta,
  getReadingPromptForItem,
  getStrokeDataForChar,
  getWritingTargetsForItem,
  isKanjiCharacter,
  isValidElementaryGrade,
} from '../../src/domain/curriculum.js';
import { tokenizeSentenceForGrade } from '../../src/domain/furiganaTokenizer.js';

test('MEXT 2020 dataset covers exact 1,026 elementary kanji (Grades 1–6) and excludes middle school', () => {
  const meta = getMextDatasetMeta();
  assert.equal(meta.totalElementaryKanji, 1026);
  assert.deepEqual(meta.countsByGrade, { 1: 80, 2: 160, 3: 200, 4: 202, 5: 193, 6: 191 });

  // Representative elementary kanji per MEXT 2020 (including 2020 Grade 4 prefecture additions & Grade 5 moves)
  assert.equal(getKanjiMextGrade('山'), 1);
  assert.equal(getKanjiMextGrade('毎'), 2);
  assert.equal(getKanjiMextGrade('館'), 3);
  assert.equal(getKanjiMextGrade('阪'), 4);
  assert.equal(getKanjiMextGrade('沖'), 4);
  assert.equal(getKanjiMextGrade('歴'), 5);
  assert.equal(getKanjiMextGrade('憲'), 6);

  // Middle school / Jōyō Grade 7+ kanji MUST return null
  assert.equal(getKanjiMextGrade('環'), null);
  assert.equal(getKanjiMextGrade('挑'), null);
  assert.equal(getKanjiMextGrade('鬱'), null);

  // Elementary grade boundary check
  assert.equal(isValidElementaryGrade(1), true);
  assert.equal(isValidElementaryGrade(6), true);
  assert.equal(isValidElementaryGrade(0), false);
  assert.equal(isValidElementaryGrade(7), false);

  const summaries = getAllGradeSummaries();
  assert.equal(summaries.length, 6);
  for (const s of summaries) {
    assert.ok(s.practiceItemCount >= 12, `Grade ${s.grade} should have at least 12 practice items`);
  }
});

test('All 72 curriculum items strictly obey MEXT 2020 grades, have KanjiVG strokes, and have zero bare kanji', () => {
  assert.equal(CURRICULUM_ITEMS.length, 72);

  for (const item of CURRICULUM_ITEMS) {
    assert.ok(item.grade >= 1 && item.grade <= 6, `${item.id} grade in 1..6`);
    assert.ok(item.readingSentenceEn.length > 5, `${item.id} has English reading hint`);
    assert.ok(item.writingSentenceEn.length > 5, `${item.id} has English writing hint`);

    // Every target kanji must be <= item.grade and have authentic KanjiVG stroke data
    const targets = getWritingTargetsForItem(item);
    assert.ok(targets.length >= 1, `${item.id} has writing targets`);
    let hasExactGrade = false;
    for (const t of targets) {
      assert.ok(t.grade !== null && t.grade <= item.grade, `${item.id}: ${t.char} grade ${t.grade} <= ${item.grade}`);
      if (t.grade === item.grade) hasExactGrade = true;
      const strokeObj = getStrokeDataForChar(t.char);
      assert.ok(strokeObj && strokeObj.strokeCount >= 1, `${item.id}: ${t.char} has KanjiVG strokes`);
    }
    assert.equal(hasExactGrade, true, `${item.id} includes at least one kanji introduced in Grade ${item.grade}`);

    // Zero bare (unannotated) kanji outside {kanji|reading} blocks
    for (const field of ['readingSentence', 'writingSentence']) {
      const stripped = item[field].replace(/\[\[|\]]/g, '').replace(/\{[^|}]+\|[^}]+\}/g, '');
      const bare = [...stripped].filter(isKanjiCharacter);
      assert.deepEqual(bare, [], `${item.id}.${field} has bare unannotated kanji: ${bare.join('')}`);
    }
  }
});

test('furiganaTokenizer applies exact out-of-grade furigana rule across Grades 1–6 and Grade 7+', () => {
  const sample = '{今日|きょう}は{学校|がっこう}の{図書館|としょかん}で[[{本|ほん}]]を{読|よ}み、{挑戦|ちょうせん}します。';
  // Kanji grades: 今日=max(2,1)=2, 学校=max(1,1)=1, 図書館=max(2,2,3)=3, 本=1 (target), 読=2, 挑戦=max(7,4)=7

  // Grade 1 learner: 今日(G2), 図書館(G3), 読(G2), 挑戦(G7) get furigana; 学校(G1) does NOT; target 本 does NOT
  const g1 = tokenizeSentenceForGrade(sample, { learnerGrade: 1, mode: 'reading', revealTarget: false });
  const g1BySurface = Object.fromEntries(g1.tokens.filter((t) => t.surface).map((t) => [t.surface, t]));
  assert.equal(g1BySurface['今日'].showFurigana, true);
  assert.equal(g1BySurface['学校'].showFurigana, false);
  assert.equal(g1BySurface['図書館'].showFurigana, true);
  assert.equal(g1BySurface['読'].showFurigana, true);
  assert.equal(g1BySurface['挑戦'].showFurigana, true);
  assert.equal(g1BySurface['本'].kind, 'target_reading');
  assert.equal(g1BySurface['本'].showFurigana, false);

  // Grade 2 learner: 今日(G2) and 読(G2) now HIDE furigana; 図書館(G3) and 挑戦(G7) KEEP furigana
  const g2 = tokenizeSentenceForGrade(sample, { learnerGrade: 2, mode: 'reading', revealTarget: false });
  const g2BySurface = Object.fromEntries(g2.tokens.filter((t) => t.surface).map((t) => [t.surface, t]));
  assert.equal(g2BySurface['今日'].showFurigana, false);
  assert.equal(g2BySurface['読'].showFurigana, false);
  assert.equal(g2BySurface['図書館'].showFurigana, true);
  assert.equal(g2BySurface['挑戦'].showFurigana, true);

  // Grade 6 learner: all elementary kanji hide furigana, middle school 挑戦(G7) STILL gets furigana
  const g6 = tokenizeSentenceForGrade(sample, { learnerGrade: 6, mode: 'reading', revealTarget: true });
  const g6BySurface = Object.fromEntries(g6.tokens.filter((t) => t.surface).map((t) => [t.surface, t]));
  assert.equal(g6BySurface['図書館'].showFurigana, false);
  assert.equal(g6BySurface['挑戦'].showFurigana, true);
  assert.equal(g6BySurface['本'].showFurigana, true); // revealed!

  // Writing mode multi-character compound produces exact 3 numbered box slots for 図書館
  const w3 = tokenizeSentenceForGrade('しずかな[[{図書館|としょかん}]]で{本|ほん}を{読|よ}みます。', {
    learnerGrade: 3,
    mode: 'writing',
    revealTarget: false,
  });
  const targetTok = w3.tokens.find((t) => t.kind === 'target_writing');
  assert.ok(targetTok);
  assert.equal(targetTok.slotCount, 3);
  assert.deepEqual(targetTok.boxIndices, [0, 1, 2]);
  assert.equal(targetTok.revealed, false);
});

test('QA-006: Every curriculum reading sentence highlights strictly 1 target matching reading prompt and unique distractors', () => {
  assert.equal(CURRICULUM_ITEMS.length, 72);

  for (const item of CURRICULUM_ITEMS) {
    const prompt = getReadingPromptForItem(item);
    assert.ok(prompt, `${item.id} has reading prompt`);

    const tokenized = tokenizeSentenceForGrade(item.readingSentence, {
      learnerGrade: item.grade,
      mode: 'reading',
    });
    const targetTokens = tokenized.tokens.filter((t) => t.kind === 'target_reading');

    assert.equal(
      targetTokens.length,
      1,
      `${item.id} readingSentence must have strictly 1 target_reading token (got ${targetTokens.length})`
    );
    assert.equal(
      targetTokens[0].surface,
      prompt.targetSurface,
      `${item.id} target_reading surface (${targetTokens[0].surface}) must match prompt.targetSurface (${prompt.targetSurface})`
    );
    assert.equal(
      targetTokens[0].reading,
      prompt.expectedReading,
      `${item.id} target_reading reading (${targetTokens[0].reading}) must match prompt.expectedReading (${prompt.expectedReading})`
    );
    assert.equal(
      prompt.distractors.includes(prompt.expectedReading),
      false,
      `${item.id} distractors must not contain expectedReading (${prompt.expectedReading})`
    );
  }
});
