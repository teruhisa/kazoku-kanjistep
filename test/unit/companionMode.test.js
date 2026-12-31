import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPANION_MODES,
  isValidCompanionMode,
  sanitizeCompanionMode,
  buildCompanionPayload,
} from '../../src/domain/companionPresenter.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import {
  renderChubbyCatSvg,
  renderRedWhiteCorgiSvg,
  renderCompanionMascotSvg,
  renderCompanionStampSvg,
} from '../../public/js/companionMascot.js';

test('Companion mode state, command dispatch, hydration, and SDUI presenter moods work across Cat & Corgi modes', () => {
  assert.deepEqual(COMPANION_MODES, ['none', 'cat', 'corgi']);
  assert.equal(isValidCompanionMode('cat'), true);
  assert.equal(isValidCompanionMode('corgi'), true);
  assert.equal(isValidCompanionMode('none'), true);
  assert.equal(isValidCompanionMode('dog'), false);
  assert.equal(isValidCompanionMode('__proto__'), false);
  assert.equal(sanitizeCompanionMode('cat'), 'cat');
  assert.equal(sanitizeCompanionMode('none'), 'none');
  assert.equal(sanitizeCompanionMode('invalid'), 'cat');

  let state = createInitialAppState();
  assert.equal(state.companionMode, 'cat');
  assert.equal(buildSduiPayload(state).companion.active, true);
  assert.equal(buildSduiPayload(state).companion.stampKind, 'cat_paw');

  // Explicitly disabling companion mode sets 'none'
  const noneState = applyCommand(state, 'set_companion_mode', { companionMode: 'none' });
  assert.equal(noneState.companionMode, 'none');
  assert.equal(buildSduiPayload(noneState).companion.active, false);
  assert.equal(buildSduiPayload(noneState).companion.stampKind, 'hanamaru');

  // Invalid companionMode throws 400
  assert.throws(
    () => applyCommand(state, 'set_companion_mode', { companionMode: 'hamster' }),
    (err) => err?.statusCode === 400
  );

  // Switch to Chubby Cat mode
  state = applyCommand(state, 'set_companion_mode', { companionMode: 'cat' });
  assert.equal(state.companionMode, 'cat');
  let sdui = buildSduiPayload(state);
  assert.equal(sdui.preferences.companionMode, 'cat');
  assert.equal(sdui.companion.active, true);
  assert.equal(sdui.companion.mode, 'cat');
  assert.equal(sdui.companion.mood, 'study');
  assert.equal(sdui.companion.stampKind, 'cat_paw');
  assert.match(sdui.companion.speechJa, /にゃ/);

  // Hint triggers 'hint' mood
  const hinted = applyCommand(state, 'activate_hint');
  assert.equal(buildSduiPayload(hinted).companion.mood, 'hint');

  // Incorrect triggers 'encourage' mood
  const wrong = applyCommand(state, 'submit_reading', { answer: 'まちがい' });
  assert.equal(buildSduiPayload(wrong).companion.mood, 'encourage');

  // Correct triggers 'celebrate' mood
  const expected = buildSduiPayload(state).card.readingExercise.expectedReading;
  const correct = applyCommand(state, 'submit_reading', { answer: expected });
  assert.equal(buildSduiPayload(correct).companion.mood, 'celebrate');

  // Switch to Red & White Corgi mode and verify hydration & reset_progress preservation
  state = applyCommand(state, 'set_companion_mode', { companionMode: 'corgi' });
  sdui = buildSduiPayload(state);
  assert.equal(sdui.companion.mode, 'corgi');
  assert.equal(sdui.companion.stampKind, 'corgi_paw');
  assert.match(sdui.companion.speechJa, /ワン/);

  const hydrated = hydrateLearnerState(state);
  assert.equal(hydrated.companionMode, 'corgi');
  const hydratedBad = hydrateLearnerState({ ...state, companionMode: 'constructor' });
  assert.equal(hydratedBad.companionMode, 'cat');

  const reset = applyCommand(state, 'reset_progress');
  assert.equal(reset.companionMode, 'corgi', 'reset_progress must preserve selected companion mode');

  // Session finished triggers celebrate mood
  const finishedPayload = buildCompanionPayload(state, { session: { finished: true }, card: null });
  assert.equal(finishedPayload.mood, 'celebrate');
  assert.match(finishedPayload.speechJa, /おさんぽ/);

  // Writing mode speech, choiceHintVisible mood, gave_up mood, and unhydrated buildSduiPayload consistency
  const writingCorgi = applyCommand(state, 'set_mode', { mode: 'writing' });
  const writingSdui = buildSduiPayload(writingCorgi);
  assert.match(writingSdui.companion.speechJa, /ます/);
  const gaveUpWriting = applyCommand(writingCorgi, 'give_up');
  assert.equal(buildSduiPayload(gaveUpWriting).companion.mood, 'encourage');
  assert.match(buildSduiPayload(gaveUpWriting).companion.speechJa, /お手本/);

  const choiceHinted = applyCommand(applyCommand(state, 'set_companion_mode', { companionMode: 'cat' }), 'activate_choice_hint');
  assert.equal(buildSduiPayload(choiceHinted).companion.mood, 'hint');

  const unhydratedSdui = buildSduiPayload({ ...state, companionMode: '__proto__' });
  assert.equal(unhydratedSdui.preferences.companionMode, 'cat');
  assert.equal(unhydratedSdui.companion.mode, 'cat');
});

test('Companion mascot renderers return Chibi SD anime sprites for cat & corgi, paw stamps, and sanitize invalid moods', () => {
  for (const mood of ['study', 'hint', 'encourage', 'celebrate']) {
    const catMarkup = renderChubbyCatSvg(mood);
    assert.ok(catMarkup.includes('companion-svg-cat'));
    assert.ok(catMarkup.includes(`mood-${mood}`));
    assert.ok(catMarkup.includes(`/assets/mascots/moko-${mood}.png`));
    assert.ok(catMarkup.includes('ぽっちゃりねこ'));
    assert.equal(renderCompanionMascotSvg('cat', mood), catMarkup);

    const corgiMarkup = renderRedWhiteCorgiSvg(mood);
    assert.ok(corgiMarkup.includes('companion-svg-corgi'));
    assert.ok(corgiMarkup.includes(`mood-${mood}`));
    assert.ok(corgiMarkup.includes(`/assets/mascots/komugi-${mood}.png`));
    assert.ok(corgiMarkup.includes('あかしろコーギー'));
    assert.equal(renderCompanionMascotSvg('corgi', mood), corgiMarkup);
  }

  // Hero/cheer alias resolves cleanly to the waving hero anime pose
  assert.ok(renderChubbyCatSvg('cheer').includes('/assets/mascots/moko-hero.png'));
  assert.ok(renderRedWhiteCorgiSvg('cheer').includes('/assets/mascots/komugi-hero.png'));

  // Invalid / XSS mood falls back safely to mood-study with zero injected markup
  const xssCat = renderChubbyCatSvg('"><script>alert(1)</script>');
  assert.ok(xssCat.includes('mood-study'));
  assert.equal(xssCat.includes('<script>'), false);
  const xssCorgi = renderRedWhiteCorgiSvg('"><img onerror=1>');
  assert.ok(xssCorgi.includes('mood-study'));
  assert.equal(xssCorgi.includes('onerror'), false);

  assert.equal(renderCompanionMascotSvg('none', 'study'), '');
  assert.ok(renderCompanionStampSvg('cat_paw').includes('companion-stamp-cat'));
  assert.ok(renderCompanionStampSvg('corgi_paw').includes('companion-stamp-corgi'));
  assert.ok(renderCompanionStampSvg('hanamaru').includes('hanamaru-stamp'));
});
