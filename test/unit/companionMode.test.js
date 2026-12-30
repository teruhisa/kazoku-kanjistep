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
  assert.equal(sanitizeCompanionMode('invalid'), 'none');

  let state = createInitialAppState();
  assert.equal(state.companionMode, 'none');
  assert.equal(buildSduiPayload(state).companion.active, false);
  assert.equal(buildSduiPayload(state).companion.stampKind, 'hanamaru');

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
  assert.equal(hydratedBad.companionMode, 'none');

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
  assert.equal(unhydratedSdui.preferences.companionMode, 'none');
  assert.equal(unhydratedSdui.companion.mode, 'none');
});

test('Companion SVG generators render distinct chubby cat, red-and-white corgi, paw stamps, and sanitize invalid moods', () => {
  for (const mood of ['study', 'hint', 'encourage', 'celebrate']) {
    const catSvg = renderChubbyCatSvg(mood);
    assert.ok(catSvg.includes('companion-svg-cat'));
    assert.ok(catSvg.includes(`mood-${mood}`));
    assert.ok(catSvg.includes('ぽっちゃりねこ'));
    // Verify cat tail outline is painted before apricot fill (outer border, not center stripe)
    assert.ok(
      catSvg.indexOf('stroke="#4A342E" stroke-width="12"') < catSvg.indexOf('stroke="#E5A268" stroke-width="7.6"'),
      'Cat tail dark outline must be painted underneath apricot fill'
    );
    assert.equal(renderCompanionMascotSvg('cat', mood), catSvg);

    const corgiSvg = renderRedWhiteCorgiSvg(mood);
    assert.ok(corgiSvg.includes('companion-svg-corgi'));
    assert.ok(corgiSvg.includes(`mood-${mood}`));
    assert.ok(corgiSvg.includes('#EB8B3E'), 'Corgi SVG must include warm red-fawn coat color');
    assert.ok(corgiSvg.includes('#FFFFFF'), 'Corgi SVG must include snowy-white markings');
    assert.ok(corgiSvg.includes('あかしろコーギー'));
    assert.equal(renderCompanionMascotSvg('corgi', mood), corgiSvg);
  }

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
