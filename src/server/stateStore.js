/**
 * Single-responsibility persistence adapter for learner progress & design selection.
 * Uses atomic JSON file writes inside a configurable `dataDir` (isolated per test or production).
 */

import fs from 'node:fs';
import path from 'node:path';
import { createInitialAppState } from '../domain/sessionEngine.js';

export class FileStateStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.stateFile = path.join(dataDir, 'learner-state.json');
    this.selectionFile = path.join(dataDir, 'design-selection.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.state = this._loadState();
    this.designSelection = this._loadDesignSelection();
  }

  _loadState() {
    try {
      if (fs.existsSync(this.stateFile)) {
        const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        if (raw && raw.session && Array.isArray(raw.session.queueItemIds)) {
          return raw;
        }
      }
    } catch {
      // Fall back to fresh initial state if file is unreadable
    }
    const fresh = createInitialAppState();
    this._saveJson(this.stateFile, fresh);
    return fresh;
  }

  _loadDesignSelection() {
    try {
      if (fs.existsSync(this.selectionFile)) {
        return JSON.parse(fs.readFileSync(this.selectionFile, 'utf8'));
      }
    } catch {
      // ignore
    }
    return null;
  }

  _saveJson(filePath, data) {
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, filePath);
  }

  getState() {
    return this.state;
  }

  setState(nextState) {
    this.state = nextState;
    this._saveJson(this.stateFile, this.state);
    return this.state;
  }

  getDesignSelection() {
    return this.designSelection;
  }

  saveDesignSelection({ candidateSlug, notes = '', nowIso = new Date().toISOString() }) {
    const record = {
      candidateSlug,
      notes: String(notes || '').slice(0, 1000),
      selectedAt: nowIso,
    };
    this.designSelection = record;
    this._saveJson(this.selectionFile, record);
    return record;
  }
}
