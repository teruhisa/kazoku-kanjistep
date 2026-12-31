import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCardSessionKey,
  shouldClearLocalCardDrafts,
} from '../../public/js/cardDraftSync.js';
import {
  createLocalStateStore,
  DESIGN_SELECTION_STORAGE_KEY,
  STATE_STORAGE_KEY,
} from '../../public/js/clientStateStore.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';

function createMockStorage(initialEntries = {}) {
  const map = new Map(Object.entries(initialEntries));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

test('buildCardSessionKey distinguishes curriculum vs reinforcement, index, grade, mode, itemId, totalItems, sessionId, and reinforcementScope', () => {
  assert.equal(buildCardSessionKey(null), null);
  assert.equal(buildCardSessionKey({ card: null, sessionProgress: { finished: true } }), null);

  let state = createInitialAppState({ grade: 1, mode: 'writing' });
  const currPayload = buildSduiPayload(state);
  const currKey = buildCardSessionKey(currPayload);
  assert.ok(currKey);

  // Same card with design/hand/pencil/hint changes keeps identical session key
  const hintedState = applyCommand(state, 'activate_hint');
  const designChanged = applyCommand(hintedState, 'set_design_candidate', {
    designCandidate: 'bento-garden',
  });
  const handChanged = applyCommand(designChanged, 'set_hand_preference', {
    handPreference: 'left',
  });
  const pencilChanged = applyCommand(handChanged, 'set_pencil_only', { pencilOnly: true });
  assert.equal(buildCardSessionKey(buildSduiPayload(pencilChanged)), currKey);

  // Switching to reinforcement on the exact same itemId (`g1-01`) produces a distinct key
  const gaveUpState = applyCommand(state, 'give_up');
  const reinfState = applyCommand(gaveUpState, 'start_reinforcement', {
    mode: 'writing',
    scope: 'all',
  });
  const reinfPayload = buildSduiPayload(reinfState);
  assert.equal(reinfPayload.card.itemId, currPayload.card.itemId);
  assert.notEqual(buildCardSessionKey(reinfPayload), currKey);

  // Optional sessionId / reinforcementScope changes also produce distinct keys
  const withSessionA = {
    ...reinfPayload,
    sessionProgress: { ...reinfPayload.sessionProgress, sessionId: 's-1', reinforcementScope: 'all' },
  };
  const withSessionB = {
    ...reinfPayload,
    sessionProgress: { ...reinfPayload.sessionProgress, sessionId: 's-2', reinforcementScope: 'all' },
  };
  const withScopeGrade = {
    ...reinfPayload,
    sessionProgress: { ...reinfPayload.sessionProgress, sessionId: 's-1', reinforcementScope: 'grade' },
  };
  assert.notEqual(buildCardSessionKey(withSessionA), buildCardSessionKey(withSessionB));
  assert.notEqual(buildCardSessionKey(withSessionA), buildCardSessionKey(withScopeGrade));
});

test('QA-043 Scenario 1 & 2: shouldClearLocalCardDrafts clears on curriculum -> reinforcement transition with identical itemId', () => {
  // Scenario 1 (Writing): curriculum g1-01 Give Up -> Reinforcement Writing Bank g1-01 pending
  let wState = createInitialAppState({ grade: 1, mode: 'writing' });
  wState = applyCommand(wState, 'give_up');
  const wCurrPayload = buildSduiPayload(wState);

  const wReinfState = applyCommand(wState, 'start_reinforcement', {
    mode: 'writing',
    scope: 'all',
  });
  const wReinfPayload = buildSduiPayload(wReinfState);
  assert.equal(wCurrPayload.card.itemId, wReinfPayload.card.itemId);
  assert.equal(shouldClearLocalCardDrafts(wCurrPayload, wReinfPayload), true);

  // Scenario 2 (Reading): curriculum g1-01 Hint -> Reinforcement Reading Bank g1-01 pending
  let rState = createInitialAppState({ grade: 1, mode: 'reading' });
  rState = applyCommand(rState, 'activate_hint');
  const rCurrPayload = buildSduiPayload(rState);

  const rReinfState = applyCommand(rState, 'start_reinforcement', {
    mode: 'reading',
    scope: 'all',
  });
  const rReinfPayload = buildSduiPayload(rReinfState);
  assert.equal(rCurrPayload.card.itemId, rReinfPayload.card.itemId);
  assert.equal(shouldClearLocalCardDrafts(rCurrPayload, rReinfPayload), true);
});

test('QA-043 Scenario 3: shouldClearLocalCardDrafts clears on reset_progress, attempt status resets, hint resets, and lowered progress counters', () => {
  // 3A: Writing gave_up -> reset_progress (same grade/mode/source/itemId g1-01, back to pending)
  let wState = createInitialAppState({ grade: 1, mode: 'writing' });
  const wGaveUpPayload = buildSduiPayload(applyCommand(wState, 'give_up'));
  const wResetPayload = buildSduiPayload(applyCommand(applyCommand(wState, 'give_up'), 'reset_progress'));
  assert.equal(wGaveUpPayload.card.itemId, wResetPayload.card.itemId);
  assert.equal(wGaveUpPayload.sessionProgress.source, wResetPayload.sessionProgress.source);
  assert.equal(shouldClearLocalCardDrafts(wGaveUpPayload, wResetPayload), true);

  // 3B: Reading pending + Hint -> reset_progress (same grade/mode/source/itemId g1-01, pending with hint cleared)
  let rState = createInitialAppState({ grade: 1, mode: 'reading' });
  const rHinted = applyCommand(rState, 'activate_hint');
  const rHintedPayload = buildSduiPayload(rHinted);
  const rResetPayload = buildSduiPayload(applyCommand(rHinted, 'reset_progress'));
  assert.equal(rHintedPayload.card.attempt.status, 'pending');
  assert.equal(rResetPayload.card.attempt.status, 'pending');
  assert.equal(shouldClearLocalCardDrafts(rHintedPayload, rResetPayload), true);

  // 3C: Reading incorrect -> reset_progress (incorrect -> pending)
  const rWrong = applyCommand(rState, 'submit_reading', { answer: 'wrong' });
  const rWrongPayload = buildSduiPayload(rWrong);
  const rWrongResetPayload = buildSduiPayload(applyCommand(rWrong, 'reset_progress'));
  assert.equal(rWrongPayload.card.attempt.status, 'incorrect');
  assert.equal(rWrongResetPayload.card.attempt.status, 'pending');
  assert.equal(shouldClearLocalCardDrafts(rWrongPayload, rWrongResetPayload), true);

  // 3D: Reading pending on fresh curriculum after previous bank entry -> reset_progress clears bank
  let withBank = applyCommand(rState, 'skip_item');
  withBank = applyCommand(withBank, 'start_session', { source: 'curriculum', grade: 1, mode: 'reading' });
  const withBankPayload = buildSduiPayload(withBank);
  const bankClearedPayload = buildSduiPayload(applyCommand(withBank, 'reset_progress'));
  assert.equal(withBankPayload.card.itemId, bankClearedPayload.card.itemId);
  assert.equal(withBankPayload.card.attempt.status, 'pending');
  assert.equal(bankClearedPayload.card.attempt.status, 'pending');
  assert.equal(shouldClearLocalCardDrafts(withBankPayload, bankClearedPayload), true);

  // 3E: Synthetic resolved status (`correct_after_retry`) -> `pending` or lowered completedCount
  const basePayload = buildSduiPayload(createInitialAppState({ grade: 1, mode: 'writing' }));
  const retryResolved = {
    ...basePayload,
    card: {
      ...basePayload.card,
      attempt: { ...basePayload.card.attempt, status: 'correct_after_retry' },
    },
  };
  assert.equal(shouldClearLocalCardDrafts(retryResolved, basePayload), true);

  const higherCompleted = {
    ...basePayload,
    sessionProgress: { ...basePayload.sessionProgress, completedCount: 3 },
  };
  assert.equal(shouldClearLocalCardDrafts(higherCompleted, basePayload), true);
});

test('shouldClearLocalCardDrafts preserves drafts for same-card hints, preferences, drawer re-renders, and forward attempt progress', () => {
  // Reading card: same-card hints + preferences + wrong answer retry
  const r0 = createInitialAppState({ grade: 1, mode: 'reading' });
  const pR0 = buildSduiPayload(r0);

  // Identical payload (e.g., opening/closing Learning Bank drawer)
  assert.equal(shouldClearLocalCardDrafts(pR0, pR0), false);

  // English hint
  const rHint = applyCommand(r0, 'activate_hint');
  const pRHint = buildSduiPayload(rHint);
  assert.equal(shouldClearLocalCardDrafts(pR0, pRHint), false);

  // 4-Choice hint
  const rChoice = applyCommand(rHint, 'activate_choice_hint');
  const pRChoice = buildSduiPayload(rChoice);
  assert.equal(shouldClearLocalCardDrafts(pRHint, pRChoice), false);

  // Design switcher, hand preference, pencil-only
  const rDesign = applyCommand(rChoice, 'set_design_candidate', { designCandidate: 'kokugo-notebook' });
  const rHand = applyCommand(rDesign, 'set_hand_preference', { handPreference: 'left' });
  const rPencil = applyCommand(rHand, 'set_pencil_only', { pencilOnly: true });
  assert.equal(shouldClearLocalCardDrafts(pRChoice, buildSduiPayload(rDesign)), false);
  assert.equal(shouldClearLocalCardDrafts(buildSduiPayload(rDesign), buildSduiPayload(rHand)), false);
  assert.equal(shouldClearLocalCardDrafts(buildSduiPayload(rHand), buildSduiPayload(rPencil)), false);

  // Wrong reading answer keeps draft for editing; Give Up clears draft across tabs
  const rWrong = applyCommand(rPencil, 'submit_reading', { answer: 'wrong' });
  assert.equal(shouldClearLocalCardDrafts(buildSduiPayload(rPencil), buildSduiPayload(rWrong)), false);
  const rGaveUp = applyCommand(rWrong, 'give_up');
  assert.equal(shouldClearLocalCardDrafts(buildSduiPayload(rWrong), buildSduiPayload(rGaveUp)), true);

  // Writing card: hint + preferences preserve drafts; Give Up clears strokes; post-Give-Up preference toggles do not re-clear
  const w0 = createInitialAppState({ grade: 1, mode: 'writing' });
  const pW0 = buildSduiPayload(w0);
  const wHint = applyCommand(w0, 'activate_hint');
  const wHand = applyCommand(wHint, 'set_hand_preference', { handPreference: 'left' });
  const wPencil = applyCommand(wHand, 'set_pencil_only', { pencilOnly: true });
  const wGaveUp = applyCommand(wPencil, 'give_up');
  const wPostGiveUpHand = applyCommand(wGaveUp, 'set_hand_preference', { handPreference: 'right' });
  assert.equal(shouldClearLocalCardDrafts(pW0, buildSduiPayload(wHint)), false);
  assert.equal(shouldClearLocalCardDrafts(buildSduiPayload(wHint), buildSduiPayload(wHand)), false);
  assert.equal(shouldClearLocalCardDrafts(buildSduiPayload(wHand), buildSduiPayload(wPencil)), false);
  assert.equal(shouldClearLocalCardDrafts(buildSduiPayload(wPencil), buildSduiPayload(wGaveUp)), true);
  assert.equal(shouldClearLocalCardDrafts(buildSduiPayload(wGaveUp), buildSduiPayload(wPostGiveUpHand)), false);
});

test('createLocalStateStore.subscribeCrossTab reports reset metadata on localStorage.clear() and key removal vs normal updates', () => {
  const storage = createMockStorage();
  const store = createLocalStateStore({ storage });

  const listeners = new Map();
  const fakeWindow = {
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
  };

  const events = [];
  const unsubscribe = store.subscribeCrossTab((state, meta) => {
    events.push({ state, meta });
  }, fakeWindow);

  // Normal state sync -> reset: false
  const hinted = applyCommand(store.getState(), 'activate_hint');
  storage.setItem(STATE_STORAGE_KEY, JSON.stringify(hinted));
  listeners.get('storage')({
    key: STATE_STORAGE_KEY,
    storageArea: storage,
    newValue: storage.getItem(STATE_STORAGE_KEY),
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].meta?.reset, false);

  // Design selection sync -> reset: false
  const designPayload = JSON.stringify({
    candidateSlug: 'bento-garden',
    notes: '',
    selectedAt: '2026-12-29T00:00:00.000Z',
  });
  storage.setItem(DESIGN_SELECTION_STORAGE_KEY, designPayload);
  listeners.get('storage')({
    key: DESIGN_SELECTION_STORAGE_KEY,
    storageArea: storage,
    newValue: designPayload,
  });
  assert.equal(events.length, 2);
  assert.equal(events[1].meta?.reset, false);

  // localStorage.clear() (key: null) -> reset: true
  storage.removeItem(STATE_STORAGE_KEY);
  storage.removeItem(DESIGN_SELECTION_STORAGE_KEY);
  listeners.get('storage')({
    key: null,
    storageArea: storage,
    newValue: null,
  });
  assert.equal(events.length, 3);
  assert.equal(events[2].meta?.reset, true);

  // Removing STATE_STORAGE_KEY explicitly even after saving default-equivalent state -> reset: true
  store.setState(createInitialAppState({ grade: 1, mode: 'reading' }));
  storage.removeItem(STATE_STORAGE_KEY);
  listeners.get('storage')({
    key: STATE_STORAGE_KEY,
    storageArea: storage,
    newValue: null,
  });
  assert.equal(events.length, 4);
  assert.equal(events[3].meta?.reset, true);

  unsubscribe();
});

test('shouldClearLocalCardDrafts preserves winning writing strokes when retrying incorrect -> correct clears showStrokeOrderDemo', () => {
  const slash = [[{ x: 10, y: 10 }, { x: 90, y: 90 }]];
  const base = createInitialAppState({ grade: 1, mode: 'writing' });
  const wrongState = applyCommand(base, 'submit_writing', { boxStrokes: [slash, slash] });
  const wrongPayload = buildSduiPayload(wrongState);
  assert.equal(wrongPayload.card.attempt.status, 'incorrect');
  assert.equal(wrongPayload.card.writingExercise.showStrokeOrderDemo, true);

  // Synthetic correct retry payload where showStrokeOrderDemo flips true -> false
  const correctPayload = {
    ...wrongPayload,
    card: {
      ...wrongPayload.card,
      attempt: {
        ...wrongPayload.card.attempt,
        status: 'correct',
        canAdvance: true,
      },
      writingExercise: {
        ...wrongPayload.card.writingExercise,
        showStrokeOrderDemo: false,
      },
    },
  };
  assert.equal(shouldClearLocalCardDrafts(wrongPayload, correctPayload), false);
});
