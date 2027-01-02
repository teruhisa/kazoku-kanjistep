import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FORBIDDEN_TELEMETRY_KEYS,
  K_ANONYMITY_THRESHOLD,
  MAX_TELEMETRY_BATCH_SIZE,
  bucketBankSize,
  bucketCardsDone,
  bucketCleanRate,
  bucketDurationMs,
  bucketSessionsCount,
  bucketStreakDays,
  bucketStrokeDelta,
  computeCohortMilestonesToEmit,
  computeDailyHealthEvent,
  diffIsoDateDays,
  toAnalyticsEngineDataPoint,
  toIsoWeekKey,
  validateTelemetryBatch,
  validateTelemetryEvent,
  writeToAnalyticsEngine,
} from '../../src/domain/analyticsSchema.js';
import {
  applyEventsToMemoryTables,
  buildMetricsReport,
  createEmptyMetricsTables,
} from '../../src/domain/metricsAggregator.js';
import { sanitizeUiPreferences } from '../../src/domain/uiPreferences.js';
import { getAllCurriculumItems } from '../../src/domain/curriculum.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { createTelemetryClient, detectDeviceClass } from '../../public/js/telemetryClient.js';
import { createAppServer } from '../../src/server/createAppServer.js';

const SAMPLE_ITEM_ID = getAllCurriculumItems()[0].id;

test('analyticsSchema: accepts valid events across all 8 categories and rejects PII / free-text / unknown keys', () => {
  const validEvents = [
    { event: 'funnel_step', step: 'landing_view', uiLang: 'ja', deviceClass: 'ipad_pencil' },
    {
      event: 'card_resolved',
      itemId: SAMPLE_ITEM_ID,
      mode: 'writing',
      track: 'mext-elem',
      level: '1',
      outcome: 'clean',
      hintKind: 'none',
      inputType: 'pencil',
      durationBucket: '3-8s',
    },
    { event: 'writing_miss', char: '一', reason: 'stroke_count', deltaBucket: '+1', inputType: 'pencil' },
    {
      event: 'session_end',
      source: 'curriculum',
      status: 'completed',
      dailySlot: 2,
      cardsDoneBucket: '12+',
      cleanRateBucket: '75-99',
      completionTier: 'hanamaru',
      track: 'mext-elem',
      level: '1',
    },
    { event: 'engagement_action', feature: 'mascot_pet', variant: 'corgi' },
    { event: 'cohort_milestone', cohortWeek: '2027-W01', milestone: 'd7', track: 'mext-elem', uiLang: 'ja' },
    {
      event: 'daily_health',
      sessionsBucket: '2',
      streakBucket: '3-6',
      bankSizeBucket: '1-5',
      parentActive7d: 1,
      track: 'mext-elem',
    },
    { event: 'client_health', code: 'audio_mp3_fallback_tts' },
  ];

  for (const ev of validEvents) {
    const res = validateTelemetryEvent(ev);
    assert.equal(res.ok, true, `Expected valid event ${ev.event}: ${res.reason}`);
    assert.deepEqual(Object.keys(res.event).sort(), Object.keys(ev).sort());
  }

  // Every forbidden key must cause structural rejection
  for (const badKey of FORBIDDEN_TELEMETRY_KEYS) {
    const res = validateTelemetryEvent({
      event: 'funnel_step',
      step: 'landing_view',
      [badKey]: 'secret-value',
    });
    assert.equal(res.ok, false, `Expected rejection for forbidden key ${badKey}`);
  }

  // Unknown key, URL, email, non-catalog itemId, invalid kanji, internal client events
  assert.equal(validateTelemetryEvent({ event: 'funnel_step', step: 'landing_view', extra: 'x' }).ok, false);
  assert.equal(validateTelemetryEvent({ event: 'funnel_step', step: 'https://evil.example' }).ok, false);
  assert.equal(validateTelemetryEvent({ event: 'funnel_step', step: 'parent@example.com' }).ok, false);
  assert.equal(
    validateTelemetryEvent({ event: 'card_resolved', itemId: 'free-text-reward', mode: 'reading', track: 'mext-elem', level: '1', outcome: 'clean' }).ok,
    false
  );
  assert.equal(
    validateTelemetryEvent({ event: 'writing_miss', char: 'hello', reason: 'shape' }).ok,
    false
  );

  // Batch rejects internal-only server events from client payloads and enforces max size
  const internalCheck = validateTelemetryBatch({
    events: [{ event: 'cohort_milestone', cohortWeek: '2027-W01', milestone: 'd0', track: 'mext-elem', uiLang: 'ja' }],
  });
  assert.equal(internalCheck.ok, false);
  assert.equal(internalCheck.statusCode, 400);

  const oversized = validateTelemetryBatch({
    events: Array.from({ length: MAX_TELEMETRY_BATCH_SIZE + 1 }, () => ({
      event: 'client_health',
      code: 'qr_scan_fail',
    })),
  });
  assert.equal(oversized.ok, false);
  assert.equal(oversized.statusCode, 400);
});

test('analyticsSchema: coarse bucketers and ISO week helpers behave deterministically', () => {
  assert.equal(bucketDurationMs(500), '<3s');
  assert.equal(bucketDurationMs(5000), '3-8s');
  assert.equal(bucketDurationMs(12000), '8-20s');
  assert.equal(bucketDurationMs(30000), '20s+');

  assert.equal(bucketStrokeDelta(1, 4), '-2+');
  assert.equal(bucketStrokeDelta(3, 4), '-1');
  assert.equal(bucketStrokeDelta(4, 4), '0');
  assert.equal(bucketStrokeDelta(5, 4), '+1');
  assert.equal(bucketStrokeDelta(8, 4), '+2+');

  assert.equal(bucketCardsDone(0), '0');
  assert.equal(bucketCardsDone(2), '1-3');
  assert.equal(bucketCardsDone(6), '4-7');
  assert.equal(bucketCardsDone(10), '8-11');
  assert.equal(bucketCardsDone(12), '12+');

  assert.equal(bucketCleanRate(100), '100');
  assert.equal(bucketCleanRate(80), '75-99');
  assert.equal(bucketCleanRate(55), '50-74');
  assert.equal(bucketCleanRate(30), '25-49');
  assert.equal(bucketCleanRate(10), '0-24');

  assert.equal(bucketSessionsCount(1), '1');
  assert.equal(bucketSessionsCount(9), '4');
  assert.equal(bucketStreakDays(0), '0');
  assert.equal(bucketStreakDays(5), '3-6');
  assert.equal(bucketStreakDays(35), '30+');
  assert.equal(bucketBankSize(0), '0');
  assert.equal(bucketBankSize(12), '6-15');
  assert.equal(bucketBankSize(20), '16+');

  assert.equal(toIsoWeekKey('2027-01-01'), '2026-W53');
  assert.equal(toIsoWeekKey('2027-01-04'), '2027-W01');
  assert.equal(diffIsoDateDays('2027-01-01', '2027-01-08'), 7);
});

test('Zero-ID cohort retention & daily health: idempotent, zero familyId, respects analyticsEnabled opt-out', () => {
  const existingFlags = new Set();
  const studyHistory = {
    '2027-01-04': { itemsAnswered: 12, sessionsCompleted: 1 },
    '2027-01-11': { itemsAnswered: 12, sessionsCompleted: 2 },
  };

  // Day 7 triggers d0, d1, d3, d7 strictly once
  const first = computeCohortMilestonesToEmit({
    createdAtIso: '2027-01-04T09:00:00.000Z',
    studyHistory,
    existingFlags,
    track: 'mext-elem',
    uiLang: 'ja',
    analyticsEnabled: true,
  });
  assert.deepEqual(
    first.events.map((e) => e.milestone),
    ['d0', 'd1', 'd3', 'd7']
  );
  for (const ev of first.events) {
    assert.equal(ev.cohortWeek, '2027-W01');
    assert.equal('familyId' in ev, false);
    assert.equal('userId' in ev, false);
  }
  for (const f of first.newFlags) existingFlags.add(f.key);

  // Repeat call on same history emits zero duplicate events
  const second = computeCohortMilestonesToEmit({
    createdAtIso: '2027-01-04T09:00:00.000Z',
    studyHistory,
    existingFlags,
    track: 'mext-elem',
    uiLang: 'ja',
    analyticsEnabled: true,
  });
  assert.equal(second.events.length, 0);

  // Opt-out suppresses everything
  const optedOut = computeCohortMilestonesToEmit({
    createdAtIso: '2027-01-04T09:00:00.000Z',
    studyHistory: { '2027-02-10': { itemsAnswered: 12, sessionsCompleted: 1 } },
    existingFlags: new Set(),
    analyticsEnabled: false,
  });
  assert.equal(optedOut.events.length, 0);

  // Daily health fires once per date key and computes parentActive7d correctly
  const dh1 = computeDailyHealthEvent({
    dateKey: '2027-01-11',
    sessionsToday: 2,
    itemsToday: 24,
    currentStreak: 4,
    activeBankCount: 3,
    lastParentVisitDate: '2027-01-09',
    track: 'jlpt',
    existingFlags,
    analyticsEnabled: true,
  });
  assert.equal(dh1.event?.parentActive7d, 1);
  assert.equal(dh1.event?.streakBucket, '3-6');
  assert.equal(dh1.event?.bankSizeBucket, '1-5');
  assert.equal(dh1.event?.sessionsBucket, '2');
  existingFlags.add(dh1.newFlag.key);

  const dhDup = computeDailyHealthEvent({
    dateKey: '2027-01-11',
    sessionsToday: 3,
    itemsToday: 36,
    currentStreak: 4,
    activeBankCount: 3,
    lastParentVisitDate: '2027-01-09',
    track: 'jlpt',
    existingFlags,
    analyticsEnabled: true,
  });
  assert.equal(dhDup.event, null);

  const dhOff = computeDailyHealthEvent({
    dateKey: '2027-01-12',
    sessionsToday: 1,
    itemsToday: 12,
    existingFlags: new Set(),
    analyticsEnabled: false,
  });
  assert.equal(dhOff.event, null);
});

test('writeToAnalyticsEngine handles bound, throwing, and unbound env gracefully', () => {
  const sample = [{ event: 'funnel_step', step: 'landing_view', uiLang: 'ja', deviceClass: 'desktop' }];
  const pt = toAnalyticsEngineDataPoint(sample[0], { tabNonce: 'abcd1234efgh5678', dateKey: '2027-01-04' });
  assert.deepEqual(pt.indexes, ['funnel_step']);
  assert.equal(pt.blobs[0], 'funnel_step');
  assert.equal(pt.doubles[0], 1);

  assert.equal(writeToAnalyticsEngine({}, sample), 0);

  const recorded = [];
  const written = writeToAnalyticsEngine(
    { ANALYTICS: { writeDataPoint: (d) => recorded.push(d) } },
    sample,
    { tabNonce: 'abcd1234efgh5678', dateKey: '2027-01-04' }
  );
  assert.equal(written, 1);
  assert.equal(recorded.length, 1);

  const failing = writeToAnalyticsEngine(
    {
      ANALYTICS: {
        writeDataPoint: () => {
          throw new Error('simulated AE failure');
        },
      },
    },
    sample
  );
  assert.equal(failing, 0);
});

test('metricsAggregator applies k>=5 display suppression strictly', () => {
  const tables = createEmptyMetricsTables();
  const events = [];
  // 4 landing_view -> must be suppressed (<5)
  for (let i = 0; i < 4; i += 1) {
    events.push({ event: 'funnel_step', step: 'landing_view', uiLang: 'ja', deviceClass: 'desktop' });
  }
  // 5 kid_open -> visible (exact count 5)
  for (let i = 0; i < 5; i += 1) {
    events.push({ event: 'funnel_step', step: 'kid_open', uiLang: 'ja', deviceClass: 'ipad_pencil' });
  }
  // 3 cohort d0 -> suppressed; 6 writing_miss '一' -> visible
  for (let i = 0; i < 3; i += 1) {
    events.push({ event: 'cohort_milestone', cohortWeek: '2027-W01', milestone: 'd0', track: 'mext-elem', uiLang: 'ja' });
  }
  for (let i = 0; i < 6; i += 1) {
    events.push({ event: 'writing_miss', char: '一', reason: 'stroke_count', deltaBucket: '+1', inputType: 'pencil' });
  }
  applyEventsToMemoryTables(tables, events, '2027-01-04');

  const report = buildMetricsReport(
    {
      counterRows: Object.entries(tables.dailyCounters).map(([k, count]) => {
        const [dayKey, metricKey, dimKey] = k.split('\t');
        return { dayKey, metricKey, dimKey, count };
      }),
      itemRows: Object.values(tables.dailyItemDifficulty),
      writingMissRows: Object.entries(tables.dailyWritingMisses).map(([k, count]) => {
        const [dayKey, char, reason, deltaBucket, inputType] = k.split('\t');
        return { dayKey, char, reason, deltaBucket, inputType, count };
      }),
      cohortRows: Object.entries(tables.cohortMilestones).map(([k, count]) => {
        const [cohortWeek, milestone, track, uiLang] = k.split('\t');
        return { cohortWeek, milestone, track, uiLang, count };
      }),
    },
    { days: 30, k: K_ANONYMITY_THRESHOLD, todayDateKey: '2027-01-04' }
  );

  assert.deepEqual(report.funnel.landing_view, { count: null, suppressed: true });
  assert.deepEqual(report.funnel.kid_open, { count: 5, suppressed: false });
  assert.deepEqual(report.cohorts[0].milestones.d0, { count: null, suppressed: true });
  assert.equal(report.writingMisses[0].char, '一');
  assert.equal(report.writingMisses[0].count, 6);
});

test('telemetryClient buffers in memory, rejects PII, flushes with keepalive, and honors opt-out', async () => {
  const sent = [];
  const client = createTelemetryClient({
    endpoint: '/api/telemetry',
    enabled: true,
    maxBatchSize: 2,
    fetchFn: async (url, init) => {
      sent.push({ url, init });
      return { ok: true, status: 204 };
    },
    doc: null,
    win: null,
  });

  // Rejects PII & server-only events
  assert.equal(client.track({ event: 'funnel_step', step: 'landing_view', familyId: 'abc' }), false);
  assert.equal(client.track({ event: 'cohort_milestone', cohortWeek: '2027-W01', milestone: 'd0', track: 'mext-elem', uiLang: 'ja' }), false);
  assert.equal(client.getQueueLength(), 0);

  // Flushes automatically at batch size 2 with keepalive & omit credentials
  assert.equal(client.track({ event: 'funnel_step', step: 'landing_view', uiLang: 'ja', deviceClass: 'desktop' }), true);
  assert.equal(client.getQueueLength(), 1);
  assert.equal(client.track({ event: 'engagement_action', feature: 'mascot_pet', variant: 'cat' }), true);
  await Promise.resolve();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].init.keepalive, true);
  assert.equal(sent[0].init.credentials, 'omit');

  // Opt-out clears queued events and blocks future events
  client.track({ event: 'engagement_action', feature: 'audio_play', variant: 'mp3' });
  assert.equal(client.getQueueLength(), 1);
  client.setEnabled(false);
  assert.equal(client.getQueueLength(), 0);
  assert.equal(client.track({ event: 'engagement_action', feature: 'mascot_pet', variant: 'corgi' }), false);
  assert.equal(detectDeviceClass({ nav: { userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0)', maxTouchPoints: 5 }, win: { innerWidth: 1024 } }), 'ipad_pencil');
});

test('HTTP contract: /api/telemetry, /api/admin/metrics, /admin/metrics, opt-out in family sync, and UI prefs default', async (t) => {
  assert.equal(sanitizeUiPreferences({}).analyticsEnabled, true);
  assert.equal(sanitizeUiPreferences({ analyticsEnabled: false }).analyticsEnabled, false);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-analytics-test-'));
  const adminKey = 'test-admin-secret-key-1234';
  const { server } = createAppServer({ dataDir: tmpDir, adminTriageKey: adminKey });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. Cross-origin POST /api/telemetry rejected with 403
  const crossRes = await fetch(`${baseUrl}/api/telemetry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ events: [{ event: 'funnel_step', step: 'landing_view' }] }),
  });
  assert.equal(crossRes.status, 403);

  // 2. Pure-PII payload rejected with 400
  const piiRes = await fetch(`${baseUrl}/api/telemetry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ events: [{ event: 'funnel_step', step: 'landing_view', familyId: 'leak1234567890ab' }] }),
  });
  assert.equal(piiRes.status, 400);

  // 3. Valid telemetry batch returns 204, no-store, NO Set-Cookie
  const okRes = await fetch(`${baseUrl}/api/telemetry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({
      events: Array.from({ length: 5 }, () => ({
        event: 'funnel_step',
        step: 'kid_open',
        uiLang: 'ja',
        deviceClass: 'ipad_pencil',
      })),
    }),
  });
  assert.equal(okRes.status, 204);
  assert.equal(okRes.headers.get('cache-control'), 'no-store');
  assert.equal(okRes.headers.get('set-cookie'), null);

  // 4. /api/admin/metrics requires valid X-Admin-Key
  const unauthRes = await fetch(`${baseUrl}/api/admin/metrics`);
  assert.equal(unauthRes.status, 403);

  const metricsRes = await fetch(`${baseUrl}/api/admin/metrics?days=30`, {
    headers: { 'X-Admin-Key': adminKey },
  });
  assert.equal(metricsRes.status, 200);
  const metricsData = await metricsRes.json();
  assert.equal(metricsData.ok, true);
  assert.deepEqual(metricsData.report.funnel.kid_open, { count: 5, suppressed: false });

  // 5. /admin/metrics serves standalone HTML with privacy headers
  const htmlRes = await fetch(`${baseUrl}/admin/metrics`);
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(htmlRes.headers.get('x-robots-tag'), 'noindex, nofollow');
  const html = await htmlRes.text();
  assert.match(html, /admin-metrics-root/);

  // 6. Family opt-out stops zero-ID cohort/daily-health emission inside learner-sync
  const famRes = await fetch(`${baseUrl}/api/families`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ uiLang: 'ja' }),
  });
  const fam = await famRes.json();
  assert.equal(famRes.status, 201);

  const optOutRes = await fetch(`${baseUrl}/api/f/${fam.familyId}/ui-preferences`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Parent-Key': fam.parentKey },
    body: JSON.stringify({ analyticsEnabled: false }),
  });
  assert.equal(optOutRes.status, 200);
  const optOutData = await optOutRes.json();
  assert.equal(optOutData.preferences.analyticsEnabled, false);

  const syncState = createInitialAppState({ grade: 1 });
  const todayKey = new Date().toISOString().slice(0, 10);
  syncState.studyHistory = { [todayKey]: { date: todayKey, itemsAnswered: 12, sessionsCompleted: 1, coinsEarned: 50, readingDone: 6, writingDone: 6 } };

  const syncRes = await fetch(`${baseUrl}/api/f/${fam.familyId}/learner-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl, 'X-Parent-Key': fam.parentKey },
    body: JSON.stringify({ state: syncState, baseRevision: 0 }),
  });
  assert.equal(syncRes.status, 200);

  // Confirm familyId never appears in metrics-aggregate.json on disk
  const rawMetricsFile = fs.readFileSync(path.join(tmpDir, 'metrics-aggregate.json'), 'utf8');
  assert.equal(rawMetricsFile.includes(fam.familyId), false);
  assert.equal(rawMetricsFile.includes(fam.parentKey), false);

  // Opt-out family did NOT emit cohort_milestone or daily_health
  const afterRes = await fetch(`${baseUrl}/api/admin/metrics?days=30`, {
    headers: { 'X-Admin-Key': adminKey },
  });
  const afterData = await afterRes.json();
  assert.equal(afterData.report.cohorts.length, 0);
  assert.equal(afterData.report.dailyHealth.activeFamilyDays.count, 0);
});

test('Worker privacy regression: console.log/warn never emit raw familyId', () => {
  const workerSrc = fs.readFileSync(path.resolve('src/worker/index.js'), 'utf8');
  const logCalls = workerSrc.match(/console\.(?:log|warn|error)\([^;]*\);/g) || [];
  assert.ok(logCalls.length > 0, 'Expected Worker log calls to inspect');
  for (const call of logCalls) {
    assert.equal(/\bfamilyId\b/.test(call), false, `Worker log must not include raw familyId: ${call}`);
    assert.equal(/\bparentKey\b/.test(call), false, `Worker log must not include raw parentKey: ${call}`);
  }
});
