/**
 * Single-responsibility UI renderer: Dedicated Kid Wardrobe Page (Layout A — Stage & Collection Shelf).
 *
 * Allows children to freely browse, try on, unlock (1 parent-granted ticket = 1 costume),
 * and switch among collected mascot outfits with ZERO parental approval required.
 * Uses strictly gender-neutral Japanese phrasing (`きせかえルーム`) and clean badge icons.
 */

import { renderAppIcon } from './appIcons.js';
import { renderCompanionMascotSvg } from './companionMascot.js';

const MOOD_BUTTONS = Object.freeze([
  Object.freeze({ id: 'study', labelJa: 'ふだん' }),
  Object.freeze({ id: 'hint', labelJa: 'ヒント' }),
  Object.freeze({ id: 'encourage', labelJa: 'おうえん' }),
  Object.freeze({ id: 'celebrate', labelJa: 'おいわい' }),
  Object.freeze({ id: 'hero', labelJa: 'ホーム' }),
]);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getMoodSpriteSrc(companionMode, costumeId, mood = 'study') {
  const prefix = companionMode === 'corgi' ? 'komugi' : 'moko';
  const dir = costumeId === 'new-year' ? '/assets/mascots/new-year' : '/assets/mascots';
  return `${dir}/${prefix}-${mood}.png`;
}

export function renderKidWardrobePage(
  payload,
  {
    previewCostumeId = null,
    previewMood = 'study',
    activeSeasonalEventId = null,
    displayName = '',
    statusMessage = '',
  } = {}
) {
  const wardrobe = payload?.wardrobe || {
    tickets: 0,
    unlockedCostumes: ['default'],
    activeCostumeId: 'default',
    catalog: [],
  };
  const companionMode =
    payload?.companion?.mode === 'corgi'
      ? 'corgi'
      : payload?.companion?.mode === 'cat'
        ? 'cat'
        : 'cat';
  const charLabel = displayName || (companionMode === 'corgi' ? 'こむぎ' : 'もこ');
  const catalog = Array.isArray(wardrobe.catalog) ? wardrobe.catalog : [];
  const tickets = Number.isInteger(wardrobe.tickets) ? wardrobe.tickets : 0;
  const activeCostumeId = wardrobe.activeCostumeId || 'default';
  const resolvedPreviewId =
    previewCostumeId && catalog.some((c) => c.id === previewCostumeId && c.available)
      ? previewCostumeId
      : activeCostumeId;
  const activeItem =
    catalog.find((c) => c.id === resolvedPreviewId) ||
    catalog.find((c) => c.available) ||
    {
      id: 'default',
      labelJa: 'いつもの ようふく',
      seasonLabelJa: 'つうじょう',
      badgeEmoji: '✨',
      available: true,
      unlocked: true,
      equipped: true,
      canUnlock: false,
      speechCatJa: 'きょうも いっしょに がんばるにゃ〜！',
      speechCorgiJa: 'きょうも げんきに がんばるワン！',
    };

  const safeMood = MOOD_BUTTONS.some((m) => m.id === previewMood) ? previewMood : 'study';
  const speech =
    companionMode === 'corgi'
      ? activeItem.speechCorgiJa || 'きょうも げんきに がんばるワン！'
      : activeItem.speechCatJa || 'きょうも いっしょに がんばるにゃ〜！';
  const unlockedCount = catalog.filter((c) => c.unlocked).length;

  let primaryCtaHtml = '';
  if (!activeItem.available) {
    primaryCtaHtml = `<button type="button" class="btn wardrobe-stage-cta" disabled>じゅんびちゅう</button>`;
  } else if (activeItem.equipped) {
    primaryCtaHtml = `<button type="button" class="btn btn-success wardrobe-stage-cta" data-testid="wardrobe-equipped-btn" disabled>✓ いま きてるよ！</button>`;
  } else if (activeItem.unlocked) {
    primaryCtaHtml = `
      <button type="button"
        class="btn btn-primary wardrobe-stage-cta"
        data-action="equip-wardrobe-costume"
        data-costume-id="${escapeHtml(activeItem.id)}"
        data-testid="wardrobe-equip-btn-${escapeHtml(activeItem.id)}">
        ${renderAppIcon('wardrobe', { size: 18 })} この いしょうに きがえる
      </button>`;
  } else if (activeItem.canUnlock) {
    primaryCtaHtml = `
      <button type="button"
        class="btn wardrobe-stage-cta is-ticket-unlock"
        data-action="unlock-wardrobe-costume"
        data-costume-id="${escapeHtml(activeItem.id)}"
        data-testid="wardrobe-unlock-btn-${escapeHtml(activeItem.id)}">
        ${renderAppIcon('ticket', { size: 18 })} チケット1まいで ゲット＆きがえる！
      </button>`;
  } else {
    primaryCtaHtml = `
      <button type="button"
        class="btn wardrobe-stage-cta is-need-ticket"
        data-action="open-student-rewards"
        data-testid="wardrobe-ask-parent-btn">
        ${renderAppIcon('gift', { size: 18 })} チケットを おうちのひとに おねがいしよう（${wardrobe.defaultTicketCost || 1500}コイン）
      </button>`;
  }

  const shelfHtml = catalog
    .map((item) => {
      const isPreview = item.id === activeItem.id;
      const isCurrentSeason = Boolean(
        activeSeasonalEventId && item.seasonalEventId === activeSeasonalEventId
      );
      let statusClass = 'is-locked';
      let statusLabel = 'じゅんび中';
      if (item.available) {
        if (item.equipped) {
          statusClass = 'is-equipped';
          statusLabel = '✓ きがえ中';
        } else if (item.unlocked) {
          statusClass = 'is-owned';
          statusLabel = 'もってるよ';
        } else if (item.canUnlock) {
          statusClass = 'is-unlockable';
          statusLabel = 'チケット1まい';
        } else {
          statusClass = 'is-locked';
          statusLabel = '🔒 チケットひつよう';
        }
      }

      const thumbHtml = item.available
        ? `<img class="wardrobe-card-thumb" src="${escapeHtml(getMoodSpriteSrc(companionMode, item.id, 'study'))}" width="76" height="76" alt="${escapeHtml(item.labelJa)}" decoding="async" draggable="false" />`
        : `<div class="wardrobe-card-placeholder" aria-hidden="true">${escapeHtml(item.badgeEmoji || '✨')}</div>`;

      return `
        <button type="button"
          class="wardrobe-shelf-card ${item.equipped ? 'is-equipped' : ''} ${isPreview ? 'is-preview' : ''} ${item.available ? '' : 'is-coming-soon'}"
          ${item.available ? `data-action="preview-wardrobe-costume" data-costume-id="${escapeHtml(item.id)}"` : 'disabled'}
          data-testid="wardrobe-costume-card-${escapeHtml(item.id)}"
          aria-pressed="${isPreview ? 'true' : 'false'}">
          ${isCurrentSeason ? '<span class="wardrobe-season-now-badge">いまの きせつ！</span>' : ''}
          ${thumbHtml}
          <span class="wardrobe-card-name">${escapeHtml(item.labelJa)}</span>
          <span class="wardrobe-card-season">${escapeHtml(item.seasonLabelJa)}</span>
          <span class="wardrobe-card-status ${statusClass}">${escapeHtml(statusLabel)}</span>
        </button>`;
    })
    .join('');

  const moodStripHtml = MOOD_BUTTONS.map(
    (m) => `
      <button type="button"
        class="wardrobe-mood-chip ${safeMood === m.id ? 'is-active' : ''}"
        data-action="set-wardrobe-mood"
        data-mood="${m.id}"
        data-testid="wardrobe-mood-${m.id}"
        aria-pressed="${safeMood === m.id ? 'true' : 'false'}">
        ${escapeHtml(m.labelJa)}
      </button>`
  ).join('');

  return `
    <main class="wardrobe-page" data-testid="kid-wardrobe-page" tabindex="-1">
      <div class="card wardrobe-shell">
        <header class="wardrobe-header">
          <div class="wardrobe-header-left">
            <button type="button"
              class="btn wardrobe-back-btn"
              data-action="go-home"
              data-testid="wardrobe-back-home-btn">
              ← ホームへ もどる
            </button>
            <h2 class="wardrobe-title" data-testid="wardrobe-page-title">
              ${renderAppIcon('wardrobe', { size: 22 })} ${escapeHtml(charLabel)}の きせかえルーム
            </h2>
          </div>
          <div class="wardrobe-header-right">
            <span class="wardrobe-ticket-pill" data-testid="wardrobe-ticket-balance">
              ${renderAppIcon('ticket', { size: 18 })} マスコットきせかえチケット <strong>${tickets}</strong>まい
            </span>
          </div>
        </header>

        ${
          statusMessage
            ? `<div class="wardrobe-status-toast" data-testid="wardrobe-status-toast" role="status">${escapeHtml(statusMessage)}</div>`
            : ''
        }

        <section class="wardrobe-stage ${activeItem.id === 'new-year' ? 'is-season-new-year' : ''}" data-testid="wardrobe-stage">
          <div class="wardrobe-stage-badge-row">
            <span class="wardrobe-stage-season-pill">${escapeHtml(activeItem.seasonLabelJa)} · ${escapeHtml(activeItem.labelJa)}</span>
          </div>
          <div class="wardrobe-stage-avatar" data-testid="wardrobe-stage-avatar" data-costume-id="${escapeHtml(activeItem.id)}" data-mood="${escapeHtml(safeMood)}">
            ${renderCompanionMascotSvg(companionMode, safeMood, activeItem.id)}
          </div>
          <div class="wardrobe-stage-speech" data-testid="wardrobe-stage-speech">「${escapeHtml(speech)}」</div>
          <div class="wardrobe-mood-strip" role="group" aria-label="ひょうじょうを かえる">
            ${moodStripHtml}
          </div>
          <div class="wardrobe-stage-actions">
            ${primaryCtaHtml}
          </div>
        </section>

        <section class="wardrobe-shelf-section" aria-label="いしょう コレクション">
          <div class="wardrobe-shelf-head">
            <h3>${renderAppIcon('sparkle', { size: 18 })} あつめた いしょう・きせつの いしょう</h3>
            <span class="wardrobe-shelf-count" data-testid="wardrobe-owned-count">もってる いしょう：${unlockedCount}</span>
          </div>
          <div class="wardrobe-shelf-grid" data-testid="wardrobe-shelf-grid">
            ${shelfHtml}
          </div>
          <p class="wardrobe-helper-note">
            ※ あつめた いしょうは、おうちの ひとの かくにん なしで いつでも じゆうに きがえられるよ！あたらしい いしょうは、ごほうびで チケットを 1まい もらうと ひらけるよ。
          </p>
        </section>
      </div>
    </main>`;
}
