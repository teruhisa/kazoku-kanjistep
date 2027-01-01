import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildKanjiCoverage } from '../../src/domain/kanjiCoverage.js';
import { renderParentKanjiCoverageView } from '../../public/js/parentKanjiView.js';

function getCssBlocks(source, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|[},\\s])${escaped}(?:\\s*,[^{]*)?\\s*\\{([^}]*)\\}`, 'gm');
  const blocks = [];
  let m;
  while ((m = re.exec(source)) !== null) {
    blocks.push(m[1]);
  }
  return blocks;
}

function getMediaBlocks(source, mediaQuery) {
  const escaped = mediaQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`@media\\s*\\(${escaped}\\)\\s*\\{((?:[^{}]*|\\{[^}]*\\})*)\\}`, 'g');
  const blocks = [];
  let m;
  while ((m = re.exec(source)) !== null) {
    blocks.push(m[1]);
  }
  return blocks;
}

test('kanji list search input uses concise JA and EN placeholders, aria-labels, hidden clear button, and has-query class', () => {
  const cov = buildKanjiCoverage({});

  const htmlJa = renderParentKanjiCoverageView(cov, {
    activeGrade: 3,
    layout: 'weak-first-triage',
    lang: 'ja',
  });
  assert.ok(htmlJa.includes('placeholder="漢字・読み・英語で検索"'));
  assert.ok(htmlJa.includes('aria-label="漢字・読み・英語で検索（例：春・はる）"'));
  assert.ok(htmlJa.includes('class="pk-search-wrap"'));
  assert.match(htmlJa, /data-testid="pk-search-clear"[^>]*\bhidden\b/);

  const htmlWithQuery = renderParentKanjiCoverageView(cov, {
    activeGrade: 3,
    layout: 'weak-first-triage',
    searchQuery: '春',
    lang: 'ja',
  });
  assert.ok(htmlWithQuery.includes('class="pk-search-wrap has-query"'));
  const clearBtnMatch = htmlWithQuery.match(/<button[^>]*data-testid="pk-search-clear"[^>]*>/);
  assert.ok(clearBtnMatch);
  assert.equal(/\bhidden\b/.test(clearBtnMatch[0]), false);

  const htmlEn = renderParentKanjiCoverageView(cov, {
    activeGrade: 3,
    layout: 'weak-first-triage',
    lang: 'en',
  });
  assert.ok(htmlEn.includes('placeholder="Kanji, reading, or EN"'));
  assert.ok(htmlEn.includes('aria-label="Search kanji, reading, or English meaning (e.g. spring)"'));
});

test('search toolbar, ledger table, and parent portal inputs prevent clipping with >=44px targets and AA contrast', () => {
  const css = readFileSync(new URL('../../public/styles/app.css', import.meta.url), 'utf8');
  const cssMobile900 = getMediaBlocks(css, 'max-width: 900px').join('\n');

  assert.match(getCssBlocks(css, '.pk-filter-toolbar').join('\n'), /flex-direction\s*:\s*column\s*;/i);
  assert.match(getCssBlocks(css, '.pk-filter-pill').join('\n'), /min-height\s*:\s*44px\s*;/i);

  const searchWrap = getCssBlocks(css, '.pk-search-wrap').join('\n');
  assert.match(searchWrap, /width\s*:\s*100%\s*;/i);
  assert.match(searchWrap, /max-width\s*:\s*520px\s*;/i);

  assert.match(getCssBlocks(css, '.pk-search-input').join('\n'), /min-height\s*:\s*44px\s*;/i);
  assert.match(getCssBlocks(cssMobile900, '.pk-search-input').join('\n'), /font-size\s*:\s*16px\s*;/i);
  assert.match(
    getCssBlocks(css, '.pk-search-wrap.has-query .pk-search-input').join('\n'),
    /padding-right\s*:\s*50px\s*;/i
  );
  assert.match(getCssBlocks(css, '.pk-search-input::-webkit-search-cancel-button').join('\n'), /appearance\s*:\s*none\s*;/i);

  const searchPlaceholder = getCssBlocks(css, '.pk-search-input::placeholder').join('\n');
  assert.match(searchPlaceholder, /color\s*:\s*#64748b\s*;/i);
  assert.match(searchPlaceholder, /opacity\s*:\s*1\s*;/i);

  const searchClear = getCssBlocks(css, '.pk-search-clear').join('\n');
  assert.match(searchClear, /min-width\s*:\s*44px\s*;/i);
  assert.match(searchClear, /min-height\s*:\s*44px\s*;/i);
  assert.match(searchClear, /top\s*:\s*50%\s*;/i);
  assert.match(searchClear, /transform\s*:\s*translateY\(-50%\)\s*;/i);
  assert.match(searchClear, /place-items\s*:\s*center\s*;/i);
  assert.match(getCssBlocks(css, '.pk-search-clear[hidden]').join('\n'), /display\s*:\s*none\s*;/i);

  const ledgerWrap = getCssBlocks(css, '.pk-ledger-wrap').join('\n');
  assert.match(ledgerWrap, /overflow-x\s*:\s*auto\s*;/i);
  assert.match(ledgerWrap, /-webkit-overflow-scrolling\s*:\s*touch\s*;/i);
  assert.match(getCssBlocks(css, '.pk-ledger-head').join('\n'), /min-width\s*:\s*416px\s*;/i);
  assert.match(getCssBlocks(css, '.pk-ledger-row.is-onkun').join('\n'), /min-width\s*:\s*400px\s*;/i);

  const ledgerVocab = getCssBlocks(css, '.pk-ledger-vocab').join('\n');
  assert.match(ledgerVocab, /min-width\s*:\s*0\s*;/i);
  assert.match(ledgerVocab, /overflow-wrap\s*:\s*anywhere\s*;/i);
  assert.match(getCssBlocks(css, '.pk-ledger-vocab small').join('\n'), /color\s*:\s*#475569\s*;/i);

  assert.match(getCssBlocks(css, '.pk-inspector-vocab').join('\n'), /overflow-wrap\s*:\s*anywhere\s*;/i);
  const inspWords = getCssBlocks(css, '.pk-inspector-words').join('\n');
  assert.match(inspWords, /min-width\s*:\s*0\s*;/i);
  assert.match(inspWords, /overflow-wrap\s*:\s*anywhere\s*;/i);
  assert.match(getCssBlocks(css, '.pk-weak-meta').join('\n'), /overflow-wrap\s*:\s*anywhere\s*;/i);

  const parentHtml = readFileSync(new URL('../../public/parent.html', import.meta.url), 'utf8');
  const htmlMobile560 = getMediaBlocks(parentHtml, 'max-width: 560px').join('\n');
  const htmlMobile900 = getMediaBlocks(parentHtml, 'max-width: 900px').join('\n');

  assert.match(getCssBlocks(parentHtml, '.pp-tab-btn').join('\n'), /min-height\s*:\s*44px\s*;/i);
  const tabSmall = getCssBlocks(parentHtml, '.pp-tab-btn small').join('\n');
  assert.equal(/text-overflow\s*:\s*ellipsis/i.test(tabSmall), false);
  assert.equal(/white-space\s*:\s*nowrap/i.test(tabSmall), false);
  assert.equal(/overflow\s*:\s*hidden/i.test(tabSmall), false);
  assert.match(tabSmall, /white-space\s*:\s*normal\s*;/i);
  assert.match(tabSmall, /overflow-wrap\s*:\s*anywhere\s*;/i);

  const scanInput = getCssBlocks(parentHtml, '.pp-scan-form input[type="text"]').join('\n');
  assert.match(scanInput, /flex\s*:\s*1 1 100%\s*;/i);
  assert.match(scanInput, /min-height\s*:\s*44px\s*;/i);
  assert.match(getCssBlocks(htmlMobile900, '.pp-scan-form input[type="text"]').join('\n'), /font-size\s*:\s*16px\s*;/i);
  const scanPlaceholder = getCssBlocks(parentHtml, '.pp-scan-form input[type="text"]::placeholder').join('\n');
  assert.match(scanPlaceholder, /color\s*:\s*#64748b\s*;/i);
  assert.match(scanPlaceholder, /opacity\s*:\s*1\s*;/i);
  assert.match(getCssBlocks(htmlMobile560, '.pp-lock-card').join('\n'), /padding\s*:\s*18px 14px\s*;/i);

  const rewardInput = getCssBlocks(parentHtml, '.add-reward-fields input[type="text"]').join('\n');
  assert.match(rewardInput, /min-height\s*:\s*44px\s*;/i);
  assert.match(rewardInput, /flex\s*:\s*1 1 240px\s*;/i);
  assert.match(getCssBlocks(htmlMobile900, '.reward-icon-select').join('\n'), /font-size\s*:\s*16px\s*;/i);
  assert.match(getCssBlocks(htmlMobile900, '.add-reward-fields input[type="text"]').join('\n'), /font-size\s*:\s*16px\s*;/i);
  const rewardPlaceholder = getCssBlocks(parentHtml, '.add-reward-fields input[type="text"]::placeholder').join('\n');
  assert.match(rewardPlaceholder, /color\s*:\s*#64748b\s*;/i);
  assert.match(rewardPlaceholder, /opacity\s*:\s*1\s*;/i);

  const parentPortalJs = readFileSync(new URL('../../public/js/parentPortal.js', import.meta.url), 'utf8');
  assert.ok(parentPortalJs.includes("en ? 'Family URL or 16-char code' : '家族URLまたは16文字の家族コード'"));
  assert.ok(parentPortalJs.includes("en ? 'Parent URL (?k=...) or key' : '保護者URLまたはカギを入力'"));
  assert.ok(parentPortalJs.includes("en ? 'e.g. Ice cream' : '例：アイス・ゲーム'"));
});
