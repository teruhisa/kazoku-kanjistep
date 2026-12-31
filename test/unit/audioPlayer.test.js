import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMaskedReadingSpeechText,
  createKanjiAudioPlayer,
  READING_MASK_SPOKEN_JA,
} from '../../public/js/audioPlayer.js';

test('buildMaskedReadingSpeechText inserts spoken まるまる cleanly at leading, middle, and trailing slots', () => {
  assert.equal(READING_MASK_SPOKEN_JA, 'まるまる');
  assert.equal(
    buildMaskedReadingSpeechText('', 'のてっぺんにのぼる'),
    'まるまる、のてっぺんにのぼる'
  );
  assert.equal(
    buildMaskedReadingSpeechText('あおい', 'がひろがる'),
    'あおい、まるまる、がひろがる'
  );
  assert.equal(
    buildMaskedReadingSpeechText('きょうのてんきは', ''),
    'きょうのてんきは、まるまる'
  );
  assert.equal(buildMaskedReadingSpeechText('', ''), 'まるまる');
});

test('speakCardAudio uses spoken まるまる utterance for masked reading sentences instead of ambiguous beep', async () => {
  const spoken = [];
  const prevWindow = globalThis.window;
  const prevUtterance = globalThis.SpeechSynthesisUtterance;
  const prevFetch = globalThis.fetch;

  class FakeUtterance {
    constructor(text) {
      this.text = text;
    }
  }

  globalThis.SpeechSynthesisUtterance = FakeUtterance;
  globalThis.window = {
    speechSynthesis: {
      getVoices: () => [],
      cancel: () => {},
      speak: (u) => {
        spoken.push(u.text);
        queueMicrotask(() => u.onend?.());
      },
    },
  };
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ clips: {} }),
  });

  try {
    const player = createKanjiAudioPlayer();
    await player.speakCardAudio({
      itemId: 'g1-01',
      mode: 'reading',
      masked: true,
      readingPrefixKana: '',
      readingSuffixKana: 'のうえにたつ',
      fullSentenceKana: 'やまのうえにたつ',
    });
    assert.deepEqual(spoken, ['まるまる、のうえにたつ']);

    spoken.length = 0;
    await player.speakCardAudio({
      itemId: 'g1-02',
      mode: 'reading',
      masked: true,
      readingPrefixKana: 'あおい',
      readingSuffixKana: 'をみる',
      fullSentenceKana: 'あおいそらをみる',
    });
    assert.deepEqual(spoken, ['あおい、まるまる、をみる']);
  } finally {
    globalThis.window = prevWindow;
    globalThis.SpeechSynthesisUtterance = prevUtterance;
    globalThis.fetch = prevFetch;
  }
});
