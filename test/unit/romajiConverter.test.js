import test from 'node:test';
import assert from 'node:assert/strict';
import { CURRICULUM_ITEMS } from '../../src/data/curriculumItems.js';
import { getReadingPromptForItem } from '../../src/domain/curriculum.js';
import { containsRomaji, romajiToHiragana } from '../../src/domain/romajiConverter.js';
import {
  createInitialAppState,
  normalizeJapaneseReading,
  submitReadingAnswer,
} from '../../src/domain/sessionEngine.js';

// Common romaji variants for EVERY SINGLE ONE of the 72 curriculum items (Grades 1–6)
const ALL_72_CURRICULUM_ROMAJI = Object.freeze({
  'g1-01': ['gakkou', 'GAKKOU', 'ga kkou'],
  'g1-02': ['sensei', 'sennsei'],
  'g1-03': ['hanabi'],
  'g1-04': ['yamakawa'],
  'g1-05': ['aozora'],
  'g1-06': ['tenki', 'tennki'],
  'g1-07': ['shinrin', 'sinrin', 'shinnrinn'],
  'g1-08': ['migite'],
  'g1-09': ['shiratama', 'siratama'],
  'g1-10': ['koinu'],
  'g1-11': ['iriguchi', 'iriguti'],
  'g1-12': ['ichinen', 'itinen', 'ichinenn'],

  'g2-01': ['mainichi', 'mainiti'],
  'g2-02': ['genki', 'gennki'],
  'g2-03': ['jikan', 'zikan', 'jikann'],
  'g2-04': ['haru'], // readingOverride for 春夏 -> 春 (はる)
  'g2-05': ['tosho', 'tosyo'],
  'g2-06': ['tomo'], // 友 (とも)
  'g2-07': ['kouen', 'kouenn'],
  'g2-08': ['sansuu', 'sannsuu'],
  'g2-09': ['umikaze'],
  'g2-10': ['hoshizora', 'hosizora'], // 星空 (ほしぞら)
  'g2-11': ['shinbun', 'shimbun', 'sinbun', 'simbun'],
  'g2-12': ['yukiguni'],

  'g3-01': ['toshokan', 'tosyokan', 'toshokann'],
  'g3-02': ['undou', 'unndou'],
  'g3-03': ['kenkyuu', 'kennkyuu'],
  'g3-04': ['happyou'],
  'g3-05': ['sekai'],
  'g3-06': ['ekichou', 'ekityou'],
  'g3-07': ['benkyou', 'bennkyou'],
  'g3-08': ['hashi', 'hasi'],
  'g3-09': ['mondai', 'monndai'],
  'g3-10': ['doubutsu', 'doubutu'],
  'g3-11': ['taiyou'],
  'g3-12': ['ryokou'],

  'g4-01': ['shizen', 'sizen', 'shizenn'],
  'g4-02': ['kibou'],
  'g4-03': ['kisetsu', 'kisetu'],
  'g4-04': ['kansatsu', 'kansatu', 'kannsatsu'],
  'g4-05': ['oosaka'],
  'g4-06': ['okinawa'],
  'g4-07': ['jikken', 'zikken', 'jikkenn'],
  'g4-08': ['kenkou', 'kennkou'],
  'g4-09': ['doryoku'],
  'g4-10': ['kyouryoku'],
  'g4-11': ['yuuki'],
  'g4-12': ['sotsugyou', 'sotugyou'],

  'g5-01': ['shitsumon', 'situmon', 'shitsumonn'],
  'g5-02': ['rekishi', 'rekisi'],
  'g5-03': ['boueki'],
  'g5-04': ['sekinin', 'sekininn'],
  'g5-05': ['bousai'],
  'g5-06': ['jouhou', 'zyouhou', 'jyouhou'],
  'g5-07': ['chishiki', 'tisiki'],
  'g5-08': ['junbi', 'jumbi', 'zyunbi', 'jyunbi'],
  'g5-09': ['kouzou'],
  'g5-10': ['hogo'],
  'g5-11': ['kansha', 'kansya', 'kannsha'],
  'g5-12': ['kisoku'],

  'g6-01': ['kenpou', 'kempou', 'kennpou'],
  'g6-02': ['sonkei', 'sonnkei'],
  'g6-03': ['uchuu', 'utyuu'],
  'g6-04': ['souzou'],
  'g6-05': ['himitsu', 'himitu'],
  'g6-06': ['kenri', 'kennri'],
  'g6-07': ['shourai', 'syourai'],
  'g6-08': ['roudoku'],
  'g6-09': ['takaramono'],
  'g6-10': ['tanken', 'tannken'],
  'g6-11': ['suiri'],
  'g6-12': ['haiku'],
});

test('QA-010: romajiToHiragana converts common romaji spellings for core 72 items and all expanded items use pure hiragana readings', () => {
  assert.ok(CURRICULUM_ITEMS.length >= 1068);
  assert.equal(Object.keys(ALL_72_CURRICULUM_ROMAJI).length, 72);

  const byId = new Map(CURRICULUM_ITEMS.map((item) => [item.id, item]));
  for (const [itemId, variants] of Object.entries(ALL_72_CURRICULUM_ROMAJI)) {
    const item = byId.get(itemId);
    assert.ok(item, `Missing core curriculum item ${itemId}`);
    const prompt = getReadingPromptForItem(item);
    assert.ok(Array.isArray(variants) && variants.length > 0, `Missing romaji test variants for ${item.id}`);
    for (const romaji of variants) {
      assert.equal(
        romajiToHiragana(romaji),
        prompt.expectedReading,
        `${item.id} (${item.vocab}): expected '${romaji}' -> '${prompt.expectedReading}'`
      );
    }
  }

  // Every single item in the expanded curriculum must have a valid pure-hiragana reading preserved by romajiToHiragana
  for (const item of CURRICULUM_ITEMS) {
    const prompt = getReadingPromptForItem(item);
    assert.match(
      prompt.expectedReading,
      /^[ぁ-ゖー]+$/,
      `${item.id} expectedReading must be pure hiragana: ${prompt.expectedReading}`
    );
    assert.equal(romajiToHiragana(prompt.expectedReading), prompt.expectedReading);
  }

  // Also verify base/alternate readings (しゅんか, ともだち, さんせん)
  assert.equal(romajiToHiragana('shunka'), 'しゅんか');
  assert.equal(romajiToHiragana('syunka'), 'しゅんか');
  assert.equal(romajiToHiragana('tomodachi'), 'ともだち');
  assert.equal(romajiToHiragana('tomodati'), 'ともだち');
  assert.equal(romajiToHiragana('sansen'), 'さんせん');
  assert.equal(romajiToHiragana('sannsen'), 'さんせん');
});

test('QA-010: handles Hepburn, Kunrei-shiki, Nihon-shiki, yōon, and extended kana', () => {
  // Hepburn vs Kunrei / Nihon-shiki
  assert.equal(romajiToHiragana('shi'), 'し');
  assert.equal(romajiToHiragana('si'), 'し');
  assert.equal(romajiToHiragana('chi'), 'ち');
  assert.equal(romajiToHiragana('ti'), 'ち');
  assert.equal(romajiToHiragana('tsu'), 'つ');
  assert.equal(romajiToHiragana('tu'), 'つ');
  assert.equal(romajiToHiragana('fu'), 'ふ');
  assert.equal(romajiToHiragana('hu'), 'ふ');
  assert.equal(romajiToHiragana('ji'), 'じ');
  assert.equal(romajiToHiragana('zi'), 'じ');
  assert.equal(romajiToHiragana('dzu'), 'づ');
  assert.equal(romajiToHiragana('du'), 'づ');
  assert.equal(romajiToHiragana('di'), 'ぢ');

  // Palatalized yōon
  assert.equal(romajiToHiragana('shashusho'), 'しゃしゅしょ');
  assert.equal(romajiToHiragana('syasyusyo'), 'しゃしゅしょ');
  assert.equal(romajiToHiragana('chachucho'), 'ちゃちゅちょ');
  assert.equal(romajiToHiragana('tyatyutyo'), 'ちゃちゅちょ');
  assert.equal(romajiToHiragana('jajujo'), 'じゃじゅじょ');
  assert.equal(romajiToHiragana('zyazyuzyo'), 'じゃじゅじょ');
  assert.equal(romajiToHiragana('jyajyujyo'), 'じゃじゅじょ');
  assert.equal(romajiToHiragana('kyakyukyo'), 'きゃきゅきょ');
  assert.equal(romajiToHiragana('ryogyobyopyonyohyomyo'), 'りょぎょびょぴょにょひょみょ');

  // Extended foreign-loan kana & small kana
  assert.equal(romajiToHiragana('fafifefo'), 'ふぁふぃふぇふぉ');
  assert.equal(romajiToHiragana('tsatsitsetso'), 'つぁつぃつぇつぉ');
  assert.equal(romajiToHiragana('vavivuvevo'), 'ゔぁゔぃゔゔぇゔぉ');
  assert.equal(romajiToHiragana('xtu'), 'っ');
  assert.equal(romajiToHiragana('ltsu'), 'っ');
  assert.equal(romajiToHiragana('xya'), 'ゃ');
});

test('QA-010: handles sokuon double consonants (kk/tt/pp/ss/tch) cleanly', () => {
  assert.equal(romajiToHiragana('gakkou'), 'がっこう');
  assert.equal(romajiToHiragana('happyou'), 'はっぴょう');
  assert.equal(romajiToHiragana('happyo'), 'はっぴょ');
  assert.equal(romajiToHiragana('jikken'), 'じっけん');
  assert.equal(romajiToHiragana('zikken'), 'じっけん');
  assert.equal(romajiToHiragana('matcha'), 'まっちゃ');
  assert.equal(romajiToHiragana('maccha'), 'まっちゃ');
  assert.equal(romajiToHiragana('kotchi'), 'こっち');
  assert.equal(romajiToHiragana('issho'), 'いっしょ');
  assert.equal(romajiToHiragana('ressha'), 'れっしゃ');
  assert.equal(romajiToHiragana('yottsu'), 'よっつ');
  assert.equal(romajiToHiragana('nikki'), 'にっき');
  assert.equal(romajiToHiragana('kekka'), 'けっか');
  assert.equal(romajiToHiragana('kippu'), 'きっぷ');
});

test("QA-010: handles syllabic n (n', nn, n before vowel vs consonant, and Hepburn m before b/p/m)", () => {
  // n before vowels / y forms na-row
  assert.equal(romajiToHiragana('nani'), 'なに');
  assert.equal(romajiToHiragana('inu'), 'いぬ');
  assert.equal(romajiToHiragana('neko'), 'ねこ');
  assert.equal(romajiToHiragana('nori'), 'のり');
  assert.equal(romajiToHiragana('nyuugaku'), 'にゅうがく');

  // n' forces ん before vowel or y
  assert.equal(romajiToHiragana("kan'i"), 'かんい');
  assert.equal(romajiToHiragana("shin'yuu"), 'しんゆう');
  assert.equal(romajiToHiragana("hon'ya"), 'ほんや');
  assert.equal(romajiToHiragana("gen'in"), 'げんいん');
  assert.equal(romajiToHiragana("n'a"), 'んあ');
  assert.equal(romajiToHiragana('kan’i'), 'かんい'); // iOS smart apostrophe

  // nn at end, before consonant, before vowel/y, and IME triple-n
  assert.equal(romajiToHiragana('nn'), 'ん');
  assert.equal(romajiToHiragana('honn'), 'ほん');
  assert.equal(romajiToHiragana('sennsei'), 'せんせい');
  assert.equal(romajiToHiragana('minna'), 'みんな');
  assert.equal(romajiToHiragana('minnna'), 'みんな');
  assert.equal(romajiToHiragana('konnichiha'), 'こんにちは');
  assert.equal(romajiToHiragana('konnichiwa'), 'こんにちわ');
  assert.equal(romajiToHiragana('sannen'), 'さんねん');
  assert.equal(romajiToHiragana('shinnyuu'), 'しんにゅう');

  // n before consonant or end of string
  assert.equal(romajiToHiragana('hon'), 'ほん');
  assert.equal(romajiToHiragana('tenki'), 'てんき');
  assert.equal(romajiToHiragana('shinbun'), 'しんぶん');
  assert.equal(romajiToHiragana('kenpou'), 'けんぽう');

  // Traditional Hepburn m before b/p/m
  assert.equal(romajiToHiragana('shimbun'), 'しんぶん');
  assert.equal(romajiToHiragana('kempou'), 'けんぽう');
  assert.equal(romajiToHiragana('jumbi'), 'じゅんび');
  assert.equal(romajiToHiragana('empitsu'), 'えんぴつ');
  assert.equal(romajiToHiragana('samma'), 'さんま');
  assert.equal(romajiToHiragana('hommono'), 'ほんもの');
});

test('QA-010: preserves Hiragana, converts Katakana, handles mixed input, live partial typing, and invalid input', () => {
  // Existing Hiragana untouched
  assert.equal(romajiToHiragana('がっこう'), 'がっこう');
  assert.equal(romajiToHiragana('  がっこう  '), 'がっこう');

  // Katakana to Hiragana
  assert.equal(romajiToHiragana('ガッコウ'), 'がっこう');
  assert.equal(romajiToHiragana('トショカン'), 'としょかん');

  // Mixed hiragana / katakana / romaji
  assert.equal(romajiToHiragana('がっkou'), 'がっこう');
  assert.equal(romajiToHiragana('ガッkou'), 'がっこう');
  assert.equal(romajiToHiragana('senせい'), 'せんせい');
  assert.equal(romajiToHiragana('かんji'), 'かんじ');
  assert.equal(romajiToHiragana('しんbun'), 'しんぶん');

  // Uppercase, spaces, full-width ASCII
  assert.equal(romajiToHiragana('  GAKKOU  '), 'がっこう');
  assert.equal(romajiToHiragana('ＧＡＫＫＯＵ'), 'がっこう');
  assert.equal(romajiToHiragana('ｇａｋｋｏｕ'), 'がっこう');

  // Partial live typing progression
  assert.equal(romajiToHiragana('g'), 'g');
  assert.equal(romajiToHiragana('ga'), 'が');
  assert.equal(romajiToHiragana('gak'), 'がk');
  assert.equal(romajiToHiragana('gakk'), 'がっk');
  assert.equal(romajiToHiragana('gakko'), 'がっこ');
  assert.equal(romajiToHiragana('gakkou'), 'がっこう');

  // containsRomaji helper
  assert.equal(containsRomaji('gakkou'), true);
  assert.equal(containsRomaji('がっkou'), true);
  assert.equal(containsRomaji('ｇａ'), true);
  assert.equal(containsRomaji('がっこう'), false);
  assert.equal(containsRomaji('ガッコウ'), false);
  assert.equal(containsRomaji(''), false);
  assert.equal(containsRomaji(null), false);

  // Non-string / empty inputs
  assert.equal(romajiToHiragana(''), '');
  assert.equal(romajiToHiragana('   '), '');
  assert.equal(romajiToHiragana(null), '');
  assert.equal(romajiToHiragana(undefined), '');
  assert.equal(romajiToHiragana(123), '');
});

test('QA-010: sessionEngine grades romaji, hiragana, and katakana answers identically', () => {
  assert.equal(normalizeJapaneseReading('gakkou'), 'がっこう');
  assert.equal(normalizeJapaneseReading(' ガッコウ '), 'がっこう');
  assert.equal(normalizeJapaneseReading('がっこう'), 'がっこう');

  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  state = submitReadingAnswer(state, 'gakkou');
  assert.equal(state.session.attempt.status, 'correct');
  assert.equal(state.masteredIds['reading:g1-01'], true);
  assert.equal(state.session.cleanCorrectCount, 1);

  // Grade 6 item 1: 憲法 (けんぽう) accepts both kenpou and kempou
  let g6State = createInitialAppState({ grade: 6, mode: 'reading' });
  g6State = submitReadingAnswer(g6State, 'kempou');
  assert.equal(g6State.session.attempt.status, 'correct');
  assert.equal(g6State.masteredIds['reading:g6-01'], true);
});
