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
  buildCurriculumSessionSteps,
  buildPreviousReviewSteps,
  partitionGradeItemsDisjoint,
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

test('Non-overlapping kanji split: ALL grades 1-6 have 0 shared target kanji between Reading and Writing (standard & flipped)', () => {
  for (const grade of VALID_GRADES) {
    const allItems = getItemsForGrade(grade);
    const std = partitionGradeItemsDisjoint(grade, { splitFlipped: false });
    const flipped = partitionGradeItemsDisjoint(grade, { splitFlipped: true });

    assert.equal(std.overlapKanji.length, 0, `Grade ${grade} standard split must have 0 kanji overlap`);
    assert.equal(flipped.overlapKanji.length, 0, `Grade ${grade} flipped split must have 0 kanji overlap`);
    assert.equal(std.readingItems.length, 6, `Grade ${grade} must have 6 reading items`);
    assert.equal(std.writingItems.length, 6, `Grade ${grade} must have 6 writing items`);
    assert.equal(
      std.readingItems.length + std.writingItems.length,
      allItems.length,
      `Grade ${grade} split must cover all curriculum items`
    );

    const stdIds = new Set([...std.readingItems, ...std.writingItems].map((i) => i.id));
    assert.equal(stdIds.size, allItems.length, `Grade ${grade} split must have no duplicate item IDs`);

    // Flipping swaps Reading and Writing sets exactly
    assert.deepEqual(
      flipped.readingItems.map((i) => i.id),
      std.writingItems.map((i) => i.id)
    );
    assert.deepEqual(
      flipped.writingItems.map((i) => i.id),
      std.readingItems.map((i) => i.id)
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

test('Chained single session supports reading_first (default), writing_first, interleaved, and section transition banners', () => {
  // Default fresh state is chained reading_first (6 Reading -> 6 Writing = 12 steps)
  let state = createInitialAppState();
  assert.equal(state.sessionOrder, 'reading_first');
  assert.equal(state.mode, 'reading');
  assert.equal(state.session.queueSteps.length, 12);
  assert.deepEqual(
    state.session.queueSteps.slice(0, 6).map((s) => s.mode),
    ['reading', 'reading', 'reading', 'reading', 'reading', 'reading']
  );
  assert.deepEqual(
    state.session.queueSteps.slice(6, 12).map((s) => s.mode),
    ['writing', 'writing', 'writing', 'writing', 'writing', 'writing']
  );

  // Advance across the 6 Reading steps -> step 6 automatically transitions to Writing with celebration banner!
  for (let i = 0; i < 6; i += 1) {
    assert.equal(state.mode, 'reading');
    const item = getCurrentSessionItem(state);
    state = submitReadingAnswer(state, getReadingPromptForItem(item).expectedReading, '2026-12-29T10:00:00.000Z', '2026-12-29');
    state = advanceToNextItem(state, '2026-12-29T10:00:05.000Z', '2026-12-29');
  }
  assert.equal(state.session.currentIndex, 6);
  assert.equal(state.mode, 'writing');
  assert.equal(state.session.sectionTransitionBanner?.fromMode, 'reading');
  assert.equal(state.session.sectionTransitionBanner?.toMode, 'writing');

  // Next step clears the transition banner
  const firstWritingItem = getCurrentSessionItem(state);
  state = submitWritingAttempt(state, { boxStrokes: getValidStrokesForItem(firstWritingItem) }, '2026-12-29T10:01:00.000Z', '2026-12-29');
  state = advanceToNextItem(state, '2026-12-29T10:01:05.000Z', '2026-12-29');
  assert.equal(state.session.sectionTransitionBanner, null);

  // writing_first reverses section order
  const writeFirst = applyCommand(createInitialAppState(), 'set_session_order', {
    sessionOrder: 'writing_first',
  });
  assert.equal(writeFirst.mode, 'writing');
  assert.deepEqual(
    writeFirst.session.queueSteps.slice(0, 6).map((s) => s.mode),
    ['writing', 'writing', 'writing', 'writing', 'writing', 'writing']
  );
  assert.deepEqual(
    writeFirst.session.queueSteps.slice(6, 12).map((s) => s.mode),
    ['reading', 'reading', 'reading', 'reading', 'reading', 'reading']
  );

  // interleaved strictly alternates reading and writing
  const interleaved = applyCommand(createInitialAppState(), 'set_session_order', {
    sessionOrder: 'interleaved',
  });
  assert.deepEqual(
    interleaved.session.queueSteps.map((s) => s.mode),
    [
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
    ]
  );

  // toggle_split_flip swaps R/W halves cleanly while preserving 0 overlap
  const flipped = applyCommand(interleaved, 'toggle_split_flip');
  assert.equal(flipped.splitFlipped, true);
  assert.notEqual(flipped.session.queueSteps[0].itemId, interleaved.session.queueSteps[0].itemId);
});

test('Positive coin gamification: clean (+10), combo (+5 every 3), effort (+5), graduation (+15), session bonus (+20), never negative', () => {
  let state = createInitialAppState({ grade: 1, sessionOrder: 'reading_first' });
  assert.equal(state.rewards.coins, 0);

  // 1st clean correct -> +10 (combo 1)
  state = submitReadingAnswer(state, getReadingPromptForItem(getCurrentSessionItem(state)).expectedReading, '2026-12-29T10:00:00.000Z', '2026-12-29');
  assert.equal(state.rewards.coins, COIN_RULES.CLEAN_CORRECT);
  assert.equal(state.session.comboStreak, 1);
  assert.equal(state.session.attempt.coinAward.delta, 10);
  state = advanceToNextItem(state, '2026-12-29T10:00:05.000Z', '2026-12-29');

  // 2nd clean correct -> +10 (combo 2, total 20)
  state = submitReadingAnswer(state, getReadingPromptForItem(getCurrentSessionItem(state)).expectedReading, '2026-12-29T10:00:10.000Z', '2026-12-29');
  assert.equal(state.rewards.coins, 20);
  assert.equal(state.session.comboStreak, 2);
  state = advanceToNextItem(state, '2026-12-29T10:00:15.000Z', '2026-12-29');

  // 3rd clean correct -> +10 + 5 combo bonus = +15 (combo 3, total 35)
  state = submitReadingAnswer(state, getReadingPromptForItem(getCurrentSessionItem(state)).expectedReading, '2026-12-29T10:00:20.000Z', '2026-12-29');
  assert.equal(state.rewards.coins, 35);
  assert.equal(state.session.comboStreak, 3);
  assert.equal(state.session.attempt.coinAward.delta, 15);
  state = advanceToNextItem(state, '2026-12-29T10:00:25.000Z', '2026-12-29');

  // Wrong answer -> 0 coins deducted, combo resets to 0
  state = submitReadingAnswer(state, 'まちがい', '2026-12-29T10:00:30.000Z', '2026-12-29');
  assert.equal(state.rewards.coins, 35, 'Wrong answers must NEVER deduct coins');
  assert.equal(state.session.comboStreak, 0);

  // Retry correct -> +5 effort coin (total 40)
  state = submitReadingAnswer(state, getReadingPromptForItem(getCurrentSessionItem(state)).expectedReading, '2026-12-29T10:00:35.000Z', '2026-12-29');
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
  assert.equal(restored.rewards.catalog.length, 4);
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
  assert.equal(hydrated.rewards.catalog.length, 4);
  assert.equal(Object.keys(hydrated.studyHistory).length, 1);
  assert.equal(hydrated.lastSessionFlagged.steps.length, 1);
  assert.equal(hydrated.lastSessionFlagged.steps[0].itemId, 'g2-01');
});

test('Pure skipping without answering never awards completion bonus or fakes a studied calendar day', () => {
  let state = createInitialAppState({ grade: 1, sessionOrder: 'reading_first' });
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
