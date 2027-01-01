import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DAILY_SESSION_LIMIT,
  isDateKeyWithinUtcWindow,
  resolvePreservedDailyDateKey,
} from '../../src/domain/dailySessionTracker.js';
import {
  createInitialAppState,
  getCurrentSessionItem,
  getCurrentSessionStep,
} from '../../src/domain/sessionEngine.js';
import { getReadingPromptForItem, getStrokeDataForChar, getWritingTargetsForItem } from '../../src/domain/curriculum.js';
import { parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { enforceLearnerSyncAuthority } from '../../src/domain/syncAuthority.js';
import { shiftDateKey } from '../../src/domain/streakCalendar.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function getValidStrokesForItem(item) {
  return getWritingTargetsForItem(item).map((t) =>
    (getStrokeDataForChar(t.char)?.strokes || []).map((s) => parseSvgPathToPoints(s.d))
  );
}

function completeCurriculumSession(state, { todayDateKey, nowIso }) {
  let s = state;
  const opts = { todayDateKey, nowIso };
  while (!s.session.finished) {
    const step = getCurrentSessionStep(s);
    const item = getCurrentSessionItem(s);
    if (step.mode === 'reading') {
      s = applyCommand(s, 'submit_reading', { answer: getReadingPromptForItem(item).expectedReading }, opts);
    } else {
      s = applyCommand(s, 'submit_writing', { boxStrokes: getValidStrokesForItem(item) }, opts);
    }
    s = applyCommand(s, 'next_item', {}, opts);
  }
  return s;
}

test('resolvePreservedDailyDateKey & isDateKeyWithinUtcWindow handle valid, invalid, and ±1 day timezone dates', () => {
  assert.equal(
    resolvePreservedDailyDateKey({ dailyProgress: { dateKey: '2026-12-31' } }, '2027-01-01'),
    '2026-12-31'
  );
  assert.equal(
    resolvePreservedDailyDateKey({ dailyProgress: { dateKey: '2027-01-01' } }, '2026-12-31'),
    '2027-01-01'
  );
  assert.equal(
    resolvePreservedDailyDateKey({ dailyProgress: { dateKey: 'not-a-date' } }, '2027-01-01'),
    '2027-01-01'
  );
  assert.equal(resolvePreservedDailyDateKey(null, '2027-01-01'), '2027-01-01');

  assert.equal(isDateKeyWithinUtcWindow('2026-12-31', '2027-01-01'), true, 'PST (-1 day) is within UTC window');
  assert.equal(isDateKeyWithinUtcWindow('2027-01-01', '2027-01-01'), true, 'UTC (0 day) is within UTC window');
  assert.equal(isDateKeyWithinUtcWindow('2027-01-02', '2027-01-01'), true, 'JST (+1 day) is within UTC window');
  assert.equal(isDateKeyWithinUtcWindow('2026-12-30', '2027-01-01'), false, '-2 days is outside UTC window');
  assert.equal(isDateKeyWithinUtcWindow('2027-01-03', '2027-01-01'), false, '+2 days is outside UTC window');
  assert.equal(isDateKeyWithinUtcWindow('2099-01-01', '2027-01-01'), false, 'far future is outside UTC window');
});

test('enforceLearnerSyncAuthority preserves PST/JST dailyProgress, heals UTC-0/4 placeholder, blocks kid downgrade/spoofing, and allows parent reset', () => {
  const pstDay = '2026-12-31';
  const utcDay = '2027-01-01'; // e.g., 2026-12-31 17:10 PST = 2027-01-01 01:10 UTC
  const optsPst = { todayDateKey: pstDay, nowIso: '2027-01-01T01:10:00.000Z' };

  // 1. Existing server state had UTC 0/4 placeholder (from old buggy Worker or parent setup)
  const existingUtcZero = createInitialAppState({ grade: 2, todayDateKey: utcDay });
  assert.equal(existingUtcZero.dailyProgress.dateKey, utcDay);
  assert.equal(existingUtcZero.dailyProgress.sessionsCompleted, 0);

  // Kid finishes Session 1 in PST (2026-12-31) -> must heal server dailyProgress to 2026-12-31 (1/4)!
  let kidState = createInitialAppState({ grade: 2, todayDateKey: pstDay });
  kidState = applyCommand(kidState, 'start_next_session', {}, optsPst);
  kidState = completeCurriculumSession(kidState, optsPst);
  assert.equal(kidState.dailyProgress.dateKey, pstDay);
  assert.equal(kidState.dailyProgress.sessionsCompleted, 1);

  const healed = enforceLearnerSyncAuthority({
    incomingState: kidState,
    existingState: existingUtcZero,
    isParentAuthorized: false,
    dailyKidCoinsUsed: 0,
    utcDate: utcDay,
  });
  assert.equal(healed.adjusted, false);
  assert.equal(healed.state.dailyProgress.dateKey, pstDay);
  assert.equal(healed.state.dailyProgress.sessionsCompleted, 1);

  // 2. Grade-tampered kid push must NOT wipe PST dailyProgress when re-hydrating under UTC!
  const gradeTamperedWithProgress = {
    ...kidState,
    grade: 6,
  };
  const gradeEnforced = enforceLearnerSyncAuthority({
    incomingState: gradeTamperedWithProgress,
    existingState: healed.state,
    isParentAuthorized: false,
    dailyKidCoinsUsed: 0,
    utcDate: utcDay,
  });
  assert.equal(gradeEnforced.adjusted, true);
  assert.equal(gradeEnforced.state.grade, 2);
  assert.equal(gradeEnforced.state.dailyProgress.dateKey, pstDay);
  assert.equal(gradeEnforced.state.dailyProgress.sessionsCompleted, 1);

  // 3. Kid reaches 4/4 on PST day
  let stateAtCap = kidState;
  for (let i = 2; i <= DAILY_SESSION_LIMIT; i += 1) {
    stateAtCap = applyCommand(stateAtCap, 'start_next_session', {}, optsPst);
    stateAtCap = completeCurriculumSession(stateAtCap, optsPst);
  }
  assert.equal(stateAtCap.dailyProgress.sessionsCompleted, 4);

  // 4. Kid cannot downgrade sessionsCompleted from 4 -> 0 on same day (even with unfinished session)
  const forgedZero = {
    ...createInitialAppState({ grade: 2, todayDateKey: pstDay }),
    activeView: 'study',
    dailyProgress: { ...stateAtCap.dailyProgress, sessionsCompleted: 0 },
  };
  const downgradeBlocked = enforceLearnerSyncAuthority({
    incomingState: forgedZero,
    existingState: stateAtCap,
    isParentAuthorized: false,
    utcDate: utcDay,
  });
  assert.equal(downgradeBlocked.adjusted, true);
  assert.equal(downgradeBlocked.state.dailyProgress.sessionsCompleted, 4);
  assert.equal(downgradeBlocked.state.session.finished, true);
  assert.equal(downgradeBlocked.state.activeView, 'home');

  // 5. Kid cannot spoof far-future (2099-01-01) or past (2026-12-30) date to bypass 4/4 cap
  for (const spoofDate of ['2099-01-01', '2026-12-30', '2020-01-01']) {
    const spoofed = createInitialAppState({ grade: 2, todayDateKey: spoofDate });
    const blocked = enforceLearnerSyncAuthority({
      incomingState: spoofed,
      existingState: stateAtCap,
      isParentAuthorized: false,
      utcDate: utcDay,
    });
    assert.equal(blocked.adjusted, true, `Spoof date ${spoofDate} must be blocked`);
    assert.equal(blocked.state.dailyProgress.dateKey, pstDay);
    assert.equal(blocked.state.dailyProgress.sessionsCompleted, 4);
  }

  // 6. Real next calendar day rollover (2027-01-01 within utcDate ± 1) IS allowed!
  const nextDayKid = hydrateLearnerState(stateAtCap, { todayDateKey: utcDay });
  assert.equal(nextDayKid.dailyProgress.dateKey, utcDay);
  assert.equal(nextDayKid.dailyProgress.sessionsCompleted, 0);
  const rolledOver = enforceLearnerSyncAuthority({
    incomingState: nextDayKid,
    existingState: stateAtCap,
    isParentAuthorized: false,
    utcDate: utcDay,
  });
  assert.equal(rolledOver.adjusted, false);
  assert.equal(rolledOver.state.dailyProgress.dateKey, utcDay);
  assert.equal(rolledOver.state.dailyProgress.sessionsCompleted, 0);

  // 7. Parent reset_progress (isParentAuthorized=true) passes through cleanly
  const parentReset = applyCommand(stateAtCap, 'reset_progress', {}, optsPst);
  const resetAllowed = enforceLearnerSyncAuthority({
    incomingState: parentReset,
    existingState: stateAtCap,
    isParentAuthorized: true,
    utcDate: utcDay,
  });
  assert.equal(resetAllowed.adjusted, false);
  assert.equal(resetAllowed.state.dailyProgress.sessionsCompleted, 0);
});

test('UTC server (TZ=UTC, simulating Cloudflare Workers) preserves PST (-1 day) and JST (+1 day) daily session counts 1..4 across POST/GET sync and parent edits', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-utc-sync-'));
  const serverScript = `
    import { createAppServer } from ${JSON.stringify(path.join(REPO_ROOT, 'src/server/createAppServer.js'))};
    const { server } = createAppServer({ dataDir: ${JSON.stringify(tmpDir)} });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      process.stdout.write(JSON.stringify({ port: addr.port, utcDate: new Date().toISOString().slice(0, 10) }) + '\\n');
    });
  `;

  const child = spawn(process.execPath, ['--input-type=module', '-e', serverScript], {
    env: { ...process.env, TZ: 'UTC' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  t.after(() => {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const bootInfo = await new Promise((resolve, reject) => {
    let buf = '';
    let errBuf = '';
    const timeout = setTimeout(() => reject(new Error(`UTC server failed to boot: ${errBuf}`)), 8000);
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timeout);
        resolve(JSON.parse(buf.slice(0, nl)));
      }
    });
    child.stderr.on('data', (chunk) => {
      errBuf += chunk.toString();
    });
    child.on('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`UTC server exited early (${code}): ${errBuf}`));
    });
  });

  const baseUrl = `http://127.0.0.1:${bootInfo.port}`;
  const serverUtcDate = bootInfo.utcDate;
  const pstLocalDate = shiftDateKey(serverUtcDate, -1); // Simulates Pacific Time after 4 PM PST!
  const jstLocalDate = shiftDateKey(serverUtcDate, 1); // Simulates Japan Time before 9 AM JST!

  // --- Scenario A: PST family (client date = UTC - 1 day) ---
  const famPstRes = await fetch(`${baseUrl}/api/families`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(famPstRes.status, 201);
  const famPst = await famPstRes.json();

  // Parent sets Grade 2 (initially with server UTC date 0/4 placeholder, simulating pre-fix state)
  const parentInit = createInitialAppState({ grade: 2, todayDateKey: serverUtcDate });
  const pPush = await (
    await fetch(`${baseUrl}/api/f/${famPst.familyId}/learner-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Parent-Key': famPst.parentKey },
      body: JSON.stringify({ state: parentInit, baseRevision: 0 }),
    })
  ).json();
  assert.equal(pPush.ok, true);
  let rev = pPush.revision;

  // Kid in PST loads state locally (client hydrates with pstLocalDate) and completes Sessions 1..4
  let kidState = hydrateLearnerState(pPush.state, { todayDateKey: pstLocalDate });
  const pstOpts = { todayDateKey: pstLocalDate, nowIso: new Date().toISOString() };

  for (let count = 1; count <= 4; count += 1) {
    kidState = applyCommand(kidState, 'start_next_session', {}, pstOpts);
    kidState = completeCurriculumSession(kidState, pstOpts);
    assert.equal(kidState.dailyProgress.dateKey, pstLocalDate);
    assert.equal(kidState.dailyProgress.sessionsCompleted, count);

    // Kid pushes to UTC server
    const syncPost = await fetch(`${baseUrl}/api/f/${famPst.familyId}/learner-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: kidState, baseRevision: rev }),
    });
    assert.equal(syncPost.status, 200);
    const saved = await syncPost.json();
    assert.equal(saved.ok, true);
    assert.equal(saved.adjusted, false);
    assert.equal(saved.state.dailyProgress.dateKey, pstLocalDate, `POST must preserve PST dateKey at session ${count}`);
    assert.equal(saved.state.dailyProgress.sessionsCompleted, count, `POST must preserve count ${count}/4`);
    assert.equal(saved.state.session.finished, true, `POST must not wipe finished session at ${count}/4`);
    rev = saved.revision;

    // Parent Portal in PST pulls GET /learner-sync -> MUST see exact count (never 0/4!)
    const parentGet = await (await fetch(`${baseUrl}/api/f/${famPst.familyId}/learner-sync`)).json();
    assert.equal(parentGet.ok, true);
    assert.equal(parentGet.state.dailyProgress.dateKey, pstLocalDate);
    assert.equal(parentGet.state.dailyProgress.sessionsCompleted, count);
    const parentHydrated = hydrateLearnerState(parentGet.state, { todayDateKey: pstLocalDate });
    const parentSdui = buildSduiPayload(parentHydrated, { todayDateKey: pstLocalDate });
    assert.equal(parentSdui.dailySessions.sessionsCompletedToday, count);
    assert.equal(parentSdui.dailySessions.dailyLimitReached, count >= 4);
  }

  // Parent edits a reward after Kid reached 4/4 -> Kid pulls -> MUST STILL be 4/4!
  const beforeParentEdit = await (await fetch(`${baseUrl}/api/f/${famPst.familyId}/learner-sync`)).json();
  let parentState = hydrateLearnerState(beforeParentEdit.state, { todayDateKey: pstLocalDate });
  parentState = applyCommand(
    parentState,
    'add_parent_reward',
    { titleJa: 'こうえん 30ふん', titleEn: 'Park 30m', icon: '🚲', cost: 60 },
    pstOpts
  );
  const parentEditRes = await (
    await fetch(`${baseUrl}/api/f/${famPst.familyId}/learner-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Parent-Key': famPst.parentKey },
      body: JSON.stringify({ state: parentState, baseRevision: rev }),
    })
  ).json();
  assert.equal(parentEditRes.ok, true);
  assert.equal(parentEditRes.state.dailyProgress.sessionsCompleted, 4);

  const kidReloadGet = await (await fetch(`${baseUrl}/api/f/${famPst.familyId}/learner-sync`)).json();
  const kidReloadHydrated = hydrateLearnerState(kidReloadGet.state, { todayDateKey: pstLocalDate });
  const kidReloadSdui = buildSduiPayload(kidReloadHydrated, { todayDateKey: pstLocalDate });
  assert.equal(kidReloadSdui.dailySessions.sessionsCompletedToday, 4);
  assert.equal(kidReloadSdui.dailySessions.dailyLimitReached, true);

  // Next morning in PST (client rolls over to serverUtcDate) -> cleanly resets to 0/4!
  const nextMorningKid = hydrateLearnerState(kidReloadGet.state, { todayDateKey: serverUtcDate });
  assert.equal(nextMorningKid.dailyProgress.dateKey, serverUtcDate);
  assert.equal(nextMorningKid.dailyProgress.sessionsCompleted, 0);
  assert.equal(nextMorningKid.session.finished, false);

  // --- Scenario B: JST family (client date = UTC + 1 day) ---
  const famJst = await (
    await fetch(`${baseUrl}/api/families`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
  ).json();

  const jstOpts = { todayDateKey: jstLocalDate, nowIso: new Date().toISOString() };
  let jstState = createInitialAppState({ grade: 1, todayDateKey: jstLocalDate });
  jstState = applyCommand(jstState, 'start_next_session', {}, jstOpts);
  jstState = completeCurriculumSession(jstState, jstOpts);
  assert.equal(jstState.dailyProgress.sessionsCompleted, 1);

  const jstPost = await (
    await fetch(`${baseUrl}/api/f/${famJst.familyId}/learner-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: jstState, baseRevision: 0 }),
    })
  ).json();
  assert.equal(jstPost.ok, true);
  assert.equal(jstPost.adjusted, false);
  assert.equal(jstPost.state.dailyProgress.dateKey, jstLocalDate);
  assert.equal(jstPost.state.dailyProgress.sessionsCompleted, 1);

  const jstGet = await (await fetch(`${baseUrl}/api/f/${famJst.familyId}/learner-sync`)).json();
  assert.equal(jstGet.state.dailyProgress.dateKey, jstLocalDate);
  assert.equal(jstGet.state.dailyProgress.sessionsCompleted, 1);
});
