import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createInitialAppState,
  submitReadingAnswer,
  submitWritingAttempt,
  skipCurrentItem,
  advanceToNextItem,
  giveUpCurrentItem,
  getCurrentSessionItem,
} from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { renderGradeAwareUiJaHtml, stripFuriganaAnnotations, toPureKanaReading } from '../../src/domain/uiFurigana.js';
import { annotatedSentenceToSsml, buildClipJobs } from '../../scripts/build-audio.mjs';
import { getStrokeDataForChar } from '../../src/domain/curriculum.js';
import { parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';

test('KID-05 & KID-16: uiFurigana renders grade-aware <ruby> for upper-grade kanji and wraps mascot endings in .jp-nowrap', () => {
  const sample = 'おしい！もういちど{考|かんが}えるか、{英語|えいご}ヒントを{見|み}てみよう。';
  assert.equal(stripFuriganaAnnotations(sample), 'おしい！もういちど考えるか、英語ヒントを見てみよう。');

  // Grade 1: 考(G2), 英語(G4) get <ruby>; 見(G1) stays plain
  const g1Html = renderGradeAwareUiJaHtml(sample, 1);
  assert.match(g1Html, /<ruby class="ui-ruby">考<rt>かんが<\/rt><\/ruby>/);
  assert.match(g1Html, /<ruby class="ui-ruby">英語<rt>えいご<\/rt><\/ruby>/);
  assert.equal(g1Html.includes('<rt>み</rt>'), false);

  // Grade 5: 考(G2), 英語(G4), 見(G1) all stay plain without <ruby>
  const g5Html = renderGradeAwareUiJaHtml(sample, 5);
  assert.equal(g5Html.includes('<ruby'), false);

  // Mascot endings wrap cleanly in .jp-nowrap so ワン！/にゃ〜！ never split mid-word
  const corgiHtml = renderGradeAwareUiJaHtml('げんきに よんでみようワン！', 1);
  assert.match(corgiHtml, /<span class="jp-nowrap">ワン！<\/span>$/);
  const catHtml = renderGradeAwareUiJaHtml('きょうも よんでみるにゃ〜！', 1);
  assert.match(catHtml, /<span class="jp-nowrap">にゃ〜！<\/span>$/);
});

test('KID-08: Reading input strips harmless punctuation, nudges English meaning without bank penalty, and flags long-vowel near misses', () => {
  const base = createInitialAppState({ grade: 1, mode: 'reading' }); // g1-01 学校 (がっこう, school)

  // 1. Typing English meaning ("school") returns non-penalizing pending nudge
  const englishRes = submitReadingAnswer(base, 'school');
  assert.equal(englishRes.session.attempt.status, 'pending');
  assert.equal(Object.keys(englishRes.learningBank).length, 0, 'English meaning nudge must NOT add to Learning Bank');
  assert.match(englishRes.session.attempt.feedbackEn, /English meaning/i);

  // 2. Missing long vowel ("gakko") gives near-miss long-vowel hint
  const nearRes = submitReadingAnswer(base, 'gakko');
  assert.equal(nearRes.session.attempt.status, 'incorrect');
  assert.match(nearRes.session.attempt.feedbackEn, /long vowel/i);
  assert.match(nearRes.session.attempt.feedbackJa, /のばす音/);

  // 3. Trailing punctuation ("gakkou!") is forgiven and accepted cleanly
  const punctRes = submitReadingAnswer(base, 'gakkou!');
  assert.equal(punctRes.session.attempt.status, 'correct');
  assert.equal(punctRes.session.cleanCorrectCount, 1);
});

test('KID-03 & KID-10: Writing fails give multi-box feedback on Try 1 (no teacher overlay), unlock Teacher Guide on Try 2, and ignore selfApproved', () => {
  const base = createInitialAppState({ grade: 1, mode: 'writing' }); // g1-01 学校
  const slash = [[{ x: 10, y: 10 }, { x: 90, y: 90 }]];

  // Try 1 fail: visual feedback mentions BOTH Box 1 & Box 2, stroke-order demo auto-opens, showTeacherOverlay stays false
  const fail1 = submitWritingAttempt(base, { boxStrokes: [slash, slash], selfApproved: true });
  assert.equal(fail1.session.attempt.status, 'incorrect');
  assert.equal(fail1.session.attempt.writingFailedAttempts, 1);
  assert.equal(fail1.session.attempt.showStrokeOrderDemo, true);
  assert.match(fail1.session.attempt.feedbackEn, /Box 1/);
  assert.match(fail1.session.attempt.feedbackEn, /Box 2/);
  assert.match(fail1.session.attempt.feedbackEn, /1 more try unlocks/i);
  const sdui1 = buildSduiPayload(fail1);
  assert.equal(sdui1.card.writingExercise.showStrokeOrderDemo, true);
  assert.equal(sdui1.card.writingExercise.triesUntilTeacherGuide, 1);
  assert.equal(sdui1.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === false), true);

  // Try 2 fail: selfApproved STILL ignored, stroke-order demo stays open, showTeacherOverlay unlocks!
  const fail2 = submitWritingAttempt(fail1, { boxStrokes: [slash, slash], selfApproved: true });
  assert.equal(fail2.session.attempt.status, 'incorrect');
  assert.equal(fail2.session.attempt.writingFailedAttempts, 2);
  assert.equal(fail2.session.attempt.showStrokeOrderDemo, true);
  assert.equal(fail2.session.attempt.writingResult.selfApproved, false);
  const sdui2 = buildSduiPayload(fail2);
  assert.equal(sdui2.card.writingExercise.showStrokeOrderDemo, true);
  assert.equal(sdui2.card.writingExercise.triesUntilTeacherGuide, 0);
  assert.equal(sdui2.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === true), true);

  // Hydration preserves writingFailedAttempts cleanly
  const hydrated = hydrateLearnerState(fail2);
  assert.equal(hydrated.session.attempt.writingFailedAttempts, 2);
});

test('KID-04, KID-07, KID-09, KID-13: Auto-resume per grade, shuffled replay, clickable practice_bank_item, and score-tiered Session Complete', () => {
  // 1. Auto-resume per grade on accidental tab switch
  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  state = advanceToNextItem(advanceToNextItem(state)); // index 2 (g1-03)
  assert.equal(state.session.currentIndex, 2);
  const itemAt2 = getCurrentSessionItem(state).id;

  state = applyCommand(state, 'select_grade', { grade: 2 });
  assert.equal(state.grade, 2);
  assert.equal(state.session.currentIndex, 0);

  state = applyCommand(state, 'select_grade', { grade: 1 });
  assert.equal(state.grade, 1);
  assert.equal(state.session.currentIndex, 2, 'Returning to Grade 1 must resume at Card 3 instead of resetting to Card 1');
  assert.equal(getCurrentSessionItem(state).id, itemAt2);

  // Hydration preserves savedSessions
  const switchedToG2 = applyCommand(state, 'select_grade', { grade: 2 });
  const hydrated = hydrateLearnerState(switchedToG2);
  const resumedG1 = applyCommand(hydrated, 'select_grade', { grade: 1 });
  assert.equal(resumedG1.session.currentIndex, 2);

  // 2. Shuffled replay produces a different order than initial deterministic order
  const freshG1 = createInitialAppState({ grade: 1, mode: 'reading' });
  const shuffledG1 = applyCommand(freshG1, 'start_session', {
    source: 'curriculum',
    shuffle: true,
    shuffleSeed: 'seed-42',
  });
  assert.equal(shuffledG1.session.queueSteps.length, freshG1.session.queueSteps.length);
  assert.notEqual(shuffledG1.session.queueSteps[0].itemId, freshG1.session.queueSteps[0].itemId);

  // 3. Clickable practice_bank_item launches reinforcement with the clicked item FIRST
  let bankState = createInitialAppState({ grade: 1, mode: 'reading' });
  bankState = giveUpCurrentItem(bankState); // g1-01
  bankState = advanceToNextItem(bankState);
  bankState = giveUpCurrentItem(bankState); // g1-02
  const focused = applyCommand(bankState, 'practice_bank_item', { itemId: 'g1-02', mode: 'reading' });
  assert.equal(focused.session.source, 'reinforcement');
  assert.equal(getCurrentSessionItem(focused).id, 'g1-02');

  // 4. Score-tiered Session Complete: skipping all 12 cards yields completionTier='skipped_all' & non-celebratory buddy mood
  let skipState = createInitialAppState({ grade: 1, mode: 'reading', companionMode: 'corgi' });
  for (let i = 0; i < 12; i += 1) {
    skipState = skipCurrentItem(skipState);
  }
  const skipSdui = buildSduiPayload(skipState);
  assert.equal(skipSdui.sessionProgress.finished, true);
  assert.equal(skipSdui.sessionProgress.completionTier, 'skipped_all');
  assert.equal(skipSdui.companion.mood, 'encourage');
  assert.equal(skipSdui.companion.speechJa.includes('おさんぽ'), false);
});

test('KID-18: Card audio payload exposes masked prefix/suffix for Reading, unmasked after answer, and build-audio SSML yomigana', () => {
  const reading = createInitialAppState({ grade: 1, mode: 'reading' });
  const sduiPending = buildSduiPayload(reading);
  assert.equal(sduiPending.card.audio.masked, true);
  assert.equal(sduiPending.card.audio.readingPrefixKana, 'まいにち、げんきに');
  assert.equal(sduiPending.card.audio.readingSuffixKana, 'へいきます。');
  assert.equal(sduiPending.card.audio.fullSentenceKana, 'まいにち、げんきにがっこうへいきます。');

  const answered = submitReadingAnswer(reading, 'gakkou');
  const sduiCorrect = buildSduiPayload(answered);
  assert.equal(sduiCorrect.card.audio.masked, false);

  const writing = createInitialAppState({ grade: 1, mode: 'writing' });
  const sduiWrite = buildSduiPayload(writing);
  assert.equal(sduiWrite.card.audio.masked, false);
  assert.ok(sduiWrite.card.audio.fullSentenceKana.includes('がっこう'));

  // Verify Google Cloud SSML yomigana generator covers all 72 items with zero raw brace leaks
  const jobs = buildClipJobs();
  assert.ok(jobs.length >= 216);
  for (const job of jobs) {
    assert.ok(job.ssml.startsWith('<speak>') && job.ssml.endsWith('</speak>'));
    assert.equal(job.ssml.includes('{'), false, `Raw brace leaked in SSML for ${job.key}`);
    assert.equal(job.ssml.includes('[['), false, `Raw bracket leaked in SSML for ${job.key}`);
  }
  const sampleSsml = annotatedSentenceToSsml('{毎日|まいにち}、[[{学校|がっこう}]]へ。');
  assert.match(sampleSsml, /<phoneme alphabet="yomigana" ph="がっこう">学校<\/phoneme>/);
  assert.equal(toPureKanaReading('{毎日|まいにち}、[[{学校|がっこう}]]へ。'), 'まいにち、がっこうへ。');
});
