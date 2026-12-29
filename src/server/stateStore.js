/**
 * Single-responsibility persistence adapter for Design Studio selection (`design-selection.json`).
 *
 * Learner progress is persisted strictly in-browser (`localStorage`); the server
 * never creates or mutates `learner-state.json`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isFinalistSlug } from '../data/designCandidates.js';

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
}
