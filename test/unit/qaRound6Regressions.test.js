import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getReadingPromptForItem, getStrokeDataForChar, getWritingTargetsForItem, getMextDatasetMeta } from '../../src/domain/curriculum.js';
import { createInitialAppState, getCurrentSessionItem, getCurrentSessionStep } from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { awardCoins, sanitizeRewardsState } from '../../src/domain/rewardEngine.js';
import { renderGradeAwareUiJaHtml } from '../../src/domain/uiFurigana.js';
import { parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';
import { createAppServer } from '../../src/server/createAppServer.js';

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

test('QA6-01: 4/4 daily limit cannot be bypassed via hydrated unfinished session or direct study commands', () => {
  const day = '2026-12-30';
  const opts = { nowIso: `${day}T10:00:00.000Z`, todayDateKey: day };

  // Hydrating a crafted 4/4 state with an unfinished session must force finished=true & activeView='home'
  const hydrated = hydrateLearnerState(
    {
      grade: 1,
      mode: 'reading',
      activeView: 'study',
      dailyProgress: {
        dateKey: day,
        sessionsCompleted: 4,
        setIndex: 4,
        practicedItemIds: ['g1-01'],
        practicedStepKeys: ['reading:g1-01'],
        completedSignatures: ['sig1', 'sig2', 'sig3', 'sig4'],
      },
      session: {
        source: 'curriculum',
        grade: 1,
        sessionOrder: 'interleaved',
        queueSteps: [{ itemId: 'g1-01', mode: 'reading' }],
        queueItemIds: ['g1-01'],
        currentIndex: 0,
        finished: false,
      },
    },
    { todayDateKey: day }
  );

  assert.equal(hydrated.session.finished, true);
  assert.equal(hydrated.activeView, 'home');
  const sdui = buildSduiPayload(hydrated, { todayDateKey: day });
  assert.equal(sdui.dailySessions.dailyLimitReached, true);
  assert.equal(sdui.card, null);

  // Direct study commands at 4/4 must all throw 400 DAILY_LIMIT_REACHED
  for (const [cmd, payload] of [
    ['submit_reading', { answer: 'がっこう' }],
    ['submit_writing', { boxStrokes: [] }],
    ['give_up', {}],
    ['skip_item', {}],
    ['next_item', {}],
  ]) {
    assert.throws(
      () => applyCommand(hydrated, cmd, payload, opts),
      (err) => err.statusCode === 400 && err.code === 'DAILY_LIMIT_REACHED',
      `Command ${cmd} must be blocked at 4/4 daily cap`
    );
  }
});

test('QA6-02: completing previous_review (復習) and reinforcement bank sessions does not consume a daily curriculum slot', () => {
  const day = '2026-12-30';
  const opts = { nowIso: `${day}T10:00:00.000Z`, todayDateKey: day };

  let state = createInitialAppState({ grade: 1, todayDateKey: day });
  state = applyCommand(state, 'start_next_session', {}, opts);

  // Miss card 0 via hint so it is flagged for previous_review & Learning Bank
  state = applyCommand(state, 'activate_hint', {}, opts);
  state = finishSessionCleanly(state, opts);
  assert.equal(state.dailyProgress.sessionsCompleted, 1);
  assert.equal(state.lastSessionFlagged.steps.length, 1);

  // Complete 1-item previous_review -> daily curriculum sessionsCompleted must stay 1/4!
  let rev = applyCommand(state, 'start_previous_review', {}, opts);
  rev = finishSessionCleanly(rev, opts);
  assert.equal(rev.dailyProgress.sessionsCompleted, 1, 'previous_review must not burn a daily curriculum session slot');

  // Complete 1-item practice_bank_item -> daily curriculum sessionsCompleted must stay 1/4!
  let bankItem = applyCommand(rev, 'practice_bank_item', { itemId: 'g1-01', mode: 'reading' }, opts);
  bankItem = finishSessionCleanly(bankItem, opts);
  assert.equal(bankItem.dailyProgress.sessionsCompleted, 1, 'practice_bank_item must not burn a daily curriculum session slot');
});

test('QA6-03: per-grade auto-resume preserves progress across grade switches even when splitFlipped differs between grades', () => {
  const day = '2026-12-30';
  const opts = { nowIso: `${day}T10:00:00.000Z`, todayDateKey: day };

  // Complete Grade 1 Session 1, start Session 2, flip split so splitFlipped=true differs from Grade 2, answer 4 items
  let state = createInitialAppState({ grade: 1, todayDateKey: day });
  state = applyCommand(state, 'start_next_session', {}, opts);
  state = finishSessionCleanly(state, opts);
  state = applyCommand(state, 'start_next_session', {}, opts);
  if (!state.splitFlipped) {
    state = applyCommand(state, 'toggle_split_flip', {}, opts);
  }
  const g1Session2Variant = state.session.setVariant;
  assert.equal(state.splitFlipped, true);

  for (let i = 0; i < 4; i += 1) {
    const step = getCurrentSessionStep(state);
    const item = getCurrentSessionItem(state);
    if (step.mode === 'reading') {
      state = applyCommand(state, 'submit_reading', { answer: getReadingPromptForItem(item).expectedReading }, opts);
    } else {
      state = applyCommand(state, 'submit_writing', { boxStrokes: getValidStrokesForItem(item) }, opts);
    }
    state = applyCommand(state, 'next_item', {}, opts);
  }
  assert.equal(state.session.currentIndex, 4);

  // Switch to Grade 2 (which starts on variant 0, splitFlipped=false) then immediately switch back to Grade 1
  state = applyCommand(state, 'select_grade', { grade: 2 }, opts);
  assert.equal(state.grade, 2);
  state = applyCommand(state, 'select_grade', { grade: 1 }, opts);
  assert.equal(state.grade, 1);
  assert.equal(state.session.currentIndex, 4, 'Grade 1 Session 2 progress (idx=4) must be restored across grade switch');
  assert.equal(state.session.setVariant, g1Session2Variant);
  assert.equal(state.splitFlipped, true);
});

test('QA6-04: GET /api/state?grade=2 preserves FB-014 always-alternating interleaved order when mode is omitted', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-qa6-api-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const data = await (await fetch(`http://127.0.0.1:${port}/api/state?grade=2`)).json();
    assert.equal(data.preferences.grade, 2);
    assert.equal(data.preferences.sessionOrder, 'interleaved');
    assert.equal(data.sessionProgress.readingTotal, 6);
    assert.equal(data.sessionProgress.writingTotal, 6);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('QA6-05 & QA6-06: day rollover resets finished session to clean Home state; extreme integers clamp safely', () => {
  const day1 = '2026-12-30';
  const day2 = '2026-12-31';
  const opts1 = { nowIso: `${day1}T10:00:00.000Z`, todayDateKey: day1 };

  let s1 = createInitialAppState({ grade: 1, todayDateKey: day1 });
  s1 = applyCommand(s1, 'start_next_session', {}, opts1);
  s1 = finishSessionCleanly(s1, opts1);
  assert.equal(s1.session.finished, true);
  assert.ok(s1.session.coinsEarnedThisSession > 0);

  // Next day hydration resets finished yesterday session into clean Day 2 Home
  const s2 = hydrateLearnerState(s1, { todayDateKey: day2 });
  assert.equal(s2.activeView, 'home');
  assert.equal(s2.session.finished, false);
  assert.equal(s2.session.coinsEarnedThisSession, 0);
  assert.equal(s2.dailyProgress.sessionsCompleted, 0);

  // Extreme readingFailedAttempts (1e20) clamps cleanly -> minimum effort coin (1), never falls back to 5
  const extremeHydrated = hydrateLearnerState(
    {
      grade: 1,
      mode: 'reading',
      activeView: 'study',
      session: {
        source: 'curriculum',
        grade: 1,
        sessionOrder: 'reading_only',
        queueSteps: [{ itemId: 'g1-01', mode: 'reading' }],
        currentIndex: 0,
        finished: false,
        attempt: { status: 'incorrect', readingFailedAttempts: 1e20 },
      },
    },
    { todayDateKey: day1 }
  );
  assert.equal(extremeHydrated.session.attempt.readingFailedAttempts, 999);
  const afterRetry = applyCommand(extremeHydrated, 'submit_reading', { answer: 'がっこう' }, opts1);
  assert.equal(afterRetry.session.attempt.coinAward.delta, 1);

  // Extreme coins saturate at MAX_SAFE_COINS instead of overflowing safe integer and zeroing on rehydration
  const capped = awardCoins(sanitizeRewardsState({ coins: Number.MAX_SAFE_INTEGER }), { delta: 50 });
  assert.ok(capped.coins > 0 && Number.isSafeInteger(capped.coins));
  assert.equal(sanitizeRewardsState(capped).coins, capped.coins);
});

test('QA6-07, QA6-08 & QA6-14: contextual companion speech, mascot regex punctuation, and Japanese stroke attribution', () => {
  const day = '2026-12-30';
  const opts = { nowIso: `${day}T10:00:00.000Z`, todayDateKey: day };

  let s = createInitialAppState({ grade: 1, companionMode: 'cat', todayDateKey: day });
  const homePayload = buildSduiPayload(s, { todayDateKey: day });
  assert.ok(homePayload.companion.homeSpeechJa.length > 0);
  assert.equal(homePayload.companion.homeSpeechJa.includes('ますの なか'), false);

  s = applyCommand(s, 'start_next_session', {}, opts);
  s = applyCommand(s, 'give_up', {}, opts);
  const readGiveUpPayload = buildSduiPayload(s, { todayDateKey: day });
  assert.equal(readGiveUpPayload.companion.speechJa.includes('かきじゅん'), false, 'Reading Give-Up companion must not mention stroke order');

  // QA6-08: MASCOT_ENDING_RE wraps ワン！！ and にゃ？
  const corgiHtml = renderGradeAwareUiJaHtml('やったワン！すっごく じょうずだワン！！', 1);
  assert.ok(corgiHtml.includes('<span class="jp-nowrap">ワン！！</span>'));
  const catHtml = renderGradeAwareUiJaHtml('ヒントを みて ひらめいたかにゃ？', 1);
  assert.ok(catHtml.includes('<span class="jp-nowrap">にゃ？</span>'));

  // QA6-14: Japanese stroke attribution present
  const meta = getMextDatasetMeta();
  assert.match(meta.strokeAttributionJa, /書き順データ/);
});
