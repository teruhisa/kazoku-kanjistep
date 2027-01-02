/**
 * Single-responsibility UI renderer: Parent Portal Today's Problem Roster View.
 *
 * Displays all 4 daily sessions (Completed, In-Progress, Upcoming) with:
 *  - Daily Freshness & Overlap Summary (unique problems, unique kanji, wrong-item retries vs repeats)
 *  - Interactive round selector (defaulting to the child's active/next round, or All 4 Rounds)
 *  - Mode / status quick filters (All, Reading, Writing, Missed / Retry)
 *  - Live per-question status badges (◎ Clean, ○ Effort, ✕ Retrying, △ Revealed, ⏭ Skipped, ▶ Now, Upcoming)
 *  - One-click kanji drill-down straight into the Kanji List inspector.
 */

import { renderAppIcon } from './appIcons.js';
import { sanitizeUiLang } from './i18n.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTimeShort(iso) {
  if (typeof iso !== 'string' || !iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatDateHeading(dateKey, lang = 'ja') {
  const en = lang === 'en';
  if (typeof dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    return dateKey || '';
  }
  const [y, m, d] = dateKey.split('-').map(Number);
  return en ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : `${y}年${m}月${d}日`;
}

function getRoundStatusMeta(round, lang = 'ja') {
  const en = lang === 'en';
  if (round.status === 'completed') {
    const timeStr = formatTimeShort(round.completedAt);
    return {
      cls: 'is-completed',
      pillText: en ? `Done${timeStr ? ` · ${timeStr}` : ''}` : `完了${timeStr ? `（${timeStr}）` : ''}`,
      shortPill: en ? 'Done' : '完了',
    };
  }
  if (round.status === 'in_progress') {
    const pos = Math.min((round.currentIndex || 0) + 1, Math.max(1, round.stats.totalSteps));
    return {
      cls: 'is-active',
      pillText: en
        ? `Now Playing · #${pos}/${round.stats.totalSteps}`
        : `いま挑戦中（${pos}/${round.stats.totalSteps}問目）`,
      shortPill: en ? 'Now' : '挑戦中',
    };
  }
  if (round.isNextUp) {
    return {
      cls: 'is-next',
      pillText: en ? 'Up Next' : 'つぎのセット',
      shortPill: en ? 'Next' : 'つぎ',
    };
  }
  return {
    cls: 'is-upcoming',
    pillText: en ? 'Scheduled' : '予定',
    shortPill: en ? 'Planned' : '予定',
  };
}

function getStepOutcomeMeta(outcome, lang = 'ja') {
  const en = lang === 'en';
  switch (outcome) {
    case 'clean':
      return {
        cls: 'is-clean',
        label: en ? '◎ Clean' : '◎ 一発',
        title: en ? 'Clean Correct (1st try)' : '一発正解',
      };
    case 'effort':
      return {
        cls: 'is-effort',
        label: en ? '○ Assisted' : '○ 努力',
        title: en ? 'Correct with hint or retry' : '正解（ヒント/再挑戦）',
      };
    case 'wrong':
      return {
        cls: 'is-wrong',
        label: en ? '✕ Retry' : '✕ 再挑戦',
        title: en ? 'Incorrect — retrying now' : 'まちがい・再挑戦中',
      };
    case 'gave_up':
      return {
        cls: 'is-missed',
        label: en ? '△ Revealed' : '△ こたえを見た',
        title: en ? 'Answer revealed (Give Up)' : 'こたえを見た',
      };
    case 'skipped':
      return {
        cls: 'is-skipped',
        label: en ? '⏭ Skip' : '⏭ スキップ',
        title: en ? 'Skipped' : 'スキップ',
      };
    case 'current':
      return {
        cls: 'is-current',
        label: en ? '▶ Now' : '▶ いま',
        title: en ? 'Active question right now' : 'いまこの問題に挑戦中',
      };
    default:
      return {
        cls: 'is-upcoming',
        label: en ? 'Next' : '予定',
        title: en ? 'Upcoming' : 'これから出題',
      };
  }
}

function filterRosterSteps(steps, filter = 'all') {
  if (!Array.isArray(steps)) return [];
  if (filter === 'reading') return steps.filter((s) => s.mode === 'reading');
  if (filter === 'writing') return steps.filter((s) => s.mode === 'writing');
  if (filter === 'attention') {
    return steps.filter(
      (s) =>
        s.isWeakRetry ||
        s.outcome === 'wrong' ||
        s.outcome === 'gave_up' ||
        s.outcome === 'skipped' ||
        s.outcome === 'effort'
    );
  }
  return steps;
}

function renderRosterStepRow(step, round, roster, lang = 'ja') {
  const en = lang === 'en';
  const outcomeMeta = getStepOutcomeMeta(step.outcome, lang);
  const modeCls = step.mode === 'writing' ? 'is-writing' : 'is-reading';
  const modeLabel = step.mode === 'writing' ? (en ? 'W' : '書') : en ? 'R' : '読';
  const modeTitle = step.mode === 'writing' ? (en ? 'Writing' : '書き問題') : en ? 'Reading' : '読み問題';
  const scopeBadge = en ? step.gradeLabelEn : step.gradeLabelJa;
  const isCurrentRow = step.outcome === 'current' || step.outcome === 'wrong';
  const hasJumpKanji = Boolean(step.primaryKanji);
  const jumpTrack =
    roster.learningTrack === 'mext-sec' && step.stage
      ? 'mext-sec'
      : roster.learningTrack === 'jlpt'
        ? 'jlpt'
        : 'mext-elem';
  const jumpLevel =
    jumpTrack === 'mext-sec'
      ? step.stage || roster.trackLevel
      : jumpTrack === 'jlpt'
        ? roster.trackLevel
        : String(step.grade);

  const retryTag = step.isWeakRetry
    ? `<span class="pr-tag is-retry" data-testid="pr-weak-retry-badge" title="${escapeHtml(en ? 'Carried over from an earlier miss' : '前回まちがえた問題からの復習')}">${en ? 'Retry' : '復習'}</span>`
    : step.isRepeatedToday
      ? `<span class="pr-tag is-repeat">${en ? 'Repeat' : '重複'}</span>`
      : '';

  const wordTooltip = hasJumpKanji
    ? en
      ? `Inspect "${step.primaryKanji}" in Kanji List${step.meaningEn ? ` — ${step.meaningEn}` : ''}`
      : `「${step.primaryKanji}」を漢字リストで確認${step.meaningEn ? `（${step.meaningEn}）` : ''}`
    : step.meaningEn || '';

  const kanjiActionAttrs = hasJumpKanji
    ? `data-action="jump-kanji-char" data-track-id="${escapeHtml(jumpTrack)}" data-grade="${step.grade}" data-level="${escapeHtml(jumpLevel)}" data-char="${escapeHtml(step.primaryKanji)}"`
    : '';

  return `
    <div class="pr-step-row ${isCurrentRow ? 'is-current-row' : ''} ${step.isWeakRetry ? 'is-retry-row' : ''}" data-testid="pp-roster-step-${round.roundNumber}-${step.number}">
      <div class="pr-step-top">
        <div class="pr-step-badges">
          <span class="pr-step-num">${step.number}</span>
          <span class="pr-mode-pill ${modeCls}" title="${escapeHtml(modeTitle)}">${escapeHtml(modeLabel)}</span>
          ${scopeBadge ? `<span class="pr-scope-tag">${escapeHtml(scopeBadge)}</span>` : ''}
          ${retryTag}
        </div>
        <span class="pr-outcome-pill ${outcomeMeta.cls}" data-outcome="${escapeHtml(step.outcome)}" title="${escapeHtml(outcomeMeta.title)}">${escapeHtml(outcomeMeta.label)}</span>
      </div>
      <div class="pr-step-word-line">
        ${
          hasJumpKanji
            ? `<button type="button" class="pr-word-btn" ${kanjiActionAttrs} title="${escapeHtml(wordTooltip)}">
                 <strong class="pr-step-vocab">${escapeHtml(step.vocab)}</strong>
                 <span class="pr-step-reading">${escapeHtml(step.reading)}</span>
               </button>`
            : `<span class="pr-word-static" title="${escapeHtml(wordTooltip)}"><strong class="pr-step-vocab">${escapeHtml(step.vocab)}</strong><span class="pr-step-reading">${escapeHtml(step.reading)}</span></span>`
        }
      </div>
      ${en && step.meaningEn ? `<div class="pr-step-en" title="${escapeHtml(step.meaningEn)}">${escapeHtml(step.meaningEn)}</div>` : ''}
    </div>`;
}

function renderRoundCard(round, roster, { filter = 'all', lang = 'ja' } = {}) {
  const en = lang === 'en';
  const statusMeta = getRoundStatusMeta(round, lang);
  const visibleSteps = filterRosterSteps(round.steps, filter);
  const st = round.stats;

  const miniStatsParts = [];
  if (round.status === 'completed' || round.status === 'in_progress') {
    miniStatsParts.push(en ? `◎ ${st.cleanCount}` : `◎ 一発 ${st.cleanCount}`);
    if (st.effortCount > 0) miniStatsParts.push(en ? `○ ${st.effortCount}` : `○ 努力 ${st.effortCount}`);
    if (st.missedCount > 0) miniStatsParts.push(en ? `△ ${st.missedCount}` : `△ ミス ${st.missedCount}`);
    if (st.skippedCount > 0) miniStatsParts.push(en ? `⏭ ${st.skippedCount}` : `⏭ ${st.skippedCount}`);
  } else {
    miniStatsParts.push(
      en
        ? `${st.readingCount} Read · ${st.writingCount} Write`
        : `読み ${st.readingCount}問 · 書き ${st.writingCount}問`
    );
  }
  if (st.weakRetryCount > 0) {
    miniStatsParts.push(
      en ? `Retry ×${st.weakRetryCount}` : `前回ミス復習 ×${st.weakRetryCount}`
    );
  }

  return `
    <section class="pp-card pr-round-card ${statusMeta.cls}" data-testid="pp-roster-round-${round.roundNumber}">
      <div class="pr-round-head">
        <div class="pr-round-title-wrap">
          <span class="pr-round-num">${en ? `Round ${round.roundNumber}` : `第${round.roundNumber}回`}</span>
          <span class="pr-set-chip">${escapeHtml(round.setLabelJa || `セット${round.roundNumber}`)}</span>
          <span class="pr-status-pill ${statusMeta.cls}" data-testid="pp-roster-round-status-${round.roundNumber}">${escapeHtml(statusMeta.pillText)}</span>
        </div>
        <div class="pr-round-stats">
          ${miniStatsParts.map((part) => `<span class="pr-mini-stat">${escapeHtml(part)}</span>`).join('')}
        </div>
      </div>
      ${
        round.legacySummaryOnly
          ? `<p class="pr-empty-note">${
              en
                ? 'This round was completed before detailed roster logging was enabled.'
                : 'この回は詳細ログ対応前に完了したため、問題一覧は記録されていません。'
            }</p>`
          : visibleSteps.length === 0
            ? `<p class="pr-empty-note">${
                en
                  ? 'No problems match the selected filter in this round.'
                  : 'この回に絞り込み条件と一致する問題はありません。'
              }</p>`
            : `<div class="pr-step-list" data-testid="pp-roster-step-list-${round.roundNumber}">
                 ${visibleSteps.map((step) => renderRosterStepRow(step, round, roster, lang)).join('')}
               </div>`
      }
    </section>`;
}

/**
 * Renders the complete Parent Portal Today's Problem Roster tab.
 */
export function renderParentDailyRosterView(
  roster,
  { selectedRound = 'active', filter = 'all', lang = 'ja' } = {}
) {
  const safeLang = sanitizeUiLang(lang);
  const en = safeLang === 'en';
  if (!roster || !Array.isArray(roster.rounds)) {
    return `<div class="pp-card"><p>${en ? 'No daily roster available yet.' : 'きょうの問題リストを読み込めませんでした。'}</p></div>`;
  }

  const sum = roster.summary;
  const resolvedRound =
    selectedRound === 'all'
      ? 'all'
      : Number.isInteger(Number(selectedRound)) &&
          roster.rounds.some((r) => r.roundNumber === Number(selectedRound))
        ? Number(selectedRound)
        : roster.activeRoundNumber;

  const visibleRounds =
    resolvedRound === 'all'
      ? roster.rounds
      : roster.rounds.filter((r) => r.roundNumber === resolvedRound);

  const dateText = formatDateHeading(roster.dateKey, safeLang);
  const scopeText = en ? roster.scopeLabelEn : roster.scopeLabelJa;
  const freshnessHealthy = sum.nonWeakRepeatCount === 0;

  const modeFilters = [
    { id: 'all', label: en ? 'All' : 'すべて' },
    { id: 'reading', label: en ? 'Reading' : '読みのみ' },
    { id: 'writing', label: en ? 'Writing' : '書きのみ' },
    { id: 'attention', label: en ? 'Missed / Retry' : 'ミス・復習のみ' },
  ];

  return `
    <div class="pp-card" data-testid="pp-roster-summary">
      <div class="pr-header-row">
        <div>
          <h2 style="margin:0;">${renderAppIcon('list', { size: 22 })} ${
            en ? `Today's Problem Roster` : 'きょうの問題リスト（1日の出題ローテーション）'
          }</h2>
          <p class="pr-subtitle">
            ${escapeHtml(dateText)} · ${escapeHtml(scopeText)}${
              roster.includeLowerGrades
                ? en
                  ? ' (with lower-grade review mix)'
                  : '（復習ミックスON）'
                : ''
            } — ${
              en
                ? 'Inspect every problem your child is working through today. Sets cycle across the full pool with minimal overlap (repeating at most 2 missed items per round).'
                : 'お子さまが今日取り組む全4回分の問題一覧です。問題疲れを防ぐため重複を最小限に抑え、前回まちがえた問題のみ最大2問までやさしく再出題します。'
            }
          </p>
        </div>
      </div>

      <div class="pp-kpi-grid" style="margin-bottom:12px;">
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? "Today's Rounds" : 'きょうの進行'}</div>
          <div class="pp-kpi-val" data-testid="pr-kpi-rounds">${sum.completedRounds} / ${sum.totalRounds}${en ? '' : '<small style="font-size:13px;font-weight:700;">回</small>'}</div>
          <div class="pp-kpi-sub">${
            sum.hasInProgressRound
              ? en
                ? `Round ${roster.activeRoundNumber} in progress`
                : `第${roster.activeRoundNumber}回に挑戦中`
              : sum.completedRounds >= sum.totalRounds
                ? en
                  ? 'All rounds complete!'
                  : '本日の4回すべて完了！'
                : en
                  ? `Next: Round ${roster.activeRoundNumber}`
                  : `つぎは第${roster.activeRoundNumber}回`
          }</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? 'Unique Problems' : 'ユニーク問題数'}</div>
          <div class="pp-kpi-val" data-testid="pr-kpi-unique">${sum.uniqueItems} / ${sum.totalProblems}</div>
          <div class="pp-kpi-sub">${
            en
              ? `${sum.uniqueKanji} distinct target kanji today`
              : `本日の対象漢字 ${sum.uniqueKanji}字`
          }</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? 'Freshness Rate' : 'かぶりなし率'}</div>
          <div class="pp-kpi-val" style="color:${freshnessHealthy ? '#15803D' : '#B45309'};" data-testid="pr-kpi-freshness">${sum.freshnessPct}%</div>
          <div class="pp-kpi-sub">${
            freshnessHealthy
              ? en
                ? '0 unnecessary repeats today'
                : '不要な重複 0問（良好な循環）'
              : en
                ? `${sum.nonWeakRepeatCount} repeated non-missed`
                : `通常重複 ${sum.nonWeakRepeatCount}問`
          }</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? 'Missed Retries' : '前回ミス復習'}</div>
          <div class="pp-kpi-val" data-testid="pr-kpi-retries">${sum.weakRetryCount}${en ? '' : '<small style="font-size:13px;font-weight:700;">問</small>'}</div>
          <div class="pp-kpi-sub">${
            en
              ? 'Capped ≤2/round to avoid fatigue'
              : '1回あたり最大2問まで（疲れ防止）'
          }</div>
        </div>
      </div>

      <div class="pr-controls" data-testid="pp-roster-controls">
        <div class="pr-round-bar" role="tablist" aria-label="${en ? 'Select round' : '回の切り替え'}">
          <div class="pr-round-pills">
            ${roster.rounds
              .map((r) => {
                const meta = getRoundStatusMeta(r, safeLang);
                const isSelected = resolvedRound === r.roundNumber;
                return `
                  <button type="button"
                    role="tab"
                    aria-selected="${isSelected ? 'true' : 'false'}"
                    class="pr-round-pill ${meta.cls} ${isSelected ? 'active' : ''}"
                    data-action="pr-select-round"
                    data-round="${r.roundNumber}"
                    data-testid="pr-round-pill-${r.roundNumber}">
                    <span>${en ? `Round ${r.roundNumber}` : `第${r.roundNumber}回`}</span>
                    <small>${escapeHtml(meta.shortPill)}</small>
                  </button>`;
              })
              .join('')}
          </div>
          <span class="pr-round-divider" aria-hidden="true"></span>
          <button type="button"
            role="tab"
            aria-selected="${resolvedRound === 'all' ? 'true' : 'false'}"
            class="pr-round-pill is-all ${resolvedRound === 'all' ? 'active' : ''}"
            data-action="pr-select-round"
            data-round="all"
            data-testid="pr-round-pill-all">
            <span class="pr-all-title">${renderAppIcon('list', { size: 15 })} ${en ? 'All 4 Rounds' : '全4回一覧'}</span>
            <span class="pr-all-count">${en ? `${sum.totalProblems} Qs` : `全${sum.totalProblems}問`}</span>
          </button>
        </div>

        <div class="pr-filter-pills" role="group" aria-label="${en ? 'Filter problems' : '問題の絞り込み'}">
          ${modeFilters
            .map(
              (f) => `
            <button type="button"
              class="pk-filter-pill ${filter === f.id ? 'active' : ''}"
              data-action="pr-filter"
              data-filter="${f.id}"
              data-testid="pr-filter-${f.id}"
              aria-pressed="${filter === f.id ? 'true' : 'false'}">
              ${escapeHtml(f.label)}
            </button>`
            )
            .join('')}
        </div>
      </div>
    </div>

    <div class="pr-rounds-stack" data-testid="pp-roster-rounds">
      ${visibleRounds.map((r) => renderRoundCard(r, roster, { filter, lang: safeLang })).join('')}
    </div>`;
}
