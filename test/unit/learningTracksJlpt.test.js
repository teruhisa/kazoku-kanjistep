import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  JLPT_KANJI_BY_LEVEL,
  JLPT_LEVELS,
  getJlptLevelForKanji,
} from '../../src/data/jlptKanjiCatalog.js';
import {
  DEFAULT_LEARNING_TRACK,
  formatTrackLevelBadge,
  getAllLearningTracks,
  getDefaultLearningTrackForUiLang,
  getEffectiveFuriganaGradeForTrack,
  getItemsForTrackLevel,
  getKanjiCharsForTrackLevel,
  getPriorTrackLevels,
  isValidLearningTrack,
  isValidTrackLevel,
  sanitizeLearningTrack,
  sanitizeTrackLevel,
} from '../../src/domain/learningTracks.js';
import {
  partitionTrackItemsVariant,
  selectFreshCurriculumPlan,
} from '../../src/domain/sessionPlanner.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { buildKanjiCoverage, buildTrackKanjiCoverage } from '../../src/domain/kanjiCoverage.js';
import { enforceLearnerSyncAuthority } from '../../src/domain/syncAuthority.js';
import { renderParentKanjiCoverageView } from '../../public/js/parentKanjiView.js';
import { buildCardSessionKey } from '../../public/js/cardDraftSync.js';
import { createLocalStateStore } from '../../public/js/clientStateStore.js';
import { createAppServer } from '../../src/server/createAppServer.js';

test('JLPT Catalog & Track Registry: partitions all 1,026 core kanji & 1,678 items disjointly across N5-N2', () => {
  assert.equal(DEFAULT_LEARNING_TRACK, 'mext-elem');
  assert.deepEqual(JLPT_LEVELS, ['N5', 'N4', 'N3', 'N2']);
  assert.equal(getAllLearningTracks().length, 2);

  const seenKanji = new Set();
  let totalItems = 0;
  for (const lv of JLPT_LEVELS) {
    const chars = getKanjiCharsForTrackLevel('jlpt', lv);
    assert.ok(chars.length >= 100, `JLPT ${lv} must have >= 100 kanji`);
    for (const ch of chars) {
      assert.equal(seenKanji.has(ch), false, `Duplicate kanji ${ch} across JLPT levels`);
      seenKanji.add(ch);
      assert.equal(getJlptLevelForKanji(ch), lv);
    }
    const items = getItemsForTrackLevel('jlpt', lv);
    assert.ok(items.length >= 100, `JLPT ${lv} must have >= 100 exercise items`);
    totalItems += items.length;
  }

  assert.equal(seenKanji.size, 1026);
  assert.equal(totalItems, 1678);

  assert.equal(isValidLearningTrack('mext-elem'), true);
  assert.equal(isValidLearningTrack('jlpt'), true);
  assert.equal(isValidLearningTrack('kanken'), false);
  assert.equal(sanitizeLearningTrack('invalid'), 'mext-elem');

  assert.equal(isValidTrackLevel('jlpt', 'N5'), true);
  assert.equal(isValidTrackLevel('jlpt', 'n4'), true);
  assert.equal(isValidTrackLevel('jlpt', 'N1'), false);
  assert.equal(sanitizeTrackLevel('jlpt', 'n3'), 'N3');
  assert.equal(sanitizeTrackLevel('jlpt', 'invalid'), 'N5');

  assert.deepEqual(getPriorTrackLevels('jlpt', 'N5'), []);
  assert.deepEqual(getPriorTrackLevels('jlpt', 'N4'), ['N5']);
  assert.deepEqual(getPriorTrackLevels('jlpt', 'N3'), ['N5', 'N4']);
  assert.equal(getEffectiveFuriganaGradeForTrack('jlpt', 'N5'), 1);
  assert.equal(getEffectiveFuriganaGradeForTrack('jlpt', 'N4'), 2);
  assert.equal(formatTrackLevelBadge('jlpt', 'N5', 'en'), 'JLPT N5');
  assert.equal(formatTrackLevelBadge('mext-elem', '2', 'ja'), '小学2年生');
});

test('JLPT Session Planner: guarantees zero cross-half kanji overlap across all levels and variants', () => {
  for (const lv of JLPT_LEVELS) {
    for (let v = 0; v < 6; v += 1) {
      const split = partitionTrackItemsVariant({
        trackId: 'jlpt',
        level: lv,
        variant: v,
        includeLowerGrades: true,
      });
      assert.equal(split.overlapKanji.length, 0, `JLPT ${lv} variant ${v} must have 0 kanji overlap`);
      assert.equal(split.readingItems.length, 6);
      assert.equal(split.writingItems.length, 6);
    }

    const plan = selectFreshCurriculumPlan({
      grade: 1,
      learningTrack: 'jlpt',
      trackLevel: lv,
      includeLowerGrades: false,
    });
    assert.equal(plan.queueSteps.length, 12);
    assert.equal(plan.overlapKanji.length, 0);
  }
});

test('JLPT Commands, Hydration, Sync Authority & SDUI Contract work end-to-end', () => {
  let state = createInitialAppState({ grade: 1 });
  assert.equal(state.learningTrack, 'mext-elem');
  assert.equal(state.trackLevel, '1');
  assert.equal(state.showEnglishHintOnCard, false);

  // Switch to JLPT N5 + enable English gloss on Kid cards
  state = applyCommand(state, 'select_learning_track', { trackId: 'jlpt', level: 'N5' });
  state = applyCommand(state, 'set_english_card_hint', { enabled: true });
  assert.equal(state.learningTrack, 'jlpt');
  assert.equal(state.trackLevel, 'N5');
  assert.equal(state.showEnglishHintOnCard, true);
  assert.equal(state.session.learningTrack, 'jlpt');
  assert.equal(state.session.trackLevel, 'N5');

  // Invalid track / level throws 400
  assert.throws(
    () => applyCommand(state, 'select_learning_track', { trackId: 'unknown', level: 'N5' }),
    (err) => err.statusCode === 400
  );
  assert.throws(
    () => applyCommand(state, 'select_learning_track', { trackId: 'jlpt', level: 'N9' }),
    (err) => err.statusCode === 400
  );

  // Hydration preserves JLPT track, level, and English gloss
  const hydrated = hydrateLearnerState(JSON.parse(JSON.stringify(state)));
  assert.equal(hydrated.learningTrack, 'jlpt');
  assert.equal(hydrated.trackLevel, 'N5');
  assert.equal(hydrated.showEnglishHintOnCard, true);
  assert.equal(hydrated.session.queueSteps.length, 12);

  // SDUI exposes learningTracks catalog, activeTrack, and card.showEnglishHintOnCard
  const sdui = buildSduiPayload(hydrated, { includeKanjiCoverage: true });
  assert.equal(sdui.preferences.learningTrack, 'jlpt');
  assert.equal(sdui.preferences.trackLevel, 'N5');
  assert.equal(sdui.preferences.showEnglishHintOnCard, true);
  assert.equal(sdui.activeTrack.id, 'jlpt');
  assert.equal(sdui.activeTrack.level, 'N5');
  assert.equal(sdui.learningTracks.length, 2);
  assert.equal(sdui.card.showEnglishHintOnCard, true);
  assert.ok(sdui.trackKanjiCoverage?.jlpt?.byLevel?.N5);

  // Unprivileged Kid sync cannot tamper with parent-locked learningTrack / trackLevel / English gloss
  const tamperedKidState = hydrateLearnerState({
    ...hydrated,
    learningTrack: 'mext-elem',
    trackLevel: '6',
    grade: 6,
    showEnglishHintOnCard: false,
  });
  const enforced = enforceLearnerSyncAuthority({
    incomingState: tamperedKidState,
    existingState: hydrated,
    isParentAuthorized: false,
  });
  assert.equal(enforced.adjusted, true);
  assert.equal(enforced.state.learningTrack, 'jlpt');
  assert.equal(enforced.state.trackLevel, 'N5');
  assert.equal(enforced.state.showEnglishHintOnCard, true);

  // Switching back via select_grade restores mext-elem cleanly
  const backToMext = applyCommand(hydrated, 'select_grade', { grade: 3 });
  assert.equal(backToMext.learningTrack, 'mext-elem');
  assert.equal(backToMext.trackLevel, '3');
  assert.equal(backToMext.grade, 3);

  // reset_progress preserves learningTrack, trackLevel, and showEnglishHintOnCard
  const n4State = applyCommand(hydrated, 'select_learning_track', { trackId: 'jlpt', level: 'N4' });
  const resetN4 = applyCommand(n4State, 'reset_progress', {});
  assert.equal(resetN4.learningTrack, 'jlpt');
  assert.equal(resetN4.trackLevel, 'N4');
  assert.equal(resetN4.showEnglishHintOnCard, true);

  // Home modeNote on JLPT N4 mentions JLPT N4 + N5 (NOT 小2＋小1!)
  const sduiN4 = buildSduiPayload(n4State, { includeKanjiCoverage: true });
  assert.ok(sduiN4.homeScreen.modeNoteJa.includes('JLPT N4'));
  assert.equal(sduiN4.homeScreen.modeNoteJa.includes('小2'), false);
  assert.equal(sduiN4.splitInfo.grade, 2);

  // buildCardSessionKey differentiates MEXT G1 vs JLPT N5 even on identical itemId/index
  const keyMext = buildCardSessionKey({
    ...sdui,
    preferences: { ...sdui.preferences, learningTrack: 'mext-elem', trackLevel: '1', grade: 1 },
  });
  const keyJlpt = buildCardSessionKey(sdui);
  assert.notEqual(keyMext, keyJlpt);
});

test('Shared Mastery & ParentKanjiView: JLPT coverage shares mastery with MEXT and renders N5-N2 tabs in JA/EN', () => {
  const sampleState = {
    grade: 1,
    learningTrack: 'jlpt',
    trackLevel: 'N5',
    studiedSteps: { 'reading:g1-01': true, 'writing:g1-01': true },
    masteredIds: {
      'reading:g1-01': true, // 学校 (学 on, 校 on)
      'writing:g1-01': true, // 学校 writing
    },
    learningBank: {},
  };

  const mextCov = buildKanjiCoverage(sampleState);
  const jlptCov = buildTrackKanjiCoverage(sampleState, { trackId: 'jlpt' });

  // Count invariants across all JLPT levels and totals
  for (const lv of JLPT_LEVELS) {
    const ld = jlptCov.byLevel[lv];
    assert.equal(ld.studiedCount, ld.masteredCount + ld.inProgressCount + ld.weakCount);
    assert.equal(ld.studiedCount + ld.unseenCount, ld.mextTotal);
  }
  assert.equal(
    jlptCov.totals.studiedCount,
    jlptCov.totals.masteredCount + jlptCov.totals.inProgressCount + jlptCov.totals.weakCount
  );
  assert.equal(jlptCov.totals.studiedCount + jlptCov.totals.unseenCount, 1026);

  // Shared mastery: 校 (mastered) & 学 (in-progress) reflect in BOTH MEXT G1 and JLPT N5!
  assert.equal(mextCov.byGrade[1].kanji.find((k) => k.char === '校').status, 'mastered');
  assert.equal(jlptCov.byLevel.N5.kanji.find((k) => k.char === '校').status, 'mastered');
  assert.equal(jlptCov.byLevel.N5.kanji.find((k) => k.char === '学').status, 'studied');

  const htmlEn = renderParentKanjiCoverageView(jlptCov, {
    activeLevel: 'N5',
    selectedChar: '学',
    selectedSection: 'in_progress',
    detailStyle: 'inline-section',
    lang: 'en',
  });
  assert.ok(htmlEn.includes('data-kanji-track="jlpt"'));
  assert.ok(htmlEn.includes('data-testid="pk-level-tab-N5"'));
  assert.ok(htmlEn.includes('data-testid="pk-level-tab-N4"'));
  assert.ok(htmlEn.includes('JLPT N5 (Starter)'));
  assert.ok(htmlEn.includes('JLPT N5 · In Progress'));
  assert.ok(htmlEn.includes('No tricky kanji in JLPT N5 (Starter)!'));
  assert.equal(htmlEn.includes('Grade 1'), false);

  const htmlJa = renderParentKanjiCoverageView(jlptCov, {
    activeLevel: 'N5',
    lang: 'ja',
  });
  assert.ok(htmlJa.includes('JLPT N5（入門）'));
  assert.ok(htmlJa.includes('JLPT 対象漢字'));
});

test('Language-based Track Defaults: English defaults to JLPT N5, Japanese defaults to MEXT Grade 1 (local + /api/families)', async () => {
  assert.deepEqual(getDefaultLearningTrackForUiLang('en'), { learningTrack: 'jlpt', trackLevel: 'N5' });
  assert.deepEqual(getDefaultLearningTrackForUiLang('en-US'), { learningTrack: 'jlpt', trackLevel: 'N5' });
  assert.deepEqual(getDefaultLearningTrackForUiLang('ja'), { learningTrack: 'mext-elem', trackLevel: '1' });
  assert.deepEqual(getDefaultLearningTrackForUiLang(''), { learningTrack: 'mext-elem', trackLevel: '1' });

  // Fresh local store honors defaultLearningTrack/defaultTrackLevel, but persisted state wins
  const map = new Map();
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
  const enFresh = createLocalStateStore({
    storage,
    defaultLearningTrack: 'jlpt',
    defaultTrackLevel: 'N5',
  });
  assert.equal(enFresh.getState().learningTrack, 'jlpt');
  assert.equal(enFresh.getState().trackLevel, 'N5');
  assert.equal(enFresh.hasSavedState(), false);

  // resetUnsavedDefaults updates unsaved store in-place, and becomes a no-op once state is saved
  enFresh.resetUnsavedDefaults({ defaultLearningTrack: 'mext-elem', defaultTrackLevel: '1' });
  assert.equal(enFresh.getState().learningTrack, 'mext-elem');
  assert.equal(enFresh.getState().grade, 1);
  enFresh.resetUnsavedDefaults({ defaultLearningTrack: 'jlpt', defaultTrackLevel: 'N5' });
  assert.equal(enFresh.getState().learningTrack, 'jlpt');

  // Persist an explicit MEXT Grade 3 choice -> resetUnsavedDefaults & reload must preserve MEXT Grade 3
  enFresh.setState(applyCommand(enFresh.getState(), 'select_grade', { grade: 3 }));
  enFresh.resetUnsavedDefaults({ defaultLearningTrack: 'jlpt', defaultTrackLevel: 'N5' });
  assert.equal(enFresh.getState().learningTrack, 'mext-elem');
  assert.equal(enFresh.getState().grade, 3);
  const enReloaded = createLocalStateStore({
    storage,
    defaultLearningTrack: 'jlpt',
    defaultTrackLevel: 'N5',
  });
  assert.equal(enReloaded.getState().learningTrack, 'mext-elem');
  assert.equal(enReloaded.getState().grade, 3);

  // HTTP POST /api/families: EN seeds JLPT N5, JA defaults to MEXT
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-track-lang-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const enRes = await fetch(`${base}/api/families`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uiLang: 'en' }),
    });
    assert.equal(enRes.status, 201);
    const enFam = await enRes.json();
    const enSyncRes = await fetch(`${base}/api/f/${enFam.familyId}/learner-sync`);
    assert.equal(enSyncRes.status, 200);
    const enSync = await enSyncRes.json();
    assert.equal(enSync.hasData, true);
    assert.equal(enSync.revision, 1);
    assert.equal(enSync.state.learningTrack, 'jlpt');
    assert.equal(enSync.state.trackLevel, 'N5');

    const jaRes = await fetch(`${base}/api/families`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uiLang: 'ja' }),
    });
    assert.equal(jaRes.status, 201);
    const jaFam = await jaRes.json();
    const jaSyncRes = await fetch(`${base}/api/f/${jaFam.familyId}/learner-sync`);
    assert.equal(jaSyncRes.status, 200);
    const jaSync = await jaSyncRes.json();
    assert.equal(jaSync.hasData, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
