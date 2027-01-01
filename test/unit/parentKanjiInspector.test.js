import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildKanjiCoverage, buildTrackKanjiCoverage } from '../../src/domain/kanjiCoverage.js';
import { KUNYOMI_OKURIGANA_BY_ITEM_ID } from '../../src/data/kunyomiOkurigana.js';
import { getAllCurriculumItems, getAllSecondaryItems } from '../../src/domain/curriculum.js';
import { renderParentKanjiCoverageView } from '../../public/js/parentKanjiView.js';

test('kanjiCoverage precomputes consistent meaningEn on entry and all onyomi/kunyomi words across tracks', () => {
  const cov = buildKanjiCoverage({});
  const grade3 = cov.byGrade[3];
  const shu = grade3.kanji.find((k) => k.char === '主');
  assert.ok(shu, 'Grade 3 must include 主');
  assert.ok(shu.onyomiWords.length > 0);
  assert.ok(shu.kunyomiWords.length > 0);
  for (const w of [...shu.onyomiWords, ...shu.kunyomiWords]) {
    assert.equal(typeof w.meaningEn, 'string');
    assert.ok(w.meaningEn.trim().length > 0, `Missing meaningEn for word ${w.vocab}`);
  }

  // Override target item (g2-04: 春夏 -> 春) keeps entry header and kunyomi word consistent
  const haru = cov.byGrade[2].kanji.find((k) => k.char === '春');
  const g204Kun = haru.kunyomiWords.find((w) => w.itemId === 'g2-04');
  assert.ok(g204Kun);
  assert.equal(haru.meaningEn, 'spring');
  assert.equal(g204Kun.meaningEn, 'spring');

  // Verify every elementary word across Grades 1-6 has English meaning
  for (let g = 1; g <= 6; g += 1) {
    for (const k of cov.byGrade[g].kanji) {
      for (const w of [...k.onyomiWords, ...k.kunyomiWords]) {
        assert.ok(w.meaningEn && w.meaningEn.trim().length > 0, `Missing meaningEn for G${g} ${k.char}/${w.itemId}`);
      }
    }
  }

  // Verify every secondary Jōyō stage (JH1–HS) carries English meanings on all On/Kun words
  const sec = buildTrackKanjiCoverage({}, { trackId: 'mext-sec' });
  assert.deepEqual(sec.levels, ['JH1', 'JH2', 'JH3', 'HS']);
  for (const lv of sec.levels) {
    for (const k of sec.byLevel[lv].kanji) {
      for (const w of [...k.onyomiWords, ...k.kunyomiWords]) {
        assert.ok(w.meaningEn && w.meaningEn.trim().length > 0, `Missing meaningEn for ${lv} ${k.char}/${w.itemId}`);
      }
    }
  }
});

test('parent kanji detail inspector renders ruby furigana and English meanings across variants, languages, and edge cases', () => {
  const cov = buildKanjiCoverage({});

  for (const lang of ['ja', 'en']) {
    for (const detailStyle of ['center-modal', 'side-panel', 'inline-section']) {
      const html = renderParentKanjiCoverageView(cov, {
        activeGrade: 3,
        layout: 'weak-first-triage',
        detailStyle,
        selectedChar: '主',
        selectedSection: 'all',
        lang,
      });

      assert.ok(html.includes('data-testid="pk-inspector-on-words"'));
      assert.ok(html.includes('data-testid="pk-inspector-kun-words"'));
      const prefix = lang === 'en' ? 'Example: ' : '代表語：';
      assert.ok(
        html.includes(`${prefix}<ruby class="pk-word-ruby">主役<rp>(</rp><rt>しゅやく</rt><rp>)</rp></ruby>`),
        `Expected vocabLine ruby furigana for ${detailStyle}/${lang}`
      );
      assert.ok(
        html.includes('<ruby class="pk-word-ruby">主役<rp>(</rp><rt>しゅやく</rt><rp>)</rp></ruby>'),
        `Expected ruby furigana for onyomi word in ${detailStyle}/${lang}`
      );
      assert.ok(
        html.includes('<ruby class="pk-word-ruby">主<rp>(</rp><rt>おも</rt><rp>)</rp></ruby>'),
        `Expected ruby furigana for kunyomi word in ${detailStyle}/${lang}`
      );
      assert.ok(html.includes('leading role'));
      assert.ok(html.includes('main / chief'));
      assert.ok(html.includes('monarch / ruler'));
    }
  }

  // Search matches non-representative On/Kun English meanings (e.g. 'main / chief' & 'monarch' -> 主)
  const searchKun = renderParentKanjiCoverageView(cov, {
    activeGrade: 3,
    searchQuery: 'main / chief',
    lang: 'en',
  });
  assert.ok(searchKun.includes('data-char="主"'));
  const searchOn = renderParentKanjiCoverageView(cov, {
    activeGrade: 3,
    searchQuery: 'monarch',
    lang: 'en',
  });
  assert.ok(searchOn.includes('data-char="主"'));

  // Empty On/Kun fallbacks, malformed word guards, and XSS escaping
  const synthetic = {
    totals: { mextTotal: 1, inProgressCount: 0, masteredCount: 0, weakCount: 0 },
    byGrade: {
      1: {
        grade: 1,
        level: '1',
        shortJa: '小1',
        shortEn: 'G1',
        labelJa: '小学1年生',
        labelEn: 'Grade 1',
        mextTotal: 1,
        inCurriculumCount: 1,
        studiedCount: 0,
        inProgressCount: 0,
        masteredCount: 0,
        weakCount: 0,
        unseenCount: 1,
        onyomiSummary: { inPool: 0, studied: 0, mastered: 0, weak: 0 },
        kunyomiSummary: { inPool: 1, studied: 0, mastered: 0, weak: 0 },
        weakKanji: [],
        inProgressKanji: [],
        masteredKanji: [],
        kanji: [
          {
            char: '木',
            grade: 1,
            level: '1',
            status: 'unseen',
            inCurriculum: true,
            onyomiStatus: 'unseen',
            onyomiHasItems: false,
            onyomiWords: [{ vocab: '', readingJa: 'もく', meaningEn: 'ignored' }],
            kunyomiStatus: 'unseen',
            kunyomiHasItems: true,
            kunyomiWords: [{ vocab: '<script>&"', readingJa: '<き>', meaningEn: '   ' }],
            writingStatus: 'unseen',
            vocab: '木',
            readingJa: '',
            meaningEn: 'tree & wood',
          },
        ],
      },
    },
  };
  for (let g = 2; g <= 6; g += 1) {
    synthetic.byGrade[g] = { ...synthetic.byGrade[1], grade: g, level: String(g), kanji: [] };
  }

  const htmlJaEmpty = renderParentKanjiCoverageView(synthetic, {
    activeGrade: 1,
    detailStyle: 'center-modal',
    selectedChar: '木',
    lang: 'ja',
  });
  assert.ok(htmlJaEmpty.includes('収録なし'));
  assert.equal(htmlJaEmpty.includes('<script>'), false);
  assert.ok(htmlJaEmpty.includes('&lt;script&gt;&amp;&quot;'));
  assert.ok(htmlJaEmpty.includes('<rt>&lt;き&gt;</rt>'));
  assert.equal(htmlJaEmpty.includes('pk-word-en'), false);

  const htmlEnEmpty = renderParentKanjiCoverageView(synthetic, {
    activeGrade: 1,
    detailStyle: 'center-modal',
    selectedChar: '木',
    lang: 'en',
  });
  assert.ok(htmlEnEmpty.includes('Not applicable'));
});

test('parent kanji detail ruby, ledger, and tab CSS avoid clipping and preserve readable spacing', () => {
  const css = readFileSync(new URL('../../public/styles/app.css', import.meta.url), 'utf8');
  assert.match(css, /\.pk-word-ruby\s*\{[^}]*ruby-position:\s*over;/);
  assert.match(css, /\.pk-word-item\s*\{[^}]*overflow-wrap:\s*anywhere;/);
  assert.match(css, /\.pk-word-item\s*\{[^}]*padding:\s*8px 10px 6px;/);
  assert.match(css, /\.pk-inspector-vocab\s*\{[^}]*overflow-wrap:\s*anywhere;/);
  assert.match(css, /\.pk-ledger-wrap\s*\{[^}]*overflow-x:\s*auto;/);
  assert.match(css, /\.pk-inspector\.is-side \.pk-inspector-words\s*\{[^}]*gap:\s*8px;/);

  const parentHtml = readFileSync(new URL('../../public/parent.html', import.meta.url), 'utf8');
  assert.equal(/\.pp-tab-btn small\s*\{[^}]*text-overflow:\s*ellipsis;/.test(parentHtml), false);
});

test('kun-yomi okurigana renders outside ruby tags for verbs/adjectives, omits for pure nouns, and is searchable', () => {
  const allById = new Map([...getAllCurriculumItems(), ...getAllSecondaryItems()].map((x) => [x.id, x]));
  assert.ok(Object.keys(KUNYOMI_OKURIGANA_BY_ITEM_ID).length >= 900);
  for (const [id, okuri] of Object.entries(KUNYOMI_OKURIGANA_BY_ITEM_ID)) {
    const item = allById.get(id);
    assert.ok(item, `Unknown itemId in KUNYOMI_OKURIGANA_BY_ITEM_ID: ${id}`);
    assert.equal(item.readingKind, 'kun', `Expected kun item for ${id}`);
    assert.match(okuri, /^[\u3040-\u309f]+$/, `Expected pure hiragana okurigana for ${id}`);
  }

  const cov = buildKanjiCoverage({});

  // 暗 (Grade 3): 暗(くら)い dark
  const anHtml = renderParentKanjiCoverageView(cov, {
    activeGrade: 3,
    detailStyle: 'center-modal',
    selectedChar: '暗',
    lang: 'ja',
  });
  assert.ok(
    anHtml.includes('<ruby class="pk-word-ruby">暗<rp>(</rp><rt>くら</rt><rp>)</rp></ruby><span class="pk-word-okuri">い</span>'),
    'Expected 暗(くら)い with okurigana outside ruby'
  );
  assert.ok(anHtml.includes('dark'));

  // 乗 (Grade 3): 乗(の)る, 写 (Grade 3): 写(うつ)す (dictionary form, not masu-stem), 世 (Grade 3): 世(よ) (pure noun, no okurigana)
  const noruHtml = renderParentKanjiCoverageView(cov, { activeGrade: 3, selectedChar: '乗', lang: 'ja' });
  assert.ok(noruHtml.includes('<ruby class="pk-word-ruby">乗<rp>(</rp><rt>の</rt><rp>)</rp></ruby><span class="pk-word-okuri">る</span>'));

  const utsusuHtml = renderParentKanjiCoverageView(cov, { activeGrade: 3, selectedChar: '写', lang: 'ja' });
  assert.ok(utsusuHtml.includes('<ruby class="pk-word-ruby">写<rp>(</rp><rt>うつ</rt><rp>)</rp></ruby><span class="pk-word-okuri">す</span>'));

  const yoEntry = cov.byGrade[3].kanji.find((k) => k.char === '世');
  assert.equal(yoEntry.kunyomiWords[0].okurigana, '');
  const yoHtml = renderParentKanjiCoverageView(cov, { activeGrade: 3, selectedChar: '世', lang: 'ja' });
  assert.ok(yoHtml.includes('<ruby class="pk-word-ruby">世<rp>(</rp><rt>よ</rt><rp>)</rp></ruby>'));
  assert.equal(yoHtml.includes('pk-word-okuri'), false);

  // Secondary Joyo: 込 (JH1) -> 込(こ)む
  const secCov = buildTrackKanjiCoverage({}, { trackId: 'mext-sec' });
  const komuEntry = secCov.byLevel.JH1.kanji.find((k) => k.char === '込');
  assert.equal(komuEntry.kunyomiWords[0].okurigana, 'む');

  // Search by full word with okurigana (暗い and くらい) matches 暗
  const searchKanjiOkuri = renderParentKanjiCoverageView(cov, { activeGrade: 3, searchQuery: '暗い', lang: 'ja' });
  assert.ok(searchKanjiOkuri.includes('data-char="暗"'));
  const searchReadingOkuri = renderParentKanjiCoverageView(cov, { activeGrade: 3, searchQuery: 'くらい', lang: 'ja' });
  assert.ok(searchReadingOkuri.includes('data-char="暗"'));
});
