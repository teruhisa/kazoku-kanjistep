import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VALID_GRADES,
  getItemById,
  getReadingPromptForItem,
  getStrokeDataForChar,
  getWritingTargetsForItem,
} from '../../src/domain/curriculum.js';
import {
  DAILY_SESSION_LIMIT,
  createEmptyDailyProgress,
  recordCompletedDailySession,
  sanitizeDailyProgress,
} from '../../src/domain/dailySessionTracker.js';
import {
  MAX_SAME_DAY_STEP_ATTEMPTS,
  MAX_WEAK_CARRYOVER_PER_SESSION,
  collectHistoricalStepKeys,
  getItemAllTargetKanji,
  selectFreshCurriculumPlan,
} from '../../src/domain/sessionPlanner.js';
import {
  createInitialAppState,
  getCurrentSessionItem,
  getCurrentSessionStep,
} from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { buildDailyProblemRoster } from '../../src/domain/dailyRosterPresenter.js';
import { parseReviewTargetFromSearch } from '../../src/domain/communityFeedback.js';
import { parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';
import { renderParentDailyRosterView } from '../../public/js/parentRosterView.js';

function getValidStrokesForItem(item) {
  return getWritingTargetsForItem(item).map((t) =>
    (getStrokeDataForChar(t.char)?.strokes || []).map((s) => parseSvgPathToPoints(s.d))
  );
}

function finishSessionCleanly(state, opts) {
  let s = state;
  while (!s.session.finished) {
    const step = getCurrentSessionStep(s);
    const item = getCurrentSessionItem(s);
    if (step.mode === 'reading') {
      s = applyCommand(s, 'submit_reading', { answer: getReadingPromptForItem(item).expectedReading }, opts);
    } else {
      s = applyCommand(s, 'submit_writing', { boxStrokes: getValidStrokesForItem(item) }, opts);
    }
    s = applyCommand(s, 'next_item', {}, opts);
  }
  return s;
}

test('Problem roster cycling: all 6 MEXT grades produce 48/48 unique items across 4 daily rounds (0 same-day item overlap)', () => {
  const day = '2027-01-01';
  for (const grade of VALID_GRADES) {
    let daily = createEmptyDailyProgress(day);
    const seenItems = new Set();

    for (let round = 0; round < DAILY_SESSION_LIMIT; round += 1) {
      const plan = selectFreshCurriculumPlan({
        grade,
        sessionOrder: 'interleaved',
        includeLowerGrades: true,
        dailyProgress: daily,
        todayDateKey: day,
        forceRefresh: round > 0,
      });

      assert.equal(plan.overlapKanji.length, 0, `Grade ${grade} R${round + 1} must have 0 R↔W kanji overlap`);
      assert.equal(plan.queueSteps.length, 12);

      for (const st of plan.queueSteps) {
        assert.equal(
          seenItems.has(st.itemId),
          false,
          `Grade ${grade} R${round + 1} repeated item ${st.itemId} on the same day`
        );
        seenItems.add(st.itemId);
      }

      daily = recordCompletedDailySession(daily, { queueSteps: plan.queueSteps, todayDateKey: day });
    }

    assert.equal(seenItems.size, 48, `Grade ${grade} should cover 48 distinct items across 4 daily rounds`);
  }
});

test('Problem roster cycling: post-full-pass days continue rotating instead of freezing on [0, 1, 2, 3]', () => {
  let state = createInitialAppState({ grade: 1, includeLowerGrades: true, todayDateKey: '2027-01-01' });
  const dayVariantLists = [];

  for (let d = 1; d <= 14; d += 1) {
    const day = `2027-01-${String(d).padStart(2, '0')}`;
    let daily = createEmptyDailyProgress(day);
    const variants = [];
    const dayItems = new Set();

    for (let r = 0; r < DAILY_SESSION_LIMIT; r += 1) {
      const plan = selectFreshCurriculumPlan({
        grade: 1,
        includeLowerGrades: true,
        dailyProgress: daily,
        historicalStepKeys: collectHistoricalStepKeys(state),
        todayDateKey: day,
        forceRefresh: r > 0,
      });
      assert.equal(plan.overlapKanji.length, 0);
      for (const st of plan.queueSteps) {
        assert.equal(dayItems.has(st.itemId), false, `${day} R${r + 1} must not repeat ${st.itemId} same day`);
        dayItems.add(st.itemId);
        state.studiedSteps[`${st.mode}:${st.itemId}`] = true;
      }
      variants.push(plan.variant);
      daily = recordCompletedDailySession(daily, { queueSteps: plan.queueSteps, todayDateKey: day });
    }
    dayVariantLists.push(variants.join(','));
  }

  // Days 11..14 (after full pool exhaustion) must NOT repeat identical [0,1,2,3] day after day
  const lateDays = dayVariantLists.slice(10);
  assert.ok(
    new Set(lateDays).size >= 3,
    `Expected post-exhaustion days to keep rotating variants, got: ${lateDays.join(' | ')}`
  );
  assert.equal(
    lateDays.every((v) => v === '0,1,2,3'),
    false,
    'Post-exhaustion days must never freeze on 0,1,2,3'
  );
});

test('Weak-item carryover: caps missed retries at <=2 per round, <=2 attempts per day, preserves 0 R↔W kanji overlap, and skips hint-only items', () => {
  const day = '2027-01-01';
  const opts = { nowIso: `${day}T09:00:00.000Z`, todayDateKey: day };

  let state = createInitialAppState({ grade: 1, todayDateKey: day });
  state = applyCommand(state, 'start_next_session', {}, opts);

  // Deliberately fail/give up 4 items (2 Reading + 2 Writing) and use hint-only on 1 Reading item in Round 1
  let wrongR = 0;
  let wrongW = 0;
  let hintedOnlyId = null;

  while (!state.session.finished) {
    const step = getCurrentSessionStep(state);
    const item = getCurrentSessionItem(state);
    if (step.mode === 'reading' && wrongR < 2) {
      state = applyCommand(state, 'submit_reading', { answer: 'ぜったいちがう' }, opts);
      state = applyCommand(state, 'give_up', {}, opts);
      wrongR += 1;
    } else if (step.mode === 'writing' && wrongW < 2) {
      state = applyCommand(state, 'give_up', {}, opts);
      wrongW += 1;
    } else if (step.mode === 'reading' && !hintedOnlyId) {
      hintedOnlyId = item.id;
      state = applyCommand(state, 'activate_hint', {}, opts);
      state = applyCommand(state, 'submit_reading', { answer: getReadingPromptForItem(item).expectedReading }, opts);
    } else if (step.mode === 'reading') {
      state = applyCommand(state, 'submit_reading', { answer: getReadingPromptForItem(item).expectedReading }, opts);
    } else {
      state = applyCommand(state, 'submit_writing', { boxStrokes: getValidStrokesForItem(item) }, opts);
    }
    state = applyCommand(state, 'next_item', {}, opts);
  }

  assert.equal(state.dailyProgress.sessionsCompleted, 1);
  assert.equal(state.dailyProgress.completedSessions.length, 1);
  assert.equal(state.dailyProgress.completedSessions[0].steps.length, 12);

  // Round 2: injects at most MAX_WEAK_CARRYOVER_PER_SESSION (2) missed items (<=1R, <=1W) with 0 R↔W kanji overlap!
  state = applyCommand(state, 'start_next_session', {}, opts);
  const r2Steps = state.session.queueSteps;
  const r2Retries = r2Steps.filter((st) => st.isWeakRetry);
  assert.ok(r2Retries.length >= 1 && r2Retries.length <= MAX_WEAK_CARRYOVER_PER_SESSION);
  assert.ok(r2Retries.filter((s) => s.mode === 'reading').length <= 1);
  assert.ok(r2Retries.filter((s) => s.mode === 'writing').length <= 1);
  assert.equal(
    r2Retries.some((s) => s.itemId === hintedOnlyId),
    false,
    'Hint-only items (without wrong/give_up) must not be force-repeated'
  );

  // Strictly verify 0 Reading↔Writing target kanji overlap even after weak carryover injection
  const rKanji = new Set(
    r2Steps.filter((s) => s.mode === 'reading').flatMap((s) => getItemAllTargetKanji(getItemById(s.itemId)))
  );
  const wKanji = new Set(
    r2Steps.filter((s) => s.mode === 'writing').flatMap((s) => getItemAllTargetKanji(getItemById(s.itemId)))
  );
  assert.deepEqual([...rKanji].filter((ch) => wKanji.has(ch)), []);

  // Even if the child misses the retried items again in Round 2, same-day attempt cap (=2) prevents them in Round 3!
  const retriedInR2Keys = new Set(r2Retries.map((s) => `${s.mode}:${s.itemId}`));
  while (!state.session.finished) {
    const step = getCurrentSessionStep(state);
    const item = getCurrentSessionItem(state);
    if (retriedInR2Keys.has(`${step.mode}:${step.itemId}`)) {
      state = applyCommand(state, 'give_up', {}, opts);
    } else if (step.mode === 'reading') {
      state = applyCommand(state, 'submit_reading', { answer: getReadingPromptForItem(item).expectedReading }, opts);
    } else {
      state = applyCommand(state, 'submit_writing', { boxStrokes: getValidStrokesForItem(item) }, opts);
    }
    state = applyCommand(state, 'next_item', {}, opts);
  }

  state = applyCommand(state, 'start_next_session', {}, opts);
  const r3Keys = new Set(state.session.queueSteps.map((s) => `${s.mode}:${s.itemId}`));
  for (const exhaustedKey of retriedInR2Keys) {
    assert.equal(
      r3Keys.has(exhaustedKey),
      false,
      `Step ${exhaustedKey} already appeared ${MAX_SAME_DAY_STEP_ATTEMPTS}x today and must not repeat in Round 3`
    );
  }
});

test('Daily Problem Roster presenter, hydration, SDUI payload, and Parent Portal UI render all 4 rounds cleanly', () => {
  const day = '2027-01-01';
  const opts = { nowIso: `${day}T10:15:00.000Z`, todayDateKey: day };

  let state = createInitialAppState({ grade: 2, includeLowerGrades: true, todayDateKey: day });
  state = applyCommand(state, 'start_next_session', {}, opts);

  // Finish Round 1 with 1 missed reading item, 1 skipped writing item, rest clean
  let firstStep = true;
  let secondStep = false;
  while (!state.session.finished) {
    const step = getCurrentSessionStep(state);
    const item = getCurrentSessionItem(state);
    if (firstStep) {
      firstStep = false;
      secondStep = true;
      state = applyCommand(state, 'give_up', {}, opts);
      state = applyCommand(state, 'next_item', {}, opts);
    } else if (secondStep) {
      secondStep = false;
      state = applyCommand(state, 'skip_item', {}, opts);
    } else if (step.mode === 'reading') {
      state = applyCommand(state, 'submit_reading', { answer: getReadingPromptForItem(item).expectedReading }, opts);
      state = applyCommand(state, 'next_item', {}, opts);
    } else {
      state = applyCommand(state, 'submit_writing', { boxStrokes: getValidStrokesForItem(item) }, opts);
      state = applyCommand(state, 'next_item', {}, opts);
    }
  }

  // Start Round 2 and answer 2 questions cleanly, then get card #3 wrong (active retry state)
  state = applyCommand(state, 'start_next_session', {}, opts);
  for (let i = 0; i < 2; i += 1) {
    const step = getCurrentSessionStep(state);
    const item = getCurrentSessionItem(state);
    if (step.mode === 'reading') {
      state = applyCommand(state, 'submit_reading', { answer: getReadingPromptForItem(item).expectedReading }, opts);
    } else {
      state = applyCommand(state, 'submit_writing', { boxStrokes: getValidStrokesForItem(item) }, opts);
    }
    state = applyCommand(state, 'next_item', {}, opts);
  }
  const activeStep3 = getCurrentSessionStep(state);
  if (activeStep3.mode === 'reading') {
    state = applyCommand(state, 'submit_reading', { answer: 'まちがい' }, opts);
  }

  // Round-trip through hydrateLearnerState to confirm completedSessions, stepOutcomes, and isWeakRetry survive serialization
  const hydrated = hydrateLearnerState(JSON.parse(JSON.stringify(state)), { todayDateKey: day });
  assert.equal(hydrated.dailyProgress.completedSessions.length, 1);
  assert.equal(hydrated.dailyProgress.completedSessions[0].steps[0].outcome, 'gave_up');
  assert.equal(hydrated.dailyProgress.completedSessions[0].steps[1].outcome, 'skipped');
  assert.equal(hydrated.session.stepOutcomes['0'], 'clean');
  assert.equal(hydrated.session.stepOutcomes['1'], 'clean');

  // Verify SDUI opt-in (`includeDailyRoster: true` includes roster, omitted keeps Kid payload compact)
  const kidPayload = buildSduiPayload(hydrated, { todayDateKey: day });
  assert.equal(kidPayload.dailyRoster, undefined);

  const parentPayload = buildSduiPayload(hydrated, { todayDateKey: day, includeDailyRoster: true });
  const roster = parentPayload.dailyRoster;
  assert.ok(roster);
  assert.equal(roster.dateKey, day);
  assert.equal(roster.rounds.length, DAILY_SESSION_LIMIT);
  assert.equal(roster.rounds[0].status, 'completed');
  assert.equal(roster.rounds[1].status, 'in_progress');
  assert.equal(roster.rounds[2].status, 'upcoming');
  assert.equal(roster.rounds[3].status, 'upcoming');
  assert.equal(roster.activeRoundNumber, 2);

  assert.equal(roster.rounds[0].steps[0].outcome, 'gave_up');
  assert.equal(roster.rounds[0].steps[1].outcome, 'skipped');
  assert.equal(roster.rounds[1].steps[0].outcome, 'clean');
  assert.equal(roster.rounds[1].steps[1].outcome, 'clean');
  assert.equal(roster.rounds[1].steps[2].outcome, activeStep3.mode === 'reading' ? 'wrong' : 'current');
  assert.equal(roster.rounds[1].steps[3].outcome, 'upcoming');

  assert.equal(roster.summary.totalProblems, 48);
  assert.equal(roster.summary.completedRounds, 1);
  assert.equal(roster.summary.hasInProgressRound, true);
  assert.equal(roster.summary.nonWeakRepeatCount, 0, 'All non-missed problems across the 4 rounds should have 0 repeats');
  assert.ok(roster.summary.freshnessPct >= 95, `Expected freshness >= 95%, got ${roster.summary.freshnessPct}%`);

  // Legacy dailyProgress fallback (sessionsCompleted=1 without completedSessions array)
  const legacyDaily = sanitizeDailyProgress(
    {
      dateKey: day,
      sessionsCompleted: 1,
      setIndex: 1,
      practicedItemIds: ['g2-01', 'g2-07'],
      practicedStepKeys: ['reading:g2-01', 'writing:g2-07'],
      completedSignatures: ['reading:g2-01,writing:g2-07'],
    },
    { todayDateKey: day }
  );
  const legacyRoster = buildDailyProblemRoster(
    { ...createInitialAppState({ grade: 2, todayDateKey: day }), dailyProgress: legacyDaily },
    { todayDateKey: day }
  );
  assert.equal(legacyRoster.rounds[0].status, 'completed');
  assert.equal(legacyRoster.rounds[0].steps.length, 2);

  // Parent Roster View renders cleanly in both Japanese and English with all filters & deep-link support
  const htmlJa = renderParentDailyRosterView(roster, { selectedRound: 'active', filter: 'all', lang: 'ja' });
  assert.match(htmlJa, /きょうの問題リスト/);
  assert.match(htmlJa, /pp-roster-round-2/);
  assert.match(htmlJa, /いま挑戦中/);
  assert.doesNotMatch(htmlJa, /pp-roster-round-3/);

  const htmlAllEn = renderParentDailyRosterView(roster, { selectedRound: 'all', filter: 'all', lang: 'en' });
  assert.match(htmlAllEn, /Today's Problem Roster/);
  assert.match(htmlAllEn, /pp-roster-round-1/);
  assert.match(htmlAllEn, /pp-roster-round-4/);
  assert.match(htmlAllEn, /0 unnecessary repeats today/);

  const htmlAttentionJa = renderParentDailyRosterView(roster, { selectedRound: 1, filter: 'attention', lang: 'ja' });
  assert.match(htmlAttentionJa, /こたえを見た/);
  assert.match(htmlAttentionJa, /スキップ/);

  // Deep-link parser accepts ?review=parent&tab=roster
  const parsed = parseReviewTargetFromSearch('?review=parent&tab=roster&grade=2');
  assert.equal(parsed.review, 'parent');
  assert.equal(parsed.tab, 'roster');
  assert.equal(parsed.grade, 2);
});
