/**
 * Single-responsibility persistence adapter for:
 *  - Design Studio selection (`design-selection.json`)
 *  - Visual UI preferences (`ui-preferences.json`: logo, coin icon, corgi name, parent kanji layout)
 *  - Optional cross-device Parent Portal sync (`shared-sync.json`)
 *
 * The legacy `learner-state.json` file is never created or mutated by the server.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isFinalistSlug } from '../data/designCandidates.js';
import {
  generateCuteFamilyNickname,
  generateFamilyId,
  generateParentKey,
  isValidFamilyId,
  isValidParentKey,
  sanitizeFamilyName,
  sha256Hex,
  timingSafeEqualHex,
} from '../domain/familySpace.js';
import { sanitizeUiPreferences } from '../domain/uiPreferences.js';
import { getDefaultLearningTrackForUiLang } from '../domain/learningTracks.js';
import { createInitialAppState } from '../domain/sessionEngine.js';
import { toLocalDateKey } from '../domain/streakCalendar.js';

export class FileStateStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.selectionFile = path.join(dataDir, 'design-selection.json');
    this.uiPrefsFile = path.join(dataDir, 'ui-preferences.json');
    this.sharedSyncFile = path.join(dataDir, 'shared-sync.json');
    this.familiesDir = path.join(dataDir, 'families');
    fs.mkdirSync(dataDir, { recursive: true });
    this.designSelection = this._loadDesignSelection();
    this.uiPreferences = this._loadUiPreferences();
    this.sharedSync = this._loadSharedSync();
  }

  _loadDesignSelection() {
    try {
      if (fs.existsSync(this.selectionFile)) {
        const val = JSON.parse(fs.readFileSync(this.selectionFile, 'utf8'));
        if (val && typeof val === 'object' && !Array.isArray(val) && isFinalistSlug(val.candidateSlug)) {
          return {
            candidateSlug: val.candidateSlug,
            notes: typeof val.notes === 'string' ? val.notes.slice(0, 1000) : '',
            selectedAt: typeof val.selectedAt === 'string' ? val.selectedAt : null,
          };
        }
      }
    } catch {
      // Ignore corrupt or unreadable file
    }
    return null;
  }

  _loadUiPreferences() {
    try {
      if (fs.existsSync(this.uiPrefsFile)) {
        const val = JSON.parse(fs.readFileSync(this.uiPrefsFile, 'utf8'));
        return sanitizeUiPreferences(val);
      }
    } catch {
      // Ignore corrupt or unreadable file
    }
    return sanitizeUiPreferences(null);
  }

  _loadSharedSync() {
    try {
      if (fs.existsSync(this.sharedSyncFile)) {
        const val = JSON.parse(fs.readFileSync(this.sharedSyncFile, 'utf8'));
        if (val && typeof val === 'object' && !Array.isArray(val) && val.state && typeof val.state === 'object') {
          return {
            revision: Number.isInteger(val.revision) && val.revision >= 0 ? val.revision : 1,
            updatedAt: typeof val.updatedAt === 'string' ? val.updatedAt : null,
            state: val.state,
          };
        }
      }
    } catch {
      // Ignore corrupt or unreadable file
    }
    return null;
  }

  _saveJson(filePath, data) {
    const tmp = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, filePath);
  }

  getDesignSelection() {
    return this.designSelection;
  }

  saveDesignSelection({ candidateSlug, notes = '', nowIso = new Date().toISOString() }) {
    const record = {
      candidateSlug,
      notes: typeof notes === 'string' ? notes.slice(0, 1000) : '',
      selectedAt: typeof nowIso === 'string' ? nowIso : new Date().toISOString(),
    };
    this.designSelection = record;
    this._saveJson(this.selectionFile, record);
    return record;
  }

  getUiPreferences() {
    return this.uiPreferences;
  }

  saveUiPreferences(partial = {}, { nowIso = new Date().toISOString() } = {}) {
    const merged = sanitizeUiPreferences({
      ...this.uiPreferences,
      ...(partial && typeof partial === 'object' && !Array.isArray(partial) ? partial : {}),
      updatedAt: typeof nowIso === 'string' ? nowIso : new Date().toISOString(),
    });
    this.uiPreferences = merged;
    this._saveJson(this.uiPrefsFile, merged);
    return merged;
  }

  getSharedSync() {
    return this.sharedSync;
  }

  saveSharedSync(state, { nowIso = new Date().toISOString(), baseRevision = null } = {}) {
    const currentRevision = this.sharedSync?.revision || 0;
    if (
      baseRevision !== null &&
      Number.isInteger(baseRevision) &&
      baseRevision >= 0 &&
      baseRevision !== currentRevision
    ) {
      return {
        conflict: true,
        revision: currentRevision,
        updatedAt: this.sharedSync?.updatedAt || null,
        state: this.sharedSync?.state || null,
      };
    }
    const nextRevision = currentRevision + 1;
    const record = {
      revision: nextRevision,
      updatedAt: typeof nowIso === 'string' ? nowIso : new Date().toISOString(),
      state,
    };
    this.sharedSync = record;
    this._saveJson(this.sharedSyncFile, record);
    return { conflict: false, ...record };
  }

  _familyFilePath(familyId) {
    if (!isValidFamilyId(familyId)) return null;
    const resolved = path.resolve(this.familiesDir, `${familyId}.json`);
    if (!resolved.startsWith(`${path.resolve(this.familiesDir)}${path.sep}`)) return null;
    return resolved;
  }

  _loadFamilyRecord(familyId) {
    const filePath = this._familyFilePath(familyId);
    if (!filePath || !fs.existsSync(filePath)) return null;
    try {
      const val = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (!val || typeof val !== 'object' || Array.isArray(val) || val.familyId !== familyId) {
        return null;
      }
      return {
        familyId,
        familyName: sanitizeFamilyName(val.familyName || ''),
        parentKeyHash: typeof val.parentKeyHash === 'string' ? val.parentKeyHash : '',
        createdAt: typeof val.createdAt === 'string' ? val.createdAt : null,
        uiPreferences: sanitizeUiPreferences(val.uiPreferences),
        kidCoinBudget:
          val.kidCoinBudget &&
          typeof val.kidCoinBudget === 'object' &&
          typeof val.kidCoinBudget.utcDate === 'string' &&
          Number.isInteger(val.kidCoinBudget.coinsUsed) &&
          val.kidCoinBudget.coinsUsed >= 0
            ? { utcDate: val.kidCoinBudget.utcDate, coinsUsed: val.kidCoinBudget.coinsUsed }
            : null,
        sharedSync:
          val.sharedSync &&
          typeof val.sharedSync === 'object' &&
          !Array.isArray(val.sharedSync) &&
          val.sharedSync.state &&
          typeof val.sharedSync.state === 'object'
            ? {
                revision:
                  Number.isInteger(val.sharedSync.revision) && val.sharedSync.revision >= 0
                    ? val.sharedSync.revision
                    : 1,
                updatedAt: typeof val.sharedSync.updatedAt === 'string' ? val.sharedSync.updatedAt : null,
                state: val.sharedSync.state,
              }
            : null,
      };
    } catch {
      return null;
    }
  }

  _saveFamilyRecord(record) {
    fs.mkdirSync(this.familiesDir, { recursive: true });
    const filePath = this._familyFilePath(record.familyId);
    if (!filePath) throw new Error('Invalid familyId');
    this._saveJson(filePath, record);
    return record;
  }

  async createFamily({ nowIso = new Date().toISOString(), uiLang = 'ja' } = {}) {
    let familyId = null;
    for (let i = 0; i < 6; i += 1) {
      const candidate = generateFamilyId();
      const candidatePath = this._familyFilePath(candidate);
      if (candidatePath && !fs.existsSync(candidatePath)) {
        familyId = candidate;
        break;
      }
    }
    if (!familyId) {
      throw new Error('Failed to allocate unique familyId');
    }
    const parentKey = generateParentKey();
    const parentKeyHash = await sha256Hex(parentKey);
    const createdAt = typeof nowIso === 'string' ? nowIso : new Date().toISOString();
    // Always auto-generate an anonymous cute hiragana nickname (zero PII persisted)
    const cleanName = generateCuteFamilyNickname();
    const defaultTrack = getDefaultLearningTrackForUiLang(uiLang);
    const initialSharedSync =
      defaultTrack.learningTrack === 'jlpt'
        ? {
            revision: 1,
            updatedAt: createdAt,
            state: createInitialAppState({
              learningTrack: defaultTrack.learningTrack,
              trackLevel: defaultTrack.trackLevel,
              todayDateKey: toLocalDateKey(createdAt),
            }),
          }
        : null;
    const record = {
      familyId,
      familyName: cleanName,
      parentKeyHash,
      createdAt,
      uiPreferences: sanitizeUiPreferences(null),
      sharedSync: initialSharedSync,
    };
    this._saveFamilyRecord(record);
    return {
      familyId,
      familyName: cleanName,
      parentKey,
      createdAt,
    };
  }

  getFamilyMeta(familyId) {
    const rec = this._loadFamilyRecord(familyId);
    if (!rec) return null;
    return {
      familyId: rec.familyId,
      familyName: rec.familyName,
      createdAt: rec.createdAt,
    };
  }

  async verifyFamilyParentKey(familyId, candidateKey) {
    const rec = this._loadFamilyRecord(familyId);
    if (!rec) return { exists: false, verified: false };
    if (!isValidParentKey(candidateKey) || !rec.parentKeyHash) {
      return { exists: true, verified: false };
    }
    const hash = await sha256Hex(candidateKey);
    return { exists: true, verified: timingSafeEqualHex(hash, rec.parentKeyHash) };
  }

  getFamilyUiPreferences(familyId) {
    const rec = this._loadFamilyRecord(familyId);
    if (!rec) return null;
    return rec.uiPreferences;
  }

  saveFamilyUiPreferences(familyId, partial = {}, { nowIso = new Date().toISOString() } = {}) {
    const rec = this._loadFamilyRecord(familyId);
    if (!rec) return null;
    const merged = sanitizeUiPreferences({
      ...rec.uiPreferences,
      ...(partial && typeof partial === 'object' && !Array.isArray(partial) ? partial : {}),
      updatedAt: typeof nowIso === 'string' ? nowIso : new Date().toISOString(),
    });
    rec.uiPreferences = merged;
    this._saveFamilyRecord(rec);
    return merged;
  }

  getFamilySharedSync(familyId) {
    const rec = this._loadFamilyRecord(familyId);
    if (!rec) return { exists: false, sync: null };
    return { exists: true, sync: rec.sharedSync };
  }

  getFamilyKidCoinBudgetUsed(familyId, utcDate) {
    const rec = this._loadFamilyRecord(familyId);
    if (!rec || !rec.kidCoinBudget || rec.kidCoinBudget.utcDate !== utcDate) return 0;
    return rec.kidCoinBudget.coinsUsed;
  }

  saveFamilySharedSync(
    familyId,
    state,
    { nowIso = new Date().toISOString(), baseRevision = null, kidCoinGain = 0 } = {}
  ) {
    const rec = this._loadFamilyRecord(familyId);
    if (!rec) return { exists: false, conflict: false };
    const currentRevision = rec.sharedSync?.revision || 0;
    if (
      baseRevision !== null &&
      Number.isInteger(baseRevision) &&
      baseRevision >= 0 &&
      baseRevision !== currentRevision
    ) {
      return {
        exists: true,
        conflict: true,
        revision: currentRevision,
        updatedAt: rec.sharedSync?.updatedAt || null,
        state: rec.sharedSync?.state || null,
      };
    }
    const stamp = typeof nowIso === 'string' ? nowIso : new Date().toISOString();
    if (Number.isInteger(kidCoinGain) && kidCoinGain > 0) {
      const utcDate = stamp.slice(0, 10);
      const prevUsed = rec.kidCoinBudget?.utcDate === utcDate ? rec.kidCoinBudget.coinsUsed : 0;
      rec.kidCoinBudget = { utcDate, coinsUsed: prevUsed + kidCoinGain };
    }
    const nextRevision = currentRevision + 1;
    const syncRecord = {
      revision: nextRevision,
      updatedAt: stamp,
      state,
    };
    rec.sharedSync = syncRecord;
    this._saveFamilyRecord(rec);
    return { exists: true, conflict: false, ...syncRecord };
  }
}
