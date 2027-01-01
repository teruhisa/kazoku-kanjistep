import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_UI_LANG,
  SEASONAL_EVENT_EN,
  SUPPORTED_UI_LANGS,
  UI_LANG_STORAGE_KEY,
  detectInitialUiLang,
  formatGradeLabel,
  formatGradeShort,
  formatMascotName,
  formatMonthHeading,
  formatRewardTitle,
  formatSeasonalRange,
  getSeasonalEventLabels,
  renderLanguageSwitcher,
  sanitizeUiLang,
  saveUiLang,
} from '../../public/js/i18n.js';
import { SEASONAL_EVENTS } from '../../src/domain/seasonalEvents.js';
import { renderSeasonalTopBanner } from '../../public/js/seasonalDecor.js';
import {
  APP_BUILD_COMMIT,
  APP_VERSION,
  APP_VERSION_LABEL,
  formatVersionFooterText,
} from '../../src/data/buildVersion.js';
import { buildKanjiCoverage } from '../../src/domain/kanjiCoverage.js';
import { renderParentKanjiCoverageView } from '../../public/js/parentKanjiView.js';

test('i18n: sanitizes, detects ?lang=en/ja + localStorage, and renders accessible JA/EN switcher', () => {
  assert.deepEqual(SUPPORTED_UI_LANGS, ['ja', 'en']);
  assert.equal(DEFAULT_UI_LANG, 'ja');
  assert.equal(sanitizeUiLang('en'), 'en');
  assert.equal(sanitizeUiLang('EN-US'), 'en');
  assert.equal(sanitizeUiLang('ja'), 'ja');
  assert.equal(sanitizeUiLang('fr'), 'ja');
  assert.equal(sanitizeUiLang(null), 'ja');

  const store = new Map();
  const fakeStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };

  assert.equal(detectInitialUiLang({ search: '', storage: fakeStorage }), 'ja');
  assert.equal(detectInitialUiLang({ search: '?lang=en', storage: fakeStorage }), 'en');
  assert.equal(store.get(UI_LANG_STORAGE_KEY), 'en');
  assert.equal(detectInitialUiLang({ search: '', storage: fakeStorage }), 'en');
  saveUiLang('ja', { storage: fakeStorage, syncDocument: false });
  assert.equal(detectInitialUiLang({ search: '', storage: fakeStorage }), 'ja');

  const switcherEn = renderLanguageSwitcher({ lang: 'en', testId: 'top-lang-switch' });
  assert.ok(switcherEn.includes('data-testid="top-lang-switch"'));
  assert.ok(switcherEn.includes('data-lang="en"'));
  assert.ok(switcherEn.includes('aria-pressed="true"'));
  assert.ok(switcherEn.includes('aria-pressed="false"'));
  assert.ok(switcherEn.includes('日本語'));
  assert.ok(switcherEn.includes('EN'));
});

test('i18n: formats grades, mascots, rewards, months, and covers all 12 seasonal events in English', () => {
  assert.equal(formatGradeLabel(3, 'ja'), '小学3年生');
  assert.equal(formatGradeLabel(3, 'en'), 'Grade 3');
  assert.equal(formatGradeShort(6, 'en'), 'G6');
  assert.equal(formatMascotName('cat', {}, 'en'), 'Moko (もこ)');
  assert.equal(formatMascotName('corgi', {}, 'en'), 'Komugi (こむぎ)');
  assert.equal(formatMascotName('cat', {}, 'ja'), 'もこ');
  assert.equal(formatMonthHeading(2026, 3, 'ja'), '2026年 3月');
  assert.equal(formatMonthHeading(2026, 3, 'en'), 'March 2026');

  assert.equal(
    formatRewardTitle({ titleJa: 'テレビ30ぷん', titleEn: '30 min TV time' }, 'en'),
    '30 min TV time'
  );
  assert.equal(
    formatRewardTitle({ titleJa: 'テレビ30ぷん', titleEn: '30 min TV time' }, 'ja'),
    'テレビ30ぷん'
  );
  assert.equal(formatRewardTitle({ titleJa: 'カスタムごほうび' }, 'en'), 'カスタムごほうび');
  assert.equal(formatSeasonalRange('1/1〜1/10', 'en'), '1/1–1/10');

  assert.equal(SEASONAL_EVENTS.length, 12);
  for (const ev of SEASONAL_EVENTS) {
    assert.ok(SEASONAL_EVENT_EN[ev.id], `Missing English copy for seasonal event ${ev.id}`);
    const labels = getSeasonalEventLabels(ev, 'en');
    assert.ok(labels.label.length > 0);
    assert.ok(labels.designName.length > 0);
    assert.ok(labels.shortPeriod.length > 0);

    const bannerEn = renderSeasonalTopBanner(ev, { year: 2026, lang: 'en' });
    assert.ok(bannerEn.includes('se-top-banner'), `EN banner must render for ${ev.id}`);
    assert.ok(bannerEn.includes('data-testid="seasonal-event-banner"'), `EN banner testid must render for ${ev.id}`);
    assert.equal(bannerEn.includes('undefined'), false, `EN banner must not leak undefined for ${ev.id}`);

    const bannerJa = renderSeasonalTopBanner(ev, { year: 2026, lang: 'ja' });
    assert.ok(bannerJa.includes('se-top-banner'), `JA banner must render for ${ev.id}`);
    assert.equal(bannerJa.includes('undefined'), false, `JA banner must not leak undefined for ${ev.id}`);
  }
});

test('buildVersion: exports semver + build commit and formats subtle JA/EN footer text', () => {
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+$/);
  assert.ok(APP_BUILD_COMMIT.length >= 4);
  assert.ok(APP_VERSION_LABEL.includes(`v${APP_VERSION}`));
  assert.ok(formatVersionFooterText({ lang: 'ja' }).includes(APP_VERSION));
  assert.ok(formatVersionFooterText({ lang: 'ja' }).includes(APP_BUILD_COMMIT));
  assert.ok(formatVersionFooterText({ lang: 'en' }).includes(`Version ${APP_VERSION}`));
});

test('Kanji Coverage & ParentKanjiView: distinguishes 習得途中 (In Progress) vs 完全習得 (Mastered) in JA and EN', () => {
  const cov = buildKanjiCoverage({
    grade: 1,
    studiedSteps: {
      'reading:g1-01': true,
      'writing:g1-01': true,
      'reading:g1-04': true,
      'reading:g1-02': true, // studiedSteps-only kanji (not in masteredIds or learningBank)
    },
    masteredIds: {
      // 学: On-yomi + Writing mastered, Kun-yomi (g1-exp-088) unseen => 習得途中 (In Progress)
      'reading:g1-01': true,
      'writing:g1-01': true,
      // 校: On-yomi + Writing mastered (and 校 has no Kun-yomi in G1) => 完全習得 (Mastered)
    },
    learningBank: {
      'reading:g1-04': {
        status: 'active',
        itemId: 'g1-04',
        mode: 'reading',
        wrongCount: 2,
        hintCount: 0,
        giveUpCount: 0,
        skipCount: 0,
      },
    },
  });

  const g1 = cov.byGrade[1];
  const gaku = g1.kanji.find((k) => k.char === '学');
  const kou = g1.kanji.find((k) => k.char === '校');
  const yama = g1.kanji.find((k) => k.char === '山');

  // Mathematical count invariants across Grade 1 and totals
  assert.equal(g1.studiedCount, g1.masteredCount + g1.inProgressCount + g1.weakCount);
  assert.equal(g1.studiedCount + g1.unseenCount, g1.mextTotal);
  assert.equal(
    cov.totals.studiedCount,
    cov.totals.masteredCount + cov.totals.inProgressCount + cov.totals.weakCount
  );
  assert.equal(cov.totals.studiedCount + cov.totals.unseenCount, cov.totals.mextTotal);

  assert.equal(gaku.status, 'studied');
  assert.equal(gaku.onyomiStatus, 'mastered');
  assert.equal(gaku.kunyomiStatus, 'unseen');
  assert.equal(gaku.writingStatus, 'mastered');
  assert.equal(gaku.masteredDimensionCount, 2);
  assert.equal(gaku.totalDimensionCount, 3);
  assert.ok(g1.inProgressCount >= 2, 'Includes both partially mastered 学 and studiedSteps-only kanji from g1-02');
  assert.ok(g1.inProgressKanji.some((k) => k.char === '学'));
  assert.equal(g1.masteredKanji.some((k) => k.char === '学'), false);

  // 校 has only On-yomi + Writing (no Kun-yomi in G1), so mastering reading:g1-01 + writing:g1-01 completes it!
  assert.equal(kou.kunyomiHasItems, false);
  assert.equal(kou.status, 'mastered');
  assert.ok(g1.masteredKanji.some((k) => k.char === '校'));

  assert.equal(yama.status, 'weak');

  // Layout C (reading-writing-ledger) with filter='in_progress' shows ONLY studied (習得途中) kanji
  const htmlCInProg = renderParentKanjiCoverageView(cov, {
    activeGrade: 1,
    layout: 'reading-writing-ledger',
    filter: 'in_progress',
    lang: 'en',
  });
  assert.ok(htmlCInProg.includes('data-char="学"'), 'Layout C in_progress must show 学');
  assert.equal(htmlCInProg.includes('data-char="校"'), false, 'Layout C in_progress must exclude mastered 校');
  assert.equal(htmlCInProg.includes('data-char="山"'), false, 'Layout C in_progress must exclude weak 山');

  // Japanese render includes 習得途中 section & filter pill
  const htmlJa = renderParentKanjiCoverageView(cov, {
    activeGrade: 1,
    layout: 'weak-first-triage',
    detailStyle: 'inline-section',
    selectedChar: '学',
    selectedSection: 'in_progress',
    lang: 'ja',
  });
  assert.ok(htmlJa.includes('data-testid="pk-section-in-progress"'));
  assert.ok(htmlJa.includes('data-testid="pk-filter-in_progress"'));
  assert.ok(htmlJa.includes('習得途中'));
  assert.ok(htmlJa.includes('data-testid="pk-inline-inspector" data-section="in_progress"'));

  // English render includes English headings, filter pills, and English meaning search
  const htmlEn = renderParentKanjiCoverageView(cov, {
    activeGrade: 1,
    layout: 'weak-first-triage',
    detailStyle: 'inline-section',
    selectedChar: '学',
    selectedSection: 'in_progress',
    lang: 'en',
  });
  assert.ok(htmlEn.includes('In Progress (Partially Mastered'));
  assert.ok(htmlEn.includes('Fully Mastered'));
  assert.ok(htmlEn.includes('Needs Review'));
  assert.ok(htmlEn.includes('On-yomi'));
  assert.ok(htmlEn.includes('Kun-yomi'));
  assert.ok(htmlEn.includes('Example:'));

  // Search by English meaning works in English mode
  const htmlSearchEn = renderParentKanjiCoverageView(cov, {
    activeGrade: 1,
    layout: 'weak-first-triage',
    searchQuery: 'mountain',
    lang: 'en',
  });
  assert.ok(htmlSearchEn.includes('data-char="山"'));
});
