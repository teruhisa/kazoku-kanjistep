import test from 'node:test';
import assert from 'node:assert/strict';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { createInitialAppState, submitReadingAnswer } from '../../src/domain/sessionEngine.js';
import { createEmptyLearningBank, recordLearningEvent } from '../../src/domain/reinforcementEngine.js';
import { DEFAULT_DESIGN_CANDIDATE_SLUG, isFinalistSlug } from '../../src/data/designCandidates.js';

test('QA-008: createInitialAppState and hydrateLearnerState default to canonical finalist (pencil-workbench)', () => {
  assert.equal(DEFAULT_DESIGN_CANDIDATE_SLUG, 'pencil-workbench');
  assert.equal(createInitialAppState().designCandidate, 'pencil-workbench');
  assert.equal(hydrateLearnerState(null).designCandidate, 'pencil-workbench');
  assert.equal(
    hydrateLearnerState({ designCandidate: 'nonexistent-theme' }).designCandidate,
    'pencil-workbench'
  );
});

test('hydrateLearnerState falls back cleanly on null, primitives, arrays, and corrupted shapes', () => {
  for (const bad of [null, undefined, 'corrupt', 42, [1, 2, 3], {}]) {
    const state = hydrateLearnerState(bad, { defaultDesignCandidate: 'bento-garden' });
    assert.equal(state.grade, 1);
    assert.equal(state.mode, 'reading');
    assert.equal(state.designCandidate, 'bento-garden');
    assert.ok(Array.isArray(state.session.queueItemIds) && state.session.queueItemIds.length > 0);
    assert.equal(state.session.currentIndex, 0);
  }
});

test('hydrateLearnerState sanitizes out-of-range grades, unknown items, invalid design slugs, and bank entries', () => {
  const dirty = {
    grade: 99,
    mode: 'writing',
    source: 'curriculum',
    designCandidate: 'nonexistent-theme',
    handPreference: 'left',
    pencilOnly: 1,
    learningBank: {
      'reading:g1-01': {
        itemId: 'g1-01',
        mode: 'reading',
        grade: 999, // should be corrected to authoritative MEXT item grade (1)
        status: 'active',
        box: 2,
        cleanStreak: 1,
        hintCount: -5,
        giveUpCount: '2',
        lastReason: 'gave_up',
      },
      'reading:fake-id': {
        itemId: 'fake-id',
        mode: 'reading',
        status: 'active',
      },
    },
    masteredIds: {
      'writing:g1-01': true,
      'invalid:g1-01': true,
      'reading:does-not-exist': true,
      'reading:g1-02': false,
    },
    session: {
      source: 'curriculum',
      queueItemIds: ['g1-01', 'invalid-item-id', 'g1-02'],
      currentIndex: 999,
      completedCount: -3,
      cleanCorrectCount: 2,
      attempt: {
        status: 'bogus-status',
        hintVisible: true,
        usedHint: true,
        choiceHintVisible: true,
        submittedReading: 'がっこう',
      },
    },
  };

  const hydrated = hydrateLearnerState(dirty, { defaultDesignCandidate: 'pencil-workbench' });
  assert.equal(hydrated.grade, 1);
  assert.equal(hydrated.mode, 'writing');
  assert.equal(hydrated.designCandidate, 'pencil-workbench');
  assert.equal(hydrated.handPreference, 'left');
  assert.equal(hydrated.pencilOnly, true);

  assert.deepEqual(Object.keys(hydrated.learningBank), ['reading:g1-01']);
  assert.equal(hydrated.learningBank['reading:g1-01'].grade, 1);
  assert.equal(hydrated.learningBank['reading:g1-01'].hintCount, 0);
  assert.equal(hydrated.learningBank['reading:g1-01'].giveUpCount, 2);

  assert.deepEqual(hydrated.masteredIds, { 'writing:g1-01': true });
  assert.deepEqual(hydrated.session.queueItemIds, ['g1-01', 'g1-02']);
  assert.equal(hydrated.session.currentIndex, 1); // clamped to queue length - 1
  assert.equal(hydrated.session.completedCount, 0);
  assert.equal(hydrated.session.attempt.status, 'pending');
  assert.equal(hydrated.session.attempt.hintVisible, true);
  assert.equal(hydrated.session.attempt.choiceHintVisible, true);
});

test('applyCommand handles grade validation, mode switching, design switching, preferences, reset, and unknown commands', () => {
  let state = createInitialAppState({ grade: 1, mode: 'reading' });

  state = applyCommand(state, 'select_grade', { grade: 4 });
  assert.equal(state.grade, 4);
  assert.equal(state.mode, 'reading');

  // QA-001: activate_choice_hint works in Reading Mode and keeps English hint independent
  state = applyCommand(state, 'activate_choice_hint');
  assert.equal(state.session.attempt.choiceHintVisible, true);
  assert.equal(state.session.attempt.hintVisible, false);
  assert.equal(Object.keys(state.learningBank).length, 1);

  assert.throws(
    () => applyCommand(state, 'select_grade', { grade: 7 }),
    (err) => err.statusCode === 400
  );

  state = applyCommand(state, 'set_mode', { mode: 'writing' });
  assert.equal(state.mode, 'writing');
  assert.equal(state.grade, 4);

  state = applyCommand(state, 'set_design_candidate', { designCandidate: 'pencil-workbench' });
  assert.equal(state.designCandidate, 'pencil-workbench');

  state = applyCommand(state, 'set_hand_preference', { handPreference: 'left' });
  assert.equal(state.handPreference, 'left');

  state = applyCommand(state, 'set_pencil_only', { pencilOnly: true });
  assert.equal(state.pencilOnly, true);

  state = applyCommand(state, 'activate_hint');
  assert.equal(Object.keys(state.learningBank).length, 2);

  state = applyCommand(state, 'reset_progress');
  assert.equal(Object.keys(state.learningBank).length, 0);
  assert.equal(state.grade, 4);
  assert.equal(state.mode, 'writing');
  assert.equal(state.designCandidate, 'pencil-workbench');
  assert.equal(state.handPreference, 'left');
  assert.equal(state.pencilOnly, true);

  assert.throws(
    () => applyCommand(state, 'nonexistent_command'),
    (err) => err.statusCode === 400
  );
});

test('hydrateLearnerState preserves char & strokeDetails, deduplicates queueItemIds, and filters curriculum queue by grade', () => {
  assert.equal(isFinalistSlug('kokugo-notebook'), true);
  assert.equal(isFinalistSlug('pencil-workbench'), true);
  assert.equal(isFinalistSlug('bento-garden'), true);
  assert.equal(isFinalistSlug('manga-storyboard'), false);
  assert.equal(isFinalistSlug(null), false);

  const rawCurriculum = {
    grade: 1,
    mode: 'writing',
    source: 'curriculum',
    session: {
      source: 'curriculum',
      // Includes duplicate g1-01, wrong-grade g6-01, invalid id, and valid g1-02
      queueItemIds: ['g1-01', 'g1-01', 'g6-01', 'bogus', 'g1-02', 'g1-02'],
      currentIndex: 0,
      attempt: {
        status: 'incorrect',
        writingResult: {
          passed: false,
          averageScore: 62,
          selfApproved: false,
          boxes: [
            {
              char: '学',
              passed: false,
              score: 62,
              userStrokeCount: 7,
              expectedStrokeCount: 8,
              strokeCountMatch: false,
              feedbackJa: 'もう少し！',
              feedbackEn: 'Almost there!',
              strokeDetails: [
                { strokeIndex: 1, score: 88, directionOk: true, extraGarbage: 'ignored' },
                { strokeIndex: -2, score: 150, directionOk: 0 },
                'corrupt-entry',
              ],
            },
          ],
        },
      },
    },
  };

  const hydratedCurriculum = hydrateLearnerState(rawCurriculum);
  assert.deepEqual(hydratedCurriculum.session.queueItemIds, ['g1-01', 'g1-02']);

  const box0 = hydratedCurriculum.session.attempt.writingResult.boxes[0];
  assert.equal(box0.char, '学');
  assert.deepEqual(box0.strokeDetails, [
    { strokeIndex: 1, score: 88, directionOk: true },
    { strokeIndex: 0, score: 100, directionOk: false },
  ]);

  // Reinforcement sessions may legitimately span multiple grades, still deduplicated
  const rawReinf = {
    grade: 1,
    mode: 'reading',
    source: 'reinforcement',
    session: {
      source: 'reinforcement',
      queueItemIds: ['g6-01', 'g1-01', 'g6-01'],
      currentIndex: 0,
    },
  };
  const hydratedReinf = hydrateLearnerState(rawReinf);
  assert.deepEqual(hydratedReinf.session.queueItemIds, ['g6-01', 'g1-01']);
});

test('QA-012: applyCommand forwards scope on start_reinforcement and preserves reinforcement across set_mode when target mode bank is non-empty', () => {
  let bank = createEmptyLearningBank();
  bank = recordLearningEvent(bank, { itemId: 'g1-01', mode: 'reading', grade: 1, outcome: 'hint_used' });
  bank = recordLearningEvent(bank, { itemId: 'g5-01', mode: 'reading', grade: 5, outcome: 'gave_up' });
  bank = recordLearningEvent(bank, { itemId: 'g5-01', mode: 'writing', grade: 5, outcome: 'gave_up' });

  let state = createInitialAppState({ grade: 1, mode: 'reading', learningBank: bank });

  // start_reinforcement with scope='all' (and default) queues all 2 cross-grade items with G1 first
  const reinfAll = applyCommand(state, 'start_reinforcement', { mode: 'reading', scope: 'all' });
  assert.equal(reinfAll.source, 'reinforcement');
  assert.deepEqual(reinfAll.session.queueItemIds, ['g1-01', 'g5-01']);

  // start_reinforcement with scope='grade' restricts to active Grade 1
  const reinfGrade = applyCommand(state, 'start_reinforcement', { mode: 'reading', scope: 'grade' });
  assert.equal(reinfGrade.source, 'reinforcement');
  assert.deepEqual(reinfGrade.session.queueItemIds, ['g1-01']);

  // Toggling mode during Reinforcement with omitted payload.source preserves Reinforcement when target mode has items
  const switchedToWriting = applyCommand(reinfAll, 'set_mode', { mode: 'writing' });
  assert.equal(switchedToWriting.mode, 'writing');
  assert.equal(switchedToWriting.source, 'reinforcement');
  assert.deepEqual(switchedToWriting.session.queueItemIds, ['g5-01']);

  // Explicit payload.source='reinforcement' also preserves Reinforcement back to Reading
  const switchedBackReading = applyCommand(switchedToWriting, 'set_mode', {
    mode: 'reading',
    source: 'reinforcement',
  });
  assert.equal(switchedBackReading.mode, 'reading');
  assert.equal(switchedBackReading.source, 'reinforcement');
  assert.deepEqual(switchedBackReading.session.queueItemIds, ['g1-01', 'g5-01']);

  // Explicit payload.source='curriculum' exits Reinforcement cleanly
  const explicitCurriculum = applyCommand(reinfAll, 'set_mode', {
    mode: 'writing',
    source: 'curriculum',
  });
  assert.equal(explicitCurriculum.mode, 'writing');
  assert.equal(explicitCurriculum.source, 'curriculum');

  // If target mode's bank is empty, toggling mode during Reinforcement falls back cleanly to curriculum
  let readingOnlyBank = createEmptyLearningBank();
  readingOnlyBank = recordLearningEvent(readingOnlyBank, {
    itemId: 'g1-01',
    mode: 'reading',
    grade: 1,
    outcome: 'hint_used',
  });
  let readingOnlyReinf = createInitialAppState({ grade: 1, mode: 'reading', learningBank: readingOnlyBank });
  readingOnlyReinf = applyCommand(readingOnlyReinf, 'start_reinforcement', { mode: 'reading' });
  assert.equal(readingOnlyReinf.source, 'reinforcement');

  const fallbackOmitted = applyCommand(readingOnlyReinf, 'set_mode', { mode: 'writing' });
  assert.equal(fallbackOmitted.mode, 'writing');
  assert.equal(fallbackOmitted.source, 'curriculum');

  const fallbackExplicit = applyCommand(readingOnlyReinf, 'set_mode', {
    mode: 'writing',
    source: 'reinforcement',
  });
  assert.equal(fallbackExplicit.mode, 'writing');
  assert.equal(fallbackExplicit.source, 'curriculum');
});

test('QA-027: hydrateLearnerState ignores coerced booleans/arrays/objects/blanks in counters and grade, and select_grade rejects them', () => {
  const dirty = {
    grade: [3],
    mode: 'reading',
    source: 'curriculum',
    learningBank: {
      'reading:g1-01': {
        itemId: 'g1-01',
        mode: 'reading',
        status: 'active',
        box: 1,
        cleanStreak: [1],
        hintCount: true,
        giveUpCount: false,
        skipCount: {},
        wrongCount: '',
        correctCount: null,
      },
    },
    session: {
      source: 'curriculum',
      queueItemIds: ['g1-01', 'g1-02'],
      currentIndex: true,
      completedCount: [1],
      cleanCorrectCount: true,
      hintedCount: {},
      giveUpCount: null,
      skipCount: '   ',
      attempt: {
        status: 'incorrect',
        writingResult: {
          passed: false,
          averageScore: true,
          selfApproved: false,
          boxes: [
            {
              char: '学',
              passed: false,
              score: [75],
              userStrokeCount: true,
              expectedStrokeCount: '',
              strokeCountMatch: false,
              strokeDetails: [{ strokeIndex: true, score: [80], directionOk: true }],
            },
          ],
        },
      },
    },
  };

  const hydrated = hydrateLearnerState(dirty);
  assert.equal(hydrated.grade, 1);
  assert.equal(hydrated.session.currentIndex, 0);
  assert.equal(hydrated.session.completedCount, 0);
  assert.equal(hydrated.session.cleanCorrectCount, 0);
  assert.equal(hydrated.session.hintedCount, 0);
  assert.equal(hydrated.session.giveUpCount, 0);
  assert.equal(hydrated.session.skipCount, 0);

  const bankEntry = hydrated.learningBank['reading:g1-01'];
  assert.equal(bankEntry.cleanStreak, 0);
  assert.equal(bankEntry.hintCount, 0);
  assert.equal(bankEntry.giveUpCount, 0);
  assert.equal(bankEntry.skipCount, 0);
  assert.equal(bankEntry.wrongCount, 0);
  assert.equal(bankEntry.correctCount, 0);

  const wr = hydrated.session.attempt.writingResult;
  assert.equal(wr.averageScore, 0);
  assert.equal(wr.boxes[0].score, 0);
  assert.equal(wr.boxes[0].userStrokeCount, 0);
  assert.equal(wr.boxes[0].expectedStrokeCount, 0);
  assert.equal(wr.boxes[0].strokeDetails[0].strokeIndex, 0);
  assert.equal(wr.boxes[0].strokeDetails[0].score, 0);

  // Also ensure grade: true clamps to 1 rather than silently validating via Number(true)
  assert.equal(hydrateLearnerState({ grade: true }).grade, 1);

  // applyCommand select_grade must reject coerced booleans, arrays, blanks, objects, and floats with 400
  const base = createInitialAppState({ grade: 2, mode: 'reading' });
  for (const badGrade of [true, false, [3], '', '   ', {}, null, 1.5]) {
    assert.throws(
      () => applyCommand(base, 'select_grade', { grade: badGrade }),
      (err) => err.statusCode === 400,
      `select_grade must throw 400 for grade=${JSON.stringify(badGrade)}`
    );
  }
});

test('QA-050: hydrateLearnerState prunes active learningBank keys from masteredIds while preserving graduated, non-bank, and prototype-safe keys', () => {
  const rawMastered = JSON.parse(
    JSON.stringify({
      'reading:g1-01': true, // active in learningBank -> must be pruned
      'writing:g1-01': true, // other mode (not active in bank) -> must be preserved
      'writing:g1-02': true, // active in learningBank -> must be pruned
      'reading:g1-02': true, // other mode (not active in bank) -> must be preserved
      'reading:g1-03': true, // graduated in learningBank -> must be preserved
      'writing:g1-03': true, // graduated in learningBank -> must be preserved
      'reading:g1-04': true, // invalid status in bank sanitizes to 'active' -> must be pruned
      'writing:g1-05': true, // active in bank under mismatched outer key -> must be pruned
      'reading:g2-01': true, // absent from learningBank -> must be preserved
      'writing:g2-01': true, // absent from learningBank -> must be preserved
      constructor: true,
      toString: true,
      'reading:toString': true,
      'writing:constructor': true,
      'reading:__proto__': true,
      '__proto__:g1-01': true,
    })
  );
  Object.defineProperty(rawMastered, '__proto__', {
    value: true,
    enumerable: true,
    configurable: true,
  });

  const rawBank = {
    'reading:g1-01': {
      itemId: 'g1-01',
      mode: 'reading',
      grade: 1,
      status: 'active',
      box: 1,
      hintCount: 1,
    },
    'writing:g1-02': {
      itemId: 'g1-02',
      mode: 'writing',
      grade: 1,
      status: 'active',
      box: 2,
      cleanStreak: 1,
    },
    'reading:g1-03': {
      itemId: 'g1-03',
      mode: 'reading',
      grade: 1,
      status: 'graduated',
      box: 3,
      cleanStreak: 2,
    },
    'writing:g1-03': {
      itemId: 'g1-03',
      mode: 'writing',
      grade: 1,
      status: 'graduated',
      box: 3,
      cleanStreak: 2,
    },
    'reading:g1-04': {
      itemId: 'g1-04',
      mode: 'reading',
      grade: 1,
      status: 'invalid-status', // sanitizes to 'active'
    },
    'mismatched-outer-key': {
      itemId: 'g1-05',
      mode: 'writing',
      grade: 1,
      status: 'active',
    },
  };
  Object.defineProperty(rawBank, '__proto__', {
    value: { itemId: 'g2-01', mode: 'reading', status: 'graduated' },
    enumerable: true,
    configurable: true,
  });

  const hydrated = hydrateLearnerState({
    grade: 1,
    mode: 'reading',
    learningBank: rawBank,
    masteredIds: rawMastered,
  });

  // Active reading & writing bank keys are pruned
  for (const prunedKey of ['reading:g1-01', 'writing:g1-02', 'reading:g1-04', 'writing:g1-05']) {
    assert.equal(hydrated.learningBank[prunedKey]?.status, 'active');
    assert.equal(hydrated.masteredIds[prunedKey], undefined, `Expected ${prunedKey} pruned`);
    assert.equal(
      Object.hasOwn(hydrated.masteredIds, prunedKey),
      false,
      `Expected ${prunedKey} absent as own property`
    );
  }

  // Graduated, non-bank, and independent-mode mastered keys are preserved
  assert.deepEqual(hydrated.masteredIds, {
    'writing:g1-01': true,
    'reading:g1-02': true,
    'reading:g1-03': true,
    'writing:g1-03': true,
    'reading:g2-01': true,
    'writing:g2-01': true,
  });

  // Prototype keys are never copied as own properties
  for (const protoKey of ['__proto__', 'constructor', 'toString', 'reading:toString', 'writing:constructor']) {
    assert.equal(Object.hasOwn(hydrated.masteredIds, protoKey), false);
  }
});

test('FB-004: hydrateLearnerState safely defaults legacy/invalid readingFailedAttempts and preserves valid counts', () => {
  // Legacy state missing readingFailedAttempts defaults to 0
  const legacy = hydrateLearnerState({
    grade: 1,
    mode: 'reading',
    session: {
      source: 'curriculum',
      queueItemIds: ['g1-01', 'g1-02'],
      currentIndex: 0,
      attempt: {
        status: 'incorrect',
        submittedReading: 'ちがう',
      },
    },
  });
  assert.equal(legacy.session.attempt.readingFailedAttempts, 0);
  // Solving legacy incorrect card still awards full effort coin (+5)
  const solvedLegacy = submitReadingAnswer(legacy, 'がっこう');
  assert.equal(solvedLegacy.session.attempt.coinAward.delta, 5);

  // Corrupt/negative/coerced values sanitize cleanly to 0
  for (const badCount of [-2, true, false, [3], {}, 'abc', '']) {
    const clean = hydrateLearnerState({
      grade: 1,
      mode: 'reading',
      session: {
        source: 'curriculum',
        queueItemIds: ['g1-01'],
        currentIndex: 0,
        attempt: { status: 'incorrect', readingFailedAttempts: badCount },
      },
    });
    assert.equal(clean.session.attempt.readingFailedAttempts, 0);
  }

  // Valid count is preserved through hydration and reduces subsequent reading coin award
  const persisted = hydrateLearnerState({
    grade: 1,
    mode: 'reading',
    session: {
      source: 'curriculum',
      queueItemIds: ['g1-01', 'g1-02'],
      currentIndex: 0,
      attempt: {
        status: 'incorrect',
        readingFailedAttempts: 3,
      },
    },
  });
  assert.equal(persisted.session.attempt.readingFailedAttempts, 3);
  const solvedAfterHydrate = submitReadingAnswer(persisted, 'がっこう');
  assert.equal(solvedAfterHydrate.session.attempt.coinAward.delta, 3);
  assert.equal(
    solvedAfterHydrate.session.attempt.coinAward.breakdown[0].labelJa,
    'がんばり（3かいまちがい）'
  );
  assert.equal(
    solvedAfterHydrate.session.attempt.coinAward.breakdown[0].labelEn,
    'Effort (3 errors)'
  );
});

test('FB-005: hydrateLearnerState normalizes legacy persisted effort-coin labels', () => {
  const hydrated = hydrateLearnerState({
    grade: 1,
    mode: 'reading',
    session: {
      source: 'curriculum',
      queueItemIds: ['g1-04', 'g1-05'],
      currentIndex: 0,
      attempt: {
        status: 'correct',
        usedHint: true,
        coinAward: {
          delta: 5,
          breakdown: [
            { labelJa: 'がんばりコイン', labelEn: 'Effort Coin', amount: 5 },
            { labelJa: 'がんばりコイン（3かいまちがい）', labelEn: 'Effort Coin (3 errors)', amount: 3 },
          ],
        },
      },
    },
    rewards: {
      coins: 5,
      lifetimeCoins: 5,
      spentCoins: 0,
      lastCoinEvent: {
        delta: 5,
        reason: 'reading_correct',
        breakdown: [
          { labelJa: 'がんばりコイン（3かいまちがい）', labelEn: 'Effort Coin (3 errors)', amount: 3 },
        ],
        timestamp: '2026-12-30T00:00:00.000Z',
      },
    },
  });

  assert.deepEqual(hydrated.session.attempt.coinAward.breakdown, [
    { labelJa: 'がんばり', labelEn: 'Effort', amount: 5 },
    { labelJa: 'がんばり（3かいまちがい）', labelEn: 'Effort (3 errors)', amount: 3 },
  ]);
  assert.deepEqual(hydrated.rewards.lastCoinEvent.breakdown, [
    { labelJa: 'がんばり（3かいまちがい）', labelEn: 'Effort (3 errors)', amount: 3 },
  ]);
});
