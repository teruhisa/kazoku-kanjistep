/**
 * Single-responsibility UI renderer: Parent Rewards Shop & Learning Streak Calendar Drawer.
 *
 * Pure HTML builder + math Parent Gate generator for:
 *  1. Positive Coin Wallet & Parent-Approved Reward Exchange (TV time, treats, custom rewards)
 *  2. Monthly Learning Streak Calendar showing studied days vs skipped days for parents
 */

import { buildMonthCalendar } from '../../src/domain/streakCalendar.js';

const REWARD_ICON_OPTIONS = Object.freeze(['📺', '🎮', '🍨', '📚', '🎁', '⭐', '🎨', '🚲', '🍕', '🎬']);
const WEEKDAY_HEADERS = Object.freeze(['日', '月', '火', '水', '木', '金', '土']);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function createParentGateChallenge(seed = Date.now()) {
  const factorsA = [6, 7, 8, 9];
  const factorsB = [4, 6, 7, 8, 9];
  const a = factorsA[Math.abs(Math.floor(seed)) % factorsA.length];
  const b = factorsB[Math.abs(Math.floor(seed / 7)) % factorsB.length];
  return {
    a,
    b,
    prompt: `${a} × ${b} = ?`,
    answer: a * b,
  };
}

function formatIsoShort(iso) {
  if (typeof iso !== 'string' || !iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${d.getFullYear()}/${mm}/${dd} ${hh}:${min}`;
}

function renderRewardsTab(
  payload,
  { parentUnlocked, parentGate, parentGateError, rewardStatusMessage, rewardErrorMessage }
) {
  const rewards = payload.rewards;
  const rules = rewards.rules;
  const coins = rewards.coins || 0;

  const gateBannerHtml = parentUnlocked
    ? `<div class="parent-gate-banner unlocked" data-testid="parent-gate-unlocked">
         <span>🔓 <strong>おとなモード解除中 · Parent Mode Unlocked</strong> — You can approve coin exchanges and edit rewards.</span>
         <button type="button" class="mini-btn" data-action="lock-parent-gate" data-testid="parent-gate-lock-btn">🔒 Lock</button>
       </div>`
    : `<div class="parent-gate-banner locked" data-testid="parent-gate-panel">
         <div class="parent-gate-info">
           <strong>🔒 おとな確認 (Parent Approval)</strong>
           <span>Parents: solve to exchange coins for TV time or edit rewards.</span>
         </div>
         <form class="parent-gate-form" data-action="unlock-parent-gate" autocomplete="off">
           <span class="parent-gate-question" data-testid="parent-gate-question">${escapeHtml(parentGate.prompt)}</span>
           <input type="text"
             inputmode="numeric"
             pattern="[0-9]*"
             class="parent-gate-input"
             data-testid="parent-gate-input"
             placeholder="答え"
             aria-label="Parent math check answer"
             autocomplete="off" />
           <button type="submit" class="btn btn-primary" data-testid="parent-gate-unlock-btn">Unlock</button>
         </form>
         ${parentGateError ? `<p class="parent-gate-error" data-testid="parent-gate-error">${escapeHtml(parentGateError)}</p>` : ''}
       </div>`;

  const errorHtml = rewardErrorMessage
    ? `<div class="reward-error-banner" data-testid="reward-error-banner" role="alert">⚠️ ${escapeHtml(rewardErrorMessage)}</div>`
    : '';

  const statusHtml = rewardStatusMessage
    ? `<div class="reward-toast" data-testid="reward-status-toast" role="status">${escapeHtml(rewardStatusMessage)}</div>`
    : '';

  const catalogHtml = rewards.catalog
    .map((item) => {
      const canAfford = coins >= item.cost;
      const missing = Math.max(0, item.cost - coins);
      const redeemDisabled = !parentUnlocked || !canAfford;
      const redeemLabel = !parentUnlocked
        ? '🔒 Parent Only'
        : canAfford
          ? '🎁 交換する (Redeem)'
          : `あと ${missing} 🪙`;
      return `
        <div class="reward-card ${canAfford ? 'affordable' : ''}" data-testid="reward-card-${escapeHtml(item.id)}">
          <div class="reward-card-left">
            <span class="reward-icon" aria-hidden="true">${escapeHtml(item.icon)}</span>
            <div>
              <div class="reward-title-ja">${escapeHtml(item.titleJa)}</div>
              <div class="reward-title-en">${escapeHtml(item.titleEn)}</div>
              <div class="reward-cost-pill">🪙 ${item.cost} コイン</div>
            </div>
          </div>
          <div class="reward-card-actions">
            <button type="button"
              class="btn ${canAfford && parentUnlocked ? 'btn-success' : ''}"
              data-action="redeem-reward"
              data-reward-id="${escapeHtml(item.id)}"
              data-testid="redeem-reward-btn-${escapeHtml(item.id)}"
              ${redeemDisabled ? 'disabled' : ''}>
              ${escapeHtml(redeemLabel)}
            </button>
            ${
              parentUnlocked
                ? `<button type="button"
                     class="mini-btn reward-delete-btn"
                     data-action="remove-parent-reward"
                     data-reward-id="${escapeHtml(item.id)}"
                     data-testid="remove-reward-btn-${escapeHtml(item.id)}"
                     aria-label="Remove ${escapeHtml(item.titleEn)}">
                     🗑
                   </button>`
                : ''
            }
          </div>
        </div>`;
    })
    .join('');

  const addFormHtml = parentUnlocked
    ? `<form class="add-reward-form" data-action="add-parent-reward" data-testid="add-parent-reward-form" autocomplete="off">
         <h3 class="hub-subhead">➕ おとな用：あたらしいごほうびを追加 (Add Custom Reward)</h3>
         <div class="add-reward-fields">
           <select class="add-reward-select" name="icon" data-testid="new-reward-icon" aria-label="Reward icon">
             ${REWARD_ICON_OPTIONS.map((ic) => `<option value="${ic}">${ic}</option>`).join('')}
           </select>
           <input type="text"
             class="add-reward-input"
             name="titleJa"
             data-testid="new-reward-title-ja"
             placeholder="例: 公園で30ふん遊ぶ / Park 30 min"
             maxlength="60"
             required />
           <input type="number"
             class="add-reward-cost"
             name="cost"
             data-testid="new-reward-cost"
             placeholder="コイン"
             min="1"
             max="9999"
             value="60"
             required />
           <button type="submit" class="btn btn-primary" data-testid="add-reward-submit-btn">追加 (Add)</button>
         </div>
       </form>`
    : '';

  const redemptionsHtml =
    rewards.redemptions.length === 0
      ? `<p class="hub-muted">まだ交換したごほうびはありません。コインをためて交換しよう！ (No rewards exchanged yet.)</p>`
      : `<div class="redemption-list" data-testid="redemption-history-list">
           ${rewards.redemptions
             .slice(0, 15)
             .map(
               (entry) => `
             <div class="redemption-row" data-testid="redemption-entry-${escapeHtml(entry.id)}">
               <span aria-hidden="true">${escapeHtml(entry.icon)}</span>
               <div class="redemption-info">
                 <strong>${escapeHtml(entry.titleJa)}</strong>
                 <span class="redemption-date">${escapeHtml(formatIsoShort(entry.redeemedAt))}</span>
               </div>
               <span class="redemption-cost">-🪙 ${entry.cost}</span>
             </div>`
             )
             .join('')}
         </div>`;

  return `
    <div class="wallet-hero" data-testid="rewards-wallet-hero">
      <div class="wallet-balance">
        <span class="wallet-label">いまのコイン · Available Coins</span>
        <strong class="wallet-amount" data-testid="wallet-coin-balance">🪙 ${coins}</strong>
      </div>
      <div class="wallet-meta">
        <span>累計 (Earned): <strong>${rewards.lifetimeCoins}</strong></span>
        <span>交換済 (Spent): <strong>${rewards.spentCoins}</strong></span>
      </div>
      <div class="coin-rules-strip">
        <span>💮 正解 +${rules.CLEAN_CORRECT}</span>
        <span>💪 がんばり +${rules.EFFORT_CORRECT}</span>
        <span>↩️ 読み2回目〜 -${rules.READING_RETRY_PENALTY}ずつ (最低+${rules.MIN_EFFORT_COINS})</span>
        <span>🔥 ${rules.COMBO_EVERY}連続 +${rules.COMBO_BONUS}</span>
        <span>🎓 復習クリア +${rules.BANK_GRADUATION_BONUS}</span>
        <span>🏁 完了 +${rules.CHAINED_SESSION_BONUS}</span>
      </div>
    </div>

    ${gateBannerHtml}
    ${errorHtml}
    ${statusHtml}

    <div class="rewards-catalog" data-testid="rewards-catalog">
      ${catalogHtml || '<p class="hub-muted">No rewards configured.</p>'}
    </div>

    ${addFormHtml}

    <div class="hub-section-divider">
      <div class="hub-section-head">
        <h3 class="hub-subhead">📜 ごほうび交換きろく (Redemption History)</h3>
        ${
          parentUnlocked
            ? `<button type="button" class="mini-btn" data-action="reset-parent-rewards" data-testid="reset-rewards-btn">↻ Defaults</button>`
            : ''
        }
      </div>
      ${redemptionsHtml}
    </div>`;
}

function renderCalendarTab(payload, { calendarYear, calendarMonth }) {
  const calData = payload.streakCalendar;
  const stats = calData.stats;
  const monthModel = buildMonthCalendar(calData.studyHistory, {
    year: calendarYear,
    month: calendarMonth,
    todayDateKey: calData.todayDateKey,
  });

  const summary = monthModel.summary;

  const weekdayRow = WEEKDAY_HEADERS.map(
    (day, idx) =>
      `<div class="cal-weekday ${idx === 0 ? 'sun' : idx === 6 ? 'sat' : ''}">${day}</div>`
  ).join('');

  const weeksHtml = monthModel.weeks
    .map((week) =>
      week
        .map((cell) => {
          if (!cell.inMonth) {
            return `<div class="cal-cell empty" aria-hidden="true"></div>`;
          }
          let markerHtml = '';
          let titleText = cell.dateKey;
          if (cell.status === 'studied') {
            markerHtml = `<span class="cal-stamp" aria-hidden="true">💮</span><span class="cal-sub">${cell.itemsAnswered}問</span>`;
            titleText = `${cell.dateKey}: Studied ${cell.itemsAnswered} items (Read ${cell.readingDone} / Write ${cell.writingDone}), +${cell.coinsEarned} coins`;
          } else if (cell.status === 'skipped') {
            markerHtml = `<span class="cal-skip-mark" aria-hidden="true">✕</span><span class="cal-sub">おやすみ</span>`;
            titleText = `${cell.dateKey}: Skipped (no study recorded)`;
          } else if (cell.status === 'today_pending') {
            markerHtml = `<span class="cal-today-dot">きょう</span>`;
            titleText = `${cell.dateKey}: Today (not studied yet)`;
          }

          return `
            <div class="cal-cell status-${escapeHtml(cell.status)} ${cell.isToday ? 'is-today' : ''}"
              data-testid="cal-day-${escapeHtml(cell.dateKey)}"
              data-day-status="${escapeHtml(cell.status)}"
              title="${escapeHtml(titleText)}">
              <span class="cal-day-num">${cell.day}</span>
              ${markerHtml}
            </div>`;
        })
        .join('')
    )
    .join('');

  const skippedSummaryHtml =
    summary.skippedDays > 0
      ? `<div class="cal-skipped-alert" data-testid="skipped-days-summary">
           <strong>⚠️ この月のスキップした日 (Skipped Days): ${summary.skippedDays}日</strong>
           <p>${summary.skippedDates.map((d) => escapeHtml(d.slice(5).replace('-', '/'))).join('、')}</p>
         </div>`
      : `<div class="cal-perfect-note" data-testid="skipped-days-summary">
           <strong>🌟 この月はスキップなし！</strong>
           <span>${summary.studiedDays > 0 ? `${summary.studiedDays}日しっかり学習しています！` : '学習を始めるとここに記録されます。'}</span>
         </div>`;

  return `
    <div class="streak-kpi-grid" data-testid="streak-kpi-grid">
      <div class="streak-kpi highlight">
        <strong data-testid="streak-current-days">🔥 ${stats.currentStreak}日</strong>
        <span>連続学習 (Streak)</span>
      </div>
      <div class="streak-kpi">
        <strong data-testid="streak-longest-days">🏆 ${stats.longestStreak}日</strong>
        <span>最長きろく (Best)</span>
      </div>
      <div class="streak-kpi good">
        <strong data-testid="calendar-studied-days">💮 ${summary.studiedDays}日</strong>
        <span>今月の学習 (Studied)</span>
      </div>
      <div class="streak-kpi warn">
        <strong data-testid="calendar-skipped-days">✕ ${summary.skippedDays}日</strong>
        <span>スキップ (Skipped)</span>
      </div>
    </div>

    <div class="cal-header-row">
      <button type="button" class="mini-btn" data-action="calendar-prev-month" data-testid="cal-prev-month-btn" aria-label="Previous month">◀ 前月</button>
      <div class="cal-month-title" data-testid="cal-month-title">
        <strong>${escapeHtml(monthModel.labelJa)}</strong>
        <span>${escapeHtml(monthModel.labelEn)}</span>
      </div>
      <button type="button" class="mini-btn" data-action="calendar-next-month" data-testid="cal-next-month-btn" aria-label="Next month">次月 ▶</button>
    </div>

    <div class="cal-grid" data-testid="streak-calendar-grid">
      ${weekdayRow}
      ${weeksHtml}
    </div>

    <div class="cal-legend">
      <span><i class="legend-dot studied"></i> 💮 学習した日 (Studied)</span>
      <span><i class="legend-dot skipped"></i> ✕ スキップした日 (Skipped)</span>
      <span><i class="legend-dot today"></i> きょう (Today)</span>
    </div>

    ${skippedSummaryHtml}
  `;
}

export function renderRewardsHubDrawer(
  payload,
  {
    open = false,
    activeTab = 'rewards',
    parentUnlocked = false,
    parentGate = createParentGateChallenge(),
    parentGateError = null,
    rewardStatusMessage = null,
    rewardErrorMessage = null,
    calendarYear = null,
    calendarMonth = null,
  } = {}
) {
  if (!open || !payload) return '';

  const safeTab = activeTab === 'calendar' ? 'calendar' : 'rewards';
  const bodyHtml =
    safeTab === 'calendar'
      ? renderCalendarTab(payload, { calendarYear, calendarMonth })
      : renderRewardsTab(payload, {
          parentUnlocked,
          parentGate,
          parentGateError,
          rewardStatusMessage,
          rewardErrorMessage,
        });

  return `
    <div class="bank-drawer-backdrop" data-testid="rewards-hub-backdrop">
      <section class="bank-drawer rewards-hub-drawer"
        data-testid="rewards-hub-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Rewards Shop and Parent Streak Calendar"
        tabindex="-1">
        <div class="bank-drawer-header">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <h2 class="bank-drawer-title">🪙 ごほうび & 学習カレンダー (Parent Hub)</h2>
            <button type="button" class="btn" data-action="close-rewards-hub" data-testid="close-rewards-hub-btn">Close</button>
          </div>
          <div class="hub-tab-strip" role="group" aria-label="Parent Hub Sections">
            <button type="button"
              class="btn hub-tab-btn ${safeTab === 'rewards' ? 'active' : ''}"
              data-action="switch-hub-tab"
              data-hub-tab="rewards"
              data-testid="hub-tab-rewards"
              aria-pressed="${safeTab === 'rewards' ? 'true' : 'false'}">
              🎁 ごほうび交換 (Coins: ${payload.rewards?.coins || 0})
            </button>
            <button type="button"
              class="btn hub-tab-btn ${safeTab === 'calendar' ? 'active' : ''}"
              data-action="switch-hub-tab"
              data-hub-tab="calendar"
              data-testid="hub-tab-calendar"
              aria-pressed="${safeTab === 'calendar' ? 'true' : 'false'}">
              📅 学習カレンダー (🔥 ${payload.streakCalendar?.stats?.currentStreak || 0}日)
            </button>
          </div>
        </div>
        <div class="rewards-hub-body">
          ${bodyHtml}
        </div>
      </section>
    </div>`;
}
