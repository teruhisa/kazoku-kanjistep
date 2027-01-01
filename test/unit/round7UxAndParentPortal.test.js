import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createInitialAppState, startSession } from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { buildKanjiCoverage, getReadingKindForItem } from '../../src/domain/kanjiCoverage.js';
import { partitionCumulativeGradeItemsVariant, selectFreshCurriculumPlan } from '../../src/domain/sessionPlanner.js';
import { upgradeLearnedKanjiForGrade, renderGradeAwareUiJaHtml } from '../../src/domain/uiFurigana.js';
import { getItemById } from '../../src/domain/curriculum.js';
import {
  APP_LOGO_CANDIDATES,
  COIN_ICON_OPTIONS,
  CORGI_NAME_OPTIONS,
  HOME_LAYOUT_OPTIONS,
  KANJI_DETAIL_STYLE_OPTIONS,
  PARENT_KANJI_LAYOUT_OPTIONS,
  TOP_THREE_APP_LOGOS,
  sanitizeKanjiDetailStyle,
  sanitizeUiPreferences,
} from '../../src/domain/uiPreferences.js';
import { createAppServer } from '../../src/server/createAppServer.js';
import { renderCompanionMiniIconSvg, renderRedWhiteCorgiSvg } from '../../public/js/companionMascot.js';
import { APP_ICON_NAMES, REWARD_EMOJI_TO_ICON, renderAppIcon, renderRewardIcon } from '../../public/js/appIcons.js';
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
  const miniCat = renderCompanionMiniIconSvg('cat');
  assert.ok(miniCat.includes('companion-mini-icon-cat'));
  assert.equal(renderCompanionMiniIconSvg('none'), '');

  const fullCorgi = renderRedWhiteCorgiSvg('study');
  assert.ok(fullCorgi.includes('companion-svg-corgi'));
  assert.ok(fullCorgi.includes('/assets/mascots/komugi-study.png'));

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

  // Answer card 1 cleanly -> partially mastered (reading done, writing/other readings still remaining => 習得途中)
  const exp1 = sdui0.card.readingExercise.expectedReading;
  state = applyCommand(state, 'submit_reading', { answer: exp1 });
  state = applyCommand(state, 'next_item', {});

  // Fail card 2 -> weak + studiedSteps recorded
  state = applyCommand(state, 'submit_reading', { answer: 'ぜったいまちがい' });

  const hydrated = hydrateLearnerState(state);
  const cov = buildKanjiCoverage(hydrated);
  assert.ok(
    cov.byGrade[1].inProgressCount >= 1 || cov.byGrade[1].masteredCount >= 1,
    'Cleanly answered kanji must appear in 習得途中 (inProgress) or mastered'
  );
  assert.ok(cov.byGrade[1].weakCount >= 1, 'Missed kanji must appear in weakKanji');
  assert.ok(cov.byGrade[1].studiedCount >= 2, 'Studied count must include in-progress, mastered, and weak kanji');

  // Verify full mastery promotion: when ALL applicable dimensions (On + Kun + Writing) are mastered,
  // a kanji moves from 習得途中 (studied) -> できた (mastered).
  const fullState = {
    ...hydrated,
    masteredIds: {
      'reading:g1-01': true, // 学校 (学 on)
      'reading:g1-exp-088': true, // 学ぶ (学 kun)
      'writing:g1-01': true, // 学 writing
    },
  };
  const covFull = buildKanjiCoverage(fullState);
  const gakuFull = covFull.byGrade[1].kanji.find((k) => k.char === '学');
  assert.equal(gakuFull.status, 'mastered', '学 with On + Kun + Writing mastered must be fully mastered');
  assert.equal(gakuFull.masteredDimensionCount, gakuFull.totalDimensionCount);

  const partialState = {
    ...hydrated,
    masteredIds: {
      'reading:g1-01': true, // 学校 (学 on only)
      'writing:g1-01': true, // 学 writing
    },
  };
  const covPartial = buildKanjiCoverage(partialState);
  const gakuPartial = covPartial.byGrade[1].kanji.find((k) => k.char === '学');
  assert.equal(gakuPartial.status, 'studied', '学 with On + Writing but unseen Kun must be 習得途中 (studied)');
  assert.ok(covPartial.byGrade[1].inProgressKanji.some((k) => k.char === '学'));
  assert.equal(covPartial.byGrade[1].masteredKanji.some((k) => k.char === '学'), false);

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
    assert.ok((await parentHtml.text()).includes('保護者専用ポータル'));

    const studioHtml = await fetch(`${base}/design-review`);
    assert.equal(studioHtml.status, 200);
    assert.ok((await studioHtml.text()).includes('デザイン・アイコン選択スタジオ'));

    const getPrefsRes = await fetch(`${base}/api/ui-preferences`);
    assert.equal(getPrefsRes.status, 200);
    const getPrefsJson = await getPrefsRes.json();
    assert.equal(getPrefsJson.kanjiDetailStyleOptions.length, 3);
    assert.equal(getPrefsJson.preferences.kanjiDetailStyle, 'center-modal');

    const saveRes = await fetch(`${base}/api/ui-preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        coinIconStyle: 'star-gold',
        appLogoStyle: 'grid-pencil-emblem',
        parentKanjiLayout: 'kanji-atlas-grid',
        kanjiDetailStyle: 'center-modal',
        corgiName: 'こむぎ',
      }),
    });
    assert.equal(saveRes.status, 200);
    const saved = await saveRes.json();
    assert.equal(saved.preferences.coinIconStyle, 'star-gold');
    assert.equal(saved.preferences.appLogoStyle, 'grid-pencil-emblem');
    assert.equal(saved.preferences.parentKanjiLayout, 'kanji-atlas-grid');
    assert.equal(saved.preferences.kanjiDetailStyle, 'center-modal');
    assert.equal(saved.preferences.corgiName, 'こむぎ');

    // Reject invalid values with HTTP 400
    const badRes = await fetch(`${base}/api/ui-preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ coinIconStyle: 'nonexistent' }),
    });
    assert.equal(badRes.status, 400);

    const badDetailRes = await fetch(`${base}/api/ui-preferences`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kanjiDetailStyle: 'invalid-style' }),
    });
    assert.equal(badDetailRes.status, 400);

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

test('Round 8: Cumulative lower-grade spiral mixing for Grades 2–6 preserves 0 kanji overlap, 6R+6W=12, and includes lower grades', () => {
  for (const grade of [2, 3, 4, 5, 6]) {
    const split = partitionCumulativeGradeItemsVariant(grade, { variant: 0, includeLowerGrades: true });
    assert.equal(split.overlapKanji.length, 0, `Grade ${grade} spiral split must have 0 kanji overlap`);
    assert.equal(split.readingItems.length, 6);
    assert.equal(split.writingItems.length, 6);
    const lowerCount = [...split.readingItems, ...split.writingItems].filter((it) => it.grade < grade).length;
    assert.ok(lowerCount >= 4, `Grade ${grade} must include >= 4 lower-grade review items (got ${lowerCount})`);
  }

  // Specifically verify Grade 3 mixes both Grade 2 and Grade 1 items AND survives stateHydrator round-trip!
  const g3Plan = selectFreshCurriculumPlan({ grade: 3, sessionOrder: 'interleaved', includeLowerGrades: true });
  const gradesPresent = new Set(g3Plan.queueSteps.map((s) => getItemById(s.itemId).grade));
  assert.ok(gradesPresent.has(3), 'Grade 3 session must include Grade 3 items');
  assert.ok(gradesPresent.has(2), 'Grade 3 session must include Grade 2 review items');
  assert.ok(gradesPresent.has(1), 'Grade 3 session must include Grade 1 review items');

  // Hydration round-trip for Grades 2–6 must preserve all 12 items including lower-grade items
  for (const grade of [2, 3, 4, 5, 6]) {
    const raw = createInitialAppState({ grade });
    const hydrated = hydrateLearnerState(raw);
    assert.equal(hydrated.session.queueSteps.length, 12, `Hydrated Grade ${grade} session must keep all 12 items`);
    const lowerSurvived = hydrated.session.queueSteps.filter((s) => getItemById(s.itemId).grade < grade).length;
    assert.ok(lowerSurvived >= 4, `Hydrated Grade ${grade} session must preserve lower-grade review items`);
  }

  // Toggle off via commandDispatcher produces current-grade-only items and hydrates cleanly
  let st = createInitialAppState({ grade: 3 });
  st = hydrateLearnerState(applyCommand(st, 'set_include_lower_grades', { includeLowerGrades: false }));
  assert.equal(st.includeLowerGrades, false);
  const onlyG3 = st.session.queueSteps.every((s) => getItemById(s.itemId).grade === 3);
  assert.equal(onlyG3, true);
});

test('Round 8: Per-kanji On-yomi / Kun-yomi split tracking, Layout A % progress ring card, and grade-adaptive Kanji UI upgrades', () => {
  // Verify On/Kun reading classification
  assert.equal(getReadingKindForItem({ id: 'g1-01' }), 'on'); // 学校
  assert.equal(getReadingKindForItem({ id: 'g1-04' }), 'kun'); // 山川

  // Mark g1-01 (学校 - 音読み) mastered, and g1-04 (山川 - 訓読み) weak
  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  state = {
    ...state,
    masteredIds: { 'reading:g1-01': true },
    studiedSteps: { 'reading:g1-01': true, 'reading:g1-04': true },
    learningBank: {
      'reading:g1-04': {
        key: 'reading:g1-04',
        itemId: 'g1-04',
        mode: 'reading',
        grade: 1,
        status: 'active',
        box: 1,
        cleanStreak: 0,
        wrongCount: 2,
        hintCount: 1,
        giveUpCount: 0,
        skipCount: 0,
      },
    },
  };
  const cov = buildKanjiCoverage(state);
  const gaku = cov.byGrade[1].kanji.find((k) => k.char === '学');
  const yama = cov.byGrade[1].kanji.find((k) => k.char === '山');
  assert.equal(gaku.onyomiStatus, 'mastered');
  assert.equal(yama.kunyomiStatus, 'weak');
  assert.ok(cov.byGrade[1].onyomiSummary.mastered >= 2);
  assert.ok(cov.byGrade[1].kunyomiSummary.weak >= 2);

  // Layout A renders Layout B's % progress ring card + On/Kun summary + On/Kun badges
  const htmlA = renderParentKanjiCoverageView(cov, { activeGrade: 1, layout: 'weak-first-triage', selectedChar: '山' });
  assert.ok(htmlA.includes('data-testid="pk-progress-ring-card"'));
  assert.ok(htmlA.includes('data-testid="pk-onkun-summary"'));
  assert.ok(htmlA.includes('音読み：'));
  assert.ok(htmlA.includes('訓読み：'));
  assert.ok(htmlA.includes('音読み'));
  assert.ok(htmlA.includes('訓読み'));

  // Grade-adaptive Kanji UI upgrades (preserving quoted readings & avoiding auxiliary/substring bugs!)
  assert.equal(upgradeLearnedKanjiForGrade('きょうの かんじ れんしゅう', 1), 'きょうの かんじ れんしゅう');
  assert.equal(upgradeLearnedKanjiForGrade('きょうの かんじ れんしゅう', 2), '今日の かんじ れんしゅう');
  assert.equal(upgradeLearnedKanjiForGrade('きょうの かんじ れんしゅう', 3), '今日の 漢字 練習');
  assert.equal(upgradeLearnedKanjiForGrade('えいご きろく れんぞく', 4), '英語 記録 連続');
  assert.equal(upgradeLearnedKanjiForGrade('せいかい ふくしゅう', 5), '正解 復習');
  assert.equal(
    upgradeLearnedKanjiForGrade('こたえは「もんだい」（問題）。れんしゅうリストに いれたよ！', 3),
    '答えは「もんだい」（問題）。練習リストに いれたよ！',
    'Quoted hiragana reading answer must NEVER be converted to Kanji'
  );
  assert.equal(
    upgradeLearnedKanjiForGrade('こたえは「ほしぞら」（星空）。おとなと ほしいものを みてみるにゃ！', 3),
    '答えは「ほしぞら」（星空）。おとなと ほしいものを みてみるにゃ！',
    'Must not corrupt ほしぞら, おとな, ほしい, or auxiliary 〜てみる'
  );
  assert.ok(renderGradeAwareUiJaHtml('きょうの かんじ れんしゅう', 3).includes('今日の 漢字 練習'));

  // Verify g2-04 (readingTargetOverride: '春') does not leak onto '夏' Kun-yomi
  const natsu = cov.byGrade[2].kanji.find((k) => k.char === '夏');
  assert.equal(natsu.kunyomiHasItems, false);
  assert.equal(natsu.vocab, '春夏');

  assert.equal(HOME_LAYOUT_OPTIONS.length, 3);
  assert.equal(KANJI_DETAIL_STYLE_OPTIONS.length, 3);
  assert.equal(sanitizeKanjiDetailStyle('invalid'), 'center-modal');
  assert.equal(sanitizeKanjiDetailStyle('side-panel'), 'side-panel');
  assert.equal(sanitizeKanjiDetailStyle('inline-section'), 'inline-section');
  assert.equal(sanitizeKanjiDetailStyle('center-modal'), 'center-modal');

  // Verify Option C Soft-Badge SVG icon library covers ALL icons & reward emojis safely (incl. Object.prototype keys)
  assert.ok(APP_ICON_NAMES.length >= 45);
  for (const iconName of APP_ICON_NAMES) {
    const svg = renderAppIcon(iconName, { size: 20 });
    assert.ok(svg.includes(`app-icon-${iconName}`), `Expected SVG for ${iconName}`);
    assert.ok(svg.includes('<circle cx="14" cy="14" r="13"'), `Option C circular badge required for ${iconName}`);
    assert.equal(svg.includes('undefined'), false, `Icon ${iconName} must not contain undefined`);
    assert.ok(svg.includes('aria-hidden="true"'));
  }
  const labeledSvg = renderAppIcon('hanamaru', { size: 20, label: '学習した日' });
  assert.ok(labeledSvg.includes('role="img" aria-label="学習した日"'));

  // Prototype-key safety on icon name, tone, and reward icon
  for (const protoKey of ['toString', 'constructor', 'valueOf', '__proto__']) {
    const badNameSvg = renderAppIcon(protoKey);
    assert.ok(badNameSvg.includes('app-icon-star'), `Prototype key ${protoKey} must fall back to canonical star class`);
    assert.equal(badNameSvg.includes('undefined'), false);
    assert.equal(badNameSvg.includes('function'), false);

    const badToneSvg = renderAppIcon('home', { tone: protoKey });
    assert.equal(badToneSvg.includes('function'), false);

    const badRewardHtml = renderRewardIcon(protoKey);
    assert.ok(badRewardHtml.includes('reward-emoji-fallback'));
    assert.equal(badRewardHtml.includes('function'), false);
  }

  for (const emoji of Object.keys(REWARD_EMOJI_TO_ICON)) {
    const rewardSvg = renderRewardIcon(emoji, { size: 28 });
    assert.ok(rewardSvg.includes('app-icon-badge'), `Reward emoji ${emoji} should upgrade to Option C SVG badge`);
  }
  assert.equal(Object.keys(REWARD_EMOJI_TO_ICON).length, 13);
  const escapedCustom = renderRewardIcon('<script>alert(1)</script>');
  assert.ok(!escapedCustom.includes('<script>'));
  assert.ok(escapedCustom.includes('&lt;script&gt;'));

  // Verify all 3 Kanji detail inspector layouts render cleanly
  const htmlSide = renderParentKanjiCoverageView(cov, {
    activeGrade: 1,
    layout: 'weak-first-triage',
    detailStyle: 'side-panel',
    selectedChar: null,
  });
  assert.ok(htmlSide.includes('data-testid="pk-detail-side-panel"'));
  assert.ok(htmlSide.includes('data-testid="pk-inspector-empty"'));

  const htmlInlineWeak = renderParentKanjiCoverageView(cov, {
    activeGrade: 1,
    layout: 'weak-first-triage',
    detailStyle: 'inline-section',
    selectedChar: '山',
    selectedSection: 'weak',
  });
  assert.ok(htmlInlineWeak.includes('data-testid="pk-inline-inspector" data-section="weak"'));
  assert.ok(htmlInlineWeak.includes('data-testid="pk-close-inspector"'));

  const htmlModal = renderParentKanjiCoverageView(cov, {
    activeGrade: 1,
    layout: 'weak-first-triage',
    detailStyle: 'center-modal',
    selectedChar: '山',
  });
  assert.ok(htmlModal.includes('data-testid="pk-detail-center-modal"'));
  assert.ok(htmlModal.includes('role="dialog"'));
});
