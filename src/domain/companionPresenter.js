/**
 * Single-responsibility domain module: Companion Buddy Presenter.
 *
 * Pure declarative SDUI state for kid-friendly companion modes:
 *  - 'none'  : Classic clean study view
 *  - 'cat'   : ぽっちゃりねこ (Chubby cute cat)
 *  - 'corgi' : あかしろコーギー (Red & white Pembroke Welsh Corgi)
 */

export const COMPANION_MODES = Object.freeze(['none', 'cat', 'corgi']);

const COMPANION_MODE_SET = new Set(COMPANION_MODES);

export const AVAILABLE_COMPANION_MODES = Object.freeze([
  Object.freeze({ id: 'none', labelJa: '通常', labelEn: 'Classic', icon: '📘' }),
  Object.freeze({ id: 'cat', labelJa: 'ねこ', labelEn: 'Chubby Cat', icon: '🐱' }),
  Object.freeze({ id: 'corgi', labelJa: 'コーギー', labelEn: 'Corgi', icon: '🐶' }),
]);

export function isValidCompanionMode(value) {
  return typeof value === 'string' && COMPANION_MODE_SET.has(value);
}

export function sanitizeCompanionMode(value) {
  return isValidCompanionMode(value) ? value : 'none';
}

function resolveMood({ session, card }) {
  if (session?.finished) return 'celebrate';
  const status = card?.attempt?.status || 'pending';
  if (status === 'correct') return 'celebrate';
  if (status === 'incorrect' || status === 'gave_up') return 'encourage';
  if (card?.hint?.visible || card?.attempt?.choiceHintVisible) return 'hint';
  return 'study';
}

const CAT_SPEECH = Object.freeze({
  study_reading: {
    ja: 'きょうもいっしょに よんでみるにゃ〜！',
    en: "Let's read this sentence together, meow!",
  },
  study_writing: {
    ja: 'ますのなかに ゆっくり かいてみるにゃ！',
    en: 'Draw slowly inside the 4×4 squares, meow!',
  },
  hint: {
    ja: 'ヒントをみて ひらめいたかにゃ？',
    en: 'Did the hint spark an idea, meow?',
  },
  encourage_incorrect: {
    ja: 'だいじょうぶにゃ！もういっかい チャレンジにゃ！',
    en: "It's okay, meow! Let's try one more time!",
  },
  encourage_gave_up: {
    ja: 'かきじゅんを いっしょに みておぼえるにゃ！',
    en: "Let's watch the stroke order together, meow!",
  },
  celebrate: {
    ja: 'すごいすごい！はなまる だいにゃ〜！',
    en: 'Pawsome job! Purr-fect hanamaru, meow!',
  },
  complete: {
    ja: 'ぜんぶ がんばったにゃ！おやつタイムにゃ〜！',
    en: 'You finished the whole set! Treat time, meow!',
  },
});

const CORGI_SPEECH = Object.freeze({
  study_reading: {
    ja: 'げんきに よんでみようワン！応援してるワン！',
    en: "Let's read it together! I'm cheering for you, woof!",
  },
  study_writing: {
    ja: 'しっぽフリフリ！ますに じょうずに かけるワン！',
    en: 'Tail wagging! You can write it neatly in the grid, woof!',
  },
  hint: {
    ja: 'ヒントはっけん！これでバッチリだワン！',
    en: 'Hint spotted! You totally got this, woof!',
  },
  encourage_incorrect: {
    ja: 'どんまいワン！つぎはきっと できるワン！',
    en: "Don't worry, woof! You'll nail it next try!",
  },
  encourage_gave_up: {
    ja: 'お手本をみて いっしょに れんしゅうするワン！',
    en: "Let's watch the strokes and practice together, woof!",
  },
  celebrate: {
    ja: 'やったワン！すっごく じょうずだワン！！',
    en: 'Woof-hoo! Super awesome job!!',
  },
  complete: {
    ja: 'ぜんぶクリアだワン！いっしょに おさんぽいこうワン！',
    en: 'All done, woof! Time for a victory walk!',
  },
});

function pickSpeech(table, { session, card, mode }) {
  if (session?.finished) return table.complete;
  const status = card?.attempt?.status || 'pending';
  if (status === 'correct') return table.celebrate;
  if (status === 'gave_up') return table.encourage_gave_up;
  if (status === 'incorrect') return table.encourage_incorrect;
  if (card?.hint?.visible || card?.attempt?.choiceHintVisible) return table.hint;
  return mode === 'writing' ? table.study_writing : table.study_reading;
}

export function buildCompanionPayload(state, { session = null, card = null } = {}) {
  const companionMode = sanitizeCompanionMode(state?.companionMode);
  const mood = resolveMood({ session, card });
  const studyMode = state?.mode === 'writing' ? 'writing' : 'reading';

  if (companionMode === 'cat') {
    const speech = pickSpeech(CAT_SPEECH, { session, card, mode: studyMode });
    return {
      mode: 'cat',
      active: true,
      mood,
      nameJa: 'もちねこ',
      nameEn: 'Chubby Cat',
      speechJa: speech.ja,
      speechEn: speech.en,
      petCheerJa: 'ごろごろ〜♪ がんばってて えらいにゃ！',
      petCheerEn: 'Purr purr~ ♪ You are doing great, meow!',
      stampKind: 'cat_paw',
      availableModes: AVAILABLE_COMPANION_MODES,
    };
  }

  if (companionMode === 'corgi') {
    const speech = pickSpeech(CORGI_SPEECH, { session, card, mode: studyMode });
    return {
      mode: 'corgi',
      active: true,
      mood,
      nameJa: 'あかしろコーギー',
      nameEn: 'Red & White Corgi',
      speechJa: speech.ja,
      speechEn: speech.en,
      petCheerJa: 'わふっ♪ なでてくれて うれしいワン！',
      petCheerEn: 'Arf! ♪ Happy tail wags, keep going, woof!',
      stampKind: 'corgi_paw',
      availableModes: AVAILABLE_COMPANION_MODES,
    };
  }

  return {
    mode: 'none',
    active: false,
    mood: 'study',
    nameJa: '通常',
    nameEn: 'Classic',
    speechJa: '',
    speechEn: '',
    petCheerJa: '',
    petCheerEn: '',
    stampKind: 'hanamaru',
    availableModes: AVAILABLE_COMPANION_MODES,
  };
}
