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
import { sanitizeUiPreferences } from '../domain/uiPreferences.js';

export class FileStateStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.selectionFile = path.join(dataDir, 'design-selection.json');
    this.uiPrefsFile = path.join(dataDir, 'ui-preferences.json');
    this.sharedSyncFile = path.join(dataDir, 'shared-sync.json');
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
}
