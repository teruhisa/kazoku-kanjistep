/**
 * Single-responsibility UI renderer: Student Reward Selection Drawer.
 *
 * Pure HTML builder allowing students to browse and pick a reward freely
 * with NO inline parent gate and NO coin-consumption buttons. Guides the
 * student to talk to their parents so they can review the session together
 * before a parent verbally approves and consumes coins via the gated
 * always-visible top-bar coin wallet button (`[data-testid="rewards-hub-toggle"]`).
 */

import { renderGradeAwareUiJaHtml } from '../../src/domain/uiFurigana.js';
import { renderAppIcon, renderRewardIcon } from './appIcons.js';
import { renderCoinIconMarkup } from './coinIcon.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderJa(annotatedText, grade) {
  return renderGradeAwareUiJaHtml(annotatedText, grade, escapeHtml);
}

function buildReviewCtaMarkup(payload) {
  if (payload?.dailySessions?.dailyLimitReached) return '';
  const grade = payload.preferences?.grade || 1;
  const prevReview = payload.previousReview;
  if (prevReview?.available) {
    const count = escapeHtml(String(prevReview.count));
    return `<button type="button"
      class="btn btn-primary student-guidance-cta"
      data-action="start-previous-review"
      data-testid="student-rewards-review-cta">
      ${renderAppIcon('repeat', { size: 18 })} まえの れんしゅうで コインを ためる (${count}もん)
    </button>`;
  }

  const bank = payload.learningBank?.allGrades;
  const readingCount = bank?.readingCount || 0;
  const writingCount = bank?.writingCount || 0;
  const totalCount = readingCount + writingCount;
  if (totalCount <= 0) return '';

  const mode =
    readingCount > 0 && writingCount > 0 ? 'chained' : readingCount > 0 ? 'reading' : 'writing';
  const labelHtml =
    mode === 'chained'
      ? `${renderAppIcon('bolt', { size: 18 })} れんしゅうリストで コインを ためる (${escapeHtml(String(totalCount))}もん)`
      : mode === 'reading'
        ? `${renderAppIcon('book', { size: 18 })} ${renderJa('{読|よ}み', grade)}の れんしゅうで コインを ためる (${escapeHtml(String(readingCount))}もん)`
        : `${renderAppIcon('pencil', { size: 18 })} ${renderJa('{書|か}き', grade)}の れんしゅうで コインを ためる (${escapeHtml(String(writingCount))}もん)`;

  return `<button type="button"
    class="btn btn-primary student-guidance-cta"
    data-action="start-reinforcement"
    data-mode="${escapeHtml(mode)}"
    data-scope="all"
    data-testid="student-rewards-review-cta">
    ${labelHtml}
  </button>`;
}

/**
 * Pure content descriptor for the talk-to-parents guidance region so both
 * full drawer renders and in-place live-region updates share one source of truth.
 */
export function buildTalkToParentsCardContent(
  payload,
  selectedReward,
  coins,
  { parentPortalSeparated = false, coinIconStyle = 'classic' } = {}
) {
  const safeCoins = Number.isFinite(coins) ? coins : 0;
  const inlineCoin = renderCoinIconMarkup(coinIconStyle, { size: 15 });
  if (!selectedReward) {
    const promptNote = parentPortalSeparated
      ? '※ コインを つかうのは、おうちの ひとが おとな専用ページから おこなうよ。'
      : `※ コインを つかうのは、おうちの ひとが 上の「${inlineCoin}コイン」ボタン（おとなかくにん）から おこなうよ。`;
    return {
      className: 'talk-to-parents-card',
      innerHtml: `
        <strong class="talk-to-parents-title">${renderAppIcon('family', { size: 20 })} おうちの ひとと おはなししよう</strong>
        <p class="talk-to-parents-body">
          きょうの がんばりを いっしょに ふりかえってから、ほしい ごほうびを えらんでね。おうちの ひとが いいよと いってくれたら、ごほうびが もらえるよ！
        </p>
        <p class="talk-to-parents-note">
          ${promptNote}
        </p>`,
    };
  }

  const canAfford = safeCoins >= selectedReward.cost;
  const missing = Math.max(0, selectedReward.cost - safeCoins);

  if (canAfford) {
    const readyBody = parentPortalSeparated
      ? `おうちの ひとに おはなしして、きょうの かんじを いっしょに みてもらおう。いいよと いってもらえたら、おうちの ひとが おとな専用ページで コイン（${escapeHtml(String(selectedReward.cost))}）を つかうよ！`
      : `おうちの ひとに おはなしして、きょうの かんじを いっしょに みてもらおう。いいよと いってもらえたら、おうちの ひとが 上の「${inlineCoin}コイン」ボタン（おとなかくにん）で コイン（${escapeHtml(String(selectedReward.cost))}）を つかうよ！`;
    return {
      className: 'talk-to-parents-card is-ready',
      innerHtml: `
        <strong class="talk-to-parents-title">${renderAppIcon('sparkle', { size: 20 })} 「${renderRewardIcon(selectedReward.icon, { size: 20 })} ${escapeHtml(selectedReward.titleJa)}」を えらんだよ！</strong>
        <p class="talk-to-parents-body">
          ${readyBody}
        </p>`,
    };
  }

  return {
    className: 'talk-to-parents-card is-saving',
    innerHtml: `
      <strong class="talk-to-parents-title">${renderAppIcon('target', { size: 20 })} 「${renderRewardIcon(selectedReward.icon, { size: 20 })} ${escapeHtml(selectedReward.titleJa)}」まで あと ${escapeHtml(String(missing))} コイン！</strong>
      <p class="talk-to-parents-body">
        もうすこし れんしゅうして コインを ためよう。たまったら、おうちの ひとと いっしょに みて おはなししてね！
      </p>
      ${buildReviewCtaMarkup(payload)}`,
  };
}

function renderTalkToParentsCard(
  payload,
  selectedReward,
  coins,
  { parentPortalSeparated = false, coinIconStyle = 'classic' } = {}
) {
  const { className, innerHtml } = buildTalkToParentsCardContent(
    payload,
    selectedReward,
    coins,
    { parentPortalSeparated, coinIconStyle }
  );
  return `
    <div class="${escapeHtml(className)}"
      data-testid="talk-to-parents-guidance"
      role="status"
      aria-live="polite"
      aria-atomic="true">
      ${innerHtml}
    </div>`;
}

function renderSessionReviewSummary(payload) {
  const sp = payload.sessionProgress;
  if (!sp || !sp.finished) return '';
  if (
    payload.activeView === 'home' &&
    (payload.dailySessions?.sessionsCompletedToday ?? 0) === 0
  ) {
    return '';
  }
  const grade = payload.preferences?.grade || 1;
  const totalItems = escapeHtml(String(sp.totalItems || 0));
  const coinsEarned = escapeHtml(String(sp.coinsEarnedThisSession || 0));
  const clean = escapeHtml(String(sp.cleanCorrectCount || 0));
  const hinted = escapeHtml(String(sp.hintedCount || 0));
  const gaveUp = escapeHtml(String(sp.giveUpCount || 0));
  const skipped = escapeHtml(String(sp.skipCount || 0));

  return `
    <div class="student-review-summary" data-testid="student-review-summary-note">
      <div class="student-review-summary-head">
        <span>きょうの きろく（おうちの ひとと いっしょに みてね）</span>
        <strong>${renderJa('{全|ぜん}', grade)}${totalItems}もん・+${coinsEarned} コイン</strong>
      </div>
      <div class="student-review-summary-meta">
        <span>バッチリせいかい ${clean}</span>
        <span>ヒント ${hinted}</span>
        <span>こたえをみた ${gaveUp}</span>
        <span>スキップ ${skipped}</span>
      </div>
    </div>`;
}

function renderRedemptionCelebrationBanner(redemptionCelebration, coinIconStyle = 'classic') {
  if (!redemptionCelebration?.active || !redemptionCelebration.redemption) return '';
  const r = redemptionCelebration.redemption;
  const coinIcon = renderCoinIconMarkup(coinIconStyle, { size: 16 });
  const fromCoins = escapeHtml(String(redemptionCelebration.fromCoins ?? r.cost));
  const toCoins = escapeHtml(String(redemptionCelebration.toCoins ?? 0));
  const spentCost = escapeHtml(String(redemptionCelebration.spentCost ?? r.cost));

  return `
    <div class="student-reward-celebration"
      data-testid="student-reward-celebration"
      data-redemption-id="${escapeHtml(r.id)}"
      data-reward-id="${escapeHtml(r.rewardId)}"
      role="status"
      aria-live="assertive"
      aria-atomic="true">
      <div class="reward-celebration-sparkles" aria-hidden="true">
        <span class="rc-spark rc-spark-1">✨</span>
        <span class="rc-spark rc-spark-2">🎉</span>
        <span class="rc-spark rc-spark-3">⭐</span>
        <span class="rc-spark rc-spark-4">✨</span>
      </div>
      <div class="reward-celebration-stage">
        <div class="reward-celebration-icon-burst" aria-hidden="true">
          ${renderRewardIcon(r.icon, { size: 54 })}
        </div>
        <div class="reward-celebration-copy">
          <div class="reward-celebration-kicker">おうちの ひとと ごほうび こうかん！</div>
          <div class="reward-celebration-title" data-testid="reward-celebration-title">「${escapeHtml(r.titleJa)}」ゲット！</div>
          <div class="reward-celebration-receipt" data-testid="reward-celebration-receipt">
            <span class="reward-receipt-flow">${coinIcon} ${fromCoins} → <strong>${toCoins}</strong></span>
            <span class="reward-receipt-cost-pill">-${spentCost} コイン</span>
          </div>
        </div>
        <button type="button"
          class="btn btn-primary reward-celebration-ok-btn"
          data-action="dismiss-reward-celebration"
          data-testid="dismiss-reward-celebration-btn">
          やったー！
        </button>
      </div>
    </div>`;
}

export function renderStudentRewardsDrawer(
  payload,
  {
    open = false,
    entering = false,
    selectedRewardId = null,
    coinIconStyle = 'classic',
    parentPortalSeparated = false,
    redemptionCelebration = null,
  } = {}
) {
  if (!open || !payload) return '';
  const enterCls = entering ? ' is-entering' : '';
  const coinIcon = renderCoinIconMarkup(coinIconStyle, { size: 17 });
  const coinIconSmall = renderCoinIconMarkup(coinIconStyle, { size: 15 });

  const rewards = payload.rewards || {};
  const wardrobe = payload.wardrobe || {};
  const wardrobeTickets = Number.isInteger(wardrobe.tickets) ? wardrobe.tickets : 0;
  const coins = rewards.coins || 0;
  const catalog = Array.isArray(rewards.catalog) ? rewards.catalog : [];
  const selectedReward =
    typeof selectedRewardId === 'string' && selectedRewardId
      ? catalog.find((r) => r.id === selectedRewardId) || null
      : null;
  const activeCelebration =
    redemptionCelebration?.active && redemptionCelebration?.redemption
      ? redemptionCelebration
      : null;
  const celebratedRewardId = activeCelebration?.redemption?.rewardId || '';

  const catalogHtml =
    catalog.length === 0
      ? `<p class="hub-muted">まだ ごほうびが ないよ。おうちの ひとと おはなししてみよう！</p>`
      : catalog
          .map((item) => {
            const canAfford = coins >= item.cost;
            const missing = Math.max(0, item.cost - coins);
            const isSelected = Boolean(selectedReward && selectedReward.id === item.id);
            const isJustRedeemed = Boolean(celebratedRewardId && celebratedRewardId === item.id);
            const statusText = isJustRedeemed
              ? '🎉 ゲット！'
              : isSelected
                ? '✓ えらび中'
                : canAfford
                  ? 'えらべるよ'
                  : `あと ${missing} コイン`;
            const statusClass = isJustRedeemed
              ? 'is-redeemed'
              : isSelected
                ? 'is-selected'
                : canAfford
                  ? 'is-ready'
                  : 'is-saving';

            return `
              <button type="button"
                class="student-reward-option ${canAfford ? 'affordable' : 'saving'} ${isSelected ? 'selected' : ''} ${isJustRedeemed ? 'is-just-redeemed' : ''}"
                data-action="select-student-reward"
                data-reward-id="${escapeHtml(item.id)}"
                data-testid="student-reward-option-${escapeHtml(item.id)}"
                aria-pressed="${isSelected ? 'true' : 'false'}">
                <div class="student-reward-option-left">
                  <span class="reward-icon" aria-hidden="true">${renderRewardIcon(item.icon, { size: 32 })}</span>
                  <div class="student-reward-option-copy">
                    <span class="reward-title-ja">${escapeHtml(item.titleJa)}</span>
                    <span class="reward-cost-pill">${coinIconSmall} ${escapeHtml(String(item.cost))} コイン</span>
                  </div>
                </div>
                <span class="student-reward-status ${statusClass}">${escapeHtml(statusText)}</span>
              </button>`;
          })
          .join('');

  return `
    <div class="bank-drawer-backdrop${enterCls}" data-testid="student-rewards-backdrop">
      <section class="bank-drawer student-rewards-drawer${enterCls}"
        data-testid="student-rewards-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="ごほうびを えらぼう"
        tabindex="-1">
        <div class="bank-drawer-header">
          <div class="student-rewards-head-row">
            <h2 class="bank-drawer-title">${renderAppIcon('gift', { size: 22 })} ごほうびを えらぼう</h2>
            <button type="button"
              class="btn student-rewards-close-btn"
              data-action="close-student-rewards"
              data-testid="close-student-rewards-btn">
              ← もどる
            </button>
          </div>
          <div class="student-wallet-strip ${activeCelebration ? 'is-spending' : ''}" data-testid="student-rewards-wallet">
            <span>いまの コイン</span>
            <div class="student-wallet-balance-wrap">
              <strong data-testid="student-wallet-coin-balance">${coinIcon} ${escapeHtml(String(coins))}</strong>
              ${
                activeCelebration
                  ? `<span class="reward-coin-spend-badge" data-testid="reward-coin-spend-badge">-${escapeHtml(String(activeCelebration.spentCost))}</span>`
                  : ''
              }
            </div>
          </div>
        </div>
        <div class="rewards-hub-body">
          ${renderRedemptionCelebrationBanner(activeCelebration, coinIconStyle)}
          ${renderTalkToParentsCard(payload, selectedReward, coins, {
            parentPortalSeparated,
            coinIconStyle,
          })}
          <div class="student-wardrobe-shortcut" data-testid="student-wardrobe-shortcut">
            <div class="student-wardrobe-shortcut-copy">
              <strong>${renderAppIcon('wardrobe', { size: 20 })} マスコット きせかえルーム</strong>
              <span>${
                wardrobeTickets > 0
                  ? `マスコットきせかえチケット ${escapeHtml(String(wardrobeTickets))}まい！いま すぐ いしょうと こうかんできるよ！`
                  : 'あつめた いしょうは いつでも じゆうに きがえられるよ！'
              }</span>
            </div>
            <button type="button"
              class="btn ${wardrobeTickets > 0 ? 'btn-primary' : ''} student-wardrobe-open-btn"
              data-action="open-wardrobe"
              data-testid="student-open-wardrobe-btn">
              ${renderAppIcon('wardrobe', { size: 17 })} きせかえルームへ${wardrobeTickets > 0 ? ` (${escapeHtml(String(wardrobeTickets))})` : ''}
            </button>
          </div>
          <div class="student-rewards-catalog"
            role="group"
            aria-label="ごほうびの いちらん"
            data-testid="student-rewards-catalog">
            ${catalogHtml}
          </div>
          ${renderSessionReviewSummary(payload)}
        </div>
      </section>
    </div>`;
}
