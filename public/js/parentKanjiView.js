/**
 * Single-responsibility UI renderer: Parent Mode MEXT Kanji Mastery & Weak-Kanji Coverage View.
 *
 * Displays all 1,026 official MEXT elementary kanji with:
 *  - Progress % ring card (from Layout B) integrated directly into the chosen Layout A (`weak-first-triage`)
 *  - Clear separate **音読み (On-yomi)**, **訓読み (Kun-yomi)**, and **書き (Writing)** mastery & weak indicators
 *  - Weak-Kanji Spotlight, Mastered-Kanji summary, clickable tile inspector (including English meanings),
 *    and full Japanese (`ja`) / English (`en`) UI support.
 */

import {
  DEFAULT_KANJI_DETAIL_STYLE,
  DEFAULT_PARENT_KANJI_LAYOUT,
  PARENT_KANJI_LAYOUT_OPTIONS,
  sanitizeKanjiDetailStyle,
  sanitizeParentKanjiLayout,
} from '../../src/domain/uiPreferences.js';
import { renderAppIcon } from './appIcons.js';
import { formatGradeLabel, formatGradeShort, sanitizeUiLang } from './i18n.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusLabel(status, lang = 'ja') {
  const en = lang === 'en';
  if (status === 'weak') return en ? 'Needs Review' : 'にがて';
  if (status === 'mastered') return en ? 'Mastered' : 'できた';
  if (status === 'studied') return en ? 'In Progress' : '習得途中';
  return en ? 'Not Yet' : 'まだ';
}

function modeSymbol(status, hasItems = true, lang = 'ja') {
  const en = lang === 'en';
  if (status === 'mastered') return { symbol: '◎', label: en ? 'Mastered' : 'できた', cls: 'is-mastered' };
  if (status === 'weak') return { symbol: '△', label: en ? 'Needs Review' : 'にがて', cls: 'is-weak' };
  if (status === 'studied') return { symbol: '○', label: en ? 'Practiced' : '出題あり', cls: 'is-studied' };
  if (!hasItems) return { symbol: '・', label: en ? 'N/A' : '問題なし', cls: 'is-na' };
  return { symbol: '―', label: en ? 'Unseen' : '未出題', cls: 'is-unseen' };
}

function buildReasonChips(entry, lang = 'ja') {
  const en = lang === 'en';
  const chips = [];
  if (entry.wrongCount > 0) chips.push(en ? `Wrong ×${entry.wrongCount}` : `まちがい ×${entry.wrongCount}`);
  if (entry.giveUpCount > 0) chips.push(en ? `Gave Up ×${entry.giveUpCount}` : `ギブアップ ×${entry.giveUpCount}`);
  if (entry.hintCount > 0) chips.push(en ? `Hint ×${entry.hintCount}` : `ヒント ×${entry.hintCount}`);
  if (entry.skipCount > 0) chips.push(en ? `Skipped ×${entry.skipCount}` : `スキップ ×${entry.skipCount}`);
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
  else if (filter === 'in_progress') result = list.filter((k) => k.status === 'studied');
  else if (filter === 'mastered') result = list.filter((k) => k.status === 'mastered');
  else if (filter === 'studied') result = list.filter((k) => k.status !== 'unseen');
  else if (filter === 'onyomi') result = list.filter((k) => k.onyomiStatus !== 'unseen' || k.onyomiHasItems);
  else if (filter === 'kunyomi') result = list.filter((k) => k.kunyomiStatus !== 'unseen' || k.kunyomiHasItems);
  else if (filter === 'unseen') result = list.filter((k) => k.status === 'unseen');

  const q = normalizeSearchText(searchQuery);
  if (!q) return result;
  return result.filter((k) => {
    if (String(k.char || '').includes(q)) return true;
    const entryOkuri = k.okurigana || '';
    if (normalizeSearchText(`${k.vocab || ''}${entryOkuri}`).includes(q)) return true;
    if (normalizeSearchText(`${k.readingJa || ''}${entryOkuri}`).includes(q)) return true;
    if (normalizeSearchText(k.meaningEn).includes(q)) return true;
    const onHit = (k.onyomiWords || []).some(
      (w) =>
        normalizeSearchText(w.vocab).includes(q) ||
        normalizeSearchText(w.readingJa).includes(q) ||
        normalizeSearchText(w.meaningEn).includes(q)
    );
    if (onHit) return true;
    const kunHit = (k.kunyomiWords || []).some((w) => {
      const okuri = w.okurigana || '';
      return (
        normalizeSearchText(`${w.vocab || ''}${okuri}`).includes(q) ||
        normalizeSearchText(`${w.readingJa || ''}${okuri}`).includes(q) ||
        normalizeSearchText(w.meaningEn).includes(q)
      );
    });
    return kunHit;
  });
}

function formatGroupHeading(gradeData, lang = 'ja') {
  const en = lang === 'en';
  if (gradeData?.grade != null) {
    return en ? formatGradeLabel(gradeData.grade, 'en') : gradeData.labelJa || formatGradeLabel(gradeData.grade, 'ja');
  }
  return en
    ? gradeData?.labelEn || gradeData?.shortEn || String(gradeData?.level || '')
    : gradeData?.labelJa || gradeData?.shortJa || String(gradeData?.level || '');
}

function renderGradeProgressCard(gradeData, lang = 'ja') {
  const en = lang === 'en';
  const studiedPct =
    gradeData.mextTotal > 0 ? Math.round((gradeData.studiedCount / gradeData.mextTotal) * 100) : 0;
  const masteredPct =
    gradeData.mextTotal > 0 ? Math.round((gradeData.masteredCount / gradeData.mextTotal) * 100) : 0;
  const dashOffset = Math.max(0, 100 - studiedPct);
  const onSum = gradeData.onyomiSummary || { inPool: 0, studied: 0, mastered: 0, weak: 0 };
  const kunSum = gradeData.kunyomiSummary || { inPool: 0, studied: 0, mastered: 0, weak: 0 };
  const groupTitle = formatGroupHeading(gradeData, lang);
  const gradeHeading = en
    ? `${groupTitle} Progress (${gradeData.mextTotal} Kanji)`
    : `${groupTitle} 進捗状況（全${gradeData.mextTotal}字）`;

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
        <div class="pk-atlas-title">${escapeHtml(gradeHeading)}</div>
        <div class="pk-atlas-kpis">
          <span class="pk-kpi is-studied">${en ? 'In Progress' : '習得途中'} <strong>${gradeData.inProgressCount ?? (gradeData.inProgressKanji || []).length}${en ? '' : '字'}</strong></span>
          <span class="pk-kpi is-mastered">${en ? 'Mastered' : 'できた'} <strong>${gradeData.masteredCount}${en ? '' : '字'}</strong> (${masteredPct}%)</span>
          <span class="pk-kpi is-weak">${en ? 'Needs Review' : 'にがて'} <strong>${gradeData.weakCount}${en ? '' : '字'}</strong></span>
          <span class="pk-kpi is-unseen">${en ? 'Not Yet' : 'まだ'} <strong>${gradeData.unseenCount}${en ? '' : '字'}</strong></span>
        </div>
        <div class="pk-onkun-strip" data-testid="pk-onkun-summary">
          <span class="pk-onkun-pill is-on">
            ${
              en
                ? `<strong>On-yomi</strong>: Studied ${onSum.studied} · Mastered ${onSum.mastered} · Weak ${onSum.weak}`
                : `<strong>音読み</strong>：出題 ${onSum.studied}・できた ${onSum.mastered}・にがて ${onSum.weak}`
            }
          </span>
          <span class="pk-onkun-pill is-kun">
            ${
              en
                ? `<strong>Kun-yomi</strong>: Studied ${kunSum.studied} · Mastered ${kunSum.mastered} · Weak ${kunSum.weak}`
                : `<strong>訓読み</strong>：出題 ${kunSum.studied}・できた ${kunSum.mastered}・にがて ${kunSum.weak}`
            }
          </span>
        </div>
      </div>
    </div>`;
}

function formatFullVocab(vocab, okurigana = '') {
  const base = String(vocab || '');
  const ok = typeof okurigana === 'string' ? okurigana.trim() : '';
  if (!base || !ok) return base;
  return base.endsWith(ok) ? base : `${base}${ok}`;
}

function formatFullReading(readingJa, okurigana = '') {
  const base = String(readingJa || '');
  const ok = typeof okurigana === 'string' ? okurigana.trim() : '';
  if (!base || !ok) return base;
  return base.endsWith(ok) ? base : `${base}${ok}`;
}

function renderWordRuby(vocab, readingJa, okurigana = '') {
  if (!vocab) return '';
  const ok = typeof okurigana === 'string' ? okurigana.trim() : '';
  const suffix = ok && !String(vocab).endsWith(ok) ? `<span class="pk-word-okuri">${escapeHtml(ok)}</span>` : '';
  if (!readingJa) return `${escapeHtml(vocab)}${suffix}`;
  return `<ruby class="pk-word-ruby">${escapeHtml(vocab)}<rp>(</rp><rt>${escapeHtml(readingJa)}</rt><rp>)</rp></ruby>${suffix}`;
}

function renderInspectorWordList(words, lang = 'ja') {
  const en = lang === 'en';
  const validWords = Array.isArray(words) ? words.filter((x) => x && String(x.vocab || '').trim()) : [];
  if (validWords.length === 0) {
    return `<span class="pk-word-none">${en ? 'Not applicable' : '収録なし'}</span>`;
  }
  return `<ul class="pk-word-list">${validWords
    .map((x) => {
      const meaningEn = typeof x.meaningEn === 'string' ? x.meaningEn.trim() : '';
      return `<li class="pk-word-item">
          <span class="pk-word-term">${renderWordRuby(x.vocab, x.readingJa, x.okurigana)}</span>
          ${meaningEn ? `<span class="pk-word-en">${escapeHtml(meaningEn)}</span>` : ''}
        </li>`;
    })
    .join('')}</ul>`;
}

function renderSelectedInspector(entry, { variant = 'default', lang = 'ja' } = {}) {
  const en = lang === 'en';
  if (!entry) {
    if (variant === 'side') {
      return `
        <div class="pk-inspector-empty" data-testid="pk-inspector-empty">
          <div class="pk-inspector-empty-icon" aria-hidden="true">${renderAppIcon('search', { size: 32 })}</div>
          <strong>${en ? 'Kanji Details' : '漢字カルテ（詳細）'}</strong>
          <p>${
            en
              ? 'Tap any kanji from Needs Review, Mastered, or the Grade Kanji List to inspect On-yomi, Kun-yomi, Writing mastery, and English meanings.'
              : '左の「いま苦手な漢字」「できた漢字」「必修漢字一覧」から漢字をタップすると、ここに音読み・訓読み・書き別の習得状況が表示されます。'
          }</p>
        </div>`;
    }
    return '';
  }
  const on = modeSymbol(entry.onyomiStatus, entry.onyomiHasItems, lang);
  const kun = modeSymbol(entry.kunyomiStatus, entry.kunyomiHasItems, lang);
  const w = modeSymbol(entry.writingStatus, entry.inCurriculum, lang);
  const reasons = buildReasonChips(entry, lang);

  const onWordsHtml = renderInspectorWordList(entry.onyomiWords, lang);
  const kunWordsHtml = renderInspectorWordList(entry.kunyomiWords, lang);

  const vocabLine = entry.vocab
    ? en
      ? `Example: ${renderWordRuby(entry.vocab, entry.readingJa, entry.okurigana)}${entry.meaningEn ? ` <span class="pk-inspector-vocab-en">— ${escapeHtml(entry.meaningEn)}</span>` : ''}`
      : `代表語：${renderWordRuby(entry.vocab, entry.readingJa, entry.okurigana)}${entry.meaningEn ? ` <span class="pk-inspector-vocab-en">/ ${escapeHtml(entry.meaningEn)}</span>` : ''}`
    : en
      ? 'MEXT Elementary Kanji'
      : '学習データ拡張予定（文科省配当漢字）';

  return `
    <div class="pk-inspector is-${escapeHtml(variant)}" data-testid="parent-kanji-inspector">
      <div class="pk-inspector-top">
        <div class="pk-inspector-char is-${escapeHtml(entry.status)}">${escapeHtml(entry.char)}</div>
        <div class="pk-inspector-title-col">
          <div class="pk-inspector-head">
            <strong>${escapeHtml(
              entry.level && /^N[1-5]$/.test(String(entry.level))
                ? `JLPT ${entry.level}`
                : entry.level && /^(JH[1-3]|HS)$/.test(String(entry.level))
                  ? en
                    ? entry.level === 'HS'
                      ? 'High School'
                      : entry.level
                    : entry.level === 'HS'
                      ? '高校'
                      : `中${entry.level.slice(2)}`
                  : formatGradeLabel(entry.grade, lang)
            )}${en ? ' · ' : '・'}${escapeHtml(statusLabel(entry.status, lang))}</strong>
            <button type="button"
              class="pk-inspector-close"
              data-action="pk-close-inspector"
              data-testid="pk-close-inspector"
              aria-label="${en ? 'Close details' : '詳細をとじる'}">✕</button>
          </div>
          <span class="pk-inspector-vocab">${vocabLine}</span>
        </div>
      </div>
      <div class="pk-inspector-body">
        <div class="pk-inspector-modes" data-testid="pk-inspector-onkun">
          <span class="pk-mode-badge ${on.cls}">${en ? 'On-yomi' : '音読み'}${en ? ': ' : '：'}${on.symbol} ${on.label}</span>
          <span class="pk-mode-badge ${kun.cls}">${en ? 'Kun-yomi' : '訓読み'}${en ? ': ' : '：'}${kun.symbol} ${kun.label}</span>
          <span class="pk-mode-badge ${w.cls}">${en ? 'Writing' : '書き'}${en ? ': ' : '：'}${w.symbol} ${w.label}</span>
          ${reasons.map((tag) => `<span class="pk-reason-chip">${escapeHtml(tag)}</span>`).join('')}
        </div>
        <div class="pk-inspector-words">
          <div class="pk-word-group" data-testid="pk-inspector-on-words">
            <strong class="pk-word-label">${en ? 'On-yomi' : '音読み'}</strong>
            ${onWordsHtml}
          </div>
          <div class="pk-word-group" data-testid="pk-inspector-kun-words">
            <strong class="pk-word-label">${en ? 'Kun-yomi' : '訓読み'}</strong>
            ${kunWordsHtml}
          </div>
        </div>
      </div>
    </div>`;
}

function renderGradeTabs(coverage, activeKey, lang = 'ja') {
  const en = lang === 'en';
  const isTrackLevels = Boolean(
    coverage?.byLevel &&
      Array.isArray(coverage?.levels) &&
      (coverage?.trackId === 'jlpt' || coverage?.trackId === 'mext-sec')
  );
  if (isTrackLevels) {
    const ariaText =
      coverage.trackId === 'mext-sec'
        ? en
          ? 'Kanji list by Middle & High School stage'
          : '中学・高校 ステージ別漢字リスト'
        : en
          ? 'Kanji list by JLPT level'
          : 'JLPTレベル別漢字リスト';
    return `
      <div class="pk-grade-tabs" role="tablist" aria-label="${ariaText}">
        ${coverage.levels
          .map((lv) => {
            const gd = coverage.byLevel[lv];
            if (!gd) return '';
            const isActive = String(lv) === String(activeKey);
            return `
              <button type="button"
                class="pk-grade-tab ${isActive ? 'active' : ''}"
                role="tab"
                aria-selected="${isActive ? 'true' : 'false'}"
                data-action="pk-select-level"
                data-track-id="${escapeHtml(coverage.trackId)}"
                data-level="${escapeHtml(lv)}"
                data-testid="pk-level-tab-${escapeHtml(lv)}">
                <span class="pk-grade-tab-title">${escapeHtml(en ? gd.shortEn || lv : gd.shortJa || lv)}</span>
                <span class="pk-grade-tab-meta">${gd.studiedCount}/${gd.mextTotal}${en ? '' : '字'}</span>
                ${gd.weakCount > 0 ? `<span class="pk-grade-weak-dot" aria-label="${en ? `Needs review: ${gd.weakCount}` : `にがて ${gd.weakCount}字`}">${gd.weakCount}</span>` : ''}
              </button>`;
          })
          .join('')}
      </div>`;
  }
  return `
    <div class="pk-grade-tabs" role="tablist" aria-label="${en ? 'Kanji list by grade' : '学年別漢字リスト'}">
      ${[1, 2, 3, 4, 5, 6]
        .map((g) => {
          const gd = coverage.byGrade[g];
          const isActive = g === activeKey;
          return `
            <button type="button"
              class="pk-grade-tab ${isActive ? 'active' : ''}"
              role="tab"
              aria-selected="${isActive ? 'true' : 'false'}"
              data-action="pk-select-grade"
              data-grade="${g}"
              data-testid="pk-grade-tab-${g}">
              <span class="pk-grade-tab-title">${escapeHtml(formatGradeShort(g, lang))}</span>
              <span class="pk-grade-tab-meta">${gd.studiedCount}/${gd.mextTotal}${en ? '' : '字'}</span>
              ${gd.weakCount > 0 ? `<span class="pk-grade-weak-dot" aria-label="${en ? `Needs review: ${gd.weakCount}` : `にがて ${gd.weakCount}字`}">${gd.weakCount}</span>` : ''}
            </button>`;
        })
        .join('')}
    </div>`;
}

function renderFilterPills(gradeData, activeFilter, lang = 'ja') {
  const en = lang === 'en';
  const onSum = gradeData.onyomiSummary || { inPool: 0 };
  const kunSum = gradeData.kunyomiSummary || { inPool: 0 };
  const inProgCount = gradeData.inProgressCount ?? (gradeData.inProgressKanji || []).length;
  const filters = [
    { id: 'all', label: `${en ? 'All' : 'すべて'} (${gradeData.mextTotal})` },
    { id: 'weak', label: `${en ? 'Needs Review' : 'にがて'} (${gradeData.weakCount})` },
    { id: 'in_progress', label: `${en ? 'In Progress' : '習得途中'} (${inProgCount})` },
    { id: 'mastered', label: `${en ? 'Mastered' : 'できた'} (${gradeData.masteredCount})` },
    { id: 'onyomi', label: `${en ? 'On-yomi' : '音読み'} (${onSum.inPool})` },
    { id: 'kunyomi', label: `${en ? 'Kun-yomi' : '訓読み'} (${kunSum.inPool})` },
    { id: 'unseen', label: `${en ? 'Not Yet' : 'まだ'} (${gradeData.unseenCount})` },
  ];
  return `
    <div class="pk-filter-row" role="group" aria-label="${en ? 'Filter kanji' : '漢字の絞り込み'}">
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

function renderOnKunWritingBadges(k, lang = 'ja') {
  const en = lang === 'en';
  const on = modeSymbol(k.onyomiStatus, k.onyomiHasItems, lang);
  const kun = modeSymbol(k.kunyomiStatus, k.kunyomiHasItems, lang);
  const w = modeSymbol(k.writingStatus, k.inCurriculum, lang);
  return `
    <span class="pk-mini-pill ${on.cls}" title="${en ? `On-yomi: ${on.label}` : `音読み：${on.label}`}">${en ? 'On' : '音'}${on.symbol}</span>
    <span class="pk-mini-pill ${kun.cls}" title="${en ? `Kun-yomi: ${kun.label}` : `訓読み：${kun.label}`}">${en ? 'Kun' : '訓'}${kun.symbol}</span>
    <span class="pk-mini-pill ${w.cls}" title="${en ? `Writing: ${w.label}` : `書き：${w.label}`}">${en ? 'W' : '書'}${w.symbol}</span>`;
}

export function renderKanjiTileGridInner(
  gradeData,
  { filter = 'all', searchQuery = '', selectedChar = null, lang = 'ja' } = {}
) {
  const safeLang = sanitizeUiLang(lang);
  const en = safeLang === 'en';
  if (!gradeData || !Array.isArray(gradeData.kanji)) return '';
  const filtered = filterKanjiList(gradeData.kanji, filter, searchQuery);
  if (filtered.length === 0) {
    return `<div class="pk-empty-filter" data-testid="pk-empty-filter">${
      en
        ? 'No kanji matched your filter or search. Try clearing the search or choosing another filter.'
        : '条件に合う漢字はありません。絞り込みや検索ワードを変更してみてください。'
    }</div>`;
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
              title="${escapeHtml(k.char)} (${escapeHtml(statusLabel(k.status, safeLang))}${k.vocab ? ` · ${escapeHtml(formatFullVocab(k.vocab, k.okurigana))}` : ''}${en && k.meaningEn ? ` — ${escapeHtml(k.meaningEn)}` : ''})">
              <span>${escapeHtml(k.char)}</span>
            </button>`
    )
    .join('');
}

function renderLayoutA(
  gradeData,
  { filter, searchQuery = '', selectedChar, detailStyle, selectedSection, selectedEntry, lang = 'ja' }
) {
  const en = lang === 'en';
  const inProgressList = gradeData.inProgressKanji || gradeData.kanji.filter((k) => k.status === 'studied');
  const inlineSectionTarget =
    detailStyle === 'inline-section' && selectedEntry
      ? selectedSection === 'weak' && gradeData.weakKanji.length > 0
        ? 'weak'
        : selectedSection === 'in_progress' && inProgressList.length > 0
          ? 'in_progress'
          : selectedSection === 'mastered' && (gradeData.masteredKanji || []).length > 0
            ? 'mastered'
            : 'all'
      : null;

  const inlineInspectorFor = (sec) =>
    inlineSectionTarget === sec
      ? `<div class="pk-inline-inspector" data-testid="pk-inline-inspector" data-section="${sec}">${renderSelectedInspector(selectedEntry, { variant: 'inline', lang })}</div>`
      : '';

  const weakCardsHtml =
    gradeData.weakKanji.length === 0
      ? `<div class="pk-empty-weak">${renderAppIcon('sparkle', { size: 18 })} ${
          en
            ? `No tricky kanji in ${escapeHtml(formatGroupHeading(gradeData, 'en'))}! Keep up the great work.`
            : `${escapeHtml(gradeData.labelJa)}のにがて漢字はありません！この調子で進みましょう。`
        }</div>`
      : `<div class="pk-weak-spotlight-grid" data-testid="pk-weak-spotlight">
          ${gradeData.weakKanji
            .slice(0, 12)
            .map((k) => {
              const reasons = buildReasonChips(k, lang);
              return `
                <button type="button"
                  class="pk-weak-card ${selectedChar === k.char ? 'is-selected' : ''}"
                  data-action="pk-inspect-char"
                  data-section="weak"
                  data-char="${escapeHtml(k.char)}"
                  aria-pressed="${selectedChar === k.char ? 'true' : 'false'}">
                  <span class="pk-weak-char">${escapeHtml(k.char)}</span>
                  <div class="pk-weak-meta">
                    <strong>${escapeHtml(formatFullVocab(k.vocab || k.char, k.okurigana))} <small>${escapeHtml(formatFullReading(k.readingJa || '', k.okurigana))}${en && k.meaningEn ? ` · ${escapeHtml(k.meaningEn)}` : ''}</small></strong>
                    <div class="pk-weak-badges">
                      ${renderOnKunWritingBadges(k, lang)}
                      ${reasons.slice(0, 2).map((tag) => `<span class="pk-mini-pill is-reason">${escapeHtml(tag)}</span>`).join('')}
                    </div>
                  </div>
                </button>`;
            })
            .join('')}
        </div>`;

  const inProgressHtml =
    inProgressList.length === 0
      ? `<p class="pk-footnote" style="margin:0;">${
          en
            ? 'No kanji are currently in progress. Kanji where On-yomi, Kun-yomi, or Writing is partially mastered will appear here.'
            : '現在、習得途中の漢字はありません。音読み・訓読み・書きのうち一部をクリアした漢字がここに表示されます。'
        }</p>`
      : `<div class="pk-in-progress-spotlight-grid" data-testid="pk-in-progress-spotlight">
          ${inProgressList
            .slice(0, 12)
            .map(
              (k) => `
            <button type="button"
              class="pk-in-progress-card ${selectedChar === k.char ? 'is-selected' : ''}"
              data-action="pk-inspect-char"
              data-section="in_progress"
              data-char="${escapeHtml(k.char)}"
              aria-pressed="${selectedChar === k.char ? 'true' : 'false'}">
              <span class="pk-in-progress-char">${escapeHtml(k.char)}</span>
              <div class="pk-weak-meta">
                <strong>${escapeHtml(formatFullVocab(k.vocab || k.char, k.okurigana))} <small>${escapeHtml(formatFullReading(k.readingJa || '', k.okurigana))}${en && k.meaningEn ? ` · ${escapeHtml(k.meaningEn)}` : ''}</small></strong>
                <div class="pk-weak-badges">${renderOnKunWritingBadges(k, lang)}</div>
              </div>
            </button>`
            )
            .join('')}
        </div>`;

  const masteredList = gradeData.masteredKanji || [];
  const masteredHtml =
    masteredList.length === 0
      ? `<p class="pk-footnote" style="margin:0;">${
          en
            ? 'No fully mastered kanji yet. Once all available On-yomi, Kun-yomi, and Writing skills for a kanji are mastered, it moves here.'
            : 'まだ完全習得した漢字はありません。音読み・訓読み・書きのすべてをクリアするとここに表示されます。'
        }</p>`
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
                <strong>${escapeHtml(formatFullVocab(k.vocab || k.char, k.okurigana))} <small>${escapeHtml(formatFullReading(k.readingJa || '', k.okurigana))}${en && k.meaningEn ? ` · ${escapeHtml(k.meaningEn)}` : ''}</small></strong>
                <div class="pk-weak-badges">${renderOnKunWritingBadges(k, lang)}</div>
              </div>
            </button>`
            )
            .join('')}
        </div>`;

  return `
    <div class="pk-layout pk-layout-triage" data-testid="pk-layout-weak-first-triage">
      ${renderGradeProgressCard(gradeData, lang)}

      <section class="pk-section" data-testid="pk-section-weak">
        <div class="pk-section-head">
          <h4>${renderAppIcon('warning', { size: 20 })} ${
            en
              ? `Needs Review (Priority · ${gradeData.weakCount})`
              : `いま苦手な漢字（優先復習・${gradeData.weakCount}字）`
          }</h4>
          <span class="pk-section-sub">${
            en
              ? 'On-yomi / Kun-yomi / Writing (△ Weak · ◎ Mastered · ― Unseen)'
              : '音読み・訓読み・書き別（△にがて / ◎できた / ―未出題）'
          }</span>
        </div>
        ${inlineInspectorFor('weak')}
        ${weakCardsHtml}
      </section>

      <section class="pk-section" data-testid="pk-section-in-progress">
        <div class="pk-section-head">
          <h4>${renderAppIcon('repeat', { size: 20 })} ${
            en
              ? `In Progress (Partially Mastered · ${inProgressList.length})`
              : `習得途中の漢字（一部クリア・${inProgressList.length}字）`
          }</h4>
          <span class="pk-section-sub">${
            en
              ? 'Some of On / Kun / Writing mastered — remaining readings or writing still to go'
              : '音・訓・書きの一部を習得済み（残りの読み・書きを練習中）'
          }</span>
        </div>
        ${inlineInspectorFor('in_progress')}
        ${inProgressHtml}
      </section>

      <section class="pk-section" data-testid="pk-section-mastered">
        <div class="pk-section-head">
          <h4>${renderAppIcon('check', { size: 20 })} ${
            en
              ? `Fully Mastered Kanji (${masteredList.length})`
              : `できた漢字（完全習得・${masteredList.length}字）`
          }</h4>
          <span class="pk-section-sub">${en ? 'All available On / Kun / Writing mastered' : '音・訓・書きすべて習得済み'}</span>
        </div>
        ${inlineInspectorFor('mastered')}
        ${masteredHtml}
      </section>

      <section class="pk-section" data-testid="pk-section-all">
        <div class="pk-section-head">
          <h4>${renderAppIcon('list', { size: 20 })} ${
            en
              ? `${escapeHtml(formatGroupHeading(gradeData, 'en'))} Full Kanji List (${gradeData.mextTotal})`
              : `${escapeHtml(formatGroupHeading(gradeData, 'ja'))} 漢字一覧（全${gradeData.mextTotal}字）`
          }</h4>
          <span class="pk-legend">
            <i class="dot is-weak"></i>${en ? 'Weak' : 'にがて'}
            <i class="dot is-studied"></i>${en ? 'In Progress' : '習得途中'}
            <i class="dot is-mastered"></i>${en ? 'Mastered' : 'できた'}
            <i class="dot is-unseen"></i>${en ? 'Not Yet' : 'まだ'}
          </span>
        </div>
        <div class="pk-filter-toolbar">
          ${renderFilterPills(gradeData, filter, lang)}
          <div class="pk-search-wrap${searchQuery ? ' has-query' : ''}">
            <input type="search"
              class="pk-search-input"
              value="${escapeHtml(searchQuery)}"
              placeholder="${en ? 'Kanji, reading, or EN' : '漢字・読み・英語で検索'}"
              aria-label="${en ? 'Search kanji, reading, or English meaning (e.g. spring)' : '漢字・読み・英語で検索（例：春・はる）'}"
              data-action="pk-search-input"
              data-testid="pk-search-input"
              autocomplete="off" />
            <button type="button"
              class="pk-search-clear"
              data-action="pk-search-clear"
              data-testid="pk-search-clear"
              aria-label="${en ? 'Clear search' : '検索をクリア'}"
              ${searchQuery ? '' : 'hidden'}>✕</button>
          </div>
        </div>
        ${inlineInspectorFor('all')}
        <div class="pk-tile-grid is-compact" data-testid="pk-kanji-grid">
          ${renderKanjiTileGridInner(gradeData, { filter, searchQuery, selectedChar, lang })}
        </div>
      </section>
    </div>`;
}

function renderLayoutB(gradeData, { filter, selectedChar, lang = 'ja' }) {
  const en = lang === 'en';
  const filtered = filterKanjiList(gradeData.kanji, filter);

  return `
    <div class="pk-layout pk-layout-atlas" data-testid="pk-layout-kanji-atlas-grid">
      ${renderGradeProgressCard(gradeData, lang)}
      ${renderFilterPills(gradeData, filter, lang)}

      <div class="pk-tile-grid is-atlas" data-testid="pk-kanji-grid">
        ${filtered
          .map(
            (k) => `
          <button type="button"
            class="pk-atlas-cell is-${escapeHtml(k.status)} ${selectedChar === k.char ? 'is-selected' : ''}"
            data-action="pk-inspect-char"
            data-char="${escapeHtml(k.char)}"
            title="${escapeHtml(k.char)} (${escapeHtml(statusLabel(k.status, lang))})">
            <span class="pk-atlas-char">${escapeHtml(k.char)}</span>
            <span class="pk-atlas-tag">${escapeHtml(
              en
                ? k.status === 'weak'
                  ? 'Weak'
                  : k.status === 'mastered'
                    ? 'Done'
                    : k.status === 'studied'
                      ? 'WIP'
                      : 'New'
                : k.status === 'weak'
                  ? '要復習'
                  : k.status === 'mastered'
                    ? '済'
                    : k.status === 'studied'
                      ? '途中'
                      : '未'
            )}</span>
          </button>`
          )
          .join('')}
      </div>
    </div>`;
}

function renderLayoutC(gradeData, { filter, selectedChar, lang = 'ja' }) {
  const en = lang === 'en';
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
      : filter === 'in_progress'
        ? studiedList.filter((k) => k.status === 'studied')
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
      ${renderGradeProgressCard(gradeData, lang)}
      ${renderFilterPills(gradeData, filter, lang)}

      ${
        filter !== 'unseen'
          ? `<div class="pk-ledger-wrap">
              <div class="pk-ledger-head is-onkun">
                <span>${en ? 'Kanji' : '漢字'}</span>
                <span>${en ? 'Word' : '出題語'}</span>
                <span>${en ? 'On' : '音読み'}</span>
                <span>${en ? 'Kun' : '訓読み'}</span>
                <span>${en ? 'Write' : '書き'}</span>
              </div>
              ${
                visibleStudied.length === 0
                  ? `<div class="pk-empty-weak">${en ? 'No studied kanji match this filter yet.' : 'まだこの条件に当てはまる学習済み漢字はありません。'}</div>`
                  : visibleStudied
                      .map((k) => {
                        const on = modeSymbol(k.onyomiStatus, k.onyomiHasItems, lang);
                        const kun = modeSymbol(k.kunyomiStatus, k.kunyomiHasItems, lang);
                        const w = modeSymbol(k.writingStatus, k.inCurriculum, lang);
                        return `
                          <button type="button"
                            class="pk-ledger-row is-onkun is-${escapeHtml(k.status)} ${selectedChar === k.char ? 'is-selected' : ''}"
                            data-action="pk-inspect-char"
                            data-char="${escapeHtml(k.char)}">
                            <span class="pk-ledger-char">${escapeHtml(k.char)}</span>
                            <span class="pk-ledger-vocab">${escapeHtml(formatFullVocab(k.vocab || '—', k.okurigana))} <small>${escapeHtml(formatFullReading(k.readingJa || '', k.okurigana))}</small></span>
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
              <summary>${
                en
                  ? `Unseen ${escapeHtml(formatGroupHeading(gradeData, 'en'))} Kanji (${unseenList.length})`
                  : `まだ出ていない${escapeHtml(gradeData.labelJa)}の漢字（${unseenList.length}字）`
              }</summary>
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
    activeLevel = null,
    filter = 'all',
    searchQuery = '',
    layout = DEFAULT_PARENT_KANJI_LAYOUT,
    detailStyle = DEFAULT_KANJI_DETAIL_STYLE,
    selectedChar = null,
    selectedSection = null,
    showLayoutSwitcher = false,
    lang = 'ja',
  } = {}
) {
  const isJlptTrack = Boolean(
    kanjiCoverage && kanjiCoverage.trackId === 'jlpt' && kanjiCoverage.byLevel && Array.isArray(kanjiCoverage.levels)
  );
  const isSecondaryTrack = Boolean(
    kanjiCoverage && kanjiCoverage.trackId === 'mext-sec' && kanjiCoverage.byLevel && Array.isArray(kanjiCoverage.levels)
  );
  const isLevelTrack = isJlptTrack || isSecondaryTrack;
  if (!kanjiCoverage || (!kanjiCoverage.byGrade && !isLevelTrack)) return '';
  const safeLang = sanitizeUiLang(lang);
  const en = safeLang === 'en';
  const activeKey = isLevelTrack
    ? kanjiCoverage.byLevel[activeLevel]
      ? activeLevel
      : kanjiCoverage.levels[0]
    : kanjiCoverage.byGrade[activeGrade]
      ? activeGrade
      : 1;
  const gradeData = isLevelTrack ? kanjiCoverage.byLevel[activeKey] : kanjiCoverage.byGrade[activeKey];
  if (!gradeData) return '';
  const safeLayout = sanitizeParentKanjiLayout(layout, DEFAULT_PARENT_KANJI_LAYOUT);
  const safeDetailStyle = sanitizeKanjiDetailStyle(detailStyle, DEFAULT_KANJI_DETAIL_STYLE);
  const selectedEntry = selectedChar
    ? gradeData.kanji.find((k) => k.char === selectedChar) || null
    : null;

  const layoutBodyHtml =
    safeLayout === 'kanji-atlas-grid'
      ? renderLayoutB(gradeData, { filter, selectedChar, lang: safeLang })
      : safeLayout === 'reading-writing-ledger'
        ? renderLayoutC(gradeData, { filter, selectedChar, lang: safeLang })
        : renderLayoutA(gradeData, {
            filter,
            searchQuery,
            selectedChar,
            detailStyle: safeDetailStyle,
            selectedSection,
            selectedEntry,
            lang: safeLang,
          });

  const layoutSwitcherHtml = showLayoutSwitcher
    ? `<div class="pk-layout-bar">
         <span class="pk-layout-bar-label">${en ? 'Layout:' : '表示デザイン：'}</span>
         <div class="pk-layout-pills" role="group" aria-label="${en ? 'Kanji map layout' : '漢字マップのデザイン切替'}">
           ${PARENT_KANJI_LAYOUT_OPTIONS.map(
             (opt) => `
             <button type="button"
               class="pk-layout-pill ${opt.id === safeLayout ? 'active' : ''}"
               data-action="pk-switch-layout"
               data-layout="${escapeHtml(opt.id)}"
               aria-pressed="${opt.id === safeLayout ? 'true' : 'false'}">
               ${escapeHtml(opt.labelCode)}${en ? ' · ' : '・'}${escapeHtml(en ? (opt.nameEn || opt.id) : opt.nameJa)}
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
        <aside class="pk-side-inspector ${selectedEntry ? 'has-selection' : ''}" aria-label="${en ? 'Kanji details' : '漢字の詳しい情報'}">
          ${renderSelectedInspector(selectedEntry, { variant: 'side', lang: safeLang })}
        </aside>
      </div>`;
  } else if (safeDetailStyle === 'center-modal') {
    const modalHtml = selectedEntry
      ? `<div class="pk-modal-backdrop" data-action="pk-close-inspector" data-testid="pk-detail-center-modal" role="dialog" aria-modal="true" aria-label="${en ? 'Kanji details' : '漢字の詳しい情報'}">
           <div class="pk-modal-card">
             ${renderSelectedInspector(selectedEntry, { variant: 'modal', lang: safeLang })}
           </div>
         </div>`
      : '';
    contentHtml = `${layoutBodyHtml}${modalHtml}`;
  } else {
    const fallbackInline =
      safeLayout !== 'weak-first-triage' && selectedEntry
        ? `<div class="pk-inline-inspector" data-testid="pk-inline-inspector">${renderSelectedInspector(selectedEntry, { variant: 'inline', lang: safeLang })}</div>`
        : '';
    contentHtml = `<div data-testid="pk-detail-inline-section">${fallbackInline}${layoutBodyHtml}</div>`;
  }

  const trackAttr = isSecondaryTrack ? 'mext-sec' : isJlptTrack ? 'jlpt' : 'mext-elem';
  const totalStatLabel = isSecondaryTrack
    ? en
      ? 'Mid & High Jōyō'
      : '中学・高校 常用漢字'
    : isJlptTrack
      ? en
        ? 'JLPT Track Pool'
        : 'JLPT 対象漢字'
      : en
        ? 'MEXT Elementary'
        : '小学生 必修漢字';
  return `
    <div class="pk-root" data-testid="parent-kanji-coverage" data-kanji-detail-style="${escapeHtml(safeDetailStyle)}" data-kanji-track="${trackAttr}">
      <div class="pk-summary-strip">
        <div class="pk-summary-stat">
          <span>${totalStatLabel}</span>
          <strong>${Number(kanjiCoverage.totals.mextTotal || 0).toLocaleString(en ? 'en-US' : 'ja-JP')}${en ? '' : '字'}</strong>
        </div>
        <div class="pk-summary-stat is-studied">
          <span>${en ? 'In Progress' : '習得途中'}</span>
          <strong>${kanjiCoverage.totals.inProgressCount ?? 0}${en ? '' : '字'}</strong>
        </div>
        <div class="pk-summary-stat is-mastered">
          <span>${en ? 'Mastered' : 'できた'}</span>
          <strong>${kanjiCoverage.totals.masteredCount}${en ? '' : '字'}</strong>
        </div>
        <div class="pk-summary-stat is-weak">
          <span>${en ? 'Needs Review' : 'にがて'}</span>
          <strong>${kanjiCoverage.totals.weakCount}${en ? '' : '字'}</strong>
        </div>
      </div>

      ${renderGradeTabs(kanjiCoverage, activeKey, safeLang)}
      ${layoutSwitcherHtml}
      ${contentHtml}

      <p class="pk-footnote">
        ${
          isSecondaryTrack
            ? en
              ? `Showing all ${gradeData.mextTotal} ${escapeHtml(formatGroupHeading(gradeData, 'en'))} kanji (${gradeData.inCurriculumCount} verified with On/Kun reading, writing & KanjiVG strokes — part of all 2,136 official Jōyō kanji).`
              : `※ ${escapeHtml(formatGroupHeading(gradeData, 'ja'))}の全${gradeData.mextTotal}字を表示しています（小学校1,026字＋中・高1,110字＝常用漢字全2,136字に対応／全字に音訓・書き順データを収録）。`
            : isJlptTrack
              ? en
                ? `Showing all ${gradeData.mextTotal} ${escapeHtml(formatGroupHeading(gradeData, 'en'))} kanji (${gradeData.inCurriculumCount} verified with reading, writing & KanjiVG strokes). Mastery is shared automatically with MEXT grades.`
                : `※ ${escapeHtml(formatGroupHeading(gradeData, 'ja'))}の${gradeData.mextTotal}字を表示しています（全字に読み・書き・書き順データを収録／小学校コースと習得状況は自動共有されます）。`
              : en
                ? `Showing all ${gradeData.mextTotal} official MEXT 2020 ${escapeHtml(formatGradeLabel(gradeData.grade, 'en'))} kanji (${gradeData.inCurriculumCount} included in practice exercises). Tap any tile to view On-yomi, Kun-yomi, Writing status, and English meanings.`
                : `※ ${escapeHtml(gradeData.labelJa)}は文部科学省2020年度配当表の全${gradeData.mextTotal}字を表示しています（現在の問題収録：${gradeData.inCurriculumCount}字／枠線付きタイルが収録済み漢字）。タイルをタップすると音読み・訓読み・書き別の詳細が表示されます。`
        }
      </p>
    </div>`;
}
