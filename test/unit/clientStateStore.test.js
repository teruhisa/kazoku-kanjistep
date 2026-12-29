import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLocalStateStore,
  createMemoryStateStore,
  DESIGN_SELECTION_STORAGE_KEY,
  STATE_STORAGE_KEY,
} from '../../public/js/clientStateStore.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { DEFAULT_DESIGN_CANDIDATE_SLUG } from '../../src/data/designCandidates.js';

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
    snapshot() {
      return Object.fromEntries(map.entries());
    },
  };
}

test('createLocalStateStore persists state in versioned localStorage keys and recovers from corruption', () => {
  const storage = createMockStorage();
  const store1 = createLocalStateStore({ storage });

  assert.equal(store1.hasSavedState(), false);
  assert.equal(store1.getState().grade, 1);
  assert.equal(store1.getState().designCandidate, DEFAULT_DESIGN_CANDIDATE_SLUG);

  let next = applyCommand(store1.getState(), 'select_grade', { grade: 3 });
  next = applyCommand(next, 'activate_hint');
  store1.setState(next);

  assert.equal(store1.hasSavedState(), true);
  assert.ok(storage.getItem(STATE_STORAGE_KEY));

  // New store instance loads persisted state cleanly
  const store2 = createLocalStateStore({ storage });
  assert.equal(store2.hasSavedState(), true);
  assert.equal(store2.getState().grade, 3);
  assert.equal(Object.keys(store2.getState().learningBank).length, 1);

  // Corrupted JSON falls back cleanly without throwing
  storage.setItem(STATE_STORAGE_KEY, '{not valid json!!!');
  const store3 = createLocalStateStore({ storage, defaultDesignCandidate: 'bento-garden' });
  assert.equal(store3.getState().grade, 1);
  assert.equal(store3.getState().designCandidate, 'bento-garden');
});

test('createLocalStateStore falls back cleanly to memory when Storage throws QuotaExceeded/SecurityError', () => {
  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };

  const store = createLocalStateStore({ storage: throwingStorage });
  const next = applyCommand(store.getState(), 'set_mode', { mode: 'writing' });
  store.setState(next);
  assert.equal(store.getState().mode, 'writing');
});

test('saveDesignSelection updates ONLY designCandidate in localStorage without wiping learner progress', () => {
  const storage = createMockStorage();
  const appStore = createLocalStateStore({ storage });

  let state = applyCommand(appStore.getState(), 'select_grade', { grade: 5 });
  state = applyCommand(state, 'set_mode', { mode: 'writing' });
  state = applyCommand(state, 'give_up');
  appStore.setState(state);

  // Simulate /prototypes tab saving a new design choice
  const studioStore = createLocalStateStore({ storage });
  const saved = studioStore.saveDesignSelection({
    candidateSlug: 'bento-garden',
    notes: 'Kids love the seasonal garden colors!',
  });

  assert.equal(saved.candidateSlug, 'bento-garden');
  assert.ok(storage.getItem(DESIGN_SELECTION_STORAGE_KEY));

  // Re-open main app store and verify learner progress + new design coexist intact
  const reloaded = createLocalStateStore({ storage });
  assert.equal(reloaded.getState().designCandidate, 'bento-garden');
  assert.equal(reloaded.getState().grade, 5);
  assert.equal(reloaded.getState().mode, 'writing');
  assert.equal(Object.keys(reloaded.getState().learningBank).length, 1);
});

test('createLocalStateStore cross-tab storage listener syncs external updates', () => {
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

  const received = [];
  const unsubscribe = store.subscribeCrossTab((s) => received.push(s), fakeWindow);

  const externalState = applyCommand(createInitialAppState(), 'select_grade', { grade: 6 });
  storage.setItem(STATE_STORAGE_KEY, JSON.stringify(externalState));

  listeners.get('storage')({
    key: STATE_STORAGE_KEY,
    newValue: storage.getItem(STATE_STORAGE_KEY),
  });

  assert.equal(received.length, 1);
  assert.equal(received[0].grade, 6);
  assert.equal(store.getState().grade, 6);

  unsubscribe();
  assert.equal(listeners.size, 0);
});

test('createLocalStateStore handles SecurityError on globalThis.localStorage getter, removed selection keys, storageArea filtering, clear(), and duplicate-event suppression', () => {
  // 1. Throwing globalThis.localStorage getter (private mode SecurityError)
  const originalDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('SecurityError: Access is denied');
    },
  });
  try {
    const safeStore = createLocalStateStore();
    assert.equal(safeStore.getState().grade, 1);
    const updated = safeStore.setState(applyCommand(safeStore.getState(), 'select_grade', { grade: 2 }));
    assert.equal(updated.grade, 2);
  } finally {
    if (originalDesc) Object.defineProperty(globalThis, 'localStorage', originalDesc);
    else delete globalThis.localStorage;
  }

  // 2. Clearing memorySelection when readable storage deletes DESIGN_SELECTION_STORAGE_KEY
  const storage = createMockStorage();
  const store = createLocalStateStore({ storage });
  store.saveDesignSelection({ candidateSlug: 'pencil-workbench', notes: 'test' });
  assert.equal(store.getDesignSelection().candidateSlug, 'pencil-workbench');
  storage.removeItem(DESIGN_SELECTION_STORAGE_KEY);
  assert.equal(store.getDesignSelection(), null);

  // 3. Cross-tab storageArea filter, duplicate suppression on saveDesignSelection, and localStorage.clear()
  const otherStorage = createMockStorage();
  const listeners = new Map();
  const fakeWindow = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };
  const notifications = [];
  const unsub = store.subscribeCrossTab((s) => notifications.push(s), fakeWindow);

  // Persist initial state so both keys exist
  const initialSaved = applyCommand(store.getState(), 'select_grade', { grade: 4 });
  store.setState(initialSaved);

  // Event from unrelated storageArea (e.g. sessionStorage) must be ignored
  listeners.get('storage')({
    key: STATE_STORAGE_KEY,
    storageArea: otherStorage,
    newValue: JSON.stringify(applyCommand(createInitialAppState(), 'select_grade', { grade: 6 })),
  });
  assert.equal(notifications.length, 0);
  assert.equal(store.getState().grade, 4);

  // Simulate another tab calling saveDesignSelection (writes DESIGN_SELECTION_STORAGE_KEY then STATE_STORAGE_KEY)
  const selectionPayload = JSON.stringify({
    candidateSlug: 'bento-garden',
    notes: 'synced',
    selectedAt: '2026-12-29T00:00:00.000Z',
  });
  const patchedState = { ...store.getState(), designCandidate: 'bento-garden' };
  storage.setItem(DESIGN_SELECTION_STORAGE_KEY, selectionPayload);
  storage.setItem(STATE_STORAGE_KEY, JSON.stringify(patchedState));

  listeners.get('storage')({
    key: DESIGN_SELECTION_STORAGE_KEY,
    storageArea: storage,
    newValue: selectionPayload,
  });
  listeners.get('storage')({
    key: STATE_STORAGE_KEY,
    storageArea: storage,
    newValue: JSON.stringify(patchedState),
  });
  assert.equal(notifications.length, 1, 'Should notify exactly once without duplicate re-render');
  assert.equal(store.getState().designCandidate, 'bento-garden');
  assert.equal(store.getState().grade, 4);

  // Simulate localStorage.clear() (event.key === null)
  storage.removeItem(STATE_STORAGE_KEY);
  storage.removeItem(DESIGN_SELECTION_STORAGE_KEY);
  listeners.get('storage')({
    key: null,
    storageArea: storage,
    newValue: null,
  });
  assert.equal(notifications.length, 2);
  assert.equal(store.getState().grade, 1);
  assert.equal(store.getState().designCandidate, DEFAULT_DESIGN_CANDIDATE_SLUG);
  assert.equal(store.getDesignSelection(), null);

  unsub();
});

test('createMemoryStateStore is 100% isolated and NEVER touches localStorage', () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let touched = false;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      touched = true;
      return {
        getItem() { touched = true; return null; },
        setItem() { touched = true; },
      };
    },
  });

  try {
    const initial = createInitialAppState({ grade: 2, mode: 'writing', designCandidate: 'pencil-workbench' });
    const memStore = createMemoryStateStore(initial);

    let state = applyCommand(memStore.getState(), 'give_up');
    memStore.setState(state);

    assert.equal(memStore.getState().mode, 'writing');
    assert.equal(memStore.getState().session.attempt.showStrokeOrderDemo, true);
    assert.equal(memStore.hasSavedState(), false);
    assert.equal(touched, false, 'MemoryStateStore must NEVER touch localStorage');
  } finally {
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
    } else {
      delete globalThis.localStorage;
    }
  }
});
