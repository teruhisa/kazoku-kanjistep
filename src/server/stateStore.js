/**
 * Single-responsibility persistence adapter for Design Studio selection (`design-selection.json`).
 *
 * Learner progress is persisted strictly in-browser (`localStorage`); the server
 * never creates or mutates `learner-state.json`.
 */

import fs from 'node:fs';
import path from 'node:path';

export class FileStateStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.selectionFile = path.join(dataDir, 'design-selection.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.designSelection = this._loadDesignSelection();
  }

  _loadDesignSelection() {
    try {
      if (fs.existsSync(this.selectionFile)) {
        return JSON.parse(fs.readFileSync(this.selectionFile, 'utf8'));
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
      notes: String(notes || '').slice(0, 1000),
      selectedAt: nowIso,
    };
    this.designSelection = record;
    this._saveJson(this.selectionFile, record);
    return record;
  }
}
