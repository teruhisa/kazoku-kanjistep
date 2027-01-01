/**
 * Single-responsibility client storage adapter: In-Browser Local & Isolated Memory Stores.
 *
 * - `createLocalStateStore`: Primary MVP store backed by versioned `localStorage` keys
 *   with `try/catch` memory fallback, strict hydration, and optional cross-tab sync.
 * - `createMemoryStateStore`: Strictly isolated in-memory store for `embed=1` and `preview=1`
 *   contexts (NEVER reads or writes `localStorage`).
 */

import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { isValidFamilyId } from '../../src/domain/familySpace.js';
import {
  DEFAULT_DESIGN_CANDIDATE_SLUG,
  getCandidateBySlug,
  isFinalistSlug,
} from '../../src/data/designCandidates.js';

export const STATE_STORAGE_KEY = 'jyouyou_kanji_learner.state.v1';
export const DESIGN_SELECTION_STORAGE_KEY = 'jyouyou_kanji_learner.designSelection.v1';

function resolveDefaultStorage() {
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function safeReadJson(storage, key) {
  if (!storage || typeof storage.getItem !== 'function') {
    return { readable: false, found: false, parseError: false, raw: null, value: null };
  }
  let raw;
  try {
    raw = storage.getItem(key);
  } catch {
    return { readable: false, found: false, parseError: false, raw: null, value: null };
  }
  if (raw == null || raw === '') {
    return { readable: true, found: false, parseError: false, raw: null, value: null };
  }
  try {
    return { readable: true, found: true, parseError: false, raw, value: JSON.parse(raw) };
  } catch {
    return { readable: true, found: true, parseError: true, raw, value: null };
  }
}

function safeWriteJson(storage, key, value) {
  if (!storage || typeof storage.setItem !== 'function') return false;
  try {
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function sanitizeSelectionRecord(raw) {
  if (!isPlainObject(raw)) return null;
  if (!isFinalistSlug(raw.candidateSlug)) {
    return null;
  }
  return {
    candidateSlug: raw.candidateSlug,
    notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 1000) : '',
    selectedAt: typeof raw.selectedAt === 'string' ? raw.selectedAt : new Date().toISOString(),
  };
}

export function createLocalStateStore({
  storage = resolveDefaultStorage(),
  defaultDesignCandidate = DEFAULT_DESIGN_CANDIDATE_SLUG,
  defaultLearningTrack = 'mext-elem',
  defaultTrackLevel = null,
  familyId = null,
} = {}) {
  const validFamilyId = isValidFamilyId(familyId) ? familyId : null;
  const stateStorageKey = validFamilyId ? `${STATE_STORAGE_KEY}:${validFamilyId}` : STATE_STORAGE_KEY;
  const selectionStorageKey = validFamilyId
    ? `${DESIGN_SELECTION_STORAGE_KEY}:${validFamilyId}`
    : DESIGN_SELECTION_STORAGE_KEY;
  const baseDefaultDesign = getCandidateBySlug(defaultDesignCandidate).slug;

  let memorySelection = sanitizeSelectionRecord(
    safeReadJson(storage, selectionStorageKey).value
  );
  let selectionWriteFailed = false;
  let failedWriteBaseRaw = null;

  const effectiveDefaultDesign = memorySelection?.candidateSlug || baseDefaultDesign;
  const initialStateRead = safeReadJson(storage, stateStorageKey);
  let hasPersisted = initialStateRead.found && isPlainObject(initialStateRead.value);
  let memoryState = hydrateLearnerState(initialStateRead.value, {
    defaultDesignCandidate: effectiveDefaultDesign,
    defaultLearningTrack,
    defaultTrackLevel,
  });

  function getState() {
    return memoryState;
  }

  function setState(nextState) {
    memoryState = hydrateLearnerState(nextState, {
      defaultDesignCandidate: memorySelection?.candidateSlug || baseDefaultDesign,
    });
    hasPersisted = true;
    safeWriteJson(storage, stateStorageKey, memoryState);
    return memoryState;
  }

  function hasSavedState() {
    return hasPersisted;
  }

  function resetUnsavedDefaults({
    defaultLearningTrack: nextTrack = defaultLearningTrack,
    defaultTrackLevel: nextLevel = defaultTrackLevel,
  } = {}) {
    if (hasPersisted) return memoryState;
    memoryState = hydrateLearnerState(null, {
      defaultDesignCandidate: memorySelection?.candidateSlug || baseDefaultDesign,
      defaultLearningTrack: nextTrack,
      defaultTrackLevel: nextLevel,
    });
    return memoryState;
  }

  function getDesignSelection() {
    const read = safeReadJson(storage, selectionStorageKey);
    if (!read.readable) {
      return memorySelection;
    }
    if (selectionWriteFailed) {
      if (read.raw === failedWriteBaseRaw) {
        return memorySelection;
      }
      selectionWriteFailed = false;
      failedWriteBaseRaw = null;
    }
    if (read.parseError) {
      memorySelection = null;
      return null;
    }
    if (!read.found) {
      memorySelection = null;
      return null;
    }
    const parsed = sanitizeSelectionRecord(read.value);
    memorySelection = parsed;
    return parsed;
  }

  function saveDesignSelection({ candidateSlug, notes = '', selectedAt = new Date().toISOString() }) {
    const validSlug = getCandidateBySlug(candidateSlug).slug;
    const record = {
      candidateSlug: validSlug,
      notes: typeof notes === 'string' ? notes.slice(0, 1000) : '',
      selectedAt: typeof selectedAt === 'string' ? selectedAt : new Date().toISOString(),
    };

    memorySelection = record;
    const wroteSelection = safeWriteJson(storage, selectionStorageKey, record);
    if (wroteSelection) {
      selectionWriteFailed = false;
      failedWriteBaseRaw = null;
    } else {
      selectionWriteFailed = true;
      const afterFailRead = safeReadJson(storage, selectionStorageKey);
      failedWriteBaseRaw = afterFailRead.readable ? afterFailRead.raw : null;
    }

    // Patch ONLY designCandidate on any existing saved learner state so learner progress is never wiped
    const latestRead = safeReadJson(storage, stateStorageKey);
    if (latestRead.found && isPlainObject(latestRead.value)) {
      const latestHydrated = hydrateLearnerState(latestRead.value, {
        defaultDesignCandidate: validSlug,
      });
      memoryState = { ...latestHydrated, designCandidate: validSlug };
      hasPersisted = true;
      safeWriteJson(storage, stateStorageKey, memoryState);
    } else {
      memoryState = { ...memoryState, designCandidate: validSlug };
    }

    return record;
  }

  function subscribeCrossTab(onExternalStateChange, targetWindow = globalThis.window) {
    if (
      typeof onExternalStateChange !== 'function' ||
      !targetWindow ||
      typeof targetWindow.addEventListener !== 'function'
    ) {
      return () => {};
    }

    const handleStorage = (event) => {
      if (!event) return;
      if (event.storageArea && storage && event.storageArea !== storage) {
        return;
      }

      const prevSerialized = JSON.stringify(memoryState);

      // Handle localStorage.clear()
      if (event.key === null) {
        const hadPersistedData = hasPersisted || memorySelection !== null;
        memorySelection = null;
        selectionWriteFailed = false;
        failedWriteBaseRaw = null;
        hasPersisted = false;
        memoryState = hydrateLearnerState(null, {
          defaultDesignCandidate: baseDefaultDesign,
        });
        if (hadPersistedData || JSON.stringify(memoryState) !== prevSerialized) {
          onExternalStateChange(memoryState, { reset: true });
        }
        return;
      }

      if (event.key !== stateStorageKey && event.key !== selectionStorageKey) {
        return;
      }

      if (event.key === selectionStorageKey) {
        if (event.newValue === null || event.newValue === '') {
          memorySelection = null;
          selectionWriteFailed = false;
          failedWriteBaseRaw = null;
          return;
        }
        let parsedSel = null;
        if (typeof event.newValue === 'string') {
          selectionWriteFailed = false;
          failedWriteBaseRaw = null;
          try {
            parsedSel = sanitizeSelectionRecord(JSON.parse(event.newValue));
          } catch {
            parsedSel = null;
          }
        } else {
          parsedSel = getDesignSelection();
        }
        if (parsedSel) {
          memorySelection = parsedSel;
          if (memoryState.designCandidate !== parsedSel.candidateSlug) {
            memoryState = { ...memoryState, designCandidate: parsedSel.candidateSlug };
            onExternalStateChange(memoryState, { reset: false });
          }
        } else {
          memorySelection = null;
        }
        return;
      }

      const hadPersistedState = hasPersisted;
      let rawNext = null;
      let isStorageReset = false;
      if (event.newValue === null || event.newValue === '') {
        hasPersisted = false;
        rawNext = null;
        isStorageReset = true;
      } else if (typeof event.newValue === 'string') {
        try {
          rawNext = JSON.parse(event.newValue);
          hasPersisted = isPlainObject(rawNext);
          if (!hasPersisted) {
            isStorageReset = true;
          }
        } catch {
          rawNext = null;
          hasPersisted = false;
          isStorageReset = true;
        }
      } else {
        const read = safeReadJson(storage, stateStorageKey);
        if (!read.readable) return;
        rawNext = read.value;
        hasPersisted = read.found && isPlainObject(rawNext);
        if (!hasPersisted) {
          isStorageReset = true;
        }
      }

      const nextState = hydrateLearnerState(rawNext, {
        defaultDesignCandidate: memorySelection?.candidateSlug || baseDefaultDesign,
      });
      memoryState = nextState;

      if ((isStorageReset && hadPersistedState) || JSON.stringify(nextState) !== prevSerialized) {
        onExternalStateChange(memoryState, { reset: isStorageReset });
      }
    };

    targetWindow.addEventListener('storage', handleStorage);
    return () => {
      if (typeof targetWindow.removeEventListener === 'function') {
        targetWindow.removeEventListener('storage', handleStorage);
      }
    };
  }

  return {
    getState,
    setState,
    hasSavedState,
    resetUnsavedDefaults,
    getDesignSelection,
    saveDesignSelection,
    subscribeCrossTab,
  };
}

export function createMemoryStateStore(initialState) {
  let memoryState = hydrateLearnerState(initialState);

  return {
    getState() {
      return memoryState;
    },
    setState(nextState) {
      memoryState = hydrateLearnerState(nextState, {
        defaultDesignCandidate: memoryState.designCandidate,
      });
      return memoryState;
    },
    hasSavedState() {
      return false;
    },
    getDesignSelection() {
      return null;
    },
    saveDesignSelection({ candidateSlug, notes = '', selectedAt = new Date().toISOString() }) {
      const validSlug = getCandidateBySlug(candidateSlug).slug;
      memoryState = { ...memoryState, designCandidate: validSlug };
      return {
        candidateSlug: validSlug,
        notes: typeof notes === 'string' ? notes.slice(0, 1000) : '',
        selectedAt: typeof selectedAt === 'string' ? selectedAt : new Date().toISOString(),
      };
    },
    subscribeCrossTab() {
      return () => {};
    },
  };
}
