/**
 * Single-responsibility UI renderer: Parent Mode MEXT Kanji Mastery & Weak-Kanji Coverage View.
 *
 * Supports all 3 parent-selectable layout candidates (`weak-first-triage`, `kanji-atlas-grid`,
 * `reading-writing-ledger`) over the same pure `kanjiCoverage` domain payload (1,026 MEXT kanji).
 */

import {
  DEFAULT_PARENT_KANJI_LAYOUT,
  PARENT_KANJI_LAYOUT_OPTIONS,
  sanitizeParentKanjiLayout,
} from '../../src/domain/uiPreferences.js';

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

function modeSymbolJa(status) {
  if (status === 'mastered') return { symbol: '◎', label: 'できた', cls: 'is-mastered' };
  if (status === 'weak') return { symbol: '△', label: 'にがて', cls: 'is-weak' };
  if (status === 'studied') return { symbol: '○', label: '出題あり', cls: 'is-studied' };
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

function filterKanjiList(list, filter) {
  if (filter === 'weak') return list.filter((k) => k.status === 'weak');
  if (filter === 'mastered') return list.filter((k) => k.status === 'mastered');
  if (filter === 'studied') return list.filter((k) => k.status !== 'unseen');
  if (filter === 'unseen') return list.filter((k) => k.status === 'unseen');
  return list;
}

function renderSelectedInspector(entry) {
  if (!entry) return '';
  const r = modeSymbolJa(entry.readingStatus);
  const w = modeSymbolJa(entry.writingStatus);
  const reasons = buildReasonChips(entry);
  return `
    <div class="pk-inspector" data-testid="parent-kanji-inspector">
      <div class="pk-inspector-char is-${escapeHtml(entry.status)}">${escapeHtml(entry.char)}</div>
      <div class="pk-inspector-body">
        <div class="pk-inspector-head">
          <strong>小学${entry.grade}年生・${escapeHtml(statusLabelJa(entry.status))}</strong>
          ${entry.vocab ? `<span class="pk-inspector-vocab">出題語：${escapeHtml(entry.vocab)}（${escapeHtml(entry.readingJa || '')}）</span>` : '<span class="pk-inspector-vocab">学習データ拡張予定（文科省配当漢字）</span>'}
        </div>
        <div class="pk-inspector-modes">
          <span class="pk-mode-badge ${r.cls}">読み：${r.symbol} ${r.label}</span>
          <span class="pk-mode-badge ${w.cls}">書き：${w.symbol} ${w.label}</span>
          ${reasons.map((tag) => `<span class="pk-reason-chip">${escapeHtml(tag)}</span>`).join('')}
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
  const filters = [
    { id: 'all', label: `すべて (${gradeData.mextTotal})` },
    { id: 'weak', label: `にがて (${gradeData.weakCount})` },
    { id: 'mastered', label: `できた (${gradeData.masteredCount})` },
    { id: 'studied', label: `勉強ずみ (${gradeData.studiedCount})` },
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

function renderLayoutA(gradeData, { filter, selectedChar }) {
  const filtered = filterKanjiList(gradeData.kanji, filter);
  const weakCardsHtml =
    gradeData.weakKanji.length === 0
      ? `<div class="pk-empty-weak">✨ ${escapeHtml(gradeData.labelJa)}のにがて漢字はありません！この調子で進みましょう。</div>`
      : `<div class="pk-weak-spotlight-grid" data-testid="pk-weak-spotlight">
          ${gradeData.weakKanji
            .slice(0, 12)
            .map((k) => {
              const r = modeSymbolJa(k.readingStatus);
              const w = modeSymbolJa(k.writingStatus);
              const reasons = buildReasonChips(k);
              return `
                <button type="button"
                  class="pk-weak-card ${selectedChar === k.char ? 'is-selected' : ''}"
                  data-action="pk-inspect-char"
                  data-char="${escapeHtml(k.char)}">
                  <span class="pk-weak-char">${escapeHtml(k.char)}</span>
                  <div class="pk-weak-meta">
                    <strong>${escapeHtml(k.vocab || k.char)} <small>${escapeHtml(k.readingJa || '')}</small></strong>
                    <div class="pk-weak-badges">
                      <span class="pk-mini-pill ${r.cls}">読${r.symbol}</span>
                      <span class="pk-mini-pill ${w.cls}">書${w.symbol}</span>
                      ${reasons.slice(0, 2).map((tag) => `<span class="pk-mini-pill is-reason">${escapeHtml(tag)}</span>`).join('')}
                    </div>
                  </div>
                </button>`;
            })
            .join('')}
        </div>`;

  return `
    <div class="pk-layout pk-layout-triage" data-testid="pk-layout-weak-first-triage">
      <section class="pk-section">
        <div class="pk-section-head">
          <h4>⚠️ いま苦手な漢字（優先復習・${gradeData.weakCount}字）</h4>
          <span class="pk-section-sub">間違い・ヒント・ギブアップが多い順</span>
        </div>
        ${weakCardsHtml}
      </section>

      <section class="pk-section">
        <div class="pk-section-head">
          <h4>📋 ${escapeHtml(gradeData.labelJa)} 必修漢字一覧（全${gradeData.mextTotal}字）</h4>
          <span class="pk-legend">
            <i class="dot is-weak"></i>にがて
            <i class="dot is-mastered"></i>できた
            <i class="dot is-studied"></i>勉強ずみ
            <i class="dot is-unseen"></i>まだ
          </span>
        </div>
        ${renderFilterPills(gradeData, filter)}
        <div class="pk-tile-grid is-compact" data-testid="pk-kanji-grid">
          ${filtered
            .map(
              (k) => `
            <button type="button"
              class="pk-kanji-tile is-${escapeHtml(k.status)} ${k.inCurriculum ? 'in-pool' : ''} ${selectedChar === k.char ? 'is-selected' : ''}"
              data-action="pk-inspect-char"
              data-char="${escapeHtml(k.char)}"
              title="${escapeHtml(k.char)}（${escapeHtml(statusLabelJa(k.status))}${k.vocab ? `・${escapeHtml(k.vocab)}` : ''}）">
              <span>${escapeHtml(k.char)}</span>
            </button>`
            )
            .join('')}
        </div>
      </section>
    </div>`;
}

function renderLayoutB(gradeData, { filter, selectedChar }) {
  const filtered = filterKanjiList(gradeData.kanji, filter);
  const studiedPct = gradeData.mextTotal > 0 ? Math.round((gradeData.studiedCount / gradeData.mextTotal) * 100) : 0;
  const masteredPct = gradeData.mextTotal > 0 ? Math.round((gradeData.masteredCount / gradeData.mextTotal) * 100) : 0;
  const dashOffset = Math.max(0, 100 - studiedPct);

  return `
    <div class="pk-layout pk-layout-atlas" data-testid="pk-layout-kanji-atlas-grid">
      <div class="pk-atlas-banner">
        <div class="pk-atlas-ring-wrap">
          <svg class="pk-atlas-ring" viewBox="0 0 48 48" width="58" height="58" aria-hidden="true">
            <circle cx="24" cy="24" r="19" fill="none" stroke="#E2E8F0" stroke-width="5"/>
            <circle cx="24" cy="24" r="19" fill="none" stroke="#2563EB" stroke-width="5" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${dashOffset}" stroke-linecap="round" transform="rotate(-90 24 24)"/>
          </svg>
          <strong class="pk-atlas-ring-pct">${studiedPct}%</strong>
        </div>
        <div class="pk-atlas-stats">
          <div class="pk-atlas-title">${escapeHtml(gradeData.labelJa)} 漢字ずかん（全${gradeData.mextTotal}字）</div>
          <div class="pk-atlas-kpis">
            <span class="pk-kpi is-studied">出題ずみ <strong>${gradeData.studiedCount}</strong></span>
            <span class="pk-kpi is-mastered">できた <strong>${gradeData.masteredCount}</strong> (${masteredPct}%)</span>
            <span class="pk-kpi is-weak">にがて <strong>${gradeData.weakCount}</strong></span>
            <span class="pk-kpi is-unseen">まだ <strong>${gradeData.unseenCount}</strong></span>
          </div>
        </div>
      </div>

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
        : filter === 'unseen'
          ? []
          : studiedList;

  return `
    <div class="pk-layout pk-layout-ledger" data-testid="pk-layout-reading-writing-ledger">
      ${renderFilterPills(gradeData, filter)}

      ${
        filter !== 'unseen'
          ? `<div class="pk-ledger-wrap">
              <div class="pk-ledger-head">
                <span>漢字</span>
                <span>出題語</span>
                <span>読み</span>
                <span>書き</span>
                <span>記録</span>
              </div>
              ${
                visibleStudied.length === 0
                  ? `<div class="pk-empty-weak">まだこの条件に当てはまる学習済み漢字はありません。</div>`
                  : visibleStudied
                      .map((k) => {
                        const r = modeSymbolJa(k.readingStatus);
                        const w = modeSymbolJa(k.writingStatus);
                        const reasons = buildReasonChips(k);
                        return `
                          <button type="button"
                            class="pk-ledger-row is-${escapeHtml(k.status)} ${selectedChar === k.char ? 'is-selected' : ''}"
                            data-action="pk-inspect-char"
                            data-char="${escapeHtml(k.char)}">
                            <span class="pk-ledger-char">${escapeHtml(k.char)}</span>
                            <span class="pk-ledger-vocab">${escapeHtml(k.vocab || '—')} <small>${escapeHtml(k.readingJa || '')}</small></span>
                            <span class="pk-mode-badge ${r.cls}">${r.symbol}</span>
                            <span class="pk-mode-badge ${w.cls}">${w.symbol}</span>
                            <span class="pk-ledger-note">${reasons.length > 0 ? escapeHtml(reasons.join('・')) : k.status === 'mastered' ? 'クリア！' : '出題ずみ'}</span>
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
    layout = DEFAULT_PARENT_KANJI_LAYOUT,
    selectedChar = null,
    showLayoutSwitcher = true,
  } = {}
) {
  if (!kanjiCoverage || !kanjiCoverage.byGrade) return '';
  const safeGrade = kanjiCoverage.byGrade[activeGrade] ? activeGrade : 1;
  const gradeData = kanjiCoverage.byGrade[safeGrade];
  const safeLayout = sanitizeParentKanjiLayout(layout, DEFAULT_PARENT_KANJI_LAYOUT);
  const selectedEntry = selectedChar
    ? gradeData.kanji.find((k) => k.char === selectedChar) || null
    : null;

  const layoutBodyHtml =
    safeLayout === 'kanji-atlas-grid'
      ? renderLayoutB(gradeData, { filter, selectedChar })
      : safeLayout === 'reading-writing-ledger'
        ? renderLayoutC(gradeData, { filter, selectedChar })
        : renderLayoutA(gradeData, { filter, selectedChar });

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

  return `
    <div class="pk-root" data-testid="parent-kanji-coverage">
      <div class="pk-summary-strip">
        <div class="pk-summary-stat">
          <span>小学生 必修漢字</span>
          <strong>${kanjiCoverage.totals.mextTotal}字</strong>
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
      ${renderSelectedInspector(selectedEntry)}
      ${layoutBodyHtml}

      <p class="pk-footnote">
        ※ ${escapeHtml(gradeData.labelJa)}は文部科学省2020年度配当表の全${gradeData.mextTotal}字を表示しています（現在の問題収録：${gradeData.inCurriculumCount}字／枠線付きタイルが収録済み漢字）。
      </p>
    </div>`;
}
