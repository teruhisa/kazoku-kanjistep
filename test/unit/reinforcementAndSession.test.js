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
