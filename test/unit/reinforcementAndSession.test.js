import test from 'node:test';
import assert from 'node:assert/strict';
import { getReadingPromptForItem, getStrokeDataForChar } from '../../src/domain/curriculum.js';
import {
  createEmptyLearningBank,
  getActiveBankEntries,
  GRADUATION_CLEAN_STREAK,
  recordLearningEvent,
} from '../../src/domain/reinforcementEngine.js';
import {
  activateChoiceHint,
  activateHint,
  advanceToNextItem,
  buildReadingIncorrectFeedback,
  createInitialAppState,
  getCurrentSessionItem,
  giveUpCurrentItem,
  isAttemptResolved,
  isReadingIncorrectFeedback,
  normalizeJapaneseReading,
  skipCurrentItem,
  startSession,
  submitReadingAnswer,
  submitWritingAttempt,
} from '../../src/domain/sessionEngine.js';
import { evaluateKanjiHandwriting, parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';

test('reinforcementEngine tracks Hint/GiveUp/Skip independently per mode and graduates after 2 clean recalls', () => {
  let bank = createEmptyLearningBank();

  // Clean correct on unseen item does not clutter bank
  bank = recordLearningEvent(bank, { itemId: 'g1-01', mode: 'reading', grade: 1, outcome: 'clean_correct' });
  assert.equal(getActiveBankEntries(bank).length, 0);

  // Hint in Reading and Give Up in Writing create separate entries
  bank = recordLearningEvent(bank, { itemId: 'g1-01', mode: 'reading', grade: 1, outcome: 'hint_used' });
  bank = recordLearningEvent(bank, { itemId: 'g1-01', mode: 'writing', grade: 1, outcome: 'gave_up' });
  bank = recordLearningEvent(bank, { itemId: 'g1-02', mode: 'reading', grade: 1, outcome: 'skipped' });

  const active = getActiveBankEntries(bank);
  assert.equal(active.length, 3);
  // Give-up has highest priority (40+20=60) > skipped (30+20=50) > hint (15+20=35)
  assert.equal(active[0].key, 'writing:g1-01');
  assert.equal(active[1].key, 'reading:g1-02');
  assert.equal(active[2].key, 'reading:g1-01');

  // 1 clean recall promotes box 1 -> 2, still active
  bank = recordLearningEvent(bank, { itemId: 'g1-01', mode: 'reading', grade: 1, outcome: 'clean_correct' });
  assert.equal(bank['reading:g1-01'].status, 'active');
  assert.equal(bank['reading:g1-01'].box, 2);
  assert.equal(bank['reading:g1-01'].cleanStreak, 1);

  // 2nd consecutive clean recall graduates it out of active queue
  assert.equal(GRADUATION_CLEAN_STREAK, 2);
  bank = recordLearningEvent(bank, { itemId: 'g1-01', mode: 'reading', grade: 1, outcome: 'clean_correct' });
  assert.equal(bank['reading:g1-01'].status, 'graduated');
  assert.equal(getActiveBankEntries(bank, { mode: 'reading' }).length, 1);
  // Writing entry for same item remains active!
  assert.equal(bank['writing:g1-01'].status, 'active');
});

test('strokeMatcher passes accurate KanjiVG-aligned handwriting and rejects empty or wrong strokes', () => {
  const gaku = getStrokeDataForChar('学');
  assert.ok(gaku && gaku.strokeCount === 8);

  // Simulate accurate learner drawing with slight natural jitter
  const goodStrokes = gaku.strokes.map((s) =>
    parseSvgPathToPoints(s.d).map((pt) => ({ x: pt.x + 1.2, y: pt.y - 0.8 }))
  );
  const passRes = evaluateKanjiHandwriting(goodStrokes, gaku);
  assert.equal(passRes.passed, true);
  assert.ok(passRes.score >= 80, `Expected high score >= 80, got ${passRes.score}`);
  assert.equal(passRes.strokeCountMatch, true);

  // Empty canvas fails
  const emptyRes = evaluateKanjiHandwriting([], gaku);
  assert.equal(emptyRes.passed, false);
  assert.equal(emptyRes.score, 0);

  // Single random diagonal line fails for 8-stroke kanji
  const singleLine = [[{ x: 10, y: 10 }, { x: 90, y: 90 }]];
  const wrongRes = evaluateKanjiHandwriting(singleLine, gaku);
  assert.equal(wrongRes.passed, false);
  assert.equal(wrongRes.userStrokeCount, 1);
  assert.equal(wrongRes.expectedStrokeCount, 8);
});

test('sessionEngine runs full Reading & Writing flows with Hint, Give Up stroke demo, Skip & Reinforcement Bank', () => {
  assert.equal(normalizeJapaneseReading(' ガッコウ '), 'がっこう');

  // Reading flow: Hint + Correct queues into Learning Bank
  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  const first = getCurrentSessionItem(state);
  assert.equal(first.id, 'g1-01');

  state = activateHint(state);
  assert.equal(state.session.attempt.hintVisible, true);
  assert.equal(state.learningBank['reading:g1-01'].hintCount, 1);

  state = submitReadingAnswer(state, 'ガッコウ');
  assert.equal(state.session.attempt.status, 'correct');
  // Because Hint was used, item stays active in Learning Bank!
  assert.equal(state.learningBank['reading:g1-01'].status, 'active');

  // Advance, then Give Up on g1-02
  state = advanceToNextItem(state);
  assert.equal(getCurrentSessionItem(state).id, 'g1-02');
  state = giveUpCurrentItem(state);
  assert.equal(state.session.attempt.status, 'gave_up');
  assert.equal(state.learningBank['reading:g1-02'].giveUpCount, 1);

  // Advance, then Skip g1-03
  state = advanceToNextItem(state);
  assert.equal(getCurrentSessionItem(state).id, 'g1-03');
  state = skipCurrentItem(state);
  assert.equal(state.learningBank['reading:g1-03'].skipCount, 1);
  assert.equal(getCurrentSessionItem(state).id, 'g1-04');

  // Start Reinforcement Reading session — priority order puts giveUp (g1-02) first!
  state = startSession(state, { source: 'reinforcement', mode: 'reading' });
  assert.equal(state.session.source, 'reinforcement');
  assert.deepEqual(state.session.queueItemIds, ['g1-02', 'g1-03', 'g1-01']);

  // Writing flow: Give Up reveals Stroke-by-Stroke Order Demo & queues into Writing Bank
  state = startSession(state, { source: 'curriculum', grade: 1, mode: 'writing' });
  const wItem = getCurrentSessionItem(state);
  assert.equal(wItem.id, 'g1-01');

  state = giveUpCurrentItem(state);
  assert.equal(state.session.attempt.showStrokeOrderDemo, true);
  assert.equal(state.session.attempt.hintVisible, true);
  assert.equal(state.learningBank['writing:g1-01'].giveUpCount, 1);

  // Writing submission with accurate KanjiVG strokes passes cleanly on next item
  state = advanceToNextItem(state);
  const w2 = getCurrentSessionItem(state); // g1-02: 先生
  const strokesBox0 = getStrokeDataForChar('先').strokes.map((s) => parseSvgPathToPoints(s.d));
  const strokesBox1 = getStrokeDataForChar('生').strokes.map((s) => parseSvgPathToPoints(s.d));
  state = submitWritingAttempt(state, { boxStrokes: [strokesBox0, strokesBox1] });
  assert.equal(state.session.attempt.status, 'correct');
  assert.equal(state.masteredIds[`writing:${w2.id}`], true);
});

test('QA-001: Reading mode is typing-first with independent 4-Choice Hint that records to Learning Bank', () => {
  // 1. Clean typed answer without hints masters item and does not add to Learning Bank
  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  assert.equal(state.session.attempt.choiceHintVisible, false);
  assert.equal(state.session.attempt.hintVisible, false);
  assert.equal(state.session.attempt.usedHint, false);

  state = submitReadingAnswer(state, 'がっこう');
  assert.equal(state.session.attempt.status, 'correct');
  assert.equal(state.masteredIds['reading:g1-01'], true);
  assert.equal(state.session.cleanCorrectCount, 1);
  assert.equal(getActiveBankEntries(state.learningBank).length, 0);

  // Post-resolution: activating English Hint reveals translation without penalty; 4-Choice Hint stays a no-op
  state = activateHint(state);
  assert.equal(state.session.attempt.hintVisible, true);
  assert.equal(state.session.attempt.usedHint, false);
  assert.equal(state.session.attempt.recordedInBank, false);
  assert.equal(state.session.hintedCount, 0);
  assert.equal(getActiveBankEntries(state.learningBank).length, 0);
  assert.equal(activateChoiceHint(state), state);

  // 2. Next item: activating 4-Choice Hint reveals choices & logs to Learning Bank, without revealing English Hint
  state = advanceToNextItem(state);
  assert.equal(getCurrentSessionItem(state).id, 'g1-02');
  assert.equal(state.session.attempt.choiceHintVisible, false);

  state = activateChoiceHint(state);
  assert.equal(state.session.attempt.choiceHintVisible, true);
  assert.equal(state.session.attempt.recordedInBank, true);
  assert.equal(state.session.attempt.hintVisible, false);
  assert.equal(state.session.attempt.usedHint, false);
  assert.equal(state.session.hintedCount, 1);
  assert.equal(state.learningBank['reading:g1-02'].hintCount, 1);
  assert.equal(state.learningBank['reading:g1-02'].status, 'active');

  // Re-activating 4-Choice Hint is idempotent
  const afterRepeat = activateChoiceHint(state);
  assert.equal(afterRepeat, state);

  // Activating English Hint on the same item does NOT double-count bank hintCount or session hintedCount
  state = activateHint(state);
  assert.equal(state.session.attempt.hintVisible, true);
  assert.equal(state.session.attempt.choiceHintVisible, true);
  assert.equal(state.session.hintedCount, 1);
  assert.equal(state.learningBank['reading:g1-02'].hintCount, 1);

  // 3. Answering correctly after 4-Choice Hint keeps item active in Learning Bank and does not master it
  state = submitReadingAnswer(state, 'せんせい');
  assert.equal(state.session.attempt.status, 'correct');
  assert.equal(state.masteredIds['reading:g1-02'], undefined);
  assert.equal(state.session.cleanCorrectCount, 1);
  assert.equal(state.learningBank['reading:g1-02'].status, 'active');
  assert.equal(state.learningBank['reading:g1-02'].correctCount, 1);
  assert.equal(state.learningBank['reading:g1-02'].cleanStreak, 0);
  assert.equal(state.learningBank['reading:g1-02'].lastReason, 'hint_used');
  assert.match(state.session.attempt.feedbackEn, /Learning Bank/i);

  // 4. 4-Choice Hint alone (without English Hint) also keeps item active on correct answer
  state = advanceToNextItem(state);
  const item3 = getCurrentSessionItem(state);
  assert.equal(item3.id, 'g1-03');
  state = activateChoiceHint(state);
  state = submitReadingAnswer(state, getReadingPromptForItem(item3).expectedReading);
  assert.equal(state.session.attempt.status, 'correct');
  assert.equal(state.masteredIds['reading:g1-03'], undefined);
  assert.equal(state.learningBank['reading:g1-03'].status, 'active');
  assert.match(state.session.attempt.feedbackEn, /Learning Bank/i);

  // 5. activateChoiceHint is a safe no-op in Writing Mode
  const writingState = startSession(state, { source: 'curriculum', grade: 1, mode: 'writing' });
  assert.equal(activateChoiceHint(writingState), writingState);
});

test('QA-006: Reading Give Up feedback displays prompt.targetSurface for overridden and standard items (g2-04, g2-10)', () => {
  let state = createInitialAppState({ grade: 2, mode: 'reading' });

  // Advance to g2-04 (index 3)
  while (getCurrentSessionItem(state)?.id !== 'g2-04') {
    state = advanceToNextItem(state);
  }
  const g204GiveUp = giveUpCurrentItem(state);
  assert.equal(
    g204GiveUp.session.attempt.feedbackJa,
    'こたえは「はる」（春）。復習バンクに追加しました！'
  );
  assert.equal(g204GiveUp.session.attempt.feedbackJa.includes('春夏'), false);

  // Advance to g2-10 (index 9) — now authentic 星空 (ほしぞら)
  while (getCurrentSessionItem(state)?.id !== 'g2-10') {
    state = advanceToNextItem(state);
  }
  const g210GiveUp = giveUpCurrentItem(state);
  assert.equal(
    g210GiveUp.session.attempt.feedbackJa,
    'こたえは「ほしぞら」（星空）。復習バンクに追加しました！'
  );
  assert.equal(g210GiveUp.session.attempt.feedbackJa.includes('星光'), false);
});

test('QA-011: Terminal-state guards keep resolved attempts strictly idempotent and protect Learning Bank streaks & mastery', () => {
  // Helper check
  assert.equal(isAttemptResolved({ status: 'pending' }), false);
  assert.equal(isAttemptResolved({ status: 'incorrect' }), false);
  assert.equal(isAttemptResolved({ status: 'correct' }), true);
  assert.equal(isAttemptResolved({ status: 'gave_up' }), true);

  // 1. Double-submitting submitReadingAnswer on a reinforcement item is strictly idempotent
  //    (cleanCorrectCount === 1, cleanStreak === 1, NOT graduated in 1 card!)
  let seededBank = createEmptyLearningBank();
  seededBank = recordLearningEvent(seededBank, {
    itemId: 'g1-01',
    mode: 'reading',
    grade: 1,
    outcome: 'hint_used',
  });
  let reinfState = createInitialAppState({ grade: 1, mode: 'reading', learningBank: seededBank });
  reinfState = startSession(reinfState, { source: 'reinforcement', grade: 1, mode: 'reading' });
  assert.equal(getCurrentSessionItem(reinfState).id, 'g1-01');

  reinfState = submitReadingAnswer(reinfState, 'がっこう');
  assert.equal(reinfState.session.attempt.status, 'correct');
  assert.equal(reinfState.session.cleanCorrectCount, 1);
  assert.equal(reinfState.learningBank['reading:g1-01'].cleanStreak, 1);
  assert.equal(reinfState.learningBank['reading:g1-01'].status, 'active');

  const afterDoubleSubmitReading = submitReadingAnswer(reinfState, 'がっこう');
  assert.equal(afterDoubleSubmitReading, reinfState);
  assert.equal(afterDoubleSubmitReading.session.cleanCorrectCount, 1);
  assert.equal(afterDoubleSubmitReading.learningBank['reading:g1-01'].cleanStreak, 1);
  assert.equal(afterDoubleSubmitReading.learningBank['reading:g1-01'].status, 'active');
  // Even submitting a wrong answer after correct is a no-op
  assert.equal(submitReadingAnswer(reinfState, 'まちがい'), reinfState);

  // 2. submitReadingAnswer after giveUpCurrentItem is a no-op (status remains 'gave_up', masteredIds NOT set!)
  let readingGiveUpState = createInitialAppState({ grade: 1, mode: 'reading' });
  readingGiveUpState = giveUpCurrentItem(readingGiveUpState);
  assert.equal(readingGiveUpState.session.attempt.status, 'gave_up');
  assert.equal(readingGiveUpState.session.giveUpCount, 1);
  assert.equal(readingGiveUpState.masteredIds['reading:g1-01'], undefined);

  const afterSubmitPostGiveUp = submitReadingAnswer(readingGiveUpState, 'がっこう');
  assert.equal(afterSubmitPostGiveUp, readingGiveUpState);
  assert.equal(afterSubmitPostGiveUp.session.attempt.status, 'gave_up');
  assert.equal(afterSubmitPostGiveUp.masteredIds['reading:g1-01'], undefined);
  assert.equal(afterSubmitPostGiveUp.session.cleanCorrectCount, 0);
  // Repeating giveUpCurrentItem on gave_up is also a strict no-op
  assert.equal(giveUpCurrentItem(readingGiveUpState), readingGiveUpState);

  // 3. submitWritingAttempt after correct or gave_up is a no-op
  let writingBank = createEmptyLearningBank();
  writingBank = recordLearningEvent(writingBank, {
    itemId: 'g1-01',
    mode: 'writing',
    grade: 1,
    outcome: 'hint_used',
  });
  let writingState = createInitialAppState({ grade: 1, mode: 'writing', learningBank: writingBank });
  writingState = startSession(writingState, { source: 'reinforcement', grade: 1, mode: 'writing' });
  const gakuStrokes = getStrokeDataForChar('学').strokes.map((s) => parseSvgPathToPoints(s.d));
  const kouStrokes = getStrokeDataForChar('校').strokes.map((s) => parseSvgPathToPoints(s.d));

  writingState = submitWritingAttempt(writingState, { boxStrokes: [gakuStrokes, kouStrokes] });
  assert.equal(writingState.session.attempt.status, 'correct');
  assert.equal(writingState.session.cleanCorrectCount, 1);
  assert.equal(writingState.learningBank['writing:g1-01'].cleanStreak, 1);
  assert.equal(writingState.learningBank['writing:g1-01'].status, 'active');

  // Double-submit writing (both normal and selfApproved) is a strict no-op
  assert.equal(
    submitWritingAttempt(writingState, { boxStrokes: [gakuStrokes, kouStrokes] }),
    writingState
  );
  assert.equal(
    submitWritingAttempt(writingState, { boxStrokes: [gakuStrokes, kouStrokes], selfApproved: true }),
    writingState
  );
  assert.equal(writingState.learningBank['writing:g1-01'].cleanStreak, 1);
  assert.equal(writingState.learningBank['writing:g1-01'].status, 'active');

  // submitWritingAttempt after gave_up is a strict no-op
  let writingGiveUp = createInitialAppState({ grade: 1, mode: 'writing' });
  writingGiveUp = giveUpCurrentItem(writingGiveUp);
  assert.equal(writingGiveUp.session.attempt.status, 'gave_up');
  assert.equal(
    submitWritingAttempt(writingGiveUp, { boxStrokes: [gakuStrokes, kouStrokes] }),
    writingGiveUp
  );
  assert.equal(
    submitWritingAttempt(writingGiveUp, { boxStrokes: [gakuStrokes, kouStrokes], selfApproved: true }),
    writingGiveUp
  );
  assert.equal(writingGiveUp.masteredIds['writing:g1-01'], undefined);

  // 4. giveUpCurrentItem after correct is a no-op (no Learning Bank penalty!)
  let cleanReading = createInitialAppState({ grade: 1, mode: 'reading' });
  cleanReading = submitReadingAnswer(cleanReading, 'がっこう');
  assert.equal(cleanReading.session.attempt.status, 'correct');
  assert.equal(getActiveBankEntries(cleanReading.learningBank).length, 0);

  const afterGiveUpPostCorrect = giveUpCurrentItem(cleanReading);
  assert.equal(afterGiveUpPostCorrect, cleanReading);
  assert.equal(afterGiveUpPostCorrect.session.attempt.status, 'correct');
  assert.equal(afterGiveUpPostCorrect.session.giveUpCount, 0);
  assert.equal(getActiveBankEntries(afterGiveUpPostCorrect.learningBank).length, 0);

  let cleanWriting = createInitialAppState({ grade: 1, mode: 'writing' });
  cleanWriting = submitWritingAttempt(cleanWriting, { boxStrokes: [gakuStrokes, kouStrokes] });
  assert.equal(cleanWriting.session.attempt.status, 'correct');
  assert.equal(giveUpCurrentItem(cleanWriting), cleanWriting);
  assert.equal(getActiveBankEntries(cleanWriting.learningBank).length, 0);

  // 5. skipCurrentItem after correct or gave_up is a no-op (no skipped penalty logged!)
  const afterSkipReadingCorrect = skipCurrentItem(cleanReading);
  assert.equal(afterSkipReadingCorrect, cleanReading);
  assert.equal(afterSkipReadingCorrect.session.skipCount, 0);
  assert.equal(getCurrentSessionItem(afterSkipReadingCorrect).id, 'g1-01');
  assert.equal(getActiveBankEntries(afterSkipReadingCorrect.learningBank).length, 0);

  const afterSkipReadingGiveUp = skipCurrentItem(readingGiveUpState);
  assert.equal(afterSkipReadingGiveUp, readingGiveUpState);
  assert.equal(afterSkipReadingGiveUp.session.skipCount, 0);
  assert.equal(afterSkipReadingGiveUp.learningBank['reading:g1-01'].skipCount, 0);
  assert.equal(getCurrentSessionItem(afterSkipReadingGiveUp).id, 'g1-01');

  const afterSkipWritingCorrect = skipCurrentItem(cleanWriting);
  assert.equal(afterSkipWritingCorrect, cleanWriting);
  assert.equal(afterSkipWritingCorrect.session.skipCount, 0);
  assert.equal(getActiveBankEntries(afterSkipWritingCorrect.learningBank).length, 0);

  const afterSkipWritingGiveUp = skipCurrentItem(writingGiveUp);
  assert.equal(afterSkipWritingGiveUp, writingGiveUp);
  assert.equal(afterSkipWritingGiveUp.session.skipCount, 0);
  assert.equal(afterSkipWritingGiveUp.learningBank['writing:g1-01'].skipCount, 0);

  // 6. Opening English Hint after clean correct does NOT add to Learning Bank and recordedInBank === false
  const readingHintAfterClean = activateHint(cleanReading);
  assert.equal(readingHintAfterClean.session.attempt.hintVisible, true);
  assert.equal(readingHintAfterClean.session.attempt.usedHint, false);
  assert.equal(readingHintAfterClean.session.attempt.recordedInBank, false);
  assert.equal(readingHintAfterClean.session.hintedCount, 0);
  assert.equal(getActiveBankEntries(readingHintAfterClean.learningBank).length, 0);

  const writingHintAfterClean = activateHint(cleanWriting);
  assert.equal(writingHintAfterClean.session.attempt.hintVisible, true);
  assert.equal(writingHintAfterClean.session.attempt.usedHint, false);
  assert.equal(writingHintAfterClean.session.attempt.recordedInBank, false);
  assert.equal(writingHintAfterClean.session.hintedCount, 0);
  assert.equal(getActiveBankEntries(writingHintAfterClean.learningBank).length, 0);
});

test('QA-012: cross-grade reinforcement queues all grades (active grade first), respects scope=grade, and aligns SDUI furigana & completion summary', () => {
  let bank = createEmptyLearningBank();
  // Seed G5 with higher urgency (gave_up) and G1 with hint/skip to verify active-grade prioritization
  // while preserving priority ordering within each grade group
  bank = recordLearningEvent(bank, {
    itemId: 'g5-01',
    mode: 'reading',
    grade: 5,
    outcome: 'gave_up',
    nowIso: '2026-12-29T00:01:00.000Z',
  });
  bank = recordLearningEvent(bank, {
    itemId: 'g1-01',
    mode: 'reading',
    grade: 1,
    outcome: 'hint_used',
    nowIso: '2026-12-29T00:02:00.000Z',
  });
  bank = recordLearningEvent(bank, {
    itemId: 'g1-02',
    mode: 'reading',
    grade: 1,
    outcome: 'skipped',
    nowIso: '2026-12-29T00:03:00.000Z',
  });
  bank = recordLearningEvent(bank, {
    itemId: 'g5-02',
    mode: 'reading',
    grade: 5,
    outcome: 'hint_used',
    nowIso: '2026-12-29T00:04:00.000Z',
  });

  const baseState = createInitialAppState({ grade: 1, mode: 'reading', learningBank: bank });

  // Default scope='all' queues ALL 4 items across G1 + G5, prioritizing active Grade 1 first (preserving intra-group priority)
  let allScopeState = startSession(baseState, {
    source: 'reinforcement',
    grade: 1,
    mode: 'reading',
  });
  assert.equal(allScopeState.source, 'reinforcement');
  assert.equal(allScopeState.session.source, 'reinforcement');
  assert.deepEqual(allScopeState.session.queueItemIds, ['g1-02', 'g1-01', 'g5-01', 'g5-02']);

  // Explicit scope='grade' queues only Grade 1 entries
  const gradeScopeState = startSession(baseState, {
    source: 'reinforcement',
    grade: 1,
    mode: 'reading',
    scope: 'grade',
  });
  assert.equal(gradeScopeState.session.source, 'reinforcement');
  assert.deepEqual(gradeScopeState.session.queueItemIds, ['g1-02', 'g1-01']);

  // Explicit scope='grade' on an empty grade falls back cleanly to curriculum
  const emptyGradeScope = startSession(baseState, {
    source: 'reinforcement',
    grade: 3,
    mode: 'reading',
    scope: 'grade',
  });
  assert.equal(emptyGradeScope.source, 'curriculum');
  assert.equal(emptyGradeScope.session.source, 'curriculum');

  // Advance to cross-grade item g5-01 (質問) while state.grade === 1:
  // SDUI presenter must tokenize using effectiveGrade = item.grade (5), NOT stale state.grade (1)!
  allScopeState = advanceToNextItem(allScopeState); // -> g1-01
  allScopeState = advanceToNextItem(allScopeState); // -> g5-01
  assert.equal(allScopeState.grade, 1);
  assert.equal(getCurrentSessionItem(allScopeState).id, 'g5-01');

  const g5Payload = buildSduiPayload(allScopeState);
  assert.equal(g5Payload.card.itemId, 'g5-01');
  assert.equal(g5Payload.card.itemGrade, 5);
  assert.equal(g5Payload.card.sentence.effectiveGrade, 5);
  assert.equal(
    g5Payload.card.sentence.furiganaRuleLabel,
    'Auto-furigana for kanji above Grade 5 (MEXT 2020)'
  );
  // 授業 is Grade 5 (授=G5, 業=G3) -> must NOT get out-of-grade furigana when effectiveGrade=5
  assert.equal(g5Payload.card.sentence.stats.outOfGradeCount, 0);
  const jugyouToken = g5Payload.card.sentence.tokens.find((t) => t.surface === '授業');
  assert.ok(jugyouToken);
  assert.equal(jugyouToken.isOutOfGrade, false);
  assert.equal(jugyouToken.showFurigana, false);

  // Finish remaining items and verify reinforcement completion summary (must NOT say "for Grade 1")
  allScopeState = advanceToNextItem(allScopeState); // -> g5-02
  allScopeState = advanceToNextItem(allScopeState); // -> finished
  const completePayload = buildSduiPayload(allScopeState);
  assert.equal(completePayload.sessionProgress.finished, true);
  assert.equal(completePayload.sessionProgress.source, 'reinforcement');
  assert.equal(completePayload.sessionProgress.isReinforcement, true);
  assert.equal(
    completePayload.sessionProgress.completionSummaryEn,
    'Finished 4 reinforcement reading items.'
  );
  assert.equal(completePayload.sessionProgress.completionSummaryEn.includes('Grade 1'), false);
});

test('QA-014: submitWritingAttempt never throws or produces null/NaN scores for malformed boxStrokes or null options', () => {
  const writingState = createInitialAppState({ grade: 1, mode: 'writing' });
  const incompleteCases = [
    null,
    { boxStrokes: null },
    { boxStrokes: 'bad' },
    { boxStrokes: [[[null, null]]] },
    { boxStrokes: [[[{}, {}]]] },
    { boxStrokes: [[[{ x: Number.NaN, y: Number.POSITIVE_INFINITY }, { x: '1', y: 2 }]]] },
  ];

  // Purely malformed/empty payloads sanitize to 0 strokes -> safely guarded without leaking writingResult or penalizing bank
  for (const input of incompleteCases) {
    const next = submitWritingAttempt(writingState, input);
    assert.equal(next.session.attempt.status, 'pending');
    assert.equal(next.session.attempt.writingResult, null);
    assert.equal(Object.keys(next.learningBank).length, 0);
    assert.equal(JSON.stringify(next).includes('NaN'), false);
  }

  // Malformed strokes mixed with valid strokes across every box still grade cleanly with finite integer scores
  const validLine = [{ x: 20, y: 20 }, { x: 80, y: 80 }];
  const gradedNext = submitWritingAttempt(writingState, {
    boxStrokes: [
      [[null, null], [{ x: Number.NaN, y: Number.POSITIVE_INFINITY }, { x: '1', y: 2 }], validLine],
      [[{}, {}], validLine],
    ],
  });
  const result = gradedNext.session.attempt.writingResult;
  assert.ok(result);
  assert.equal(result.passed, false);
  assert.equal(Number.isInteger(result.averageScore), true);
  assert.ok(result.boxes.length >= 1);
  for (const box of result.boxes) {
    assert.equal(Number.isInteger(box.score), true);
  }
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('null'), false);
  assert.equal(serialized.includes('NaN'), false);
});

test('QA-015: Feedback banners and Learning Bank entries use active mode targetSurface/targetReading/targetMeaningEn', () => {
  // 1. g2-04 Writing Give Up uses "春・夏" (spring · summer), NEVER mismatched "春夏"
  let state = createInitialAppState({ grade: 2, mode: 'writing' });
  while (getCurrentSessionItem(state)?.id !== 'g2-04') {
    state = advanceToNextItem(state);
  }
  const g204WritingGiveUp = giveUpCurrentItem(state);
  assert.match(g204WritingGiveUp.session.attempt.feedbackJa, /「春・夏」/);
  assert.equal(g204WritingGiveUp.session.attempt.feedbackJa.includes('春夏'), false);
  assert.match(g204WritingGiveUp.session.attempt.feedbackEn, /"春・夏" \(spring · summer\)/);

  const g204Payload = buildSduiPayload(g204WritingGiveUp);
  const g204BankEntry = g204Payload.learningBank.entries.find((e) => e.key === 'writing:g2-04');
  assert.ok(g204BankEntry);
  assert.equal(g204BankEntry.vocab, '春・夏');
  assert.equal(g204BankEntry.reading, 'はる・なつ');
  assert.equal(g204BankEntry.vocabMeaningEn, 'spring · summer');

  // 2. g2-04 Writing retry-then-correct uses "春・夏" (selfApproved is removed in Track 2)
  const g204JunkStrokes = [
    [[{ x: 20, y: 20 }, { x: 80, y: 80 }]],
    [[{ x: 20, y: 20 }, { x: 80, y: 80 }]],
  ];
  const g204Failed = submitWritingAttempt(state, { boxStrokes: g204JunkStrokes });
  assert.equal(g204Failed.session.attempt.status, 'incorrect');
  const haruStrokes = getStrokeDataForChar('春').strokes.map((s) => parseSvgPathToPoints(s.d));
  const natsuStrokes = getStrokeDataForChar('夏').strokes.map((s) => parseSvgPathToPoints(s.d));
  const g204Correct = submitWritingAttempt(g204Failed, {
    boxStrokes: [haruStrokes, natsuStrokes],
  });
  assert.equal(g204Correct.session.attempt.status, 'correct');
  assert.match(g204Correct.session.attempt.feedbackJa, /「春・夏」/);
  assert.equal(g204Correct.session.attempt.feedbackJa.includes('春夏'), false);
  assert.match(g204Correct.session.attempt.feedbackEn, /"春・夏" \(spring · summer\)/);

  // 3. g2-06 Reading & Writing cleanly use "友" / "とも" (friend (in 友だち))
  let g206Read = createInitialAppState({ grade: 2, mode: 'reading' });
  while (getCurrentSessionItem(g206Read)?.id !== 'g2-06') {
    g206Read = advanceToNextItem(g206Read);
  }
  const g206ReadCorrect = submitReadingAnswer(g206Read, 'とも');
  assert.equal(g206ReadCorrect.session.attempt.status, 'correct');
  assert.match(g206ReadCorrect.session.attempt.feedbackEn, /"とも" — friend \(in 友だち\)/);

  let g206Write = createInitialAppState({ grade: 2, mode: 'writing' });
  while (getCurrentSessionItem(g206Write)?.id !== 'g2-06') {
    g206Write = advanceToNextItem(g206Write);
  }
  const g206WriteGiveUp = giveUpCurrentItem(g206Write);
  assert.match(g206WriteGiveUp.session.attempt.feedbackJa, /「友」/);
  assert.equal(g206WriteGiveUp.session.attempt.feedbackJa.includes('「友だち」'), false);

  // 4. g2-10 Writing Give Up cleanly uses "星空" (starry sky), NEVER "星光"
  let g210Write = createInitialAppState({ grade: 2, mode: 'writing' });
  while (getCurrentSessionItem(g210Write)?.id !== 'g2-10') {
    g210Write = advanceToNextItem(g210Write);
  }
  const g210GiveUp = giveUpCurrentItem(g210Write);
  assert.match(g210GiveUp.session.attempt.feedbackJa, /「星空」/);
  assert.equal(g210GiveUp.session.attempt.feedbackJa.includes('星光'), false);
  assert.match(g210GiveUp.session.attempt.feedbackEn, /"星空" \(starry sky\)/);

  // 5. g1-07 Writing cleanly uses both 森 and 林 ("森林")
  let g107Write = createInitialAppState({ grade: 1, mode: 'writing' });
  while (getCurrentSessionItem(g107Write)?.id !== 'g1-07') {
    g107Write = advanceToNextItem(g107Write);
  }
  const g107GiveUp = giveUpCurrentItem(g107Write);
  assert.match(g107GiveUp.session.attempt.feedbackJa, /「森林」/);
  const g107Payload = buildSduiPayload(g107GiveUp);
  assert.deepEqual(g107Payload.card.writingExercise.boxes.map((b) => b.char), ['森', '林']);
});

test('QA-016: g1-04 (山川) accepts both やまかわ and さんせん while excluding さんせん from 4-choice distractors', () => {
  let baseState = createInitialAppState({ grade: 1, mode: 'reading' });
  while (getCurrentSessionItem(baseState)?.id !== 'g1-04') {
    baseState = advanceToNextItem(baseState);
  }
  const g104 = getCurrentSessionItem(baseState);
  assert.equal(g104.vocab, '山川');

  // 4-Choice Hint must include やまかわ and MUST NOT include さんせん as a distractor
  const choiceHinted = activateChoiceHint(baseState);
  const payload = buildSduiPayload(choiceHinted);
  const choices = payload.card.readingExercise.choices;
  assert.equal(choices.length, 4);
  assert.equal(choices.includes('やまかわ'), true);
  assert.equal(choices.includes('さんせん'), false);

  // Primary reading やまかわ (hiragana and romaji) is accepted cleanly
  const primaryRes = submitReadingAnswer(baseState, 'やまかわ');
  assert.equal(primaryRes.session.attempt.status, 'correct');
  assert.equal(primaryRes.session.cleanCorrectCount, 1);

  const primaryRomajiRes = submitReadingAnswer(baseState, 'yamakawa');
  assert.equal(primaryRomajiRes.session.attempt.status, 'correct');

  // Valid standard alternate reading さんせん (hiragana, katakana, romaji) is also accepted cleanly
  const altHiraganaRes = submitReadingAnswer(baseState, 'さんせん');
  assert.equal(altHiraganaRes.session.attempt.status, 'correct');
  assert.equal(altHiraganaRes.session.cleanCorrectCount, 1);
  assert.match(altHiraganaRes.session.attempt.feedbackJa, /さんせん/);
  assert.match(altHiraganaRes.session.attempt.feedbackJa, /やまかわ/);

  const altRomajiRes = submitReadingAnswer(baseState, 'sansen');
  assert.equal(altRomajiRes.session.attempt.status, 'correct');

  const altKatakanaRes = submitReadingAnswer(baseState, 'サンセン');
  assert.equal(altKatakanaRes.session.attempt.status, 'correct');

  // Distractor readings are still rejected
  const wrongRes = submitReadingAnswer(baseState, 'かわやま');
  assert.equal(wrongRes.session.attempt.status, 'incorrect');
});

test('QA-036: g2-09 (海風) accepts うみかぜ/umikaze and かいふう/kaifuu while excluding かいふう from 4-choice distractors', () => {
  let baseState = createInitialAppState({ grade: 2, mode: 'reading' });
  while (getCurrentSessionItem(baseState)?.id !== 'g2-09') {
    baseState = advanceToNextItem(baseState);
  }
  const g209 = getCurrentSessionItem(baseState);
  assert.equal(g209.vocab, '海風');

  // 4-Choice Hint must include うみかぜ and MUST NOT include かいふう as a distractor
  const choiceHinted = activateChoiceHint(baseState);
  const payload = buildSduiPayload(choiceHinted);
  const choices = payload.card.readingExercise.choices;
  assert.equal(choices.length, 4);
  assert.equal(choices.includes('うみかぜ'), true);
  assert.equal(choices.includes('かいふう'), false);
  assert.equal(choices.includes('かいかぜ'), true);

  // Primary reading うみかぜ (hiragana and romaji) is accepted cleanly
  const primaryRes = submitReadingAnswer(baseState, 'うみかぜ');
  assert.equal(primaryRes.session.attempt.status, 'correct');
  assert.equal(primaryRes.session.cleanCorrectCount, 1);

  const primaryRomajiRes = submitReadingAnswer(baseState, 'umikaze');
  assert.equal(primaryRomajiRes.session.attempt.status, 'correct');

  // Valid dictionary alternate reading かいふう (hiragana, romaji, katakana) is also accepted cleanly
  const altHiraganaRes = submitReadingAnswer(baseState, 'かいふう');
  assert.equal(altHiraganaRes.session.attempt.status, 'correct');
  assert.equal(altHiraganaRes.session.cleanCorrectCount, 1);
  assert.match(altHiraganaRes.session.attempt.feedbackJa, /かいふう/);
  assert.match(altHiraganaRes.session.attempt.feedbackJa, /うみかぜ/);

  const altRomajiRes = submitReadingAnswer(baseState, 'kaifuu');
  assert.equal(altRomajiRes.session.attempt.status, 'correct');

  const altKatakanaRes = submitReadingAnswer(baseState, 'カイフウ');
  assert.equal(altKatakanaRes.session.attempt.status, 'correct');

  // Non-valid distractor readings are rejected
  const wrongRes = submitReadingAnswer(baseState, 'かいかぜ');
  assert.equal(wrongRes.session.attempt.status, 'incorrect');
});

test('QA-042: g1-04 (山川) accepts やまかわ, さんせん, and やまがわ/yamagawa/ヤマガワ, rejects やません, and excludes やまがわ from 4-choice distractors', () => {
  let baseState = createInitialAppState({ grade: 1, mode: 'reading' });
  while (getCurrentSessionItem(baseState)?.id !== 'g1-04') {
    baseState = advanceToNextItem(baseState);
  }
  const g104 = getCurrentSessionItem(baseState);
  assert.equal(g104.vocab, '山川');

  // 4-Choice Hint must include やまかわ and やません, and MUST NOT include やまがわ or さんせん
  const choiceHinted = activateChoiceHint(baseState);
  const payload = buildSduiPayload(choiceHinted);
  const choices = payload.card.readingExercise.choices;
  assert.equal(choices.length, 4);
  assert.equal(choices.includes('やまかわ'), true);
  assert.equal(choices.includes('やまがわ'), false);
  assert.equal(choices.includes('さんせん'), false);
  assert.equal(choices.includes('やません'), true);

  // Primary reading やまかわ and alternate さんせん remain accepted cleanly
  const primaryRes = submitReadingAnswer(baseState, 'やまかわ');
  assert.equal(primaryRes.session.attempt.status, 'correct');
  assert.equal(primaryRes.session.cleanCorrectCount, 1);
  assert.equal(getActiveBankEntries(primaryRes.learningBank).length, 0);

  const sansenRes = submitReadingAnswer(baseState, 'さんせん');
  assert.equal(sansenRes.session.attempt.status, 'correct');
  assert.equal(sansenRes.session.cleanCorrectCount, 1);
  assert.equal(getActiveBankEntries(sansenRes.learningBank).length, 0);

  // Valid dictionary reading やまがわ (hiragana, romaji, katakana) is accepted cleanly without Learning Bank penalty
  const yamagawaHiraganaRes = submitReadingAnswer(baseState, 'やまがわ');
  assert.equal(yamagawaHiraganaRes.session.attempt.status, 'correct');
  assert.equal(yamagawaHiraganaRes.session.cleanCorrectCount, 1);
  assert.equal(getActiveBankEntries(yamagawaHiraganaRes.learningBank).length, 0);
  assert.match(yamagawaHiraganaRes.session.attempt.feedbackJa, /やまがわ/);
  assert.match(yamagawaHiraganaRes.session.attempt.feedbackJa, /やまかわ/);

  const yamagawaRomajiRes = submitReadingAnswer(baseState, 'yamagawa');
  assert.equal(yamagawaRomajiRes.session.attempt.status, 'correct');
  assert.equal(yamagawaRomajiRes.session.cleanCorrectCount, 1);
  assert.equal(getActiveBankEntries(yamagawaRomajiRes.learningBank).length, 0);

  const yamagawaKatakanaRes = submitReadingAnswer(baseState, 'ヤマガワ');
  assert.equal(yamagawaKatakanaRes.session.attempt.status, 'correct');
  assert.equal(yamagawaKatakanaRes.session.cleanCorrectCount, 1);
  assert.equal(getActiveBankEntries(yamagawaKatakanaRes.learningBank).length, 0);

  // Unambiguously invalid distractor reading やません is rejected
  const wrongRes = submitReadingAnswer(baseState, 'やません');
  assert.equal(wrongRes.session.attempt.status, 'incorrect');
  assert.equal(wrongRes.learningBank['reading:g1-04'].wrongCount, 1);
});

test('QA-019: blank/partial writing guard avoids Learning Bank penalty, retry-then-correct logs correct_after_retry, and selfApproved cannot bypass pending evaluation', () => {
  const sampleLine = [[{ x: 20, y: 20 }, { x: 80, y: 80 }]];
  const gakuStrokes = getStrokeDataForChar('学').strokes.map((s) => parseSvgPathToPoints(s.d));
  const kouStrokes = getStrokeDataForChar('校').strokes.map((s) => parseSvgPathToPoints(s.d));

  // 1. Blank and partial submitWritingAttempt MUST NOT add to Learning Bank, switch status, or leak writingResult
  const initWriting = createInitialAppState({ grade: 1, mode: 'writing' });
  const afterBlank = submitWritingAttempt(initWriting, { boxStrokes: [[], []] });
  assert.equal(afterBlank.session.attempt.status, 'pending');
  assert.equal(afterBlank.session.attempt.writingResult, null);
  assert.equal(afterBlank.session.attempt.recordedInBank, false);
  assert.equal(Object.keys(afterBlank.learningBank).length, 0);
  assert.equal(afterBlank.learningBank, initWriting.learningBank);
  assert.match(afterBlank.session.attempt.feedbackJa, /すべてのマス/);
  assert.match(afterBlank.session.attempt.feedbackEn, /every character box/i);
  const blankSdui = buildSduiPayload(afterBlank);
  assert.equal(blankSdui.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === false), true);
  assert.equal(blankSdui.card.writingExercise.boxes.every((b) => b.evaluation === null), true);

  const afterPartial = submitWritingAttempt(initWriting, { boxStrokes: [sampleLine, []] });
  assert.equal(afterPartial.session.attempt.status, 'pending');
  assert.equal(afterPartial.session.attempt.writingResult, null);
  assert.equal(afterPartial.session.attempt.recordedInBank, false);
  assert.equal(Object.keys(afterPartial.learningBank).length, 0);
  assert.equal(afterPartial.learningBank, initWriting.learningBank);
  assert.match(afterPartial.session.attempt.feedbackJa, /すべてのマス/);
  assert.match(afterPartial.session.attempt.feedbackEn, /every character box/i);
  const partialSdui = buildSduiPayload(afterPartial);
  assert.equal(partialSdui.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === false), true);
  assert.equal(partialSdui.card.writingExercise.boxes.every((b) => b.evaluation === null), true);

  // 2. selfApproved: true on pending item MUST be ignored and graded normally (cannot bypass for clean mastery!)
  const bypassAttempt = submitWritingAttempt(initWriting, {
    boxStrokes: [sampleLine, sampleLine],
    selfApproved: true,
  });
  assert.equal(bypassAttempt.session.attempt.status, 'incorrect');
  assert.equal(bypassAttempt.session.attempt.writingResult.passed, false);
  assert.equal(bypassAttempt.session.attempt.writingResult.selfApproved, false);
  assert.equal(bypassAttempt.masteredIds['writing:g1-01'], undefined);
  assert.equal(bypassAttempt.session.cleanCorrectCount, 0);
  assert.equal(bypassAttempt.learningBank['writing:g1-01'].wrongCount, 1);

  // Partial submission AFTER status === 'incorrect' preserves 'incorrect', previous writingResult, and does NOT increment wrongCount
  const partialAfterIncorrect = submitWritingAttempt(bypassAttempt, {
    boxStrokes: [sampleLine, []],
    selfApproved: true,
  });
  assert.equal(partialAfterIncorrect.session.attempt.status, 'incorrect');
  assert.equal(partialAfterIncorrect.session.attempt.writingResult, bypassAttempt.session.attempt.writingResult);
  assert.equal(partialAfterIncorrect.learningBank['writing:g1-01'].wrongCount, 1);
  assert.match(partialAfterIncorrect.session.attempt.feedbackEn, /every character box/i);

  // 3. Writing retry-then-correct (accurate strokes, NO Hint) logs lastReason='correct_after_retry' & honest feedback
  const writingRetryAccurate = submitWritingAttempt(bypassAttempt, {
    boxStrokes: [gakuStrokes, kouStrokes],
    selfApproved: false,
  });
  assert.equal(writingRetryAccurate.session.attempt.status, 'correct');
  assert.equal(writingRetryAccurate.masteredIds['writing:g1-01'], undefined);
  assert.equal(writingRetryAccurate.session.cleanCorrectCount, 0);
  assert.equal(writingRetryAccurate.learningBank['writing:g1-01'].status, 'active');
  assert.equal(writingRetryAccurate.learningBank['writing:g1-01'].box, 1);
  assert.equal(writingRetryAccurate.learningBank['writing:g1-01'].cleanStreak, 0);
  assert.equal(writingRetryAccurate.learningBank['writing:g1-01'].correctCount, 1);
  assert.equal(writingRetryAccurate.learningBank['writing:g1-01'].hintCount, 0);
  assert.equal(writingRetryAccurate.learningBank['writing:g1-01'].lastReason, 'correct_after_retry');
  assert.equal(writingRetryAccurate.session.attempt.feedbackJa.includes('はなまる'), false);
  assert.match(writingRetryAccurate.session.attempt.feedbackJa, /復習バンク/);
  assert.match(writingRetryAccurate.session.attempt.feedbackEn, /retry/i);
  assert.match(writingRetryAccurate.session.attempt.feedbackEn, /Learning Bank/i);

  // KID-03: Writing selfApproved is permanently disabled (junk scribbles stay incorrect & unlock teacher guide on Try 2)
  const writingRetrySelfApproved = submitWritingAttempt(bypassAttempt, {
    boxStrokes: [sampleLine, sampleLine],
    selfApproved: true,
  });
  assert.equal(writingRetrySelfApproved.session.attempt.status, 'incorrect');
  assert.equal(writingRetrySelfApproved.session.attempt.writingResult.selfApproved, false);
  assert.equal(writingRetrySelfApproved.session.attempt.writingFailedAttempts, 2);
  const try2Sdui = buildSduiPayload(writingRetrySelfApproved);
  assert.equal(try2Sdui.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === true), true);

  // 4. Reading retry-then-correct without Hint logs lastReason='correct_after_retry' (NOT 'hint_used') & honest feedback
  let readingState = createInitialAppState({ grade: 1, mode: 'reading' });
  readingState = submitReadingAnswer(readingState, 'まちがい');
  assert.equal(readingState.session.attempt.status, 'incorrect');
  assert.equal(readingState.learningBank['reading:g1-01'].wrongCount, 1);
  assert.equal(readingState.learningBank['reading:g1-01'].hintCount, 0);

  const readingRetryCorrect = submitReadingAnswer(readingState, 'がっこう');
  assert.equal(readingRetryCorrect.session.attempt.status, 'correct');
  assert.equal(readingRetryCorrect.masteredIds['reading:g1-01'], undefined);
  assert.equal(readingRetryCorrect.session.cleanCorrectCount, 0);
  assert.equal(readingRetryCorrect.learningBank['reading:g1-01'].status, 'active');
  assert.equal(readingRetryCorrect.learningBank['reading:g1-01'].box, 1);
  assert.equal(readingRetryCorrect.learningBank['reading:g1-01'].cleanStreak, 0);
  assert.equal(readingRetryCorrect.learningBank['reading:g1-01'].correctCount, 1);
  assert.equal(readingRetryCorrect.learningBank['reading:g1-01'].hintCount, 0);
  assert.equal(readingRetryCorrect.learningBank['reading:g1-01'].lastReason, 'correct_after_retry');
  assert.equal(readingRetryCorrect.session.attempt.feedbackJa.includes('はなまる'), false);
  assert.match(readingRetryCorrect.session.attempt.feedbackJa, /復習バンク/);
  assert.match(readingRetryCorrect.session.attempt.feedbackEn, /retry/i);
  assert.match(readingRetryCorrect.session.attempt.feedbackEn, /Learning Bank/i);

  // Reading retry + Hint still logs lastReason='hint_used'
  const readingRetryWithHint = submitReadingAnswer(activateHint(readingState), 'がっこう');
  assert.equal(readingRetryWithHint.learningBank['reading:g1-01'].lastReason, 'hint_used');
  assert.equal(readingRetryWithHint.learningBank['reading:g1-01'].hintCount, 1);

  // 5. Hydrator preserves lastReason === 'correct_after_retry' across JSON round-trip
  const rehydrated = hydrateLearnerState(JSON.parse(JSON.stringify(readingRetryCorrect)));
  assert.equal(rehydrated.learningBank['reading:g1-01'].lastReason, 'correct_after_retry');
});

test('QA-026: submit_reading and submitReadingAnswer reject non-string or blank answers without penalizing Learning Bank or polluting submittedReading', () => {
  const initState = createInitialAppState({ grade: 1, mode: 'reading' });
  const invalidPayloads = [
    { answer: { foo: 'bar' } },
    { answer: 123 },
    { answer: '   ' },
    { answer: '' },
    { answer: null },
    { answer: ['がっこう'] },
  ];

  // 1. Direct submitReadingAnswer and applyCommand('submit_reading') on pending item
  for (const payload of invalidPayloads) {
    const viaDirect = submitReadingAnswer(initState, payload.answer);
    assert.equal(viaDirect.session.attempt.status, 'pending');
    assert.equal(viaDirect.session.attempt.submittedReading, null);
    assert.equal(viaDirect.session.attempt.recordedInBank, false);
    assert.equal(viaDirect.learningBank, initState.learningBank);
    assert.equal(getActiveBankEntries(viaDirect.learningBank).length, 0);
    assert.equal(viaDirect.session.attempt.feedbackJa, 'よみかたを入力してからチェックしよう！');
    assert.equal(viaDirect.session.attempt.feedbackEn, 'Type the reading before checking.');

    const viaDispatcher = applyCommand(initState, 'submit_reading', payload);
    assert.equal(viaDispatcher.session.attempt.status, 'pending');
    assert.equal(viaDispatcher.session.attempt.submittedReading, null);
    assert.equal(viaDispatcher.session.attempt.recordedInBank, false);
    assert.equal(viaDispatcher.learningBank, initState.learningBank);
    assert.equal(getActiveBankEntries(viaDispatcher.learningBank).length, 0);
    assert.equal(viaDispatcher.session.attempt.feedbackJa, 'よみかたを入力してからチェックしよう！');
    assert.equal(viaDispatcher.session.attempt.feedbackEn, 'Type the reading before checking.');
  }

  // 2. Non-string or blank submission after an 'incorrect' attempt preserves status, prior submittedReading, and wrongCount
  const afterWrong = applyCommand(initState, 'submit_reading', { answer: '  まちがい  ' });
  assert.equal(afterWrong.session.attempt.status, 'incorrect');
  assert.equal(afterWrong.session.attempt.submittedReading, 'まちがい');
  assert.equal(afterWrong.learningBank['reading:g1-01'].wrongCount, 1);

  for (const payload of [{ answer: { foo: 'bar' } }, { answer: 123 }, { answer: '   ' }]) {
    const afterBlankRetry = applyCommand(afterWrong, 'submit_reading', payload);
    assert.equal(afterBlankRetry.session.attempt.status, 'incorrect');
    assert.equal(afterBlankRetry.session.attempt.submittedReading, 'まちがい');
    assert.equal(afterBlankRetry.learningBank['reading:g1-01'].wrongCount, 1);
    assert.equal(afterBlankRetry.session.attempt.feedbackJa, 'よみかたを入力してからチェックしよう！');
    assert.equal(afterBlankRetry.session.attempt.feedbackEn, 'Type the reading before checking.');
  }

  // 3. Valid string answer with surrounding whitespace trims cleanly and stores strictly a string
  const afterValid = applyCommand(initState, 'submit_reading', { answer: '  がっこう  ' });
  assert.equal(afterValid.session.attempt.status, 'correct');
  assert.equal(typeof afterValid.session.attempt.submittedReading, 'string');
  assert.equal(afterValid.session.attempt.submittedReading, 'がっこう');
});

test('QA-028: masteredIds aligns with 2-streak Learning Bank graduation and clears on active bank re-entry in Reading & Writing', () => {
  const gakuStrokes = getStrokeDataForChar('学').strokes.map((s) => parseSvgPathToPoints(s.d));
  const kouStrokes = getStrokeDataForChar('校').strokes.map((s) => parseSvgPathToPoints(s.d));
  const validG101Writing = [gakuStrokes, kouStrokes];
  const wrongG101Writing = [
    [[{ x: 20, y: 20 }, { x: 80, y: 80 }]],
    [[{ x: 20, y: 20 }, { x: 80, y: 80 }]],
  ];

  // --- 1. READING MODE: 2-streak graduation gate ---
  let rState = createInitialAppState({ grade: 1, mode: 'reading' });
  assert.equal(getCurrentSessionItem(rState).id, 'g1-01');

  // Hinting g1-01 puts it into active Learning Bank
  rState = activateHint(rState);
  rState = submitReadingAnswer(rState, 'がっこう');
  assert.equal(rState.learningBank['reading:g1-01'].status, 'active');
  assert.equal(rState.learningBank['reading:g1-01'].cleanStreak, 0);
  assert.equal(rState.masteredIds['reading:g1-01'], undefined);

  // 1st clean recall in Reinforcement -> status === 'active', cleanStreak === 1 -> NOT mastered yet!
  rState = startSession(rState, { source: 'reinforcement', grade: 1, mode: 'reading' });
  assert.equal(getCurrentSessionItem(rState).id, 'g1-01');
  rState = submitReadingAnswer(rState, 'がっこう');
  assert.equal(rState.session.attempt.status, 'correct');
  assert.equal(rState.learningBank['reading:g1-01'].status, 'active');
  assert.equal(rState.learningBank['reading:g1-01'].cleanStreak, 1);
  assert.equal(rState.masteredIds['reading:g1-01'], undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(rState.masteredIds, 'reading:g1-01'), false);
  assert.equal(buildSduiPayload(rState).grades[0].readingMastered, 0);

  // 2nd clean recall in Reinforcement -> status === 'graduated', cleanStreak === 2 -> mastered!
  rState = startSession(rState, { source: 'reinforcement', grade: 1, mode: 'reading' });
  assert.equal(getCurrentSessionItem(rState).id, 'g1-01');
  rState = submitReadingAnswer(rState, 'がっこう');
  assert.equal(rState.session.attempt.status, 'correct');
  assert.equal(rState.learningBank['reading:g1-01'].status, 'graduated');
  assert.equal(rState.learningBank['reading:g1-01'].cleanStreak, 2);
  assert.equal(rState.masteredIds['reading:g1-01'], true);
  assert.equal(buildSduiPayload(rState).grades[0].readingMastered, 1);

  // --- 2. READING MODE: re-entering active Learning Bank clears masteredIds without touching Writing mastery ---
  let masteredReadingBase = createInitialAppState({
    grade: 1,
    mode: 'reading',
    masteredIds: { 'writing:g1-01': true },
  });
  masteredReadingBase = submitReadingAnswer(masteredReadingBase, 'がっこう');
  assert.equal(masteredReadingBase.masteredIds['reading:g1-01'], true);
  assert.equal(masteredReadingBase.masteredIds['writing:g1-01'], true);

  // Post-resolution English Hint must NOT clear masteredIds
  const postResolveHint = activateHint(masteredReadingBase);
  assert.equal(postResolveHint.masteredIds['reading:g1-01'], true);
  assert.equal(postResolveHint.learningBank['reading:g1-01'], undefined);

  const restartedReading = startSession(masteredReadingBase, {
    source: 'curriculum',
    grade: 1,
    mode: 'reading',
  });
  assert.equal(restartedReading.masteredIds['reading:g1-01'], true);

  const readingTriggers = [
    ['English Hint', (s) => activateHint(s)],
    ['4-Choice Hint', (s) => activateChoiceHint(s)],
    ['Give Up', (s) => giveUpCurrentItem(s)],
    ['Skip', (s) => skipCurrentItem(s)],
    ['Wrong Answer', (s) => submitReadingAnswer(s, 'まちがい')],
  ];

  for (const [label, trigger] of readingTriggers) {
    const next = trigger(restartedReading);
    assert.equal(
      next.learningBank['reading:g1-01'].status,
      'active',
      `Reading ${label}: expected active bank entry`
    );
    assert.equal(
      next.masteredIds['reading:g1-01'],
      undefined,
      `Reading ${label}: expected reading:g1-01 removed from masteredIds`
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(next.masteredIds, 'reading:g1-01'),
      false,
      `Reading ${label}: expected key deleted from masteredIds`
    );
    assert.equal(
      next.masteredIds['writing:g1-01'],
      true,
      `Reading ${label}: expected unrelated writing:g1-01 mastery preserved`
    );
    assert.equal(buildSduiPayload(next).grades[0].readingMastered, 0);
  }

  // Also verify wrong -> retry-correct keeps reading:g1-01 unmastered, and requires 2 clean recalls to re-master
  let readingRelapse = submitReadingAnswer(restartedReading, 'まちがい');
  readingRelapse = submitReadingAnswer(readingRelapse, 'がっこう');
  assert.equal(readingRelapse.learningBank['reading:g1-01'].status, 'active');
  assert.equal(readingRelapse.masteredIds['reading:g1-01'], undefined);

  readingRelapse = startSession(readingRelapse, { source: 'reinforcement', grade: 1, mode: 'reading' });
  readingRelapse = submitReadingAnswer(readingRelapse, 'がっこう');
  assert.equal(readingRelapse.learningBank['reading:g1-01'].cleanStreak, 1);
  assert.equal(readingRelapse.masteredIds['reading:g1-01'], undefined);

  readingRelapse = startSession(readingRelapse, { source: 'reinforcement', grade: 1, mode: 'reading' });
  readingRelapse = submitReadingAnswer(readingRelapse, 'がっこう');
  assert.equal(readingRelapse.learningBank['reading:g1-01'].status, 'graduated');
  assert.equal(readingRelapse.masteredIds['reading:g1-01'], true);

  // --- 3. WRITING MODE: 2-streak graduation gate ---
  let wState = createInitialAppState({ grade: 1, mode: 'writing' });
  assert.equal(getCurrentSessionItem(wState).id, 'g1-01');

  wState = activateHint(wState);
  wState = submitWritingAttempt(wState, { boxStrokes: validG101Writing });
  assert.equal(wState.learningBank['writing:g1-01'].status, 'active');
  assert.equal(wState.learningBank['writing:g1-01'].cleanStreak, 0);
  assert.equal(wState.masteredIds['writing:g1-01'], undefined);

  // 1st clean recall in Reinforcement -> status === 'active', cleanStreak === 1 -> NOT mastered yet!
  wState = startSession(wState, { source: 'reinforcement', grade: 1, mode: 'writing' });
  assert.equal(getCurrentSessionItem(wState).id, 'g1-01');
  wState = submitWritingAttempt(wState, { boxStrokes: validG101Writing });
  assert.equal(wState.session.attempt.status, 'correct');
  assert.equal(wState.learningBank['writing:g1-01'].status, 'active');
  assert.equal(wState.learningBank['writing:g1-01'].cleanStreak, 1);
  assert.equal(wState.masteredIds['writing:g1-01'], undefined);
  assert.equal(Object.prototype.hasOwnProperty.call(wState.masteredIds, 'writing:g1-01'), false);
  assert.equal(buildSduiPayload(wState).grades[0].writingMastered, 0);

  // 2nd clean recall in Reinforcement -> status === 'graduated', cleanStreak === 2 -> mastered!
  wState = startSession(wState, { source: 'reinforcement', grade: 1, mode: 'writing' });
  assert.equal(getCurrentSessionItem(wState).id, 'g1-01');
  wState = submitWritingAttempt(wState, { boxStrokes: validG101Writing });
  assert.equal(wState.session.attempt.status, 'correct');
  assert.equal(wState.learningBank['writing:g1-01'].status, 'graduated');
  assert.equal(wState.learningBank['writing:g1-01'].cleanStreak, 2);
  assert.equal(wState.masteredIds['writing:g1-01'], true);
  assert.equal(buildSduiPayload(wState).grades[0].writingMastered, 1);

  // --- 4. WRITING MODE: re-entering active Learning Bank clears masteredIds without touching Reading mastery ---
  let masteredWritingBase = createInitialAppState({
    grade: 1,
    mode: 'writing',
    masteredIds: { 'reading:g1-01': true },
  });
  masteredWritingBase = submitWritingAttempt(masteredWritingBase, { boxStrokes: validG101Writing });
  assert.equal(masteredWritingBase.masteredIds['writing:g1-01'], true);
  assert.equal(masteredWritingBase.masteredIds['reading:g1-01'], true);

  // Post-resolution English Hint must NOT clear masteredIds
  const postResolveWritingHint = activateHint(masteredWritingBase);
  assert.equal(postResolveWritingHint.masteredIds['writing:g1-01'], true);
  assert.equal(postResolveWritingHint.learningBank['writing:g1-01'], undefined);

  const restartedWriting = startSession(masteredWritingBase, {
    source: 'curriculum',
    grade: 1,
    mode: 'writing',
  });
  assert.equal(restartedWriting.masteredIds['writing:g1-01'], true);

  const writingTriggers = [
    ['English Hint', (s) => activateHint(s)],
    ['Give Up', (s) => giveUpCurrentItem(s)],
    ['Skip', (s) => skipCurrentItem(s)],
    ['Wrong Attempt', (s) => submitWritingAttempt(s, { boxStrokes: wrongG101Writing })],
  ];

  for (const [label, trigger] of writingTriggers) {
    const next = trigger(restartedWriting);
    assert.equal(
      next.learningBank['writing:g1-01'].status,
      'active',
      `Writing ${label}: expected active bank entry`
    );
    assert.equal(
      next.masteredIds['writing:g1-01'],
      undefined,
      `Writing ${label}: expected writing:g1-01 removed from masteredIds`
    );
    assert.equal(
      Object.prototype.hasOwnProperty.call(next.masteredIds, 'writing:g1-01'),
      false,
      `Writing ${label}: expected key deleted from masteredIds`
    );
    assert.equal(
      next.masteredIds['reading:g1-01'],
      true,
      `Writing ${label}: expected unrelated reading:g1-01 mastery preserved`
    );
    assert.equal(buildSduiPayload(next).grades[0].writingMastered, 0);
  }
});


test('Give Up and Skip clear prior submittedReading and stale writingResult so input and drawing fields reset cleanly', () => {
  const init = createInitialAppState({ grade: 1, mode: 'reading' });
  const afterWrong = submitReadingAnswer(init, 'まちがい');
  assert.equal(afterWrong.session.attempt.submittedReading, 'まちがい');
  assert.equal(afterWrong.session.attempt.status, 'incorrect');

  const afterGiveUp = giveUpCurrentItem(afterWrong);
  assert.equal(afterGiveUp.session.attempt.status, 'gave_up');
  assert.equal(afterGiveUp.session.attempt.submittedReading, null);
  assert.equal(buildSduiPayload(afterGiveUp).card.readingExercise.submittedReading, null);

  const afterSkip = skipCurrentItem(afterWrong);
  assert.equal(afterSkip.session.attempt.status, 'pending');
  assert.equal(afterSkip.session.attempt.submittedReading, null);

  // Writing Mode: wrong Check My Kanji -> Give Up clears stale writingResult & box evaluations while keeping teacher overlay
  const wInit = createInitialAppState({ grade: 1, mode: 'writing' });
  const badStroke = [[{ x: 10, y: 10 }, { x: 90, y: 90 }]];
  const wWrong = submitWritingAttempt(wInit, { boxStrokes: [badStroke, badStroke] });
  assert.equal(wWrong.session.attempt.status, 'incorrect');
  assert.ok(wWrong.session.attempt.writingResult, 'Wrong writing check populates writingResult');
  assert.ok(
    buildSduiPayload(wWrong).card.writingExercise.boxes.every((b) => b.evaluation !== null),
    'Wrong writing check renders per-box evaluation badges'
  );

  const wGiveUp = giveUpCurrentItem(wWrong);
  assert.equal(wGiveUp.session.attempt.status, 'gave_up');
  assert.equal(wGiveUp.session.attempt.writingResult, null);
  assert.equal(wGiveUp.session.attempt.showStrokeOrderDemo, true);
  const wGiveUpPayload = buildSduiPayload(wGiveUp);
  assert.equal(wGiveUpPayload.card.writingExercise.showStrokeOrderDemo, true);
  assert.ok(
    wGiveUpPayload.card.writingExercise.boxes.every((b) => b.evaluation === null),
    'Writing Give Up clears stale evaluation badges over cleared canvases'
  );
  assert.ok(
    wGiveUpPayload.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === true),
    'Writing Give Up preserves teacher overlay guide'
  );
});

test('FB-003: reading incorrect feedback adapts JP/EN copy to active hint states across submit, post-wrong toggle, writing safety, and hydration', () => {
  const expectedNone = {
    feedbackJa: 'おしい！もういちど考えるか、英語ヒント・4択ヒントを見てみよう。',
    feedbackEn:
      'Not quite! Try again, use English Hint or 4-Choice Hint, or tap Give Up to see the reading.',
  };
  const expectedChoiceOnly = {
    feedbackJa: 'おしい！もういちど考えるか、英語ヒントを見てみよう。',
    feedbackEn: 'Not quite! Try again, use English Hint, or tap Give Up to see the reading.',
  };
  const expectedEnglishOnly = {
    feedbackJa: 'おしい！もういちど考えるか、4択ヒントを見てみよう。',
    feedbackEn: 'Not quite! Try again, use 4-Choice Hint, or tap Give Up to see the reading.',
  };
  const expectedBoth = {
    feedbackJa: 'おしい！もういちど考えるか、「Give Up」でよみかたを見てみよう。',
    feedbackEn: 'Not quite! Try again, or tap Give Up to see the reading.',
  };

  // 1. Pure helper covers all 4 combinations verbatim and isReadingIncorrectFeedback matches only those 4
  assert.deepEqual(
    buildReadingIncorrectFeedback({ hintVisible: false, choiceHintVisible: false }),
    expectedNone
  );
  assert.deepEqual(
    buildReadingIncorrectFeedback({ hintVisible: false, choiceHintVisible: true }),
    expectedChoiceOnly
  );
  assert.deepEqual(
    buildReadingIncorrectFeedback({ hintVisible: true, choiceHintVisible: false }),
    expectedEnglishOnly
  );
  assert.deepEqual(
    buildReadingIncorrectFeedback({ hintVisible: true, choiceHintVisible: true }),
    expectedBoth
  );

  for (const exp of [expectedNone, expectedChoiceOnly, expectedEnglishOnly, expectedBoth]) {
    assert.equal(isReadingIncorrectFeedback(exp.feedbackJa), true);
  }
  assert.equal(isReadingIncorrectFeedback('よみかたを入力してからチェックしよう！'), false);
  assert.equal(isReadingIncorrectFeedback('もう少し！書きじゅんをたしかめてみよう。'), false);
  assert.equal(isReadingIncorrectFeedback(''), false);

  // Advance to g1-04 (山川) in Grade 1 Reading mode to mirror FB-003 directly
  let g104Base = createInitialAppState({ grade: 1, mode: 'reading' });
  while (getCurrentSessionItem(g104Base)?.id !== 'g1-04') {
    g104Base = advanceToNextItem(g104Base);
  }

  // 2a. Neither hint active before wrong submit
  const wrongNone = submitReadingAnswer(g104Base, 'ちがう');
  assert.equal(wrongNone.session.attempt.feedbackJa, expectedNone.feedbackJa);
  assert.equal(wrongNone.session.attempt.feedbackEn, expectedNone.feedbackEn);

  // 2b. Toggling 4-Choice Hint AFTER wrong submit updates feedback immediately
  const toggledChoiceAfterWrong = activateChoiceHint(wrongNone);
  assert.equal(toggledChoiceAfterWrong.session.attempt.feedbackJa, expectedChoiceOnly.feedbackJa);
  assert.equal(toggledChoiceAfterWrong.session.attempt.feedbackEn, expectedChoiceOnly.feedbackEn);
  assert.equal(toggledChoiceAfterWrong.session.attempt.feedbackJa.includes('4択'), false);
  assert.equal(toggledChoiceAfterWrong.session.attempt.feedbackEn.includes('4-Choice'), false);

  // 2c. Toggling English Hint AFTER 4-Choice Hint updates feedback to omit both hints
  const toggledBothAfterWrong = activateHint(toggledChoiceAfterWrong);
  assert.equal(toggledBothAfterWrong.session.attempt.feedbackJa, expectedBoth.feedbackJa);
  assert.equal(toggledBothAfterWrong.session.attempt.feedbackEn, expectedBoth.feedbackEn);
  assert.equal(toggledBothAfterWrong.session.attempt.feedbackJa.includes('英語ヒント'), false);
  assert.equal(toggledBothAfterWrong.session.attempt.feedbackJa.includes('4択'), false);
  assert.equal(toggledBothAfterWrong.session.attempt.feedbackEn.includes('English Hint'), false);
  assert.equal(toggledBothAfterWrong.session.attempt.feedbackEn.includes('4-Choice'), false);

  // 3a. 4-Choice Hint active BEFORE wrong submit (exact FB-003 repro)
  const wrongChoiceBefore = submitReadingAnswer(activateChoiceHint(g104Base), 'ちがう');
  assert.equal(wrongChoiceBefore.session.attempt.feedbackJa, expectedChoiceOnly.feedbackJa);
  assert.equal(wrongChoiceBefore.session.attempt.feedbackEn, expectedChoiceOnly.feedbackEn);

  // 3b. English Hint active BEFORE wrong submit -> suggests 4-Choice only, then post-wrong 4-Choice -> omits both
  const wrongEnglishBefore = submitReadingAnswer(activateHint(g104Base), 'ちがう');
  assert.equal(wrongEnglishBefore.session.attempt.feedbackJa, expectedEnglishOnly.feedbackJa);
  assert.equal(wrongEnglishBefore.session.attempt.feedbackEn, expectedEnglishOnly.feedbackEn);
  assert.equal(wrongEnglishBefore.session.attempt.feedbackJa.includes('英語ヒント'), false);
  assert.equal(wrongEnglishBefore.session.attempt.feedbackEn.includes('English Hint'), false);

  const thenChoiceAfterEnglish = activateChoiceHint(wrongEnglishBefore);
  assert.equal(thenChoiceAfterEnglish.session.attempt.feedbackJa, expectedBoth.feedbackJa);
  assert.equal(thenChoiceAfterEnglish.session.attempt.feedbackEn, expectedBoth.feedbackEn);

  // 3c. Post-wrong English Hint first (from neither) updates to 4-Choice only
  const toggledEnglishAfterWrong = activateHint(wrongNone);
  assert.equal(toggledEnglishAfterWrong.session.attempt.feedbackJa, expectedEnglishOnly.feedbackJa);
  assert.equal(toggledEnglishAfterWrong.session.attempt.feedbackEn, expectedEnglishOnly.feedbackEn);

  // 3d. Both hints active BEFORE wrong submit
  const wrongBothBefore = submitReadingAnswer(
    activateHint(activateChoiceHint(g104Base)),
    'ちがう'
  );
  assert.equal(wrongBothBefore.session.attempt.feedbackJa, expectedBoth.feedbackJa);
  assert.equal(wrongBothBefore.session.attempt.feedbackEn, expectedBoth.feedbackEn);

  // 4. Blank submit validation warning on an incorrect attempt is NOT overwritten when toggling a hint
  const blankAfterWrong = submitReadingAnswer(wrongNone, '   ');
  assert.equal(blankAfterWrong.session.attempt.feedbackJa, 'よみかたを入力してからチェックしよう！');
  const hintAfterBlankWarning = activateChoiceHint(blankAfterWrong);
  assert.equal(
    hintAfterBlankWarning.session.attempt.feedbackJa,
    'よみかたを入力してからチェックしよう！'
  );
  assert.equal(
    hintAfterBlankWarning.session.attempt.feedbackEn,
    'Type the reading before checking.'
  );

  // 5. Writing mode specific stroke feedback is NOT clobbered by activateHint
  const wInit = createInitialAppState({ grade: 1, mode: 'writing' });
  const badStroke = [[{ x: 10, y: 10 }, { x: 90, y: 90 }]];
  const wWrong = submitWritingAttempt(wInit, { boxStrokes: [badStroke, badStroke] });
  const wAfterHint = activateHint(wWrong);
  assert.equal(wAfterHint.session.attempt.feedbackJa, wWrong.session.attempt.feedbackJa);
  assert.equal(wAfterHint.session.attempt.feedbackEn, wWrong.session.attempt.feedbackEn);

  // 6. Hydrating stale pre-fix persisted state normalizes legacy both-hints copy immediately
  const staleState = structuredClone(wrongChoiceBefore);
  staleState.session.attempt.feedbackJa = expectedNone.feedbackJa;
  staleState.session.attempt.feedbackEn = expectedNone.feedbackEn;
  const hydrated = hydrateLearnerState(staleState);
  assert.equal(hydrated.session.attempt.feedbackJa, expectedChoiceOnly.feedbackJa);
  assert.equal(hydrated.session.attempt.feedbackEn, expectedChoiceOnly.feedbackEn);
  assert.equal(buildSduiPayload(hydrated).card.attempt.feedbackJa, expectedChoiceOnly.feedbackJa);
  assert.equal(buildSduiPayload(hydrated).card.attempt.feedbackEn, expectedChoiceOnly.feedbackEn);

  // Non-matching custom feedback during hydration stays intact
  const customState = structuredClone(wrongNone);
  customState.session.attempt.feedbackJa = 'もう少し！';
  customState.session.attempt.feedbackEn = 'Almost there!';
  const hydratedCustom = hydrateLearnerState(customState);
  assert.equal(hydratedCustom.session.attempt.feedbackJa, 'もう少し！');
  assert.equal(hydratedCustom.session.attempt.feedbackEn, 'Almost there!');
});
