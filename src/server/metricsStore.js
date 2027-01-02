/**
 * Single-responsibility local persistence adapter: Pre-Aggregated Metrics Store (`FileMetricsStore`).
 *
 * Mirrors Cloudflare Workers `MetricsAggregateDO` for local dev and zero-dependency contract tests.
 * Stores ONLY pre-aggregated daily counters, item difficulty counts, writing miss counts,
 * and cohort milestone counts — never raw event rows, IP addresses, or family identifiers.
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  METRICS_RETENTION_DAYS,
  applyEventsToMemoryTables,
  buildMetricsReport,
  createEmptyMetricsTables,
} from '../domain/metricsAggregator.js';
import { shiftDateKey, toLocalDateKey } from '../domain/streakCalendar.js';

export class FileMetricsStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'metrics-aggregate.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.tables = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return {
            dailyCounters:
              parsed.dailyCounters && typeof parsed.dailyCounters === 'object' ? parsed.dailyCounters : {},
            dailyItemDifficulty:
              parsed.dailyItemDifficulty && typeof parsed.dailyItemDifficulty === 'object'
                ? parsed.dailyItemDifficulty
                : {},
            dailyWritingMisses:
              parsed.dailyWritingMisses && typeof parsed.dailyWritingMisses === 'object'
                ? parsed.dailyWritingMisses
                : {},
            cohortMilestones:
              parsed.cohortMilestones && typeof parsed.cohortMilestones === 'object'
                ? parsed.cohortMilestones
                : {},
          };
        }
      }
    } catch {
      // Fall back to clean empty tables
    }
    return createEmptyMetricsTables();
  }

  _prune(todayDateKey) {
    const cutoff = shiftDateKey(todayDateKey, -METRICS_RETENTION_DAYS);
    for (const k of Object.keys(this.tables.dailyCounters)) {
      if (k.slice(0, 10) < cutoff) delete this.tables.dailyCounters[k];
    }
    for (const k of Object.keys(this.tables.dailyItemDifficulty)) {
      if (k.slice(0, 10) < cutoff) delete this.tables.dailyItemDifficulty[k];
    }
    for (const k of Object.keys(this.tables.dailyWritingMisses)) {
      if (k.slice(0, 10) < cutoff) delete this.tables.dailyWritingMisses[k];
    }
  }

  _save() {
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.tables, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  ingestEvents(events, { dayKey = toLocalDateKey() } = {}) {
    const applied = applyEventsToMemoryTables(this.tables, events, dayKey);
    if (applied > 0) {
      this._prune(dayKey);
      this._save();
    }
    return { applied };
  }

  getReport({ days = 30, k = 5, todayDateKey = toLocalDateKey() } = {}) {
    const counterRows = Object.entries(this.tables.dailyCounters).map(([compound, count]) => {
      const [dayKey, metricKey, dimKey] = compound.split('\t');
      return { dayKey, metricKey, dimKey, count };
    });
    const itemRows = Object.values(this.tables.dailyItemDifficulty);
    const writingMissRows = Object.entries(this.tables.dailyWritingMisses).map(([compound, count]) => {
      const [dayKey, char, reason, deltaBucket, inputType] = compound.split('\t');
      return { dayKey, char, reason, deltaBucket, inputType, count };
    });
    const cohortRows = Object.entries(this.tables.cohortMilestones).map(([compound, count]) => {
      const [cohortWeek, milestone, track, uiLang] = compound.split('\t');
      return { cohortWeek, milestone, track, uiLang, count };
    });

    return buildMetricsReport(
      { counterRows, itemRows, writingMissRows, cohortRows },
      { days, k, todayDateKey }
    );
  }
}
