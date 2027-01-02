/**
 * Single-responsibility client helper: Coalescing Optimistic-Lock LAN Sync (`/api/learner-sync`).
 *
 * Shared by both the Kid App (`/`) and the Dedicated Parent Portal (`/parent`) so that:
 *  - Synced revision persists in `localStorage` across reloads and tabs.
 *  - Rapid local mutations coalesce into a single-flight POST queue (zero self-inflicted 409s).
 *  - Every POST includes an explicit `baseRevision` (including `0`) captured at mutation time
 *    so stale pre-pull or pre-conflict snapshots can never silently overwrite newer state.
 *  - Remote adoption (`onRemoteState`) and 409 reconciliation (`onConflictState`) always run
 *    BEFORE persisting the new revision, and authoritative server resets (including downward
 *    revisions such as `5 -> 0`) resync cleanly with zero 409 deadlock.
 */

import { isValidFamilyId } from '../../src/domain/familySpace.js';

export const SYNC_REVISION_STORAGE_KEY = 'jyouyou_kanji_learner.syncRevision.v1';

function readPersistedRevision(storage, storageKey) {
  if (!storage || typeof storage.getItem !== 'function') return 0;
  try {
    const raw = storage.getItem(storageKey);
    if (raw == null || raw === '') return 0;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function writePersistedRevision(storage, storageKey, rev) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    storage.setItem(storageKey, String(rev));
  } catch {
    // ignore storage quota errors
  }
}

export function createLearnerSyncClient({
  storage = null,
  fetchFn = (...args) => fetch(...args),
  familyId = null,
  endpoint = null,
  storageKey = null,
  getParentKey = null,
  getLocalState = () => null,
  hasLocalSavedState = () => false,
  onRemoteState = null,
  onConflictState = null,
  onConflictRecovered = null,
  onSynced = null,
} = {}) {
  const validFamilyId = isValidFamilyId(familyId) ? familyId : null;
  const resolvedEndpoint =
    endpoint || (validFamilyId ? `/api/f/${validFamilyId}/learner-sync` : '/api/learner-sync');
  const resolvedStorageKey =
    storageKey ||
    (validFamilyId ? `${SYNC_REVISION_STORAGE_KEY}:${validFamilyId}` : SYNC_REVISION_STORAGE_KEY);

  let revision = readPersistedRevision(storage, resolvedStorageKey);
  let initialPullDone = false;
  let initialPullPromise = null;
  let pushInFlight = false;
  let pendingEntry = null; // { state, baseRevision, fromSelfChain }

  function setRevision(nextRev, { force = false } = {}) {
    if (!Number.isInteger(nextRev) || nextRev < 0) return;
    if (force || nextRev > revision) {
      revision = nextRev;
      writePersistedRevision(storage, resolvedStorageKey, revision);
    }
  }

  function refreshRevisionFromStorage() {
    const stored = readPersistedRevision(storage, resolvedStorageKey);
    if (stored > revision) {
      revision = stored;
    }
    return revision;
  }

  async function runPull({ allowInitialSeed = false } = {}) {
    refreshRevisionFromStorage();
    const isInitialPull = !initialPullDone;
    try {
      const res = await fetchFn(resolvedEndpoint, { cache: 'no-store' });
      initialPullDone = true;
      if (!res.ok) return { ok: false, changed: false, revision };
      const data = await res.json();
      if (!data?.hasData || !data?.state) {
        // Server has no shared-sync file (fresh or reset): authoritatively resync revision to 0
        if (revision !== 0) {
          setRevision(0, { force: true });
        }
        if (allowInitialSeed && hasLocalSavedState()) {
          const local = getLocalState();
          if (local) {
            push(local);
          }
        }
        return { ok: true, changed: false, revision, updatedAt: null };
      }

      const serverRev = Number.isInteger(data.revision) && data.revision >= 0 ? data.revision : 0;
      if (serverRev !== revision) {
        // Discard any pre-pull stale local snapshot so it cannot overwrite the newer server state
        pendingEntry = null;
        if (typeof onRemoteState === 'function') {
          onRemoteState(data.state, {
            revision: serverRev,
            updatedAt: data.updatedAt || null,
            isInitialPull,
          });
        }
        // Persist updated revision ONLY AFTER remote state adoption succeeds
        setRevision(serverRev, { force: true });
        if (typeof onSynced === 'function') {
          onSynced({ revision: serverRev, updatedAt: data.updatedAt || null });
        }
        return { ok: true, changed: true, revision: serverRev, updatedAt: data.updatedAt || null };
      }

      if (typeof onSynced === 'function') {
        onSynced({ revision, updatedAt: data.updatedAt || null });
      }
      return { ok: true, changed: false, revision, updatedAt: data.updatedAt || null };
    } catch {
      initialPullDone = true;
      return { ok: false, changed: false, revision };
    }
  }

  function ensureInitialPull(opts = {}) {
    if (initialPullDone) return Promise.resolve({ ok: true, changed: false, revision });
    if (!initialPullPromise) {
      initialPullPromise = runPull(opts).finally(() => {
        initialPullPromise = null;
      });
    }
    return initialPullPromise;
  }

  function pull(opts = {}) {
    if (!initialPullDone) {
      return ensureInitialPull(opts);
    }
    return runPull(opts);
  }

  async function flushQueue() {
    if (pushInFlight) return;
    pushInFlight = true;
    try {
      if (!initialPullDone) {
        await ensureInitialPull({ allowInitialSeed: false });
      }
      while (pendingEntry) {
        const entry = pendingEntry;
        pendingEntry = null;
        const effectiveBase = entry.baseRevision;

        const headers = { 'Content-Type': 'application/json' };
        const parentKey = typeof getParentKey === 'function' ? getParentKey() : null;
        if (typeof parentKey === 'string' && parentKey) {
          headers['X-Parent-Key'] = parentKey;
        }
        const res = await fetchFn(resolvedEndpoint, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            state: entry.state,
            baseRevision: effectiveBase,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (Number.isInteger(data?.revision)) {
            setRevision(data.revision, { force: true });
            // If another local mutation arrived from THIS tab while our own POST was in flight
            // with the same pre-flight baseRevision, chain it onto our newly confirmed revision.
            if (pendingEntry && pendingEntry.baseRevision === effectiveBase) {
              pendingEntry = { ...pendingEntry, baseRevision: revision };
            }
          }
          // If the server clamped/adjusted protected fields and no newer local mutation is queued,
          // reconcile local client state immediately to prevent silent divergence.
          if (data?.adjusted && data?.state && !pendingEntry && typeof onRemoteState === 'function') {
            onRemoteState(data.state, { revision, updatedAt: data?.updatedAt || null });
          }
          if (typeof onSynced === 'function') {
            onSynced({ revision, updatedAt: data?.updatedAt || null });
          }
        } else if (res.status === 409) {
          const data = await res.json().catch(() => null);
          const serverRev =
            Number.isInteger(data?.revision) && data.revision >= 0 ? data.revision : revision;
          // Drop any stale queued local snapshot before reconciling
          pendingEntry = null;
          if (data?.state && typeof onConflictState === 'function') {
            onConflictState(data.state, {
              revision: serverRev,
              updatedAt: data.updatedAt || null,
            });
          }
          // Authoritatively align revision (including downward reset) AFTER reconciliation
          setRevision(serverRev, { force: true });
          if (typeof onConflictRecovered === 'function') {
            try {
              onConflictRecovered();
            } catch {
              // ignore telemetry callback errors
            }
          }
        }
      }
    } catch {
      // ignore offline errors; localStorage remains authoritative locally
    } finally {
      pushInFlight = false;
    }
  }

  function push(nextState) {
    if (!nextState) return;
    const baseRevision = refreshRevisionFromStorage();
    pendingEntry = { state: nextState, baseRevision };
    void flushQueue();
  }

  return {
    pull,
    ensureInitialPull,
    push,
    getRevision: () => refreshRevisionFromStorage(),
  };
}
