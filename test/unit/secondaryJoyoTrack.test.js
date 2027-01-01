import test from 'node:test';
import assert from 'node:assert/strict';

import mextGrades from '../../src/data/mextGrades.js';
import {
  SECONDARY_KANJI_BY_STAGE,
  SECONDARY_STAGES,
  getSecondaryStageForKanji,
} from '../../src/data/secondaryJoyoCatalog.js';
import { SECONDARY_CURRICULUM_ITEMS } from '../../src/data/secondaryJoyoItems.js';
import {
  getItemById,
  getMextDatasetMeta,
  getReadingPromptForItem,
  getStrokeDataForChar,
  getWritingTargetsForItem,
} from '../../src/domain/curriculum.js';
import {
  formatTrackLevelBadge,
  getEffectiveFuriganaGradeForTrack,
  getItemsForTrackLevel,
  getKanjiCharsForTrackLevel,
  getPriorTrackLevels,
  isValidLearningTrack,
  isValidTrackLevel,
  sanitizeTrackLevel,
} from '../../src/domain/learningTracks.js';
import { partitionTrackItemsVariant, selectFreshCurriculumPlan } from '../../src/domain/sessionPlanner.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { buildKanjiCoverage, buildTrackKanjiCoverage } from '../../src/domain/kanjiCoverage.js';
import { enforceLearnerSyncAuthority } from '../../src/domain/syncAuthority.js';
import { renderParentKanjiCoverageView } from '../../public/js/parentKanjiView.js';

test('Secondary Jōyō Catalog & Strokes: covers exact 1,110 secondary kanji (2,136 total Jōyō) with 100% KanjiVG strokes', () => {
  assert.deepEqual(SECONDARY_STAGES, ['JH1', 'JH2', 'JH3', 'HS']);
  assert.equal(isValidLearningTrack('mext-sec'), true);
  assert.equal(isValidTrackLevel('mext-sec', 'JH1'), true);
  assert.equal(isValidTrackLevel('mext-sec', 'hs'), true);
  assert.equal(isValidTrackLevel('mext-sec', 'N5'), false);
  assert.equal(sanitizeTrackLevel('mext-sec', 'invalid'), 'JH1');

  const elemSet = new Set(Object.keys(mextGrades.kanjiToGrade));
  const seenSec = new Set();

  for (const st of SECONDARY_STAGES) {
    const chars = getKanjiCharsForTrackLevel('mext-sec', st);
    assert.ok(chars.length >= 270, `Stage ${st} must have >= 270 kanji`);
    for (const ch of chars) {
      assert.equal(elemSet.has(ch), false, `Secondary kanji ${ch} must not overlap Elementary`);
      assert.equal(seenSec.has(ch), false, `Duplicate secondary kanji ${ch}`);
      seenSec.add(ch);
      assert.equal(getSecondaryStageForKanji(ch), st);

      const stroke = getStrokeDataForChar(ch);
      assert.ok(stroke && stroke.strokeCount >= 1, `Missing KanjiVG stroke data for ${ch}`);
      assert.equal(stroke.char, ch);
      assert.equal(stroke.viewBox, '0 0 109 109');
      assert.equal(stroke.strokes.length, stroke.strokeCount);
    }
    const items = getItemsForTrackLevel('mext-sec', st);
    assert.ok(items.length >= 270, `Stage ${st} must have >= 270 practice items`);
  }

  assert.equal(seenSec.size, 1110);
  assert.equal(elemSet.size + seenSec.size, 2136);

  const meta = getMextDatasetMeta();
  assert.equal(meta.totalElementaryKanji, 1026);
  assert.equal(meta.secondaryKanjiCount, 1110);
  assert.equal(meta.totalJoyoKanji, 2136);
  assert.equal(meta.totalStrokeCharacterCount, 2136);

  assert.deepEqual(getPriorTrackLevels('mext-sec', 'JH1'), []);
  assert.deepEqual(getPriorTrackLevels('mext-sec', 'JH2'), ['JH1']);
  assert.deepEqual(getPriorTrackLevels('mext-sec', 'HS'), ['JH1', 'JH2', 'JH3']);
  assert.equal(getEffectiveFuriganaGradeForTrack('mext-sec', 'HS'), 6);
  assert.equal(formatTrackLevelBadge('mext-sec', 'JH1', 'ja'), '中1');
  assert.equal(formatTrackLevelBadge('mext-sec', 'HS', 'en'), 'HS');
});

test('Secondary Jōyō Planner: guarantees zero kanji overlap and valid writing targets across JH1-HS', () => {
  assert.ok(SECONDARY_CURRICULUM_ITEMS.length >= 1800);
  for (const st of SECONDARY_STAGES) {
    for (let v = 0; v < 5; v += 1) {
      const split = partitionTrackItemsVariant({
        trackId: 'mext-sec',
        level: st,
        variant: v,
        includeLowerGrades: true,
      });
      assert.equal(split.overlapKanji.length, 0, `mext-sec ${st} v${v} must have 0 kanji overlap`);
      assert.equal(split.readingItems.length, 6);
      assert.equal(split.writingItems.length, 6);
    }

    const plan = selectFreshCurriculumPlan({
      grade: 6,
      learningTrack: 'mext-sec',
      trackLevel: st,
      includeLowerGrades: true,
    });
    assert.equal(plan.queueSteps.length, 12);
    for (const step of plan.queueSteps) {
      const it = getItemById(step.itemId);
      assert.ok(it, `Secondary item ${step.itemId} must resolve via getItemById`);
      const targets = getWritingTargetsForItem(it);
      assert.ok(targets.length >= 1);
      for (const t of targets) {
        assert.ok(t.strokes && t.strokes.strokeCount >= 1, `Writing target ${t.char} must have KanjiVG strokes`);
      }
    }
  }
});

test('Secondary Jōyō End-to-End: commands, hydration, sync authority, SDUI, coverage & ParentKanjiView', () => {
  let state = createInitialAppState({ grade: 1 });
  state = applyCommand(state, 'select_learning_track', { trackId: 'mext-sec', level: 'JH2' });
  assert.equal(state.learningTrack, 'mext-sec');
  assert.equal(state.trackLevel, 'JH2');
  assert.equal(state.grade, 6);
  assert.equal(state.session.learningTrack, 'mext-sec');
  assert.equal(state.session.trackLevel, 'JH2');

  // Hydration preserves mext-sec session cleanly
  const hydrated = hydrateLearnerState(JSON.parse(JSON.stringify(state)));
  assert.equal(hydrated.learningTrack, 'mext-sec');
  assert.equal(hydrated.trackLevel, 'JH2');
  assert.equal(hydrated.session.queueSteps.length, 12);

  // Sync authority protects parent-locked mext-sec against unprivileged kid tampering
  const tampered = hydrateLearnerState({ ...hydrated, learningTrack: 'mext-elem', trackLevel: '1', grade: 1 });
  const enforced = enforceLearnerSyncAuthority({
    incomingState: tampered,
    existingState: hydrated,
    isParentAuthorized: false,
  });
  assert.equal(enforced.adjusted, true);
  assert.equal(enforced.state.learningTrack, 'mext-sec');
  assert.equal(enforced.state.trackLevel, 'JH2');

  // SDUI exposes mext-sec track coverage + clean secondary home note (no 小6＋小1〜5 leak!)
  const sdui = buildSduiPayload(hydrated, { includeKanjiCoverage: true });
  assert.equal(sdui.activeTrack.id, 'mext-sec');
  assert.equal(sdui.activeTrack.level, 'JH2');
  assert.ok(sdui.homeScreen.modeNoteJa.includes('中2'));
  assert.equal(sdui.homeScreen.modeNoteJa.includes('小6'), false);
  assert.ok(sdui.trackKanjiCoverage?.['mext-sec']?.byLevel?.HS);

  // Coverage invariants & ParentKanjiView rendering for mext-sec in JA & EN
  const firstItem = getItemsForTrackLevel('mext-sec', 'JH1')[0];
  const sampleChar = firstItem.targetKanji[0];
  const secCov = buildTrackKanjiCoverage(
    {
      ...hydrated,
      studiedSteps: { [`reading:${firstItem.id}`]: true },
      masteredIds: { [`reading:${firstItem.id}`]: true },
      learningBank: {},
    },
    { trackId: 'mext-sec' }
  );
  assert.equal(secCov.totals.mextTotal, 1110);
  assert.equal(
    secCov.totals.studiedCount,
    secCov.totals.masteredCount + secCov.totals.inProgressCount + secCov.totals.weakCount
  );
  assert.equal(secCov.totals.studiedCount + secCov.totals.unseenCount, 1110);

  const htmlJa = renderParentKanjiCoverageView(secCov, {
    activeLevel: 'JH1',
    selectedChar: sampleChar,
    detailStyle: 'inline-section',
    selectedSection: 'all',
    lang: 'ja',
  });
  assert.ok(htmlJa.includes('data-kanji-track="mext-sec"'));
  assert.ok(htmlJa.includes('data-testid="pk-level-tab-JH1"'));
  assert.ok(htmlJa.includes('data-testid="pk-level-tab-HS"'));
  assert.ok(htmlJa.includes('中学・高校 常用漢字'));

  const htmlEn = renderParentKanjiCoverageView(secCov, {
    activeLevel: 'HS',
    lang: 'en',
  });
  assert.ok(htmlEn.includes('Mid &amp; High Jōyō') || htmlEn.includes('Mid & High Jōyō'));
  assert.ok(htmlEn.includes('High School (Full Jōyō)'));
  assert.ok(htmlEn.includes('No tricky kanji in High School (Full Jōyō)!'));
});

test('Secondary Jōyō Full-Dataset Integrity: all 1,844 items have valid strokes, sentences, distractors, and glosses', () => {
  assert.equal(SECONDARY_CURRICULUM_ITEMS.length, 1844);
  const KANJI_RE = /[\u4e00-\u9faf\u3400-\u4dbf]/;

  for (const it of SECONDARY_CURRICULUM_ITEMS) {
    assert.equal(it.grade, 7);
    assert.equal(it.trackId, 'mext-sec');
    assert.ok(SECONDARY_STAGES.includes(it.stage), `Invalid stage ${it.stage} on ${it.id}`);

    const wt = getWritingTargetsForItem(it);
    assert.ok(wt.length >= 1, `No writing targets on ${it.id}`);
    for (const t of wt) {
      assert.ok(
        t.strokes && t.strokes.strokeCount >= 1,
        `Missing KanjiVG strokes for partner/target char ${t.char} in ${it.id} (${it.vocab})`
      );
    }

    const rp = getReadingPromptForItem(it);
    assert.ok(rp && rp.expectedReading, `Missing reading prompt on ${it.id}`);

    const wMatches = [...it.writingSentence.matchAll(/\[\[\{([^{}|]+)\|([^{}]+)\}\]\]/g)];
    assert.ok(wMatches.length >= 1, `Missing writing [[{...}]] on ${it.id}`);
    const wKanji = [...wMatches.map((m) => m[1]).join('')].filter((c) => KANJI_RE.test(c));
    assert.equal(wKanji.length, wt.length, `Writing target length mismatch on ${it.id}`);

    assert.ok(
      Array.isArray(it.distractorReadings) &&
        it.distractorReadings.length >= 3 &&
        !it.distractorReadings.includes(it.reading),
      `Invalid distractors on ${it.id}`
    );

    const en = String(it.vocabMeaningEn || '');
    const opens = (en.match(/\(/g) || []).length;
    const closes = (en.match(/\)/g) || []).length;
    assert.ok(en.length > 0, `Empty vocabMeaningEn on ${it.id}`);
    assert.equal(opens, closes, `Unbalanced parentheses in vocabMeaningEn on ${it.id}: ${en}`);
    assert.equal(/\s$/.test(en), false, `Trailing whitespace in vocabMeaningEn on ${it.id}`);
    assert.equal(/[,;:(]$/.test(en), false, `Truncated punctuation in vocabMeaningEn on ${it.id}: ${en}`);
  }
});

test('Secondary Jōyō Regressions: no 小7/小学7年 leaks, Elementary coverage isolation, and cross-track savedSessions guard', () => {
  let state = createInitialAppState({ grade: 1 });
  state = applyCommand(state, 'select_learning_track', { trackId: 'mext-sec', level: 'HS' });

  // Trigger a Learning Bank entry on a Secondary item via give_up
  const firstStepItemId = state.session.queueSteps[0].itemId;
  state = applyCommand(state, 'give_up', {});
  const sdui = buildSduiPayload(state, { includeKanjiCoverage: true });

  // Card labels & kanjiNotes must never leak 小7 or 小学7年
  assert.ok(sdui.card);
  assert.equal(sdui.card.itemGradeLabelJa.includes('7'), false);
  for (const n of sdui.card.kanjiNotes) {
    assert.ok(n.gradeLabelJa, `kanjiNote missing gradeLabelJa for ${n.char}`);
    assert.equal(n.gradeLabelJa.includes('小7'), false, `kanjiNote leaked 小7 for ${n.char}`);
  }

  // Enriched Learning Bank entries for Secondary items must show 中1-高校, never 小7
  const secBankEntry = sdui.learningBank.entries.find((e) => e.itemId === firstStepItemId);
  assert.ok(secBankEntry, 'Expected Secondary item in learningBank');
  assert.ok(['中1', '中2', '中3', '高校'].includes(secBankEntry.gradeLabelJa), `Unexpected bank label: ${secBankEntry.gradeLabelJa}`);
  assert.ok(sdui.learningBank.currentGrade.activeCount >= 1);

  // Elementary MEXT coverage stays 100% isolated (exact 1,026, 0 secondary leakage)
  const elemCov = buildKanjiCoverage(state);
  assert.equal(elemCov.totals.mextTotal, 1026);
  assert.equal(elemCov.totals.weakCount, 0);

  // Cross-track savedSessions keys like jlpt:JH1 or mext-sec:N5 are rejected during hydration
  const savedSnap = { ...state.session, currentIndex: 2, completedCount: 2, finished: false };
  const poisoned = hydrateLearnerState({
    ...JSON.parse(JSON.stringify(state)),
    savedSessions: {
      'jlpt:JH1:interleaved:A': savedSnap,
      'mext-sec:N5:interleaved:A': savedSnap,
      'mext-sec:HS:interleaved:A': savedSnap,
    },
  });
  assert.equal(Object.prototype.hasOwnProperty.call(poisoned.savedSessions, 'jlpt:JH1:interleaved:A'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(poisoned.savedSessions, 'mext-sec:N5:interleaved:A'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(poisoned.savedSessions, 'mext-sec:HS:interleaved:A'), true);
});
