/**
 * Single-responsibility client storage adapter: In-Browser Local & Isolated Memory Stores.
 *
 * - `createLocalStateStore`: Primary MVP store backed by versioned `localStorage` keys
 *   with `try/catch` memory fallback, strict hydration, and optional cross-tab sync.
 * - `createMemoryStateStore`: Strictly isolated in-memory store for `embed=1` and `preview=1`
 *   contexts (NEVER reads or writes `localStorage`).
 */

import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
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

function safeReadJson(storage, key) {
  if (!storage || typeof storage.getItem !== 'function') {
    return { readable: false, found: false, value: null };
  }
  try {
    const raw = storage.getItem(key);
    if (raw == null || raw === '') return { readable: true, found: false, value: null };
    return { readable: true, found: true, value: JSON.parse(raw) };
  } catch {
    return { readable: false, found: false, value: null };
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
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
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
} = {}) {
  const baseDefaultDesign = getCandidateBySlug(defaultDesignCandidate).slug;

  let memorySelection = sanitizeSelectionRecord(
    safeReadJson(storage, DESIGN_SELECTION_STORAGE_KEY).value
  );

  const effectiveDefaultDesign = memorySelection?.candidateSlug || baseDefaultDesign;
  const initialStateRead = safeReadJson(storage, STATE_STORAGE_KEY);
  let hasPersisted = initialStateRead.found && Boolean(initialStateRead.value) && typeof initialStateRead.value === 'object';
  let memoryState = hydrateLearnerState(initialStateRead.value, {
    defaultDesignCandidate: effectiveDefaultDesign,
  });

  function getState() {
    return memoryState;
  }

  function setState(nextState) {
    memoryState = hydrateLearnerState(nextState, {
      defaultDesignCandidate: memorySelection?.candidateSlug || baseDefaultDesign,
    });
    hasPersisted = true;
    safeWriteJson(storage, STATE_STORAGE_KEY, memoryState);
    return memoryState;
  }

  function hasSavedState() {
    return hasPersisted;
  }

  function getDesignSelection() {
    const read = safeReadJson(storage, DESIGN_SELECTION_STORAGE_KEY);
    if (read.readable) {
      if (!read.found) {
        memorySelection = null;
        return null;
      }
      const parsed = sanitizeSelectionRecord(read.value);
      memorySelection = parsed;
      return parsed;
    }
    return memorySelection;
  }

  function saveDesignSelection({ candidateSlug, notes = '', selectedAt = new Date().toISOString() }) {
    const validSlug = getCandidateBySlug(candidateSlug).slug;
    const record = {
      candidateSlug: validSlug,
      notes: String(notes || '').slice(0, 1000),
      selectedAt: typeof selectedAt === 'string' ? selectedAt : new Date().toISOString(),
    };

    memorySelection = record;
    safeWriteJson(storage, DESIGN_SELECTION_STORAGE_KEY, record);

    // Patch ONLY designCandidate on any existing saved learner state so learner progress is never wiped
    const latestRead = safeReadJson(storage, STATE_STORAGE_KEY);
    if (latestRead.found && latestRead.value && typeof latestRead.value === 'object') {
      const latestHydrated = hydrateLearnerState(latestRead.value, {
        defaultDesignCandidate: validSlug,
      });
      memoryState = { ...latestHydrated, designCandidate: validSlug };
      hasPersisted = true;
      safeWriteJson(storage, STATE_STORAGE_KEY, memoryState);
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
        memorySelection = null;
        hasPersisted = false;
        memoryState = hydrateLearnerState(null, {
          defaultDesignCandidate: baseDefaultDesign,
        });
        if (JSON.stringify(memoryState) !== prevSerialized) {
          onExternalStateChange(memoryState);
        }
        return;
      }

      if (event.key !== STATE_STORAGE_KEY && event.key !== DESIGN_SELECTION_STORAGE_KEY) {
        return;
      }

      if (event.key === DESIGN_SELECTION_STORAGE_KEY) {
        if (event.newValue === null || event.newValue === '') {
          memorySelection = null;
          return;
        }
        let parsedSel = null;
        if (typeof event.newValue === 'string') {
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
            onExternalStateChange(memoryState);
          }
        }
        return;
      }

      let rawNext = null;
      if (event.newValue === null || event.newValue === '') {
        hasPersisted = false;
        rawNext = null;
      } else if (typeof event.newValue === 'string') {
        try {
          rawNext = JSON.parse(event.newValue);
          hasPersisted = Boolean(rawNext && typeof rawNext === 'object');
        } catch {
          rawNext = null;
        }
      } else {
        const read = safeReadJson(storage, STATE_STORAGE_KEY);
        rawNext = read.value;
        hasPersisted = read.found && Boolean(rawNext && typeof rawNext === 'object');
      }

      const nextState = hydrateLearnerState(rawNext, {
        defaultDesignCandidate: memorySelection?.candidateSlug || baseDefaultDesign,
      });
      memoryState = nextState;

      if (JSON.stringify(nextState) !== prevSerialized) {
        onExternalStateChange(memoryState);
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
        notes: String(notes || '').slice(0, 1000),
        selectedAt: typeof selectedAt === 'string' ? selectedAt : new Date().toISOString(),
      };
    },
    subscribeCrossTab() {
      return () => {};
    },
  };
}
