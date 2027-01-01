import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CURRICULUM_ITEMS,
} from '../../src/data/curriculumItems.js';
import {
  clampElementaryGrade,
  getAllGradeSummaries,
  getKanjiMextGrade,
  getMextDatasetMeta,
  getReadingPromptForItem,
  getStrokeDataForChar,
  getWritingTargetsForItem,
  isKanjiCharacter,
  isValidElementaryGrade,
  parseStrictInteger,
} from '../../src/domain/curriculum.js';
import {
  extractLeadingWritingParticle,
  tokenizeSentenceForGrade,
} from '../../src/domain/furiganaTokenizer.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import {
  buildKanjiCoverage,
} from '../../src/domain/kanjiCoverage.js';
import {
  activateChoiceHint,
  advanceToNextItem,
  createInitialAppState,
} from '../../src/domain/sessionEngine.js';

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

test('All curriculum items strictly obey MEXT 2020 grades, cover 100% of ALL 1,026 G1–G6 MEXT kanji, have KanjiVG strokes, and have zero bare kanji', () => {
  assert.ok(CURRICULUM_ITEMS.length >= 1678, `Expected >= 1678 curriculum items, got ${CURRICULUM_ITEMS.length}`);

  const seenIds = new Set();
  for (const item of CURRICULUM_ITEMS) {
    assert.equal(seenIds.has(item.id), false, `Duplicate curriculum item id: ${item.id}`);
    seenIds.add(item.id);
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

  // Verify 100% MEXT 2020 coverage across ALL Grades 1–6 (80+160+200+202+193+191 = 1,026 kanji!)
  const coverage = buildKanjiCoverage(createInitialAppState());
  assert.equal(coverage.totals.mextTotal, 1026);
  assert.equal(coverage.totals.inCurriculumCount, 1026, 'All 1,026 MEXT elementary kanji must be in curriculum');
  const expectedMextByGrade = { 1: 80, 2: 160, 3: 200, 4: 202, 5: 193, 6: 191 };
  for (const [gStr, expectedCount] of Object.entries(expectedMextByGrade)) {
    const grade = Number(gStr);
    const gradeCov = coverage.byGrade[grade];
    assert.equal(gradeCov.mextTotal, expectedCount, `Grade ${grade} mextTotal`);
    assert.equal(
      gradeCov.inCurriculumCount,
      expectedCount,
      `Grade ${grade} must cover 100% (${expectedCount}/${expectedCount}) of MEXT kanji (got ${gradeCov.inCurriculumCount})`
    );
    const withOn = gradeCov.kanji.filter((e) => e.onyomiHasItems).length;
    const withKun = gradeCov.kanji.filter((e) => e.kunyomiHasItems).length;
    assert.ok(withOn >= Math.floor(expectedCount * 0.95), `Grade ${grade} On-yomi coverage too low: ${withOn}/${expectedCount}`);
    assert.ok(withKun >= Math.floor(expectedCount * 0.68), `Grade ${grade} Kun-yomi coverage too low: ${withKun}/${expectedCount}`);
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
  assert.ok(CURRICULUM_ITEMS.length >= 1678);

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
    for (const accepted of prompt.acceptedReadings) {
      assert.equal(
        prompt.distractors.includes(accepted),
        false,
        `${item.id} distractors must not contain any acceptedReading (${accepted})`
      );
    }
  }
});

test('QA-015: Core 72 session items AND all expanded curriculum items keep targetSurface, targetReading, kanjiNotes, boxes, and KanjiVG strokes strictly aligned', () => {
  assert.ok(CURRICULUM_ITEMS.length >= 1678);

  // Verify every single item across the entire expanded curriculum directly
  for (const item of CURRICULUM_ITEMS) {
    if (item.id.includes('-exp-')) {
      assert.ok(
        item.readingKind === 'on' || item.readingKind === 'kun',
        `${item.id}: expansion item must declare readingKind ('on' | 'kun'), got ${item.readingKind}`
      );
    }

    const prompt = getReadingPromptForItem(item);
    assert.ok(Array.isArray(item.distractorReadings) && item.distractorReadings.length >= 3, `${item.id} has >= 3 distractors`);
    const uniqueDistractors = new Set(item.distractorReadings);
    assert.equal(uniqueDistractors.size, item.distractorReadings.length, `${item.id} distractors are unique`);
    for (const d of item.distractorReadings) {
      assert.match(d, /^[ぁ-ゖー]+$/, `${item.id} distractor '${d}' must be pure hiragana`);
      assert.equal(prompt.acceptedReadings.includes(d), false, `${item.id} distractor '${d}' collides with accepted reading`);
    }

    for (const ch of item.targetKanji) {
      const strokeObj = getStrokeDataForChar(ch);
      assert.ok(
        strokeObj && strokeObj.strokeCount >= 1 && Array.isArray(strokeObj.strokes) && strokeObj.strokes.length === strokeObj.strokeCount,
        `${item.id}: targetKanji "${ch}" must exist in kanjiStrokes.json with authentic strokes`
      );
    }

    const rTok = tokenizeSentenceForGrade(item.readingSentence, { learnerGrade: item.grade, mode: 'reading' });
    const rTargets = rTok.tokens.filter((t) => t.kind === 'target_reading');
    assert.equal(rTargets.length, 1, `${item.id} must have exactly 1 target_reading token`);

    const wTok = tokenizeSentenceForGrade(item.writingSentence, { learnerGrade: item.grade, mode: 'writing' });
    const wTargets = wTok.tokens.filter((t) => t.kind === 'target_writing');
    assert.ok(wTargets.length >= 1, `${item.id} must have >= 1 target_writing token`);
    const totalSlots = wTargets.reduce((sum, t) => sum + t.slotCount, 0);
    const writeTargets = getWritingTargetsForItem(item);
    assert.equal(
      writeTargets.length,
      totalSlots,
      `${item.id} writing targets (${writeTargets.length}) must match inline writing slots (${totalSlots})`
    );
    const writingSurfaceKanji = wTargets.flatMap((t) => [...t.surface].filter(isKanjiCharacter));
    assert.deepEqual(
      writingSurfaceKanji,
      writeTargets.map((t) => t.char),
      `${item.id} writing surface kanji must match writingTargets in exact order`
    );
    assert.ok(Array.isArray(item.kanjiNotes) && item.kanjiNotes.length >= 1, `${item.id} has kanjiNotes`);
    for (const t of writeTargets) {
      assert.ok(
        item.kanjiNotes.some((n) => n.char === t.char),
        `${item.id} kanjiNotes must include writing target "${t.char}"`
      );
    }
  }

  let checkedReading = 0;
  let checkedWriting = 0;
  const cardsByModeAndId = new Map();

  for (let grade = 1; grade <= 6; grade += 1) {
    for (const mode of ['reading', 'writing']) {
      let state = createInitialAppState({ grade, mode });
      while (!state.session.finished) {
        const payload = buildSduiPayload(state);
        const card = payload.card;
        assert.ok(card, `Grade ${grade} ${mode} card must exist`);
        cardsByModeAndId.set(`${mode}:${card.itemId}`, card);

        const item = CURRICULUM_ITEMS.find((it) => it.id === card.itemId);
        assert.ok(item, `Item ${card.itemId} exists`);

        // Verify every target kanji in item.targetKanji exists in kanjiStrokes.json
        for (const ch of item.targetKanji) {
          const strokeObj = getStrokeDataForChar(ch);
          assert.ok(
            strokeObj && strokeObj.strokeCount >= 1 && Array.isArray(strokeObj.strokes) && strokeObj.strokes.length === strokeObj.strokeCount,
            `${item.id}: targetKanji "${ch}" must exist in kanjiStrokes.json with authentic strokes`
          );
        }

        if (mode === 'reading') {
          checkedReading += 1;
          const ex = card.readingExercise;
          assert.ok(ex, `${item.id} has readingExercise`);
          assert.equal(card.targetSurface, ex.targetSurface, `${item.id} Reading targetSurface matches readingExercise`);
          assert.equal(card.targetReading, ex.expectedReading, `${item.id} Reading targetReading matches readingExercise`);
          assert.equal(card.hint.targetSurface, ex.targetSurface);
          assert.equal(card.hint.targetReading, ex.expectedReading);

          const expectedReadingKanji = [...new Set([...card.targetSurface].filter(isKanjiCharacter))];
          assert.deepEqual(
            card.kanjiNotes.map((n) => n.char),
            expectedReadingKanji,
            `${item.id} Reading kanjiNotes must strictly match active reading target kanji`
          );
          for (const ch of expectedReadingKanji) {
            const strokeObj = getStrokeDataForChar(ch);
            assert.ok(strokeObj && strokeObj.strokeCount >= 1, `${item.id} Reading target "${ch}" exists in kanjiStrokes.json`);
          }
        } else {
          checkedWriting += 1;
          const ex = card.writingExercise;
          assert.ok(ex, `${item.id} has writingExercise`);

          const writingTokens = card.sentence.tokens.filter((t) => t.kind === 'target_writing');
          assert.ok(writingTokens.length >= 1, `${item.id} has at least 1 target_writing token`);

          const totalSlotCount = writingTokens.reduce((sum, t) => sum + t.slotCount, 0);
          assert.equal(
            ex.boxes.length,
            totalSlotCount,
            `${item.id} Writing boxes.length (${ex.boxes.length}) must equal sum(target_writing.slotCount) (${totalSlotCount})`
          );
          assert.equal(
            card.kanjiNotes.length,
            ex.boxes.length,
            `${item.id} Writing kanjiNotes.length must match boxes.length`
          );
          assert.deepEqual(
            card.kanjiNotes.map((n) => n.char),
            ex.boxes.map((b) => b.char),
            `${item.id} Writing kanjiNotes chars must match box chars in order`
          );

          const expectedWritingReading = writingTokens.map((t) => t.reading).join('・');
          const expectedWritingSurface = writingTokens.map((t) => t.surface).join('・');
          assert.equal(
            card.targetReading,
            expectedWritingReading,
            `${item.id} Writing targetReading must match inline target_writing slot readings`
          );
          assert.equal(
            card.targetSurface,
            expectedWritingSurface,
            `${item.id} Writing targetSurface must match inline target_writing slot surfaces`
          );
          assert.deepEqual(
            [...card.targetSurface].filter(isKanjiCharacter),
            ex.boxes.map((b) => b.char),
            `${item.id} Writing targetSurface kanji must match box characters`
          );

          for (const box of ex.boxes) {
            const strokeObj = getStrokeDataForChar(box.char);
            assert.ok(
              strokeObj && strokeObj.strokeCount >= 1 && box.strokeCount === strokeObj.strokeCount,
              `${item.id} Writing box "${box.char}" must exist in kanjiStrokes.json`
            );
          }
        }

        state = advanceToNextItem(state);
      }
    }
  }

  assert.equal(checkedReading, 72);
  assert.equal(checkedWriting, 72);

  // Explicit regression checks on previously contradictory items (g1-04, g1-07, g2-04, g2-06, g2-10)
  const g104W = cardsByModeAndId.get('writing:g1-04');
  assert.equal(g104W.targetSurface, '山川');
  assert.equal(g104W.targetReading, 'やまかわ');
  assert.deepEqual(g104W.writingExercise.boxes.map((b) => b.char), ['山', '川']);

  const g107W = cardsByModeAndId.get('writing:g1-07');
  assert.equal(g107W.targetSurface, '森林');
  assert.equal(g107W.targetReading, 'しんりん');
  assert.deepEqual(g107W.writingExercise.boxes.map((b) => b.char), ['森', '林']);

  const g204R = cardsByModeAndId.get('reading:g2-04');
  assert.equal(g204R.targetSurface, '春');
  assert.equal(g204R.targetReading, 'はる');
  assert.equal(g204R.targetMeaningEn, 'spring');
  assert.deepEqual(g204R.kanjiNotes.map((n) => n.char), ['春']);

  const g204W = cardsByModeAndId.get('writing:g2-04');
  assert.equal(g204W.targetSurface, '春・夏');
  assert.equal(g204W.targetReading, 'はる・なつ');
  assert.equal(g204W.targetMeaningEn, 'spring · summer');
  assert.deepEqual(g204W.kanjiNotes.map((n) => n.char), ['春', '夏']);

  const g206R = cardsByModeAndId.get('reading:g2-06');
  assert.equal(g206R.targetSurface, '友');
  assert.equal(g206R.targetReading, 'とも');
  assert.equal(g206R.targetMeaningEn, 'friend (in 友だち)');
  const g206W = cardsByModeAndId.get('writing:g2-06');
  assert.equal(g206W.targetSurface, '友');
  assert.equal(g206W.targetReading, 'とも');
  assert.equal(g206W.targetMeaningEn, 'friend (in 友だち)');

  const g210R = cardsByModeAndId.get('reading:g2-10');
  assert.equal(g210R.targetSurface, '星空');
  assert.equal(g210R.targetReading, 'ほしぞら');
  assert.equal(g210R.targetMeaningEn, 'starry sky');
  assert.deepEqual(g210R.kanjiNotes.map((n) => n.char), ['星', '空']);

  const g210W = cardsByModeAndId.get('writing:g2-10');
  assert.equal(g210W.targetSurface, '星空');
  assert.equal(g210W.targetReading, 'ほしぞら');
  assert.equal(g210W.targetMeaningEn, 'starry sky');
  assert.deepEqual(g210W.kanjiNotes.map((n) => n.char), ['星', '空']);
  assert.deepEqual(g210W.writingExercise.boxes.map((b) => b.char), ['星', '空']);
});

test('QA-016: Curriculum items enforce Japanese linguistic and kokugo pedagogy accuracy (g2-10, g6-12, g1-04, g1-05, g6-11)', () => {
  const byId = new Map(CURRICULUM_ITEMS.map((item) => [item.id, item]));

  // 1. g2-10: authentic Grade 2 compound 星空 (ほしぞら) with no overrides
  const g210 = byId.get('g2-10');
  assert.equal(g210.vocab, '星空');
  assert.equal(g210.reading, 'ほしぞら');
  assert.deepEqual(g210.targetKanji, ['星', '空']);
  assert.equal(g210.readingTargetOverride, undefined);
  assert.equal(g210.readingOverride, undefined);
  assert.equal(g210.distractorOverride, undefined);
  assert.equal(g210.writingTargetOverride, undefined);
  assert.ok(getStrokeDataForChar('星')?.strokeCount > 0);
  assert.ok(getStrokeDataForChar('空')?.strokeCount > 0);

  // 2. g6-12 (俳句): uses authentic haiku counter いっく (plain kana to avoid leaking 句), never tanka counter 一首
  const g612 = byId.get('g6-12');
  assert.ok(g612.writingSentence.includes('いっく'));
  assert.equal(g612.writingSentence.includes('一首'), false);

  // 3. g1-04 (山川): accepts やまかわ, さんせん, and やまがわ; neither さんせん nor やまがわ is a distractor
  const g104 = byId.get('g1-04');
  const g104Prompt = getReadingPromptForItem(g104);
  assert.equal(g104Prompt.expectedReading, 'やまかわ');
  assert.deepEqual(g104Prompt.acceptedReadings, ['やまかわ', 'さんせん', 'やまがわ']);
  assert.equal(g104Prompt.distractors.includes('さんせん'), false);
  assert.equal(g104Prompt.distractors.includes('やまがわ'), false);

  // 4. g1-05 (青空): intransitive うかぶ takes particle に, not を
  const g105 = byId.get('g1-05');
  assert.ok(g105.writingSentence.includes('[[{青空|あおぞら}]]にゆっくりうかんでいます'));
  assert.equal(g105.writingSentence.includes('[[{青空|あおぞら}]]を'), false);

  // 5. g6-11 (推理): natural Japanese clause だれが犯人かを推理しました
  const g611 = byId.get('g6-11');
  assert.ok(g611.writingSentence.includes('だれが{犯人|はんにん}かを[[{推理|すいり}]]しました。'));
  assert.equal(g611.writingSentence.includes('{犯人|はんにん}のだれかを'), false);
});

test('QA-036: g2-09 (海風) accepts both うみかぜ and かいふう and excludes かいふう from distractors', () => {
  const g209 = CURRICULUM_ITEMS.find((item) => item.id === 'g2-09');
  assert.ok(g209);
  assert.equal(g209.vocab, '海風');

  const prompt = getReadingPromptForItem(g209);
  assert.equal(prompt.expectedReading, 'うみかぜ');
  assert.deepEqual(prompt.acceptedReadings, ['うみかぜ', 'かいふう']);
  assert.deepEqual(prompt.distractors, ['かいかぜ', 'うみふう', 'やまかぜ']);
  assert.equal(prompt.distractors.includes('かいふう'), false);

  let state = createInitialAppState({ grade: 2, mode: 'reading' });
  while (state.session.queueItemIds[state.session.currentIndex] !== 'g2-09') {
    state = advanceToNextItem(state);
  }
  const payload = buildSduiPayload(activateChoiceHint(state));
  assert.equal(payload.card.itemId, 'g2-09');
  assert.equal(payload.card.readingExercise.choices.length, 4);
  assert.equal(payload.card.readingExercise.choices.includes('うみかぜ'), true);
  assert.equal(payload.card.readingExercise.choices.includes('かいふう'), false);
});

test('QA-042: g1-04 (山川) accepts やまかわ, さんせん, and やまがわ while excluding やまがわ from 4-choice distractors', () => {
  const g104 = CURRICULUM_ITEMS.find((item) => item.id === 'g1-04');
  assert.ok(g104);
  assert.equal(g104.vocab, '山川');

  const prompt = getReadingPromptForItem(g104);
  assert.equal(prompt.expectedReading, 'やまかわ');
  assert.deepEqual(prompt.acceptedReadings, ['やまかわ', 'さんせん', 'やまがわ']);
  assert.deepEqual(prompt.distractors, ['やません', 'かわやま', 'さんかわ']);
  assert.equal(prompt.distractors.includes('やまがわ'), false);
  assert.equal(prompt.distractors.includes('さんせん'), false);

  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  while (state.session.queueItemIds[state.session.currentIndex] !== 'g1-04') {
    state = advanceToNextItem(state);
  }
  const payload = buildSduiPayload(activateChoiceHint(state));
  assert.equal(payload.card.itemId, 'g1-04');
  assert.equal(payload.card.readingExercise.choices.length, 4);
  assert.equal(payload.card.readingExercise.choices.includes('やまかわ'), true);
  assert.equal(payload.card.readingExercise.choices.includes('やまがわ'), false);
  assert.equal(payload.card.readingExercise.choices.includes('さんせん'), false);
  assert.equal(payload.card.readingExercise.choices.includes('やません'), true);
});

test('QA-037: g4-06 (沖縄) accurately describes 三線 as a traditional instrument (楽器) with valid Grade 4 furigana and zero target leaks', () => {
  const g406 = CURRICULUM_ITEMS.find((item) => item.id === 'g4-06');
  assert.ok(g406);
  assert.equal(g406.vocab, '沖縄');
  assert.equal(g406.grade, 4);

  // Accurate pedagogy & translation: 三線 is a traditional instrument (楽器), not traditional music (音楽)
  assert.equal(g406.writingSentence.includes('{伝統|でんとう}{楽器|がっき}である{三線|さんしん}'), true);
  assert.equal(g406.writingSentence.includes('{音楽|おんがく}'), false);
  assert.match(g406.writingSentenceEn, /traditional instrument/i);
  assert.doesNotMatch(g406.writingSentenceEn, /traditional music/i);

  // Zero writing target kanji leaks outside [[...]]
  const outsideTarget = g406.writingSentence.replace(/\[\[[^\]]*\]\]/g, '');
  assert.equal(outsideTarget.includes('沖'), false);
  assert.equal(outsideTarget.includes('縄'), false);

  // Zero bare unannotated kanji
  const stripped = g406.writingSentence.replace(/\[\[|\]]/g, '').replace(/\{[^|}]+\|[^}]+\}/g, '');
  assert.deepEqual([...stripped].filter(isKanjiCharacter), []);

  // Exact MEXT grades & Grade 4 furigana segmentation
  assert.equal(getKanjiMextGrade('楽'), 2);
  assert.equal(getKanjiMextGrade('器'), 4);
  const tokenized = tokenizeSentenceForGrade(g406.writingSentence, {
    learnerGrade: 4,
    mode: 'writing',
    revealTarget: false,
  });
  const bySurface = Object.fromEntries(tokenized.tokens.filter((t) => t.surface).map((t) => [t.surface, t]));
  assert.equal(bySurface['沖縄'].kind, 'target_writing');
  assert.equal(bySurface['沖縄'].slotCount, 2);
  assert.equal(bySurface['伝統'].requiredGrade, 5);
  assert.equal(bySurface['伝統'].showFurigana, true);
  assert.equal(bySurface['楽器'].requiredGrade, 4);
  assert.equal(bySurface['楽器'].showFurigana, false);
  assert.equal(bySurface['楽器'].reading, 'がっき');
});

test('QA-018: Writing sentences never leak target kanji outside [[...]] target spans across all curriculum items', () => {
  assert.ok(CURRICULUM_ITEMS.length >= 1678);

  for (const item of CURRICULUM_ITEMS) {
    const remainingSentence = item.writingSentence.replace(/\[\[[^\]]*\]\]/g, '');
    const targetChars = new Set([
      ...item.targetKanji,
      ...getWritingTargetsForItem(item).map((t) => t.char),
    ]);

    for (const ch of targetChars) {
      assert.equal(
        remainingSentence.includes(ch),
        false,
        `${item.id}.writingSentence leaks target kanji "${ch}" outside [[...]]: ${item.writingSentence}`
      );
    }
  }

  // Targeted regression checks for QA-018 fixes
  const byId = new Map(CURRICULUM_ITEMS.map((item) => [item.id, item]));
  assert.equal(
    byId.get('g5-09').writingSentence,
    '{古|ふる}い{木|き}の{橋|はし}の[[{構造|こうぞう}]]をスケッチして{調|しら}べました。'
  );
  assert.equal(
    byId.get('g6-12').writingSentence,
    '{夏|なつ}の{夕立|ゆうだち}をテーマにして[[{俳句|はいく}]]をいっくよみました。'
  );
  assert.ok(byId.get('g3-09').writingSentence.includes('{十|じゅっ}こありました。'));
});

test('QA-018: All ruby {surface|reading} spans across all curriculum sentences contain strictly kanji (or 々) with zero okurigana', () => {
  assert.ok(CURRICULUM_ITEMS.length >= 1678);

  const rubyPattern = /\{([^|{}]+)\|([^|{}]+)\}/g;
  let totalRubySpans = 0;

  for (const item of CURRICULUM_ITEMS) {
    for (const field of ['readingSentence', 'writingSentence']) {
      const sentence = item[field];
      const matches = [...sentence.matchAll(rubyPattern)];
      assert.ok(matches.length >= 1, `${item.id}.${field} has ruby spans`);

      for (const [, surface, reading] of matches) {
        totalRubySpans += 1;
        assert.ok(surface.length >= 1, `${item.id}.${field} ruby surface non-empty`);
        assert.ok(reading.length >= 1, `${item.id}.${field} ruby reading non-empty`);

        for (const ch of surface) {
          assert.equal(
            isKanjiCharacter(ch) || ch === '々',
            true,
            `${item.id}.${field} ruby span {${surface}|${reading}} contains non-kanji character "${ch}"`
          );
        }
      }
    }
  }

  assert.ok(totalRubySpans > 0);

  // Regression check for g3-04 okurigana fix
  const g304 = CURRICULUM_ITEMS.find((item) => item.id === 'g3-04');
  assert.ok(g304.writingSentence.includes('{調|しら}べたこと'));
  assert.equal(g304.writingSentence.includes('{調べ|しらべ}'), false);
});

test('QA-021: extractLeadingWritingParticle groups standalone/non-hiragana-followed particles and never slices mid-word into hiragana', () => {
  // Standalone short & compound particles
  for (const p of ['まで', 'から', 'には', 'では', 'にも', 'でも', 'とは', 'を', 'に', 'で', 'が', 'は', 'の', 'へ', 'と']) {
    assert.deepEqual(
      extractLeadingWritingParticle(p),
      { particle: p, rest: '' },
      `Standalone particle "${p}" must be extracted cleanly`
    );
  }

  // Particles immediately followed by non-hiragana (punctuation, katakana, space)
  assert.deepEqual(extractLeadingWritingParticle('で、'), { particle: 'で', rest: '、' });
  assert.deepEqual(extractLeadingWritingParticle('を。'), { particle: 'を', rest: '。' });
  assert.deepEqual(extractLeadingWritingParticle('には、'), { particle: 'には', rest: '、' });
  assert.deepEqual(extractLeadingWritingParticle('をカードに'), { particle: 'を', rest: 'カードに' });
  assert.deepEqual(extractLeadingWritingParticle('まで '), { particle: 'まで', rest: ' ' });

  // Multi-hiragana words / auxiliaries must NEVER be sliced mid-word
  const neverSlice = [
    'です。',
    'でした。',
    'でしょう',
    'できました',
    'だち',
    'たち',
    'はじめる',
    'からだ',
    'のぼり',
    'までに',
    'にはじめ',
  ];
  for (const word of neverSlice) {
    assert.deepEqual(
      extractLeadingWritingParticle(word),
      { particle: '', rest: word },
      `"${word}" must never be sliced mid-word`
    );
  }

  // Empty / non-string guard
  assert.deepEqual(extractLeadingWritingParticle(''), { particle: '', rest: '' });
  assert.deepEqual(extractLeadingWritingParticle(null), { particle: '', rest: '' });
  assert.deepEqual(extractLeadingWritingParticle(undefined), { particle: '', rest: '' });
});

test('QA-023: getKanjiMextGrade and getStrokeDataForChar reject Object.prototype keys and non-strings', () => {
  const protoKeys = ['toString', 'valueOf', 'constructor', 'hasOwnProperty', '__proto__'];

  for (const key of protoKeys) {
    assert.equal(
      getKanjiMextGrade(key),
      null,
      `getKanjiMextGrade('${key}') must return null (no prototype lookup)`
    );
    assert.equal(
      getStrokeDataForChar(key),
      null,
      `getStrokeDataForChar('${key}') must return null (no prototype lookup)`
    );
  }

  for (const nonString of [null, undefined, 0, 123, {}, []]) {
    assert.equal(getKanjiMextGrade(nonString), null);
    assert.equal(getStrokeDataForChar(nonString), null);
  }

  // Sanity check valid lookups still succeed
  assert.equal(getKanjiMextGrade('学'), 1);
  assert.equal(getStrokeDataForChar('学')?.strokeCount, 8);
});

test('QA-027: parseStrictInteger, isValidElementaryGrade, and clampElementaryGrade strictly reject booleans, arrays, objects, blanks, and floats', () => {
  // Valid integers and digit strings
  assert.equal(parseStrictInteger(3), 3);
  assert.equal(parseStrictInteger('3'), 3);
  assert.equal(parseStrictInteger(' 6 '), 6);
  assert.equal(isValidElementaryGrade(3), true);
  assert.equal(isValidElementaryGrade('3'), true);
  assert.equal(isValidElementaryGrade(' 3 '), true);
  assert.equal(clampElementaryGrade(4), 4);
  assert.equal(clampElementaryGrade('5'), 5);

  // Invalid coerced types must be strictly rejected
  const invalidValues = [
    true,
    false,
    [3],
    [],
    {},
    null,
    undefined,
    '',
    '   ',
    1.5,
    '1.5',
    '-1',
    '3abc',
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];

  for (const val of invalidValues) {
    assert.equal(
      Number.isNaN(parseStrictInteger(val)),
      true,
      `parseStrictInteger(${JSON.stringify(val)}) must return NaN`
    );
    assert.equal(
      isValidElementaryGrade(val),
      false,
      `isValidElementaryGrade(${JSON.stringify(val)}) must return false`
    );
    assert.equal(
      clampElementaryGrade(val),
      1,
      `clampElementaryGrade(${JSON.stringify(val)}) must fall back to grade 1`
    );
  }
});
