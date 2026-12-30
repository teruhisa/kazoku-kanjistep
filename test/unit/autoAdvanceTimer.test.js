import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_ADVANCE_STORAGE_KEY,
  buildAutoAdvanceKey,
  createAutoAdvanceController,
  DEFAULT_AUTO_ADVANCE_SECONDS,
  readAutoAdvancePreference,
  resolveAutoAdvanceTarget,
  writeAutoAdvancePreference,
} from '../../public/js/autoAdvanceTimer.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';

function createFakeScheduler() {
  let nextId = 1;
  const active = new Map();
  return {
    activeCount() {
      return active.size;
    },
    setIntervalFn(fn, ms) {
      const id = nextId++;
      active.set(id, { fn, ms });
      return id;
    },
    clearIntervalFn(id) {
      active.delete(id);
    },
    tick(times = 1) {
      for (let i = 0; i < times; i += 1) {
        const snapshot = [...active.values()];
        for (const entry of snapshot) {
          entry.fn();
        }
      }
    },
  };
}

function createMockStorage(initial = {}, { throwOnRead = false, throwOnWrite = false } = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      if (throwOnRead) throw new Error('Storage read blocked');
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      if (throwOnWrite) throw new Error('Quota exceeded');
      map.set(key, String(value));
    },
    raw(key) {
      return map.get(key);
    },
  };
}

function makeCorrectReadingPayload(grade = 1, sessionOrder = 'interleaved') {
  let state = createInitialAppState({ grade, sessionOrder });
  const initialPayload = buildSduiPayload(state);
  const expectedReading = initialPayload.card.readingExercise.expectedReading;
  state = applyCommand(state, 'submit_reading', { answer: expectedReading });
  return { state, payload: buildSduiPayload(state) };
}

test('resolveAutoAdvanceTarget handles eligible states, chained transitions, summary, and rejects ineligible states', () => {
  const pendingPayload = buildSduiPayload(createInitialAppState({ grade: 1, mode: 'reading' }));
  assert.equal(buildAutoAdvanceKey(pendingPayload), null);
  assert.equal(resolveAutoAdvanceTarget(pendingPayload), null);

  // Incorrect reading -> no auto-advance
  let wrongState = createInitialAppState({ grade: 1, mode: 'reading' });
  wrongState = applyCommand(wrongState, 'submit_reading', { answer: 'ちがう' });
  assert.equal(resolveAutoAdvanceTarget(buildSduiPayload(wrongState)), null);

  // Gave-up reading -> no auto-advance (learner needs time to study answer)
  let gaveUpState = createInitialAppState({ grade: 1, mode: 'reading' });
  gaveUpState = applyCommand(gaveUpState, 'give_up');
  assert.equal(resolveAutoAdvanceTarget(buildSduiPayload(gaveUpState)), null);

  // Finished session -> no auto-advance
  const finishedPayload = {
    ...pendingPayload,
    card: null,
    sessionProgress: { ...pendingPayload.sessionProgress, finished: true },
  };
  assert.equal(resolveAutoAdvanceTarget(finishedPayload), null);

  // Malformed / out-of-bounds sessionProgress or !canAdvance -> no auto-advance
  const { payload: correctReading } = makeCorrectReadingPayload(1, 'interleaved');
  assert.equal(
    resolveAutoAdvanceTarget({
      ...correctReading,
      sessionProgress: { ...correctReading.sessionProgress, totalItems: 0 },
    }),
    null
  );
  assert.equal(
    resolveAutoAdvanceTarget({
      ...correctReading,
      sessionProgress: { ...correctReading.sessionProgress, currentIndex: -1 },
    }),
    null
  );
  assert.equal(
    resolveAutoAdvanceTarget({
      ...correctReading,
      sessionProgress: {
        ...correctReading.sessionProgress,
        currentIndex: correctReading.sessionProgress.totalItems,
      },
    }),
    null
  );
  assert.equal(
    resolveAutoAdvanceTarget({
      ...correctReading,
      card: {
        ...correctReading.card,
        attempt: { ...correctReading.card.attempt, canAdvance: false },
      },
    }),
    null
  );

  // Correct reading followed by another reading -> "Next sentence in"
  const { payload: readingOnlyCorrect } = makeCorrectReadingPayload(1, 'reading_only');
  const readingTarget = resolveAutoAdvanceTarget(readingOnlyCorrect);
  assert.equal(readingTarget.targetKind, 'reading');
  assert.equal(readingTarget.labelJa, 'つぎの文まで');
  assert.equal(readingTarget.labelEn, 'Next sentence in');

  // Default alternating (interleaved) reading step 0 -> writing step 1
  const interleavedTarget = resolveAutoAdvanceTarget(correctReading);
  assert.equal(interleavedTarget.targetKind, 'writing');
  assert.equal(interleavedTarget.labelJa, 'つぎの書き問題まで');
  assert.equal(interleavedTarget.labelEn, 'Writing challenge in');

  // Chained reading -> writing transition on next step
  const chainedTransitionPayload = {
    ...correctReading,
    sessionProgress: {
      ...correctReading.sessionProgress,
      currentIndex: 0,
      totalItems: 2,
      stepsOverview: [
        { index: 0, itemId: 'g1-01', mode: 'reading', status: 'current' },
        { index: 1, itemId: 'g1-02', mode: 'writing', status: 'upcoming' },
      ],
    },
  };
  const transitionTarget = resolveAutoAdvanceTarget(chainedTransitionPayload);
  assert.equal(transitionTarget.targetKind, 'writing');
  assert.equal(transitionTarget.labelJa, 'つぎの書き問題まで');
  assert.equal(transitionTarget.labelEn, 'Writing challenge in');

  // Writing -> writing next word
  const writingNextPayload = {
    ...correctReading,
    card: { ...correctReading.card, mode: 'writing' },
    sessionProgress: {
      ...correctReading.sessionProgress,
      currentIndex: 0,
      totalItems: 2,
      stepsOverview: [
        { index: 0, itemId: 'g1-01', mode: 'writing', status: 'current' },
        { index: 1, itemId: 'g1-02', mode: 'writing', status: 'upcoming' },
      ],
    },
  };
  const writingTarget = resolveAutoAdvanceTarget(writingNextPayload);
  assert.equal(writingTarget.targetKind, 'writing');
  assert.equal(writingTarget.labelJa, 'つぎの漢字まで');
  assert.equal(writingTarget.labelEn, 'Next word in');

  // Last item -> summary target
  const lastCardPayload = {
    ...correctReading,
    sessionProgress: {
      ...correctReading.sessionProgress,
      currentIndex: correctReading.sessionProgress.totalItems - 1,
    },
  };
  const summaryTarget = resolveAutoAdvanceTarget(lastCardPayload);
  assert.equal(summaryTarget.targetKind, 'complete');
  assert.equal(summaryTarget.labelJa, 'おわりの画面まで');
  assert.equal(summaryTarget.labelEn, 'Summary in');

  // Fallback when stepsOverview is omitted
  const noOverview = {
    ...correctReading,
    sessionProgress: {
      ...correctReading.sessionProgress,
      stepsOverview: undefined,
    },
  };
  assert.equal(resolveAutoAdvanceTarget(noOverview).targetKind, 'reading');
});

test('controller counts down per second, fires onAdvance once, and never double-schedules on duplicate sync', () => {
  const scheduler = createFakeScheduler();
  const advances = [];
  const snapshots = [];

  assert.equal(DEFAULT_AUTO_ADVANCE_SECONDS, 2);
  const controller = createAutoAdvanceController({
    setIntervalFn: scheduler.setIntervalFn,
    clearIntervalFn: scheduler.clearIntervalFn,
    onChange: (snap) => snapshots.push(snap),
    onAdvance: (key) => advances.push(key),
  });

  const { payload } = makeCorrectReadingPayload();
  const snap0 = controller.sync(payload);
  assert.equal(snap0.status, 'running');
  assert.equal(snap0.durationSeconds, 2);
  assert.equal(snap0.remainingSeconds, 2);
  assert.equal(snap0.progressRatio, 1);
  assert.equal(scheduler.activeCount(), 1);

  scheduler.tick(1);
  assert.equal(controller.getSnapshot().remainingSeconds, 1);
  assert.equal(controller.getSnapshot().progressRatio, 0.5);
  assert.equal(advances.length, 0);

  // Duplicate sync on the exact same correct card (e.g. companion change / re-render) is idempotent
  const reRendered = {
    ...payload,
    designCandidate: { ...payload.designCandidate, slug: 'kokugo-notebook' },
  };
  const snapDup = controller.sync(reRendered);
  assert.equal(snapDup.status, 'running');
  assert.equal(snapDup.remainingSeconds, 1);
  assert.equal(snapDup.progressRatio, 0.5);
  assert.equal(scheduler.activeCount(), 1);

  scheduler.tick(1);
  assert.equal(controller.getSnapshot().status, 'fired');
  assert.equal(controller.getSnapshot().remainingSeconds, 0);
  assert.equal(controller.getSnapshot().progressRatio, 0);
  assert.equal(scheduler.activeCount(), 0);
  assert.equal(advances.length, 1);
  assert.equal(advances[0], buildAutoAdvanceKey(payload));

  // Extra ticks or re-sync of the same fired card MUST NOT fire a second time
  scheduler.tick(5);
  controller.sync(payload);
  assert.equal(advances.length, 1);
  assert.equal(scheduler.activeCount(), 0);
  assert.ok(snapshots.length >= 3);
});

test('controller pause, resume, togglePaused, and isBlocked race guard behave cleanly', () => {
  const scheduler = createFakeScheduler();
  let blocked = false;
  const advances = [];

  const controller = createAutoAdvanceController({
    durationSeconds: 4,
    setIntervalFn: scheduler.setIntervalFn,
    clearIntervalFn: scheduler.clearIntervalFn,
    isBlocked: () => blocked,
    onAdvance: (k) => advances.push(k),
  });

  const { payload } = makeCorrectReadingPayload();
  controller.sync(payload);
  scheduler.tick(1);
  assert.equal(controller.getSnapshot().remainingSeconds, 3);

  // User pause clears interval and preserves exact remaining seconds
  assert.equal(controller.togglePaused(), true);
  assert.equal(controller.getSnapshot().status, 'paused');
  assert.equal(controller.getSnapshot().pauseReason, 'user');
  assert.equal(scheduler.activeCount(), 0);
  scheduler.tick(5);
  assert.equal(controller.getSnapshot().remainingSeconds, 3);
  assert.equal(advances.length, 0);

  // Resume restarts single interval from remaining seconds
  assert.equal(controller.togglePaused(), true);
  assert.equal(controller.getSnapshot().status, 'running');
  assert.equal(scheduler.activeCount(), 1);
  scheduler.tick(1);
  assert.equal(controller.getSnapshot().remainingSeconds, 2);

  // Overlay/drawer race: isBlocked turns true right before tick -> pauses instead of firing
  blocked = true;
  scheduler.tick(1);
  assert.equal(controller.getSnapshot().status, 'paused');
  assert.equal(controller.getSnapshot().pauseReason, 'overlay');
  assert.equal(controller.getSnapshot().remainingSeconds, 2);
  assert.equal(scheduler.activeCount(), 0);
  assert.equal(advances.length, 0);

  // Resume is blocked while overlay remains open
  assert.equal(controller.resume(), false);
  assert.equal(controller.getSnapshot().status, 'paused');

  // Closing overlay allows user to resume and complete cleanly
  blocked = false;
  controller.sync(payload, { blocked: false });
  assert.equal(controller.getSnapshot().status, 'paused'); // stays paused until resumed
  assert.equal(controller.resume(), true);
  scheduler.tick(2);
  assert.equal(advances.length, 1);
});

test('controller persists auto-advance enabled preference safely and handles throwing storage', () => {
  const storage = createMockStorage();
  assert.equal(readAutoAdvancePreference(storage), true);
  assert.equal(writeAutoAdvancePreference(storage, false), true);
  assert.equal(readAutoAdvancePreference(storage), false);

  const scheduler = createFakeScheduler();
  const advances = [];
  const controller = createAutoAdvanceController({
    durationSeconds: 3,
    storage,
    setIntervalFn: scheduler.setIntervalFn,
    clearIntervalFn: scheduler.clearIntervalFn,
    onAdvance: (k) => advances.push(k),
  });

  const { payload } = makeCorrectReadingPayload();
  controller.sync(payload);
  assert.equal(controller.getSnapshot().status, 'disabled');
  assert.equal(controller.getSnapshot().enabled, false);
  assert.equal(controller.getSnapshot().visible, true);
  assert.equal(scheduler.activeCount(), 0);

  // Re-enabling starts fresh full countdown and persists true
  controller.toggleEnabled();
  assert.equal(controller.getSnapshot().status, 'running');
  assert.equal(controller.getSnapshot().remainingSeconds, 3);
  assert.equal(readAutoAdvancePreference(storage), true);
  assert.equal(scheduler.activeCount(), 1);

  // Disabling stops countdown without advancing
  scheduler.tick(1);
  controller.setEnabled(false);
  assert.equal(controller.getSnapshot().status, 'disabled');
  assert.equal(scheduler.activeCount(), 0);
  assert.equal(advances.length, 0);
  assert.equal(storage.raw(AUTO_ADVANCE_STORAGE_KEY), JSON.stringify({ enabled: false }));

  // Throwing / unavailable storage never crashes
  const brokenStorage = createMockStorage({}, { throwOnRead: true, throwOnWrite: true });
  assert.equal(readAutoAdvancePreference(brokenStorage), true);
  assert.equal(writeAutoAdvancePreference(brokenStorage, false), false);

  // Legacy 'true'/'false' strings and corrupt JSON fall back cleanly
  assert.equal(readAutoAdvancePreference(createMockStorage({ [AUTO_ADVANCE_STORAGE_KEY]: 'true' })), true);
  assert.equal(readAutoAdvancePreference(createMockStorage({ [AUTO_ADVANCE_STORAGE_KEY]: 'false' })), false);
  assert.equal(readAutoAdvancePreference(createMockStorage({ [AUTO_ADVANCE_STORAGE_KEY]: '{not-json' })), true);
  assert.equal(readAutoAdvancePreference(createMockStorage({ [AUTO_ADVANCE_STORAGE_KEY]: '{"enabled":"yes"}' })), true);
});

test('controller cancels cleanly on item/mode/status change, cancel(), and dispose()', () => {
  const scheduler = createFakeScheduler();
  const advances = [];

  const controller = createAutoAdvanceController({
    durationSeconds: 4,
    setIntervalFn: scheduler.setIntervalFn,
    clearIntervalFn: scheduler.clearIntervalFn,
    onAdvance: (k) => advances.push(k),
  });

  // Card A correct -> tick down to 2s
  const { state: sA, payload: pA } = makeCorrectReadingPayload(1, 'reading_only');
  controller.sync(pA);
  scheduler.tick(2);
  assert.equal(controller.getSnapshot().remainingSeconds, 2);

  // Move directly to Card B (also correct) -> cancels Card A and starts fresh 4s for Card B
  const sB0 = applyCommand(sA, 'next_item');
  const pB0 = buildSduiPayload(sB0);
  // First sync pending Card B -> clears to idle
  controller.sync(pB0);
  assert.equal(controller.getSnapshot().status, 'idle');
  assert.equal(controller.getSnapshot().visible, false);
  assert.equal(scheduler.activeCount(), 0);

  // Correct Card B -> fresh 4s timer
  const sB = applyCommand(sB0, 'submit_reading', { answer: pB0.card.readingExercise.expectedReading });
  const pB = buildSduiPayload(sB);
  controller.sync(pB);
  assert.equal(controller.getSnapshot().remainingSeconds, 4);
  assert.equal(scheduler.activeCount(), 1);

  // Jump straight to a different correct item (Grade 2) without pending in between
  const { payload: pG2 } = makeCorrectReadingPayload(2, 'interleaved');
  scheduler.tick(2);
  controller.sync(pG2);
  assert.equal(controller.getSnapshot().remainingSeconds, 4);
  assert.equal(scheduler.activeCount(), 1);

  // Explicit cancel clears interval and hides bar
  controller.cancel();
  assert.equal(controller.getSnapshot().status, 'idle');
  assert.equal(scheduler.activeCount(), 0);
  scheduler.tick(10);
  assert.equal(advances.length, 0);

  // Re-arm then dispose -> clears interval and permanently blocks subsequent sync/resume
  controller.sync(pG2);
  assert.equal(scheduler.activeCount(), 1);
  controller.dispose();
  assert.equal(scheduler.activeCount(), 0);
  controller.sync(pG2);
  assert.equal(controller.getSnapshot().status, 'idle');
  assert.equal(controller.resume(), false);
  assert.equal(scheduler.activeCount(), 0);
});

test('controller recovers from failed/blocked onAdvance, disables cleanly while paused, normalizes invalid durations, and preserves activeKey on overlay pause', () => {
  // Invalid durations normalize to DEFAULT_AUTO_ADVANCE_SECONDS (2)
  for (const badDuration of [0, -3, NaN, Infinity, 'abc']) {
    const s = createFakeScheduler();
    const c = createAutoAdvanceController({
      durationSeconds: badDuration,
      setIntervalFn: s.setIntervalFn,
      clearIntervalFn: s.clearIntervalFn,
    });
    assert.equal(c.getSnapshot().durationSeconds, DEFAULT_AUTO_ADVANCE_SECONDS);
    assert.equal(c.getSnapshot().remainingSeconds, DEFAULT_AUTO_ADVANCE_SECONDS);
  }

  // onAdvance returning false recovers from terminal 'fired' back to 'paused' with remainingSeconds = 1
  const s1 = createFakeScheduler();
  let allowAdvance = false;
  let calls = 0;
  const c1 = createAutoAdvanceController({
    durationSeconds: 2,
    setIntervalFn: s1.setIntervalFn,
    clearIntervalFn: s1.clearIntervalFn,
    onAdvance: () => {
      calls += 1;
      return allowAdvance;
    },
  });
  const { payload } = makeCorrectReadingPayload();
  const key = buildAutoAdvanceKey(payload);
  c1.sync(payload);
  s1.tick(2);
  assert.equal(calls, 1);
  assert.equal(c1.getSnapshot().status, 'paused');
  assert.equal(c1.getSnapshot().pauseReason, 'blocked');
  assert.equal(c1.getSnapshot().remainingSeconds, 1);
  assert.equal(c1.getSnapshot().activeKey, key);
  assert.equal(s1.activeCount(), 0);

  // Resume succeeds and fires cleanly when onAdvance returns true
  allowAdvance = true;
  assert.equal(c1.resume(), true);
  s1.tick(1);
  assert.equal(calls, 2);
  assert.equal(c1.getSnapshot().status, 'fired');

  // onAdvance throwing also recovers cleanly to paused instead of getting stuck
  const s2 = createFakeScheduler();
  const c2 = createAutoAdvanceController({
    durationSeconds: 1,
    setIntervalFn: s2.setIntervalFn,
    clearIntervalFn: s2.clearIntervalFn,
    onAdvance: () => {
      throw new Error('Dispatch error');
    },
  });
  c2.sync(payload);
  s2.tick(1);
  assert.equal(c2.getSnapshot().status, 'paused');
  assert.equal(c2.getSnapshot().pauseReason, 'blocked');
  assert.equal(c2.getSnapshot().remainingSeconds, 1);

  // pause('overlay') preserves activeKey and allows resume(); setEnabled(false) while paused transitions to disabled
  const s3 = createFakeScheduler();
  const c3 = createAutoAdvanceController({
    durationSeconds: 4,
    setIntervalFn: s3.setIntervalFn,
    clearIntervalFn: s3.clearIntervalFn,
  });
  c3.sync(payload);
  s3.tick(1);
  assert.equal(c3.pause('overlay'), true);
  assert.equal(c3.getSnapshot().activeKey, key);
  assert.equal(c3.getSnapshot().remainingSeconds, 3);
  assert.equal(c3.resume(), true);
  assert.equal(c3.getSnapshot().status, 'running');
  assert.equal(c3.pause('overlay'), true);
  c3.setEnabled(false);
  assert.equal(c3.getSnapshot().status, 'disabled');
  assert.equal(c3.getSnapshot().enabled, false);
  assert.equal(s3.activeCount(), 0);
});
