/**
 * Single-responsibility UI renderer: Parent Mode MEXT Kanji Mastery & Weak-Kanji Coverage View.
 *
 * Displays all 1,026 official MEXT elementary kanji with:
 *  - Progress % ring card (from Layout B) integrated directly into the chosen Layout A (`weak-first-triage`)
 *  - Clear separate **音読み (On-yomi)**, **訓読み (Kun-yomi)**, and **書き (Writing)** mastery & weak indicators
 *  - Weak-Kanji Spotlight, Mastered-Kanji summary, clickable tile inspector, and status/On-Kun filter pills
 */

import {
  DEFAULT_KANJI_DETAIL_STYLE,
  DEFAULT_PARENT_KANJI_LAYOUT,
  PARENT_KANJI_LAYOUT_OPTIONS,
  sanitizeKanjiDetailStyle,
  sanitizeParentKanjiLayout,
} from '../../src/domain/uiPreferences.js';
import { renderAppIcon } from './appIcons.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusLabelJa(status) {
  if (status === 'weak') return 'にがて';
  if (status === 'mastered') return 'できた';
  if (status === 'studied') return '勉強ずみ';
  return 'まだ';
}

function modeSymbolJa(status, hasItems = true) {
  if (status === 'mastered') return { symbol: '◎', label: 'できた', cls: 'is-mastered' };
  if (status === 'weak') return { symbol: '△', label: 'にがて', cls: 'is-weak' };
  if (status === 'studied') return { symbol: '○', label: '出題あり', cls: 'is-studied' };
  if (!hasItems) return { symbol: '・', label: '問題なし', cls: 'is-na' };
  return { symbol: '―', label: '未出題', cls: 'is-unseen' };
}

function buildReasonChips(entry) {
  const chips = [];
  if (entry.wrongCount > 0) chips.push(`まちがい ×${entry.wrongCount}`);
  if (entry.giveUpCount > 0) chips.push(`ギブアップ ×${entry.giveUpCount}`);
  if (entry.hintCount > 0) chips.push(`ヒント ×${entry.hintCount}`);
  if (entry.skipCount > 0) chips.push(`スキップ ×${entry.skipCount}`);
  return chips;
}

function normalizeSearchText(str) {
  return String(str ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

function filterKanjiList(list, filter, searchQuery = '') {
  let result = list;
  if (filter === 'weak') result = list.filter((k) => k.status === 'weak');
  else if (filter === 'mastered') result = list.filter((k) => k.status === 'mastered');
  else if (filter === 'studied') result = list.filter((k) => k.status !== 'unseen');
  else if (filter === 'onyomi') result = list.filter((k) => k.onyomiStatus !== 'unseen' || k.onyomiHasItems);
  else if (filter === 'kunyomi') result = list.filter((k) => k.kunyomiStatus !== 'unseen' || k.kunyomiHasItems);
  else if (filter === 'unseen') result = list.filter((k) => k.status === 'unseen');

  const q = normalizeSearchText(searchQuery);
  if (!q) return result;
  return result.filter((k) => {
    if (String(k.char || '').includes(q)) return true;
    if (normalizeSearchText(k.vocab).includes(q)) return true;
    if (normalizeSearchText(k.readingJa).includes(q)) return true;
    const onHit = (k.onyomiWords || []).some(
      (w) => normalizeSearchText(w.vocab).includes(q) || normalizeSearchText(w.readingJa).includes(q)
    );
    if (onHit) return true;
    const kunHit = (k.kunyomiWords || []).some(
      (w) => normalizeSearchText(w.vocab).includes(q) || normalizeSearchText(w.readingJa).includes(q)
    );
    return kunHit;
  });
}

function renderGradeProgressCard(gradeData) {
  const studiedPct =
    gradeData.mextTotal > 0 ? Math.round((gradeData.studiedCount / gradeData.mextTotal) * 100) : 0;
  const masteredPct =
    gradeData.mextTotal > 0 ? Math.round((gradeData.masteredCount / gradeData.mextTotal) * 100) : 0;
  const dashOffset = Math.max(0, 100 - studiedPct);
  const onSum = gradeData.onyomiSummary || { inPool: 0, studied: 0, mastered: 0, weak: 0 };
  const kunSum = gradeData.kunyomiSummary || { inPool: 0, studied: 0, mastered: 0, weak: 0 };

  return `
    <div class="pk-atlas-banner" data-testid="pk-progress-ring-card">
      <div class="pk-atlas-ring-wrap">
        <svg class="pk-atlas-ring" viewBox="0 0 48 48" width="60" height="60" aria-hidden="true">
          <circle cx="24" cy="24" r="19" fill="none" stroke="#E2E8F0" stroke-width="5"/>
          <circle cx="24" cy="24" r="19" fill="none" stroke="#2563EB" stroke-width="5" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${dashOffset}" stroke-linecap="round" transform="rotate(-90 24 24)"/>
        </svg>
        <strong class="pk-atlas-ring-pct" data-testid="pk-progress-pct">${studiedPct}%</strong>
      </div>
      <div class="pk-atlas-stats">
        <div class="pk-atlas-title">${escapeHtml(gradeData.labelJa)} 進捗状況（全${gradeData.mextTotal}字）</div>
        <div class="pk-atlas-kpis">
          <span class="pk-kpi is-studied">出題ずみ <strong>${gradeData.studiedCount}字</strong> (${studiedPct}%)</span>
          <span class="pk-kpi is-mastered">できた <strong>${gradeData.masteredCount}字</strong> (${masteredPct}%)</span>
          <span class="pk-kpi is-weak">にがて <strong>${gradeData.weakCount}字</strong></span>
          <span class="pk-kpi is-unseen">まだ <strong>${gradeData.unseenCount}字</strong></span>
        </div>
        <div class="pk-onkun-strip" data-testid="pk-onkun-summary">
          <span class="pk-onkun-pill is-on">
            <strong>音読み</strong>：出題 ${onSum.studied}・できた ${onSum.mastered}・にがて ${onSum.weak}
          </span>
          <span class="pk-onkun-pill is-kun">
            <strong>訓読み</strong>：出題 ${kunSum.studied}・できた ${kunSum.mastered}・にがて ${kunSum.weak}
          </span>
        </div>
      </div>
    </div>`;
}

function renderSelectedInspector(entry, { variant = 'default' } = {}) {
  if (!entry) {
    if (variant === 'side') {
      return `
        <div class="pk-inspector-empty" data-testid="pk-inspector-empty">
          <div class="pk-inspector-empty-icon" aria-hidden="true">${renderAppIcon('search', { size: 32 })}</div>
          <strong>漢字カルテ（詳細）</strong>
          <p>左の「いま苦手な漢字」「できた漢字」「必修漢字一覧」から漢字をタップすると、ここに音読み・訓読み・書き別の習得状況が表示されます。</p>
        </div>`;
    }
    return '';
  }
  const on = modeSymbolJa(entry.onyomiStatus, entry.onyomiHasItems);
  const kun = modeSymbolJa(entry.kunyomiStatus, entry.kunyomiHasItems);
  const w = modeSymbolJa(entry.writingStatus, entry.inCurriculum);
  const reasons = buildReasonChips(entry);

  const onWordsText =
    entry.onyomiWords && entry.onyomiWords.length > 0
      ? entry.onyomiWords.map((x) => `${x.vocab}（${x.readingJa}）`).join('・')
      : '収録なし';
  const kunWordsText =
    entry.kunyomiWords && entry.kunyomiWords.length > 0
      ? entry.kunyomiWords.map((x) => `${x.vocab}（${x.readingJa}）`).join('・')
      : '収録なし';

  return `
    <div class="pk-inspector is-${escapeHtml(variant)}" data-testid="parent-kanji-inspector">
      <div class="pk-inspector-top">
        <div class="pk-inspector-char is-${escapeHtml(entry.status)}">${escapeHtml(entry.char)}</div>
        <div class="pk-inspector-title-col">
          <div class="pk-inspector-head">
            <strong>小学${entry.grade}年生・${escapeHtml(statusLabelJa(entry.status))}</strong>
            <button type="button"
              class="pk-inspector-close"
              data-action="pk-close-inspector"
              data-testid="pk-close-inspector"
              aria-label="詳細をとじる">✕</button>
          </div>
          ${entry.vocab ? `<span class="pk-inspector-vocab">代表語：${escapeHtml(entry.vocab)}（${escapeHtml(entry.readingJa || '')}）</span>` : '<span class="pk-inspector-vocab">学習データ拡張予定（文科省配当漢字）</span>'}
        </div>
      </div>
      <div class="pk-inspector-body">
        <div class="pk-inspector-modes" data-testid="pk-inspector-onkun">
          <span class="pk-mode-badge ${on.cls}">音読み：${on.symbol} ${on.label}</span>
          <span class="pk-mode-badge ${kun.cls}">訓読み：${kun.symbol} ${kun.label}</span>
          <span class="pk-mode-badge ${w.cls}">書き：${w.symbol} ${w.label}</span>
          ${reasons.map((tag) => `<span class="pk-reason-chip">${escapeHtml(tag)}</span>`).join('')}
        </div>
        <div class="pk-inspector-words">
          <span><strong>音：</strong>${escapeHtml(onWordsText)}</span>
          <span><strong>訓：</strong>${escapeHtml(kunWordsText)}</span>
        </div>
      </div>
    </div>`;
}

function renderGradeTabs(coverage, activeGrade) {
  return `
    <div class="pk-grade-tabs" role="tablist" aria-label="学年別漢字リスト">
      ${[1, 2, 3, 4, 5, 6]
        .map((g) => {
          const gd = coverage.byGrade[g];
          const isActive = g === activeGrade;
          return `
            <button type="button"
              class="pk-grade-tab ${isActive ? 'active' : ''}"
              role="tab"
              aria-selected="${isActive ? 'true' : 'false'}"
              data-action="pk-select-grade"
              data-grade="${g}"
              data-testid="pk-grade-tab-${g}">
              <span class="pk-grade-tab-title">小${g}</span>
              <span class="pk-grade-tab-meta">${gd.studiedCount}/${gd.mextTotal}字</span>
              ${gd.weakCount > 0 ? `<span class="pk-grade-weak-dot" aria-label="にがて ${gd.weakCount}字">${gd.weakCount}</span>` : ''}
            </button>`;
        })
        .join('')}
    </div>`;
}

function renderFilterPills(gradeData, activeFilter) {
  const onSum = gradeData.onyomiSummary || { inPool: 0 };
  const kunSum = gradeData.kunyomiSummary || { inPool: 0 };
  const filters = [
    { id: 'all', label: `すべて (${gradeData.mextTotal})` },
    { id: 'weak', label: `にがて (${gradeData.weakCount})` },
    { id: 'mastered', label: `できた (${gradeData.masteredCount})` },
    { id: 'onyomi', label: `音読み (${onSum.inPool})` },
    { id: 'kunyomi', label: `訓読み (${kunSum.inPool})` },
    { id: 'unseen', label: `まだ (${gradeData.unseenCount})` },
  ];
  return `
    <div class="pk-filter-row" role="group" aria-label="漢字の絞り込み">
      ${filters
        .map(
          (f) => `
        <button type="button"
          class="pk-filter-pill ${activeFilter === f.id ? 'active' : ''} is-${f.id}"
          data-action="pk-filter"
          data-filter="${f.id}"
          data-testid="pk-filter-${f.id}"
          aria-pressed="${activeFilter === f.id ? 'true' : 'false'}">
          ${escapeHtml(f.label)}
        </button>`
        )
        .join('')}
    </div>`;
}

function renderOnKunWritingBadges(k) {
  const on = modeSymbolJa(k.onyomiStatus, k.onyomiHasItems);
  const kun = modeSymbolJa(k.kunyomiStatus, k.kunyomiHasItems);
  const w = modeSymbolJa(k.writingStatus, k.inCurriculum);
  return `
    <span class="pk-mini-pill ${on.cls}" title="音読み：${on.label}">音${on.symbol}</span>
    <span class="pk-mini-pill ${kun.cls}" title="訓読み：${kun.label}">訓${kun.symbol}</span>
    <span class="pk-mini-pill ${w.cls}" title="書き：${w.label}">書${w.symbol}</span>`;
}

export function renderKanjiTileGridInner(gradeData, { filter = 'all', searchQuery = '', selectedChar = null } = {}) {
  if (!gradeData || !Array.isArray(gradeData.kanji)) return '';
  const filtered = filterKanjiList(gradeData.kanji, filter, searchQuery);
  if (filtered.length === 0) {
    return '<div class="pk-empty-filter" data-testid="pk-empty-filter">条件に合う漢字はありません。絞り込みや検索ワードを変更してみてください。</div>';
  }
  return filtered
    .map(
      (k) => `
            <button type="button"
              class="pk-kanji-tile is-${escapeHtml(k.status)} ${k.inCurriculum ? 'in-pool' : ''} ${selectedChar === k.char ? 'is-selected' : ''}"
              data-action="pk-inspect-char"
              data-section="all"
              data-char="${escapeHtml(k.char)}"
              aria-pressed="${selectedChar === k.char ? 'true' : 'false'}"
              title="${escapeHtml(k.char)}（${escapeHtml(statusLabelJa(k.status))}${k.vocab ? `・${escapeHtml(k.vocab)}` : ''}）">
              <span>${escapeHtml(k.char)}</span>
            </button>`
    )
    .join('');
}

function renderLayoutA(gradeData, { filter, searchQuery = '', selectedChar, detailStyle, selectedSection, selectedEntry }) {
  const inlineSectionTarget =
    detailStyle === 'inline-section' && selectedEntry
      ? selectedSection === 'weak' && gradeData.weakKanji.length > 0
        ? 'weak'
        : selectedSection === 'mastered' && (gradeData.masteredKanji || []).length > 0
          ? 'mastered'
          : 'all'
      : null;

  const inlineInspectorFor = (sec) =>
    inlineSectionTarget === sec
      ? `<div class="pk-inline-inspector" data-testid="pk-inline-inspector" data-section="${sec}">${renderSelectedInspector(selectedEntry, { variant: 'inline' })}</div>`
      : '';

  const weakCardsHtml =
    gradeData.weakKanji.length === 0
      ? `<div class="pk-empty-weak">${renderAppIcon('sparkle', { size: 18 })} ${escapeHtml(gradeData.labelJa)}のにがて漢字はありません！この調子で進みましょう。</div>`
      : `<div class="pk-weak-spotlight-grid" data-testid="pk-weak-spotlight">
          ${gradeData.weakKanji
            .slice(0, 12)
            .map((k) => {
              const reasons = buildReasonChips(k);
              return `
                <button type="button"
                  class="pk-weak-card ${selectedChar === k.char ? 'is-selected' : ''}"
                  data-action="pk-inspect-char"
                  data-section="weak"
                  data-char="${escapeHtml(k.char)}"
                  aria-pressed="${selectedChar === k.char ? 'true' : 'false'}">
                  <span class="pk-weak-char">${escapeHtml(k.char)}</span>
                  <div class="pk-weak-meta">
                    <strong>${escapeHtml(k.vocab || k.char)} <small>${escapeHtml(k.readingJa || '')}</small></strong>
                    <div class="pk-weak-badges">
                      ${renderOnKunWritingBadges(k)}
                      ${reasons.slice(0, 2).map((tag) => `<span class="pk-mini-pill is-reason">${escapeHtml(tag)}</span>`).join('')}
                    </div>
                  </div>
                </button>`;
            })
            .join('')}
        </div>`;

  const masteredList = gradeData.masteredKanji || [];
  const masteredHtml =
    masteredList.length === 0
      ? `<p class="pk-footnote" style="margin:0;">まだ習得済みの漢字はありません。練習を進めると音読み・訓読み・書きごとに表示されます。</p>`
      : `<div class="pk-mastered-spotlight-grid" data-testid="pk-mastered-spotlight">
          ${masteredList
            .slice(0, 12)
            .map(
              (k) => `
            <button type="button"
              class="pk-mastered-card ${selectedChar === k.char ? 'is-selected' : ''}"
              data-action="pk-inspect-char"
              data-section="mastered"
              data-char="${escapeHtml(k.char)}"
              aria-pressed="${selectedChar === k.char ? 'true' : 'false'}">
              <span class="pk-mastered-char">${escapeHtml(k.char)}</span>
              <div class="pk-weak-meta">
                <strong>${escapeHtml(k.vocab || k.char)} <small>${escapeHtml(k.readingJa || '')}</small></strong>
                <div class="pk-weak-badges">${renderOnKunWritingBadges(k)}</div>
              </div>
            </button>`
            )
            .join('')}
        </div>`;

  return `
    <div class="pk-layout pk-layout-triage" data-testid="pk-layout-weak-first-triage">
      ${renderGradeProgressCard(gradeData)}

      <section class="pk-section" data-testid="pk-section-weak">
        <div class="pk-section-head">
          <h4>${renderAppIcon('warning', { size: 20 })} いま苦手な漢字（優先復習・${gradeData.weakCount}字）</h4>
          <span class="pk-section-sub">音読み・訓読み・書き別（△にがて / ◎できた / ―未出題）</span>
        </div>
        ${inlineInspectorFor('weak')}
        ${weakCardsHtml}
      </section>

      <section class="pk-section" data-testid="pk-section-mastered">
        <div class="pk-section-head">
          <h4>${renderAppIcon('check', { size: 20 })} できた漢字（習得済み・${masteredList.length}字）</h4>
          <span class="pk-section-sub">音・訓・書きの習得内訳つき</span>
        </div>
        ${inlineInspectorFor('mastered')}
        ${masteredHtml}
      </section>

      <section class="pk-section" data-testid="pk-section-all">
        <div class="pk-section-head">
          <h4>${renderAppIcon('list', { size: 20 })} ${escapeHtml(gradeData.labelJa)} 必修漢字一覧（全${gradeData.mextTotal}字）</h4>
          <span class="pk-legend">
            <i class="dot is-weak"></i>にがて
            <i class="dot is-mastered"></i>できた
            <i class="dot is-studied"></i>勉強ずみ
            <i class="dot is-unseen"></i>まだ
          </span>
        </div>
        <div class="pk-filter-toolbar">
          ${renderFilterPills(gradeData, filter)}
          <div class="pk-search-wrap">
            <input type="search"
              class="pk-search-input"
              value="${escapeHtml(searchQuery)}"
              placeholder="漢字・読みでさがす（例：春、はる）"
              aria-label="漢字や読みで検索"
              data-action="pk-search-input"
              data-testid="pk-search-input"
              autocomplete="off" />
            <button type="button"
              class="pk-search-clear"
              data-action="pk-search-clear"
              data-testid="pk-search-clear"
              aria-label="検索をクリア"
              ${searchQuery ? '' : 'hidden'}>✕</button>
          </div>
        </div>
        ${inlineInspectorFor('all')}
        <div class="pk-tile-grid is-compact" data-testid="pk-kanji-grid">
          ${renderKanjiTileGridInner(gradeData, { filter, searchQuery, selectedChar })}
        </div>
      </section>
    </div>`;
}

function renderLayoutB(gradeData, { filter, selectedChar }) {
  const filtered = filterKanjiList(gradeData.kanji, filter);

  return `
    <div class="pk-layout pk-layout-atlas" data-testid="pk-layout-kanji-atlas-grid">
      ${renderGradeProgressCard(gradeData)}
      ${renderFilterPills(gradeData, filter)}

      <div class="pk-tile-grid is-atlas" data-testid="pk-kanji-grid">
        ${filtered
          .map(
            (k) => `
          <button type="button"
            class="pk-atlas-cell is-${escapeHtml(k.status)} ${selectedChar === k.char ? 'is-selected' : ''}"
            data-action="pk-inspect-char"
            data-char="${escapeHtml(k.char)}"
            title="${escapeHtml(k.char)}（${escapeHtml(statusLabelJa(k.status))}）">
            <span class="pk-atlas-char">${escapeHtml(k.char)}</span>
            <span class="pk-atlas-tag">${escapeHtml(k.status === 'weak' ? '要復習' : k.status === 'mastered' ? '済' : k.status === 'studied' ? '出題' : '未')}</span>
          </button>`
          )
          .join('')}
      </div>
    </div>`;
}

function renderLayoutC(gradeData, { filter, selectedChar }) {
  const studiedList = gradeData.kanji
    .filter((k) => k.status !== 'unseen')
    .sort((a, b) => {
      const rank = { weak: 0, studied: 1, mastered: 2 };
      return (rank[a.status] ?? 3) - (rank[b.status] ?? 3) || b.weakScore - a.weakScore;
    });
  const unseenList = gradeData.kanji.filter((k) => k.status === 'unseen');
  const visibleStudied =
    filter === 'weak'
      ? studiedList.filter((k) => k.status === 'weak')
      : filter === 'mastered'
        ? studiedList.filter((k) => k.status === 'mastered')
        : filter === 'onyomi'
          ? studiedList.filter((k) => k.onyomiStatus !== 'unseen')
          : filter === 'kunyomi'
            ? studiedList.filter((k) => k.kunyomiStatus !== 'unseen')
            : filter === 'unseen'
              ? []
              : studiedList;

  return `
    <div class="pk-layout pk-layout-ledger" data-testid="pk-layout-reading-writing-ledger">
      ${renderGradeProgressCard(gradeData)}
      ${renderFilterPills(gradeData, filter)}

      ${
        filter !== 'unseen'
          ? `<div class="pk-ledger-wrap">
              <div class="pk-ledger-head is-onkun">
                <span>漢字</span>
                <span>出題語</span>
                <span>音読み</span>
                <span>訓読み</span>
                <span>書き</span>
              </div>
              ${
                visibleStudied.length === 0
                  ? `<div class="pk-empty-weak">まだこの条件に当てはまる学習済み漢字はありません。</div>`
                  : visibleStudied
                      .map((k) => {
                        const on = modeSymbolJa(k.onyomiStatus, k.onyomiHasItems);
                        const kun = modeSymbolJa(k.kunyomiStatus, k.kunyomiHasItems);
                        const w = modeSymbolJa(k.writingStatus, k.inCurriculum);
                        return `
                          <button type="button"
                            class="pk-ledger-row is-onkun is-${escapeHtml(k.status)} ${selectedChar === k.char ? 'is-selected' : ''}"
                            data-action="pk-inspect-char"
                            data-char="${escapeHtml(k.char)}">
                            <span class="pk-ledger-char">${escapeHtml(k.char)}</span>
                            <span class="pk-ledger-vocab">${escapeHtml(k.vocab || '—')} <small>${escapeHtml(k.readingJa || '')}</small></span>
                            <span class="pk-mode-badge ${on.cls}">${on.symbol}</span>
                            <span class="pk-mode-badge ${kun.cls}">${kun.symbol}</span>
                            <span class="pk-mode-badge ${w.cls}">${w.symbol}</span>
                          </button>`;
                      })
                      .join('')
              }
            </div>`
          : ''
      }

      ${
        filter === 'all' || filter === 'unseen'
          ? `<details class="pk-unseen-details" ${filter === 'unseen' || studiedList.length === 0 ? 'open' : ''}>
              <summary>まだ出ていない${escapeHtml(gradeData.labelJa)}の漢字（${unseenList.length}字）</summary>
              <div class="pk-tile-grid is-compact" style="margin-top:8px;">
                ${unseenList
                  .map(
                    (k) => `
                  <button type="button"
                    class="pk-kanji-tile is-unseen ${k.inCurriculum ? 'in-pool' : ''} ${selectedChar === k.char ? 'is-selected' : ''}"
                    data-action="pk-inspect-char"
                    data-char="${escapeHtml(k.char)}">
                    <span>${escapeHtml(k.char)}</span>
                  </button>`
                  )
                  .join('')}
              </div>
            </details>`
          : ''
      }
    </div>`;
}

export function renderParentKanjiCoverageView(
  kanjiCoverage,
  {
    activeGrade = 1,
    filter = 'all',
    searchQuery = '',
    layout = DEFAULT_PARENT_KANJI_LAYOUT,
    detailStyle = DEFAULT_KANJI_DETAIL_STYLE,
    selectedChar = null,
    selectedSection = null,
    showLayoutSwitcher = false,
  } = {}
) {
  if (!kanjiCoverage || !kanjiCoverage.byGrade) return '';
  const safeGrade = kanjiCoverage.byGrade[activeGrade] ? activeGrade : 1;
  const gradeData = kanjiCoverage.byGrade[safeGrade];
  const safeLayout = sanitizeParentKanjiLayout(layout, DEFAULT_PARENT_KANJI_LAYOUT);
  const safeDetailStyle = sanitizeKanjiDetailStyle(detailStyle, DEFAULT_KANJI_DETAIL_STYLE);
  const selectedEntry = selectedChar
    ? gradeData.kanji.find((k) => k.char === selectedChar) || null
    : null;

  const layoutBodyHtml =
    safeLayout === 'kanji-atlas-grid'
      ? renderLayoutB(gradeData, { filter, selectedChar })
      : safeLayout === 'reading-writing-ledger'
        ? renderLayoutC(gradeData, { filter, selectedChar })
        : renderLayoutA(gradeData, {
            filter,
            searchQuery,
            selectedChar,
            detailStyle: safeDetailStyle,
            selectedSection,
            selectedEntry,
          });

  const layoutSwitcherHtml = showLayoutSwitcher
    ? `<div class="pk-layout-bar">
         <span class="pk-layout-bar-label">表示デザイン：</span>
         <div class="pk-layout-pills" role="group" aria-label="漢字マップのデザイン切替">
           ${PARENT_KANJI_LAYOUT_OPTIONS.map(
             (opt) => `
             <button type="button"
               class="pk-layout-pill ${opt.id === safeLayout ? 'active' : ''}"
               data-action="pk-switch-layout"
               data-layout="${escapeHtml(opt.id)}"
               aria-pressed="${opt.id === safeLayout ? 'true' : 'false'}">
               ${escapeHtml(opt.labelCode)}・${escapeHtml(opt.nameJa)}
             </button>`
           ).join('')}
         </div>
       </div>`
    : '';

  let contentHtml = '';
  if (safeDetailStyle === 'side-panel') {
    contentHtml = `
      <div class="pk-split-shell" data-testid="pk-detail-side-panel">
        <div class="pk-split-main">${layoutBodyHtml}</div>
        <aside class="pk-side-inspector ${selectedEntry ? 'has-selection' : ''}" aria-label="漢字の詳しい情報">
          ${renderSelectedInspector(selectedEntry, { variant: 'side' })}
        </aside>
      </div>`;
  } else if (safeDetailStyle === 'center-modal') {
    const modalHtml = selectedEntry
      ? `<div class="pk-modal-backdrop" data-action="pk-close-inspector" data-testid="pk-detail-center-modal" role="dialog" aria-modal="true" aria-label="漢字の詳しい情報">
           <div class="pk-modal-card">
             ${renderSelectedInspector(selectedEntry, { variant: 'modal' })}
           </div>
         </div>`
      : '';
    contentHtml = `${layoutBodyHtml}${modalHtml}`;
  } else {
    const fallbackInline =
      safeLayout !== 'weak-first-triage' && selectedEntry
        ? `<div class="pk-inline-inspector" data-testid="pk-inline-inspector">${renderSelectedInspector(selectedEntry, { variant: 'inline' })}</div>`
        : '';
    contentHtml = `<div data-testid="pk-detail-inline-section">${fallbackInline}${layoutBodyHtml}</div>`;
  }

  return `
    <div class="pk-root" data-testid="parent-kanji-coverage" data-kanji-detail-style="${escapeHtml(safeDetailStyle)}">
      <div class="pk-summary-strip">
        <div class="pk-summary-stat">
          <span>小学生 必修漢字</span>
          <strong>${Number(kanjiCoverage.totals.mextTotal || 0).toLocaleString('ja-JP')}字</strong>
        </div>
        <div class="pk-summary-stat is-studied">
          <span>出題ずみ</span>
          <strong>${kanjiCoverage.totals.studiedCount}字</strong>
        </div>
        <div class="pk-summary-stat is-mastered">
          <span>できた</span>
          <strong>${kanjiCoverage.totals.masteredCount}字</strong>
        </div>
        <div class="pk-summary-stat is-weak">
          <span>にがて</span>
          <strong>${kanjiCoverage.totals.weakCount}字</strong>
        </div>
      </div>

      ${renderGradeTabs(kanjiCoverage, safeGrade)}
      ${layoutSwitcherHtml}
      ${contentHtml}

      <p class="pk-footnote">
        ※ ${escapeHtml(gradeData.labelJa)}は文部科学省2020年度配当表の全${gradeData.mextTotal}字を表示しています（現在の問題収録：${gradeData.inCurriculumCount}字／枠線付きタイルが収録済み漢字）。タイルをタップすると音読み・訓読み・書き別の詳細が表示されます。
      </p>
    </div>`;
}
