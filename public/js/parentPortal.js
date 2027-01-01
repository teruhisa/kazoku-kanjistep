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
  DEFAULT_EVENT_MODE,
  findDayBeforeEvent,
  findScheduledEventForDate,
  getAnnualEventSchedule,
  getNextScheduledEvent,
  getSeasonalEventById,
  resolveSeasonalEvent,
  sanitizeEventMode,
} from '../../src/domain/seasonalEvents.js';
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
import { renderChubbyCatSvg, renderRedWhiteCorgiSvg } from './companionMascot.js';
import { renderKanjiTileGridInner, renderParentKanjiCoverageView } from './parentKanjiView.js';
import { createQrScannerController } from './qrScanner.js';
import { createCommunityFeedbackModal } from './communityFeedbackModal.js';
import {
  getSeasonalCompanionGreeting,
  renderSeasonalBannerIconSvg,
  renderSeasonalHeroCorner,
  renderSeasonalTopBanner,
} from './seasonalDecor.js';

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
const communityFeedbackModal = createCommunityFeedbackModal({
  getSubmitEndpoint: () => `${FAMILY_API_BASE}/community-feedback`,
  getParentKey: () => activeParentKey || '',
  getContext: () => ({
    sourcePage: 'parent',
    grade: stateStore?.getState()?.grade || null,
  }),
  onSubmitted: () => {
    setToast('ご意見を送信しました！ありがとうございます。');
    updateFeedbackDock();
  },
});
window.addEventListener('pagehide', () => {
  qrScanner.stop();
  if (toastAutoHideTimer) {
    clearTimeout(toastAutoHideTimer);
    toastAutoHideTimer = null;
  }
  if (copiedResetTimer) {
    clearTimeout(copiedResetTimer);
    copiedResetTimer = null;
  }
});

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
let activeTab = 'settings'; // 'settings' | 'progress' | 'kanji' | 'rewards' | 'calendar' | 'devices'
let kanjiGrade = 1;
let kanjiFilter = 'all';
let kanjiSearchQuery = '';
let selectedKanjiChar = null;
let selectedKanjiSection = null;
let lastInspectedKanjiTrigger = null; // { char, section }
let statusMessage = '';
let errorMessage = '';
let toastAutoHideTimer = null;
let lastDeletedReward = null; // { icon, titleJa, cost }
let isRefreshingSync = false;
let copiedActionKey = '';
let copiedResetTimer = null;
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
let previewSeasonalEventId = '';
let showAnnualEventCatalog = false;
let eventModeSaveSeq = 0;

const nowKey = toLocalDateKey();
const [initYear, initMonth] = nowKey.split('-').map(Number);
let calendarYear = initYear;
let calendarMonth = initMonth;
let lastRenderedDateKey = nowKey;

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
        next.catName !== uiPrefs.catName ||
        next.eventMode !== uiPrefs.eventMode;
      uiPrefs = next;
      try {
        window.localStorage?.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(uiPrefs));
      } catch {
        // ignore
      }
      return changed;
    }
  } catch {
    // offline fallback
  }
  return false;
}

async function saveEventModePreference(nextMode, successMessage) {
  const sanitized = sanitizeEventMode(nextMode, DEFAULT_EVENT_MODE);
  const reqSeq = ++eventModeSaveSeq;
  clearFeedback();
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (FAMILY_ID && activeParentKey) {
      headers['X-Parent-Key'] = activeParentKey;
    }
    const res = await fetch(`${FAMILY_API_BASE}/ui-preferences`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ eventMode: sanitized }),
    });
    const data = await res.json().catch(() => null);
    if (reqSeq !== eventModeSaveSeq) return false;
    if (!res.ok || !data?.preferences) {
      errorMessage =
        res.status === 401 || res.status === 403
          ? '保護者認証の有効期限が切れました。保護者URLから開き直してください。'
          : data?.error || 'イベントモードの保存に失敗しました。';
      render();
      return false;
    }
    uiPrefs = sanitizeUiPreferences(data.preferences);
    try {
      window.localStorage?.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(uiPrefs));
    } catch {
      // ignore
    }
    if (successMessage) setToast(successMessage);
    render();
    return true;
  } catch {
    if (reqSeq !== eventModeSaveSeq) return false;
    errorMessage = '通信エラーのためイベントモードを保存できませんでした。';
    render();
    return false;
  }
}

function setToast(message, { undoReward = null } = {}) {
  if (toastAutoHideTimer) {
    clearTimeout(toastAutoHideTimer);
    toastAutoHideTimer = null;
  }
  statusMessage = message;
  errorMessage = '';
  lastDeletedReward = undoReward;
  if (message) {
    const durationMs = undoReward ? 7500 : 4500;
    toastAutoHideTimer = setTimeout(() => {
      statusMessage = '';
      lastDeletedReward = null;
      toastAutoHideTimer = null;
      updateFeedbackDock();
    }, durationMs);
  }
}

function clearFeedback() {
  if (toastAutoHideTimer) {
    clearTimeout(toastAutoHideTimer);
    toastAutoHideTimer = null;
  }
  statusMessage = '';
  errorMessage = '';
  lastDeletedReward = null;
}

function updateFeedbackDock() {
  const dock = rootEl?.querySelector('[data-testid="pp-feedback-dock"]');
  if (!dock) return;
  dock.innerHTML = renderFeedbackDockInner();
  wireFeedbackDockEvents();
}

function renderFeedbackDockInner() {
  const parts = [];
  if (statusMessage) {
    parts.push(`
      <div class="pp-toast" role="status" aria-live="polite" data-testid="pp-toast">
        <span>${escapeHtml(statusMessage)}</span>
        <div class="pp-toast-actions">
          ${lastDeletedReward ? '<button type="button" class="pp-toast-undo" data-action="pp-undo-delete-reward" data-testid="pp-undo-delete-reward">元に戻す</button>' : ''}
          <button type="button" class="pp-toast-close" data-action="pp-dismiss-feedback" aria-label="通知を閉じる">✕</button>
        </div>
      </div>`);
  }
  if (errorMessage) {
    parts.push(`
      <div class="pp-error" role="alert" data-testid="pp-error">
        <span>${renderAppIcon('warning', { size: 18 })} ${escapeHtml(errorMessage)}</span>
        <div class="pp-toast-actions">
          <button type="button" class="pp-toast-close" data-action="pp-dismiss-feedback" aria-label="エラーを閉じる">✕</button>
        </div>
      </div>`);
  }
  return parts.join('');
}

function escapeCssAttr(val) {
  const s = String(val ?? '');
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(s);
  }
  return s.replace(/["\\]/g, '\\$&');
}

function updateCopyButtonsInPlace() {
  if (!rootEl) return;
  const labels = {
    'kid-url': { sel: '[data-action="pp-copy-kid-url"]', idle: 'URLをコピー' },
    'parent-url': { sel: '[data-action="pp-copy-parent-url"]', idle: '保護者URLをコピー' },
    'family-id': { sel: '[data-action="pp-copy-family-id"]', idle: `家族コード (${FAMILY_ID || ''}) をコピー` },
    'scanned-kid-url': { sel: '[data-action="pp-copy-scanned-kid-url"]', idle: 'このURLをコピー' },
  };
  for (const [key, cfg] of Object.entries(labels)) {
    const btn = rootEl.querySelector(cfg.sel);
    if (btn) btn.textContent = copiedActionKey === key ? '✓ コピー済み' : cfg.idle;
  }
}

async function copyTextWithToast(text, label, actionKey = '') {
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
    if (actionKey) {
      if (copiedResetTimer) clearTimeout(copiedResetTimer);
      copiedActionKey = actionKey;
      updateCopyButtonsInPlace();
      copiedResetTimer = setTimeout(() => {
        copiedActionKey = '';
        copiedResetTimer = null;
        updateCopyButtonsInPlace();
      }, 2200);
    }
    setToast(`${label}をコピーしました！`);
  } catch {
    clearFeedback();
    errorMessage = `${label}のコピーに失敗しました。URL欄をタップしてコピーしてください。`;
  }
  updateFeedbackDock();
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
  clearFeedback();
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
      // Never leak ?k= into DOM hrefs; parentPortal verifies from localStorage or ephemeral sessionStorage
      if (parsed.parentKey) {
        try {
          window.sessionStorage?.setItem(
            `jyouyou_kanji_learner.pendingParentKey.v1:${parsed.familyId}`,
            parsed.parentKey
          );
        } catch {
          // ignore
        }
      }
      scannedDeviceTarget = {
        familyId: parsed.familyId,
        familyName: info?.familyName || '',
        kidUrl: urls.kidUrl,
        kidPath: urls.kidPath,
        parentPath: `/f/${parsed.familyId}/parent`,
        hasParentKey: Boolean(savedKey),
        role: parsed.role || 'kid',
      };
      setToast(`家族スペース（${info?.familyName || parsed.familyId}）を読み取りました！`);
      render();
      return;
    } catch {
      errorMessage = '家族情報の確認に失敗しました。通信状況をご確認ください。';
      render();
      return;
    }
  }

  // Fallback: allow opening a safe same-origin app URL (e.g. local LAN URL), blocking protocol-relative open redirects
  try {
    const asUrl = new URL(trimmed);
    const safePath =
      (asUrl.protocol === 'http:' || asUrl.protocol === 'https:') &&
      asUrl.origin === window.location.origin &&
      asUrl.pathname.startsWith('/') &&
      !asUrl.pathname.startsWith('//') &&
      !asUrl.pathname.startsWith('/\\') &&
      (asUrl.pathname === '/' || asUrl.pathname === '/index.html' || asUrl.pathname.startsWith('/f/'));
    if (safePath) {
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
      setToast('こども用URLを読み取りました！');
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
      // Key is already verified & stored in localStorage for targetFamilyId; navigate without ?k= in URL
      window.location.assign(`/f/${targetFamilyId}/parent`);
      return;
    }
    activeParentKey = candidateKey;
    parentAuthorized = true;
    lockScannerOpen = false;
    qrScanner.stop();
    setToast('保護者専用ポータルのロックを解除しました。');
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

function dispatchParentCommand(command, args = {}, successMsg = '', { undoReward = null } = {}) {
  clearFeedback();
  try {
    const current = stateStore.getState();
    const nextState = applyCommand(current, command, args);
    stateStore.setState(nextState);
    if (successMsg) setToast(successMsg, { undoReward });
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
          <p style="margin:2px 0 0;font-size:12.5px;color:#475569;">保護者専用ポータルのため、確認なしでそのまま承認・編集できます。</p>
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
          <label class="pp-cost-field">
            <input type="number" name="cost" min="1" max="9999" value="40" aria-label="必要なコイン枚数" required />
            <span>コイン</span>
          </label>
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

  const [todayYear, todayMonth] = String(streak.todayDateKey || toLocalDateKey())
    .split('-')
    .map(Number);
  const isCurrentMonth = calendarYear === todayYear && calendarMonth === todayMonth;

  return `
    <div class="pp-card" data-testid="pp-calendar-panel">
      <h2>${renderAppIcon('calendar', { size: 22 })} 学習カレンダー＆連続学習記録</h2>
      <div class="pp-cal-kpi-grid">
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
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;">
          <strong>${monthGrid.year}年 ${monthGrid.month}月</strong>
          ${isCurrentMonth ? '' : '<button type="button" class="mini-btn" data-action="pp-cal-today" data-testid="pp-cal-today-btn">今月へ戻る</button>'}
        </div>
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
            const statusText =
              cell.status === 'studied'
                ? `学習ずみ${cell.sessionsCompleted ? `（${cell.sessionsCompleted}回）` : ''}`
                : cell.status === 'skipped'
                  ? 'おやすみ'
                  : cell.isToday
                    ? '今日'
                    : cell.status === 'future'
                      ? '未到来'
                      : '記録なし';
            const cellLabel = `${monthGrid.year}年${monthGrid.month}月${cell.day}日：${statusText}`;
            return `
              <div class="cal-cell status-${escapeHtml(cell.status)} ${cell.isToday ? 'is-today' : ''}" title="${escapeHtml(cellLabel)}" aria-label="${escapeHtml(cellLabel)}">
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
  const companionMode = payload.preferences?.companionMode || 'cat';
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
      <h2>${renderAppIcon('paw', { size: 22 })} なかまマスコット設定</h2>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">
        お子さまの学習画面を応援するマスコットをタップして選びます（お子さま画面では切り替え不可）。
      </p>
      <div class="pp-mascot-grid" role="group" aria-label="マスコット設定">
        <button type="button"
          class="pp-mascot-cta is-cat ${companionMode === 'cat' ? 'active' : ''}"
          data-action="pp-set-companion"
          data-companion="cat"
          data-testid="pp-companion-cat"
          aria-pressed="${companionMode === 'cat' ? 'true' : 'false'}">
          <span class="pp-mascot-avatar-stage" aria-hidden="true">${renderChubbyCatSvg('study')}</span>
          <span class="pp-mascot-cta-name">${escapeHtml(catName)}</span>
          <span class="pp-mascot-cta-pill">${companionMode === 'cat' ? `${renderAppIcon('check', { size: 14 })} 選択中` : 'えらぶ'}</span>
        </button>
        <button type="button"
          class="pp-mascot-cta is-corgi ${companionMode === 'corgi' ? 'active' : ''}"
          data-action="pp-set-companion"
          data-companion="corgi"
          data-testid="pp-companion-corgi"
          aria-pressed="${companionMode === 'corgi' ? 'true' : 'false'}">
          <span class="pp-mascot-avatar-stage" aria-hidden="true">${renderRedWhiteCorgiSvg('study')}</span>
          <span class="pp-mascot-cta-name">${escapeHtml(corgiName)}</span>
          <span class="pp-mascot-cta-pill">${companionMode === 'corgi' ? `${renderAppIcon('check', { size: 14 })} 選択中` : 'えらぶ'}</span>
        </button>
        <button type="button"
          class="pp-mascot-cta is-none ${companionMode === 'none' ? 'active' : ''}"
          data-action="pp-set-companion"
          data-companion="none"
          data-testid="pp-companion-none"
          aria-pressed="${companionMode === 'none' ? 'true' : 'false'}">
          <span class="pp-mascot-avatar-stage" aria-hidden="true">${renderAppIcon('book', { size: 46 })}</span>
          <span class="pp-mascot-cta-name">なし</span>
          <span class="pp-mascot-cta-pill">${companionMode === 'none' ? `${renderAppIcon('check', { size: 14 })} 選択中` : 'えらぶ'}</span>
        </button>
      </div>
    </div>

    ${renderSeasonalEventsCard(payload)}

    <div class="pp-card">
      <h2>${renderAppIcon('book', { size: 22 })} 出題ルール・書きとり設定</h2>
      <div class="pp-setting-rows">
        <div class="pp-setting-row">
          <div class="pp-setting-info">
            <strong>下の学年の復習ミックス</strong>
            <small>小2以上では、これまでの学年（例：小3なら小2・小1）の漢字・単語もバランスよく混ぜて出題します。</small>
          </div>
          <div class="pp-setting-controls">
            <button type="button" class="btn ${includeLowerGrades ? 'btn-primary' : ''}" data-action="pp-toggle-lower-grades" data-testid="pp-toggle-lower-grades" aria-pressed="${includeLowerGrades ? 'true' : 'false'}">
              ${includeLowerGrades ? `${renderAppIcon('repeat', { size: 18 })} 復習ミックス：オン` : `${renderAppIcon('book', { size: 18 })} 選択学年のみ（オンにする）`}
            </button>
          </div>
        </div>

        <div class="pp-setting-row">
          <div class="pp-setting-info">
            <strong>利き手（手書き画面の配置）</strong>
            <small>問題文と書き取り枠の左右バランスを、お子さまの利き手に合わせて調整します。</small>
          </div>
          <div class="pp-setting-controls" role="group" aria-label="利き手設定">
            <button type="button" class="btn ${hand === 'right' ? 'btn-primary' : ''}" data-action="pp-set-hand" data-hand="right" aria-pressed="${hand === 'right' ? 'true' : 'false'}">${renderAppIcon('hand-right', { size: 18 })} 右きき</button>
            <button type="button" class="btn ${hand === 'left' ? 'btn-primary' : ''}" data-action="pp-set-hand" data-hand="left" aria-pressed="${hand === 'left' ? 'true' : 'false'}">${renderAppIcon('hand-left', { size: 18 })} 左きき</button>
          </div>
        </div>

        <div class="pp-setting-row">
          <div class="pp-setting-info">
            <strong>手書き入力の方法</strong>
            <small>iPadで手が画面に触れて誤反応する場合は「Apple Pencil専用」をオンにしてください。</small>
          </div>
          <div class="pp-setting-controls">
            <button type="button" class="btn ${pencilOnly ? 'btn-primary' : ''}" data-action="pp-toggle-pencil" aria-pressed="${pencilOnly ? 'true' : 'false'}">
              ${pencilOnly ? `${renderAppIcon('pencil', { size: 18 })} Apple Pencil専用：オン` : `${renderAppIcon('stylus', { size: 18 })} 指＋Pencil許可（オンで専用）`}
            </button>
          </div>
        </div>
      </div>
    </div>`;
}

function renderSeasonalEventsCard(payload) {
  const todayKey = toLocalDateKey();
  const todayYear = Number(todayKey.slice(0, 4)) || new Date().getFullYear();
  const todayMonth = Number(todayKey.slice(5, 7)) || 1;
  const currentMode = sanitizeEventMode(uiPrefs.eventMode, DEFAULT_EVENT_MODE);
  const activeAutoEvent = findScheduledEventForDate(todayKey);
  const activeResolvedEvent = resolveSeasonalEvent({ dateKey: todayKey, eventMode: currentMode });
  const dayBefore = findDayBeforeEvent(todayKey);
  const nextUpcoming = getNextScheduledEvent(todayKey);
  const scheduleYear = todayMonth === 12 && dayBefore?.event?.id === 'new-year' ? todayYear + 1 : todayYear;
  const annualSchedule = getAnnualEventSchedule(scheduleYear);

  const selectedPreviewEvent =
    (previewSeasonalEventId && getSeasonalEventById(previewSeasonalEventId)) ||
    dayBefore?.event ||
    activeResolvedEvent ||
    nextUpcoming?.event ||
    annualSchedule[0]?.event;

  const previewScheduleItem = annualSchedule.find((entry) => entry.event.id === selectedPreviewEvent?.id);
  const previewYear =
    selectedPreviewEvent?.id === 'new-year' && todayMonth === 12 ? todayYear + 1 : scheduleYear;
  const companionMode = payload.companion?.mode === 'corgi' ? 'corgi' : 'cat';
  const buddySvg = companionMode === 'corgi' ? renderRedWhiteCorgiSvg('study') : renderChubbyCatSvg('study');
  const buddyName = companionMode === 'corgi' ? uiPrefs.corgiName || 'こむぎ' : uiPrefs.catName || 'もこ';
  const previewGreeting = selectedPreviewEvent
    ? getSeasonalCompanionGreeting(selectedPreviewEvent, companionMode)
    : '';
  const kidPreviewHref = selectedPreviewEvent
    ? `${getKidAppHref()}?event=${encodeURIComponent(selectedPreviewEvent.id)}`
    : getKidAppHref();

  let modeStatusLabel = '通常デザイン';
  if (currentMode === 'off') {
    modeStatusLabel = 'オフ（通常デザイン）';
  } else if (currentMode === 'auto') {
    modeStatusLabel = activeAutoEvent
      ? `自動：${activeAutoEvent.labelJa} を表示中`
      : nextUpcoming
        ? `自動：通常（次は ${nextUpcoming.event.labelJa}・${nextUpcoming.displayRangeJa}）`
        : '自動（時期に合わせる）';
  } else if (activeResolvedEvent) {
    modeStatusLabel = `固定表示中：${activeResolvedEvent.labelJa}`;
  }

  return `
    <div class="pp-card" data-testid="pp-seasonal-events">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
        <h2 style="margin:0;">${renderAppIcon('sparkle', { size: 22 })} 季節イベントモード（ホーム画面デコレーション）</h2>
        <span class="pp-sync-pill" data-testid="pp-event-status-pill">${escapeHtml(modeStatusLabel)}</span>
      </div>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">
        時期に合わせて<strong>ホーム画面のみ</strong>を季節デザインに変更します（問題画面は集中しやすい通常表示のままです）。
      </p>

      ${
        dayBefore
          ? `<div class="pp-event-tomorrow-banner" data-testid="pp-event-day-before-banner">
               <div>
                 <strong style="font-size:14px;color:#9A3412;display:block;">
                   あした開始（前日プレビュー）：${escapeHtml(dayBefore.event.labelJa)}（${escapeHtml(dayBefore.displayRangeJa)}）
                 </strong>
                 <small style="font-size:12px;color:#7C2D12;">
                   ${
                     currentMode === 'off'
                       ? `「${escapeHtml(dayBefore.event.designNameJa)}」が予定されています（現在オフ設定のため自動表示されません）。`
                       : currentMode === dayBefore.event.id
                         ? `「${escapeHtml(dayBefore.event.designNameJa)}」を現在ホーム画面に先行表示中です。`
                         : `「${escapeHtml(dayBefore.event.designNameJa)}」があしたから自動表示されます。事前にデザインを確認できます。`
                   }
                 </small>
               </div>
               <div style="display:flex;flex-wrap:wrap;gap:6px;">
                 <button type="button" class="mini-btn" data-action="pp-preview-event" data-event-id="${escapeHtml(dayBefore.event.id)}" data-testid="pp-event-day-before-preview-btn">前日プレビュー</button>
                 ${
                   currentMode === dayBefore.event.id
                     ? '<button type="button" class="btn" data-action="pp-set-event-mode" data-event-mode="auto" data-testid="pp-event-day-before-auto-btn">自動に戻す</button>'
                     : `<button type="button" class="btn btn-primary" data-action="pp-set-event-mode" data-event-mode="${escapeHtml(dayBefore.event.id)}" data-testid="pp-event-day-before-apply-btn">今から表示する</button>`
                 }
               </div>
             </div>`
          : ''
      }

      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px;" role="group" aria-label="イベントモード設定">
        <button type="button"
          class="btn ${currentMode === 'auto' ? 'btn-primary' : ''}"
          data-action="pp-set-event-mode"
          data-event-mode="auto"
          data-testid="pp-event-mode-auto"
          aria-pressed="${currentMode === 'auto' ? 'true' : 'false'}">
          自動（時期に合わせる）
        </button>
        <button type="button"
          class="btn ${currentMode === 'off' ? 'btn-primary' : ''}"
          data-action="pp-set-event-mode"
          data-event-mode="off"
          data-testid="pp-event-mode-off"
          aria-pressed="${currentMode === 'off' ? 'true' : 'false'}">
          オフ（通常デザイン）
        </button>
        <button type="button"
          class="btn"
          data-action="pp-toggle-event-catalog"
          data-testid="pp-toggle-event-catalog"
          aria-expanded="${showAnnualEventCatalog ? 'true' : 'false'}">
          ${showAnnualEventCatalog ? '1年間イベント一覧を閉じる ▲' : `1年間の全12イベントを見る（${scheduleYear}年） ▼`}
        </button>
      </div>

      ${
        selectedPreviewEvent
          ? `<div class="pp-event-preview-stage" data-testid="pp-event-preview-stage" data-preview-event="${escapeHtml(selectedPreviewEvent.id)}">
               <div class="pp-event-preview-head">
                 <span>
                   プレビュー：<strong>${escapeHtml(selectedPreviewEvent.labelJa)}</strong>
                   （${escapeHtml(previewScheduleItem?.displayRangeJa || selectedPreviewEvent.shortPeriodJa)}）
                   ・${escapeHtml(selectedPreviewEvent.designNameJa)}
                 </span>
                 <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                   <a class="mini-btn" href="${escapeHtml(kidPreviewHref)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;" data-testid="pp-event-live-preview-link">実画面でプレビュー →</a>
                   ${
                     currentMode === selectedPreviewEvent.id
                       ? '<button type="button" class="mini-btn" data-action="pp-set-event-mode" data-event-mode="auto">自動に戻す</button>'
                       : `<button type="button" class="mini-btn" data-action="pp-set-event-mode" data-event-mode="${escapeHtml(selectedPreviewEvent.id)}" data-testid="pp-event-pin-preview">このイベントを表示</button>`
                   }
                 </div>
               </div>
               ${renderSeasonalTopBanner(selectedPreviewEvent, { year: previewYear })}
               <div class="pp-event-preview-mini-grid">
                 <div class="pp-event-mini-hero" style="border-color:${escapeHtml(selectedPreviewEvent.palette.cardBorder)};background:${escapeHtml(selectedPreviewEvent.palette.bgTint)};">
                   ${renderSeasonalHeroCorner(selectedPreviewEvent)}
                   <div style="font-size:12px;font-weight:800;color:${escapeHtml(selectedPreviewEvent.palette.accent)};">${escapeHtml(selectedPreviewEvent.badgeJa)}</div>
                   <div style="font-size:14px;font-weight:900;color:#0F172A;margin-top:2px;">つぎの れんしゅう</div>
                   <div class="pp-event-mini-cta" style="background:linear-gradient(135deg, ${escapeHtml(selectedPreviewEvent.palette.ctaFrom)} 0%, ${escapeHtml(selectedPreviewEvent.palette.ctaTo)} 100%);">れんしゅうを はじめる →</div>
                 </div>
                 <div class="pp-event-mini-buddy">
                   ${buddySvg}
                   <div>
                     <div style="font-size:11.5px;font-weight:800;color:#475569;">${escapeHtml(buddyName)} のイベントセリフ</div>
                     <div style="font-size:12.5px;font-weight:700;color:#0F172A;line-height:1.45;margin-top:2px;">「${escapeHtml(previewGreeting)}」</div>
                   </div>
                 </div>
               </div>
             </div>`
          : ''
      }

      ${
        showAnnualEventCatalog
          ? `<div data-testid="pp-event-annual-catalog">
               <div style="font-size:13px;font-weight:800;color:#334155;margin-top:8px;">
                 ${scheduleYear}年 年間イベント一覧（全${annualSchedule.length}種類・旧正月＆十五夜は毎年自動計算）
               </div>
               <div class="pp-event-catalog-grid">
                 ${annualSchedule
                   .map(({ event, displayRangeJa }) => {
                     const isPreviewing = selectedPreviewEvent?.id === event.id;
                     const isPinned = currentMode === event.id;
                     return `
                       <div class="pp-event-tile ${isPreviewing ? 'is-previewing' : ''} ${isPinned ? 'is-pinned' : ''}" data-testid="pp-event-tile-${escapeHtml(event.id)}">
                         <div>
                           <div class="pp-event-tile-top">
                             <span class="pp-event-tile-svg">${renderSeasonalBannerIconSvg(event.id)}</span>
                             <span class="pp-event-tile-period">${escapeHtml(displayRangeJa)}</span>
                           </div>
                           <div style="font-size:14px;font-weight:900;color:#0F172A;margin-top:4px;">${escapeHtml(event.labelJa)}</div>
                           <div style="font-size:12px;color:#475569;margin-top:2px;">${escapeHtml(event.designNameJa)}</div>
                         </div>
                         <div class="pp-event-tile-actions">
                           <button type="button" class="mini-btn" data-action="pp-preview-event" data-event-id="${escapeHtml(event.id)}">${isPreviewing ? 'プレビュー中' : 'プレビュー'}</button>
                           <button type="button" class="mini-btn" data-action="pp-set-event-mode" data-event-mode="${escapeHtml(event.id)}" data-testid="pp-event-apply-${escapeHtml(event.id)}">${isPinned ? '✓ 表示中' : '表示する'}</button>
                         </div>
                       </div>`;
                   })
                   .join('')}
               </div>
             </div>`
          : ''
      }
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
            <button type="button" class="btn" data-action="pp-copy-kid-url">${copiedActionKey === 'kid-url' ? '✓ コピー済み' : 'URLをコピー'}</button>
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
                   <button type="button" class="btn" data-action="pp-copy-parent-url">${copiedActionKey === 'parent-url' ? '✓ コピー済み' : '保護者URLをコピー'}</button>
                   <button type="button" class="mini-btn" data-action="pp-copy-family-id">${copiedActionKey === 'family-id' ? '✓ コピー済み' : `家族コード (${escapeHtml(FAMILY_ID)}) をコピー`}</button>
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
        ${
          deviceScanInputDraft || scannedDeviceTarget
            ? '<button type="button" class="mini-btn" data-action="pp-clear-scan" data-testid="pp-clear-scan-btn">クリア</button>'
            : ''
        }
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
                 <button type="button" class="btn" data-action="pp-copy-scanned-kid-url">${copiedActionKey === 'scanned-kid-url' ? '✓ コピー済み' : 'このURLをコピー'}</button>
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

function render({ restoreFocusSelector = null, preserveScroll = true } = {}) {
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
  const prevScrollY = window.scrollY || 0;
  lastRenderedDateKey = toLocalDateKey();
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
          searchQuery: kanjiSearchQuery,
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

  const headerHtml = FAMILY_ID
    ? `
    <header class="pp-header">
      <div class="pp-header-top">
        <div class="pp-brand">
          ${renderAppLogoSvg(uiPrefs.appLogoStyle || DEFAULT_APP_LOGO_STYLE, { size: 42 })}
          <div>
            <h1>保護者専用ポータル</h1>
            <p>かぞく×かんじステップ</p>
          </div>
        </div>
        <div class="pp-family-identity" data-testid="pp-family-identity" aria-label="接続中の家族スペース">
          <div class="pp-family-name-badge" data-testid="pp-header-family-name">
            <span class="pp-family-dot" aria-hidden="true"></span>
            <span>${escapeHtml(familyName || '家族スペース')}</span>
          </div>
          <div class="pp-family-code-muted" data-testid="pp-header-family-code">コード: ${escapeHtml(FAMILY_ID)}</div>
        </div>
      </div>
      <div class="pp-header-bar">
        <div class="pp-header-sync-group">
          <span class="pp-sync-pill" data-testid="pp-sync-status">${renderAppIcon('sync', { size: 17 })} ${escapeHtml(syncStatusLabel)}</span>
          <button type="button" class="mini-btn" data-action="pp-refresh-sync" data-testid="pp-refresh-sync" ${isRefreshingSync ? 'disabled' : ''}>${isRefreshingSync ? '同期中…' : '最新を取得'}</button>
          <button type="button" class="mini-btn" data-action="pp-open-community-feedback" data-testid="pp-community-feedback-btn">ご意見・ご要望</button>
        </div>
        <a class="btn btn-primary" href="${escapeHtml(getKidAppHref())}" style="text-decoration:none;" data-testid="pp-kid-link">${renderAppIcon('kid', { size: 18 })} こども学習画面へ</a>
      </div>
    </header>`
    : `
    <header class="pp-header is-local">
      <div class="pp-brand">
        ${renderAppLogoSvg(uiPrefs.appLogoStyle || DEFAULT_APP_LOGO_STYLE, { size: 42 })}
        <div>
          <h1>保護者専用ポータル</h1>
          <p>お子さまの学習画面（/）とは分離された設定・進捗確認ページです</p>
        </div>
      </div>
      <div class="pp-header-actions">
        <span class="pp-sync-pill" data-testid="pp-sync-status">${renderAppIcon('sync', { size: 17 })} ${escapeHtml(syncStatusLabel)}</span>
        <button type="button" class="mini-btn" data-action="pp-refresh-sync" data-testid="pp-refresh-sync" ${isRefreshingSync ? 'disabled' : ''}>${isRefreshingSync ? '同期中…' : '最新を取得'}</button>
        <button type="button" class="mini-btn" data-action="pp-open-community-feedback" data-testid="pp-community-feedback-btn">ご意見・ご要望</button>
        <a class="btn btn-primary" href="${escapeHtml(getKidAppHref())}" style="text-decoration:none;" data-testid="pp-kid-link">${renderAppIcon('kid', { size: 18 })} こども学習画面へ</a>
      </div>
    </header>`;

  rootEl.innerHTML = `
    ${headerHtml}

    <nav class="pp-nav-tabs" role="tablist" aria-label="保護者専用ポータルメニュー">
      <button type="button" role="tab" tabindex="${activeTab === 'settings' ? '0' : '-1'}" aria-selected="${activeTab === 'settings' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'settings' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="settings" data-testid="pp-tab-settings">
        <span>${renderAppIcon('settings', { size: 18 })} 学年・設定</span>
        <small>小${payload.preferences?.grade || 1}・環境設定</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'progress' ? '0' : '-1'}" aria-selected="${activeTab === 'progress' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'progress' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="progress" data-testid="pp-tab-progress">
        <span>${renderAppIcon('chart', { size: 18 })} 学習進捗</span>
        <small>今日 ${payload.dailySessions?.sessionsCompletedToday || 0}/${payload.dailySessions?.limit || 4}回</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'kanji' ? '0' : '-1'}" aria-selected="${activeTab === 'kanji' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'kanji' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="kanji" data-testid="pp-tab-kanji">
        <span>${renderAppIcon('book', { size: 18 })} 漢字リスト</span>
        <small>にがて ${cov.totals.weakCount}字 / 全1,026字</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'rewards' ? '0' : '-1'}" aria-selected="${activeTab === 'rewards' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'rewards' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="rewards" data-testid="pp-tab-rewards">
        <span>${renderAppIcon('gift', { size: 18 })} ごほうび交換</span>
        <small>${payload.rewards?.coins || 0} コイン</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'calendar' ? '0' : '-1'}" aria-selected="${activeTab === 'calendar' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'calendar' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="calendar" data-testid="pp-tab-calendar">
        <span>${renderAppIcon('calendar', { size: 18 })} カレンダー</span>
        <small>連続 ${payload.streakCalendar?.stats?.currentStreak || 0}日</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'devices' ? '0' : '-1'}" aria-selected="${activeTab === 'devices' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'devices' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="devices" data-testid="pp-tab-devices">
        <span>${renderAppIcon('qr', { size: 18 })} iPad連携・QR</span>
        <small>QR表示・スキャン</small>
      </button>
    </nav>

    <main>${bodyHtml}</main>
    <div class="pp-feedback-dock" data-testid="pp-feedback-dock">${renderFeedbackDockInner()}</div>
  `;

  const modalEl = rootEl.querySelector('[data-testid="pk-detail-center-modal"]');
  document.body.classList.toggle('pk-modal-open', Boolean(modalEl));
  wireEvents();
  if (preserveScroll && prevScrollY > 0 && window.scrollY !== prevScrollY) {
    window.scrollTo(0, prevScrollY);
  } else if (!preserveScroll && window.scrollY > 0) {
    window.scrollTo(0, 0);
  }
  if (modalEl) {
    modalEl.querySelector('[data-testid="pk-close-inspector"]')?.focus({ preventScroll: true });
  } else if (restoreFocusSelector) {
    rootEl.querySelector(restoreFocusSelector)?.focus({ preventScroll: true });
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

function wireFeedbackDockEvents() {
  rootEl.querySelectorAll('[data-action="pp-dismiss-feedback"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      clearFeedback();
      updateFeedbackDock();
    });
  });

  rootEl.querySelector('[data-action="pp-undo-delete-reward"]')?.addEventListener('click', () => {
    const item = lastDeletedReward;
    if (!item) return;
    lastDeletedReward = null;
    dispatchParentCommand(
      'add_parent_reward',
      { icon: item.icon, titleJa: item.titleJa, titleEn: item.titleEn, cost: item.cost },
      `「${item.titleJa}」を元に戻しました！`
    );
  });
}

function closeKanjiInspectorWithFocus() {
  const trigger = lastInspectedKanjiTrigger;
  selectedKanjiChar = null;
  selectedKanjiSection = null;
  const sel =
    trigger && trigger.char
      ? `[data-action="pk-inspect-char"][data-char="${escapeCssAttr(trigger.char)}"][data-section="${escapeCssAttr(trigger.section || 'all')}"]`
      : null;
  render({ restoreFocusSelector: sel });
}

function updateKanjiGridInPlace() {
  const gridEl = rootEl?.querySelector('[data-testid="pk-kanji-grid"]');
  if (!gridEl || !stateStore) return;
  const payload = buildSduiPayload(stateStore.getState(), { includeKanjiCoverage: true });
  const gradeData = payload.kanjiCoverage?.byGrade?.[kanjiGrade] || payload.kanjiCoverage?.byGrade?.[1];
  if (!gradeData) return;
  gridEl.innerHTML = renderKanjiTileGridInner(gradeData, {
    filter: kanjiFilter,
    searchQuery: kanjiSearchQuery,
    selectedChar: selectedKanjiChar,
  });
  const clearBtn = rootEl.querySelector('[data-testid="pk-search-clear"]');
  if (clearBtn) clearBtn.hidden = !kanjiSearchQuery;
  gridEl.querySelectorAll('[data-action="pk-inspect-char"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ch = btn.dataset.char || null;
      const sec = btn.dataset.section || 'all';
      if (selectedKanjiChar === ch && selectedKanjiSection === sec) {
        closeKanjiInspectorWithFocus();
      } else {
        selectedKanjiChar = ch;
        selectedKanjiSection = sec;
        lastInspectedKanjiTrigger = { char: ch, section: sec };
        render();
      }
    });
  });
}

function switchTab(nextTab, { focusTab = false } = {}) {
  if (copiedResetTimer) {
    clearTimeout(copiedResetTimer);
    copiedResetTimer = null;
  }
  copiedActionKey = '';
  activeTab = nextTab || 'settings';
  selectedKanjiChar = null;
  selectedKanjiSection = null;
  clearFeedback();
  render({
    preserveScroll: false,
    restoreFocusSelector: focusTab ? `[data-testid="pp-tab-${escapeCssAttr(activeTab)}"]` : null,
  });
}

function wireEvents() {
  wireFeedbackDockEvents();

  const tabBtns = Array.from(rootEl.querySelectorAll('.pp-nav-tabs [data-action="switch-pp-tab"]'));
  tabBtns.forEach((btn, idx) => {
    btn.addEventListener('keydown', (e) => {
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % tabBtns.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + tabBtns.length) % tabBtns.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabBtns.length - 1;
      if (nextIdx < 0) return;
      e.preventDefault();
      const nextTab = tabBtns[nextIdx]?.dataset?.tab;
      if (nextTab) switchTab(nextTab, { focusTab: true });
    });
  });

  rootEl.querySelectorAll('[data-action="switch-pp-tab"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab || 'settings');
    });
  });

  rootEl.querySelector('[data-action="pp-refresh-sync"]')?.addEventListener('click', async () => {
    if (isRefreshingSync) return;
    isRefreshingSync = true;
    render();
    try {
      const [syncRes] = await Promise.all([pullSharedLearnerSync(), fetchUiPreferences()]);
      isRefreshingSync = false;
      if (syncRes?.ok) {
        setToast('お子さまの最新学習データを読み込みました。');
      } else {
        clearFeedback();
        errorMessage = '最新データの取得に失敗しました。通信状況をご確認ください。';
      }
    } catch {
      isRefreshingSync = false;
      clearFeedback();
      errorMessage = '最新データの取得に失敗しました。通信状況をご確認ください。';
    }
    render();
  });

  rootEl.querySelectorAll('[data-action="jump-kanji-grade"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      kanjiGrade = Number(btn.dataset.grade) || 1;
      kanjiFilter = 'all';
      kanjiSearchQuery = '';
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      activeTab = 'kanji';
      render({ preserveScroll: false });
    });
  });

  rootEl.querySelectorAll('[data-action="jump-kanji-char"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      kanjiGrade = Number(btn.dataset.grade) || 1;
      kanjiFilter = 'weak';
      kanjiSearchQuery = '';
      selectedKanjiChar = btn.dataset.char || null;
      selectedKanjiSection = 'weak';
      lastInspectedKanjiTrigger = { char: selectedKanjiChar, section: 'weak' };
      activeTab = 'kanji';
      render({ preserveScroll: false });
    });
  });

  rootEl.querySelectorAll('[data-action="pk-select-grade"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      kanjiGrade = Number(btn.dataset.grade) || 1;
      kanjiSearchQuery = '';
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

  const searchInputEl = rootEl.querySelector('[data-action="pk-search-input"]');
  if (searchInputEl) {
    let imeComposing = false;
    searchInputEl.addEventListener('compositionstart', () => {
      imeComposing = true;
    });
    searchInputEl.addEventListener('compositionend', (e) => {
      imeComposing = false;
      kanjiSearchQuery = e.currentTarget.value;
      updateKanjiGridInPlace();
    });
    searchInputEl.addEventListener('input', (e) => {
      kanjiSearchQuery = e.currentTarget.value;
      if (imeComposing || e.isComposing) return;
      updateKanjiGridInPlace();
    });
  }

  rootEl.querySelector('[data-action="pk-search-clear"]')?.addEventListener('click', () => {
    kanjiSearchQuery = '';
    const inp = rootEl.querySelector('[data-testid="pk-search-input"]');
    if (inp) {
      inp.value = '';
      inp.focus({ preventScroll: true });
    }
    updateKanjiGridInPlace();
  });

  rootEl.querySelectorAll('[data-action="pk-inspect-char"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const ch = btn.dataset.char || null;
      const sec = btn.dataset.section || 'all';
      if (selectedKanjiChar === ch && selectedKanjiSection === sec) {
        closeKanjiInspectorWithFocus();
      } else {
        selectedKanjiChar = ch;
        selectedKanjiSection = sec;
        lastInspectedKanjiTrigger = { char: ch, section: sec };
        render();
      }
    });
  });

  rootEl.querySelectorAll('[data-action="pk-close-inspector"]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.currentTarget.classList.contains('pk-modal-backdrop') && e.target !== e.currentTarget) {
        return;
      }
      e.stopPropagation();
      closeKanjiInspectorWithFocus();
    });
  });

  rootEl.querySelectorAll('[data-action="pp-redeem-reward"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dispatchParentCommand('redeem_reward', { rewardId: btn.dataset.rewardId }, 'ごほうびと交換しました！');
    });
  });

  rootEl.querySelectorAll('[data-action="pp-delete-reward"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rewardId = btn.dataset.rewardId;
      const catalog = stateStore.getState()?.rewards?.catalog || [];
      const target = catalog.find((item) => item.id === rewardId) || null;
      const undoReward = target
        ? { icon: target.icon || '🎁', titleJa: target.titleJa, titleEn: target.titleEn || '', cost: target.cost }
        : null;
      const msg = target ? `「${target.titleJa}」を削除しました。` : 'ごほうびを削除しました。';
      dispatchParentCommand('remove_parent_reward', { rewardId }, msg, { undoReward });
    });
  });

  rootEl.querySelector('[data-action="pp-add-reward"]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const icon = form.elements.icon?.value || '🎁';
    const titleJa = form.elements.titleJa?.value?.trim() || '';
    const cost = Number(form.elements.cost?.value);
    if (!titleJa || !Number.isFinite(cost) || cost <= 0) {
      clearFeedback();
      errorMessage = 'ごほうびの名前と1以上のコイン枚数を入力してください。';
      render();
      return;
    }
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

  rootEl.querySelector('[data-action="pp-cal-today"]')?.addEventListener('click', () => {
    const [curYear, curMonth] = toLocalDateKey().split('-').map(Number);
    calendarYear = curYear;
    calendarMonth = curMonth;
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
      kanjiSearchQuery = '';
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
          ? uiPrefs.corgiName || 'こむぎ'
          : mode === 'cat'
            ? uiPrefs.catName || 'もこ'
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

  rootEl.querySelectorAll('[data-action="pp-preview-event"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const eventId = btn.dataset.eventId || '';
      if (getSeasonalEventById(eventId)) {
        previewSeasonalEventId = eventId;
        render({ preserveScroll: true });
      }
    });
  });

  rootEl.querySelector('[data-action="pp-toggle-event-catalog"]')?.addEventListener('click', () => {
    showAnnualEventCatalog = !showAnnualEventCatalog;
    render({ preserveScroll: true });
  });

  rootEl.querySelectorAll('[data-action="pp-set-event-mode"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = sanitizeEventMode(btn.dataset.eventMode, DEFAULT_EVENT_MODE);
      const ev = mode !== 'auto' && mode !== 'off' ? getSeasonalEventById(mode) : null;
      if (ev) previewSeasonalEventId = ev.id;
      const msg =
        mode === 'auto'
          ? 'イベントモードを「自動（時期に合わせる）」に設定しました。'
          : mode === 'off'
            ? 'イベントモードをオフ（通常デザイン）にしました。'
            : `ホーム画面を「${ev?.labelJa || mode}」モードに切り替えました！`;
      void saveEventModePreference(mode, msg);
    });
  });

  rootEl.querySelectorAll('.pp-url-readonly').forEach((inp) => {
    inp.addEventListener('click', () => {
      try {
        inp.select();
      } catch {
        // ignore
      }
    });
  });

  rootEl.querySelector('[data-action="pp-open-community-feedback"]')?.addEventListener('click', () => {
    void communityFeedbackModal.open();
  });

  rootEl.querySelector('[data-action="pp-copy-kid-url"]')?.addEventListener('click', () => {
    void copyTextWithToast(getKidAppFullUrl(), 'こども用iPadのURL', 'kid-url');
  });

  rootEl.querySelector('[data-action="pp-copy-parent-url"]')?.addEventListener('click', () => {
    void copyTextWithToast(getParentAppFullUrl(), '保護者専用ポータルのURL', 'parent-url');
  });

  rootEl.querySelector('[data-action="pp-copy-family-id"]')?.addEventListener('click', () => {
    if (FAMILY_ID) void copyTextWithToast(FAMILY_ID, '家族コード', 'family-id');
  });

  rootEl.querySelector('[data-action="pp-copy-scanned-kid-url"]')?.addEventListener('click', () => {
    if (scannedDeviceTarget?.kidUrl) {
      void copyTextWithToast(scannedDeviceTarget.kidUrl, '読み取ったこども用URL', 'scanned-kid-url');
    }
  });

  rootEl.querySelector('[data-testid="pp-scan-url-input"]')?.addEventListener('input', (e) => {
    deviceScanInputDraft = e.currentTarget.value;
  });

  rootEl.querySelector('[data-action="pp-clear-scan"]')?.addEventListener('click', () => {
    deviceScanInputDraft = '';
    scannedDeviceTarget = null;
    clearFeedback();
    render();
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
    getParentKey: () => activeParentKey,
    getLocalState: () => stateStore.getState(),
    hasLocalSavedState: () => stateStore.hasSavedState(),
    onRemoteState: (remoteState) => {
      stateStore.setState(remoteState);
    },
    onConflictState: (remoteState) => {
      stateStore.setState(remoteState);
      clearFeedback();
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
        closeKanjiInspectorWithFocus();
      }
    });
    const refreshPortalFromServer = () => {
      if (FAMILY_ID && !parentAuthorized) return;
      const nowDateKey = toLocalDateKey();
      const dayRolledOver = nowDateKey !== lastRenderedDateKey;
      if (dayRolledOver) {
        const [y, m] = nowDateKey.split('-').map(Number);
        calendarYear = y;
        calendarMonth = m;
        if (stateStore) {
          stateStore.setState(stateStore.getState());
        }
      }
      void Promise.all([pullSharedLearnerSync(), fetchUiPreferences()]).then(([syncRes, prefsChanged]) => {
        if (syncRes?.changed || prefsChanged || dayRolledOver) {
          render();
        }
      });
    };
    window.addEventListener('focus', refreshPortalFromServer);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        refreshPortalFromServer();
      }
    });
    window.addEventListener('pageshow', (e) => {
      if (e?.persisted) {
        refreshPortalFromServer();
      }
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
    let pendingSessionKey = null;
    try {
      const pendingStorageKey = `jyouyou_kanji_learner.pendingParentKey.v1:${FAMILY_ID}`;
      pendingSessionKey = window.sessionStorage?.getItem(pendingStorageKey) || null;
      if (pendingSessionKey) window.sessionStorage?.removeItem(pendingStorageKey);
    } catch {
      pendingSessionKey = null;
    }
    const urlKey = FAMILY_ROUTE.parentKey || pendingSessionKey || null;
    if (FAMILY_ROUTE.parentKey) {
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
