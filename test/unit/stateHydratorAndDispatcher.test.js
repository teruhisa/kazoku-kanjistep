import test from 'node:test';
import assert from 'node:assert/strict';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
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
