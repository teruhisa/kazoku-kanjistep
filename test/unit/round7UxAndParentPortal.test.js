import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createInitialAppState, startSession } from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { buildKanjiCoverage } from '../../src/domain/kanjiCoverage.js';
import {
  APP_LOGO_CANDIDATES,
  COIN_ICON_OPTIONS,
  CORGI_NAME_OPTIONS,
  PARENT_KANJI_LAYOUT_OPTIONS,
  TOP_THREE_APP_LOGOS,
  sanitizeUiPreferences,
} from '../../src/domain/uiPreferences.js';
import { createAppServer } from '../../src/server/createAppServer.js';
import { renderCompanionMiniIconSvg, renderRedWhiteCorgiSvg } from '../../public/js/companionMascot.js';
import { renderCoinIconMarkup, renderCoinIconSvg } from '../../public/js/coinIcon.js';
import { renderAppLogoSvg } from '../../public/js/appLogo.js';
import { renderParentKanjiCoverageView } from '../../public/js/parentKanjiView.js';
import { createAutoAdvanceController } from '../../public/js/autoAdvanceTimer.js';
import { createLearnerSyncClient } from '../../public/js/learnerSyncClient.js';

test('Round 7: Cute Corgi mini icon, 6 Coin icon SVGs, 10->3 App Logos, and 3 Corgi names render cleanly', () => {
  assert.equal(COIN_ICON_OPTIONS.length, 6);
  assert.equal(APP_LOGO_CANDIDATES.length, 10);
  assert.equal(TOP_THREE_APP_LOGOS.length, 3);
  assert.equal(PARENT_KANJI_LAYOUT_OPTIONS.length, 3);
  assert.equal(CORGI_NAME_OPTIONS.length, 3);

  const miniCorgi = renderCompanionMiniIconSvg('corgi');
  assert.ok(miniCorgi.includes('companion-mini-icon-corgi'));
  assert.equal(renderCompanionMiniIconSvg('cat'), '');

  const fullCorgi = renderRedWhiteCorgiSvg('study');
  assert.ok(fullCorgi.includes('companion-svg-corgi'));
  assert.ok(fullCorgi.includes('#EB8B3E'));

  assert.ok(renderCoinIconMarkup('classic').includes('🪙'));
  for (const opt of COIN_ICON_OPTIONS) {
    const svg = renderCoinIconSvg(opt.id, { size: 24 });
    assert.ok(svg.includes(`coin-svg-${opt.id}`), `Coin SVG must render ${opt.id}`);
  }
  for (const logo of APP_LOGO_CANDIDATES) {
    const svg = renderAppLogoSvg(logo.id, { size: 48 });
    assert.ok(svg.includes(`app-logo-${logo.id}`), `App logo SVG must render ${logo.id}`);
  }
});

test('Round 7: Kanji Coverage tracks all 1,026 MEXT kanji, studiedSteps persistence, mastered & weak kanji, and renders all 3 layouts', () => {
  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  state = startSession(state, { source: 'curriculum', mode: 'reading' });
  const sdui0 = buildSduiPayload(state, { includeKanjiCoverage: true });
  assert.equal(sdui0.kanjiCoverage.totals.mextTotal, 1026);
  assert.equal(sdui0.kanjiCoverage.byGrade[1].mextTotal, 80);
  assert.equal(sdui0.kanjiCoverage.byGrade[2].mextTotal, 160);
  assert.equal(sdui0.kanjiCoverage.byGrade[3].mextTotal, 200);
  assert.equal(sdui0.kanjiCoverage.byGrade[4].mextTotal, 202);
  assert.equal(sdui0.kanjiCoverage.byGrade[5].mextTotal, 193);
  assert.equal(sdui0.kanjiCoverage.byGrade[6].mextTotal, 191);

  // Answer card 1 cleanly -> mastered + studiedSteps recorded
  const exp1 = sdui0.card.readingExercise.expectedReading;
  state = applyCommand(state, 'submit_reading', { answer: exp1 });
  state = applyCommand(state, 'next_item', {});

  // Fail card 2 -> weak + studiedSteps recorded
  state = applyCommand(state, 'submit_reading', { answer: 'ぜったいまちがい' });

  const hydrated = hydrateLearnerState(state);
  const cov = buildKanjiCoverage(hydrated);
  assert.ok(cov.byGrade[1].masteredCount >= 1, 'Cleanly answered kanji must be mastered');
  assert.ok(cov.byGrade[1].weakCount >= 1, 'Missed kanji must appear in weakKanji');
  assert.ok(cov.byGrade[1].studiedCount >= 2, 'Studied count must include mastered and weak kanji');

  for (const layoutOpt of PARENT_KANJI_LAYOUT_OPTIONS) {
    const html = renderParentKanjiCoverageView(cov, {
      activeGrade: 1,
      layout: layoutOpt.id,
      filter: 'all',
    });
    assert.ok(html.includes(`pk-layout-${layoutOpt.id}`), `Layout ${layoutOpt.id} must render cleanly`);
  }
});

test('Round 7: Auto-advance controller exposes continuous smoothProgressRatio that freezes cleanly on pause', () => {
  let fakeNow = 1000;
  let intervalCb = null;
  const ctrl = createAutoAdvanceController({
    durationSeconds: 2,
    enabled: true,
    nowFn: () => fakeNow,
    setIntervalFn: (fn) => {
      intervalCb = fn;
      return 1;
    },
    clearIntervalFn: () => {
      intervalCb = null;
    },
  });

  const baseState = applyCommand(
    startSession(createInitialAppState({ grade: 1, mode: 'reading' }), { source: 'curriculum', mode: 'reading' }),
    'submit_reading',
    { answer: buildSduiPayload(startSession(createInitialAppState({ grade: 1, mode: 'reading' }), { source: 'curriculum', mode: 'reading' })).card.readingExercise.expectedReading }
  );
  const payload = buildSduiPayload(baseState);
  ctrl.sync(payload);

  assert.equal(ctrl.getSmoothProgressRatio(1000), 1);
  assert.equal(ctrl.getSmoothProgressRatio(1500), 0.75);
  fakeNow = 1600;
  ctrl.pause('user');
  const pausedRatio = ctrl.getSmoothProgressRatio(5000);
  assert.ok(Math.abs(pausedRatio - 0.7) < 0.001, `Paused smooth ratio should freeze at 0.7, got ${pausedRatio}`);
  ctrl.dispose();
});

test('Round 7: HTTP server serves /parent, /design-review, /api/ui-preferences, and /api/learner-sync cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-r7-http-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    const parentHtml = await fetch(`${base}/parent`);
    assert.equal(parentHtml.status, 200);
    assert.ok((await parentHtml.text()).includes('おとな専用ポータル'));

    const studioHtml = await fetch(`${base}/design-review`);
    assert.equal(studioHtml.status, 200);
    assert.ok((await studioHtml.text()).includes('デザイン・アイコン選択スタジオ'));

    const saveRes = await fetch(`${base}/api/ui-preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coinIconStyle: 'star-gold',
        appLogoStyle: 'grid-pencil-emblem',
        parentKanjiLayout: 'kanji-atlas-grid',
        corgiName: 'こむぎ',
      }),
    });
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(saved.preferences.coinIconStyle, 'star-gold');
    assert.equal(saved.preferences.appLogoStyle, 'grid-pencil-emblem');
    assert.equal(saved.preferences.parentKanjiLayout, 'kanji-atlas-grid');
    assert.equal(saved.preferences.corgiName, 'こむぎ');

    // Reject invalid values with HTTP 400
    const badRes = await fetch(`${base}/api/ui-preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ coinIconStyle: 'nonexistent' }),
    });
    assert.equal(badRes.status, 400);

    // Reject cross-site CSRF & non-JSON Content-Type
    const csrfBad = await fetch(`${base}/api/ui-preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ coinIconStyle: 'star-gold' }),
    });
    assert.equal(csrfBad.status, 415);

    const crossSiteBad = await fetch(`${base}/api/learner-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ state: {} }),
    });
    assert.equal(crossSiteBad.status, 403);

    // Learner sync round-trip + optimistic concurrency 409 check
    const initialState = createInitialAppState({ grade: 3 });
    const syncPost = await fetch(`${base}/api/learner-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: initialState }),
    });
    assert.equal(syncPost.status, 200);
    const syncPostBody = await syncPost.json();
    assert.equal(syncPostBody.revision, 1);

    const stalePost = await fetch(`${base}/api/learner-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: createInitialAppState({ grade: 5 }), baseRevision: 0 }),
    });
    assert.equal(stalePost.status, 409);

    const syncGet = await (await fetch(`${base}/api/learner-sync`)).json();
    assert.equal(syncGet.hasData, true);
    assert.equal(syncGet.state.grade, 3);
    assert.equal(fs.existsSync(path.join(tmpDir, 'learner-state.json')), false);

    assert.equal(sanitizeUiPreferences({ coinIconStyle: 'bad' }).coinIconStyle, 'crown-gold');
    assert.equal(sanitizeUiPreferences(null).corgiName, 'こむぎ');
    assert.equal(sanitizeUiPreferences(null).catName, 'もこ');
    assert.equal(sanitizeUiPreferences(null).appLogoStyle, 'grid-pencil-emblem');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Round 7: createLearnerSyncClient persists revision, coalesces rapid pushes, adopts newer Parent edits across reload, and reconciles 409', async () => {
  const mem = new Map();
  const storage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };

  let serverRev = 1;
  let serverState = { grade: 1 };
  let postCount = 0;
  const mockFetch = async (_url, opts = {}) => {
    if (!opts.method || opts.method === 'GET') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, hasData: true, revision: serverRev, state: serverState, updatedAt: '2026-12-30T00:00:00Z' }),
      };
    }
    postCount += 1;
    const body = JSON.parse(opts.body);
    await new Promise((r) => setTimeout(r, 15));
    if (body.baseRevision !== serverRev) {
      return {
        ok: false,
        status: 409,
        json: async () => ({ ok: false, conflict: true, revision: serverRev, state: serverState }),
      };
    }
    serverRev += 1;
    serverState = body.state;
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, revision: serverRev, state: serverState, updatedAt: '2026-12-30T00:01:00Z' }),
    };
  };

  const adopted = [];
  const client1 = createLearnerSyncClient({
    storage,
    fetchFn: mockFetch,
    hasLocalSavedState: () => true,
    onRemoteState: (s) => adopted.push(s),
  });

  // Boot pull adopts serverRev=1 and persists revision
  const res1 = await client1.pull();
  assert.equal(res1.changed, true);
  assert.equal(client1.getRevision(), 1);

  // Two rapid pushes coalesce cleanly with zero 409s
  client1.push({ grade: 2 });
  client1.push({ grade: 3 });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(serverState.grade, 3);
  assert.equal(client1.getRevision(), serverRev);
  assert.ok(postCount >= 1);

  // Parent updates grade on another device (serverRev bumps) -> returning Kid device reload adopts it!
  serverRev += 1;
  serverState = { grade: 5 };
  const adoptedAfterReload = [];
  const client2 = createLearnerSyncClient({
    storage,
    fetchFn: mockFetch,
    hasLocalSavedState: () => true,
    onRemoteState: (s) => adoptedAfterReload.push(s),
  });
  const res2 = await client2.pull();
  assert.equal(res2.changed, true);
  assert.equal(adoptedAfterReload[0].grade, 5);
  assert.equal(client2.getRevision(), serverRev);

  // External server bump before local push -> 409 reconciles by adopting server state
  serverRev += 1;
  serverState = { grade: 6 };
  const conflictAdopted = [];
  const client3 = createLearnerSyncClient({
    storage,
    fetchFn: mockFetch,
    hasLocalSavedState: () => true,
    onConflictState: (s) => conflictAdopted.push(s),
  });
  await client3.ensureInitialPull(); // syncs to rev, then bump server again before push
  serverRev += 1;
  serverState = { grade: 4 };
  client3.push({ grade: 2 });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(conflictAdopted.length, 1);
  assert.equal(conflictAdopted[0].grade, 4);
  assert.equal(client3.getRevision(), serverRev);

  // Pre-pull local push must NOT overwrite a newer server state fetched during initial pull
  serverRev = 9;
  serverState = { grade: 6 };
  const prePullMem = new Map([['jyouyou_kanji_learner.syncRevision.v1', '2']]);
  const prePullStorage = {
    getItem: (k) => (prePullMem.has(k) ? prePullMem.get(k) : null),
    setItem: (k, v) => prePullMem.set(k, String(v)),
  };
  let revSeenDuringAdopt = null;
  const prePullClient = createLearnerSyncClient({
    storage: prePullStorage,
    fetchFn: mockFetch,
    hasLocalSavedState: () => true,
    onRemoteState: () => {
      // Revision in storage must NOT be bumped before onRemoteState completes
      revSeenDuringAdopt = prePullStorage.getItem('jyouyou_kanji_learner.syncRevision.v1');
    },
  });
  prePullClient.push({ grade: 1 }); // stale local push fired before boot pull completes
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(serverState.grade, 6, 'Stale pre-pull push must NOT clobber newer server state');
  assert.equal(revSeenDuringAdopt, '2', 'onRemoteState must execute BEFORE persisting new revision');
  assert.equal(prePullClient.getRevision(), 9);

  // Downward server reset (e.g. shared-sync.json deleted -> hasData: false) recovers cleanly from rev 9 -> 0
  const resetClient = createLearnerSyncClient({
    storage: prePullStorage,
    fetchFn: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, hasData: false, revision: 0, state: null }),
    }),
    hasLocalSavedState: () => false,
  });
  await resetClient.pull({ allowInitialSeed: false });
  assert.equal(resetClient.getRevision(), 0, 'Downward server reset must align persisted revision back to 0');
});
