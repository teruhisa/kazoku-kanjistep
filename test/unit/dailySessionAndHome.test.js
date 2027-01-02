import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VALID_GRADES,
  getItemsForGrade,
  getReadingPromptForItem,
  getStrokeDataForChar,
  getWritingTargetsForItem,
} from '../../src/domain/curriculum.js';
import {
  DAILY_SESSION_LIMIT,
  assertDailySessionAllowed,
  buildSessionSequenceSignature,
  buildSessionSignature,
  createEmptyDailyProgress,
  ensureDailyProgressForDate,
  getDailySessionStatus,
  recordCompletedDailySession,
  sanitizeDailyProgress,
} from '../../src/domain/dailySessionTracker.js';
import {
  buildRefreshedSingleModeSteps,
  partitionGradeItemsVariant,
  selectFreshCurriculumPlan,
} from '../../src/domain/sessionPlanner.js';
import {
  advanceToNextItem,
  createInitialAppState,
  getCurrentSessionItem,
  getCurrentSessionStep,
  giveUpCurrentItem,
  skipCurrentItem,
  submitReadingAnswer,
  submitWritingAttempt,
} from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';
import { localizeErrorMessageJa } from '../../public/js/uiErrorMessages.js';
import { buildCardSessionKey } from '../../public/js/cardDraftSync.js';

function getValidStrokesForItem(item) {
  return getWritingTargetsForItem(item).map((t) =>
    (getStrokeDataForChar(t.char)?.strokes || []).map((s) => parseSvgPathToPoints(s.d))
  );
}

function completeCurrentSession(state, { nowIso = '2026-12-30T10:00:00.000Z', todayDateKey = '2026-12-30' } = {}) {
  let s = state;
  while (!s.session.finished) {
    const step = getCurrentSessionStep(s);
    const item = getCurrentSessionItem(s);
    if (step.mode === 'reading') {
      s = submitReadingAnswer(s, getReadingPromptForItem(item).expectedReading, nowIso, todayDateKey);
    } else {
      s = submitWritingAttempt(s, { boxStrokes: getValidStrokesForItem(item) }, nowIso, todayDateKey);
    }
    s = advanceToNextItem(s, nowIso, todayDateKey);
  }
  return s;
}

test('FB-015: dailySessionTracker enforces DAILY_SESSION_LIMIT = 4, tracks practiced items/signatures, and resets on day rollover', () => {
  assert.equal(DAILY_SESSION_LIMIT, 4);

  const day1 = '2026-12-30';
  const day2 = '2026-12-31';

  let daily = createEmptyDailyProgress(day1);
  assert.equal(daily.dateKey, day1);
  assert.equal(daily.sessionsCompleted, 0);
  assert.deepEqual(daily.practicedItemIds, []);
  assert.deepEqual(daily.completedSignatures, []);

  // Record 4 sessions across day 1
  for (let i = 0; i < 4; i += 1) {
    assert.doesNotThrow(() => assertDailySessionAllowed(daily, { todayDateKey: day1 }));
    const step = [{ itemId: `g1-0${i + 1}`, mode: 'reading' }];
    daily = recordCompletedDailySession(daily, {
      queueSteps: step,
      nowIso: `${day1}T10:0${i}:00.000Z`,
      todayDateKey: day1,
    });
  }

  assert.equal(daily.sessionsCompleted, 4);
  assert.equal(daily.practicedItemIds.length, 4);
  assert.equal(daily.completedSignatures.length, 4);

  // 5th session on same day is strictly rejected with statusCode 400 and code DAILY_LIMIT_REACHED
  assert.throws(
    () => assertDailySessionAllowed(daily, { todayDateKey: day1 }),
    (err) => err.statusCode === 400 && err.code === 'DAILY_LIMIT_REACHED'
  );

  const statusAtCap = getDailySessionStatus(daily, { todayDateKey: day1 });
  assert.equal(statusAtCap.sessionsCompletedToday, 4);
  assert.equal(statusAtCap.remainingSessionsToday, 0);
  assert.equal(statusAtCap.dailyLimitReached, true);
  assert.equal(statusAtCap.slots.filter((s) => s.status === 'completed').length, 4);
  assert.match(statusAtCap.statusMessageEn, /come back tomorrow/i);
  assert.match(statusAtCap.statusMessageJa, /また あした/);

  // Calendar day rollover automatically resets count, practiced IDs, and signatures!
  const rolledOver = ensureDailyProgressForDate(daily, day2);
  assert.equal(rolledOver.dateKey, day2);
  assert.equal(rolledOver.sessionsCompleted, 0);
  assert.equal(rolledOver.setIndex, 0);
  assert.deepEqual(rolledOver.practicedItemIds, []);
  assert.deepEqual(rolledOver.practicedStepKeys, []);
  assert.deepEqual(rolledOver.completedSignatures, []);
  assert.deepEqual(rolledOver.completedSequenceSignatures, []);
  assert.doesNotThrow(() => assertDailySessionAllowed(rolledOver, { todayDateKey: day2 }));

  // Sanitization rejects bad types, unknown item IDs, and mismatched dates
  const dirty = sanitizeDailyProgress(
    {
      dateKey: day1,
      sessionsCompleted: '2',
      setIndex: -1,
      practicedItemIds: ['g1-01', 'invalid-id', 'g1-01', 42],
      practicedStepKeys: ['reading:g1-01', 'bogus:g1-01', 'writing:fake'],
      completedSignatures: ['sig-a', '', 'sig-a'],
    },
    { todayDateKey: day1 }
  );
  assert.equal(dirty.sessionsCompleted, 2);
  assert.equal(dirty.setIndex, 2);
  assert.deepEqual(dirty.practicedItemIds, ['g1-01']);
  assert.deepEqual(dirty.practicedStepKeys, ['reading:g1-01']);
  assert.deepEqual(dirty.completedSignatures, ['sig-a']);
});

test('FB-015: ALL 6 MEXT grades refresh into 4 strictly distinct, zero-overlap 6R+6W sets on the same day', () => {
  const day = '2026-12-30';
  for (const grade of VALID_GRADES) {
    let daily = createEmptyDailyProgress(day);
    const signatures = [];
    let session1StepKeys = null;

    for (let s = 0; s < 4; s += 1) {
      const plan = selectFreshCurriculumPlan({
        grade,
        sessionOrder: 'interleaved',
        dailyProgress: daily,
        todayDateKey: day,
        forceRefresh: s > 0,
      });

      assert.equal(plan.overlapKanji.length, 0, `Grade ${grade} set ${s + 1} must have 0 kanji overlap`);
      assert.equal(plan.queueSteps.length, 12, `Grade ${grade} set ${s + 1} must have 12 steps`);
      const rCount = plan.queueSteps.filter((x) => x.mode === 'reading').length;
      const wCount = plan.queueSteps.filter((x) => x.mode === 'writing').length;
      assert.equal(rCount, 6, `Grade ${grade} set ${s + 1} must have 6 reading steps`);
      assert.equal(wCount, 6, `Grade ${grade} set ${s + 1} must have 6 writing steps`);

      // Must strictly alternate R, W, R, W... (preserving FB-014)
      assert.deepEqual(
        plan.queueSteps.map((x) => x.mode),
        ['reading', 'writing', 'reading', 'writing', 'reading', 'writing', 'reading', 'writing', 'reading', 'writing', 'reading', 'writing']
      );

      const stepKeys = new Set(plan.queueSteps.map((x) => `${x.mode}:${x.itemId}`));
      if (s === 0) {
        session1StepKeys = stepKeys;
      } else if (s === 1) {
        // Session 2 must have ZERO overlapping (mode, itemId) pairs vs Session 1!
        const overlap = [...stepKeys].filter((k) => session1StepKeys.has(k));
        assert.equal(
          overlap.length,
          0,
          `Grade ${grade} Session 2 must share 0 (mode, itemId) pairs with Session 1`
        );
      }

      signatures.push(plan.sessionSignature);
      daily = recordCompletedDailySession(daily, { queueSteps: plan.queueSteps, todayDateKey: day });
    }

    assert.equal(
      new Set(signatures).size,
      4,
      `Grade ${grade} must produce 4 unique non-repeating set signatures`
    );

    // Direct partition check: connected-component pairs stay together in every variant (e.g. G3 運動/動物, G4 努力/協力)
    for (let v = 0; v < 4; v += 1) {
      const part = partitionGradeItemsVariant(grade, { variant: v });
      assert.equal(part.overlapKanji.length, 0);
      if (grade === 3) {
        const readIds = new Set(part.readingItems.map((i) => i.id));
        assert.equal(readIds.has('g3-02'), readIds.has('g3-10'));
      }
      if (grade === 4) {
        const readIds = new Set(part.readingItems.map((i) => i.id));
        assert.equal(readIds.has('g4-09'), readIds.has('g4-10'));
      }
    }
  }
});

test('FB-015: single-mode refresh excludes practiced items when pool > size and avoids repeating identical sequences on small pools', () => {
  const g1Items = getItemsForGrade(1); // 12 items

  // Case A: pool (12) >= 2 * sessionSize (4) -> sessions 1..3 draw strictly disjoint item subsets!
  let excluded = [];
  let avoidSigs = [];
  let avoidSeqSigs = [];
  const seenItemIds = new Set();
  for (let v = 0; v < 3; v += 1) {
    const steps = buildRefreshedSingleModeSteps({
      items: g1Items,
      mode: 'reading',
      variant: v,
      sessionSize: 4,
      excludeStepKeys: excluded,
      avoidSignatures: avoidSigs,
      avoidSequenceSignatures: avoidSeqSigs,
    });
    assert.equal(steps.length, 4);
    for (const st of steps) {
      assert.equal(seenItemIds.has(st.itemId), false, `Expected disjoint item ${st.itemId} on subset session ${v + 1}`);
      seenItemIds.add(st.itemId);
      excluded.push(`${st.mode}:${st.itemId}`);
    }
    avoidSigs.push(buildSessionSignature(steps));
    avoidSeqSigs.push(buildSessionSequenceSignature(steps));
  }
  assert.equal(seenItemIds.size, 12);

  // Case B: tiny pool of 2 items across 4 sessions -> never empty, avoids repeating exact sequence back-to-back
  const tinyPool = g1Items.slice(0, 2);
  let tinyExcluded = [];
  let tinySeqSigs = [];
  const seqs = [];
  for (let v = 0; v < 2; v += 1) {
    const steps = buildRefreshedSingleModeSteps({
      items: tinyPool,
      mode: 'reading',
      variant: v,
      sessionSize: 2,
      excludeStepKeys: tinyExcluded,
      avoidSequenceSignatures: tinySeqSigs,
    });
    assert.equal(steps.length, 2);
    const seq = buildSessionSequenceSignature(steps);
    seqs.push(seq);
    tinyExcluded = [...new Set([...tinyExcluded, ...steps.map((s) => `${s.mode}:${s.itemId}`)])];
    tinySeqSigs.push(seq);
  }
  assert.notEqual(seqs[0], seqs[1], 'Tiny pool session 2 must rotate sequence so it differs from session 1');

  // Case C: empty pool returns empty safely without throwing
  assert.deepEqual(buildRefreshedSingleModeSteps({ items: [], mode: 'reading' }), []);

  // Case D: Full 12-item reading_only produces 4 distinct sequence signatures across a day
  const fullDaySeqs = [];
  let daily = createEmptyDailyProgress('2026-12-30');
  for (let s = 0; s < 4; s += 1) {
    const plan = selectFreshCurriculumPlan({
      grade: 1,
      sessionOrder: 'reading_only',
      dailyProgress: daily,
      todayDateKey: '2026-12-30',
      forceRefresh: s > 0,
    });
    assert.equal(plan.queueSteps.length, 12);
    fullDaySeqs.push(plan.sequenceSignature);
    daily = recordCompletedDailySession(daily, { queueSteps: plan.queueSteps, todayDateKey: '2026-12-30' });
  }
  assert.equal(new Set(fullDaySeqs).size, 4);
});

test('FB-015: full 4-session daily lifecycle via applyCommand rejects session 5, keeps parent/home/reward commands open, and resets on next day', () => {
  const day1 = '2026-12-30';
  const day2 = '2026-12-31';
  const opts1 = { nowIso: `${day1}T09:00:00.000Z`, todayDateKey: day1 };
  const opts2 = { nowIso: `${day2}T09:00:00.000Z`, todayDateKey: day2 };

  // Initial state lands on Home Screen with 0/4
  let state = createInitialAppState({ grade: 1, todayDateKey: day1 });
  let sdui = buildSduiPayload(state, { todayDateKey: day1 });
  assert.equal(sdui.activeView, 'home');
  assert.equal(sdui.homeScreen.active, true);
  assert.equal(sdui.homeScreen.hasInProgressSession, false);
  assert.equal(sdui.homeScreen.primaryCta.action, 'start_session');
  assert.equal(sdui.dailySessions.sessionsCompletedToday, 0);
  assert.equal(sdui.dailySessions.remainingSessionsToday, 4);
  assert.equal(sdui.dailySessions.dailyLimitReached, false);

  // Start session 1 from Home -> enters study view
  state = applyCommand(state, 'start_next_session', {}, opts1);
  assert.equal(state.activeView, 'study');

  // Hint on card 0 then go Home -> hasInProgressSession=true & resume keeps position
  state = applyCommand(state, 'activate_hint', {}, opts1);
  state = applyCommand(state, 'go_home', {}, opts1);
  sdui = buildSduiPayload(state, { todayDateKey: day1 });
  assert.equal(sdui.activeView, 'home');
  assert.equal(sdui.homeScreen.hasInProgressSession, true);
  assert.equal(sdui.homeScreen.primaryCta.action, 'resume_session');
  assert.equal(sdui.dailySessions.slots[0].status, 'in_progress');

  state = applyCommand(state, 'resume_session', {}, opts1);
  assert.equal(state.activeView, 'study');
  assert.equal(state.session.attempt.hintVisible, true);

  // Complete Sessions 1, 2, 3, 4 on day1 -> verify distinct signatures & cap progression
  const completedSigs = [];
  for (let n = 1; n <= 4; n += 1) {
    completedSigs.push(state.session.sessionSignature);
    state = completeCurrentSession(state, opts1);
    sdui = buildSduiPayload(state, { todayDateKey: day1 });
    assert.equal(sdui.dailySessions.sessionsCompletedToday, n);
    assert.equal(sdui.dailySessions.remainingSessionsToday, 4 - n);
    if (n < 4) {
      assert.equal(sdui.dailySessions.dailyLimitReached, false);
      state = applyCommand(state, 'start_next_session', {}, opts1);
      assert.equal(state.activeView, 'study');
    } else {
      assert.equal(sdui.dailySessions.dailyLimitReached, true);
      assert.equal(sdui.homeScreen.primaryCta.disabled, true);
      assert.equal(sdui.homeScreen.primaryCta.action, 'daily_limit_reached');
    }
  }
  assert.equal(new Set(completedSigs).size, 4, 'All 4 same-day sessions must have unique kanji set signatures');

  // Attempting a 5th session via any session-launching command throws 400 DAILY_LIMIT_REACHED
  for (const [cmd, payload] of [
    ['start_next_session', {}],
    ['start_session', { source: 'curriculum' }],
    ['start_reinforcement', { mode: 'reading' }],
    ['practice_bank_item', { itemId: 'g1-01', mode: 'reading' }],
    ['start_previous_review', {}],
    ['toggle_split_flip', {}],
    ['set_mode', { mode: 'writing' }],
    ['set_session_order', { sessionOrder: 'interleaved' }],
    ['resume_session', {}],
  ]) {
    assert.throws(
      () => applyCommand(state, cmd, payload, opts1),
      (err) => err.statusCode === 400 && err.code === 'DAILY_LIMIT_REACHED',
      `Command ${cmd} must be refused at 4/4 daily limit`
    );
  }

  // Non-session commands (go_home, companion, design, parent select_grade for tomorrow, rewards) stay allowed!
  state = applyCommand(state, 'go_home', {}, opts1);
  assert.equal(state.activeView, 'home');
  state = applyCommand(state, 'set_companion_mode', { companionMode: 'corgi' }, opts1);
  assert.equal(state.companionMode, 'corgi');
  state = applyCommand(state, 'select_grade', { grade: 2 }, opts1);
  assert.equal(state.grade, 2);
  assert.equal(state.session.finished, true, 'select_grade at 4/4 must NOT bypass cap by starting a 5th session');

  // Verify Japanese error localization for daily limit error
  const localized = localizeErrorMessageJa('Daily session limit reached (4/4). Great job today! Come back tomorrow.');
  assert.match(localized, /4かい/);
  assert.match(localized, /また あした/);
  assert.equal(/[A-Za-z]/.test(localized), false);

  // Hydrating on the NEXT calendar day automatically resets to 0/4 and allows a fresh session!
  const nextDayHydrated = hydrateLearnerState(state, { todayDateKey: day2 });
  assert.equal(nextDayHydrated.dailyProgress.dateKey, day2);
  assert.equal(nextDayHydrated.dailyProgress.sessionsCompleted, 0);
  assert.deepEqual(nextDayHydrated.dailyProgress.completedSignatures, []);
  const nextDayStart = applyCommand(nextDayHydrated, 'start_next_session', {}, opts2);
  assert.equal(nextDayStart.activeView, 'study');
  assert.equal(nextDayStart.grade, 2);
  assert.equal(nextDayStart.session.finished, false);
  // Multi-day progression on expanded grades advances to unseen kanji variants (>= 4) rather than repeating Day 1 Variant 0
  assert.ok(nextDayStart.session.setVariant >= 4, `Expected Day 2 to advance to unseen expanded variant, got ${nextDayStart.session.setVariant}`);
});

test('FB-015: pure skipping without answering does not consume a daily session slot', () => {
  const day = '2026-12-30';
  let state = createInitialAppState({ grade: 1, todayDateKey: day });
  while (!state.session.finished) {
    state = skipCurrentItem(state, `${day}T10:00:00.000Z`, day);
  }
  assert.equal(state.dailyProgress.sessionsCompleted, 0);
  const sdui = buildSduiPayload(state, { todayDateKey: day });
  assert.equal(sdui.dailySessions.sessionsCompletedToday, 0);
  assert.equal(sdui.dailySessions.dailyLimitReached, false);

  // Still able to give up 1 item and finish -> counts as 1 completed session!
  let s2 = applyCommand(state, 'start_next_session', {}, { todayDateKey: day });
  s2 = giveUpCurrentItem(s2, `${day}T10:05:00.000Z`, day);
  s2 = advanceToNextItem(s2, `${day}T10:05:00.000Z`, day);
  while (!s2.session.finished) {
    s2 = skipCurrentItem(s2, `${day}T10:05:00.000Z`, day);
  }
  assert.equal(s2.dailyProgress.sessionsCompleted, 1);
});

test('FB-015: hydrateLearnerState restores legacy mid-session state into study view and fresh/empty state into home view', () => {
  const day = '2026-12-30';
  const fresh = hydrateLearnerState(null, { todayDateKey: day });
  assert.equal(fresh.activeView, 'home');

  const legacyMid = hydrateLearnerState(
    {
      grade: 1,
      mode: 'reading',
      session: {
        source: 'curriculum',
        queueSteps: [
          { itemId: 'g1-01', mode: 'reading' },
          { itemId: 'g1-07', mode: 'writing' },
        ],
        currentIndex: 1,
        completedCount: 1,
        answeredCount: 1,
        finished: false,
      },
    },
    { todayDateKey: day }
  );
  assert.equal(legacyMid.activeView, 'study');
  assert.equal(legacyMid.dailyProgress.sessionsCompleted, 0);

  const explicitHome = hydrateLearnerState(
    {
      grade: 1,
      mode: 'reading',
      activeView: 'home',
      dailyProgress: {
        dateKey: day,
        sessionsCompleted: 3,
        setIndex: 3,
        practicedItemIds: ['g1-01'],
        practicedStepKeys: ['reading:g1-01'],
        completedSignatures: ['reading:g1-01'],
      },
    },
    { todayDateKey: day }
  );
  assert.equal(explicitHome.activeView, 'home');
  assert.equal(explicitHome.dailyProgress.sessionsCompleted, 3);
});

test('FB-015 EGM: toggle_split_flip and Home start_next_session skip active unfinished set, honor flip direction, and never wipe progress to reload same set', () => {
  const day = '2026-12-30';
  const opts = { nowIso: `${day}T10:00:00.000Z`, todayDateKey: day };

  // Start Session 1 (variant 0, splitFlipped=false) and begin card 0 (hint used)
  let state = applyCommand(createInitialAppState({ grade: 1, todayDateKey: day }), 'start_next_session', {}, opts);
  const sig1 = state.session.sessionSignature;
  assert.equal(state.session.setVariant, 0);
  state = applyCommand(state, 'activate_hint', {}, opts);

  // Going Home while unfinished on セット1 advertises a distinct non-overlapping set (NOT セット1!),
  // and clicking start_next_session switches to that distinct set with 0 item overlap
  const homeDuring1 = buildSduiPayload(applyCommand(state, 'go_home', {}, opts), { todayDateKey: day });
  assert.notEqual(homeDuring1.dailySessions.nextSetVariant, 0);
  assert.equal(homeDuring1.dailySessions.nextSetLabelJa, `セット${homeDuring1.dailySessions.nextSetVariant + 1}`);
  assert.equal(homeDuring1.homeScreen.nextSetHasAlternative, true);

  const switchedFromHome = applyCommand(applyCommand(state, 'go_home', {}, opts), 'start_next_session', {}, opts);
  assert.notEqual(switchedFromHome.session.sessionSignature, sig1);
  assert.equal(switchedFromHome.session.setVariant, homeDuring1.dailySessions.nextSetVariant);

  // Complete Session 1 (v0), enter Session 2 (fresh non-overlapping set) -> toggle_split_flip moves to an opposite-polarity distinct set!
  state = completeCurrentSession(state, opts);
  state = applyCommand(state, 'start_next_session', {}, opts);
  assert.notEqual(state.session.setVariant, 0);
  const s2Sig = state.session.sessionSignature;
  const s2TargetFlip = !state.splitFlipped;

  const flippedInS2 = applyCommand(state, 'toggle_split_flip', {}, opts);
  assert.notEqual(flippedInS2.session.sessionSignature, sig1);
  assert.notEqual(flippedInS2.session.sessionSignature, s2Sig);
  assert.equal(flippedInS2.splitFlipped, s2TargetFlip);
  assert.equal(flippedInS2.session.setLabelJa, `セット${flippedInS2.session.setVariant + 1}`);

  // Complete Session 2 (v1), enter Session 3 -> toggle_split_flip moves to a distinct flipped set (never reloads same set)
  state = completeCurrentSession(state, opts);
  state = applyCommand(state, 'start_next_session', {}, opts);
  const s3Sig = state.session.sessionSignature;
  const s3TargetFlip = !state.splitFlipped;
  const flippedInS3 = applyCommand(state, 'toggle_split_flip', {}, opts);
  assert.equal(flippedInS3.splitFlipped, s3TargetFlip);
  assert.notEqual(flippedInS3.session.sessionSignature, s3Sig);
  assert.notEqual(flippedInS3.session.sessionSignature, s2Sig);
  assert.notEqual(flippedInS3.session.sessionSignature, sig1);

  // Complete Session 3, enter Session 4 -> toggle_split_flip moves to another distinct unseen set (never reloads same set)
  state = completeCurrentSession(state, opts);
  state = applyCommand(state, 'start_next_session', {}, opts);
  const s4Sig = state.session.sessionSignature;
  const flippedInS4 = applyCommand(state, 'toggle_split_flip', {}, opts);
  assert.notEqual(flippedInS4.session.sessionSignature, s4Sig);
  assert.notEqual(flippedInS4.session.sessionSignature, s3Sig);
  assert.notEqual(flippedInS4.session.sessionSignature, s2Sig);
  assert.notEqual(flippedInS4.session.sessionSignature, sig1);

  // Verify buildCardSessionKey distinguishes setVariant even if itemId/index match
  const pA = buildSduiPayload(flippedInS2, { todayDateKey: day });
  const pB = {
    ...pA,
    sessionProgress: { ...pA.sessionProgress, setVariant: 9 },
  };
  assert.notEqual(buildCardSessionKey(pA), buildCardSessionKey(pB));

  // Verify direct excludeSignatures honors preferredSplitFlipped while minimizing item overlap
  const direct = selectFreshCurriculumPlan({
    grade: 1,
    sessionOrder: 'interleaved',
    preferredSplitFlipped: true,
    excludeSignatures: [sig1],
    dailyProgress: createEmptyDailyProgress(day),
    todayDateKey: day,
    forceRefresh: true,
  });
  assert.notEqual(direct.sessionSignature, sig1);
  assert.equal(direct.splitFlipped, true);
  assert.equal(direct.hasAlternative, true);
});

test('FB-015 EGM: sanitizeSavedSessions preserves set metadata, normalizeDateKey rejects impossible dates, reset_progress resets splitFlipped, and finished summary keeps original grade', () => {
  const day = '2026-12-30';

  // Impossible date key falls back cleanly instead of persisting '2026-99-99'
  const badDate = sanitizeDailyProgress(
    { dateKey: '2026-99-99', sessionsCompleted: 3, practicedItemIds: ['g1-01'] },
    { todayDateKey: '2026-99-99' }
  );
  assert.notEqual(badDate.dateKey, '2026-99-99');
  assert.equal(badDate.sessionsCompleted, 0);

  // Singular English status message when remaining === 1
  const oneLeft = getDailySessionStatus(
    { dateKey: day, sessionsCompleted: 3, setIndex: 3, practicedItemIds: [], practicedStepKeys: [], completedSignatures: [] },
    { todayDateKey: day }
  );
  assert.match(oneLeft.statusMessageEn, /1 more session left/);

  // Dynamic limit extraction in localizeErrorMessageJa
  assert.equal(
    localizeErrorMessageJa('Daily session limit reached (3/3). Great job today! Come back tomorrow.'),
    'きょうの れんしゅう（3かい）は ぜんぶ おわったよ！また あした がんばろう！'
  );
  assert.equal(
    localizeErrorMessageJa('Daily session limit reached'),
    'きょうの れんしゅうは ぜんぶ おわったよ！また あした がんばろう！'
  );

  // sanitizeSavedSessions preserves setVariant, setLabelJa, sessionSignature, sequenceSignature, grade
  const steps = [
    { itemId: 'g1-01', mode: 'reading' },
    { itemId: 'g1-07', mode: 'writing' },
    { itemId: 'g1-02', mode: 'reading' },
  ];
  const hydrated = hydrateLearnerState(
    {
      grade: 2,
      mode: 'reading',
      savedSessions: {
        '1:interleaved:A': {
          source: 'curriculum',
          grade: 1,
          setVariant: 2,
          setLabelJa: 'セット3',
          queueSteps: steps,
          currentIndex: 1,
          finished: false,
        },
      },
    },
    { todayDateKey: day }
  );
  const savedG1 = hydrated.savedSessions['1:interleaved:A'];
  assert.ok(savedG1);
  assert.equal(savedG1.grade, 1);
  assert.equal(savedG1.setVariant, 2);
  assert.equal(savedG1.setLabelJa, 'セット3');
  assert.equal(savedG1.sessionSignature, buildSessionSignature(steps));
  assert.equal(savedG1.sequenceSignature, buildSessionSequenceSignature(steps));

  // reset_progress after splitFlipped=true resets back to splitFlipped=false / セット1
  const flipped = applyCommand(createInitialAppState({ grade: 1, todayDateKey: day }), 'toggle_split_flip', {}, { todayDateKey: day });
  assert.equal(flipped.splitFlipped, true);
  const reset = applyCommand(flipped, 'reset_progress', {}, { todayDateKey: day });
  assert.equal(reset.splitFlipped, false);
  assert.equal(reset.session.setVariant, 0);
  assert.equal(reset.session.setLabelJa, 'セット1');

  // Single-mode rotated refresh updates setLabelJa consistently with rotated variant
  let singleDaily = createEmptyDailyProgress(day);
  const s1 = selectFreshCurriculumPlan({
    grade: 1,
    sessionOrder: 'reading_only',
    dailyProgress: singleDaily,
    todayDateKey: day,
    forceRefresh: true,
  });
  singleDaily = recordCompletedDailySession(singleDaily, { queueSteps: s1.queueSteps, todayDateKey: day });
  const s2 = selectFreshCurriculumPlan({
    grade: 1,
    sessionOrder: 'reading_only',
    dailyProgress: singleDaily,
    todayDateKey: day,
    forceRefresh: true,
  });
  assert.equal(s2.setLabelJa, `セット${s2.variant + 1}`);
  assert.notEqual(s2.sequenceSignature, s1.sequenceSignature);

  // Finished session summary keeps completed session's grade even after parent switches grade for tomorrow at 4/4
  let capState = createInitialAppState({ grade: 1, todayDateKey: day });
  const opts = { nowIso: `${day}T12:00:00.000Z`, todayDateKey: day };
  for (let i = 0; i < 4; i += 1) {
    capState = completeCurrentSession(capState, opts);
    if (i < 3) {
      capState = applyCommand(capState, 'start_next_session', {}, opts);
    }
  }
  const changedGradeAtCap = applyCommand(capState, 'select_grade', { grade: 5 }, opts);
  const capSdui = buildSduiPayload(changedGradeAtCap, { todayDateKey: day });
  assert.equal(capSdui.preferences.grade, 5);
  assert.match(capSdui.sessionProgress.completionSummaryJa, /^1年生のもんだい/);
  assert.match(capSdui.sessionProgress.completionSummaryEn, /for Grade 1\./);

  // EGM Round 2 BLOCKER regression: hydrating the post-select_grade state at 4/4 MUST keep finished Grade 1 session intact!
  const rehydratedCap = hydrateLearnerState(changedGradeAtCap, { todayDateKey: day });
  assert.equal(rehydratedCap.grade, 5);
  assert.equal(rehydratedCap.session.finished, true);
  assert.equal(rehydratedCap.session.grade, 1);
  assert.equal(rehydratedCap.session.queueSteps.length, 12);
  assert.ok(rehydratedCap.session.queueSteps.every((s) => s.itemId.startsWith('g1-')));
  const rehydratedCapSdui = buildSduiPayload(rehydratedCap, { todayDateKey: day });
  assert.equal(rehydratedCapSdui.dailySessions.dailyLimitReached, true);
  assert.match(rehydratedCapSdui.sessionProgress.completionSummaryJa, /^1年生のもんだい/);
  assert.match(rehydratedCapSdui.sessionProgress.completionSummaryEn, /for Grade 1\./);

  // EGM Round 2 BLOCKER regression: corrupted/empty queueSteps at 4/4 MUST NEVER spawn a playable 5th session!
  const corruptedAtCap = hydrateLearnerState(
    {
      ...changedGradeAtCap,
      activeView: 'study',
      session: {
        ...changedGradeAtCap.session,
        queueSteps: [],
        queueItemIds: [],
        finished: false,
      },
    },
    { todayDateKey: day }
  );
  assert.equal(corruptedAtCap.session.finished, true);
  assert.equal(corruptedAtCap.session.queueSteps.length, 0);
  assert.equal(corruptedAtCap.activeView, 'home');
  assert.equal(buildSduiPayload(corruptedAtCap, { todayDateKey: day }).dailySessions.dailyLimitReached, true);

  // EGM Round 2 BLOCKER regression: missing session object at 4/4 MUST NEVER spawn a playable 5th session!
  const missingSessionAtCap = hydrateLearnerState(
    {
      grade: 5,
      activeView: 'study',
      dailyProgress: changedGradeAtCap.dailyProgress,
      session: null,
    },
    { todayDateKey: day }
  );
  assert.equal(missingSessionAtCap.session.finished, true);
  assert.equal(missingSessionAtCap.activeView, 'home');

  // EGM Round 2 MINOR regression: resume_session MUST reject with DAILY_LIMIT_REACHED even if session.finished is false at 4/4!
  const forcedUnfinishedAtCap = {
    ...capState,
    session: {
      ...capState.session,
      finished: false,
    },
  };
  assert.throws(
    () => applyCommand(forcedUnfinishedAtCap, 'resume_session', {}, opts),
    (err) => err.statusCode === 400 && err.code === 'DAILY_LIMIT_REACHED'
  );
});
