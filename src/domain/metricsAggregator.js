/**
 * Single-responsibility isomorphic domain module: Pre-Aggregated Metrics Rollup & K-Anonymity Reporter.
 *
 * Shared cleanly between Cloudflare Workers `MetricsAggregateDO` (SQLite) and local Node
 * `FileMetricsStore` (`data/metrics-aggregate.json`). Never stores raw event rows or user IDs.
 */

import { K_ANONYMITY_THRESHOLD, validateTelemetryEvent } from './analyticsSchema.js';
import { isValidDateKey, shiftDateKey, toLocalDateKey } from './streakCalendar.js';

export const METRICS_RETENTION_DAYS = 400;

export function createEmptyMetricsTables() {
  return {
    dailyCounters: {}, // `${dayKey}\t${metricKey}\t${dimKey}` -> count
    dailyItemDifficulty: {}, // `${dayKey}\t${itemId}\t${mode}` -> { dayKey, itemId, mode, track, level, clean, retry, hint, give_up, skip, total }
    dailyWritingMisses: {}, // `${dayKey}\t${char}\t${reason}\t${deltaBucket}\t${inputType}` -> count
    cohortMilestones: {}, // `${cohortWeek}\t${milestone}\t${track}\t${uiLang}` -> count
  };
}

/**
 * Translates a validated event into pre-aggregated table increments (zero raw rows stored).
 */
export function decomposeEventToIncrements(event, dayKey) {
  const safeDay = isValidDateKey(dayKey) ? dayKey : toLocalDateKey();
  switch (event.event) {
    case 'funnel_step':
      return {
        counters: [
          {
            dayKey: safeDay,
            metricKey: `funnel_step:${event.step}`,
            dimKey: `${event.uiLang}|${event.deviceClass}`,
            delta: 1,
          },
        ],
      };
    case 'card_resolved':
      return {
        itemDifficulty: [
          {
            dayKey: safeDay,
            itemId: event.itemId,
            mode: event.mode,
            track: event.track,
            level: event.level,
            outcome: event.outcome,
          },
        ],
        counters: [
          {
            dayKey: safeDay,
            metricKey: `card_outcome:${event.mode}`,
            dimKey: `${event.outcome}|${event.hintKind}|${event.durationBucket}`,
            delta: 1,
          },
        ],
      };
    case 'writing_miss':
      return {
        writingMisses: [
          {
            dayKey: safeDay,
            char: event.char,
            reason: event.reason,
            deltaBucket: event.deltaBucket,
            inputType: event.inputType,
            delta: 1,
          },
        ],
      };
    case 'session_end':
      return {
        counters: [
          {
            dayKey: safeDay,
            metricKey: `session_end:${event.status}`,
            dimKey: `${event.source}|slot${event.dailySlot}|${event.cardsDoneBucket}|${event.cleanRateBucket}|${event.completionTier}`,
            delta: 1,
          },
        ],
      };
    case 'engagement_action':
      return {
        counters: [
          {
            dayKey: safeDay,
            metricKey: `engagement_action:${event.feature}`,
            dimKey: event.variant,
            delta: 1,
          },
        ],
      };
    case 'cohort_milestone':
      return {
        cohortMilestones: [
          {
            cohortWeek: event.cohortWeek,
            milestone: event.milestone,
            track: event.track,
            uiLang: event.uiLang,
            delta: 1,
          },
        ],
      };
    case 'daily_health':
      return {
        counters: [
          {
            dayKey: safeDay,
            metricKey: 'daily_health:sessions',
            dimKey: event.sessionsBucket,
            delta: 1,
          },
          {
            dayKey: safeDay,
            metricKey: 'daily_health:streak',
            dimKey: event.streakBucket,
            delta: 1,
          },
          {
            dayKey: safeDay,
            metricKey: 'daily_health:bank',
            dimKey: event.bankSizeBucket,
            delta: 1,
          },
          {
            dayKey: safeDay,
            metricKey: 'daily_health:parent_active_7d',
            dimKey: `${event.parentActive7d}|${event.track}`,
            delta: 1,
          },
        ],
      };
    case 'client_health':
      return {
        counters: [
          {
            dayKey: safeDay,
            metricKey: `client_health:${event.code}`,
            dimKey: 'all',
            delta: 1,
          },
        ],
      };
    default:
      return {};
  }
}

/**
 * Applies a validated batch directly to an in-memory rollup structure (used by `FileMetricsStore` & tests).
 */
export function applyEventsToMemoryTables(tables, events, dayKey = toLocalDateKey()) {
  if (!Array.isArray(events)) return 0;
  let applied = 0;
  for (const raw of events) {
    const checked = validateTelemetryEvent(raw);
    if (!checked.ok) continue;
    const inc = decomposeEventToIncrements(checked.event, dayKey);
    if (inc.counters) {
      for (const c of inc.counters) {
        const k = `${c.dayKey}\t${c.metricKey}\t${c.dimKey}`;
        tables.dailyCounters[k] = (Number(tables.dailyCounters[k]) || 0) + c.delta;
      }
    }
    if (inc.itemDifficulty) {
      for (const it of inc.itemDifficulty) {
        const k = `${it.dayKey}\t${it.itemId}\t${it.mode}`;
        const prev = tables.dailyItemDifficulty[k] || {
          dayKey: it.dayKey,
          itemId: it.itemId,
          mode: it.mode,
          track: it.track,
          level: it.level,
          clean: 0,
          retry: 0,
          hint: 0,
          give_up: 0,
          skip: 0,
          total: 0,
        };
        if (Object.hasOwn(prev, it.outcome)) {
          prev[it.outcome] += 1;
        }
        prev.total += 1;
        tables.dailyItemDifficulty[k] = prev;
      }
    }
    if (inc.writingMisses) {
      for (const wm of inc.writingMisses) {
        const k = `${wm.dayKey}\t${wm.char}\t${wm.reason}\t${wm.deltaBucket}\t${wm.inputType}`;
        tables.dailyWritingMisses[k] = (Number(tables.dailyWritingMisses[k]) || 0) + wm.delta;
      }
    }
    if (inc.cohortMilestones) {
      for (const cm of inc.cohortMilestones) {
        const k = `${cm.cohortWeek}\t${cm.milestone}\t${cm.track}\t${cm.uiLang}`;
        tables.cohortMilestones[k] = (Number(tables.cohortMilestones[k]) || 0) + cm.delta;
      }
    }
    applied += 1;
  }
  return applied;
}

export function applyKAnonymityCell(rawCount, k = K_ANONYMITY_THRESHOLD) {
  const n = Math.max(0, Math.floor(Number(rawCount) || 0));
  if (n > 0 && n < k) {
    return { count: null, suppressed: true };
  }
  return { count: n, suppressed: false };
}

/**
 * Builds the privacy-safe `/api/admin/metrics` JSON report from normalized rows with `k >= 5`
 * display suppression applied to every breakdown cell and cohort cell.
 */
export function buildMetricsReport(
  { counterRows = [], itemRows = [], writingMissRows = [], cohortRows = [] } = {},
  { days = 30, k = K_ANONYMITY_THRESHOLD, todayDateKey = toLocalDateKey() } = {}
) {
  const safeDays = Math.max(1, Math.min(365, Math.floor(Number(days) || 30)));
  const safeToday = isValidDateKey(todayDateKey) ? todayDateKey : toLocalDateKey();
  const sinceDateKey = shiftDateKey(safeToday, -(safeDays - 1));

  const funnelTotals = {};
  const sessionTotals = { completed: 0, abandoned: 0, bySource: {}, byDailySlot: {} };
  const engagementTotals = {};
  const dailyHealth = { sessions: {}, streak: {}, bank: {}, parentActive7d: { '0': 0, '1': 0 }, activeFamiliesDays: 0 };
  const clientHealthTotals = {};

  for (const row of counterRows) {
    const dayKey = row.dayKey || row.day_key;
    if (!isValidDateKey(dayKey) || dayKey < sinceDateKey || dayKey > safeToday) continue;
    const metricKey = row.metricKey || row.metric_key || '';
    const dimKey = row.dimKey || row.dim_key || 'all';
    const count = Math.max(0, Number(row.count) || 0);

    if (metricKey.startsWith('funnel_step:')) {
      const step = metricKey.slice('funnel_step:'.length);
      funnelTotals[step] = (funnelTotals[step] || 0) + count;
    } else if (metricKey.startsWith('session_end:')) {
      const status = metricKey.slice('session_end:'.length);
      if (status === 'completed' || status === 'abandoned') {
        sessionTotals[status] += count;
      }
      const [source = 'curriculum', slot = 'slot1'] = dimKey.split('|');
      sessionTotals.bySource[source] = (sessionTotals.bySource[source] || 0) + count;
      sessionTotals.byDailySlot[slot] = (sessionTotals.byDailySlot[slot] || 0) + count;
    } else if (metricKey.startsWith('engagement_action:')) {
      const feature = metricKey.slice('engagement_action:'.length);
      engagementTotals[feature] = (engagementTotals[feature] || 0) + count;
    } else if (metricKey === 'daily_health:sessions') {
      dailyHealth.sessions[dimKey] = (dailyHealth.sessions[dimKey] || 0) + count;
      dailyHealth.activeFamiliesDays += count;
    } else if (metricKey === 'daily_health:streak') {
      dailyHealth.streak[dimKey] = (dailyHealth.streak[dimKey] || 0) + count;
    } else if (metricKey === 'daily_health:bank') {
      dailyHealth.bank[dimKey] = (dailyHealth.bank[dimKey] || 0) + count;
    } else if (metricKey === 'daily_health:parent_active_7d') {
      const [flag = '0'] = dimKey.split('|');
      if (flag === '1' || flag === '0') {
        dailyHealth.parentActive7d[flag] += count;
      }
    } else if (metricKey.startsWith('client_health:')) {
      const code = metricKey.slice('client_health:'.length);
      clientHealthTotals[code] = (clientHealthTotals[code] || 0) + count;
    }
  }

  // Aggregate per-item difficulty across window
  const itemAggMap = new Map();
  for (const row of itemRows) {
    const dayKey = row.dayKey || row.day_key;
    if (!isValidDateKey(dayKey) || dayKey < sinceDateKey || dayKey > safeToday) continue;
    const itemId = row.itemId || row.item_id;
    const mode = row.mode;
    const mapKey = `${itemId}\t${mode}`;
    const prev = itemAggMap.get(mapKey) || {
      itemId,
      mode,
      track: row.track || 'mext-elem',
      level: row.level || '1',
      clean: 0,
      retry: 0,
      hint: 0,
      giveUp: 0,
      skip: 0,
      total: 0,
    };
    prev.clean += Number(row.clean_cnt ?? row.clean ?? 0);
    prev.retry += Number(row.retry_cnt ?? row.retry ?? 0);
    prev.hint += Number(row.hint_cnt ?? row.hint ?? 0);
    prev.giveUp += Number(row.give_up_cnt ?? row.give_up ?? 0);
    prev.skip += Number(row.skip_cnt ?? row.skip ?? 0);
    prev.total += Number(row.total_cnt ?? row.total ?? 0);
    itemAggMap.set(mapKey, prev);
  }

  const hardestItems = Array.from(itemAggMap.values())
    .map((it) => {
      const friction = it.retry + it.hint + it.giveUp + it.skip;
      const cell = applyKAnonymityCell(it.total, k);
      if (cell.suppressed) {
        return {
          itemId: it.itemId,
          mode: it.mode,
          track: it.track,
          level: it.level,
          total: null,
          suppressed: true,
          frictionRatePct: null,
          cleanRatePct: null,
        };
      }
      return {
        itemId: it.itemId,
        mode: it.mode,
        track: it.track,
        level: it.level,
        total: it.total,
        suppressed: false,
        clean: it.clean,
        retry: it.retry,
        hint: it.hint,
        giveUp: it.giveUp,
        skip: it.skip,
        frictionRatePct: it.total > 0 ? Math.round((friction / it.total) * 100) : 0,
        cleanRatePct: it.total > 0 ? Math.round((it.clean / it.total) * 100) : 0,
      };
    })
    .filter((it) => !it.suppressed)
    .sort((a, b) => (b.frictionRatePct - a.frictionRatePct) || (b.total - a.total))
    .slice(0, 25);

  const suppressedItemCount = Array.from(itemAggMap.values()).filter((it) => it.total > 0 && it.total < k).length;

  // Aggregate writing misses by kanji char + reason
  const missMap = new Map();
  for (const row of writingMissRows) {
    const dayKey = row.dayKey || row.day_key;
    if (!isValidDateKey(dayKey) || dayKey < sinceDateKey || dayKey > safeToday) continue;
    const ch = row.char;
    const reason = row.reason;
    const mapKey = `${ch}\t${reason}`;
    const prev = missMap.get(mapKey) || { char: ch, reason, count: 0 };
    prev.count += Number(row.count) || 0;
    missMap.set(mapKey, prev);
  }
  const writingMisses = Array.from(missMap.values())
    .filter((m) => m.count >= k)
    .sort((a, b) => b.count - a.count)
    .slice(0, 25)
    .map((m) => ({ char: m.char, reason: m.reason, count: m.count, suppressed: false }));
  const suppressedWritingMissCount = Array.from(missMap.values()).filter((m) => m.count > 0 && m.count < k).length;

  // Cohort milestones grouped by cohortWeek (k-anonymity suppressed per milestone cell)
  const cohortMap = new Map();
  for (const row of cohortRows) {
    const week = row.cohortWeek || row.cohort_week;
    const milestone = row.milestone;
    if (!week || !milestone) continue;
    const entry = cohortMap.get(week) || { cohortWeek: week, d0: 0, d1: 0, d3: 0, d7: 0, d14: 0, d30: 0 };
    if (Object.hasOwn(entry, milestone)) {
      entry[milestone] += Number(row.count) || 0;
    }
    cohortMap.set(week, entry);
  }

  const cohorts = Array.from(cohortMap.values())
    .sort((a, b) => (a.cohortWeek < b.cohortWeek ? 1 : a.cohortWeek > b.cohortWeek ? -1 : 0))
    .slice(0, 16)
    .map((row) => {
      const cells = {};
      for (const ms of ['d0', 'd1', 'd3', 'd7', 'd14', 'd30']) {
        cells[ms] = applyKAnonymityCell(row[ms], k);
      }
      return {
        cohortWeek: row.cohortWeek,
        milestones: cells,
      };
    });

  const maskRecord = (obj) => {
    const out = {};
    for (const [key, val] of Object.entries(obj)) {
      out[key] = applyKAnonymityCell(val, k);
    }
    return out;
  };

  return {
    windowDays: safeDays,
    sinceDateKey,
    todayDateKey: safeToday,
    kAnonymityThreshold: k,
    privacyGuarantee: 'aggregate_only_zero_pii_zero_ids',
    funnel: maskRecord(funnelTotals),
    sessions: {
      completed: applyKAnonymityCell(sessionTotals.completed, k),
      abandoned: applyKAnonymityCell(sessionTotals.abandoned, k),
      bySource: maskRecord(sessionTotals.bySource),
      byDailySlot: maskRecord(sessionTotals.byDailySlot),
    },
    engagement: maskRecord(engagementTotals),
    dailyHealth: {
      activeFamilyDays: applyKAnonymityCell(dailyHealth.activeFamiliesDays, k),
      sessions: maskRecord(dailyHealth.sessions),
      streak: maskRecord(dailyHealth.streak),
      bank: maskRecord(dailyHealth.bank),
      parentActive7d: maskRecord(dailyHealth.parentActive7d),
    },
    clientHealth: maskRecord(clientHealthTotals),
    hardestItems,
    suppressedItemCount,
    writingMisses,
    suppressedWritingMissCount,
    cohorts,
  };
}
