/**
 * Single-responsibility client entrypoint: Dedicated Parent Portal (`/parent`).
 *
 * Completely separates adult controls (Progress Overview, MEXT Kanji Mastery & On/Kun Weak-Kanji
 * Map, Reward Redemption, Streak Calendar, and Grade/Mascot/Mixing/Hand/Pencil Settings) from
 * the child's learning page (`/`). Syncs live via `localStorage` + `/api/learner-sync`.
 */

import { applyCommand } from '../../src/domain/commandDispatcher.js';
import {
  buildFamilyApiBase,
  buildFamilyUrls,
  parseFamilyInput,
  parseFamilyRoute,
} from '../../src/domain/familySpace.js';
import { renderQrCodeSvg } from '../../src/domain/qrCode.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { buildMonthCalendar, toLocalDateKey } from '../../src/domain/streakCalendar.js';
import {
  DEFAULT_APP_LOGO_STYLE,
  DEFAULT_COIN_ICON_STYLE,
  DEFAULT_PARENT_KANJI_LAYOUT,
  sanitizeUiPreferences,
} from '../../src/domain/uiPreferences.js';
import { createLocalStateStore } from './clientStateStore.js';
import { createLearnerSyncClient } from './learnerSyncClient.js';
import { renderAppLogoSvg } from './appLogo.js';
import { renderAppIcon, renderRewardIcon } from './appIcons.js';
import { renderCoinIconMarkup } from './coinIcon.js';
import { renderCompanionMiniIconSvg } from './companionMascot.js';
import { renderParentKanjiCoverageView } from './parentKanjiView.js';
import { createQrScannerController } from './qrScanner.js';

const rootEl = document.getElementById('parent-portal-root');
const REWARD_ICON_OPTIONS = Object.freeze(['📺', '🎮', '🍨', '📚', '🎁', '⭐', '🎨', '🚲', '🍕', '🎬']);
const WEEKDAY_HEADERS = Object.freeze(['日', '月', '火', '水', '木', '金', '土']);

const FAMILY_ROUTE = parseFamilyRoute(window.location.pathname, window.location.search);
const FAMILY_ID = FAMILY_ROUTE.familyId;
const FAMILY_API_BASE = buildFamilyApiBase(FAMILY_ID);
const UI_PREFS_STORAGE_KEY = FAMILY_ID
  ? `jyouyou_kanji_learner.uiPrefs.v1:${FAMILY_ID}`
  : 'jyouyou_kanji_learner.uiPrefs.v1';
const PARENT_KEY_STORAGE_KEY = FAMILY_ID ? `jyouyou_kanji_learner.parentKey.v1:${FAMILY_ID}` : null;
const LAST_FAMILY_STORAGE_KEY = 'jyouyou_kanji_learner.lastFamily.v1';

const qrScanner = createQrScannerController();
window.addEventListener('pagehide', () => qrScanner.stop());

const MAX_QR_UTF8_BYTES = 213;

function renderSafeQrCodeSvg(text, opts) {
  try {
    return renderQrCodeSvg(text, opts);
  } catch {
    return '<div style="padding:14px;font-size:12px;color:#991B1B;text-align:center;">URLが長すぎるためQRコードを生成できませんでした。下のURLをコピーしてご利用ください。</div>';
  }
}

let stateStore = null;
let uiPrefs = sanitizeUiPreferences(null);
let syncClient = null;
let activeTab = 'progress'; // 'progress' | 'kanji' | 'rewards' | 'calendar' | 'settings' | 'devices'
let kanjiGrade = 1;
let kanjiFilter = 'all';
let selectedKanjiChar = null;
let selectedKanjiSection = null;
let statusMessage = '';
let errorMessage = '';
let syncStatusLabel = FAMILY_ID ? 'クラウド同期OK' : '同期OK';

let familyNotFound = false;
let familyName = '';
let activeParentKey = null;
let parentAuthorized = !FAMILY_ID;
let lockInputDraft = '';
let lockScannerOpen = false;
let lockScannerStatus = '';
let lockScannerError = '';

let deviceScannerOpen = false;
let deviceScannerStatus = '';
let deviceScannerError = '';
let deviceScanInputDraft = '';
let scannedDeviceTarget = null; // { familyId, familyName, kidUrl, parentUrl, role, isLocalUrl }

const nowKey = toLocalDateKey();
const [initYear, initMonth] = nowKey.split('-').map(Number);
let calendarYear = initYear;
let calendarMonth = initMonth;

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

async function fetchUiPreferences() {
  try {
    const res = await fetch(`${FAMILY_API_BASE}/ui-preferences`, { cache: 'no-store' });
    if (!res.ok) return false;
    const data = await res.json();
    if (data?.preferences) {
      const next = sanitizeUiPreferences(data.preferences);
      const changed =
        next.coinIconStyle !== uiPrefs.coinIconStyle ||
        next.parentKanjiLayout !== uiPrefs.parentKanjiLayout ||
        next.kanjiDetailStyle !== uiPrefs.kanjiDetailStyle ||
        next.appLogoStyle !== uiPrefs.appLogoStyle ||
        next.corgiName !== uiPrefs.corgiName ||
        next.catName !== uiPrefs.catName;
      uiPrefs = next;
      return changed;
    }
  } catch {
    // offline fallback
  }
  return false;
}

async function copyTextWithToast(text, label) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    statusMessage = `${label}をコピーしました！`;
    errorMessage = '';
  } catch {
    errorMessage = `${label}のコピーに失敗しました。URL欄を選択してコピーしてください。`;
  }
  render();
}

function getKidAppHref() {
  return FAMILY_ID ? `/f/${FAMILY_ID}/kid` : '/';
}

function getKidAppFullUrl() {
  return `${window.location.origin}${getKidAppHref()}`;
}

function getParentAppFullUrl() {
  if (!FAMILY_ID) return `${window.location.origin}/parent`;
  return buildFamilyUrls(window.location.origin, FAMILY_ID, activeParentKey).parentUrl;
}

async function handleDeviceQrOrUrlInspect(rawInput) {
  const trimmed = String(rawInput ?? '').trim();
  errorMessage = '';
  statusMessage = '';
  if (!trimmed) {
    errorMessage = 'QRコードを読み取るか、こども用URLまたは家族コードを入力してください。';
    render();
    return;
  }

  const parsed = parseFamilyInput(trimmed);
  if (parsed.valid && parsed.familyId) {
    try {
      const res = await fetch(`/api/f/${parsed.familyId}/info`, { cache: 'no-store' });
      if (!res.ok) {
        errorMessage = '読み取った家族スペースは見つかりませんでした。QRコードやURLをご確認ください。';
        scannedDeviceTarget = null;
        render();
        return;
      }
      const info = await res.json().catch(() => null);
      const savedKey =
        parsed.parentKey ||
        (() => {
          try {
            return window.localStorage?.getItem(`jyouyou_kanji_learner.parentKey.v1:${parsed.familyId}`) || null;
          } catch {
            return null;
          }
        })();
      const urls = buildFamilyUrls(window.location.origin, parsed.familyId, savedKey);
      scannedDeviceTarget = {
        familyId: parsed.familyId,
        familyName: info?.familyName || '',
        kidUrl: urls.kidUrl,
        kidPath: urls.kidPath,
        parentPath: savedKey ? urls.parentPath : `/f/${parsed.familyId}/parent`,
        hasParentKey: Boolean(savedKey),
        role: parsed.role || 'kid',
      };
      statusMessage = `家族スペース（${info?.familyName || parsed.familyId}）を読み取りました！`;
      render();
      return;
    } catch {
      errorMessage = '家族情報の確認に失敗しました。通信状況をご確認ください。';
      render();
      return;
    }
  }

  // Fallback: allow opening a same-origin URL (e.g. local LAN URL)
  try {
    const asUrl = new URL(trimmed);
    if (asUrl.origin === window.location.origin) {
      const normalizedUrl = asUrl.toString();
      if (new TextEncoder().encode(normalizedUrl).length > MAX_QR_UTF8_BYTES) {
        errorMessage = 'URLが長すぎるためQRコードに変換できません（213バイト以内にしてください）。';
        scannedDeviceTarget = null;
        render();
        return;
      }
      scannedDeviceTarget = {
        familyId: null,
        familyName: 'ローカル接続URL',
        kidUrl: normalizedUrl,
        kidPath: `${asUrl.pathname}${asUrl.search}`,
        parentPath: null,
        hasParentKey: false,
        role: 'kid',
      };
      statusMessage = 'こども用URLを読み取りました！';
      render();
      return;
    }
  } catch {
    // not a valid URL
  }

  errorMessage = '有効な家族URL・QRコードまたは16文字の家族コードではありません。';
  scannedDeviceTarget = null;
  render();
}

async function handleUnlockWithInput(rawInput) {
  errorMessage = '';
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) {
    errorMessage = '保護者用URLまたはQRコードを読み取ってください。';
    render();
    return;
  }

  let targetFamilyId = FAMILY_ID;
  let candidateKey = trimmed;

  const looksLikeUrlOrPath = /[:/?&=]/.test(trimmed);
  if (looksLikeUrlOrPath) {
    const parsed = parseFamilyInput(trimmed);
    if (parsed.valid && parsed.familyId) {
      targetFamilyId = parsed.familyId;
      candidateKey = parsed.parentKey || '';
    } else {
      candidateKey = '';
    }
  }

  if (!candidateKey) {
    errorMessage = '保護者用のカギ（?k=...）が含まれていません。保護者専用ポータルのQRまたはURLを使ってください。';
    render();
    return;
  }

  try {
    const res = await fetch(`/api/f/${targetFamilyId}/verify-parent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentKey: candidateKey }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.verified) {
      errorMessage = '保護者用のカギが一致しませんでした。正しい保護者専用URLをご確認ください。';
      render();
      return;
    }
    try {
      window.localStorage?.setItem(`jyouyou_kanji_learner.parentKey.v1:${targetFamilyId}`, candidateKey);
    } catch {
      // ignore
    }
    if (targetFamilyId !== FAMILY_ID) {
      window.location.assign(`/f/${targetFamilyId}/parent?k=${encodeURIComponent(candidateKey)}`);
      return;
    }
    activeParentKey = candidateKey;
    parentAuthorized = true;
    lockScannerOpen = false;
    qrScanner.stop();
    statusMessage = '保護者専用ポータルのロックを解除しました。';
    await initAuthorizedPortal();
  } catch {
    errorMessage = '認証の確認に失敗しました。通信状況をご確認ください。';
    render();
  }
}

async function pullSharedLearnerSync() {
  if (!syncClient) return { ok: false, changed: false };
  return syncClient.pull({ allowInitialSeed: false });
}

function pushSharedLearnerSync(nextState) {
  if (!syncClient) return;
  syncClient.push(nextState);
}

function dispatchParentCommand(command, args = {}, successMsg = '') {
  statusMessage = '';
  errorMessage = '';
  try {
    const current = stateStore.getState();
    const nextState = applyCommand(current, command, args);
    stateStore.setState(nextState);
    if (successMsg) statusMessage = successMsg;
    void pushSharedLearnerSync(nextState);
    render();
    return true;
  } catch (err) {
    errorMessage = err?.message || '操作に失敗しました。';
    render();
    return false;
  }
}

function renderProgressTab(payload) {
  const daily = payload.dailySessions || { sessionsCompletedToday: 0, limit: 4 };
  const streak = payload.streakCalendar?.stats || { currentStreak: 0, longestStreak: 0, totalStudiedDays: 0 };
  const rewards = payload.rewards || { coins: 0, lifetimeCoins: 0, spentCoins: 0 };
  const cov = payload.kanjiCoverage;
  const activeGrade = payload.preferences?.grade || 1;
  const coinIcon = renderCoinIconMarkup(uiPrefs.coinIconStyle || DEFAULT_COIN_ICON_STYLE, { size: 22 });
  const bankAll = payload.learningBank?.allGrades || { activeCount: 0, readingCount: 0, writingCount: 0, graduatedCount: 0 };

  const activeGradeCov = cov?.byGrade?.[activeGrade];
  const topWeak = activeGradeCov?.weakKanji?.slice(0, 8) || [];

  return `
    <div class="pp-card" data-testid="pp-progress-overview">
      <h2>${renderAppIcon('chart', { size: 22 })} お子さまの学習進捗サマリー</h2>
      <div class="pp-kpi-grid">
        <div class="pp-kpi">
          <div class="pp-kpi-label">きょうの学習回数</div>
          <div class="pp-kpi-val">${daily.sessionsCompletedToday} / ${daily.limit} <small style="font-size:13px;font-weight:700;">回</small></div>
          <div class="pp-kpi-sub">${daily.dailyLimitReached ? '本日の上限まで完了！' : `あと ${daily.remainingSessionsToday} 回練習できます`}</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">連続学習日数</div>
          <div class="pp-kpi-val">${renderAppIcon('flame', { size: 22 })} ${streak.currentStreak}日</div>
          <div class="pp-kpi-sub">最長 ${streak.longestStreak}日・合計 ${streak.totalStudiedDays}日</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">保有コイン</div>
          <div class="pp-kpi-val">${coinIcon} ${rewards.coins}</div>
          <div class="pp-kpi-sub">累計 ${rewards.lifetimeCoins}・交換済 ${rewards.spentCoins}</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">要復習（にがて）</div>
          <div class="pp-kpi-val" style="color:${cov.totals.weakCount > 0 ? '#B91C1C' : '#15803D'};">${cov.totals.weakCount}字</div>
          <div class="pp-kpi-sub">れんしゅうリスト ${bankAll.activeCount}問（読${bankAll.readingCount}・書${bankAll.writingCount}）</div>
        </div>
      </div>

      <h3 style="margin:14px 0 8px;font-size:14.5px;color:#0F172A;">${renderAppIcon('grad-cap', { size: 19 })} 学年別の必修漢字 進捗（文科省 全1,026字）</h3>
      <div class="pp-grade-progress-list">
        ${[1, 2, 3, 4, 5, 6]
          .map((g) => {
            const gd = cov.byGrade[g];
            const pct = gd.mextTotal > 0 ? Math.round((gd.studiedCount / gd.mextTotal) * 100) : 0;
            return `
              <div class="pp-grade-prog-card ${g === activeGrade ? 'is-active' : ''}">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <strong>${escapeHtml(gd.labelJa)} ${g === activeGrade ? '<span style="font-size:11px;color:#1D4ED8;">（学習中）</span>' : ''}</strong>
                  <span style="font-size:12px;font-weight:700;color:#475569;">出題 ${gd.studiedCount} / ${gd.mextTotal}字 (${pct}%)</span>
                </div>
                <div class="pp-prog-bar"><div class="pp-prog-fill" style="width:${pct}%"></div></div>
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#475569;">
                  <span>できた ${gd.masteredCount}字・にがて <strong style="color:${gd.weakCount > 0 ? '#B91C1C' : '#15803D'};">${gd.weakCount}字</strong></span>
                  <button type="button" class="mini-btn" data-action="jump-kanji-grade" data-grade="${g}">漢字一覧を見る →</button>
                </div>
              </div>`;
          })
          .join('')}
      </div>
    </div>

    <div class="pp-card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
        <h2 style="margin:0;">${renderAppIcon('warning', { size: 22 })} いまの学年（小${activeGrade}）のにがて漢字ピックアップ</h2>
        <button type="button" class="btn btn-primary" data-action="switch-pp-tab" data-tab="kanji">詳しい漢字リストを開く →</button>
      </div>
      ${
        topWeak.length === 0
          ? `<p style="margin:0;color:#166534;font-weight:700;">${renderAppIcon('sparkle', { size: 18 })} 小${activeGrade}のにがて漢字はありません！</p>`
          : `<div style="display:flex;flex-wrap:wrap;gap:8px;">
               ${topWeak
                 .map(
                   (k) => `
                 <button type="button" class="pk-weak-card" style="width:auto;min-width:140px;" data-action="jump-kanji-char" data-grade="${activeGrade}" data-char="${escapeHtml(k.char)}">
                   <span class="pk-weak-char">${escapeHtml(k.char)}</span>
                   <div class="pk-weak-meta">
                     <strong>${escapeHtml(k.vocab || k.char)}</strong>
                     <small>${escapeHtml(k.readingJa || '')}</small>
                   </div>
                 </button>`
                 )
                 .join('')}
             </div>`
      }
    </div>`;
}

function renderRewardsTab(payload) {
  const rewards = payload.rewards;
  const coins = rewards.coins || 0;
  const coinIcon = renderCoinIconMarkup(uiPrefs.coinIconStyle || DEFAULT_COIN_ICON_STYLE, { size: 18 });

  return `
    <div class="pp-card" data-testid="pp-rewards-panel">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
        <div>
          <h2 style="margin:0;">${renderAppIcon('gift', { size: 22 })} ごほうび交換・ショップ管理</h2>
          <p style="margin:2px 0 0;font-size:12.5px;color:#475569;">大人専用ページのため、確認なしでそのまま承認・編集できます。</p>
        </div>
        <div style="font-size:20px;font-weight:900;display:flex;align-items:center;gap:6px;background:#FEF9C3;border:1.5px solid #F59E0B;border-radius:12px;padding:8px 14px;">
          ${coinIcon} <span>${coins} コイン</span>
        </div>
      </div>

      <div class="reward-catalog-grid">
        ${rewards.catalog
          .map((item) => {
            const canAfford = coins >= item.cost;
            const missing = Math.max(0, item.cost - coins);
            return `
              <div class="reward-card ${canAfford ? 'affordable' : ''}" data-testid="pp-reward-card-${escapeHtml(item.id)}">
                <div class="reward-card-left">
                  <span class="reward-icon" aria-hidden="true">${renderRewardIcon(item.icon, { size: 32 })}</span>
                  <div>
                    <div class="reward-title-ja">${escapeHtml(item.titleJa)}</div>
                    <div class="reward-cost-pill">${coinIcon} ${item.cost} コイン</div>
                  </div>
                </div>
                <div class="reward-card-actions">
                  <button type="button"
                    class="btn ${canAfford ? 'btn-success' : ''}"
                    data-action="pp-redeem-reward"
                    data-reward-id="${escapeHtml(item.id)}"
                    ${canAfford ? '' : 'disabled'}>
                    ${canAfford ? `${renderAppIcon('gift', { size: 17 })} 交換する` : `あと ${missing}`}
                  </button>
                  <button type="button"
                    class="mini-btn reward-delete-btn"
                    data-action="pp-delete-reward"
                    data-reward-id="${escapeHtml(item.id)}"
                    aria-label="${escapeHtml(item.titleJa)}を削除">✕</button>
                </div>
              </div>`;
          })
          .join('')}
      </div>

      <form class="add-reward-form" data-action="pp-add-reward" style="margin-top:16px;" autocomplete="off">
        <div class="add-reward-title">${renderAppIcon('plus', { size: 18 })} オリジナルのごほうびを追加</div>
        <div class="add-reward-fields">
          <select class="reward-icon-select" name="icon" aria-label="アイコン">
            ${REWARD_ICON_OPTIONS.map((ic) => `<option value="${ic}">${ic}</option>`).join('')}
          </select>
          <input type="text" name="titleJa" placeholder="例：アイスクリーム・ゲーム15分" aria-label="ごほうびの名前" maxlength="40" required />
          <input type="number" name="cost" min="1" max="9999" value="40" aria-label="必要なコイン枚数" required />
          <button type="submit" class="btn btn-primary">追加する</button>
        </div>
      </form>

      ${
        rewards.redemptions?.length
          ? `<div style="margin-top:16px;">
               <h3 style="margin:0 0 8px;font-size:14px;">${renderAppIcon('history', { size: 18 })} さいきんの交換履歴</h3>
               <ul class="redemption-list">
                 ${rewards.redemptions
                   .slice(0, 10)
                   .map(
                     (r) => `
                   <li>
                     <span>${renderRewardIcon(r.icon, { size: 20 })} <strong>${escapeHtml(r.titleJa)}</strong></span>
                     <span class="redemption-cost">-${r.cost} コイン</span>
                     <span class="redemption-date">${escapeHtml(formatIsoShort(r.redeemedAt))}</span>
                   </li>`
                   )
                   .join('')}
               </ul>
             </div>`
          : ''
      }
    </div>`;
}

function renderCalendarTab(payload) {
  const streak = payload.streakCalendar;
  const stats = streak.stats;
  const monthGrid = buildMonthCalendar(streak.studyHistory, {
    year: calendarYear,
    month: calendarMonth,
    todayDateKey: streak.todayDateKey,
  });

  return `
    <div class="pp-card" data-testid="pp-calendar-panel">
      <h2>${renderAppIcon('calendar', { size: 22 })} 学習カレンダー＆連続学習記録</h2>
      <div class="pp-kpi-grid" style="grid-template-columns:repeat(3,minmax(0,1fr));">
        <div class="pp-kpi">
          <div class="pp-kpi-label">連続学習</div>
          <div class="pp-kpi-val">${renderAppIcon('flame', { size: 20 })} ${stats.currentStreak}日</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">最長記録</div>
          <div class="pp-kpi-val">${renderAppIcon('trophy', { size: 20 })} ${stats.longestStreak}日</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">合計学習日</div>
          <div class="pp-kpi-val">${renderAppIcon('calendar', { size: 20 })} ${stats.totalStudiedDays}日</div>
        </div>
      </div>

      <div class="cal-header-row">
        <button type="button" class="mini-btn" data-action="pp-cal-prev" data-testid="pp-cal-prev-btn">← まえの月</button>
        <strong>${monthGrid.year}年 ${monthGrid.month}月</strong>
        <button type="button" class="mini-btn" data-action="pp-cal-next" data-testid="pp-cal-next-btn">つぎの月 →</button>
      </div>
      <div class="cal-legend" style="margin-bottom:8px;">
        <span class="cal-legend-item"><span class="legend-dot studied"></span>学習した日 (${monthGrid.summary?.studiedDays || 0})</span>
        <span class="cal-legend-item"><span class="legend-dot skipped"></span>おやすみの日 (${monthGrid.summary?.skippedDays || 0})</span>
      </div>
      <div class="cal-grid" data-testid="pp-calendar-grid">
        ${WEEKDAY_HEADERS.map((w) => `<div class="cal-weekday">${w}</div>`).join('')}
        ${(monthGrid.weeks || [])
          .flat()
          .map((cell) => {
            if (!cell || !cell.inMonth) return '<div class="cal-cell empty"></div>';
            const badge =
              cell.status === 'studied'
                ? renderAppIcon('hanamaru', { size: 20, label: '学習した日' })
                : cell.status === 'skipped'
                  ? '—'
                  : cell.isToday
                    ? '今日'
                    : '';
            return `
              <div class="cal-cell status-${escapeHtml(cell.status)} ${cell.isToday ? 'is-today' : ''}">
                <span class="cal-day-num">${cell.day}</span>
                <span class="cal-day-mark">${badge}</span>
              </div>`;
          })
          .join('')}
      </div>
    </div>`;
}

function renderSettingsTab(payload) {
  const activeGrade = payload.preferences?.grade || 1;
  const hand = payload.preferences?.handPreference || 'right';
  const pencilOnly = Boolean(payload.preferences?.pencilOnly);
  const includeLowerGrades = payload.preferences?.includeLowerGrades !== false;
  const companionMode = payload.preferences?.companionMode || 'none';
  const catName = uiPrefs.catName || 'もこ';
  const corgiName = uiPrefs.corgiName || 'こむぎ';

  return `
    <div class="pp-card" data-testid="pp-settings-panel">
      <h2>${renderAppIcon('grad-cap', { size: 22 })} 学年の変更（小学1〜6年生）</h2>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">ここで選んだ学年がお子さまの学習アプリに反映されます。</p>
      <div class="parent-grade-grid">
        ${payload.grades
          .map(
            (g) => `
          <button type="button"
            class="parent-grade-card ${g.grade === activeGrade ? 'active' : ''}"
            data-action="pp-select-grade"
            data-grade="${g.grade}"
            data-testid="pp-grade-btn-${g.grade}"
            aria-pressed="${g.grade === activeGrade ? 'true' : 'false'}">
            <div class="parent-grade-top">
              <span class="parent-grade-short">${escapeHtml(g.shortJa)}</span>
              <span class="parent-grade-count">${g.mextKanjiCount}字</span>
            </div>
            <div class="parent-grade-label">${escapeHtml(g.labelJa)}</div>
            <div class="parent-grade-meta">
              <span>${g.grade === activeGrade ? `${renderAppIcon('check', { size: 15 })} 選択中` : 'えらぶ'}</span>
              ${g.bankActiveCount > 0 ? `<span class="parent-grade-bank">${renderAppIcon('star', { size: 14 })} ${g.bankActiveCount}</span>` : ''}
            </div>
          </button>`
          )
          .join('')}
      </div>
    </div>

    <div class="pp-card" data-testid="pp-companion-settings">
      <h2>${renderAppIcon('paw', { size: 22 })} なかまマスコット設定（ねこ・コーギー）</h2>
      <p style="margin:0 0 10px;font-size:13px;color:#475569;">
        お子さまの学習画面を応援するマスコットを選びます（お子さま画面では切り替え不可）。
      </p>
      <div style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;" role="group" aria-label="マスコット設定">
        <button type="button"
          class="btn ${companionMode === 'none' ? 'btn-primary' : ''}"
          data-action="pp-set-companion"
          data-companion="none"
          data-testid="pp-companion-none"
          aria-pressed="${companionMode === 'none' ? 'true' : 'false'}">
          ${renderAppIcon('book', { size: 18 })} なし（シンプル）
        </button>
        <button type="button"
          class="btn ${companionMode === 'cat' ? 'btn-primary' : ''}"
          data-action="pp-set-companion"
          data-companion="cat"
          data-testid="pp-companion-cat"
          aria-pressed="${companionMode === 'cat' ? 'true' : 'false'}">
          ${renderCompanionMiniIconSvg('cat')} ${escapeHtml(catName)}（ねこ）
        </button>
        <button type="button"
          class="btn ${companionMode === 'corgi' ? 'btn-primary' : ''}"
          data-action="pp-set-companion"
          data-companion="corgi"
          data-testid="pp-companion-corgi"
          aria-pressed="${companionMode === 'corgi' ? 'true' : 'false'}">
          ${renderCompanionMiniIconSvg('corgi')} ${escapeHtml(corgiName)}（コーギー）
        </button>
      </div>
    </div>

    <div class="pp-card">
      <h2>${renderAppIcon('book', { size: 22 })} 出題ルール・書きとり設定</h2>
      <p style="margin:0 0 10px;font-size:13px;color:#475569;">
        小2以上では、これまでの学年（例：小3なら小2・小1）の漢字・単語もバランスよく混ぜて出題し、定着を促します。
      </p>
      <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:center;">
        <button type="button" class="btn ${includeLowerGrades ? 'btn-primary' : ''}" data-action="pp-toggle-lower-grades" data-testid="pp-toggle-lower-grades" aria-pressed="${includeLowerGrades ? 'true' : 'false'}">
          ${includeLowerGrades ? `${renderAppIcon('repeat', { size: 18 })} 下の学年の復習ミックス：オン` : `${renderAppIcon('book', { size: 18 })} 選択学年のみ出題（オンで復習ミックス）`}
        </button>
        <button type="button" class="btn ${hand === 'right' ? 'btn-primary' : ''}" data-action="pp-set-hand" data-hand="right" aria-pressed="${hand === 'right' ? 'true' : 'false'}">${renderAppIcon('hand-right', { size: 18 })} 右ききモード</button>
        <button type="button" class="btn ${hand === 'left' ? 'btn-primary' : ''}" data-action="pp-set-hand" data-hand="left" aria-pressed="${hand === 'left' ? 'true' : 'false'}">${renderAppIcon('hand-left', { size: 18 })} 左ききモード</button>
        <button type="button" class="btn ${pencilOnly ? 'btn-primary' : ''}" data-action="pp-toggle-pencil" aria-pressed="${pencilOnly ? 'true' : 'false'}">
          ${pencilOnly ? `${renderAppIcon('pencil', { size: 18 })} Apple Pencil専用：オン` : `${renderAppIcon('stylus', { size: 18 })} 指＋Pencil許可（オンでPencil専用）`}
        </button>
      </div>
    </div>`;
}

function renderDevicesTab() {
  const kidUrl = getKidAppFullUrl();
  const parentUrl = getParentAppFullUrl();
  const kidQrSvg = renderSafeQrCodeSvg(kidUrl, {
    size: 204,
    label: 'こども用iPad学習画面のQRコード',
  });
  const parentQrSvg = FAMILY_ID
    ? renderSafeQrCodeSvg(parentUrl, {
        size: 184,
        label: '保護者専用ポータルのQRコード',
      })
    : '';

  return `
    <div class="pp-card" data-testid="pp-devices-panel">
      <h2>${renderAppIcon('qr', { size: 22 })} こども用iPadをつなぐ（QRコード・URL）</h2>
      <p style="margin:0 0 14px;font-size:13px;color:#475569;">
        お子さまのiPadから保護者の管理画面を触らずに学習できるよう、専用QRコードを表示しています。
      </p>

      <div class="pp-pairing-grid">
        <div class="pp-qr-panel is-kid" data-testid="pp-kid-pairing-card">
          <div>
            <strong style="font-size:15.5px;color:#1E3A8A;display:flex;align-items:center;gap:6px;">
              ${renderAppIcon('kid', { size: 20 })} こども用iPad 学習URL・QRコード
            </strong>
            <p style="margin:4px 0 0;font-size:12.5px;color:#334155;">
              お子さまのiPadカメラで読み取るだけで学習スタート。自動同期されます。
            </p>
          </div>
          <div class="pp-qr-stage" data-testid="pp-kid-qr-svg">${kidQrSvg}</div>
          <input class="pp-url-readonly" type="text" readonly value="${escapeHtml(kidUrl)}" aria-label="こども用iPadのURL" data-testid="pp-kid-url-input" />
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <button type="button" class="btn" data-action="pp-copy-kid-url">URLをコピー</button>
            <a class="btn btn-primary" href="${escapeHtml(getKidAppHref())}" style="text-decoration:none;">こども画面を開く →</a>
          </div>
          <ol style="margin:4px 0 0;padding-left:18px;font-size:12px;color:#475569;line-height:1.55;">
            <li>お子さまのiPadでカメラアプリを開き、このQRを読み取ります。</li>
            <li>Safariで開いたら「共有」→「ホーム画面に追加」するとアプリのように使えます。</li>
          </ol>
        </div>

        ${
          FAMILY_ID
            ? `<div class="pp-qr-panel is-parent" data-testid="pp-parent-pairing-card">
                 <div>
                   <strong style="font-size:15.5px;color:#92400E;display:flex;align-items:center;gap:6px;">
                     ${renderAppIcon('settings', { size: 20 })} 保護者用（もう1台のスマホ・PC）
                   </strong>
                   <p style="margin:4px 0 0;font-size:12.5px;color:#334155;">
                     保護者専用のカギ付きURLです。ご家族のもう1台のスマホで読み取ると同じ画面を管理できます。
                   </p>
                 </div>
                 <div class="pp-qr-stage" data-testid="pp-parent-qr-svg">${parentQrSvg}</div>
                 <input class="pp-url-readonly" type="text" readonly value="${escapeHtml(parentUrl)}" aria-label="保護者専用ポータルURL" data-testid="pp-parent-url-input" />
                 <div style="display:flex;flex-wrap:wrap;gap:8px;">
                   <button type="button" class="btn" data-action="pp-copy-parent-url">保護者URLをコピー</button>
                   <button type="button" class="mini-btn" data-action="pp-copy-family-id">家族コード (${escapeHtml(FAMILY_ID)}) をコピー</button>
                 </div>
               </div>`
            : `<div class="pp-qr-panel is-parent">
                 <strong style="font-size:15px;color:#92400E;">${renderAppIcon('sparkle', { size: 20 })} 複数家庭・クラウド版について</strong>
                 <p style="margin:0;font-size:13px;color:#334155;line-height:1.6;">
                   ローカルモードで動作中です。複数家庭で使えるランディングページ（<a href="/landing">/landing</a>）から、家族専用のURLとQRコードを発行できます。
                 </p>
               </div>`
        }
      </div>
    </div>

    <div class="pp-card" data-testid="pp-qr-scanner-card">
      <h2>${renderAppIcon('search', { size: 22 })} こども用iPadで開けるQR／URLをスキャン・確認</h2>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">
        別の端末に表示されている家族QRコードをカメラでスキャンするか、URL・家族コードを貼り付けると、そのご家族のこども用iPad QRコード表示・画面切替ができます。
      </p>

      <form class="pp-scan-form" data-action="pp-scan-url-form" autocomplete="off">
        <input
          type="text"
          name="scanInput"
          value="${escapeHtml(deviceScanInputDraft)}"
          placeholder="家族URL（https://.../f/...）または16文字の家族コードを貼り付け"
          aria-label="スキャンまたは貼り付けするURL・家族コード"
          data-testid="pp-scan-url-input"
        />
        <button type="submit" class="btn btn-primary" data-testid="pp-scan-url-submit">読み込む</button>
        <button type="button" class="btn" data-action="pp-toggle-device-scanner" data-testid="pp-scan-qr-btn">
          ${deviceScannerOpen ? 'カメラを閉じる' : `${renderAppIcon('camera', { size: 18 })} QRをスキャン`}
        </button>
      </form>

      ${
        deviceScannerOpen
          ? `<div class="pp-scanner-box" data-testid="pp-scanner-box">
               <div style="font-size:13px;font-weight:700;color:#1E293B;" data-testid="pp-scanner-status">
                 ${escapeHtml(deviceScannerError || deviceScannerStatus || 'QRコードをカメラ枠にかざしてください')}
               </div>
               ${deviceScannerError ? '' : '<video class="pp-scanner-video" data-testid="pp-scanner-video" playsinline muted></video>'}
             </div>`
          : ''
      }

      ${
        scannedDeviceTarget
          ? `<div class="pp-qr-panel is-kid" style="margin-top:14px;" data-testid="pp-scan-result">
               <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
                 <strong>${renderAppIcon('check', { size: 18 })} 読み取り完了：${escapeHtml(scannedDeviceTarget.familyName || scannedDeviceTarget.familyId || 'こども用URL')}</strong>
                 ${scannedDeviceTarget.familyId ? `<code style="font-size:12px;color:#1E40AF;">${escapeHtml(scannedDeviceTarget.familyId)}</code>` : ''}
               </div>
               <div class="pp-qr-stage">${renderSafeQrCodeSvg(scannedDeviceTarget.kidUrl, { size: 176, label: '読み取ったこども用iPadのQRコード' })}</div>
               <input class="pp-url-readonly" type="text" readonly value="${escapeHtml(scannedDeviceTarget.kidUrl)}" aria-label="読み取ったこども用URL" />
               <div style="display:flex;flex-wrap:wrap;gap:8px;">
                 <button type="button" class="btn" data-action="pp-copy-scanned-kid-url">このURLをコピー</button>
                 <a class="btn btn-primary" href="${escapeHtml(scannedDeviceTarget.kidPath)}" style="text-decoration:none;">こども用画面を開く →</a>
                 ${
                   scannedDeviceTarget.parentPath && scannedDeviceTarget.familyId !== FAMILY_ID
                     ? `<a class="btn" href="${escapeHtml(scannedDeviceTarget.parentPath)}" style="text-decoration:none;">この家族の保護者専用ポータルへ切替</a>`
                     : ''
                 }
               </div>
             </div>`
          : ''
      }
    </div>`;
}

function renderLockScreen() {
  if (!rootEl) return;
  if (familyNotFound) {
    rootEl.innerHTML = `
      <div class="pp-lock-card" data-testid="pp-family-not-found">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">
          ${renderAppLogoSvg(DEFAULT_APP_LOGO_STYLE, { size: 44 })}
          <h1 style="margin:0;font-size:19px;">家族スペースが見つかりませんでした</h1>
        </div>
        <p style="font-size:13.5px;color:#475569;line-height:1.6;">
          URLまたは家族コード（<code>${escapeHtml(FAMILY_ID)}</code>）が正しいか確認するか、トップページから新しく作成してください。
        </p>
        <a class="btn btn-primary" href="/" style="text-decoration:none;">トップページへ戻る</a>
      </div>`;
    return;
  }

  rootEl.innerHTML = `
    <div class="pp-lock-card" data-testid="pp-parent-lock">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;">
        ${renderAppLogoSvg(DEFAULT_APP_LOGO_STYLE, { size: 44 })}
        <div>
          <h1 style="margin:0;font-size:19px;">保護者専用ポータル（ロック中）</h1>
          <p style="margin:2px 0 0;font-size:12.5px;color:#475569;">${familyName ? `「${escapeHtml(familyName)}」 · ` : ''}家族コード: <code>${escapeHtml(FAMILY_ID)}</code></p>
        </div>
      </div>

      ${errorMessage ? `<div class="pp-error" role="alert" data-testid="pp-lock-error">${renderAppIcon('warning', { size: 18 })} ${escapeHtml(errorMessage)}</div>` : ''}

      <p style="font-size:13.5px;color:#334155;line-height:1.6;margin-top:0;">
        お子さまが誤って設定を変えないよう保護されています。ご家族作成時に発行された<strong>保護者用URL（?k=...付き）</strong>を貼り付けるか、QRコードをスキャンしてロックを解除してください。
      </p>

      <form class="pp-scan-form" data-action="pp-unlock-form" autocomplete="off">
        <input
          type="text"
          name="unlockInput"
          value="${escapeHtml(lockInputDraft)}"
          placeholder="保護者専用URL（?k=...）または保護者キーを入力"
          aria-label="保護者用URLまたはキー"
          data-testid="pp-unlock-input"
        />
        <button type="submit" class="btn btn-primary" data-testid="pp-unlock-submit">ロック解除</button>
        <button type="button" class="btn" data-action="pp-toggle-lock-scanner" data-testid="pp-unlock-scan-btn">
          ${lockScannerOpen ? 'カメラを閉じる' : `${renderAppIcon('camera', { size: 18 })} QRをスキャン`}
        </button>
      </form>

      ${
        lockScannerOpen
          ? `<div class="pp-scanner-box" data-testid="pp-lock-scanner-box">
               <div style="font-size:13px;font-weight:700;color:#1E293B;" data-testid="pp-lock-scanner-status">
                 ${escapeHtml(lockScannerError || lockScannerStatus || '保護者用QRコードをカメラに向けてください')}
               </div>
               ${lockScannerError ? '' : '<video class="pp-scanner-video" data-testid="pp-lock-scanner-video" playsinline muted></video>'}
             </div>`
          : ''
      }

      <div style="margin-top:16px;padding-top:12px;border-top:1px solid #E2E8F0;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <a class="mini-btn" href="${escapeHtml(getKidAppHref())}" style="text-decoration:none;">← こども学習画面へ戻る</a>
        <a class="mini-btn" href="/" style="text-decoration:none;">トップページへ</a>
      </div>
    </div>`;

  rootEl.querySelector('[data-testid="pp-unlock-input"]')?.addEventListener('input', (e) => {
    lockInputDraft = e.currentTarget.value;
  });
  rootEl.querySelector('[data-action="pp-unlock-form"]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    void handleUnlockWithInput(lockInputDraft);
  });
  rootEl.querySelector('[data-action="pp-toggle-lock-scanner"]')?.addEventListener('click', () => {
    if (lockScannerOpen) {
      qrScanner.stop();
      lockScannerOpen = false;
      lockScannerError = '';
      lockScannerStatus = '';
    } else {
      lockScannerOpen = true;
      lockScannerError = '';
      lockScannerStatus = 'カメラを準備中…';
    }
    renderLockScreen();
  });

  if (lockScannerOpen && !lockScannerError) {
    const videoEl = rootEl.querySelector('[data-testid="pp-lock-scanner-video"]');
    if (videoEl) {
      if (qrScanner.isBusy()) {
        qrScanner.attachVideo(videoEl);
      } else {
        void qrScanner.start({
          videoEl,
          onStatus: (msg) => {
            lockScannerStatus = msg;
            const st = rootEl.querySelector('[data-testid="pp-lock-scanner-status"]');
            if (st) st.textContent = msg;
          },
          onError: (msg) => {
            lockScannerError = msg;
            renderLockScreen();
          },
          onDetected: (rawVal) => {
            lockScannerOpen = false;
            lockInputDraft = rawVal;
            void handleUnlockWithInput(rawVal);
          },
        });
      }
    }
  }
}

function render() {
  if (!rootEl) return;
  if (FAMILY_ID && (!parentAuthorized || familyNotFound)) {
    renderLockScreen();
    return;
  }
  if (!stateStore) return;
  if (activeTab !== 'devices' && deviceScannerOpen) {
    qrScanner.stop();
    deviceScannerOpen = false;
  }
  const payload = buildSduiPayload(stateStore.getState(), { includeKanjiCoverage: true });
  const cov = payload.kanjiCoverage;

  let bodyHtml = '';
  if (activeTab === 'kanji') {
    bodyHtml = `
      <div class="pp-card">
        <div style="margin-bottom:10px;">
          <h2 style="margin:0;">${renderAppIcon('book', { size: 22 })} 学年別 必修漢字リスト・音訓習得＆にがてカルテ</h2>
          <p style="margin:2px 0 0;font-size:12.5px;color:#475569;">文部科学省2020年度版 全1,026字の出題進捗・音読み／訓読み／書き別の習得とにがて状況を確認できます。</p>
        </div>
        ${renderParentKanjiCoverageView(cov, {
          activeGrade: kanjiGrade,
          filter: kanjiFilter,
          layout: DEFAULT_PARENT_KANJI_LAYOUT,
          detailStyle: uiPrefs.kanjiDetailStyle,
          selectedChar: selectedKanjiChar,
          selectedSection: selectedKanjiSection,
          showLayoutSwitcher: false,
        })}
      </div>`;
  } else if (activeTab === 'rewards') {
    bodyHtml = renderRewardsTab(payload);
  } else if (activeTab === 'calendar') {
    bodyHtml = renderCalendarTab(payload);
  } else if (activeTab === 'settings') {
    bodyHtml = renderSettingsTab(payload);
  } else if (activeTab === 'devices') {
    bodyHtml = renderDevicesTab();
  } else {
    bodyHtml = renderProgressTab(payload);
  }

  const brandSubtitle = FAMILY_ID
    ? `${familyName ? `「${escapeHtml(familyName)}」 · ` : ''}家族コード: <code>${escapeHtml(FAMILY_ID)}</code>（クラウド同期）`
    : 'お子さまの学習画面（/）とは分離された設定・進捗確認ページです';

  rootEl.innerHTML = `
    <header class="pp-header">
      <div class="pp-brand">
        ${renderAppLogoSvg(uiPrefs.appLogoStyle || DEFAULT_APP_LOGO_STYLE, { size: 42 })}
        <div>
          <h1>保護者専用ポータル</h1>
          <p>${brandSubtitle}</p>
        </div>
      </div>
      <div class="pp-header-actions">
        <span class="pp-sync-pill" data-testid="pp-sync-status">${renderAppIcon('sync', { size: 17 })} ${escapeHtml(syncStatusLabel)}</span>
        <button type="button" class="mini-btn" data-action="pp-refresh-sync">最新を取得</button>
        <button type="button" class="mini-btn" data-action="switch-pp-tab" data-tab="devices" data-testid="pp-header-qr-btn">${renderAppIcon('qr', { size: 17 })} iPad連携・QR</button>
        <a class="btn btn-primary" href="${escapeHtml(getKidAppHref())}" style="text-decoration:none;" data-testid="pp-kid-link">${renderAppIcon('kid', { size: 18 })} こども学習画面へ</a>
      </div>
    </header>

    ${statusMessage ? `<div class="pp-toast" role="status">${escapeHtml(statusMessage)}</div>` : ''}
    ${errorMessage ? `<div class="pp-error" role="alert">${renderAppIcon('warning', { size: 18 })} ${escapeHtml(errorMessage)}</div>` : ''}

    <nav class="pp-nav-tabs" role="tablist" aria-label="保護者専用ポータルメニュー">
      <button type="button" role="tab" aria-selected="${activeTab === 'progress' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'progress' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="progress" data-testid="pp-tab-progress">
        <span>${renderAppIcon('chart', { size: 18 })} 学習進捗</span>
        <small>今日 ${payload.dailySessions?.sessionsCompletedToday || 0}/${payload.dailySessions?.limit || 4}回</small>
      </button>
      <button type="button" role="tab" aria-selected="${activeTab === 'kanji' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'kanji' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="kanji" data-testid="pp-tab-kanji">
        <span>${renderAppIcon('book', { size: 18 })} 漢字リスト</span>
        <small>にがて ${cov.totals.weakCount}字 / 全1,026字</small>
      </button>
      <button type="button" role="tab" aria-selected="${activeTab === 'rewards' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'rewards' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="rewards" data-testid="pp-tab-rewards">
        <span>${renderAppIcon('gift', { size: 18 })} ごほうび交換</span>
        <small>${payload.rewards?.coins || 0} コイン</small>
      </button>
      <button type="button" role="tab" aria-selected="${activeTab === 'calendar' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'calendar' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="calendar" data-testid="pp-tab-calendar">
        <span>${renderAppIcon('calendar', { size: 18 })} カレンダー</span>
        <small>連続 ${payload.streakCalendar?.stats?.currentStreak || 0}日</small>
      </button>
      <button type="button" role="tab" aria-selected="${activeTab === 'settings' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'settings' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="settings" data-testid="pp-tab-settings">
        <span>${renderAppIcon('settings', { size: 18 })} 学年・設定</span>
        <small>小${payload.preferences?.grade || 1}・環境設定</small>
      </button>
      <button type="button" role="tab" aria-selected="${activeTab === 'devices' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'devices' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="devices" data-testid="pp-tab-devices">
        <span>${renderAppIcon('qr', { size: 18 })} iPad連携・QR</span>
        <small>QR表示・スキャン</small>
      </button>
    </nav>

    <main>${bodyHtml}</main>
  `;

  const modalEl = rootEl.querySelector('[data-testid="pk-detail-center-modal"]');
  document.body.classList.toggle('pk-modal-open', Boolean(modalEl));
  wireEvents();
  if (modalEl) {
    modalEl.querySelector('[data-testid="pk-close-inspector"]')?.focus({ preventScroll: true });
  }
  if (activeTab === 'devices' && deviceScannerOpen && !deviceScannerError) {
    const videoEl = rootEl.querySelector('[data-testid="pp-scanner-video"]');
    if (videoEl) {
      if (qrScanner.isBusy()) {
        qrScanner.attachVideo(videoEl);
      } else {
        void qrScanner.start({
          videoEl,
          onStatus: (msg) => {
            deviceScannerStatus = msg;
            const st = rootEl.querySelector('[data-testid="pp-scanner-status"]');
            if (st) st.textContent = msg;
          },
          onError: (msg) => {
            deviceScannerError = msg;
            render();
          },
          onDetected: (rawVal) => {
            deviceScannerOpen = false;
            deviceScanInputDraft = rawVal;
            void handleDeviceQrOrUrlInspect(rawVal);
          },
        });
      }
    }
  }
}

function wireEvents() {
  rootEl.querySelectorAll('[data-action="switch-pp-tab"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.tab || 'progress';
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      statusMessage = '';
      errorMessage = '';
      render();
    });
  });

  rootEl.querySelector('[data-action="pp-refresh-sync"]')?.addEventListener('click', async () => {
    await Promise.all([pullSharedLearnerSync(), fetchUiPreferences()]);
    statusMessage = 'お子さまの最新学習データを読み込みました。';
    render();
  });

  rootEl.querySelectorAll('[data-action="jump-kanji-grade"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      kanjiGrade = Number(btn.dataset.grade) || 1;
      kanjiFilter = 'all';
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      activeTab = 'kanji';
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="jump-kanji-char"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      kanjiGrade = Number(btn.dataset.grade) || 1;
      kanjiFilter = 'weak';
      selectedKanjiChar = btn.dataset.char || null;
      selectedKanjiSection = 'weak';
      activeTab = 'kanji';
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pk-select-grade"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      kanjiGrade = Number(btn.dataset.grade) || 1;
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pk-filter"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      kanjiFilter = btn.dataset.filter || 'all';
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pk-inspect-char"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ch = btn.dataset.char || null;
      const sec = btn.dataset.section || 'all';
      if (selectedKanjiChar === ch && selectedKanjiSection === sec) {
        selectedKanjiChar = null;
        selectedKanjiSection = null;
      } else {
        selectedKanjiChar = ch;
        selectedKanjiSection = sec;
      }
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pk-close-inspector"]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.currentTarget.classList.contains('pk-modal-backdrop') && e.target !== e.currentTarget) {
        return;
      }
      e.stopPropagation();
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pp-redeem-reward"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dispatchParentCommand('redeem_reward', { rewardId: btn.dataset.rewardId }, 'ごほうびと交換しました！');
    });
  });

  rootEl.querySelectorAll('[data-action="pp-delete-reward"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dispatchParentCommand('remove_parent_reward', { rewardId: btn.dataset.rewardId }, 'ごほうびを削除しました。');
    });
  });

  rootEl.querySelector('[data-action="pp-add-reward"]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const icon = form.elements.icon?.value || '🎁';
    const titleJa = form.elements.titleJa?.value?.trim() || '';
    const cost = Number(form.elements.cost?.value);
    if (!titleJa || !Number.isFinite(cost) || cost <= 0) return;
    dispatchParentCommand('add_parent_reward', { icon, titleJa, cost }, `「${titleJa}」を追加しました！`);
  });

  rootEl.querySelector('[data-action="pp-cal-prev"]')?.addEventListener('click', () => {
    if (calendarYear <= 2000 && calendarMonth <= 1) return;
    calendarMonth -= 1;
    if (calendarMonth < 1) {
      calendarMonth = 12;
      calendarYear -= 1;
    }
    render();
  });

  rootEl.querySelector('[data-action="pp-cal-next"]')?.addEventListener('click', () => {
    if (calendarYear >= 2100 && calendarMonth >= 12) return;
    calendarMonth += 1;
    if (calendarMonth > 12) {
      calendarMonth = 1;
      calendarYear += 1;
    }
    render();
  });

  rootEl.querySelectorAll('[data-action="pp-select-grade"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = Number(btn.dataset.grade);
      kanjiGrade = g;
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      dispatchParentCommand('select_grade', { grade: g }, `小学${g}年生に変更しました（学習画面に反映済み）。`);
    });
  });

  rootEl.querySelectorAll('[data-action="pp-set-hand"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hand = btn.dataset.hand === 'left' ? 'left' : 'right';
      dispatchParentCommand('set_hand_preference', { handPreference: hand }, hand === 'left' ? '左ききモードに変更しました。' : '右ききモードに変更しました。');
    });
  });

  rootEl.querySelectorAll('[data-action="pp-set-companion"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.companion || 'none';
      const label =
        mode === 'corgi'
          ? `${uiPrefs.corgiName || 'こむぎ'}（コーギー）`
          : mode === 'cat'
            ? `${uiPrefs.catName || 'もこ'}（ねこ）`
            : 'なし';
      dispatchParentCommand(
        'set_companion_mode',
        { companionMode: mode },
        `マスコットを「${label}」に設定しました（お子さま画面に反映済み）。`
      );
    });
  });

  rootEl.querySelector('[data-action="pp-toggle-lower-grades"]')?.addEventListener('click', () => {
    const cur = stateStore.getState()?.includeLowerGrades !== false;
    dispatchParentCommand(
      'set_include_lower_grades',
      { includeLowerGrades: !cur },
      !cur ? '下の学年の復習ミックスをオンにしました。' : '選択学年のみの出題に切り替えました。'
    );
  });

  rootEl.querySelector('[data-action="pp-toggle-pencil"]')?.addEventListener('click', () => {
    const cur = Boolean(stateStore.getState()?.pencilOnly);
    dispatchParentCommand('set_pencil_only', { pencilOnly: !cur }, !cur ? 'Apple Pencil専用モードをオンにしました。' : '指＋Pencil許可に変更しました。');
  });

  rootEl.querySelector('[data-action="pp-copy-kid-url"]')?.addEventListener('click', () => {
    void copyTextWithToast(getKidAppFullUrl(), 'こども用iPadのURL');
  });

  rootEl.querySelector('[data-action="pp-copy-parent-url"]')?.addEventListener('click', () => {
    void copyTextWithToast(getParentAppFullUrl(), '保護者専用ポータルのURL');
  });

  rootEl.querySelector('[data-action="pp-copy-family-id"]')?.addEventListener('click', () => {
    if (FAMILY_ID) void copyTextWithToast(FAMILY_ID, '家族コード');
  });

  rootEl.querySelector('[data-action="pp-copy-scanned-kid-url"]')?.addEventListener('click', () => {
    if (scannedDeviceTarget?.kidUrl) {
      void copyTextWithToast(scannedDeviceTarget.kidUrl, '読み取ったこども用URL');
    }
  });

  rootEl.querySelector('[data-testid="pp-scan-url-input"]')?.addEventListener('input', (e) => {
    deviceScanInputDraft = e.currentTarget.value;
  });

  rootEl.querySelector('[data-action="pp-scan-url-form"]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    void handleDeviceQrOrUrlInspect(deviceScanInputDraft);
  });

  rootEl.querySelector('[data-action="pp-toggle-device-scanner"]')?.addEventListener('click', () => {
    if (deviceScannerOpen) {
      qrScanner.stop();
      deviceScannerOpen = false;
      deviceScannerError = '';
      deviceScannerStatus = '';
    } else {
      deviceScannerOpen = true;
      deviceScannerError = '';
      deviceScannerStatus = 'カメラを準備中…';
    }
    render();
  });
}

let listenersBound = false;

async function initAuthorizedPortal() {
  stateStore = createLocalStateStore({ familyId: FAMILY_ID });
  let safeStorage = null;
  try {
    safeStorage = window.localStorage || null;
  } catch {
    safeStorage = null;
  }
  if (FAMILY_ID && safeStorage) {
    try {
      safeStorage.setItem(
        LAST_FAMILY_STORAGE_KEY,
        JSON.stringify({
          familyId: FAMILY_ID,
          familyName,
          role: 'parent',
          updatedAt: new Date().toISOString(),
        })
      );
    } catch {
      // ignore
    }
  }
  syncClient = createLearnerSyncClient({
    storage: safeStorage,
    familyId: FAMILY_ID,
    getLocalState: () => stateStore.getState(),
    hasLocalSavedState: () => stateStore.hasSavedState(),
    onRemoteState: (remoteState) => {
      stateStore.setState(remoteState);
    },
    onConflictState: (remoteState) => {
      stateStore.setState(remoteState);
      statusMessage = '';
      errorMessage =
        'お子さま側で新しい学習記録が更新されました。最新データを読み込みましたので、必要に応じて再度操作してください。';
      render();
    },
    onSynced: ({ updatedAt }) => {
      syncStatusLabel = `${FAMILY_ID ? 'クラウド同期済み' : '同期済み'} (${formatIsoShort(updatedAt) || '最新'})`;
    },
  });
  kanjiGrade = stateStore.getState()?.grade || 1;
  await Promise.all([pullSharedLearnerSync(), fetchUiPreferences()]);
  kanjiGrade = stateStore.getState()?.grade || 1;
  render();

  if (!listenersBound) {
    listenersBound = true;
    stateStore.subscribeCrossTab(() => {
      render();
    });
    window.addEventListener('storage', (e) => {
      if (e.key === UI_PREFS_STORAGE_KEY && e.newValue) {
        try {
          uiPrefs = sanitizeUiPreferences(JSON.parse(e.newValue));
          render();
        } catch {
          // ignore
        }
      }
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && activeTab === 'kanji' && selectedKanjiChar) {
        selectedKanjiChar = null;
        selectedKanjiSection = null;
        render();
      }
    });
    window.addEventListener('focus', () => {
      if (FAMILY_ID && !parentAuthorized) return;
      void Promise.all([pullSharedLearnerSync(), fetchUiPreferences()]).then(([syncRes, prefsChanged]) => {
        if (syncRes?.changed || prefsChanged) {
          render();
        }
      });
    });
  }
}

async function verifyParentKeyWithServer(candidateKey) {
  const res = await fetch(`/api/f/${FAMILY_ID}/verify-parent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentKey: candidateKey }),
  });
  const data = await res.json().catch(() => null);
  return Boolean(res.ok && data?.verified);
}

async function boot() {
  if (FAMILY_ID) {
    const urlKey = FAMILY_ROUTE.parentKey || null;
    if (urlKey) {
      try {
        const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
        window.history.replaceState(null, '', cleanUrl);
      } catch {
        // ignore
      }
    }
    let cachedKey = null;
    try {
      cachedKey = window.localStorage?.getItem(PARENT_KEY_STORAGE_KEY) || null;
    } catch {
      cachedKey = null;
    }

    try {
      const infoRes = await fetch(`/api/f/${FAMILY_ID}/info`, { cache: 'no-store' });
      if (!infoRes.ok) {
        familyNotFound = true;
        renderLockScreen();
        return;
      }
      const info = await infoRes.json().catch(() => null);
      familyName = info?.familyName || '';

      if (urlKey && (await verifyParentKeyWithServer(urlKey))) {
        activeParentKey = urlKey;
        parentAuthorized = true;
        try {
          window.localStorage?.setItem(PARENT_KEY_STORAGE_KEY, urlKey);
        } catch {
          // ignore
        }
      } else if (cachedKey && cachedKey !== urlKey && (await verifyParentKeyWithServer(cachedKey))) {
        activeParentKey = cachedKey;
        parentAuthorized = true;
      }
    } catch {
      // Offline fallback: trust ONLY a previously verified cachedKey from localStorage, never unverified ?k=
      if (cachedKey) {
        activeParentKey = cachedKey;
        parentAuthorized = true;
      }
    }

    if (!parentAuthorized) {
      renderLockScreen();
      return;
    }
  }

  await initAuthorizedPortal();
}

void boot();
