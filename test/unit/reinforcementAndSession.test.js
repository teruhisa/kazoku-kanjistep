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
  createInitialAppState,
  getCurrentSessionItem,
  giveUpCurrentItem,
  isAttemptResolved,
  normalizeJapaneseReading,
  skipCurrentItem,
  startSession,
  submitReadingAnswer,
  submitWritingAttempt,
} from '../../src/domain/sessionEngine.js';
import { evaluateKanjiHandwriting, parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';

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

test('QA-006: Reading Give Up feedback displays prompt.targetSurface for overridden single-target items (g2-04, g2-10)', () => {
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

  // Advance to g2-10 (index 9)
  while (getCurrentSessionItem(state)?.id !== 'g2-10') {
    state = advanceToNextItem(state);
  }
  const g210GiveUp = giveUpCurrentItem(state);
  assert.equal(
    g210GiveUp.session.attempt.feedbackJa,
    'こたえは「ほし」（星）。復習バンクに追加しました！'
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
