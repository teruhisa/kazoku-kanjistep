/**
 * Single-responsibility domain module: Companion Buddy Presenter.
 *
 * Pure declarative SDUI state for kid-friendly companion modes:
 *  - 'none'  : Classic clean study view
 *  - 'cat'   : ぽっちゃりねこ (Chubby cute cat)
 *  - 'corgi' : あかしろコーギー (Red & white Pembroke Welsh Corgi)
 *
 * All Japanese companion copy is written in elementary-friendly phrasing with
 * optional `{漢字|ふりがな}` annotations so Grade 1–6 kids never hit unreadable
 * upper-grade kanji (e.g. `応援` -> `おうえん`), and completion cheer adapts to
 * score tier (`skipped_all` | `effort` | `hanamaru`).
 */

import { stripFuriganaAnnotations } from './uiFurigana.js';
import { getEquippedCostumeId } from './mascotWardrobe.js';

export const COMPANION_MODES = Object.freeze(['none', 'cat', 'corgi']);
export const DEFAULT_COMPANION_MODE = 'cat';

const COMPANION_MODE_SET = new Set(COMPANION_MODES);

export const AVAILABLE_COMPANION_MODES = Object.freeze([
  Object.freeze({ id: 'none', labelJa: 'なし', labelEn: 'Classic', icon: '📘' }),
  Object.freeze({ id: 'cat', labelJa: 'もこ', labelEn: 'Moko', icon: '🐱' }),
  Object.freeze({ id: 'corgi', labelJa: 'こむぎ', labelEn: 'Komugi', icon: '🐶' }),
]);

export function isValidCompanionMode(value) {
  return typeof value === 'string' && COMPANION_MODE_SET.has(value);
}

export function sanitizeCompanionMode(value) {
  return isValidCompanionMode(value) ? value : DEFAULT_COMPANION_MODE;
}

export function resolveCompletionTier(session) {
  if (!session?.finished) return null;
  const total = Math.max(1, Array.isArray(session.queueSteps) ? session.queueSteps.length : session.queueItemIds?.length || 1);
  const answered = session.answeredCount || 0;
  const clean = session.cleanCorrectCount || 0;
  const skipped = session.skipCount || 0;
  if (answered === 0 && skipped > 0) return 'skipped_all';
  if (answered === 0 && skipped === 0) return 'hanamaru';
  if (clean >= Math.ceil(total * 0.7)) return 'hanamaru';
  return 'effort';
}

function resolveMood({ session, card }) {
  if (session?.finished) {
    const tier = resolveCompletionTier(session);
    return tier === 'skipped_all' ? 'encourage' : 'celebrate';
  }
  const status = card?.attempt?.status || 'pending';
  if (status === 'correct') return 'celebrate';
  if (status === 'incorrect' || status === 'gave_up') return 'encourage';
  if (card?.hint?.visible || card?.attempt?.choiceHintVisible) return 'hint';
  return 'study';
}

const CAT_SPEECH = Object.freeze({
  home: {
    ja: 'きょうも いっしょに かんじを れんしゅうするにゃ〜！',
    en: "Ready to practice kanji together today, meow!",
  },
  home_limit_reached: {
    ja: 'きょうの 4かい ぜんぶ がんばったにゃ！また あしたにゃ〜！',
    en: "You finished all 4 sessions today! See you tomorrow, meow!",
  },
  study_reading: {
    ja: 'きょうも いっしょに よんでみるにゃ〜！',
    en: "Let's read this sentence together, meow!",
  },
  study_writing: {
    ja: 'ますの なかに ゆっくり かいてみるにゃ！',
    en: 'Draw slowly inside the 4×4 squares, meow!',
  },
  hint: {
    ja: 'ヒントを みて ひらめいたかにゃ？',
    en: 'Did the hint spark an idea, meow?',
  },
  encourage_incorrect: {
    ja: 'だいじょうぶにゃ！もういっかい チャレンジにゃ！',
    en: "It's okay, meow! Let's try one more time!",
  },
  encourage_gave_up_reading: {
    ja: 'こたえを いっしょに おぼえるにゃ！つぎは よめるにゃ！',
    en: "Let's remember this reading together — you'll get it next time, meow!",
  },
  encourage_gave_up_writing: {
    ja: 'かきじゅんを みて なぞって おぼえるにゃ！',
    en: "Let's watch the stroke order and trace together, meow!",
  },
  celebrate: {
    ja: 'すごいすごい！はなまる だいにゃ〜！',
    en: 'Pawsome job! Purr-fect hanamaru, meow!',
  },
  complete_hanamaru: {
    ja: 'ぜんぶ がんばったにゃ！おやつタイムにゃ〜！',
    en: 'You aced the set! Treat time, meow!',
  },
  complete_effort: {
    ja: 'よく がんばったにゃ！れんしゅうリストも いっしょに やろうにゃ！',
    en: "Nice effort, meow! Let's review the tricky ones together!",
  },
  complete_skipped_all: {
    ja: 'つぎは いっしょに すこしずつ チャレンジしてみるにゃ！',
    en: "Let's try answering a few together next time, meow!",
  },
});

const CORGI_SPEECH = Object.freeze({
  home: {
    ja: 'しっぽフリフリ！きょうも かんじに チャレンジだワン！',
    en: "Tail wagging! Let's take on today's kanji, woof!",
  },
  home_limit_reached: {
    ja: 'きょうの 4かい クリアだワン！ゆっくり やすんで また あしたワン！',
    en: "All 4 sessions done today, woof! Rest up and see you tomorrow!",
  },
  study_reading: {
    ja: 'げんきに よんでみようワン！おうえんしてるワン！',
    en: "Let's read it together! I'm cheering for you, woof!",
  },
  study_writing: {
    ja: 'しっぽフリフリ！ますに じょうずに かけるワン！',
    en: 'Tail wagging! You can write it neatly in the grid, woof!',
  },
  hint: {
    ja: 'ヒントはっけん！これで バッチリだワン！',
    en: 'Hint spotted! You totally got this, woof!',
  },
  encourage_incorrect: {
    ja: 'どんまいワン！つぎは きっと できるワン！',
    en: "Don't worry, woof! You'll nail it next try!",
  },
  encourage_gave_up_reading: {
    ja: 'よみかたを おぼえたワン！つぎは バッチリだワン！',
    en: "Now we know the reading! You'll nail it next time, woof!",
  },
  encourage_gave_up_writing: {
    ja: '{お手本|おてほん}を {見|み}て いっしょに なぞってみるワン！',
    en: "Let's watch the strokes and trace together, woof!",
  },
  celebrate: {
    ja: 'やったワン！すっごく じょうずだワン！！',
    en: 'Woof-hoo! Super awesome job!!',
  },
  complete_hanamaru: {
    ja: 'ぜんぶクリアだワン！いっしょに おさんぽいこうワン！',
    en: 'All done, woof! Time for a victory walk!',
  },
  complete_effort: {
    ja: 'がんばったワン！つぎは もっと できそうだワン！',
    en: "Great effort, woof! You'll get even more next round!",
  },
  complete_skipped_all: {
    ja: 'スキップが おおかったワン！こんどは いっしょに といてみようワン！',
    en: "Looks like we skipped them all — let's try a few together, woof!",
  },
});

function pickSpeech(table, { session, card, mode }) {
  if (session?.finished) {
    const tier = resolveCompletionTier(session);
    if (tier === 'skipped_all') return table.complete_skipped_all;
    if (tier === 'effort') return table.complete_effort;
    return table.complete_hanamaru;
  }
  const status = card?.attempt?.status || 'pending';
  if (status === 'correct') return table.celebrate;
  if (status === 'gave_up') {
    return mode === 'writing' ? table.encourage_gave_up_writing : table.encourage_gave_up_reading;
  }
  if (status === 'incorrect') return table.encourage_incorrect;
  if (card?.hint?.visible || card?.attempt?.choiceHintVisible) return table.hint;
  return mode === 'writing' ? table.study_writing : table.study_reading;
}

export function buildCompanionPayload(
  state,
  { session = null, card = null, dailyLimitReached = false } = {}
) {
  const companionMode = sanitizeCompanionMode(state?.companionMode);
  const costumeId = getEquippedCostumeId(state?.wardrobe, companionMode);
  const mood = resolveMood({ session, card });
  const homeMood = dailyLimitReached ? 'celebrate' : 'study';
  const studyMode = state?.mode === 'writing' ? 'writing' : 'reading';

  if (companionMode === 'cat') {
    const speech = pickSpeech(CAT_SPEECH, { session, card, mode: studyMode });
    const homeSpeech = dailyLimitReached ? CAT_SPEECH.home_limit_reached : CAT_SPEECH.home;
    const petJa = 'ごろごろ〜♪ がんばってて えらいにゃ！';
    return {
      mode: 'cat',
      costumeId,
      active: true,
      mood,
      homeMood,
      nameJa: 'もちねこ',
      nameEn: 'Chubby Cat',
      speechJa: stripFuriganaAnnotations(speech.ja),
      speechJaAnnotated: speech.ja,
      speechEn: speech.en,
      homeSpeechJa: stripFuriganaAnnotations(homeSpeech.ja),
      homeSpeechJaAnnotated: homeSpeech.ja,
      homeSpeechEn: homeSpeech.en,
      petCheerJa: stripFuriganaAnnotations(petJa),
      petCheerJaAnnotated: petJa,
      petCheerEn: 'Purr purr~ ♪ You are doing great, meow!',
      stampKind: 'cat_paw',
      availableModes: AVAILABLE_COMPANION_MODES,
    };
  }

  if (companionMode === 'corgi') {
    const speech = pickSpeech(CORGI_SPEECH, { session, card, mode: studyMode });
    const homeSpeech = dailyLimitReached ? CORGI_SPEECH.home_limit_reached : CORGI_SPEECH.home;
    const petJa = 'わふっ♪ なでてくれて うれしいワン！';
    return {
      mode: 'corgi',
      costumeId,
      active: true,
      mood,
      homeMood,
      nameJa: 'あかしろコーギー',
      nameEn: 'Red & White Corgi',
      speechJa: stripFuriganaAnnotations(speech.ja),
      speechJaAnnotated: speech.ja,
      speechEn: speech.en,
      homeSpeechJa: stripFuriganaAnnotations(homeSpeech.ja),
      homeSpeechJaAnnotated: homeSpeech.ja,
      homeSpeechEn: homeSpeech.en,
      petCheerJa: stripFuriganaAnnotations(petJa),
      petCheerJaAnnotated: petJa,
      petCheerEn: 'Arf! ♪ Happy tail wags, keep going, woof!',
      stampKind: 'corgi_paw',
      availableModes: AVAILABLE_COMPANION_MODES,
    };
  }

  return {
    mode: 'none',
    costumeId: 'default',
    active: false,
    mood: 'study',
    homeMood: 'study',
    nameJa: 'なし',
    nameEn: 'Classic',
    speechJa: '',
    speechJaAnnotated: '',
    speechEn: '',
    homeSpeechJa: '',
    homeSpeechJaAnnotated: '',
    homeSpeechEn: '',
    petCheerJa: '',
    petCheerJaAnnotated: '',
    petCheerEn: '',
    stampKind: 'hanamaru',
    availableModes: AVAILABLE_COMPANION_MODES,
  };
}
