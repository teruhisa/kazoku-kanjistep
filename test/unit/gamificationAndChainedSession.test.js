import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VALID_GRADES,
  getItemById,
  getItemsForGrade,
  getReadingPromptForItem,
  getStrokeDataForChar,
  getWritingTargetsForItem,
} from '../../src/domain/curriculum.js';
import {
  AVAILABLE_SESSION_ORDERS,
  buildCurriculumSessionSteps,
  buildPreviousReviewSteps,
  chainReadingAndWritingSteps,
  partitionGradeItemsDisjoint,
  selectFreshCurriculumPlan,
} from '../../src/domain/sessionPlanner.js';
import {
  COIN_RULES,
  addParentReward,
  awardCoins,
  computeEffortCoinAmount,
  createInitialRewardsState,
  redeemParentReward,
  removeParentReward,
  resetParentRewardsCatalog,
  sanitizeRewardsState,
} from '../../src/domain/rewardEngine.js';
import {
  buildMonthCalendar,
  computeStreakStats,
  recordDailyStudyActivity,
  sanitizeStudyHistory,
} from '../../src/domain/streakCalendar.js';
import {
  activateChoiceHint,
  activateHint,
  advanceToNextItem,
  createInitialAppState,
  getCurrentSessionItem,
  getCurrentSessionStep,
  giveUpCurrentItem,
  skipCurrentItem,
  startSession,
  submitReadingAnswer,
  submitWritingAttempt,
} from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';

function getValidStrokesForItem(item) {
  return getWritingTargetsForItem(item).map((t) =>
    (getStrokeDataForChar(t.char)?.strokes || []).map((s) => parseSvgPathToPoints(s.d))
  );
}

test('Non-overlapping kanji split: ALL grades 1-6 have 0 shared target kanji between Reading and Writing (standard, flipped & rotated variants)', () => {
  for (const grade of VALID_GRADES) {
    const allItems = getItemsForGrade(grade);
    const expectedSessionItems = Math.min(12, allItems.length);
    const std = partitionGradeItemsDisjoint(grade, { splitFlipped: false });
    const flipped = partitionGradeItemsDisjoint(grade, { splitFlipped: true });

    assert.equal(std.overlapKanji.length, 0, `Grade ${grade} standard split must have 0 kanji overlap`);
    assert.equal(flipped.overlapKanji.length, 0, `Grade ${grade} flipped split must have 0 kanji overlap`);
    assert.equal(std.readingItems.length, 6, `Grade ${grade} must have 6 reading items`);
    assert.equal(std.writingItems.length, 6, `Grade ${grade} must have 6 writing items`);
    assert.equal(
      std.readingItems.length + std.writingItems.length,
      expectedSessionItems,
      `Grade ${grade} split must schedule ${expectedSessionItems} items per session`
    );

    const stdIds = new Set([...std.readingItems, ...std.writingItems].map((i) => i.id));
    assert.equal(stdIds.size, expectedSessionItems, `Grade ${grade} split must have no duplicate item IDs`);

    // Flipping swaps Reading and Writing sets exactly
    assert.deepEqual(
      flipped.readingItems.map((i) => i.id),
      std.writingItems.map((i) => i.id)
    );
    assert.deepEqual(
      flipped.writingItems.map((i) => i.id),
      std.readingItems.map((i) => i.id)
    );

    // Multi-variant rotation across expanded grades stays 12 items with 0 kanji overlap
    // (both grade-only and cumulative includeLowerGrades: true) and avoids same-half kanji clustering
    if (allItems.length > 12) {
      const seenExpanded = new Set();
      for (const includeLowerGrades of [false, true]) {
        for (let v = 0; v < 8; v += 1) {
          const steps = buildCurriculumSessionSteps({ grade, variant: v, includeLowerGrades });
          assert.equal(steps.length, 12, `Grade ${grade} variant ${v} (lower=${includeLowerGrades}) should have 12 chained steps`);
          const readKanji = new Set();
          const writeKanji = new Set();
          const readKanjiCounts = new Map();
          const writeKanjiCounts = new Map();
          for (const s of steps) {
            if (!includeLowerGrades) seenExpanded.add(s.itemId);
            const item = getItemById(s.itemId);
            assert.ok(item, `Variant ${v} references valid item ${s.itemId}`);
            for (const ch of item.targetKanji) {
              if (s.mode === 'reading') {
                readKanji.add(ch);
                readKanjiCounts.set(ch, (readKanjiCounts.get(ch) || 0) + 1);
              } else {
                writeKanji.add(ch);
                writeKanjiCounts.set(ch, (writeKanjiCounts.get(ch) || 0) + 1);
              }
            }
          }
          const overlap = [...readKanji].filter((ch) => writeKanji.has(ch));
          assert.deepEqual(overlap, [], `Grade ${grade} variant ${v} (lower=${includeLowerGrades}) must have 0 kanji overlap`);
          // Variant >= 2 must avoid heavy same-half clustering (no kanji repeated >= 3x in one 6-item half)
          if (v >= 2) {
            for (const [ch, cnt] of [...readKanjiCounts.entries(), ...writeKanjiCounts.entries()]) {
              assert.ok(cnt <= 2, `Grade ${grade} variant ${v} repeated '${ch}' ${cnt}x in one half`);
            }
          }
        }
      }
      assert.ok(seenExpanded.size > 12, `Grade ${grade} variants should rotate through expanded curriculum items`);
    }
  }

  // Standalone single-mode refresh honors excludeSignatures and never skips unpracticed items
  const g1R1 = selectFreshCurriculumPlan({
    grade: 1,
    sessionOrder: 'reading_only',
    todayDateKey: '2026-12-31',
  });
  const g1R2SameDayExclude = selectFreshCurriculumPlan({
    grade: 1,
    sessionOrder: 'reading_only',
    excludeSignatures: [g1R1.sessionSignature],
    excludeSequenceSignatures: [g1R1.sequenceSignature],
    todayDateKey: '2026-12-31',
    forceRefresh: true,
  });
  assert.notEqual(g1R2SameDayExclude.sessionSignature, g1R1.sessionSignature, 'Standalone refresh must honor excludeSignatures');
  assert.equal(g1R2SameDayExclude.queueSteps.length, 12);

  // After practicing items[0..11], next standalone session starts at items[12..23] (does NOT skip to 24..35)
  const g1R2AfterPractice = selectFreshCurriculumPlan({
    grade: 1,
    sessionOrder: 'reading_only',
    dailyProgress: {
      dateKey: '2026-12-31',
      sessionsCompleted: 1,
      setIndex: 1,
      completedSignatures: [g1R1.sessionSignature],
      completedSequenceSignatures: [g1R1.sequenceSignature],
      practicedStepKeys: g1R1.queueSteps.map((s) => `${s.mode}:${s.itemId}`),
    },
    todayDateKey: '2026-12-31',
    forceRefresh: true,
  });
  assert.equal(g1R2AfterPractice.queueSteps[0].itemId, getItemsForGrade(1)[12].id);

  // Multi-day progression: Day 2 with historicalStepKeys advances to unseen expanded variants instead of repeating Variant 0
  const day1Studied = [];
  for (let v = 0; v < 4; v += 1) {
    for (const s of buildCurriculumSessionSteps({ grade: 1, variant: v, includeLowerGrades: true })) {
      day1Studied.push(`${s.mode}:${s.itemId}`);
    }
  }
  const day2Plan = selectFreshCurriculumPlan({
    grade: 1,
    sessionOrder: 'interleaved',
    historicalStepKeys: day1Studied,
    todayDateKey: '2027-01-01',
  });
  assert.ok(day2Plan.variant >= 4, `Day 2 on expanded Grade 1 must advance past variants 0..3 (got ${day2Plan.variant})`);

  // Full G5 & G6 pool reachability check in default cumulative interleaved mode across MAX_VARIANTS
  for (const grade of [5, 6]) {
    const pool = getItemsForGrade(grade);
    const seenIds = new Set();
    const maxV = Math.min(128, Math.max(12, Math.ceil(pool.length / 6) * 2));
    for (let v = 0; v < maxV; v += 1) {
      const steps = buildCurriculumSessionSteps({ grade, variant: v, includeLowerGrades: true });
      for (const s of steps) {
        const it = getItemById(s.itemId);
        if (it && it.grade === grade) seenIds.add(it.id);
      }
    }
    assert.ok(
      seenIds.size >= Math.floor(pool.length * 0.9),
      `Grade ${grade} cumulative interleaved variants should reach >= 90% of pool (${seenIds.size}/${pool.length})`
    );
  }

  // Specific check: Grade 3 運動/動物 (動) and Grade 4 努力/協力 (力) stay together in the same half
  const g3 = partitionGradeItemsDisjoint(3);
  const g3ReadIds = new Set(g3.readingItems.map((i) => i.id));
  assert.equal(g3ReadIds.has('g3-02'), g3ReadIds.has('g3-10'));

  const g4 = partitionGradeItemsDisjoint(4);
  const g4ReadIds = new Set(g4.readingItems.map((i) => i.id));
  assert.equal(g4ReadIds.has('g4-09'), g4ReadIds.has('g4-10'));
});

test('FB-014: Chained sessions always alternate (interleaved), normalize legacy non-alternating orders, and reject invalid strings', () => {
  // Default fresh state is chained alternating (6 R + 6 W = 12 steps, R, W, R, W...)
  let state = createInitialAppState();
  assert.equal(state.sessionOrder, 'interleaved');
  assert.equal(state.mode, 'reading');
  assert.equal(state.session.queueSteps.length, 12);
  const expectedAlternating = [
    'reading',
    'writing',
    'reading',
    'writing',
    'reading',
    'writing',
    'reading',
    'writing',
    'reading',
    'writing',
    'reading',
    'writing',
  ];
  assert.deepEqual(
    state.session.queueSteps.map((s) => s.mode),
    expectedAlternating
  );

  // SDUI exposes only the single alternating chained order
  assert.deepEqual(
    AVAILABLE_SESSION_ORDERS.map((o) => o.id),
    ['interleaved']
  );

  // Advancing across R -> W and W -> R never emits mid-session sectionTransitionBanner
  const firstRead = getCurrentSessionItem(state);
  state = submitReadingAnswer(state, getReadingPromptForItem(firstRead).expectedReading, '2026-12-29T10:00:00.000Z', '2026-12-29');
  state = advanceToNextItem(state, '2026-12-29T10:00:05.000Z', '2026-12-29');
  assert.equal(state.session.currentIndex, 1);
  assert.equal(state.mode, 'writing');
  assert.equal(state.session.sectionTransitionBanner, null);

  const firstWrite = getCurrentSessionItem(state);
  state = submitWritingAttempt(state, { boxStrokes: getValidStrokesForItem(firstWrite) }, '2026-12-29T10:01:00.000Z', '2026-12-29');
  state = advanceToNextItem(state, '2026-12-29T10:01:05.000Z', '2026-12-29');
  assert.equal(state.session.currentIndex, 2);
  assert.equal(state.mode, 'reading');
  assert.equal(state.session.sectionTransitionBanner, null);

  // Legacy reading_first and writing_first normalize to interleaved everywhere
  for (const legacyOrder of ['reading_first', 'writing_first', 'interleaved']) {
    const viaCmd = applyCommand(createInitialAppState(), 'set_session_order', {
      sessionOrder: legacyOrder,
    });
    assert.equal(viaCmd.sessionOrder, 'interleaved');
    assert.equal(viaCmd.mode, 'reading');
    assert.deepEqual(
      viaCmd.session.queueSteps.map((s) => s.mode),
      expectedAlternating
    );

    const viaStart = applyCommand(createInitialAppState(), 'start_session', {
      grade: 2,
      mode: 'writing',
      sessionOrder: legacyOrder,
    });
    assert.equal(viaStart.sessionOrder, 'interleaved');
    assert.deepEqual(
      viaStart.session.queueSteps.map((s) => s.mode),
      expectedAlternating
    );

    const builtSteps = buildCurriculumSessionSteps({ grade: 1, sessionOrder: legacyOrder });
    assert.deepEqual(
      builtSteps.map((s) => s.mode),
      expectedAlternating
    );

    const chainedDirect = chainReadingAndWritingSteps(
      [{ itemId: 'g1-01', mode: 'reading' }, { itemId: 'g1-02', mode: 'reading' }],
      [{ itemId: 'g1-07', mode: 'writing' }],
      legacyOrder
    );
    assert.deepEqual(
      chainedDirect.map((s) => `${s.mode}:${s.itemId}`),
      ['reading:g1-01', 'writing:g1-07', 'reading:g1-02']
    );

    const prevSteps = buildPreviousReviewSteps(
      [
        { itemId: 'g1-01', mode: 'reading' },
        { itemId: 'g1-02', mode: 'reading' },
        { itemId: 'g1-07', mode: 'writing' },
      ],
      legacyOrder
    );
    assert.deepEqual(
      prevSteps.map((s) => `${s.mode}:${s.itemId}`),
      ['reading:g1-01', 'writing:g1-07', 'reading:g1-02']
    );
  }

  // Standalone reading_only / writing_only remain supported for Reading/Writing mode tabs
  const readOnly = applyCommand(createInitialAppState(), 'set_mode', { mode: 'reading' });
  assert.equal(readOnly.sessionOrder, 'reading_only');
  const writeOnly = applyCommand(readOnly, 'set_mode', { mode: 'writing' });
  assert.equal(writeOnly.sessionOrder, 'writing_only');

  // Unrecognized sessionOrder still throws 400
  assert.throws(
    () => applyCommand(createInitialAppState(), 'set_session_order', { sessionOrder: 'invalid_order' }),
    (err) => err.statusCode === 400 && /^sessionOrder must be one of: interleaved, reading_only, writing_only/.test(err.message)
  );

  // toggle_split_flip swaps R/W halves cleanly while locking to interleaved and preserving 0 overlap
  const interleaved = createInitialAppState();
  const flipped = applyCommand(writeOnly, 'toggle_split_flip');
  assert.equal(flipped.sessionOrder, 'interleaved');
  assert.equal(flipped.mode, 'reading');
  assert.equal(flipped.splitFlipped, true);
  assert.deepEqual(
    flipped.session.queueSteps.map((s) => s.mode),
    expectedAlternating
  );
  assert.notEqual(flipped.session.queueSteps[0].itemId, interleaved.session.queueSteps[0].itemId);
});

test('FB-014: stateHydrator normalizes stale legacy reading_first/writing_first state and savedSessions keys to interleaved', () => {
  // Without session object
  const noSession = hydrateLearnerState({ grade: 1, mode: 'writing', sessionOrder: 'writing_first' });
  assert.equal(noSession.sessionOrder, 'interleaved');
  assert.equal(noSession.mode, 'reading');
  assert.deepEqual(
    noSession.session.queueSteps.slice(0, 4).map((s) => s.mode),
    ['reading', 'writing', 'reading', 'writing']
  );

  // Untouched persisted curriculum session with legacy reading_first rebuilds to interleaved immediately
  const untouchedLegacy = {
    grade: 1,
    mode: 'reading',
    sessionOrder: 'reading_first',
    session: {
      source: 'curriculum',
      sessionOrder: 'reading_first',
      queueSteps: [
        { itemId: 'g1-01', mode: 'reading' },
        { itemId: 'g1-02', mode: 'reading' },
        { itemId: 'g1-07', mode: 'writing' },
      ],
      currentIndex: 0,
      completedCount: 0,
      answeredCount: 0,
      finished: false,
      attempt: { status: 'pending' },
    },
  };
  const rebuilt = hydrateLearnerState(untouchedLegacy);
  assert.equal(rebuilt.sessionOrder, 'interleaved');
  assert.equal(rebuilt.session.sessionOrder, 'interleaved');
  assert.equal(rebuilt.session.queueSteps.length, 12);
  assert.deepEqual(
    rebuilt.session.queueSteps.slice(0, 4).map((s) => s.mode),
    ['reading', 'writing', 'reading', 'writing']
  );

  // Untouched persisted curriculum session with legacy writing_first rebuilds to interleaved starting at reading
  const untouchedWriteFirst = hydrateLearnerState({
    ...untouchedLegacy,
    sessionOrder: 'writing_first',
    mode: 'writing',
    session: {
      ...untouchedLegacy.session,
      sessionOrder: 'writing_first',
    },
  });
  assert.equal(untouchedWriteFirst.sessionOrder, 'interleaved');
  assert.equal(untouchedWriteFirst.session.sessionOrder, 'interleaved');
  assert.equal(untouchedWriteFirst.mode, 'reading');
  assert.equal(untouchedWriteFirst.session.queueSteps.length, 12);
  assert.deepEqual(
    untouchedWriteFirst.session.queueSteps.slice(0, 4).map((s) => s.mode),
    ['reading', 'writing', 'reading', 'writing']
  );

  // Root-only legacy rawState.sessionOrder (session.sessionOrder omitted) rebuilds when untouched
  const rootOnlyLegacy = hydrateLearnerState({
    grade: 1,
    mode: 'reading',
    sessionOrder: 'reading_first',
    session: {
      source: 'curriculum',
      queueSteps: untouchedLegacy.session.queueSteps,
      currentIndex: 0,
      completedCount: 0,
      answeredCount: 0,
      finished: false,
      attempt: { status: 'pending' },
    },
  });
  assert.equal(rootOnlyLegacy.sessionOrder, 'interleaved');
  assert.equal(rootOnlyLegacy.session.queueSteps.length, 12);
  assert.deepEqual(
    rootOnlyLegacy.session.queueSteps.slice(0, 4).map((s) => s.mode),
    ['reading', 'writing', 'reading', 'writing']
  );

  // Step-0 legacy sessions with hints, flags, or failed attempts are preserved (NOT rebuilt)
  for (const [label, sessionPatch] of [
    ['hintVisible', { attempt: { status: 'pending', hintVisible: true, usedHint: true, recordedInBank: true } }],
    ['choiceHintVisible', { attempt: { status: 'pending', choiceHintVisible: true } }],
    ['readingFailedAttempts', { attempt: { status: 'pending', readingFailedAttempts: 1 } }],
    ['writingFailedAttempts', { attempt: { status: 'pending', writingFailedAttempts: 1 } }],
    ['flaggedSteps', { flaggedSteps: [{ itemId: 'g1-01', mode: 'reading', reasons: ['hint_used'] }] }],
    ['hintedCount', { hintedCount: 1 }],
    ['giveUpCount', { giveUpCount: 1 }],
    ['skipCount', { skipCount: 1 }],
  ]) {
    const preserved = hydrateLearnerState({
      ...untouchedLegacy,
      session: {
        ...untouchedLegacy.session,
        ...sessionPatch,
      },
    });
    assert.equal(preserved.sessionOrder, 'interleaved', `${label}: sessionOrder normalizes`);
    assert.equal(preserved.session.sessionOrder, 'interleaved', `${label}: session.sessionOrder normalizes`);
    assert.equal(
      preserved.session.queueSteps.length,
      3,
      `${label}: active step-0 legacy session must not be rebuilt/discarded`
    );
  }

  // In-progress persisted session preserves progress/steps while normalizing sessionOrder to interleaved
  const midSession = hydrateLearnerState({
    ...untouchedLegacy,
    session: {
      ...untouchedLegacy.session,
      currentIndex: 1,
      completedCount: 1,
      answeredCount: 1,
    },
  });
  assert.equal(midSession.sessionOrder, 'interleaved');
  assert.equal(midSession.session.sessionOrder, 'interleaved');
  assert.equal(midSession.session.currentIndex, 1);
  assert.equal(midSession.session.queueSteps.length, 3);

  // savedSessions canonical 1:interleaved:A takes precedence over legacy 1:reading_first:A
  // (hydrate grade 3 so initializing the active session does not clear grade 1's resume key)
  const withSaved = hydrateLearnerState({
    grade: 3,
    savedSessions: {
      '1:reading_first:A': {
        queueSteps: [{ itemId: 'g1-01', mode: 'reading' }, { itemId: 'g1-02', mode: 'reading' }],
        currentIndex: 1,
        finished: false,
      },
      '1:interleaved:A': {
        queueSteps: [{ itemId: 'g1-01', mode: 'reading' }, { itemId: 'g1-07', mode: 'writing' }, { itemId: 'g1-02', mode: 'reading' }],
        currentIndex: 2,
        finished: false,
      },
      '2:writing_first:B': {
        queueSteps: [{ itemId: 'g2-01', mode: 'reading' }, { itemId: 'g2-07', mode: 'writing' }],
        currentIndex: 1,
        finished: false,
      },
      '4:bogus_order:A': {
        queueSteps: [{ itemId: 'g4-01', mode: 'reading' }, { itemId: 'g4-02', mode: 'reading' }],
        currentIndex: 1,
        finished: false,
      },
    },
  });
  assert.deepEqual(Object.keys(withSaved.savedSessions).sort(), ['1:interleaved:A', '2:interleaved:B']);
  assert.equal(withSaved.savedSessions['1:interleaved:A'].currentIndex, 2);
  assert.equal(withSaved.savedSessions['2:interleaved:B'].sessionOrder, 'interleaved');
  assert.equal(withSaved.savedSessions['2:interleaved:B'].splitFlipped, true);
  assert.equal(withSaved.savedSessions['4:interleaved:A'], undefined, 'Unknown savedSession order token must be rejected');

  // Invalid/finished canonical entry must NOT shadow a valid legacy entry
  const fallbackToLegacy = hydrateLearnerState({
    grade: 3,
    savedSessions: {
      '1:interleaved:A': {
        queueSteps: [{ itemId: 'g1-01', mode: 'reading' }, { itemId: 'g1-02', mode: 'reading' }],
        currentIndex: 1,
        finished: true,
      },
      '1:reading_first:A': {
        queueSteps: [{ itemId: 'g1-01', mode: 'reading' }, { itemId: 'g1-07', mode: 'writing' }],
        currentIndex: 1,
        finished: false,
      },
    },
  });
  assert.equal(fallbackToLegacy.savedSessions['1:interleaved:A'].sessionOrder, 'interleaved');
  assert.equal(fallbackToLegacy.savedSessions['1:interleaved:A'].queueSteps[1].itemId, 'g1-07');

  // >12 raw entries with invalid/legacy entries listed first must NOT pre-slice out valid canonical entries
  const manyRawSaved = {};
  for (let i = 0; i < 6; i += 1) {
    manyRawSaved[`${i + 1}:bogus_order:A`] = {
      queueSteps: [{ itemId: `g${i + 1}-01`, mode: 'reading' }, { itemId: `g${i + 1}-02`, mode: 'reading' }],
      currentIndex: 1,
      finished: false,
    };
    manyRawSaved[`${i + 1}:reading_first:A`] = {
      queueSteps: [{ itemId: `g${i + 1}-01`, mode: 'reading' }, { itemId: `g${i + 1}-07`, mode: 'writing' }],
      currentIndex: 1,
      finished: false,
    };
  }
  manyRawSaved['5:interleaved:B'] = {
    queueSteps: [{ itemId: 'g5-01', mode: 'reading' }, { itemId: 'g5-07', mode: 'writing' }, { itemId: 'g5-02', mode: 'reading' }],
    currentIndex: 2,
    finished: false,
  };
  const prioritized = hydrateLearnerState({ grade: 6, mode: 'reading', savedSessions: manyRawSaved });
  assert.ok(prioritized.savedSessions['5:interleaved:B'], 'Valid canonical key after index 12 must not be pre-sliced out');
  assert.equal(prioritized.savedSessions['5:interleaved:B'].currentIndex, 2);
  assert.equal(Object.keys(prioritized.savedSessions).length, 7);

  // start_previous_review & set_session_order while in previous_review keep top-level and session sessionOrder in sync
  const flaggedBase = {
    ...createInitialAppState({ grade: 1 }),
    lastSessionFlagged: {
      grade: 1,
      source: 'curriculum',
      completedAt: '2026-12-30T00:00:00.000Z',
      steps: [{ itemId: 'g1-01', mode: 'reading', reasons: ['hint_used'] }],
    },
  };
  const revFromSingle = applyCommand(flaggedBase, 'start_previous_review', { sessionOrder: 'reading_only' });
  assert.equal(revFromSingle.source, 'previous_review');
  assert.equal(revFromSingle.sessionOrder, 'interleaved');
  assert.equal(revFromSingle.session.sessionOrder, 'interleaved');

  const revAfterSetOrder = applyCommand(revFromSingle, 'set_session_order', { sessionOrder: 'writing_only' });
  assert.equal(revAfterSetOrder.source, 'previous_review');
  assert.equal(revAfterSetOrder.sessionOrder, 'interleaved');
  assert.equal(revAfterSetOrder.session.sessionOrder, 'interleaved');
});

test('Positive coin gamification: clean (+10), combo (+5 every 3), effort (+5), graduation (+15), session bonus (+20), never negative', () => {
  let state = createInitialAppState({ grade: 1, sessionOrder: 'interleaved' });
  assert.equal(state.rewards.coins, 0);

  // 1st clean correct (reading) -> +10 (combo 1)
  state = submitReadingAnswer(state, getReadingPromptForItem(getCurrentSessionItem(state)).expectedReading, '2026-12-29T10:00:00.000Z', '2026-12-29');
  assert.equal(state.rewards.coins, COIN_RULES.CLEAN_CORRECT);
  assert.equal(state.session.comboStreak, 1);
  assert.equal(state.session.attempt.coinAward.delta, 10);
  state = advanceToNextItem(state, '2026-12-29T10:00:05.000Z', '2026-12-29');

  // 2nd clean correct (writing) -> +10 (combo 2, total 20)
  state = submitWritingAttempt(state, { boxStrokes: getValidStrokesForItem(getCurrentSessionItem(state)) }, '2026-12-29T10:00:10.000Z', '2026-12-29');
  assert.equal(state.rewards.coins, 20);
  assert.equal(state.session.comboStreak, 2);
  state = advanceToNextItem(state, '2026-12-29T10:00:15.000Z', '2026-12-29');

  // 3rd clean correct (reading) -> +10 + 5 combo bonus = +15 (combo 3, total 35)
  state = submitReadingAnswer(state, getReadingPromptForItem(getCurrentSessionItem(state)).expectedReading, '2026-12-29T10:00:20.000Z', '2026-12-29');
  assert.equal(state.rewards.coins, 35);
  assert.equal(state.session.comboStreak, 3);
  assert.equal(state.session.attempt.coinAward.delta, 15);
  state = advanceToNextItem(state, '2026-12-29T10:00:25.000Z', '2026-12-29');

  // Wrong writing answer -> 0 coins deducted, combo resets to 0
  const slash = [[{ x: 10, y: 10 }, { x: 90, y: 90 }]];
  const badStrokes = getWritingTargetsForItem(getCurrentSessionItem(state)).map(() => slash);
  state = submitWritingAttempt(state, { boxStrokes: badStrokes }, '2026-12-29T10:00:30.000Z', '2026-12-29');
  assert.equal(state.rewards.coins, 35, 'Wrong answers must NEVER deduct coins');
  assert.equal(state.session.comboStreak, 0);

  // Retry correct -> +5 effort coin (total 40)
  state = submitWritingAttempt(state, { boxStrokes: getValidStrokesForItem(getCurrentSessionItem(state)) }, '2026-12-29T10:00:35.000Z', '2026-12-29');
  assert.equal(state.rewards.coins, 40);
  assert.equal(state.session.attempt.coinAward.delta, COIN_RULES.EFFORT_CORRECT);
  state = advanceToNextItem(state, '2026-12-29T10:00:40.000Z', '2026-12-29');

  // Give Up -> 0 coins deducted
  state = giveUpCurrentItem(state, '2026-12-29T10:00:45.000Z', '2026-12-29');
  assert.equal(state.rewards.coins, 40, 'Give Up must NEVER deduct coins');
  state = advanceToNextItem(state, '2026-12-29T10:00:50.000Z', '2026-12-29');

  // Skip remaining items to finish session -> +20 Chained Session Completion Bonus (total 60)
  while (!state.session.finished) {
    state = skipCurrentItem(state, '2026-12-29T10:01:00.000Z', '2026-12-29');
  }
  assert.equal(state.session.completionBonusCoins, COIN_RULES.CHAINED_SESSION_BONUS);
  assert.equal(state.rewards.coins, 60);
  assert.equal(state.rewards.lifetimeCoins, 60);

  // Parent exchanges 50 coins for 15 min TV Time -> coins drop to 10, spentCoins = 50, ledger records entry
  const afterRedeem = applyCommand(state, 'redeem_reward', { rewardId: 'tv-15' });
  assert.equal(afterRedeem.rewards.coins, 10);
  assert.equal(afterRedeem.rewards.spentCoins, 50);
  assert.equal(afterRedeem.rewards.redemptions.length, 1);
  assert.equal(afterRedeem.rewards.redemptions[0].rewardId, 'tv-15');

  // Trying to redeem again with insufficient coins throws 400
  assert.throws(() => applyCommand(afterRedeem, 'redeem_reward', { rewardId: 'tv-15' }), /Not enough coins/i);

  // Parent adds & removes custom reward and resets defaults
  const withCustom = applyCommand(afterRedeem, 'add_parent_reward', {
    titleJa: 'こうえんで遊ぶ 30ふん',
    titleEn: 'Park 30 min',
    icon: '🚲',
    cost: 45,
  });
  const added = withCustom.rewards.catalog.find((r) => r.titleJa === 'こうえんで遊ぶ 30ふん');
  assert.ok(added);
  assert.equal(added.cost, 45);

  const removed = applyCommand(withCustom, 'remove_parent_reward', { rewardId: added.id });
  assert.equal(removed.rewards.catalog.some((r) => r.id === added.id), false);

  const restored = applyCommand(removed, 'reset_parent_rewards');
  assert.equal(restored.rewards.catalog.length, 5);
  assert.equal(restored.rewards.coins, 10, 'Resetting reward catalog preserves coin balance');
});

test('Previous-session 復習 (previous_review) chains flagged Reading & Writing words and clears when mastered cleanly', () => {
  let state = createInitialAppState({ grade: 1, sessionOrder: 'interleaved' });

  // Step 0 (Reading g1-01): use hint + answer -> flagged!
  const step0 = getCurrentSessionStep(state);
  assert.equal(step0.mode, 'reading');
  state = activateHint(state);
  state = submitReadingAnswer(state, getReadingPromptForItem(getCurrentSessionItem(state)).expectedReading);
  state = advanceToNextItem(state);

  // Step 1 (Writing g1-07): give up -> flagged!
  const step1 = getCurrentSessionStep(state);
  assert.equal(step1.mode, 'writing');
  state = giveUpCurrentItem(state);
  state = advanceToNextItem(state);

  // Answer remaining 10 items cleanly!
  while (!state.session.finished) {
    const curStep = getCurrentSessionStep(state);
    const curItem = getCurrentSessionItem(state);
    if (curStep.mode === 'reading') {
      state = submitReadingAnswer(state, getReadingPromptForItem(curItem).expectedReading);
    } else {
      state = submitWritingAttempt(state, { boxStrokes: getValidStrokesForItem(curItem) });
    }
    state = advanceToNextItem(state);
  }

  // Verify lastSessionFlagged captured ONLY the 2 flagged steps (1 reading + 1 writing)
  assert.ok(state.lastSessionFlagged);
  assert.equal(state.lastSessionFlagged.steps.length, 2);
  assert.deepEqual(
    state.lastSessionFlagged.steps.map((s) => `${s.mode}:${s.itemId}`),
    [`reading:${step0.itemId}`, `writing:${step1.itemId}`]
  );

  // Launch 復習 session -> queues exactly those 2 steps across Reading & Writing!
  let review = applyCommand(state, 'start_previous_review');
  assert.equal(review.source, 'previous_review');
  assert.equal(review.session.queueSteps.length, 2);
  assert.equal(buildSduiPayload(review).sessionProgress.isPreviousReview, true);

  // Ace both cleanly -> finishes 復習 and clears lastSessionFlagged to null!
  while (!review.session.finished) {
    const s = getCurrentSessionStep(review);
    const it = getCurrentSessionItem(review);
    if (s.mode === 'reading') {
      review = submitReadingAnswer(review, getReadingPromptForItem(it).expectedReading);
    } else {
      review = submitWritingAttempt(review, { boxStrokes: getValidStrokesForItem(it) });
    }
    review = advanceToNextItem(review);
  }
  assert.equal(review.session.finished, true);
  assert.equal(review.lastSessionFlagged, null, 'Cleanly completing 復習 clears previous-session flagged list');
});

test('Learning Streak & Parent Calendar accurately tracks streaks, skipped days, and hydration sanitization', () => {
  let history = {};
  history = recordDailyStudyActivity(history, { dateKey: '2026-12-24', mode: 'reading', itemsDelta: 6, coinsDelta: 60 });
  history = recordDailyStudyActivity(history, { dateKey: '2026-12-25', mode: 'writing', itemsDelta: 6, completedSession: true, coinsDelta: 80 });
  // 2026-12-26 is SKIPPED!
  history = recordDailyStudyActivity(history, { dateKey: '2026-12-27', mode: 'reading', itemsDelta: 6, coinsDelta: 60 });
  history = recordDailyStudyActivity(history, { dateKey: '2026-12-28', mode: 'writing', itemsDelta: 6, completedSession: true, coinsDelta: 80 });

  // Morning of Dec 29 (before today's session): currentStreak is still 2 (Dec 27-28), studiedToday=false
  const statsMorning = computeStreakStats(history, '2026-12-29');
  assert.equal(statsMorning.studiedToday, false);
  assert.equal(statsMorning.currentStreak, 2);
  assert.equal(statsMorning.longestStreak, 2);
  assert.equal(statsMorning.totalStudiedDays, 4);
  assert.equal(statsMorning.totalSkippedDays, 1);
  assert.equal(statsMorning.firstStudyDate, '2026-12-24');

  // After studying on Dec 29: currentStreak becomes 3, longestStreak becomes 3
  history = recordDailyStudyActivity(history, { dateKey: '2026-12-29', mode: 'reading', itemsDelta: 4, coinsDelta: 40 });
  const statsAfter = computeStreakStats(history, '2026-12-29');
  assert.equal(statsAfter.studiedToday, true);
  assert.equal(statsAfter.currentStreak, 3);
  assert.equal(statsAfter.longestStreak, 3);

  // Build December 2026 calendar for parents
  const cal = buildMonthCalendar(history, { year: 2026, month: 12, todayDateKey: '2026-12-29' });
  const allCells = cal.weeks.flat().filter((c) => c.inMonth);
  const byDate = new Map(allCells.map((c) => [c.dateKey, c]));

  assert.equal(byDate.get('2026-12-23').status, 'before_start');
  assert.equal(byDate.get('2026-12-24').status, 'studied');
  assert.equal(byDate.get('2026-12-25').status, 'studied');
  assert.equal(byDate.get('2026-12-26').status, 'skipped', 'Parents must clearly see Dec 26 marked as skipped');
  assert.equal(byDate.get('2026-12-29').status, 'studied');
  assert.equal(byDate.get('2026-12-30').status, 'future');
  assert.equal(cal.summary.studiedDays, 5);
  assert.equal(cal.summary.skippedDays, 1);
  assert.deepEqual(cal.summary.skippedDates, ['2026-12-26']);

  // Hydration sanitizes corrupted rewards, studyHistory, and lastSessionFlagged safely
  const hydrated = hydrateLearnerState({
    grade: 2,
    sessionOrder: 'interleaved',
    splitFlipped: true,
    rewards: { coins: -50, lifetimeCoins: 'abc', catalog: 'invalid', redemptions: [null, { id: 'ok', titleJa: 'TV', cost: 20 }] },
    studyHistory: { 'invalid-date': { itemsAnswered: 99 }, '2026-12-29': { itemsAnswered: 3, coinsEarned: 30 } },
    lastSessionFlagged: { grade: 2, steps: [{ itemId: 'g2-01', mode: 'reading', reasons: ['hint_used'] }, { itemId: 'bad', mode: 'reading' }] },
  });
  assert.equal(hydrated.sessionOrder, 'interleaved');
  assert.equal(hydrated.splitFlipped, true);
  assert.equal(hydrated.rewards.coins, 0);
  assert.equal(hydrated.rewards.catalog.length, 5);
  assert.equal(Object.keys(hydrated.studyHistory).length, 1);
  assert.equal(hydrated.lastSessionFlagged.steps.length, 1);
  assert.equal(hydrated.lastSessionFlagged.steps[0].itemId, 'g2-01');
});

test('Pure skipping without answering never awards completion bonus or fakes a studied calendar day', () => {
  let state = createInitialAppState({ grade: 1, sessionOrder: 'interleaved' });
  while (!state.session.finished) {
    state = skipCurrentItem(state, '2026-12-29T12:00:00.000Z', '2026-12-29');
  }
  assert.equal(state.rewards.coins, 0);
  assert.equal(state.session.completionBonusCoins, 0);
  assert.equal(state.studyHistory['2026-12-29'], undefined, 'Pure skipping must not create a fake studied day on parent calendar');
  assert.equal(state.lastSessionFlagged.steps.length, 12, 'All 12 skipped steps are captured for 復習');
});

test('FB-004: Reading mode incrementally reduces effort coins on repeated errors (with & without hint), floors at +1, resets per card, and leaves writing unchanged', () => {
  // Direct helper boundary checks
  assert.equal(COIN_RULES.READING_RETRY_PENALTY, 1);
  assert.equal(COIN_RULES.MIN_EFFORT_COINS, 1);
  assert.equal(computeEffortCoinAmount({ mode: 'reading', failedAttempts: 0 }), 5);
  assert.equal(computeEffortCoinAmount({ mode: 'reading', failedAttempts: 1 }), 5);
  assert.equal(computeEffortCoinAmount({ mode: 'reading', failedAttempts: 2 }), 4);
  assert.equal(computeEffortCoinAmount({ mode: 'reading', failedAttempts: 3 }), 3);
  assert.equal(computeEffortCoinAmount({ mode: 'reading', failedAttempts: 4 }), 2);
  assert.equal(computeEffortCoinAmount({ mode: 'reading', failedAttempts: 5 }), 1);
  assert.equal(computeEffortCoinAmount({ mode: 'reading', failedAttempts: 100 }), 1);
  assert.equal(computeEffortCoinAmount({ mode: 'reading', failedAttempts: -3 }), 5);
  assert.equal(computeEffortCoinAmount({ mode: 'reading', failedAttempts: Number.NaN }), 5);
  assert.equal(computeEffortCoinAmount({ mode: 'writing', failedAttempts: 5 }), 5);

  const expectedReadingAward = (errors, { hint = false, hintFirst = false, choiceHint = false } = {}) => {
    let s = createInitialAppState({ grade: 1, mode: 'reading' });
    // Advance to g1-04 (山川) to mirror FB-004 context
    while (getCurrentSessionItem(s)?.id !== 'g1-04') {
      s = advanceToNextItem(s);
    }
    const startingCoins = s.rewards.coins;
    if (hintFirst && hint) s = activateHint(s);
    if (hintFirst && choiceHint) s = activateChoiceHint(s);

    // Blank and English-meaning nudges must NOT increment readingFailedAttempts
    s = submitReadingAnswer(s, '   ');
    assert.equal(s.session.attempt.readingFailedAttempts, 0);
    s = submitReadingAnswer(s, 'mountains');
    assert.equal(s.session.attempt.readingFailedAttempts, 0);

    for (let i = 0; i < errors; i += 1) {
      s = submitReadingAnswer(s, `まちがい${i}`);
      assert.equal(s.session.attempt.readingFailedAttempts, i + 1);
      assert.equal(s.rewards.coins, startingCoins, 'Wrong attempts must never deduct wallet balance');
    }

    if (!hintFirst && hint) s = activateHint(s);
    if (!hintFirst && choiceHint) s = activateChoiceHint(s);

    const solved = submitReadingAnswer(s, 'やまかわ');
    // Double-submit stays strictly idempotent (no duplicate coin award)
    assert.equal(submitReadingAnswer(solved, 'やまかわ'), solved);
    return solved;
  };

  // Without hint: 0 -> 10, 1 -> 5, 2 -> 4, 3 -> 3, 4 -> 2, 5 -> 1, 7 -> 1
  const noHint0 = expectedReadingAward(0);
  assert.equal(noHint0.session.attempt.coinAward.delta, 10);
  assert.equal(noHint0.session.attempt.coinAward.breakdown[0].labelJa, 'はなまるせいかい');

  const noHint1 = expectedReadingAward(1);
  assert.equal(noHint1.session.attempt.coinAward.delta, 5);
  assert.equal(noHint1.session.attempt.coinAward.breakdown[0].labelJa, 'がんばり');
  assert.equal(noHint1.session.attempt.coinAward.breakdown[0].labelEn, 'Effort');

  for (const [errors, expectedDelta] of [
    [2, 4],
    [3, 3],
    [4, 2],
    [5, 1],
    [7, 1],
  ]) {
    const res = expectedReadingAward(errors);
    assert.equal(res.session.attempt.coinAward.delta, expectedDelta, `Expected +${expectedDelta} for ${errors} errors (no hint)`);
    assert.equal(res.rewards.coins, expectedDelta);
    assert.equal(
      res.session.attempt.coinAward.breakdown[0].labelJa,
      `がんばり（${errors}かいまちがい）`
    );
    assert.equal(
      res.session.attempt.coinAward.breakdown[0].labelEn,
      `Effort (${errors} errors)`
    );
  }

  // With English hint (both after errors and before errors) and 4-choice hint
  assert.equal(expectedReadingAward(0, { hint: true }).session.attempt.coinAward.delta, 5);
  assert.equal(expectedReadingAward(1, { hint: true }).session.attempt.coinAward.delta, 5);
  assert.equal(expectedReadingAward(2, { hint: true }).session.attempt.coinAward.delta, 4);
  assert.equal(expectedReadingAward(2, { hint: true, hintFirst: true }).session.attempt.coinAward.delta, 4);
  assert.equal(expectedReadingAward(3, { hint: true }).session.attempt.coinAward.delta, 3);
  assert.equal(expectedReadingAward(4, { choiceHint: true, hintFirst: true }).session.attempt.coinAward.delta, 2);
  assert.equal(expectedReadingAward(6, { hint: true }).session.attempt.coinAward.delta, 1);

  // Advancing to next card resets readingFailedAttempts so clean recall earns full +10
  const afterCard = advanceToNextItem(expectedReadingAward(4, { hint: true }));
  assert.equal(afterCard.session.attempt.readingFailedAttempts, 0);
  const nextClean = submitReadingAnswer(
    afterCard,
    getReadingPromptForItem(getCurrentSessionItem(afterCard)).expectedReading
  );
  assert.equal(nextClean.session.attempt.coinAward.delta, 10);

  // Writing mode effort award remains flat +5 even after 3 errors
  let wState = createInitialAppState({ grade: 1, mode: 'writing' });
  const wItem = getCurrentSessionItem(wState);
  const slash = [[{ x: 10, y: 10 }, { x: 90, y: 90 }]];
  const badStrokes = getWritingTargetsForItem(wItem).map(() => slash);
  for (let i = 0; i < 3; i += 1) {
    wState = submitWritingAttempt(wState, { boxStrokes: badStrokes });
  }
  wState = submitWritingAttempt(wState, { boxStrokes: getValidStrokesForItem(wItem) });
  assert.equal(wState.session.attempt.coinAward.delta, COIN_RULES.EFFORT_CORRECT);
  assert.equal(wState.session.attempt.coinAward.breakdown[0].labelJa, 'がんばり');
  assert.equal(wState.session.attempt.coinAward.breakdown[0].labelEn, 'Effort');
});

test('FB-005: rewardEngine normalizes legacy effort-coin labels onto single currency', () => {
  const awarded = awardCoins(createInitialRewardsState(), {
    delta: 9,
    reason: 'reading_correct',
    breakdown: [
      { labelJa: 'がんばりコイン', labelEn: 'Effort Coin', amount: 5 },
      { labelJa: 'がんばりコイン（3かいまちがい）', labelEn: 'Effort Coin (3 errors)', amount: 4 },
      { labelJa: 'がんばりコイン (2 errors)', labelEn: 'Effort Coin  (2 errors)', amount: 2 },
    ],
    nowIso: '2026-12-30T00:00:00.000Z',
  });
  assert.deepEqual(awarded.lastCoinEvent.breakdown, [
    { labelJa: 'がんばり', labelEn: 'Effort', amount: 5 },
    { labelJa: 'がんばり（3かいまちがい）', labelEn: 'Effort (3 errors)', amount: 4 },
    { labelJa: 'がんばり (2 errors)', labelEn: 'Effort (2 errors)', amount: 2 },
  ]);

  const sanitized = sanitizeRewardsState({
    coins: 5,
    lifetimeCoins: 5,
    spentCoins: 0,
    lastCoinEvent: {
      delta: 5,
      reason: 'reading_correct',
      breakdown: [
        { labelJa: 'がんばりコイン', labelEn: 'Effort Coin', amount: 5 },
        { labelJa: 'はなまるせいかい', labelEn: 'Clean Correct', amount: 10 },
      ],
      timestamp: '2026-12-30T00:00:00.000Z',
    },
  });
  assert.deepEqual(sanitized.lastCoinEvent.breakdown, [
    { labelJa: 'がんばり', labelEn: 'Effort', amount: 5 },
    { labelJa: 'はなまるせいかい', labelEn: 'Clean Correct', amount: 10 },
  ]);
});
