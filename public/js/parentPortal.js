/**
 * Single-responsibility client entrypoint: Dedicated Parent Portal (`/parent`).
 *
 * Completely separates adult controls (Progress Overview, MEXT Kanji Mastery & On/Kun Weak-Kanji
 * Map, Reward Redemption, Streak Calendar, and Grade/Mascot/Mixing/Hand/Pencil Settings) from
 * the child's learning page (`/`). Syncs live via `localStorage` + `/api/learner-sync`.
 */

import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { getDefaultLearningTrackForUiLang } from '../../src/domain/learningTracks.js';
import {
  buildFamilyApiBase,
  buildFamilyUrls,
  parseFamilyInput,
  parseFamilyRoute,
} from '../../src/domain/familySpace.js';
import { renderQrCodeSvg } from '../../src/domain/qrCode.js';
import { parseReviewTargetFromSearch } from '../../src/domain/communityFeedback.js';
import { formatVersionFooterText } from '../../src/data/buildVersion.js';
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
import { renderParentDailyRosterView } from './parentRosterView.js';
import { createQrScannerController } from './qrScanner.js';
import { createCommunityFeedbackModal } from './communityFeedbackModal.js';
import { createTelemetryClient, detectDeviceClass } from './telemetryClient.js';
import {
  getSeasonalCompanionGreeting,
  renderSeasonalBannerIconSvg,
  renderSeasonalHeroCorner,
  renderSeasonalTopBanner,
} from './seasonalDecor.js';
import {
  detectInitialUiLang,
  EN_WEEKDAYS,
  formatGradeLabel,
  formatGradeShort,
  formatMascotName,
  formatMonthHeading,
  formatRewardTitle,
  formatSeasonalRange,
  getSeasonalEventLabels,
  JA_WEEKDAYS,
  renderLanguageSwitcher,
  saveUiLang,
  subscribeUiLangCrossTab,
} from './i18n.js';

const rootEl = document.getElementById('parent-portal-root');
const REWARD_ICON_OPTIONS = Object.freeze(['📺', '🎮', '🍨', '📚', '🎁', '⭐', '🎨', '🚲', '🍕', '🎬', '🎟️']);

const FAMILY_ROUTE = parseFamilyRoute(window.location.pathname, window.location.search);
const FAMILY_ID = FAMILY_ROUTE.familyId;
const FAMILY_API_BASE = buildFamilyApiBase(FAMILY_ID);
const UI_PREFS_STORAGE_KEY = FAMILY_ID
  ? `jyouyou_kanji_learner.uiPrefs.v1:${FAMILY_ID}`
  : 'jyouyou_kanji_learner.uiPrefs.v1';
const PARENT_KEY_STORAGE_KEY = FAMILY_ID ? `jyouyou_kanji_learner.parentKey.v1:${FAMILY_ID}` : null;
const LAST_FAMILY_STORAGE_KEY = 'jyouyou_kanji_learner.lastFamily.v1';

let uiLang = detectInitialUiLang({ search: window.location?.search || '' });
const isEn = () => uiLang === 'en';

function applyDocumentTitle() {
  if (typeof document === 'undefined') return;
  document.title = isEn()
    ? 'Parent Portal — Kazoku × KanjiStep'
    : '保護者専用ポータル — かぞく×かんじステップ';
}

const INITIAL_REVIEW_TARGET = parseReviewTargetFromSearch(window.location?.search || '');
const HAS_DEEP_LINK_GRADE = Boolean(INITIAL_REVIEW_TARGET.grade);

const qrScanner = createQrScannerController();
const communityFeedbackModal = createCommunityFeedbackModal({
  getSubmitEndpoint: () => `${FAMILY_API_BASE}/community-feedback`,
  getParentKey: () => activeParentKey || '',
  getLang: () => uiLang,
  getContext: () => ({
    sourcePage: 'parent',
    tab: activeTab,
    grade: activeTab === 'kanji' ? kanjiGrade : stateStore?.getState()?.grade || null,
    kanji: activeTab === 'kanji' && selectedKanjiChar ? selectedKanjiChar : '',
  }),
  onSubmitted: () => {
    setToast(isEn() ? 'Feedback sent! Thank you.' : 'ご意見を送信しました！ありがとうございます。');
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
    return `<div style="padding:14px;font-size:12px;color:#991B1B;text-align:center;">${
      isEn()
        ? 'The URL is too long to encode as a QR code. Please copy the URL below.'
        : 'URLが長すぎるためQRコードを生成できませんでした。下のURLをコピーしてご利用ください。'
    }</div>`;
  }
}

let stateStore = null;
let uiPrefs = sanitizeUiPreferences(null);
let syncClient = null;
let activeTab = INITIAL_REVIEW_TARGET.tab || (INITIAL_REVIEW_TARGET.kanji ? 'kanji' : 'settings'); // 'settings' | 'progress' | 'roster' | 'kanji' | 'rewards' | 'calendar' | 'devices'
let rosterSelectedRound = 'active'; // 'active' | 'all' | 1..4
let rosterFilter = 'all'; // 'all' | 'reading' | 'writing' | 'attention'
let kanjiGrade = INITIAL_REVIEW_TARGET.grade || 1;
let kanjiViewTrack = null; // null = follow active payload.preferences.learningTrack ('mext-elem' | 'jlpt' | 'mext-sec')
let kanjiViewLevel = 'N5';
let kanjiViewSecLevel = 'JH1';
let kanjiFilter = 'all';
let kanjiSearchQuery = '';
let selectedKanjiChar = INITIAL_REVIEW_TARGET.kanji || null;
let selectedKanjiSection = INITIAL_REVIEW_TARGET.kanji ? 'all' : null;
let lastInspectedKanjiTrigger = null; // { char, section }
let statusMessage = '';
let errorMessage = '';
let toastAutoHideTimer = null;
let lastDeletedReward = null; // { icon, titleJa, cost }
let isRefreshingSync = false;
let copiedActionKey = '';
let copiedResetTimer = null;
let syncUpdatedAtIso = '';

function getSyncStatusDisplay() {
  const en = isEn();
  if (syncUpdatedAtIso) {
    const ts = formatIsoShort(syncUpdatedAtIso) || (en ? 'Latest' : '最新');
    return `${FAMILY_ID ? (en ? 'Cloud Synced' : 'クラウド同期済み') : en ? 'Synced' : '同期済み'} (${ts})`;
  }
  return FAMILY_ID ? (en ? 'Cloud Sync OK' : 'クラウド同期OK') : en ? 'Sync OK' : '同期OK';
}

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
let analyticsSaveSeq = 0;

const telemetry = createTelemetryClient({
  enabled: true,
});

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
        next.eventMode !== uiPrefs.eventMode ||
        next.analyticsEnabled !== uiPrefs.analyticsEnabled;
      uiPrefs = next;
      telemetry.setEnabled(uiPrefs.analyticsEnabled !== false);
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
          ? isEn()
            ? 'Parent authentication expired. Please reopen from your Parent Portal URL.'
            : '保護者認証の有効期限が切れました。保護者URLから開き直してください。'
          : data?.error || (isEn() ? 'Failed to save Event Mode.' : 'イベントモードの保存に失敗しました。');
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
    errorMessage = isEn()
      ? 'Network error — could not save Event Mode.'
      : '通信エラーのためイベントモードを保存できませんでした。';
    render();
    return false;
  }
}

async function saveAnalyticsEnabledPreference(nextEnabled) {
  const safeVal = Boolean(nextEnabled);
  const reqSeq = ++analyticsSaveSeq;
  clearFeedback();
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (FAMILY_ID && activeParentKey) {
      headers['X-Parent-Key'] = activeParentKey;
    }
    const res = await fetch(`${FAMILY_API_BASE}/ui-preferences`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ analyticsEnabled: safeVal }),
    });
    const data = await res.json().catch(() => null);
    if (reqSeq !== analyticsSaveSeq) return false;
    if (!res.ok || !data?.preferences) {
      errorMessage = data?.error || (isEn() ? 'Failed to save privacy preference.' : 'プライバシー設定の保存に失敗しました。');
      render();
      return false;
    }
    uiPrefs = sanitizeUiPreferences(data.preferences);
    telemetry.setEnabled(uiPrefs.analyticsEnabled !== false);
    try {
      window.localStorage?.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(uiPrefs));
    } catch {
      // ignore
    }
    setToast(
      safeVal
        ? isEn()
          ? 'Anonymous aggregate analytics enabled.'
          : '匿名・事前集計のみの利用状況共有をオンにしました。'
        : isEn()
          ? 'Anonymous analytics disabled for your family.'
          : '匿名利用状況の送信を完全にオフにしました。'
    );
    render();
    return true;
  } catch {
    if (reqSeq !== analyticsSaveSeq) return false;
    errorMessage = isEn()
      ? 'Network error — could not save privacy preference.'
      : '通信エラーのためプライバシー設定を保存できませんでした。';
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
  const en = isEn();
  const parts = [];
  if (statusMessage) {
    parts.push(`
      <div class="pp-toast" role="status" aria-live="polite" data-testid="pp-toast">
        <span>${escapeHtml(statusMessage)}</span>
        <div class="pp-toast-actions">
          ${lastDeletedReward ? `<button type="button" class="pp-toast-undo" data-action="pp-undo-delete-reward" data-testid="pp-undo-delete-reward">${en ? 'Undo' : '元に戻す'}</button>` : ''}
          <button type="button" class="pp-toast-close" data-action="pp-dismiss-feedback" aria-label="${en ? 'Dismiss notification' : '通知を閉じる'}">✕</button>
        </div>
      </div>`);
  }
  if (errorMessage) {
    parts.push(`
      <div class="pp-error" role="alert" data-testid="pp-error">
        <span>${renderAppIcon('warning', { size: 18 })} ${escapeHtml(errorMessage)}</span>
        <div class="pp-toast-actions">
          <button type="button" class="pp-toast-close" data-action="pp-dismiss-feedback" aria-label="${en ? 'Dismiss error' : 'エラーを閉じる'}">✕</button>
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
  const en = isEn();
  const labels = {
    'kid-url': { sel: '[data-action="pp-copy-kid-url"]', idle: en ? 'Copy URL' : 'URLをコピー' },
    'parent-url': { sel: '[data-action="pp-copy-parent-url"]', idle: en ? 'Copy Parent URL' : '保護者URLをコピー' },
    'family-id': {
      sel: '[data-action="pp-copy-family-id"]',
      idle: en ? `Copy Family Code (${FAMILY_ID || ''})` : `家族コード (${FAMILY_ID || ''}) をコピー`,
    },
    'scanned-kid-url': { sel: '[data-action="pp-copy-scanned-kid-url"]', idle: en ? 'Copy This URL' : 'このURLをコピー' },
  };
  for (const [key, cfg] of Object.entries(labels)) {
    const btn = rootEl.querySelector(cfg.sel);
    if (btn) btn.textContent = copiedActionKey === key ? (en ? '✓ Copied' : '✓ コピー済み') : cfg.idle;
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
    setToast(isEn() ? `Copied ${label}!` : `${label}をコピーしました！`);
  } catch {
    clearFeedback();
    errorMessage = isEn()
      ? `Failed to copy ${label}. Please tap the URL box and copy manually.`
      : `${label}のコピーに失敗しました。URL欄をタップしてコピーしてください。`;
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
  const en = isEn();
  clearFeedback();
  if (!trimmed) {
    errorMessage = en
      ? 'Please scan a QR code or enter a kid URL / 16-character family code.'
      : 'QRコードを読み取るか、こども用URLまたは家族コードを入力してください。';
    render();
    return;
  }

  const parsed = parseFamilyInput(trimmed);
  if (parsed.valid && parsed.familyId) {
    try {
      const res = await fetch(`/api/f/${parsed.familyId}/info`, { cache: 'no-store' });
      if (!res.ok) {
        errorMessage = en
          ? 'That family space was not found. Please check the QR code or URL.'
          : '読み取った家族スペースは見つかりませんでした。QRコードやURLをご確認ください。';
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
      setToast(
        en
          ? `Loaded family space (${info?.familyName || parsed.familyId})!`
          : `家族スペース（${info?.familyName || parsed.familyId}）を読み取りました！`
      );
      render();
      return;
    } catch {
      errorMessage = en
        ? 'Could not verify family info. Please check your internet connection.'
        : '家族情報の確認に失敗しました。通信状況をご確認ください。';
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
        errorMessage = en
          ? 'URL is too long for a QR code (must be <= 213 bytes).'
          : 'URLが長すぎるためQRコードに変換できません（213バイト以内にしてください）。';
        scannedDeviceTarget = null;
        render();
        return;
      }
      scannedDeviceTarget = {
        familyId: null,
        familyName: null,
        isLocalUrl: true,
        kidUrl: normalizedUrl,
        kidPath: `${asUrl.pathname}${asUrl.search}`,
        parentPath: null,
        hasParentKey: false,
        role: 'kid',
      };
      setToast(en ? 'Loaded Kid URL!' : 'こども用URLを読み取りました！');
      render();
      return;
    }
  } catch {
    // not a valid URL
  }

  errorMessage = en
    ? 'That is not a valid family URL, QR code, or 16-character family code.'
    : '有効な家族URL・QRコードまたは16文字の家族コードではありません。';
  scannedDeviceTarget = null;
  render();
}

async function handleUnlockWithInput(rawInput) {
  errorMessage = '';
  const en = isEn();
  const trimmed = String(rawInput ?? '').trim();
  if (!trimmed) {
    errorMessage = en
      ? 'Please enter your Parent Portal URL or scan its QR code.'
      : '保護者用URLまたはQRコードを読み取ってください。';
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
    errorMessage = en
      ? 'Missing parent key (?k=...). Please use the Parent Portal QR code or full URL.'
      : '保護者用のカギ（?k=...）が含まれていません。保護者専用ポータルのQRまたはURLを使ってください。';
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
      errorMessage = en
        ? 'Parent key did not match. Please double-check your Parent Portal URL.'
        : '保護者用のカギが一致しませんでした。正しい保護者専用URLをご確認ください。';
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
    setToast(en ? 'Parent Portal unlocked.' : '保護者専用ポータルのロックを解除しました。');
    await initAuthorizedPortal();
  } catch {
    errorMessage = en
      ? 'Could not verify parent key. Please check your connection.'
      : '認証の確認に失敗しました。通信状況をご確認ください。';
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
    errorMessage = err?.message || (isEn() ? 'Action failed.' : '操作に失敗しました。');
    render();
    return false;
  }
}

function renderProgressTab(payload) {
  const en = isEn();
  const daily = payload.dailySessions || { sessionsCompletedToday: 0, limit: 4 };
  const streak = payload.streakCalendar?.stats || { currentStreak: 0, longestStreak: 0, totalStudiedDays: 0 };
  const rewards = payload.rewards || { coins: 0, lifetimeCoins: 0, spentCoins: 0 };
  const activeTrack = payload.preferences?.learningTrack || 'mext-elem';
  const activeTrackLevel = payload.preferences?.trackLevel || String(payload.preferences?.grade || 1);
  const isJlpt = activeTrack === 'jlpt' && Boolean(payload.trackKanjiCoverage?.jlpt);
  const isSecondary = activeTrack === 'mext-sec' && Boolean(payload.trackKanjiCoverage?.['mext-sec']);
  const cov = isSecondary
    ? payload.trackKanjiCoverage['mext-sec']
    : isJlpt
      ? payload.trackKanjiCoverage.jlpt
      : payload.kanjiCoverage;
  const activeGrade = payload.preferences?.grade || 1;
  const coinIcon = renderCoinIconMarkup(uiPrefs.coinIconStyle || DEFAULT_COIN_ICON_STYLE, { size: 22 });
  const bankAll = payload.learningBank?.allGrades || { activeCount: 0, readingCount: 0, writingCount: 0, graduatedCount: 0 };

  const activeGradeCov = isSecondary
    ? cov?.byLevel?.[activeTrackLevel] || cov?.byLevel?.JH1
    : isJlpt
      ? cov?.byLevel?.[activeTrackLevel] || cov?.byLevel?.N5
      : cov?.byGrade?.[activeGrade];
  const activeScopeLabel = isSecondary
    ? en
      ? payload.activeTrack?.levelLabelEn || activeTrackLevel
      : payload.activeTrack?.levelShortJa || activeTrackLevel
    : isJlpt
      ? `JLPT ${activeTrackLevel}`
      : en
        ? formatGradeLabel(activeGrade, 'en')
        : `小${activeGrade}`;
  const topWeak = activeGradeCov?.weakKanji?.slice(0, 8) || [];

  return `
    <div class="pp-card" data-testid="pp-progress-overview">
      <h2>${renderAppIcon('chart', { size: 22 })} ${en ? "Child's Learning Progress Summary" : 'お子さまの学習進捗サマリー'}</h2>
      <div class="pp-kpi-grid">
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? "Today's Sessions" : 'きょうの学習回数'}</div>
          <div class="pp-kpi-val">${daily.sessionsCompletedToday} / ${daily.limit} ${en ? '' : '<small style="font-size:13px;font-weight:700;">回</small>'}</div>
          <div class="pp-kpi-sub">${
            daily.dailyLimitReached
              ? en
                ? "Daily goal complete!"
                : '本日の上限まで完了！'
              : en
                ? `${daily.remainingSessionsToday} left today`
                : `あと ${daily.remainingSessionsToday} 回練習できます`
          }</div>
          <button type="button" class="mini-btn" style="margin-top:6px;" data-action="switch-pp-tab" data-tab="roster" data-testid="pp-progress-open-roster-btn">${en ? "View Today's Roster →" : 'きょうの問題を見る →'}</button>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? 'Study Streak' : '連続学習日数'}</div>
          <div class="pp-kpi-val">${renderAppIcon('flame', { size: 22 })} ${streak.currentStreak}${en ? 'd' : '日'}</div>
          <div class="pp-kpi-sub">${
            en
              ? `Best ${streak.longestStreak}d · Total ${streak.totalStudiedDays}d`
              : `最長 ${streak.longestStreak}日・合計 ${streak.totalStudiedDays}日`
          }</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? 'Reward Coins' : '保有コイン'}</div>
          <div class="pp-kpi-val">${coinIcon} ${rewards.coins}</div>
          <div class="pp-kpi-sub">${
            en
              ? `Earned ${rewards.lifetimeCoins} · Redeemed ${rewards.spentCoins}`
              : `累計 ${rewards.lifetimeCoins}・交換済 ${rewards.spentCoins}`
          }</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? 'Needs Review' : '要復習（にがて）'}</div>
          <div class="pp-kpi-val" style="color:${cov.totals.weakCount > 0 ? '#B91C1C' : '#15803D'};">${cov.totals.weakCount}${en ? '' : '字'}</div>
          <div class="pp-kpi-sub">${
            en
              ? `Practice Bank: ${bankAll.activeCount} (R ${bankAll.readingCount} · W ${bankAll.writingCount})`
              : `れんしゅうリスト ${bankAll.activeCount}問（読${bankAll.readingCount}・書${bankAll.writingCount}）`
          }</div>
        </div>
      </div>

      <h3 style="margin:14px 0 8px;font-size:14.5px;color:#0F172A;">${renderAppIcon('grad-cap', { size: 19 })} ${
        isSecondary
          ? en
            ? 'Middle & High School Jōyō Kanji Progress (+1,110 Kanji)'
            : '中学・高校 常用漢字の進捗（全1,110字／計2,136字）'
          : isJlpt
            ? en
              ? 'JLPT Kanji Track Progress by Level (1,026 Core Kanji)'
              : 'JLPT レベル別の漢字 進捗（全1,026字）'
            : en
              ? 'MEXT Elementary Kanji Progress by Grade (1,026 Kanji)'
              : '学年別の必修漢字 進捗（文科省 全1,026字）'
      }</h3>
      <div class="pp-grade-progress-list">
        ${
          isJlpt || isSecondary
            ? (cov.levels || [])
                .map((lv) => {
                  const gd = cov.byLevel[lv];
                  const pct = gd.mextTotal > 0 ? Math.round((gd.studiedCount / gd.mextTotal) * 100) : 0;
                  const inProg = gd.inProgressCount ?? (gd.inProgressKanji || []).length;
                  const isActiveLv = lv === activeTrackLevel;
                  return `
                    <div class="pp-grade-prog-card ${isActiveLv ? 'is-active' : ''}">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                        <strong>${escapeHtml(en ? gd.labelEn : gd.labelJa)} ${
                          isActiveLv
                            ? `<span style="font-size:11px;color:#1D4ED8;">${en ? '(Active)' : '（学習中）'}</span>`
                            : ''
                        }</strong>
                        <span style="font-size:12px;font-weight:700;color:#475569;">${
                          en
                            ? `Studied ${gd.studiedCount} / ${gd.mextTotal} (${pct}%)`
                            : `出題 ${gd.studiedCount} / ${gd.mextTotal}字 (${pct}%)`
                        }</span>
                      </div>
                      <div class="pp-prog-bar"><div class="pp-prog-fill" style="width:${pct}%"></div></div>
                      <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#475569;">
                        <span>${
                          en
                            ? `Mastered ${gd.masteredCount} · In Progress ${inProg} · Weak <strong style="color:${gd.weakCount > 0 ? '#B91C1C' : '#15803D'};">${gd.weakCount}</strong>`
                            : `できた ${gd.masteredCount}字・途中 ${inProg}字・にがて <strong style="color:${gd.weakCount > 0 ? '#B91C1C' : '#15803D'};">${gd.weakCount}字</strong>`
                        }</span>
                        <button type="button" class="mini-btn" data-action="jump-kanji-level" data-track-id="${isSecondary ? 'mext-sec' : 'jlpt'}" data-level="${escapeHtml(lv)}">${en ? 'View Kanji →' : '漢字一覧を見る →'}</button>
                      </div>
                    </div>`;
                })
                .join('')
            : [1, 2, 3, 4, 5, 6]
                .map((g) => {
                  const gd = cov.byGrade[g];
                  const pct = gd.mextTotal > 0 ? Math.round((gd.studiedCount / gd.mextTotal) * 100) : 0;
                  const inProg = gd.inProgressCount ?? (gd.inProgressKanji || []).length;
                  return `
                    <div class="pp-grade-prog-card ${g === activeGrade ? 'is-active' : ''}">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                        <strong>${escapeHtml(formatGradeLabel(g, uiLang))} ${
                          g === activeGrade
                            ? `<span style="font-size:11px;color:#1D4ED8;">${en ? '(Active)' : '（学習中）'}</span>`
                            : ''
                        }</strong>
                        <span style="font-size:12px;font-weight:700;color:#475569;">${
                          en
                            ? `Studied ${gd.studiedCount} / ${gd.mextTotal} (${pct}%)`
                            : `出題 ${gd.studiedCount} / ${gd.mextTotal}字 (${pct}%)`
                        }</span>
                      </div>
                      <div class="pp-prog-bar"><div class="pp-prog-fill" style="width:${pct}%"></div></div>
                      <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#475569;">
                        <span>${
                          en
                            ? `Mastered ${gd.masteredCount} · In Progress ${inProg} · Weak <strong style="color:${gd.weakCount > 0 ? '#B91C1C' : '#15803D'};">${gd.weakCount}</strong>`
                            : `できた ${gd.masteredCount}字・途中 ${inProg}字・にがて <strong style="color:${gd.weakCount > 0 ? '#B91C1C' : '#15803D'};">${gd.weakCount}字</strong>`
                        }</span>
                        <button type="button" class="mini-btn" data-action="jump-kanji-grade" data-grade="${g}">${en ? 'View Kanji →' : '漢字一覧を見る →'}</button>
                      </div>
                    </div>`;
                })
                .join('')
        }
      </div>
    </div>

    <div class="pp-card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
        <h2 style="margin:0;">${renderAppIcon('warning', { size: 22 })} ${
          en
            ? `Needs Review Spotlight (${escapeHtml(activeScopeLabel)})`
            : `いまのコース（${escapeHtml(activeScopeLabel)}）のにがて漢字ピックアップ`
        }</h2>
        <button type="button" class="btn btn-primary" data-action="switch-pp-tab" data-tab="kanji">${en ? 'Open Full Kanji List →' : '詳しい漢字リストを開く →'}</button>
      </div>
      ${
        topWeak.length === 0
          ? `<p style="margin:0;color:#166534;font-weight:700;">${renderAppIcon('sparkle', { size: 18 })} ${
              en
                ? `No tricky kanji in ${escapeHtml(activeScopeLabel)}!`
                : `${escapeHtml(activeScopeLabel)}のにがて漢字はありません！`
            }</p>`
          : `<div style="display:flex;flex-wrap:wrap;gap:8px;">
               ${topWeak
                 .map(
                   (k) => `
                 <button type="button" class="pk-weak-card" style="width:auto;min-width:140px;" data-action="jump-kanji-char" data-track-id="${isSecondary ? 'mext-sec' : isJlpt ? 'jlpt' : 'mext-elem'}" data-grade="${activeGrade}" data-level="${escapeHtml(activeTrackLevel)}" data-char="${escapeHtml(k.char)}">
                   <span class="pk-weak-char">${escapeHtml(k.char)}</span>
                   <div class="pk-weak-meta">
                     <strong>${escapeHtml(k.vocab || k.char)}</strong>
                     <small>${escapeHtml(k.readingJa || '')}${en && k.meaningEn ? ` · ${escapeHtml(k.meaningEn)}` : ''}</small>
                   </div>
                 </button>`
                 )
                 .join('')}
             </div>`
      }
    </div>`;
}

function renderRewardsTab(payload) {
  const en = isEn();
  const rewards = payload.rewards;
  const coins = rewards.coins || 0;
  const coinIcon = renderCoinIconMarkup(uiPrefs.coinIconStyle || DEFAULT_COIN_ICON_STYLE, { size: 18 });

  const wardrobe = payload.wardrobe || {};
  const wardrobeTickets = Number.isInteger(wardrobe.tickets) ? wardrobe.tickets : 0;
  const ticketCost = wardrobe.defaultTicketCost || 1500;
  const hasTicketInCatalog = Array.isArray(rewards.catalog)
    ? rewards.catalog.some((r) => r.kind === 'wardrobe_ticket' || r.id === 'wardrobe-ticket')
    : false;
  const canAffordStandaloneTicket = coins >= ticketCost;

  return `
    <div class="pp-card" data-testid="pp-rewards-panel">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:14px;">
        <div>
          <h2 style="margin:0;">${renderAppIcon('gift', { size: 22 })} ${en ? 'Reward Exchange & Shop' : 'ごほうび交換・ショップ管理'}</h2>
          <p style="margin:2px 0 0;font-size:12.5px;color:#475569;">${
            en
              ? 'Approve rewards directly here — your child’s screen will play a coin celebration animation automatically.'
              : '保護者専用ポータルのため、確認なしでそのまま承認・編集できます。'
          }</p>
        </div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div style="font-size:14px;font-weight:800;display:flex;align-items:center;gap:5px;background:#EFF6FF;border:1.5px solid #93C5FD;border-radius:12px;padding:8px 12px;color:#1E3A8A;" data-testid="pp-wardrobe-ticket-count">
            ${renderAppIcon('ticket', { size: 18 })} <span>${en ? `Mascot Dress-Up Tickets: ${wardrobeTickets}` : `マスコットきせかえチケット：${wardrobeTickets}まい`}</span>
          </div>
          <div style="font-size:20px;font-weight:900;display:flex;align-items:center;gap:6px;background:#FEF9C3;border:1.5px solid #F59E0B;border-radius:12px;padding:8px 14px;">
            ${coinIcon} <span>${coins} ${en ? 'Coins' : 'コイン'}</span>
          </div>
        </div>
      </div>

      ${
        !hasTicketInCatalog
          ? `<div class="reward-card ${canAffordStandaloneTicket ? 'affordable' : ''}" data-testid="pp-standalone-ticket-card" style="margin-bottom:12px;background:#FFFBEB;border-color:#F59E0B;">
               <div class="reward-card-left">
                 <span class="reward-icon" aria-hidden="true">${renderAppIcon('ticket', { size: 32 })}</span>
                 <div>
                   <div class="reward-title-ja">${en ? '1 Mascot Dress-Up Ticket' : 'マスコットきせかえチケット 1まい'}</div>
                   <div class="reward-cost-pill">${coinIcon} ${ticketCost} ${en ? 'Coins' : 'コイン'}</div>
                 </div>
               </div>
               <div class="reward-card-actions">
                 <button type="button"
                   class="btn ${canAffordStandaloneTicket ? 'btn-success' : ''}"
                   data-action="pp-redeem-wardrobe-ticket"
                   data-testid="pp-redeem-wardrobe-ticket-btn"
                   ${canAffordStandaloneTicket ? '' : 'disabled'}>
                   ${canAffordStandaloneTicket ? `${renderAppIcon('ticket', { size: 17 })} ${en ? 'Issue Ticket' : 'チケット発行'}` : en ? `Need ${ticketCost - coins}` : `あと ${ticketCost - coins}`}
                 </button>
               </div>
             </div>`
          : ''
      }

      <div class="reward-catalog-grid">
        ${rewards.catalog
          .map((item) => {
            const canAfford = coins >= item.cost;
            const missing = Math.max(0, item.cost - coins);
            const displayTitle = formatRewardTitle(item, uiLang);
            return `
              <div class="reward-card ${canAfford ? 'affordable' : ''}" data-testid="pp-reward-card-${escapeHtml(item.id)}">
                <div class="reward-card-left">
                  <span class="reward-icon" aria-hidden="true">${renderRewardIcon(item.icon, { size: 32 })}</span>
                  <div>
                    <div class="reward-title-ja">${escapeHtml(displayTitle)}</div>
                    <div class="reward-cost-pill">${coinIcon} ${item.cost} ${en ? 'Coins' : 'コイン'}</div>
                  </div>
                </div>
                <div class="reward-card-actions">
                  <button type="button"
                    class="btn ${canAfford ? 'btn-success' : ''}"
                    data-action="pp-redeem-reward"
                    data-reward-id="${escapeHtml(item.id)}"
                    ${canAfford ? '' : 'disabled'}>
                    ${canAfford ? `${renderAppIcon('gift', { size: 17 })} ${en ? 'Redeem' : '交換する'}` : en ? `Need ${missing}` : `あと ${missing}`}
                  </button>
                  <button type="button"
                    class="mini-btn reward-delete-btn"
                    data-action="pp-delete-reward"
                    data-reward-id="${escapeHtml(item.id)}"
                    aria-label="${escapeHtml(en ? `Delete ${displayTitle}` : `${displayTitle}を削除`)}">✕</button>
                </div>
              </div>`;
          })
          .join('')}
      </div>

      <form class="add-reward-form" data-action="pp-add-reward" style="margin-top:16px;" autocomplete="off">
        <div class="add-reward-title">${renderAppIcon('plus', { size: 18 })} ${en ? 'Add a Custom Reward' : 'オリジナルのごほうびを追加'}</div>
        <div class="add-reward-fields">
          <select class="reward-icon-select" name="icon" aria-label="${en ? 'Icon' : 'アイコン'}">
            ${REWARD_ICON_OPTIONS.map((ic) => `<option value="${ic}">${ic}</option>`).join('')}
          </select>
          <input type="text" name="titleJa" placeholder="${en ? 'e.g. Ice cream' : '例：アイス・ゲーム'}" aria-label="${en ? 'Reward name (e.g. Ice cream, 15 min game time)' : 'ごほうびの名前（例：アイスクリーム・ゲーム15分）'}" maxlength="40" required />
          <label class="pp-cost-field">
            <input type="number" name="cost" min="1" max="9999" value="40" aria-label="${en ? 'Coin cost' : '必要なコイン枚数'}" required />
            <span>${en ? 'Coins' : 'コイン'}</span>
          </label>
          <button type="submit" class="btn btn-primary">${en ? 'Add' : '追加する'}</button>
        </div>
      </form>

      ${
        rewards.redemptions?.length
          ? `<div style="margin-top:16px;">
               <h3 style="margin:0 0 8px;font-size:14px;">${renderAppIcon('history', { size: 18 })} ${en ? 'Recent Redemptions' : 'さいきんの交換履歴'}</h3>
               <ul class="redemption-list">
                 ${rewards.redemptions
                   .slice(0, 10)
                   .map(
                     (r) => `
                   <li>
                     <span>${renderRewardIcon(r.icon, { size: 20 })} <strong>${escapeHtml(formatRewardTitle(r, uiLang))}</strong></span>
                     <span class="redemption-cost">-${r.cost} ${en ? 'Coins' : 'コイン'}</span>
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
  const en = isEn();
  const streak = payload.streakCalendar;
  const stats = streak.stats;
  const monthGrid = buildMonthCalendar(streak.studyHistory, {
    year: calendarYear,
    month: calendarMonth,
    todayDateKey: streak.todayDateKey,
  });
  const weekdays = en ? EN_WEEKDAYS : JA_WEEKDAYS;

  const [todayYear, todayMonth] = String(streak.todayDateKey || toLocalDateKey())
    .split('-')
    .map(Number);
  const isCurrentMonth = calendarYear === todayYear && calendarMonth === todayMonth;

  return `
    <div class="pp-card" data-testid="pp-calendar-panel">
      <h2>${renderAppIcon('calendar', { size: 22 })} ${en ? 'Study Calendar & Streaks' : '学習カレンダー＆連続学習記録'}</h2>
      <div class="pp-cal-kpi-grid">
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? 'Current Streak' : '連続学習'}</div>
          <div class="pp-kpi-val">${renderAppIcon('flame', { size: 20 })} ${stats.currentStreak}${en ? 'd' : '日'}</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? 'Best Streak' : '最長記録'}</div>
          <div class="pp-kpi-val">${renderAppIcon('trophy', { size: 20 })} ${stats.longestStreak}${en ? 'd' : '日'}</div>
        </div>
        <div class="pp-kpi">
          <div class="pp-kpi-label">${en ? 'Total Study Days' : '合計学習日'}</div>
          <div class="pp-kpi-val">${renderAppIcon('calendar', { size: 20 })} ${stats.totalStudiedDays}${en ? 'd' : '日'}</div>
        </div>
      </div>

      <div class="cal-header-row">
        <button type="button" class="mini-btn" data-action="pp-cal-prev" data-testid="pp-cal-prev-btn">${en ? '← Prev Month' : '← まえの月'}</button>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;">
          <strong>${escapeHtml(formatMonthHeading(monthGrid.year, monthGrid.month, uiLang))}</strong>
          ${isCurrentMonth ? '' : `<button type="button" class="mini-btn" data-action="pp-cal-today" data-testid="pp-cal-today-btn">${en ? 'This Month' : '今月へ戻る'}</button>`}
        </div>
        <button type="button" class="mini-btn" data-action="pp-cal-next" data-testid="pp-cal-next-btn">${en ? 'Next Month →' : 'つぎの月 →'}</button>
      </div>
      <div class="cal-legend" style="margin-bottom:8px;">
        <span class="cal-legend-item"><span class="legend-dot studied"></span>${en ? 'Studied' : '学習した日'} (${monthGrid.summary?.studiedDays || 0})</span>
        <span class="cal-legend-item"><span class="legend-dot skipped"></span>${en ? 'Skipped' : 'おやすみの日'} (${monthGrid.summary?.skippedDays || 0})</span>
      </div>
      <div class="cal-grid" data-testid="pp-calendar-grid">
        ${weekdays.map((w) => `<div class="cal-weekday">${w}</div>`).join('')}
        ${(monthGrid.weeks || [])
          .flat()
          .map((cell) => {
            if (!cell || !cell.inMonth) return '<div class="cal-cell empty"></div>';
            const badge =
              cell.status === 'studied'
                ? renderAppIcon('hanamaru', { size: 20, label: en ? 'Studied day' : '学習した日' })
                : cell.status === 'skipped'
                  ? '—'
                  : cell.isToday
                    ? en
                      ? 'Today'
                      : '今日'
                    : '';
            const statusText = en
              ? cell.status === 'studied'
                ? `Studied${cell.sessionsCompleted ? ` (${cell.sessionsCompleted} sessions)` : ''}`
                : cell.status === 'skipped'
                  ? 'Skipped'
                  : cell.isToday
                    ? 'Today'
                    : cell.status === 'future'
                      ? 'Upcoming'
                      : 'No record'
              : cell.status === 'studied'
                ? `学習ずみ${cell.sessionsCompleted ? `（${cell.sessionsCompleted}回）` : ''}`
                : cell.status === 'skipped'
                  ? 'おやすみ'
                  : cell.isToday
                    ? '今日'
                    : cell.status === 'future'
                      ? '未到来'
                      : '記録なし';
            const cellLabel = en
              ? `${monthGrid.year}-${String(monthGrid.month).padStart(2, '0')}-${String(cell.day).padStart(2, '0')}: ${statusText}`
              : `${monthGrid.year}年${monthGrid.month}月${cell.day}日：${statusText}`;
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
  const en = isEn();
  const activeTrack = payload.preferences?.learningTrack || 'mext-elem';
  const activeTrackLevel = payload.preferences?.trackLevel || String(payload.preferences?.grade || 1);
  const activeGrade = payload.preferences?.grade || 1;
  const showEnglishHintOnCard = Boolean(payload.preferences?.showEnglishHintOnCard);
  const tracks = Array.isArray(payload.learningTracks) ? payload.learningTracks : [];
  const elemTrack = tracks.find((t) => t.id === 'mext-elem');
  const subTracks = tracks.filter((t) => t.id !== 'mext-elem');
  const jlptTrack = tracks.find((t) => t.id === 'jlpt');
  const secTrack = tracks.find((t) => t.id === 'mext-sec');
  const jlptLevels = jlptTrack?.levelSummaries || [];
  const secLevels = secTrack?.levelSummaries || [];
  const hand = payload.preferences?.handPreference || 'right';
  const pencilOnly = Boolean(payload.preferences?.pencilOnly);
  const includeLowerGrades = payload.preferences?.includeLowerGrades !== false;
  const companionMode = payload.preferences?.companionMode || 'cat';
  const catName = formatMascotName('cat', uiPrefs, uiLang);
  const corgiName = formatMascotName('corgi', uiPrefs, uiLang);

  const renderTrackCardBtn = (tr, { isHero = false } = {}) => {
    if (!tr) return '';
    const isActive = tr.id === activeTrack;
    const extraCls = `${isHero ? 'is-elem-hero' : ''} ${tr.id === 'mext-sec' ? 'is-secondary-track' : ''}`;
    return `
      <button type="button"
        class="pp-track-card ${extraCls} ${isActive ? 'active' : ''}"
        data-action="pp-select-track"
        data-track-id="${escapeHtml(tr.id)}"
        data-testid="pp-track-card-${escapeHtml(tr.id)}"
        aria-pressed="${isActive ? 'true' : 'false'}">
        <div class="pp-track-card-head">
          <span class="pp-track-emoji" aria-hidden="true">${escapeHtml(tr.badgeEmoji || '')}</span>
          <div class="pp-track-card-titles">
            <strong>${escapeHtml(en ? tr.nameEn : tr.nameJa)}</strong>
            <small>${escapeHtml(en ? tr.subtitleEn : tr.subtitleJa)}</small>
          </div>
          ${
            isActive
              ? `<span class="pp-track-active-pill">${renderAppIcon('check', { size: 14 })} ${en ? 'Active' : '選択中'}</span>`
              : ''
          }
        </div>
      </button>`;
  };

  return `
    <div class="pp-card" data-testid="pp-settings-panel">
      <h2>${renderAppIcon('grad-cap', { size: 22 })} ${
        en ? 'Learning Course & Level' : '学習コース・レベルの選択'
      }</h2>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">${
        en
          ? "Elementary (Grades 1–6) is the core track, with separate options for JLPT and Middle/High School Jōyō Kanji."
          : '小学校（小1〜小6）を中心に、海外向けJLPTや中学・高校の常用漢字（+1,110字）コースも切り替えできます。'
      }</p>

      <div class="pp-track-switcher-stack" role="group" aria-label="${en ? 'Learning Course' : '学習コースの選択'}" data-testid="pp-track-switcher">
        ${renderTrackCardBtn(elemTrack, { isHero: true })}
        <div class="pp-track-card-grid">
          ${subTracks.map((tr) => renderTrackCardBtn(tr)).join('')}
        </div>
      </div>

      <div class="pp-track-level-section ${activeTrack === 'mext-sec' ? 'is-secondary-block' : ''}">
        <div class="pp-track-level-label">
          ${
            activeTrack === 'mext-sec'
              ? en
                ? '🎓 Middle & High School Jōyō Kanji Block (+1,110 Kanji / 2,136 Total)'
                : '🎓 中学・高校 常用漢字ブロック（+1,110字／常用漢字 全2,136字対応）'
              : activeTrack === 'jlpt'
                ? en
                  ? 'Target JLPT Level (N5–N2)'
                  : 'JLPT 対象レベル（N5〜N2）'
                : en
                  ? 'Elementary Grade (Grades 1–6)'
                  : '学年の選択（小学1〜6年生）'
          }
        </div>
        ${
          activeTrack === 'mext-sec'
            ? `<div class="pp-jlpt-level-grid pp-sec-level-grid" data-testid="pp-sec-level-grid">
                 ${secLevels
                   .map((lv) => {
                     const isSel = lv.level === activeTrackLevel;
                     return `
                       <button type="button"
                         class="parent-grade-card pp-sec-level-card ${isSel ? 'active' : ''}"
                         data-action="pp-select-track-level"
                         data-track-id="mext-sec"
                         data-level="${escapeHtml(lv.level)}"
                         data-testid="pp-sec-level-btn-${escapeHtml(lv.level)}"
                         aria-pressed="${isSel ? 'true' : 'false'}">
                         <div class="parent-grade-top">
                           <span class="parent-grade-short">${escapeHtml(en ? lv.shortEn : lv.shortJa)}</span>
                           <span class="parent-grade-count">${lv.kanjiCount}${en ? ' kanji' : '字'}</span>
                         </div>
                         <div class="parent-grade-label">${escapeHtml(en ? lv.labelEn : lv.labelJa)}</div>
                         <div class="pp-jlpt-level-desc">${escapeHtml(en ? lv.descriptionEn : lv.descriptionJa)}</div>
                         <div class="parent-grade-meta">
                           <span>${isSel ? `${renderAppIcon('check', { size: 15 })} ${en ? 'Active' : '選択中'}` : en ? 'Select' : 'えらぶ'}</span>
                         </div>
                       </button>`;
                   })
                   .join('')}
               </div>`
            : activeTrack === 'jlpt'
              ? `<div class="pp-jlpt-level-grid" data-testid="pp-jlpt-level-grid">
                   ${jlptLevels
                     .map((lv) => {
                       const isSel = lv.level === activeTrackLevel;
                       return `
                         <button type="button"
                           class="parent-grade-card pp-jlpt-level-card ${isSel ? 'active' : ''}"
                           data-action="pp-select-track-level"
                           data-track-id="jlpt"
                           data-level="${escapeHtml(lv.level)}"
                           data-testid="pp-jlpt-level-btn-${escapeHtml(lv.level)}"
                           aria-pressed="${isSel ? 'true' : 'false'}">
                           <div class="parent-grade-top">
                             <span class="parent-grade-short">${escapeHtml(lv.shortEn)}</span>
                             <span class="parent-grade-count">${lv.kanjiCount}${en ? ' kanji' : '字'}</span>
                           </div>
                           <div class="parent-grade-label">${escapeHtml(en ? lv.labelEn : lv.labelJa)}</div>
                           <div class="pp-jlpt-level-desc">${escapeHtml(en ? lv.descriptionEn : lv.descriptionJa)}</div>
                           <div class="parent-grade-meta">
                             <span>${isSel ? `${renderAppIcon('check', { size: 15 })} ${en ? 'Active' : '選択中'}` : en ? 'Select' : 'えらぶ'}</span>
                           </div>
                         </button>`;
                     })
                     .join('')}
                 </div>`
              : `<div class="parent-grade-grid">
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
                         <span class="parent-grade-short">${escapeHtml(formatGradeShort(g.grade, uiLang))}</span>
                         <span class="parent-grade-count">${g.mextKanjiCount}${en ? ' kanji' : '字'}</span>
                       </div>
                       <div class="parent-grade-label">${escapeHtml(formatGradeLabel(g.grade, uiLang))}</div>
                       <div class="parent-grade-meta">
                         <span>${g.grade === activeGrade ? `${renderAppIcon('check', { size: 15 })} ${en ? 'Active' : '選択中'}` : en ? 'Select' : 'えらぶ'}</span>
                         ${g.bankActiveCount > 0 ? `<span class="parent-grade-bank">${renderAppIcon('star', { size: 14 })} ${g.bankActiveCount}</span>` : ''}
                       </div>
                     </button>`
                     )
                     .join('')}
                 </div>`
        }
        <div class="pp-en-hint-row">
          <div>
            <strong>${en ? 'English Meaning Gloss on Study Cards' : '問題カードに英語の意味ヒントを常時表示'}</strong>
            <small>${
              en
                ? 'Shows a subtle English meaning line on Kid cards to help overseas families study together.'
                : '海外育ちのお子さま向けに、問題カード上に英語の意味（例：Meaning: mountain）を小さく表示します。'
            }</small>
          </div>
          <button type="button"
            class="btn ${showEnglishHintOnCard ? 'btn-primary' : ''}"
            data-action="pp-toggle-en-card-hint"
            data-testid="pp-toggle-en-card-hint"
            aria-pressed="${showEnglishHintOnCard ? 'true' : 'false'}">
            ${
              showEnglishHintOnCard
                ? `${renderAppIcon('check', { size: 16 })} ${en ? 'English Gloss: ON' : '英語ヒント常時表示：オン'}`
                : en
                  ? 'English Gloss: OFF'
                  : '英語ヒント常時表示：オフ'
            }
          </button>
        </div>
      </div>
    </div>

    <div class="pp-card" data-testid="pp-companion-settings">
      <h2>${renderAppIcon('paw', { size: 22 })} ${en ? 'Study Mascot Settings' : 'マスコット設定'}</h2>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">
        ${
          en
            ? "Choose the companion that cheers your child on while studying (locked on the child's screen)."
            : 'お子さまの学習画面を応援するマスコットをタップして選びます（お子さま画面では切り替え不可）。'
        }
      </p>
      <div class="pp-mascot-grid" role="group" aria-label="${en ? 'Mascot companion' : 'マスコット設定'}">
        <button type="button"
          class="pp-mascot-cta is-cat ${companionMode === 'cat' ? 'active' : ''}"
          data-action="pp-set-companion"
          data-companion="cat"
          data-testid="pp-companion-cat"
          aria-pressed="${companionMode === 'cat' ? 'true' : 'false'}">
          <span class="pp-mascot-avatar-stage" aria-hidden="true">${renderChubbyCatSvg('study')}</span>
          <span class="pp-mascot-cta-name">${escapeHtml(catName)}</span>
          <span class="pp-mascot-cta-pill">${companionMode === 'cat' ? `${renderAppIcon('check', { size: 14 })} ${en ? 'Active' : '選択中'}` : en ? 'Choose' : 'えらぶ'}</span>
        </button>
        <button type="button"
          class="pp-mascot-cta is-corgi ${companionMode === 'corgi' ? 'active' : ''}"
          data-action="pp-set-companion"
          data-companion="corgi"
          data-testid="pp-companion-corgi"
          aria-pressed="${companionMode === 'corgi' ? 'true' : 'false'}">
          <span class="pp-mascot-avatar-stage" aria-hidden="true">${renderRedWhiteCorgiSvg('study')}</span>
          <span class="pp-mascot-cta-name">${escapeHtml(corgiName)}</span>
          <span class="pp-mascot-cta-pill">${companionMode === 'corgi' ? `${renderAppIcon('check', { size: 14 })} ${en ? 'Active' : '選択中'}` : en ? 'Choose' : 'えらぶ'}</span>
        </button>
        <button type="button"
          class="pp-mascot-cta is-none ${companionMode === 'none' ? 'active' : ''}"
          data-action="pp-set-companion"
          data-companion="none"
          data-testid="pp-companion-none"
          aria-pressed="${companionMode === 'none' ? 'true' : 'false'}">
          <span class="pp-mascot-avatar-stage" aria-hidden="true">${renderAppIcon('book', { size: 46 })}</span>
          <span class="pp-mascot-cta-name">${en ? 'None' : 'なし'}</span>
          <span class="pp-mascot-cta-pill">${companionMode === 'none' ? `${renderAppIcon('check', { size: 14 })} ${en ? 'Active' : '選択中'}` : en ? 'Choose' : 'えらぶ'}</span>
        </button>
      </div>
    </div>

    ${renderSeasonalEventsCard(payload)}

    <div class="pp-card">
      <h2>${renderAppIcon('book', { size: 22 })} ${en ? 'Study & Handwriting Settings' : '出題ルール・書きとり設定'}</h2>
      <div class="pp-setting-rows">
        <div class="pp-setting-row">
          <div class="pp-setting-info">
            <strong>${
              activeTrack !== 'mext-elem'
                ? en
                  ? 'Prior-Level Review Mix'
                  : '前レベルの復習ミックス'
                : en
                  ? 'Lower-Grade Review Mix'
                  : '下の学年の復習ミックス'
            }</strong>
            <small>${
              activeTrack === 'mext-sec'
                ? en
                  ? 'For JH2 and above, mixes in kanji from earlier secondary stages (e.g. JH1 in JH2) for steady retention.'
                  : '中2以上では、前のステージ（例：中2なら中1、高校なら中1〜中3）の常用漢字もバランスよく混ぜて出題します。'
                : activeTrack === 'jlpt'
                  ? en
                    ? 'For JLPT N4 and above, mixes in kanji from earlier levels (e.g. N5 in N4) for steady retention.'
                    : 'JLPT N4以上では、前のレベル（例：N4ならN5）の漢字・単語もバランスよく混ぜて出題します。'
                  : en
                    ? 'For Grade 2 and above, mixes in kanji from earlier grades (e.g. G1–G2 in Grade 3) for steady retention.'
                    : '小2以上では、これまでの学年（例：小3なら小2・小1）の漢字・単語もバランスよく混ぜて出題します。'
            }</small>
          </div>
          <div class="pp-setting-controls">
            <button type="button" class="btn ${includeLowerGrades ? 'btn-primary' : ''}" data-action="pp-toggle-lower-grades" data-testid="pp-toggle-lower-grades" aria-pressed="${includeLowerGrades ? 'true' : 'false'}">
              ${
                includeLowerGrades
                  ? `${renderAppIcon('repeat', { size: 18 })} ${en ? 'Review Mix: ON' : '復習ミックス：オン'}`
                  : `${renderAppIcon('book', { size: 18 })} ${
                      activeTrack !== 'mext-elem'
                        ? en
                          ? 'Selected Level Only (Turn ON)'
                          : '選択レベルのみ（オンにする）'
                        : en
                          ? 'Selected Grade Only (Turn ON)'
                          : '選択学年のみ（オンにする）'
                    }`
              }
            </button>
          </div>
        </div>

        <div class="pp-setting-row">
          <div class="pp-setting-info">
            <strong>${en ? 'Dominant Hand (Writing Layout)' : '利き手（手書き画面の配置）'}</strong>
            <small>${
              en
                ? "Adjusts left/right layout of the prompt and writing pad to match your child's writing hand."
                : '問題文と書き取り枠の左右バランスを、お子さまの利き手に合わせて調整します。'
            }</small>
          </div>
          <div class="pp-setting-controls" role="group" aria-label="${en ? 'Dominant hand' : '利き手設定'}">
            <button type="button" class="btn ${hand === 'right' ? 'btn-primary' : ''}" data-action="pp-set-hand" data-hand="right" aria-pressed="${hand === 'right' ? 'true' : 'false'}">${renderAppIcon('hand-right', { size: 18 })} ${en ? 'Right-Handed' : '右きき'}</button>
            <button type="button" class="btn ${hand === 'left' ? 'btn-primary' : ''}" data-action="pp-set-hand" data-hand="left" aria-pressed="${hand === 'left' ? 'true' : 'false'}">${renderAppIcon('hand-left', { size: 18 })} ${en ? 'Left-Handed' : '左きき'}</button>
          </div>
        </div>

        <div class="pp-setting-row">
          <div class="pp-setting-info">
            <strong>${en ? 'Handwriting Input Mode' : '手書き入力の方法'}</strong>
            <small>${
              en
                ? 'Turn ON “Apple Pencil Only” to prevent accidental palm touches on iPad.'
                : 'iPadで手が画面に触れて誤反応する場合は「Apple Pencil専用」をオンにしてください。'
            }</small>
          </div>
          <div class="pp-setting-controls">
            <button type="button" class="btn ${pencilOnly ? 'btn-primary' : ''}" data-action="pp-toggle-pencil" aria-pressed="${pencilOnly ? 'true' : 'false'}">
              ${
                pencilOnly
                  ? `${renderAppIcon('pencil', { size: 18 })} ${en ? 'Apple Pencil Only: ON' : 'Apple Pencil専用：オン'}`
                  : `${renderAppIcon('stylus', { size: 18 })} ${en ? 'Finger + Pencil (Turn ON Pencil Only)' : '指＋Pencil許可（オンで専用）'}`
              }
            </button>
          </div>
        </div>

        <div class="pp-setting-row" data-testid="pp-analytics-setting-row">
          <div class="pp-setting-info">
            <strong>${en ? 'Privacy-Safe Anonymous Usage Stats' : '匿名・事前集計の利用状況共有（プライバシー保護）'}</strong>
            <small>${
              en
                ? '100% anonymous aggregate counts only (kanji difficulty & retention milestones). Zero personal info, zero family IDs, zero cookies, zero third-party trackers.'
                : '個人情報・家族コード・Cookie・外部トラッカーを一切使わない完全匿名・事前集計データのみ（漢字の難易度改善や継続率分析に利用）。いつでもオフにできます。'
            }</small>
          </div>
          <div class="pp-setting-controls">
            <button type="button" class="btn ${uiPrefs.analyticsEnabled !== false ? 'btn-primary' : ''}" data-action="pp-toggle-analytics" data-testid="pp-toggle-analytics" aria-pressed="${uiPrefs.analyticsEnabled !== false ? 'true' : 'false'}">
              ${
                uiPrefs.analyticsEnabled !== false
                  ? en
                    ? 'Anonymous Stats: ON'
                    : '匿名統計：オン'
                  : en
                    ? 'Anonymous Stats: OFF'
                    : '匿名統計：オフ'
              }
            </button>
          </div>
        </div>
      </div>
    </div>`;
}

function renderSeasonalEventsCard(payload) {
  const en = isEn();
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
  const buddyName = formatMascotName(companionMode, uiPrefs, uiLang);
  const previewGreeting = selectedPreviewEvent
    ? getSeasonalCompanionGreeting(selectedPreviewEvent, companionMode)
    : '';
  const kidPreviewHref = selectedPreviewEvent
    ? `${getKidAppHref()}?event=${encodeURIComponent(selectedPreviewEvent.id)}`
    : getKidAppHref();

  const activeAutoLabels = getSeasonalEventLabels(activeAutoEvent, uiLang);
  const activeResolvedLabels = getSeasonalEventLabels(activeResolvedEvent, uiLang);
  const nextUpcomingLabels = getSeasonalEventLabels(nextUpcoming?.event, uiLang);
  const dayBeforeLabels = getSeasonalEventLabels(dayBefore?.event, uiLang);
  const selectedPreviewLabels = getSeasonalEventLabels(selectedPreviewEvent, uiLang);

  let modeStatusLabel = en ? 'Default Theme' : '通常デザイン';
  if (currentMode === 'off') {
    modeStatusLabel = en ? 'OFF (Default Theme)' : 'オフ（通常デザイン）';
  } else if (currentMode === 'auto') {
    modeStatusLabel = activeAutoEvent
      ? en
        ? `Auto: Showing ${activeAutoLabels.label}`
        : `自動：${activeAutoEvent.labelJa} を表示中`
      : nextUpcoming
        ? en
          ? `Auto: Default (Next: ${nextUpcomingLabels.label} · ${formatSeasonalRange(nextUpcoming.displayRangeJa, uiLang)})`
          : `自動：通常（次は ${nextUpcoming.event.labelJa}・${nextUpcoming.displayRangeJa}）`
        : en
          ? 'Auto (Match Calendar)'
          : '自動（時期に合わせる）';
  } else if (activeResolvedEvent) {
    modeStatusLabel = en
      ? `Pinned: ${activeResolvedLabels.label}`
      : `固定表示中：${activeResolvedEvent.labelJa}`;
  }

  return `
    <div class="pp-card" data-testid="pp-seasonal-events">
      <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
        <h2 style="margin:0;">${renderAppIcon('sparkle', { size: 22 })} ${
          en ? 'Seasonal Event Mode (Home Screen Decor)' : '季節イベントモード（ホーム画面デコレーション）'
        }</h2>
        <span class="pp-sync-pill" data-testid="pp-event-status-pill">${escapeHtml(modeStatusLabel)}</span>
      </div>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">
        ${
          en
            ? 'Decorates <strong>only the Home Screen</strong> for seasonal holidays (active study screens stay clean and distraction-free).'
            : '時期に合わせて<strong>ホーム画面のみ</strong>を季節デザインに変更します（問題画面は集中しやすい通常表示のままです）。'
        }
      </p>

      ${
        dayBefore
          ? `<div class="pp-event-tomorrow-banner" data-testid="pp-event-day-before-banner">
               <div>
                 <strong style="font-size:14px;color:#9A3412;display:block;">
                   ${
                     en
                       ? `Starts Tomorrow (Day-Before Preview): ${escapeHtml(dayBeforeLabels.label)} (${escapeHtml(formatSeasonalRange(dayBefore.displayRangeJa, uiLang))})`
                       : `あした開始（前日プレビュー）：${escapeHtml(dayBefore.event.labelJa)}（${escapeHtml(dayBefore.displayRangeJa)}）`
                   }
                 </strong>
                 <small style="font-size:12px;color:#7C2D12;">
                   ${
                     en
                       ? currentMode === 'off'
                         ? `“${escapeHtml(dayBeforeLabels.designName)}” is scheduled (currently OFF so it will not auto-activate).`
                         : currentMode === dayBefore.event.id
                           ? `“${escapeHtml(dayBeforeLabels.designName)}” is currently pinned early on the Home Screen.`
                           : `“${escapeHtml(dayBeforeLabels.designName)}” activates automatically tomorrow. Preview it below.`
                       : currentMode === 'off'
                         ? `「${escapeHtml(dayBefore.event.designNameJa)}」が予定されています（現在オフ設定のため自動表示されません）。`
                         : currentMode === dayBefore.event.id
                           ? `「${escapeHtml(dayBefore.event.designNameJa)}」を現在ホーム画面に先行表示中です。`
                           : `「${escapeHtml(dayBefore.event.designNameJa)}」があしたから自動表示されます。事前にデザインを確認できます。`
                   }
                 </small>
               </div>
               <div style="display:flex;flex-wrap:wrap;gap:6px;">
                 <button type="button" class="mini-btn" data-action="pp-preview-event" data-event-id="${escapeHtml(dayBefore.event.id)}" data-testid="pp-event-day-before-preview-btn">${en ? 'Preview' : '前日プレビュー'}</button>
                 ${
                   currentMode === dayBefore.event.id
                     ? `<button type="button" class="btn" data-action="pp-set-event-mode" data-event-mode="auto" data-testid="pp-event-day-before-auto-btn">${en ? 'Back to Auto' : '自動に戻す'}</button>`
                     : `<button type="button" class="btn btn-primary" data-action="pp-set-event-mode" data-event-mode="${escapeHtml(dayBefore.event.id)}" data-testid="pp-event-day-before-apply-btn">${en ? 'Show Now' : '今から表示する'}</button>`
                 }
               </div>
             </div>`
          : ''
      }

      <div style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:10px;" role="group" aria-label="${en ? 'Event mode' : 'イベントモード設定'}">
        <button type="button"
          class="btn ${currentMode === 'auto' ? 'btn-primary' : ''}"
          data-action="pp-set-event-mode"
          data-event-mode="auto"
          data-testid="pp-event-mode-auto"
          aria-pressed="${currentMode === 'auto' ? 'true' : 'false'}">
          ${en ? 'Auto (Follow Calendar)' : '自動（時期に合わせる）'}
        </button>
        <button type="button"
          class="btn ${currentMode === 'off' ? 'btn-primary' : ''}"
          data-action="pp-set-event-mode"
          data-event-mode="off"
          data-testid="pp-event-mode-off"
          aria-pressed="${currentMode === 'off' ? 'true' : 'false'}">
          ${en ? 'OFF (Default Theme)' : 'オフ（通常デザイン）'}
        </button>
        <button type="button"
          class="btn"
          data-action="pp-toggle-event-catalog"
          data-testid="pp-toggle-event-catalog"
          aria-expanded="${showAnnualEventCatalog ? 'true' : 'false'}">
          ${
            showAnnualEventCatalog
              ? en
                ? 'Hide All 12 Annual Events ▲'
                : '1年間イベント一覧を閉じる ▲'
              : en
                ? `View All 12 Annual Events (${scheduleYear}) ▼`
                : `1年間の全12イベントを見る（${scheduleYear}年） ▼`
          }
        </button>
      </div>

      ${
        selectedPreviewEvent
          ? `<div class="pp-event-preview-stage" data-testid="pp-event-preview-stage" data-preview-event="${escapeHtml(selectedPreviewEvent.id)}">
               <div class="pp-event-preview-head">
                 <span>
                   ${en ? 'Preview: ' : 'プレビュー：'}<strong>${escapeHtml(selectedPreviewLabels.label)}</strong>
                   (${escapeHtml(formatSeasonalRange(previewScheduleItem?.displayRangeJa || selectedPreviewLabels.shortPeriod, uiLang))})
                   · ${escapeHtml(selectedPreviewLabels.designName)}
                 </span>
                 <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
                   <a class="mini-btn" href="${escapeHtml(kidPreviewHref)}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;" data-testid="pp-event-live-preview-link">${en ? 'Live Preview →' : '実画面でプレビュー →'}</a>
                   ${
                     currentMode === selectedPreviewEvent.id
                       ? `<button type="button" class="mini-btn" data-action="pp-set-event-mode" data-event-mode="auto">${en ? 'Back to Auto' : '自動に戻す'}</button>`
                       : `<button type="button" class="mini-btn" data-action="pp-set-event-mode" data-event-mode="${escapeHtml(selectedPreviewEvent.id)}" data-testid="pp-event-pin-preview">${en ? 'Pin This Theme' : 'このイベントを表示'}</button>`
                   }
                 </div>
               </div>
               ${renderSeasonalTopBanner(selectedPreviewEvent, { year: previewYear, lang: uiLang })}
               <div class="pp-event-preview-mini-grid">
                 <div class="pp-event-mini-hero" style="border-color:${escapeHtml(selectedPreviewEvent.palette.cardBorder)};background:${escapeHtml(selectedPreviewEvent.palette.bgTint)};">
                   ${renderSeasonalHeroCorner(selectedPreviewEvent)}
                   <div style="font-size:12px;font-weight:800;color:${escapeHtml(selectedPreviewEvent.palette.accent)};">${escapeHtml(en ? selectedPreviewLabels.label : selectedPreviewEvent.badgeJa)}</div>
                   <div style="font-size:14px;font-weight:900;color:#0F172A;margin-top:2px;">${en ? 'Next Practice (Kid Screen)' : 'つぎの れんしゅう'}</div>
                   <div class="pp-event-mini-cta" style="background:linear-gradient(135deg, ${escapeHtml(selectedPreviewEvent.palette.ctaFrom)} 0%, ${escapeHtml(selectedPreviewEvent.palette.ctaTo)} 100%);">${en ? 'Start Practice →' : 'れんしゅうを はじめる →'}</div>
                 </div>
                 <div class="pp-event-mini-buddy">
                   ${buddySvg}
                   <div>
                     <div style="font-size:11.5px;font-weight:800;color:#475569;">${en ? `${escapeHtml(buddyName)}'s Japanese Greeting` : `${escapeHtml(buddyName)} のイベントセリフ`}</div>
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
                 ${
                   en
                     ? `${scheduleYear} Annual Event Schedule (${annualSchedule.length} themes · Lunar New Year & Otsukimi auto-computed)`
                     : `${scheduleYear}年 年間イベント一覧（全${annualSchedule.length}種類・旧正月＆十五夜は毎年自動計算）`
                 }
               </div>
               <div class="pp-event-catalog-grid">
                 ${annualSchedule
                   .map(({ event, displayRangeJa }) => {
                     const isPreviewing = selectedPreviewEvent?.id === event.id;
                     const isPinned = currentMode === event.id;
                     const evLabels = getSeasonalEventLabels(event, uiLang);
                     return `
                       <div class="pp-event-tile ${isPreviewing ? 'is-previewing' : ''} ${isPinned ? 'is-pinned' : ''}" data-testid="pp-event-tile-${escapeHtml(event.id)}">
                         <div>
                           <div class="pp-event-tile-top">
                             <span class="pp-event-tile-svg">${renderSeasonalBannerIconSvg(event.id)}</span>
                             <span class="pp-event-tile-period">${escapeHtml(formatSeasonalRange(displayRangeJa, uiLang))}</span>
                           </div>
                           <div style="font-size:14px;font-weight:900;color:#0F172A;margin-top:4px;">${escapeHtml(evLabels.label)}</div>
                           <div style="font-size:12px;color:#475569;margin-top:2px;">${escapeHtml(evLabels.designName)}</div>
                         </div>
                         <div class="pp-event-tile-actions">
                           <button type="button" class="mini-btn" data-action="pp-preview-event" data-event-id="${escapeHtml(event.id)}">${isPreviewing ? (en ? 'Previewing' : 'プレビュー中') : en ? 'Preview' : 'プレビュー'}</button>
                           <button type="button" class="mini-btn" data-action="pp-set-event-mode" data-event-mode="${escapeHtml(event.id)}" data-testid="pp-event-apply-${escapeHtml(event.id)}">${isPinned ? (en ? '✓ Active' : '✓ 表示中') : en ? 'Apply' : '表示する'}</button>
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
  const en = isEn();
  const kidUrl = getKidAppFullUrl();
  const parentUrl = getParentAppFullUrl();
  const kidQrSvg = renderSafeQrCodeSvg(kidUrl, {
    size: 204,
    label: en ? "Kid's iPad study app QR code" : 'こども用iPad学習画面のQRコード',
  });
  const parentQrSvg = FAMILY_ID
    ? renderSafeQrCodeSvg(parentUrl, {
        size: 184,
        label: en ? 'Parent Portal QR code' : '保護者専用ポータルのQRコード',
      })
    : '';

  return `
    <div class="pp-card" data-testid="pp-devices-panel">
      <h2>${renderAppIcon('qr', { size: 22 })} ${en ? "Connect Child's iPad (QR Code & URL)" : 'こども用iPadをつなぐ（QRコード・URL）'}</h2>
      <p style="margin:0 0 14px;font-size:13px;color:#475569;">
        ${
          en
            ? "Scan this dedicated QR code on your child's iPad so they can study without ever seeing parent settings."
            : 'お子さまのiPadから保護者の管理画面を触らずに学習できるよう、専用QRコードを表示しています。'
        }
      </p>

      <div class="pp-pairing-grid">
        <div class="pp-qr-panel is-kid" data-testid="pp-kid-pairing-card">
          <div>
            <strong style="font-size:15.5px;color:#1E3A8A;display:flex;align-items:center;gap:6px;">
              ${renderAppIcon('kid', { size: 20 })} ${en ? "Kid's iPad Study URL & QR Code" : 'こども用iPad 学習URL・QRコード'}
            </strong>
            <p style="margin:4px 0 0;font-size:12.5px;color:#334155;">
              ${
                en
                  ? "Scan with your child's iPad camera to begin studying immediately. Progress syncs automatically."
                  : 'お子さまのiPadカメラで読み取るだけで学習スタート。自動同期されます。'
              }
            </p>
          </div>
          <div class="pp-qr-stage" data-testid="pp-kid-qr-svg">${kidQrSvg}</div>
          <input class="pp-url-readonly" type="text" readonly value="${escapeHtml(kidUrl)}" aria-label="${en ? "Kid's iPad URL" : 'こども用iPadのURL'}" data-testid="pp-kid-url-input" />
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            <button type="button" class="btn" data-action="pp-copy-kid-url">${copiedActionKey === 'kid-url' ? (en ? '✓ Copied' : '✓ コピー済み') : en ? 'Copy URL' : 'URLをコピー'}</button>
            <a class="btn btn-primary" href="${escapeHtml(getKidAppHref())}" style="text-decoration:none;">${en ? "Open Kid's App →" : 'こども画面を開く →'}</a>
          </div>
          <ol style="margin:4px 0 0;padding-left:18px;font-size:12px;color:#475569;line-height:1.55;">
            <li>${en ? "Open the Camera app on your child's iPad and scan this QR code." : 'お子さまのiPadでカメラアプリを開き、このQRを読み取ります。'}</li>
            <li>${en ? 'In Safari, tap Share → “Add to Home Screen” for a full-screen app experience.' : 'Safariで開いたら「共有」→「ホーム画面に追加」するとアプリのように使えます。'}</li>
          </ol>
        </div>

        ${
          FAMILY_ID
            ? `<div class="pp-qr-panel is-parent" data-testid="pp-parent-pairing-card">
                 <div>
                   <strong style="font-size:15.5px;color:#92400E;display:flex;align-items:center;gap:6px;">
                     ${renderAppIcon('settings', { size: 20 })} ${en ? 'Parent Portal (Another Phone / PC)' : '保護者用（もう1台のスマホ・PC）'}
                   </strong>
                   <p style="margin:4px 0 0;font-size:12.5px;color:#334155;">
                     ${
                       en
                         ? 'Private key-protected URL. Scan on another parent phone or computer to manage the same family space.'
                         : '保護者専用のカギ付きURLです。ご家族のもう1台のスマホで読み取ると同じ画面を管理できます。'
                     }
                   </p>
                 </div>
                 <div class="pp-qr-stage" data-testid="pp-parent-qr-svg">${parentQrSvg}</div>
                 <input class="pp-url-readonly" type="text" readonly value="${escapeHtml(parentUrl)}" aria-label="${en ? 'Parent Portal URL' : '保護者専用ポータルURL'}" data-testid="pp-parent-url-input" />
                 <div style="display:flex;flex-wrap:wrap;gap:8px;">
                   <button type="button" class="btn" data-action="pp-copy-parent-url">${copiedActionKey === 'parent-url' ? (en ? '✓ Copied' : '✓ コピー済み') : en ? 'Copy Parent URL' : '保護者URLをコピー'}</button>
                   <button type="button" class="mini-btn" data-action="pp-copy-family-id">${copiedActionKey === 'family-id' ? (en ? '✓ Copied' : '✓ コピー済み') : en ? `Copy Family Code (${escapeHtml(FAMILY_ID)})` : `家族コード (${escapeHtml(FAMILY_ID)}) をコピー`}</button>
                 </div>
               </div>`
            : `<div class="pp-qr-panel is-parent">
                 <strong style="font-size:15px;color:#92400E;">${renderAppIcon('sparkle', { size: 20 })} ${en ? 'Multi-Family Cloud Mode' : '複数家庭・クラウド版について'}</strong>
                 <p style="margin:0;font-size:13px;color:#334155;line-height:1.6;">
                   ${
                     en
                       ? 'Running in local mode. Visit the multi-family landing page (<a href="/landing">/landing</a>) to generate private family URLs and QR codes.'
                       : 'ローカルモードで動作中です。複数家庭で使えるランディングページ（<a href="/landing">/landing</a>）から、家族専用のURLとQRコードを発行できます。'
                   }
                 </p>
               </div>`
        }
      </div>
    </div>

    <div class="pp-card" data-testid="pp-qr-scanner-card">
      <h2>${renderAppIcon('search', { size: 22 })} ${en ? 'Scan or Inspect Kid QR / URL' : 'こども用iPadで開けるQR／URLをスキャン・確認'}</h2>
      <p style="margin:0 0 12px;font-size:13px;color:#475569;">
        ${
          en
            ? "Scan a family QR code shown on another device, or paste a URL / 16-character family code to display its Kid iPad QR code or switch family spaces."
            : '別の端末に表示されている家族QRコードをカメラでスキャンするか、URL・家族コードを貼り付けると、そのご家族のこども用iPad QRコード表示・画面切替ができます。'
        }
      </p>

      <form class="pp-scan-form" data-action="pp-scan-url-form" autocomplete="off">
        <input
          type="text"
          name="scanInput"
          value="${escapeHtml(deviceScanInputDraft)}"
          placeholder="${en ? 'Family URL or 16-char code' : '家族URLまたは16文字の家族コード'}"
          aria-label="${en ? 'URL or family code to inspect' : 'スキャンまたは貼り付けするURL・家族コード'}"
          data-testid="pp-scan-url-input"
        />
        <button type="submit" class="btn btn-primary" data-testid="pp-scan-url-submit">${en ? 'Load' : '読み込む'}</button>
        <button type="button" class="btn" data-action="pp-toggle-device-scanner" data-testid="pp-scan-qr-btn">
          ${deviceScannerOpen ? (en ? 'Close Camera' : 'カメラを閉じる') : `${renderAppIcon('camera', { size: 18 })} ${en ? 'Scan QR' : 'QRをスキャン'}`}
        </button>
        ${
          deviceScanInputDraft || scannedDeviceTarget
            ? `<button type="button" class="mini-btn" data-action="pp-clear-scan" data-testid="pp-clear-scan-btn">${en ? 'Clear' : 'クリア'}</button>`
            : ''
        }
      </form>

      ${
        deviceScannerOpen
          ? `<div class="pp-scanner-box" data-testid="pp-scanner-box">
               <div style="font-size:13px;font-weight:700;color:#1E293B;" data-testid="pp-scanner-status">
                 ${escapeHtml(deviceScannerError || deviceScannerStatus || (en ? 'Hold the QR code inside the camera frame' : 'QRコードをカメラ枠にかざしてください'))}
               </div>
               ${deviceScannerError ? '' : '<video class="pp-scanner-video" data-testid="pp-scanner-video" playsinline muted></video>'}
             </div>`
          : ''
      }

      ${
        scannedDeviceTarget
          ? `<div class="pp-qr-panel is-kid" style="margin-top:14px;" data-testid="pp-scan-result">
               <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;">
                 <strong>${renderAppIcon('check', { size: 18 })} ${en ? 'Scanned: ' : '読み取り完了：'}${escapeHtml(scannedDeviceTarget.familyName || (scannedDeviceTarget.isLocalUrl ? (en ? 'Local Connection URL' : 'ローカル接続URL') : null) || scannedDeviceTarget.familyId || (en ? 'Kid URL' : 'こども用URL'))}</strong>
                 ${scannedDeviceTarget.familyId ? `<code style="font-size:12px;color:#1E40AF;">${escapeHtml(scannedDeviceTarget.familyId)}</code>` : ''}
               </div>
               <div class="pp-qr-stage">${renderSafeQrCodeSvg(scannedDeviceTarget.kidUrl, { size: 176, label: en ? "Scanned Kid's iPad QR code" : '読み取ったこども用iPadのQRコード' })}</div>
               <input class="pp-url-readonly" type="text" readonly value="${escapeHtml(scannedDeviceTarget.kidUrl)}" aria-label="${en ? 'Scanned Kid URL' : '読み取ったこども用URL'}" />
               <div style="display:flex;flex-wrap:wrap;gap:8px;">
                 <button type="button" class="btn" data-action="pp-copy-scanned-kid-url">${copiedActionKey === 'scanned-kid-url' ? (en ? '✓ Copied' : '✓ コピー済み') : en ? 'Copy This URL' : 'このURLをコピー'}</button>
                 <a class="btn btn-primary" href="${escapeHtml(scannedDeviceTarget.kidPath)}" style="text-decoration:none;">${en ? "Open Kid's App →" : 'こども用画面を開く →'}</a>
                 ${
                   scannedDeviceTarget.parentPath && scannedDeviceTarget.familyId !== FAMILY_ID
                     ? `<a class="btn" href="${escapeHtml(scannedDeviceTarget.parentPath)}" style="text-decoration:none;">${en ? 'Switch to This Parent Portal' : 'この家族の保護者専用ポータルへ切替'}</a>`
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
  applyDocumentTitle();
  const en = isEn();
  if (familyNotFound) {
    rootEl.innerHTML = `
      <div class="pp-lock-card" data-testid="pp-family-not-found">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:12px;">
            ${renderAppLogoSvg(DEFAULT_APP_LOGO_STYLE, { size: 44 })}
            <h1 style="margin:0;font-size:19px;">${en ? 'Family Space Not Found' : '家族スペースが見つかりませんでした'}</h1>
          </div>
          ${renderLanguageSwitcher({ lang: uiLang })}
        </div>
        <p style="font-size:13.5px;color:#475569;line-height:1.6;">
          ${
            en
              ? `Please check that the URL or family code (<code>${escapeHtml(FAMILY_ID)}</code>) is correct, or create a new family space from the top page.`
              : `URLまたは家族コード（<code>${escapeHtml(FAMILY_ID)}</code>）が正しいか確認するか、トップページから新しく作成してください。`
          }
        </p>
        <a class="btn btn-primary" href="/" style="text-decoration:none;">${en ? 'Back to Top Page' : 'トップページへ戻る'}</a>
      </div>
      <footer class="site-version-footer" data-testid="site-version-footer">${escapeHtml(formatVersionFooterText({ lang: uiLang }))}</footer>`;
    rootEl.querySelectorAll('[data-action="set-ui-lang"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.lang;
        if (!next || next === uiLang) return;
        uiLang = saveUiLang(next);
        renderLockScreen();
      });
    });
    return;
  }

  rootEl.innerHTML = `
    <div class="pp-lock-card" data-testid="pp-parent-lock">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px;flex-wrap:wrap;">
        <div style="display:flex;align-items:center;gap:12px;">
          ${renderAppLogoSvg(DEFAULT_APP_LOGO_STYLE, { size: 44 })}
          <div>
            <h1 style="margin:0;font-size:19px;">${en ? 'Parent Portal (Locked)' : '保護者専用ポータル（ロック中）'}</h1>
            <p style="margin:2px 0 0;font-size:12.5px;color:#475569;">${familyName ? `“${escapeHtml(familyName)}” · ` : ''}${en ? 'Family Code' : '家族コード'}: <code>${escapeHtml(FAMILY_ID)}</code></p>
          </div>
        </div>
        ${renderLanguageSwitcher({ lang: uiLang })}
      </div>

      ${errorMessage ? `<div class="pp-error" role="alert" data-testid="pp-lock-error">${renderAppIcon('warning', { size: 18 })} ${escapeHtml(errorMessage)}</div>` : ''}

      <p style="font-size:13.5px;color:#334155;line-height:1.6;margin-top:0;">
        ${
          en
            ? 'Protected so kids cannot accidentally change settings. Paste the <strong>Parent Portal URL (?k=...)</strong> generated when you created your family space, or scan its QR code to unlock.'
            : 'お子さまが誤って設定を変えないよう保護されています。ご家族作成時に発行された<strong>保護者用URL（?k=...付き）</strong>を貼り付けるか、QRコードをスキャンしてロックを解除してください。'
        }
      </p>

      <form class="pp-scan-form" data-action="pp-unlock-form" autocomplete="off">
        <input
          type="text"
          name="unlockInput"
          value="${escapeHtml(lockInputDraft)}"
          placeholder="${en ? 'Parent URL (?k=...) or key' : '保護者URLまたはカギを入力'}"
          aria-label="${en ? 'Parent Portal URL or key' : '保護者用URLまたはカギ'}"
          data-testid="pp-unlock-input"
        />
        <button type="submit" class="btn btn-primary" data-testid="pp-unlock-submit">${en ? 'Unlock' : 'ロック解除'}</button>
        <button type="button" class="btn" data-action="pp-toggle-lock-scanner" data-testid="pp-unlock-scan-btn">
          ${lockScannerOpen ? (en ? 'Close Camera' : 'カメラを閉じる') : `${renderAppIcon('camera', { size: 18 })} ${en ? 'Scan QR' : 'QRをスキャン'}`}
        </button>
      </form>

      ${
        lockScannerOpen
          ? `<div class="pp-scanner-box" data-testid="pp-lock-scanner-box">
               <div style="font-size:13px;font-weight:700;color:#1E293B;" data-testid="pp-lock-scanner-status">
                 ${escapeHtml(lockScannerError || lockScannerStatus || (en ? 'Point your camera at the Parent QR code' : '保護者用QRコードをカメラに向けてください'))}
               </div>
               ${lockScannerError ? '' : '<video class="pp-scanner-video" data-testid="pp-lock-scanner-video" playsinline muted></video>'}
             </div>`
          : ''
      }

      <div style="margin-top:16px;padding-top:12px;border-top:1px solid #E2E8F0;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;">
        <a class="mini-btn" href="${escapeHtml(getKidAppHref())}" style="text-decoration:none;">${en ? "← Back to Kid's Study App" : '← こども学習画面へ戻る'}</a>
        <a class="mini-btn" href="/" style="text-decoration:none;">${en ? 'Top Page' : 'トップページへ'}</a>
      </div>
    </div>
    <footer class="site-version-footer" data-testid="site-version-footer">${escapeHtml(formatVersionFooterText({ lang: uiLang }))}</footer>`;

  rootEl.querySelectorAll('[data-action="set-ui-lang"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.lang;
      if (!next || next === uiLang) return;
      uiLang = saveUiLang(next);
      errorMessage = '';
      renderLockScreen();
    });
  });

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
      lockScannerStatus = isEn() ? 'Preparing camera…' : 'カメラを準備中…';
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
          lang: uiLang,
          onStatus: (msg) => {
            lockScannerStatus = msg;
            const st = rootEl.querySelector('[data-testid="pp-lock-scanner-status"]');
            if (st) st.textContent = msg;
          },
          onError: (msg) => {
            lockScannerError = msg;
            telemetry.track({ event: 'client_health', code: 'qr_scan_fail' });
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
  applyDocumentTitle();
  const en = isEn();
  if (activeTab !== 'devices' && deviceScannerOpen) {
    qrScanner.stop();
    deviceScannerOpen = false;
  }
  const prevScrollY = window.scrollY || 0;
  lastRenderedDateKey = toLocalDateKey();
  const payload = buildSduiPayload(stateStore.getState(), {
    includeKanjiCoverage: true,
    includeDailyRoster: activeTab === 'roster',
  });
  const cov = payload.kanjiCoverage;

  let bodyHtml = '';
  if (activeTab === 'kanji') {
    const activeKanjiTrack = kanjiViewTrack || payload.preferences?.learningTrack || 'mext-elem';
    const isJlptKanjiView = activeKanjiTrack === 'jlpt' && Boolean(payload.trackKanjiCoverage?.jlpt);
    const isSecKanjiView = activeKanjiTrack === 'mext-sec' && Boolean(payload.trackKanjiCoverage?.['mext-sec']);
    const activeCoverage = isSecKanjiView
      ? payload.trackKanjiCoverage['mext-sec']
      : isJlptKanjiView
        ? payload.trackKanjiCoverage.jlpt
        : cov;
    const activeKanjiLevel = isSecKanjiView ? kanjiViewSecLevel : kanjiViewLevel;
    bodyHtml = `
      <div class="pp-card">
        <div class="pk-card-header-row" style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:10px;">
          <div>
            <h2 style="margin:0;">${renderAppIcon('book', { size: 22 })} ${
              isSecKanjiView
                ? en
                  ? 'Middle & High School Jōyō Kanji Map (+1,110 Kanji)'
                  : '中学・高校 常用漢字リスト・音訓習得＆にがてカルテ（+1,110字）'
                : isJlptKanjiView
                  ? en
                    ? 'JLPT Kanji List · On/Kun Mastery & Needs-Review Map'
                    : 'JLPT レベル別 漢字リスト・音訓習得＆にがてカルテ'
                  : en
                    ? 'MEXT Kanji List · On/Kun Mastery & Needs-Review Map'
                    : '学年別 必修漢字リスト・音訓習得＆にがてカルテ'
            }</h2>
            <p style="margin:2px 0 0;font-size:12.5px;color:#475569;">${
              isSecKanjiView
                ? en
                  ? 'Track all 1,110 Middle & High School Jōyō kanji (JH1–HS) across On-yomi, Kun-yomi, and Writing — completing all 2,136 official Jōyō kanji.'
                  : '中学校・高校で学ぶ常用漢字 全1,110字（中1〜高校）を音読み・訓読み・書き別に確認できます（小学校1,026字と合わせて全2,136字）。'
                : isJlptKanjiView
                  ? en
                    ? 'Track JLPT N5–N2 mastery across On-yomi, Kun-yomi, and Writing (mastered kanji automatically sync with MEXT grades).'
                    : 'JLPT N5〜N2 の出題進捗・音読み／訓読み／書き別の習得状況を確認できます（小学校コースと習得状況は自動共有されます）。'
                  : en
                    ? 'Track all 1,026 official MEXT elementary kanji across On-yomi, Kun-yomi, and Writing — with Needs Review, In Progress, and Fully Mastered categories plus English meanings.'
                    : '文部科学省2020年度版 全1,026字の出題進捗・音読み／訓読み／書き別の習得途中・完全習得・にがて状況を確認できます。'
            }</p>
          </div>
          <div class="pk-track-peek-group" role="group" aria-label="${en ? 'Switch Kanji Map Course' : '漢字リストのコース切替'}" data-testid="pp-kanji-track-toggle">
            <button type="button"
              class="mini-btn pk-track-peek-btn ${!isJlptKanjiView && !isSecKanjiView ? 'active' : ''}"
              data-action="pp-switch-kanji-track"
              data-track-id="mext-elem"
              data-testid="pp-kanji-track-mext-elem"
              aria-pressed="${!isJlptKanjiView && !isSecKanjiView ? 'true' : 'false'}">
              ${en ? '🇯🇵 Elem (1,026)' : '🇯🇵 小学校 (1,026)'}
            </button>
            <button type="button"
              class="mini-btn pk-track-peek-btn ${isSecKanjiView ? 'active' : ''}"
              data-action="pp-switch-kanji-track"
              data-track-id="mext-sec"
              data-testid="pp-kanji-track-mext-sec"
              aria-pressed="${isSecKanjiView ? 'true' : 'false'}">
              ${en ? '🎓 Mid/High (1,110)' : '🎓 中・高 (1,110)'}
            </button>
            <button type="button"
              class="mini-btn pk-track-peek-btn ${isJlptKanjiView ? 'active' : ''}"
              data-action="pp-switch-kanji-track"
              data-track-id="jlpt"
              data-testid="pp-kanji-track-jlpt"
              aria-pressed="${isJlptKanjiView ? 'true' : 'false'}">
              🌍 JLPT
            </button>
          </div>
        </div>
        ${renderParentKanjiCoverageView(activeCoverage, {
          activeGrade: kanjiGrade,
          activeLevel: activeKanjiLevel,
          filter: kanjiFilter,
          searchQuery: kanjiSearchQuery,
          layout: DEFAULT_PARENT_KANJI_LAYOUT,
          detailStyle: uiPrefs.kanjiDetailStyle,
          selectedChar: selectedKanjiChar,
          selectedSection: selectedKanjiSection,
          showLayoutSwitcher: false,
          lang: uiLang,
        })}
      </div>`;
  } else if (activeTab === 'roster') {
    bodyHtml = renderParentDailyRosterView(payload.dailyRoster, {
      selectedRound: rosterSelectedRound,
      filter: rosterFilter,
      lang: uiLang,
    });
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

  const syncLabel = getSyncStatusDisplay();
  const headerHtml = FAMILY_ID
    ? `
    <header class="pp-header">
      <div class="pp-header-top">
        <div class="pp-brand">
          ${renderAppLogoSvg(uiPrefs.appLogoStyle || DEFAULT_APP_LOGO_STYLE, { size: 42 })}
          <div>
            <h1>${en ? 'Parent Portal' : '保護者専用ポータル'}</h1>
            <p>${en ? 'Kazoku × KanjiStep' : 'かぞく×かんじステップ'}</p>
          </div>
        </div>
        <div class="pp-family-identity" data-testid="pp-family-identity" aria-label="${en ? 'Connected family space' : '接続中の家族スペース'}">
          <div class="pp-family-name-badge" data-testid="pp-header-family-name">
            <span class="pp-family-dot" aria-hidden="true"></span>
            <span>${escapeHtml(familyName || (en ? 'Family Space' : '家族スペース'))}</span>
          </div>
          <div class="pp-family-code-muted" data-testid="pp-header-family-code">${en ? 'Code' : 'コード'}: ${escapeHtml(FAMILY_ID)}</div>
        </div>
      </div>
      <div class="pp-header-bar">
        <div class="pp-header-sync-group">
          <span class="pp-sync-pill" data-testid="pp-sync-status">${renderAppIcon('sync', { size: 17 })} ${escapeHtml(syncLabel)}</span>
          <button type="button" class="mini-btn" data-action="pp-refresh-sync" data-testid="pp-refresh-sync" ${isRefreshingSync ? 'disabled' : ''}>${isRefreshingSync ? (en ? 'Syncing…' : '同期中…') : en ? 'Refresh' : '最新を取得'}</button>
          <button type="button" class="mini-btn" data-action="pp-open-community-feedback" data-testid="pp-community-feedback-btn">${en ? 'Feedback' : 'ご意見・ご要望'}</button>
          ${renderLanguageSwitcher({ lang: uiLang })}
        </div>
        <a class="btn btn-primary" href="${escapeHtml(getKidAppHref())}" style="text-decoration:none;" data-testid="pp-kid-link">${renderAppIcon('kid', { size: 18 })} ${en ? "Kid's Study App" : 'こども学習画面へ'}</a>
      </div>
    </header>`
    : `
    <header class="pp-header is-local">
      <div class="pp-brand">
        ${renderAppLogoSvg(uiPrefs.appLogoStyle || DEFAULT_APP_LOGO_STYLE, { size: 42 })}
        <div>
          <h1>${en ? 'Parent Portal' : '保護者専用ポータル'}</h1>
          <p>${
            en
              ? "Settings, kanji progress, and rewards separated from your child's study app (/)"
              : 'お子さまの学習画面（/）とは分離された設定・進捗確認ページです'
          }</p>
        </div>
      </div>
      <div class="pp-header-actions">
        <span class="pp-sync-pill" data-testid="pp-sync-status">${renderAppIcon('sync', { size: 17 })} ${escapeHtml(syncLabel)}</span>
        <button type="button" class="mini-btn" data-action="pp-refresh-sync" data-testid="pp-refresh-sync" ${isRefreshingSync ? 'disabled' : ''}>${isRefreshingSync ? (en ? 'Syncing…' : '同期中…') : en ? 'Refresh' : '最新を取得'}</button>
        <button type="button" class="mini-btn" data-action="pp-open-community-feedback" data-testid="pp-community-feedback-btn">${en ? 'Feedback' : 'ご意見・ご要望'}</button>
        ${renderLanguageSwitcher({ lang: uiLang })}
        <a class="btn btn-primary" href="${escapeHtml(getKidAppHref())}" style="text-decoration:none;" data-testid="pp-kid-link">${renderAppIcon('kid', { size: 18 })} ${en ? "Kid's Study App" : 'こども学習画面へ'}</a>
      </div>
    </header>`;

  const activeNavTrack = payload.preferences?.learningTrack || 'mext-elem';
  const isJlptNav = activeNavTrack === 'jlpt';
  const isSecNav = activeNavTrack === 'mext-sec';
  const navTrackBadgeEn = isSecNav
    ? payload.activeTrack?.levelShortEn || payload.preferences?.trackLevel || 'JH1'
    : isJlptNav
      ? `JLPT ${payload.preferences?.trackLevel || 'N5'}`
      : formatGradeShort(payload.preferences?.grade || 1, 'en');
  const navTrackBadgeJa = isSecNav
    ? payload.activeTrack?.levelShortJa || payload.preferences?.trackLevel || '中1'
    : isJlptNav
      ? `JLPT ${payload.preferences?.trackLevel || 'N5'}`
      : `小${payload.preferences?.grade || 1}`;
  const navCov =
    isSecNav && payload.trackKanjiCoverage?.['mext-sec']
      ? payload.trackKanjiCoverage['mext-sec']
      : isJlptNav && payload.trackKanjiCoverage?.jlpt
        ? payload.trackKanjiCoverage.jlpt
        : cov;
  const navWeakCount = navCov.totals.weakCount;
  const navTotalKanji = Number(navCov.totals.mextTotal || 1026).toLocaleString(en ? 'en-US' : 'ja-JP');

  rootEl.innerHTML = `
    ${headerHtml}

    <nav class="pp-nav-tabs" role="tablist" aria-label="${en ? 'Parent Portal Menu' : '保護者専用ポータルメニュー'}">
      <button type="button" role="tab" tabindex="${activeTab === 'settings' ? '0' : '-1'}" aria-selected="${activeTab === 'settings' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'settings' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="settings" data-testid="pp-tab-settings">
        <span>${renderAppIcon('settings', { size: 18 })} ${en ? (isJlptNav || isSecNav ? 'Course & Settings' : 'Grade & Settings') : isJlptNav || isSecNav ? 'コース・設定' : '学年・設定'}</span>
        <small>${escapeHtml(en ? `${navTrackBadgeEn} · Preferences` : `${navTrackBadgeJa}・環境設定`)}</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'progress' ? '0' : '-1'}" aria-selected="${activeTab === 'progress' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'progress' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="progress" data-testid="pp-tab-progress">
        <span>${renderAppIcon('chart', { size: 18 })} ${en ? 'Progress' : '学習進捗'}</span>
        <small>${en ? `Today ${payload.dailySessions?.sessionsCompletedToday || 0}/${payload.dailySessions?.limit || 4}` : `今日 ${payload.dailySessions?.sessionsCompletedToday || 0}/${payload.dailySessions?.limit || 4}回`}</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'roster' ? '0' : '-1'}" aria-selected="${activeTab === 'roster' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'roster' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="roster" data-testid="pp-tab-roster">
        <span>${renderAppIcon('list', { size: 18 })} ${en ? "Today's Roster" : 'きょうの問題'}</span>
        <small>${en ? `4 Rounds · Live` : `全4回・ライブ確認`}</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'kanji' ? '0' : '-1'}" aria-selected="${activeTab === 'kanji' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'kanji' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="kanji" data-testid="pp-tab-kanji">
        <span>${renderAppIcon('book', { size: 18 })} ${en ? 'Kanji List' : '漢字リスト'}</span>
        <small>${en ? `Weak ${navWeakCount} / ${navTotalKanji}` : `にがて ${navWeakCount}字 / 全${navTotalKanji}字`}</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'rewards' ? '0' : '-1'}" aria-selected="${activeTab === 'rewards' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'rewards' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="rewards" data-testid="pp-tab-rewards">
        <span>${renderAppIcon('gift', { size: 18 })} ${en ? 'Rewards' : 'ごほうび交換'}</span>
        <small>${payload.rewards?.coins || 0} ${en ? 'Coins' : 'コイン'}</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'calendar' ? '0' : '-1'}" aria-selected="${activeTab === 'calendar' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'calendar' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="calendar" data-testid="pp-tab-calendar">
        <span>${renderAppIcon('calendar', { size: 18 })} ${en ? 'Calendar' : 'カレンダー'}</span>
        <small>${en ? `Streak ${payload.streakCalendar?.stats?.currentStreak || 0}d` : `連続 ${payload.streakCalendar?.stats?.currentStreak || 0}日`}</small>
      </button>
      <button type="button" role="tab" tabindex="${activeTab === 'devices' ? '0' : '-1'}" aria-selected="${activeTab === 'devices' ? 'true' : 'false'}" class="pp-tab-btn ${activeTab === 'devices' ? 'active' : ''}" data-action="switch-pp-tab" data-tab="devices" data-testid="pp-tab-devices">
        <span>${renderAppIcon('qr', { size: 18 })} ${en ? 'iPad & QR' : 'iPad連携・QR'}</span>
        <small>${en ? 'Show / Scan QR' : 'QR表示・スキャン'}</small>
      </button>
    </nav>

    <main>${bodyHtml}</main>
    <footer class="site-version-footer" data-testid="site-version-footer">${escapeHtml(formatVersionFooterText({ lang: uiLang }))}</footer>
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
          lang: uiLang,
          onStatus: (msg) => {
            deviceScannerStatus = msg;
            const st = rootEl.querySelector('[data-testid="pp-scanner-status"]');
            if (st) st.textContent = msg;
          },
          onError: (msg) => {
            deviceScannerError = msg;
            telemetry.track({ event: 'client_health', code: 'qr_scan_fail' });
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
    const label = formatRewardTitle(item, uiLang);
    dispatchParentCommand(
      'add_parent_reward',
      { icon: item.icon, titleJa: item.titleJa, titleEn: item.titleEn, cost: item.cost },
      isEn() ? `Restored “${label}”!` : `「${label}」を元に戻しました！`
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
  const activeKanjiTrack = kanjiViewTrack || payload.preferences?.learningTrack || 'mext-elem';
  const gradeData =
    activeKanjiTrack === 'mext-sec' && payload.trackKanjiCoverage?.['mext-sec']
      ? payload.trackKanjiCoverage['mext-sec'].byLevel?.[kanjiViewSecLevel] ||
        payload.trackKanjiCoverage['mext-sec'].byLevel?.JH1
      : activeKanjiTrack === 'jlpt' && payload.trackKanjiCoverage?.jlpt
        ? payload.trackKanjiCoverage.jlpt.byLevel?.[kanjiViewLevel] ||
          payload.trackKanjiCoverage.jlpt.byLevel?.N5
        : payload.kanjiCoverage?.byGrade?.[kanjiGrade] || payload.kanjiCoverage?.byGrade?.[1];
  if (!gradeData) return;
  gridEl.innerHTML = renderKanjiTileGridInner(gradeData, {
    filter: kanjiFilter,
    searchQuery: kanjiSearchQuery,
    selectedChar: selectedKanjiChar,
    lang: uiLang,
  });
  const clearBtn = rootEl.querySelector('[data-testid="pk-search-clear"]');
  if (clearBtn) {
    clearBtn.hidden = !kanjiSearchQuery;
    clearBtn.closest('.pk-search-wrap')?.classList.toggle('has-query', Boolean(kanjiSearchQuery));
  }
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

  rootEl.querySelectorAll('[data-action="set-ui-lang"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.lang;
      if (!next || next === uiLang) return;
      uiLang = saveUiLang(next);
      // For a brand-new unsaved local session, align the initial default course with UI language
      // (English -> JLPT N5, Japanese -> MEXT Grade 1) in-place so cross-tab listeners stay bound.
      if (stateStore && !stateStore.hasSavedState() && !FAMILY_ID) {
        const defTrack = getDefaultLearningTrackForUiLang(uiLang);
        stateStore.resetUnsavedDefaults({
          defaultLearningTrack: defTrack.learningTrack,
          defaultTrackLevel: defTrack.trackLevel,
        });
        kanjiViewTrack = defTrack.learningTrack;
        if (defTrack.learningTrack === 'jlpt') kanjiViewLevel = defTrack.trackLevel;
        else kanjiGrade = Number(defTrack.trackLevel) || 1;
      }
      clearFeedback();
      render({ preserveScroll: true });
    });
  });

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
        setToast(isEn() ? "Loaded your child's latest study progress." : 'お子さまの最新学習データを読み込みました。');
      } else {
        clearFeedback();
        errorMessage = isEn()
          ? 'Could not fetch latest data. Please check your internet connection.'
          : '最新データの取得に失敗しました。通信状況をご確認ください。';
      }
    } catch {
      isRefreshingSync = false;
      clearFeedback();
      errorMessage = isEn()
        ? 'Could not fetch latest data. Please check your internet connection.'
        : '最新データの取得に失敗しました。通信状況をご確認ください。';
    }
    render();
  });

  rootEl.querySelectorAll('[data-action="jump-kanji-grade"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      kanjiViewTrack = 'mext-elem';
      kanjiGrade = Number(btn.dataset.grade) || 1;
      kanjiFilter = 'all';
      kanjiSearchQuery = '';
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      activeTab = 'kanji';
      render({ preserveScroll: false });
    });
  });

  rootEl.querySelectorAll('[data-action="jump-kanji-level"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tr = btn.dataset.trackId === 'mext-sec' ? 'mext-sec' : 'jlpt';
      kanjiViewTrack = tr;
      if (tr === 'mext-sec') {
        kanjiViewSecLevel = btn.dataset.level || 'JH1';
      } else {
        kanjiViewLevel = btn.dataset.level || 'N5';
      }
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
      const tr =
        btn.dataset.trackId === 'mext-sec'
          ? 'mext-sec'
          : btn.dataset.trackId === 'jlpt'
            ? 'jlpt'
            : 'mext-elem';
      kanjiViewTrack = tr;
      if (tr === 'mext-sec') {
        kanjiViewSecLevel = btn.dataset.level || kanjiViewSecLevel || 'JH1';
      } else if (tr === 'jlpt') {
        kanjiViewLevel = btn.dataset.level || kanjiViewLevel || 'N5';
      } else {
        kanjiGrade = Number(btn.dataset.grade) || 1;
      }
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
      kanjiViewTrack = 'mext-elem';
      kanjiGrade = Number(btn.dataset.grade) || 1;
      kanjiSearchQuery = '';
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pk-select-level"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tr = btn.dataset.trackId === 'mext-sec' ? 'mext-sec' : 'jlpt';
      kanjiViewTrack = tr;
      if (tr === 'mext-sec') {
        kanjiViewSecLevel = btn.dataset.level || 'JH1';
      } else {
        kanjiViewLevel = btn.dataset.level || 'N5';
      }
      kanjiSearchQuery = '';
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      render();
    });
  });

  rootEl.querySelectorAll('[data-action="pp-switch-kanji-track"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.trackId;
      const nextTrack = raw === 'mext-sec' ? 'mext-sec' : raw === 'jlpt' ? 'jlpt' : 'mext-elem';
      kanjiViewTrack = nextTrack;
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

  rootEl.querySelectorAll('[data-action="pr-select-round"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.round;
      rosterSelectedRound = raw === 'all' ? 'all' : Number(raw) || 'active';
      render({ preserveScroll: true });
    });
  });

  rootEl.querySelectorAll('[data-action="pr-filter"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rosterFilter = btn.dataset.filter || 'all';
      render({ preserveScroll: true });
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
      telemetry.track({ event: 'engagement_action', feature: 'reward_redeemed', variant: 'none' });
      dispatchParentCommand(
        'redeem_reward',
        { rewardId: btn.dataset.rewardId },
        isEn() ? 'Reward redeemed!' : 'ごほうびと交換しました！'
      );
    });
  });

  rootEl.querySelectorAll('[data-action="pp-redeem-wardrobe-ticket"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dispatchParentCommand(
        'redeem_wardrobe_ticket',
        {},
        isEn() ? 'Issued 1 Mascot Dress-Up Ticket!' : 'マスコットきせかえチケットを1まい発行しました！'
      );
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
      const targetTitle = target ? formatRewardTitle(target, uiLang) : '';
      const msg = target
        ? isEn()
          ? `Deleted “${targetTitle}”.`
          : `「${targetTitle}」を削除しました。`
        : isEn()
          ? 'Reward deleted.'
          : 'ごほうびを削除しました。';
      dispatchParentCommand('remove_parent_reward', { rewardId }, msg, { undoReward });
    });
  });

  rootEl.querySelector('[data-action="pp-add-reward"]')?.addEventListener('submit', (e) => {
    e.preventDefault();
    const form = e.currentTarget;
    const icon = form.elements.icon?.value || '🎁';
    const titleInput = form.elements.titleJa?.value?.trim() || '';
    const cost = Number(form.elements.cost?.value);
    if (!titleInput || !Number.isFinite(cost) || cost <= 0) {
      clearFeedback();
      errorMessage = isEn()
        ? 'Please enter a reward name and a coin cost of at least 1.'
        : 'ごほうびの名前と1以上のコイン枚数を入力してください。';
      render();
      return;
    }
    dispatchParentCommand(
      'add_parent_reward',
      { icon, titleJa: titleInput, titleEn: isEn() ? titleInput : '', cost },
      isEn() ? `Added “${titleInput}”!` : `「${titleInput}」を追加しました！`
    );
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

  rootEl.querySelectorAll('[data-action="pp-select-track"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.trackId;
      const trackId = raw === 'mext-sec' ? 'mext-sec' : raw === 'jlpt' ? 'jlpt' : 'mext-elem';
      const curState = stateStore.getState();
      const targetLevel =
        trackId === 'mext-sec'
          ? curState?.learningTrack === 'mext-sec' && curState?.trackLevel
            ? curState.trackLevel
            : kanjiViewSecLevel || 'JH1'
          : trackId === 'jlpt'
            ? curState?.learningTrack === 'jlpt' && curState?.trackLevel
              ? curState.trackLevel
              : kanjiViewLevel || 'N5'
            : curState?.learningTrack === 'mext-elem' && curState?.grade
              ? String(curState.grade)
              : String(kanjiGrade || 1);
      kanjiViewTrack = trackId;
      if (trackId === 'mext-sec') kanjiViewSecLevel = targetLevel;
      else if (trackId === 'jlpt') kanjiViewLevel = targetLevel;
      else kanjiGrade = Number(targetLevel) || 1;
      kanjiSearchQuery = '';
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      const secLabelJa = targetLevel === 'HS' ? '高校' : `中${targetLevel.slice(2)}`;
      dispatchParentCommand(
        'select_learning_track',
        { trackId, level: targetLevel },
        isEn()
          ? trackId === 'mext-sec'
            ? `Switched to Middle & High School Jōyō (${targetLevel}).`
            : trackId === 'jlpt'
              ? `Switched to JLPT ${targetLevel} Track (synced to Kid's Study App).`
              : `Switched to MEXT Grade ${targetLevel} (synced to Kid's Study App).`
          : trackId === 'mext-sec'
            ? `中学・高校 常用漢字コース（${secLabelJa}）に切り替えました（学習画面に反映済み）。`
            : trackId === 'jlpt'
              ? `JLPT ${targetLevel} コースに切り替えました（学習画面に反映済み）。`
              : `日本の小学校（小学${targetLevel}年生）に切り替えました（学習画面に反映済み）。`
      );
    });
  });

  rootEl.querySelectorAll('[data-action="pp-select-track-level"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = btn.dataset.trackId;
      const trackId = raw === 'mext-sec' ? 'mext-sec' : raw === 'jlpt' ? 'jlpt' : 'mext-elem';
      const lv = btn.dataset.level || (trackId === 'mext-sec' ? 'JH1' : 'N5');
      kanjiViewTrack = trackId;
      if (trackId === 'mext-sec') kanjiViewSecLevel = lv;
      else kanjiViewLevel = lv;
      kanjiSearchQuery = '';
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      const secLabelJa = lv === 'HS' ? '高校・常用' : `中学${lv.slice(2)}年`;
      dispatchParentCommand(
        'select_learning_track',
        { trackId, level: lv },
        isEn()
          ? trackId === 'mext-sec'
            ? `Switched to Secondary Jōyō ${lv} (synced to Study App).`
            : `Switched to JLPT ${lv} (synced to Kid's Study App).`
          : trackId === 'mext-sec'
            ? `${secLabelJa}（常用漢字）に変更しました（学習画面に反映済み）。`
            : `JLPT ${lv} に変更しました（学習画面に反映済み）。`
      );
    });
  });

  rootEl.querySelector('[data-action="pp-toggle-en-card-hint"]')?.addEventListener('click', () => {
    const cur = Boolean(stateStore.getState()?.showEnglishHintOnCard);
    dispatchParentCommand(
      'set_english_card_hint',
      { enabled: !cur },
      isEn()
        ? !cur
          ? 'English meaning gloss turned ON for Kid cards.'
          : 'English meaning gloss turned OFF for Kid cards.'
        : !cur
          ? '問題カードの英語ヒント常時表示をオンにしました。'
          : '問題カードの英語ヒント常時表示をオフにしました。'
    );
  });

  rootEl.querySelectorAll('[data-action="pp-select-grade"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const g = Number(btn.dataset.grade);
      kanjiViewTrack = 'mext-elem';
      kanjiGrade = g;
      kanjiSearchQuery = '';
      selectedKanjiChar = null;
      selectedKanjiSection = null;
      dispatchParentCommand(
        'select_grade',
        { grade: g },
        isEn()
          ? `Switched to Grade ${g} (synced to Kid's Study App).`
          : `小学${g}年生に変更しました（学習画面に反映済み）。`
      );
    });
  });

  rootEl.querySelectorAll('[data-action="pp-set-hand"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const hand = btn.dataset.hand === 'left' ? 'left' : 'right';
      dispatchParentCommand(
        'set_hand_preference',
        { handPreference: hand },
        isEn()
          ? hand === 'left'
            ? 'Switched to Left-Handed layout.'
            : 'Switched to Right-Handed layout.'
          : hand === 'left'
            ? '左ききモードに変更しました。'
            : '右ききモードに変更しました。'
      );
    });
  });

  rootEl.querySelectorAll('[data-action="pp-set-companion"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.companion || 'none';
      const label = formatMascotName(mode, uiPrefs, uiLang);
      if (mode === 'cat' || mode === 'corgi' || mode === 'none') {
        telemetry.track({ event: 'engagement_action', feature: 'companion_change', variant: mode });
      }
      dispatchParentCommand(
        'set_companion_mode',
        { companionMode: mode },
        isEn()
          ? `Mascot set to “${label}” (synced to Kid's Study App).`
          : `マスコットを「${label}」に設定しました（お子さま画面に反映済み）。`
      );
    });
  });

  rootEl.querySelector('[data-action="pp-toggle-lower-grades"]')?.addEventListener('click', () => {
    const curState = stateStore.getState();
    const cur = curState?.includeLowerGrades !== false;
    const isCustomTrack = curState?.learningTrack === 'jlpt' || curState?.learningTrack === 'mext-sec';
    dispatchParentCommand(
      'set_include_lower_grades',
      { includeLowerGrades: !cur },
      isEn()
        ? !cur
          ? isCustomTrack
            ? 'Prior-Level Review Mix turned ON.'
            : 'Lower-Grade Review Mix turned ON.'
          : isCustomTrack
            ? 'Switched to Selected Level Only.'
            : 'Switched to Selected Grade Only.'
        : !cur
          ? isCustomTrack
            ? '前レベルの復習ミックスをオンにしました。'
            : '下の学年の復習ミックスをオンにしました。'
          : isCustomTrack
            ? '選択レベルのみの出題に切り替えました。'
            : '選択学年のみの出題に切り替えました。'
    );
  });

  rootEl.querySelector('[data-action="pp-toggle-pencil"]')?.addEventListener('click', () => {
    const cur = Boolean(stateStore.getState()?.pencilOnly);
    dispatchParentCommand(
      'set_pencil_only',
      { pencilOnly: !cur },
      isEn()
        ? !cur
          ? 'Apple Pencil Only mode turned ON.'
          : 'Switched to Finger + Apple Pencil mode.'
        : !cur
          ? 'Apple Pencil専用モードをオンにしました。'
          : '指＋Pencil許可に変更しました。'
    );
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

  rootEl.querySelector('[data-action="pp-toggle-analytics"]')?.addEventListener('click', () => {
    const nextEnabled = uiPrefs.analyticsEnabled === false;
    void saveAnalyticsEnabledPreference(nextEnabled);
  });

  rootEl.querySelectorAll('[data-action="pp-set-event-mode"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = sanitizeEventMode(btn.dataset.eventMode, DEFAULT_EVENT_MODE);
      const ev = mode !== 'auto' && mode !== 'off' ? getSeasonalEventById(mode) : null;
      if (ev) previewSeasonalEventId = ev.id;
      const evLabels = getSeasonalEventLabels(ev, uiLang);
      const msg = isEn()
        ? mode === 'auto'
          ? 'Event Mode set to Auto (Follow Calendar).'
          : mode === 'off'
            ? 'Event Mode turned OFF (Default Theme).'
            : `Home Screen pinned to “${evLabels.label || mode}” theme!`
        : mode === 'auto'
          ? 'イベントモードを「自動（時期に合わせる）」に設定しました。'
          : mode === 'off'
            ? 'イベントモードをオフ（通常デザイン）にしました。'
            : `ホーム画面を「${ev?.labelJa || mode}」モードに切り替えました！`;
      telemetry.track({
        event: 'engagement_action',
        feature: 'theme_change',
        variant: mode === 'auto' ? 'auto' : mode === 'off' ? 'off' : 'seasonal',
      });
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
    void copyTextWithToast(getKidAppFullUrl(), isEn() ? "Kid's iPad URL" : 'こども用iPadのURL', 'kid-url');
  });

  rootEl.querySelector('[data-action="pp-copy-parent-url"]')?.addEventListener('click', () => {
    void copyTextWithToast(getParentAppFullUrl(), isEn() ? 'Parent Portal URL' : '保護者専用ポータルのURL', 'parent-url');
  });

  rootEl.querySelector('[data-action="pp-copy-family-id"]')?.addEventListener('click', () => {
    if (FAMILY_ID) void copyTextWithToast(FAMILY_ID, isEn() ? 'Family Code' : '家族コード', 'family-id');
  });

  rootEl.querySelector('[data-action="pp-copy-scanned-kid-url"]')?.addEventListener('click', () => {
    if (scannedDeviceTarget?.kidUrl) {
      void copyTextWithToast(
        scannedDeviceTarget.kidUrl,
        isEn() ? 'Scanned Kid URL' : '読み取ったこども用URL',
        'scanned-kid-url'
      );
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
      deviceScannerStatus = isEn() ? 'Preparing camera…' : 'カメラを準備中…';
    }
    render();
  });
}

let listenersBound = false;

async function initAuthorizedPortal() {
  const defaultTrack = getDefaultLearningTrackForUiLang(uiLang);
  stateStore = createLocalStateStore({
    familyId: FAMILY_ID,
    defaultLearningTrack: defaultTrack.learningTrack,
    defaultTrackLevel: defaultTrack.trackLevel,
  });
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
      errorMessage = isEn()
        ? "New study progress was synced from your child's device. Latest data loaded — please retry your action if needed."
        : 'お子さま側で新しい学習記録が更新されました。最新データを読み込みましたので、必要に応じて再度操作してください。';
      render();
    },
    onSynced: ({ updatedAt }) => {
      syncUpdatedAtIso = updatedAt || new Date().toISOString();
    },
  });
  const syncKanjiCursorFromState = () => {
    const st = stateStore.getState();
    if (!HAS_DEEP_LINK_GRADE && (!st?.learningTrack || st.learningTrack === 'mext-elem')) {
      kanjiGrade = st?.grade || 1;
    }
    if (st?.learningTrack === 'mext-sec' && st?.trackLevel) {
      kanjiViewSecLevel = st.trackLevel;
    } else if (st?.learningTrack === 'jlpt' && st?.trackLevel) {
      kanjiViewLevel = st.trackLevel;
    }
  };
  syncKanjiCursorFromState();
  await Promise.all([pullSharedLearnerSync(), fetchUiPreferences()]);
  syncKanjiCursorFromState();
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
        const cleanParams = new URLSearchParams(window.location.search);
        cleanParams.delete('k');
        const remainingQs = cleanParams.toString();
        const cleanUrl = `${window.location.pathname}${remainingQs ? `?${remainingQs}` : ''}${window.location.hash || ''}`;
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
  telemetry.setEnabled(uiPrefs.analyticsEnabled !== false);
  telemetry.track({
    event: 'funnel_step',
    step: 'parent_open',
    uiLang: uiLang === 'en' ? 'en' : 'ja',
    deviceClass: detectDeviceClass(),
  });
}

subscribeUiLangCrossTab((nextLang) => {
  if (nextLang !== uiLang) {
    uiLang = nextLang;
    render({ preserveScroll: true });
  }
});

void boot();
