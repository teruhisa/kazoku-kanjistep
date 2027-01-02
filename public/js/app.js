/**
 * Declarative SDUI Client (`uibuilder.v1`) for Elementary Kanji Learner (MEXT G1–G6).
 *
 * Runs the pure isomorphic domain engine + `buildSduiPayload` directly in the browser:
 *  - Normal `/` mode: persists learner progress in `localStorage` via `createLocalStateStore`.
 *  - `embed=1` / `preview=1` mode: runs strictly in memory via `createMemoryStateStore`
 *    (100% isolated from `localStorage` and sibling `/prototypes` iframes).
 */

import { KanjiCanvasPad } from './canvasPad.js';
import { KanjiStrokeAnimator } from './strokeAnimator.js';
import { createKanjiAudioPlayer } from './audioPlayer.js';
import { createLocalStateStore, createMemoryStateStore } from './clientStateStore.js';
import { buildCardSessionKey, shouldClearLocalCardDrafts } from './cardDraftSync.js';
import { buildAutoAdvanceKey, createAutoAdvanceController } from './autoAdvanceTimer.js';
import {
  applyCoinEarnAnimation,
  clearCoinEarnVisuals,
  createCoinEarnAnimator,
} from './coinEarnAnimator.js';
import {
  applyRewardSpendCountAnimation,
  createRewardRedemptionAnimator,
  stopRewardSpendCountAnimation,
} from './rewardRedemptionAnimator.js';
import {
  applyHanamaruAnimation,
  buildHanamaruCompletionKey,
  clearHanamaruAnimation,
  createHanamaruStampAnimator,
  renderHanamaruStampMarkup,
} from './hanamaruStamp.js';
import { createFeedbackOverlay } from './feedbackOverlay.js';
import { renderCompanionMascotSvg, renderCompanionMiniIconSvg, renderCompanionStampSvg } from './companionMascot.js';
import { renderAppIcon } from './appIcons.js';
import { renderCoinIconMarkup } from './coinIcon.js';
import { renderAppLogoSvg } from './appLogo.js';
import {
  getSeasonalCompanionGreeting,
  renderSeasonalHeroCorner,
  renderSeasonalTopBanner,
} from './seasonalDecor.js';
import { createLearnerSyncClient } from './learnerSyncClient.js';
import { createTelemetryClient, detectDeviceClass } from './telemetryClient.js';
import {
  bucketCardsDone,
  bucketCleanRate,
  bucketDurationMs,
  bucketStrokeDelta,
} from '../../src/domain/analyticsSchema.js';
import { buildFamilyApiBase, parseFamilyRoute } from '../../src/domain/familySpace.js';
import { formatVersionFooterText } from '../../src/data/buildVersion.js';
import { isValidEventMode, resolveSeasonalEvent } from '../../src/domain/seasonalEvents.js';
import { sanitizeUiPreferences } from '../../src/domain/uiPreferences.js';
import { createParentGateChallenge, renderRewardsHubDrawer } from './rewardsHubDrawer.js';
import {
  buildTalkToParentsCardContent,
  renderStudentRewardsDrawer,
} from './studentRewardsView.js';
import { renderKidWardrobePage } from './kidWardrobeView.js';
import { localizeErrorMessageJa } from './uiErrorMessages.js';
import { clampElementaryGrade } from '../../src/domain/curriculum.js';
import { extractLeadingWritingParticle } from '../../src/domain/furiganaTokenizer.js';
import { renderGradeAwareUiJaHtml } from '../../src/domain/uiFurigana.js';
import { evaluateKanjiHandwriting } from '../../src/domain/strokeMatcher.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { toLocalDateKey } from '../../src/domain/streakCalendar.js';
import { containsRomaji, romajiToHiragana } from '../../src/domain/romajiConverter.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import {
  DEFAULT_DESIGN_CANDIDATE_SLUG,
  getCandidateBySlug,
  isFinalistSlug,
} from '../../src/data/designCandidates.js';

const urlParams = new URLSearchParams(window.location.search);
const FAMILY_ROUTE = parseFamilyRoute(window.location.pathname, window.location.search);
const FAMILY_ID = FAMILY_ROUTE.familyId;
const INITIAL_WARDROBE_ROUTE =
  FAMILY_ROUTE.role === 'wardrobe' || /^\/wardrobe\/?$/.test(window.location.pathname);
const FAMILY_API_BASE = buildFamilyApiBase(FAMILY_ID);
const LAST_FAMILY_STORAGE_KEY = 'jyouyou_kanji_learner.lastFamily.v1';
const EMBED_MODE = urlParams.get('embed') === '1';
const PREVIEW_MODE = urlParams.get('preview') === '1';
const BUILDER_MODE = urlParams.get('builder') === '1';
const RAW_URL_EVENT = urlParams.get('event');
const URL_EVENT_PREVIEW = RAW_URL_EVENT && isValidEventMode(RAW_URL_EVENT) ? RAW_URL_EVENT : null;

function getActiveHomeSeasonalEvent() {
  if (EMBED_MODE) return null;
  const effectiveMode = URL_EVENT_PREVIEW || uiPrefs.eventMode || 'auto';
  return resolveSeasonalEvent({
    dateKey: toLocalDateKey(),
    eventMode: effectiveMode,
  });
}
const ISOLATED_MODE = EMBED_MODE || PREVIEW_MODE;
const LOCKED_DESIGN = urlParams.get('design') || null;
const INITIAL_GRADE_OVERRIDE = urlParams.get('grade');
const INITIAL_MODE_OVERRIDE = urlParams.get('mode');

if (EMBED_MODE) {
  document.body.classList.add('embed-mode');
}
document.body.dataset.builder = BUILDER_MODE ? '1' : '0';

const rootEl = document.getElementById('app');
const feedbackRootEl = document.getElementById('feedback-root');

let stateStore = null;
let feedbackOverlay = null;
let feedbackBadgeState = { activeCount: 0, totalCount: 0, hasUpdateReady: false, isOpen: false };
let currentPayload = null;
let bankDrawerOpen = false;
let bankDrawerReturnFocus = 'learning-bank-toggle';
let rewardsHubOpen = false;
let rewardsHubTab = 'rewards';
let rewardsHubReturnFocus = 'rewards-hub-toggle';
let studentRewardsOpen = false;
let selectedStudentRewardId = null;
let wardrobePreviewCostumeId = null;
let wardrobePreviewMood = 'study';
let wardrobeStatusMessage = '';
let studentRewardsReturnFocus = 'open-rewards-from-complete';
let drawerJustOpened = false;
let parentUnlocked = false;
let parentGate = createParentGateChallenge();
let parentGateError = null;
let rewardStatusMessage = null;
let rewardErrorMessage = null;
let calendarYear = null;
let calendarMonth = null;
let inlineErrorMessage = null;
let teacherOverlayHidden = false;
let autoAdvanceRafId = null;
const UI_PREFS_STORAGE_KEY = FAMILY_ID
  ? `jyouyou_kanji_learner.uiPrefs.v1:${FAMILY_ID}`
  : 'jyouyou_kanji_learner.uiPrefs.v1';

function readCachedUiPrefs() {
  try {
    const raw = window.localStorage?.getItem(UI_PREFS_STORAGE_KEY);
    if (raw) return sanitizeUiPreferences(JSON.parse(raw));
  } catch {
    // ignore storage errors
  }
  return sanitizeUiPreferences(null);
}

let uiPrefs = readCachedUiPrefs();
let firstCardTracked = false;
let currentCardShownAtMs = Date.now();
let lastTrackedCardKey = '';

const telemetry = createTelemetryClient({
  enabled: !ISOLATED_MODE && uiPrefs.analyticsEnabled !== false,
});

function mapPointerToInputType(raw) {
  if (raw === 'pen') return 'pencil';
  if (raw === 'touch') return 'touch';
  if (raw === 'mouse') return 'mouse';
  return 'unknown';
}

function resolveCardHintKind(attempt) {
  const hasEn = Boolean(attempt?.hintActive);
  const hasChoice = Boolean(attempt?.choiceHintActive);
  if (hasEn && hasChoice) return 'both';
  if (hasEn) return 'en';
  if (hasChoice) return 'choice';
  return 'none';
}

function trackCardTimerIfChanged(payload) {
  const key = buildCardSessionKey(payload);
  if (key && key !== lastTrackedCardKey) {
    lastTrackedCardKey = key;
    currentCardShownAtMs = Date.now();
  }
}

function renderCoin(size = 18, className = '') {
  return renderCoinIconMarkup(uiPrefs.coinIconStyle, { size, className });
}

async function refreshUiPreferencesFromServer() {
  if (ISOLATED_MODE) return;
  try {
    const res = await fetch(`${FAMILY_API_BASE}/ui-preferences`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (!data?.preferences) return;
    const nextPrefs = sanitizeUiPreferences(data.preferences);
    const changed =
      nextPrefs.coinIconStyle !== uiPrefs.coinIconStyle ||
      nextPrefs.appLogoStyle !== uiPrefs.appLogoStyle ||
      nextPrefs.parentKanjiLayout !== uiPrefs.parentKanjiLayout ||
      nextPrefs.homeLayout !== uiPrefs.homeLayout ||
      nextPrefs.corgiName !== uiPrefs.corgiName ||
      nextPrefs.catName !== uiPrefs.catName ||
      nextPrefs.eventMode !== uiPrefs.eventMode ||
      nextPrefs.analyticsEnabled !== uiPrefs.analyticsEnabled;
    uiPrefs = nextPrefs;
    telemetry.setEnabled(!ISOLATED_MODE && uiPrefs.analyticsEnabled !== false);
    try {
      window.localStorage?.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(uiPrefs));
    } catch {
      // ignore
    }
    if (changed && currentPayload) {
      snapshotCurrentPadStrokes();
      snapshotReadingDraft();
      render(currentPayload);
    }
  } catch {
    // offline fallback
  }
}

function adoptRemoteSyncedState(remoteState, { isInitialPull = false } = {}) {
  if (!stateStore || !remoteState) return;
  const adopted = stateStore.setState(remoteState);
  const nextPayload = buildSduiPayload(adopted);
  const clearDrafts = shouldClearLocalCardDrafts(currentPayload, nextPayload);
  if (clearDrafts) {
    audioPlayer.stop();
    disarmGiveUp();
    clearTouchRejectedNotice();
    activeStrokeCharIdx = 0;
    tracePracticeMessage = null;
    resetWritingCardState();
    clearReadingDraft();
  } else if (currentPayload) {
    snapshotCurrentPadStrokes();
    snapshotReadingDraft();
  }
  render(nextPayload, {
    forceClearDrafts: clearDrafts,
    resetCoinAnimation: Boolean(isInitialPull),
  });
}

const learnerSyncClient = createLearnerSyncClient({
  storage: resolveBrowserLocalStorage(),
  familyId: FAMILY_ID,
  getLocalState: () => stateStore?.getState() || null,
  hasLocalSavedState: () => Boolean(stateStore?.hasSavedState?.()),
  onRemoteState: (remoteState, meta) =>
    adoptRemoteSyncedState(remoteState, { isInitialPull: Boolean(meta?.isInitialPull) }),
  onConflictState: (remoteState) => adoptRemoteSyncedState(remoteState),
  onConflictRecovered: () => telemetry.track({ event: 'client_health', code: 'sync_409_recovered' }),
});

function pullLearnerSyncFromServer({ allowInitialAdopt = false } = {}) {
  if (ISOLATED_MODE || !stateStore) return Promise.resolve();
  return allowInitialAdopt
    ? learnerSyncClient.ensureInitialPull({ allowInitialSeed: true })
    : learnerSyncClient.pull({ allowInitialSeed: false });
}

function pushLearnerSyncInBackground(nextState) {
  if (ISOLATED_MODE || !nextState) return;
  learnerSyncClient.push(nextState);
}

function stopAutoAdvanceRaf() {
  if (autoAdvanceRafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(autoAdvanceRafId);
  }
  autoAdvanceRafId = null;
}

function applyAutoAdvanceRingVisual(bar, ratio, remainingSeconds) {
  if (!bar) return;
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const arcEl = bar.querySelector('[data-testid="auto-advance-fill"]');
  if (arcEl) {
    arcEl.style.strokeDashoffset = String(Number(((1 - clamped) * 100).toFixed(2)));
  }
  const markerEl = bar.querySelector('[data-testid="auto-advance-marker"]');
  if (markerEl) {
    const angleDeg = Number(((1 - clamped) * 360).toFixed(2));
    markerEl.style.transform = `rotate(${angleDeg}deg)`;
  }
  const digitEl = bar.querySelector('[data-testid="auto-advance-ring-digit"]');
  if (digitEl && Number.isFinite(remainingSeconds)) {
    digitEl.textContent = String(Math.max(0, remainingSeconds));
  }
}

function startAutoAdvanceRaf() {
  stopAutoAdvanceRaf();
  if (typeof requestAnimationFrame !== 'function') return;
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion) return;
  const tick = () => {
    const bar = rootEl?.querySelector('[data-testid="auto-advance-bar"]');
    const snap = autoAdvanceController.getSnapshot();
    if (!bar || snap.status !== 'running') {
      autoAdvanceRafId = null;
      return;
    }
    const smoothRatio = autoAdvanceController.getSmoothProgressRatio();
    applyAutoAdvanceRingVisual(bar, smoothRatio, snap.remainingSeconds);
    autoAdvanceRafId = requestAnimationFrame(tick);
  };
  autoAdvanceRafId = requestAnimationFrame(tick);
}
let activePads = []; // KanjiCanvasPad[]
let activeAnimators = []; // KanjiStrokeAnimator[]
let strokeSequenceTimerId = null;
let strokeSequenceToken = 0;
let petCheerTimerId = null;
let padSessionKey = null; // session-scoped card key to preserve strokes only on same active attempt
let cachedBoxStrokes = []; // preserved raw stroke arrays across in-item re-renders
let readingDraftKey = null; // session-scoped card key to preserve typed reading only on same active attempt
let cachedReadingDraft = '';
let isRendering = false;
let lastAutoAdvanceAnnouncementKey = null;
let lastAutoAdvanceAnnouncementStatus = null;
let giveUpArmed = false;
let giveUpArmTimerId = null;
let touchRejectedBannerVisible = false;
let touchRejectedTimerId = null;
let activeStrokeCharIdx = 0;
let tracePracticeMessage = null;
let mobileOrderBarOpen = false;

const coinEarnAnimator = createCoinEarnAnimator({
  onExpire: () => {
    clearCoinEarnVisuals(rootEl);
  },
});

const rewardRedemptionAnimator = createRewardRedemptionAnimator({
  onExpire: () => {
    stopRewardSpendCountAnimation();
    if (currentPayload && studentRewardsOpen) {
      render(currentPayload);
    }
  },
});

let studentRewardsPollTimerId = null;

function stopStudentRewardsSyncPolling() {
  if (studentRewardsPollTimerId !== null) {
    clearInterval(studentRewardsPollTimerId);
    studentRewardsPollTimerId = null;
  }
}

function clearStudentRewardsOpenState() {
  studentRewardsOpen = false;
  stopStudentRewardsSyncPolling();
}

function startStudentRewardsSyncPolling() {
  stopStudentRewardsSyncPolling();
  if (ISOLATED_MODE || EMBED_MODE || document.visibilityState === 'hidden') return;
  studentRewardsPollTimerId = setInterval(() => {
    if (!studentRewardsOpen) {
      stopStudentRewardsSyncPolling();
      return;
    }
    if (document.visibilityState === 'hidden') return;
    void pullLearnerSyncFromServer({ allowInitialAdopt: false });
  }, 2500);
}

const hanamaruAnimator = createHanamaruStampAnimator({
  onExpire: () => {
    clearHanamaruAnimation(rootEl);
  },
});

function resolveBrowserLocalStorage() {
  if (ISOLATED_MODE) return null;
  try {
    return globalThis.localStorage || null;
  } catch {
    return null;
  }
}

const audioPlayer = createKanjiAudioPlayer({
  storage: resolveBrowserLocalStorage(),
  onFallbackTts: () => telemetry.track({ event: 'client_health', code: 'audio_mp3_fallback_tts' }),
});

function getListenButtonTitle(isMasked, soundOn) {
  if (!soundOn) {
    return 'おとが オフです（上の おとボタン を おすと オンになるよ）';
  }
  return isMasked
    ? 'ぶんを きく（れんしゅうのかんじは チャイム♪）'
    : 'ぶんを きく';
}

audioPlayer.subscribe(({ soundEnabled, isSpeaking }) => {
  const soundBtn = rootEl?.querySelector('[data-testid="sound-toggle-btn"]');
  if (soundBtn) {
    soundBtn.setAttribute('aria-pressed', soundEnabled ? 'true' : 'false');
    soundBtn.setAttribute('aria-label', soundEnabled ? 'おとを オフにする' : 'おとを オンにする');
    soundBtn.innerHTML = renderAppIcon(soundEnabled ? 'sound-on' : 'sound-off', { size: 22 });
    soundBtn.title = soundEnabled
      ? 'おと・チャイム：オン（おすと オフ）'
      : 'おと・チャイム：オフ（おすと オン）';
  }
  const listenBtn = rootEl?.querySelector('[data-testid="listen-sentence-btn"]');
  if (listenBtn) {
    const speaking = Boolean(isSpeaking);
    const isMasked = listenBtn.dataset.audioMasked === 'true';
    const title = getListenButtonTitle(isMasked, soundEnabled);
    listenBtn.classList.toggle('is-speaking', speaking);
    listenBtn.setAttribute('aria-pressed', speaking ? 'true' : 'false');
    listenBtn.setAttribute('aria-busy', speaking ? 'true' : 'false');
    listenBtn.classList.toggle('is-muted', !soundEnabled);
    listenBtn.title = title;
    listenBtn.setAttribute('aria-label', title);
    const iconHtml = renderAppIcon(soundEnabled ? 'sound-on' : 'sound-off', { size: 18 });
    listenBtn.innerHTML = isMasked ? `${iconHtml} きく ♪` : `${iconHtml} きく`;
  }
});

function isAutoAdvanceBlocked() {
  return Boolean(
    (!EMBED_MODE && currentPayload?.activeView === 'home') ||
      bankDrawerOpen ||
      rewardsHubOpen ||
      studentRewardsOpen ||
      feedbackOverlay?.isOpen() ||
      document.visibilityState === 'hidden'
  );
}

const autoAdvanceController = createAutoAdvanceController({
  storage: resolveBrowserLocalStorage(),
  isBlocked: isAutoAdvanceBlocked,
  onChange: () => {
    if (!isRendering) {
      syncAutoAdvanceUiInPlace();
    }
  },
  onAdvance: (firedKey) => {
    if (isAutoAdvanceBlocked()) return false;
    const currentKey = buildAutoAdvanceKey(currentPayload);
    if (!currentKey || currentKey !== firedKey) return false;
    return dispatchCommand('next_item', {}, { focusTarget: 'reading-input-end' });
  },
});

const SESSION_RESET_COMMANDS = new Set([
  'select_grade',
  'select_learning_track',
  'set_mode',
  'set_session_order',
  'toggle_split_flip',
  'start_session',
  'start_next_session',
  'start_reinforcement',
  'practice_bank_item',
  'start_previous_review',
  'give_up',
  'skip_item',
  'next_item',
  'reset_progress',
]);

function disarmGiveUp() {
  giveUpArmed = false;
  if (giveUpArmTimerId !== null) {
    clearTimeout(giveUpArmTimerId);
    giveUpArmTimerId = null;
  }
}

function clearTouchRejectedNotice() {
  touchRejectedBannerVisible = false;
  if (touchRejectedTimerId !== null) {
    clearTimeout(touchRejectedTimerId);
    touchRejectedTimerId = null;
  }
}

function syncGiveUpButtonInPlace() {
  const btn = rootEl.querySelector('[data-testid="giveup-btn"]');
  if (!btn) return;
  const isWriting = currentPayload?.card?.mode === 'writing';
  btn.dataset.giveupArmed = giveUpArmed ? 'true' : 'false';
  btn.classList.toggle('is-armed', giveUpArmed);
  if (giveUpArmed) {
    btn.innerHTML = isWriting
      ? `${renderAppIcon('warning', { size: 17 })} もう1かいおす・かきじゅんをみる`
      : `${renderAppIcon('warning', { size: 17 })} もう1かいおす・よみかたをみる`;
  } else {
    btn.innerHTML = isWriting
      ? `${renderAppIcon('flag', { size: 17 })} こたえをみる（かきじゅん）`
      : `${renderAppIcon('flag', { size: 17 })} こたえをみる（よみかた）`;
  }
}

function showTouchRejectedNoticeInPlace() {
  touchRejectedBannerVisible = true;
  if (touchRejectedTimerId !== null) clearTimeout(touchRejectedTimerId);
  touchRejectedTimerId = setTimeout(() => {
    touchRejectedTimerId = null;
    touchRejectedBannerVisible = false;
    const el = rootEl.querySelector('[data-testid="pencil-only-touch-alert"]');
    if (el) el.hidden = true;
  }, 6000);
  const el = rootEl.querySelector('[data-testid="pencil-only-touch-alert"]');
  if (el) el.hidden = false;
}

const CIRCLED_NUMBERS = ['①', '②', '③', '④', '⑤', '⑥'];

function renderUiJa(annotatedOrPlain, grade = 1) {
  return renderGradeAwareUiJaHtml(annotatedOrPlain || '', grade, escapeHtml);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

async function initStateStore() {
  if (ISOLATED_MODE) {
    const viewParam = urlParams.get('view');
    const explicitMode =
      INITIAL_MODE_OVERRIDE === 'writing'
        ? 'writing'
        : INITIAL_MODE_OVERRIDE === 'reading'
          ? 'reading'
          : undefined;
    const initialState = createInitialAppState({
      grade: INITIAL_GRADE_OVERRIDE ? clampElementaryGrade(INITIAL_GRADE_OVERRIDE) : 1,
      ...(explicitMode ? { mode: explicitMode } : {}),
      activeView:
        INITIAL_WARDROBE_ROUTE || viewParam === 'wardrobe'
          ? 'wardrobe'
          : viewParam === 'home'
            ? 'home'
            : 'study',
      designCandidate: LOCKED_DESIGN
        ? getCandidateBySlug(LOCKED_DESIGN).slug
        : DEFAULT_DESIGN_CANDIDATE_SLUG,
    });
    return createMemoryStateStore(initialState);
  }

  if (FAMILY_ID) {
    try {
      const infoRes = await fetch(`/api/f/${FAMILY_ID}/info`, { cache: 'no-store' });
      if (infoRes.status === 404) {
        const err = new Error('この家族スペースは見つかりませんでした。おうちの人にQRコードやURLを確認してもらってね。');
        err.code = 'FAMILY_NOT_FOUND';
        throw err;
      }
      if (infoRes.ok) {
        const info = await infoRes.json().catch(() => null);
        try {
          const storage = resolveBrowserLocalStorage();
          storage?.setItem(
            LAST_FAMILY_STORAGE_KEY,
            JSON.stringify({
              familyId: FAMILY_ID,
              familyName: typeof info?.familyName === 'string' ? info.familyName : '',
              role: 'kid',
              updatedAt: new Date().toISOString(),
            })
          );
        } catch {
          // ignore storage errors
        }
      }
    } catch (err) {
      if (err?.code === 'FAMILY_NOT_FOUND') throw err;
      // Offline fallback: allow continuing with cached local state cleanly
    }
  }

  const store = createLocalStateStore({
    familyId: FAMILY_ID,
    defaultDesignCandidate: DEFAULT_DESIGN_CANDIDATE_SLUG,
  });
  if (!store.hasSavedState() && !store.getDesignSelection()) {
    try {
      const res = await fetch('/api/design-candidates', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (isFinalistSlug(data?.savedSelection?.candidateSlug)) {
          store.saveDesignSelection(data.savedSelection);
        }
      }
    } catch {
      // Offline or server unavailable — continue cleanly with DEFAULT_DESIGN_CANDIDATE_SLUG
    }
  }
  return store;
}

function dispatchCommand(
  command,
  payload = {},
  { focusTarget = null, onBeforeRender = null, onError = null } = {}
) {
  if (!stateStore) return false;
  try {
    const prevCard = currentPayload?.card || null;
    const prevSession = currentPayload?.sessionProgress || null;
    const prevStatus = prevCard?.attempt?.status || 'pending';
    const prevFinished = Boolean(prevSession?.finished);
    const prevTrack = currentPayload?.preferences?.learningTrack || 'mext-elem';
    const prevLevel = String(currentPayload?.preferences?.trackLevel || currentPayload?.preferences?.grade || '1');
    const prevPointer = activePads?.[0]?.lastPointerType || null;
    const elapsedMs = Math.max(0, Date.now() - currentCardShownAtMs);
    const nextState = applyCommand(stateStore.getState(), command, payload);
    const storedState = stateStore.setState(nextState);
    pushLearnerSyncInBackground(storedState);
    inlineErrorMessage = null;
    const forceClearDrafts = SESSION_RESET_COMMANDS.has(command);
    if (forceClearDrafts) {
      clearStudentRewardsOpenState();
      selectedStudentRewardId = null;
      autoAdvanceController.cancel();
      audioPlayer.stop();
      disarmGiveUp();
      clearTouchRejectedNotice();
      activeStrokeCharIdx = 0;
      tracePracticeMessage = null;
      resetWritingCardState();
      clearReadingDraft();
    }
    const nextPayload = buildSduiPayload(storedState);
    const nextStatus = nextPayload?.card?.attempt?.status || 'pending';
    const nextFinished = Boolean(nextPayload?.sessionProgress?.finished);

    // Privacy-safe anonymous telemetry (strictly closed enums & buckets, zero PII / familyId)
    if (!ISOLATED_MODE) {
      if (command === 'open_wardrobe') {
        telemetry.track({ event: 'engagement_action', feature: 'wardrobe_open', variant: 'none' });
      } else if (command === 'set_companion_mode') {
        const mode = payload?.companionMode;
        if (mode === 'cat' || mode === 'corgi' || mode === 'none') {
          telemetry.track({ event: 'engagement_action', feature: 'companion_change', variant: mode });
        }
      } else if (command === 'redeem_reward') {
        telemetry.track({ event: 'engagement_action', feature: 'reward_redeemed', variant: 'none' });
      }
      if (
        prevCard &&
        (command === 'submit_reading' || command === 'submit_writing' || command === 'give_up' || command === 'skip_item')
      ) {
        const inputType = command === 'submit_writing' ? mapPointerToInputType(prevPointer) : command === 'submit_reading' ? 'kbd' : 'unknown';
        const outcome =
          command === 'skip_item'
            ? 'skip'
            : command === 'give_up'
              ? 'give_up'
              : nextStatus === 'correct'
                ? nextPayload?.card?.attempt?.hintActive || nextPayload?.card?.attempt?.choiceHintActive
                  ? 'hint'
                  : prevStatus === 'incorrect'
                    ? 'retry'
                    : 'clean'
                : 'retry';
        if (command === 'submit_writing' && nextStatus === 'incorrect') {
          const failedBoxes = nextPayload?.card?.attempt?.writingResult?.boxes || [];
          for (const box of failedBoxes) {
            if (!box || box.passed) continue;
            const reason = box.userStrokeCount !== box.expectedStrokeCount ? 'stroke_count' : 'shape';
            telemetry.track({
              event: 'writing_miss',
              char: box.char,
              reason,
              deltaBucket: bucketStrokeDelta(box.userStrokeCount, box.expectedStrokeCount),
              inputType,
            });
          }
        }
        if (outcome !== 'retry' || command === 'submit_writing' || command === 'submit_reading') {
          telemetry.track({
            event: 'card_resolved',
            itemId: prevCard.itemId,
            mode: prevCard.mode,
            track: prevTrack,
            level: prevLevel,
            outcome,
            hintKind: resolveCardHintKind(nextPayload?.card?.attempt || prevCard.attempt),
            inputType,
            durationBucket: bucketDurationMs(elapsedMs),
          });
          if (!firstCardTracked) {
            firstCardTracked = true;
            telemetry.track({
              event: 'funnel_step',
              step: 'first_card',
              uiLang: 'ja',
              deviceClass: detectDeviceClass(),
            });
          }
        }
      }
      if (forceClearDrafts && prevSession && !prevFinished && (prevSession.currentIndex || 0) > 0) {
        const src = prevSession.source === 'curriculum' || prevSession.source === 'reinforcement' || prevSession.source === 'previous_review' ? prevSession.source : 'curriculum';
        const dailySlot = Math.max(1, Math.min(4, Number(prevSession.setVariant || 0) + 1));
        telemetry.track({
          event: 'session_end',
          source: src,
          status: 'abandoned',
          dailySlot,
          cardsDoneBucket: bucketCardsDone(prevSession.currentIndex || 0),
          cleanRateBucket: '0-24',
          completionTier: 'none',
          track: prevTrack,
          level: prevLevel,
        });
        void telemetry.flush();
      }
    }

    if (!prevFinished && nextFinished) {
      if (nextPayload.sessionProgress?.completionTier !== 'skipped_all') {
        void audioPlayer.playChime('complete');
      }
      if (!ISOLATED_MODE) {
        const sp = nextPayload.sessionProgress || {};
        const src = sp.source === 'curriculum' || sp.source === 'reinforcement' || sp.source === 'previous_review' ? sp.source : 'curriculum';
        const dailySlot = Math.max(1, Math.min(4, Number(sp.setVariant || 0) + 1));
        const totalCards = Number(sp.totalItems) || 12;
        const cleanCount = Number(sp.cleanCorrectCount) || 0;
        const pct = totalCards > 0 ? Math.round((cleanCount / totalCards) * 100) : 0;
        const rawTier = sp.completionTier || 'none';
        const tier = ['hanamaru', 'great', 'good', 'effort', 'skipped_all', 'none'].includes(rawTier) ? rawTier : 'none';
        telemetry.track({
          event: 'session_end',
          source: src,
          status: 'completed',
          dailySlot,
          cardsDoneBucket: bucketCardsDone(totalCards),
          cleanRateBucket: bucketCleanRate(pct),
          completionTier: tier,
          track: prevTrack,
          level: prevLevel,
        });
        const totalSessionsAll = Object.values(storedState?.studyHistory || {}).reduce(
          (sum, entry) => sum + (Number(entry?.sessionsCompleted) || 0),
          0
        );
        if (totalSessionsAll === 1) {
          telemetry.track({
            event: 'funnel_step',
            step: 'first_session_done',
            uiLang: 'ja',
            deviceClass: detectDeviceClass(),
          });
        }
        void telemetry.flush();
      }
    } else if (command === 'submit_reading' || command === 'submit_writing') {
      if (nextStatus === 'correct' && prevStatus !== 'correct') {
        void audioPlayer.playChime('correct');
      } else if (nextStatus === 'incorrect') {
        void audioPlayer.playChime('incorrect');
      }
    }

    if (typeof onBeforeRender === 'function') {
      onBeforeRender(nextPayload);
    }

    trackCardTimerIfChanged(nextPayload);
    render(nextPayload, {
      focusTarget,
      forceClearDrafts,
      resetCoinAnimation: command === 'reset_progress',
    });
    return true;
  } catch (err) {
    const errMessage = localizeErrorMessageJa(err instanceof Error ? err.message : '');
    if (typeof onError === 'function') {
      onError(errMessage);
    } else {
      inlineErrorMessage = errMessage;
    }
    if (currentPayload) {
      snapshotCurrentPadStrokes();
      snapshotReadingDraft();
      render(currentPayload, { focusTarget });
    } else {
      bankDrawerOpen = false;
      document.body.classList.remove('drawer-open');
      rootEl.innerHTML = renderInlineErrorBanner();
      const dismissBtn = rootEl.querySelector('[data-action="dismiss-inline-error"]');
      if (dismissBtn) {
        dismissBtn.addEventListener('click', () => {
          inlineErrorMessage = null;
          rootEl.innerHTML = '';
        });
      }
    }
    return false;
  }
}

function renderInlineErrorBanner() {
  if (!inlineErrorMessage) return '';
  return `
    <div class="inline-error-banner" data-testid="inline-error-banner" role="alert">
      <div class="inline-error-body">
        <span class="inline-error-icon" aria-hidden="true">${renderAppIcon('warning', { size: 18 })}</span>
        <span class="inline-error-text" data-testid="inline-error-text">${escapeHtml(inlineErrorMessage)}</span>
      </div>
      <button type="button"
        class="mini-btn inline-error-close-btn"
        data-action="dismiss-inline-error"
        data-testid="dismiss-inline-error-btn"
        aria-label="エラーメッセージを とじる">
        ✕ とじる
      </button>
    </div>`;
}

const DRAWER_FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getDrawerFocusableElements(drawerEl) {
  if (!drawerEl) return [];
  return [...drawerEl.querySelectorAll(DRAWER_FOCUSABLE_SELECTOR)].filter((el) => {
    if (el.hidden || el.closest('[hidden]')) return false;
    const style = getComputedStyle(el);
    return style.display !== 'none' && style.visibility !== 'hidden';
  });
}

function getActiveDrawerBackdrop() {
  if (studentRewardsOpen) {
    return rootEl.querySelector('[data-testid="student-rewards-backdrop"]');
  }
  if (rewardsHubOpen) {
    return rootEl.querySelector('[data-testid="rewards-hub-backdrop"]');
  }
  if (bankDrawerOpen) {
    return rootEl.querySelector('[data-testid="learning-bank-backdrop"]');
  }
  return null;
}

function getActiveDrawerElement() {
  if (studentRewardsOpen) {
    return rootEl.querySelector('[data-testid="student-rewards-drawer"]');
  }
  if (rewardsHubOpen) {
    return rootEl.querySelector('[data-testid="rewards-hub-drawer"]');
  }
  if (bankDrawerOpen) {
    return rootEl.querySelector('[data-testid="learning-bank-drawer"]');
  }
  return null;
}

function syncLearningBankModalState() {
  const anyOpen = bankDrawerOpen || rewardsHubOpen || studentRewardsOpen;
  document.body.classList.toggle('drawer-open', anyOpen);
  const backdrop = getActiveDrawerBackdrop();
  for (const child of rootEl.children) {
    if (child === backdrop) continue;
    if (anyOpen) {
      child.setAttribute('aria-hidden', 'true');
      child.inert = true;
    } else {
      child.removeAttribute('aria-hidden');
      child.inert = false;
    }
  }
}

function isElementVisible(el) {
  if (!el || el.hidden || el.closest('[hidden]')) return false;
  const style = getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function findByTestId(container, testId) {
  if (!container || typeof testId !== 'string' || !testId) return null;
  for (const el of container.querySelectorAll('[data-testid]')) {
    if (el.getAttribute('data-testid') === testId) return el;
  }
  return null;
}

function focusLearningBankDrawer(preferredTestId = null) {
  const drawerEl = getActiveDrawerElement();
  if (!drawerEl) return;
  if (preferredTestId) {
    const preferredEl = findByTestId(drawerEl, preferredTestId);
    if (preferredEl && !preferredEl.disabled && isElementVisible(preferredEl)) {
      preferredEl.focus({ preventScroll: true });
      return;
    }
  }
  const closeBtn = drawerEl.querySelector(
    '[data-testid="close-learning-bank-btn"], [data-testid="close-rewards-hub-btn"], [data-testid="close-student-rewards-btn"]'
  );
  if (closeBtn && !closeBtn.disabled) {
    closeBtn.focus({ preventScroll: true });
    return;
  }
  const focusables = getDrawerFocusableElements(drawerEl);
  if (focusables.length > 0) {
    focusables[0].focus({ preventScroll: true });
    return;
  }
  drawerEl.focus({ preventScroll: true });
}

function trapLearningBankTabKey(e) {
  const drawerEl = getActiveDrawerElement();
  if (!drawerEl) return;
  const focusables = getDrawerFocusableElements(drawerEl);
  e.preventDefault();
  if (focusables.length === 0) {
    drawerEl.focus({ preventScroll: true });
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  const currentIdx = focusables.indexOf(active);
  if (currentIdx === -1) {
    (e.shiftKey ? last : first).focus({ preventScroll: true });
    return;
  }
  const nextIdx = e.shiftKey
    ? (currentIdx - 1 + focusables.length) % focusables.length
    : (currentIdx + 1) % focusables.length;
  focusables[nextIdx].focus({ preventScroll: true });
}

function resetParentHubTransientState() {
  parentUnlocked = false;
  parentGate = createParentGateChallenge(Date.now() + 17);
  parentGateError = null;
  rewardStatusMessage = null;
  rewardErrorMessage = null;
}

function openLearningBankDrawer(returnFocus = 'learning-bank-toggle') {
  if (bankDrawerOpen) return;
  snapshotCurrentPadStrokes();
  snapshotReadingDraft();
  if (rewardsHubOpen) {
    rewardsHubOpen = false;
    resetParentHubTransientState();
  }
  clearStudentRewardsOpenState();
  selectedStudentRewardId = null;
  rewardRedemptionAnimator.dismiss();
  stopRewardSpendCountAnimation({ settle: true });
  bankDrawerOpen = true;
  drawerJustOpened = true;
  bankDrawerReturnFocus =
    typeof returnFocus === 'string' && returnFocus ? returnFocus : 'learning-bank-toggle';
  if (currentPayload) {
    render(currentPayload, { focusTarget: 'learning-bank-drawer' });
  } else {
    syncLearningBankModalState();
  }
}

function closeLearningBankDrawer({ restoreFocus = true } = {}) {
  if (!bankDrawerOpen) {
    if (!rewardsHubOpen && !studentRewardsOpen) document.body.classList.remove('drawer-open');
    return;
  }
  snapshotCurrentPadStrokes();
  snapshotReadingDraft();
  bankDrawerOpen = false;
  if (currentPayload) {
    render(currentPayload, {
      focusTarget: restoreFocus ? bankDrawerReturnFocus : null,
    });
  } else {
    syncLearningBankModalState();
  }
}

function openRewardsHubDrawer(tab = 'rewards', returnFocus = 'rewards-hub-toggle') {
  snapshotCurrentPadStrokes();
  snapshotReadingDraft();
  refreshIfCalendarDayRolledOver({ renderIfChanged: false });
  const wasOpen = rewardsHubOpen;
  bankDrawerOpen = false;
  clearStudentRewardsOpenState();
  selectedStudentRewardId = null;
  rewardRedemptionAnimator.dismiss();
  stopRewardSpendCountAnimation({ settle: true });
  rewardsHubOpen = true;
  drawerJustOpened = !wasOpen;
  rewardsHubTab = tab === 'calendar' || tab === 'grade' ? tab : 'rewards';
  rewardsHubReturnFocus = returnFocus;
  parentGateError = null;
  rewardStatusMessage = null;
  rewardErrorMessage = null;
  if (!parentUnlocked) {
    parentGate = createParentGateChallenge();
  }
  if (currentPayload) {
    const todayKey = currentPayload.streakCalendar?.todayDateKey;
    if ((!calendarYear || !calendarMonth) && typeof todayKey === 'string') {
      const [y, m] = todayKey.split('-').map(Number);
      calendarYear = y;
      calendarMonth = m;
    }
    render(currentPayload, { focusTarget: 'rewards-hub-drawer' });
  } else {
    syncLearningBankModalState();
  }
}

function closeRewardsHubDrawer({ restoreFocus = true } = {}) {
  if (!rewardsHubOpen) {
    if (!bankDrawerOpen && !studentRewardsOpen) document.body.classList.remove('drawer-open');
    return;
  }
  snapshotCurrentPadStrokes();
  snapshotReadingDraft();
  rewardsHubOpen = false;
  resetParentHubTransientState();
  if (currentPayload) {
    render(currentPayload, {
      focusTarget: restoreFocus ? rewardsHubReturnFocus : null,
    });
  } else {
    syncLearningBankModalState();
  }
}

function openStudentRewardsDrawer(returnFocus = 'open-rewards-from-complete') {
  snapshotCurrentPadStrokes();
  snapshotReadingDraft();
  const wasOpen = studentRewardsOpen;
  bankDrawerOpen = false;
  if (rewardsHubOpen) {
    rewardsHubOpen = false;
    resetParentHubTransientState();
  }
  studentRewardsOpen = true;
  drawerJustOpened = !wasOpen;
  studentRewardsReturnFocus = returnFocus;
  startStudentRewardsSyncPolling();
  void pullLearnerSyncFromServer({ allowInitialAdopt: false });
  const catalog = currentPayload?.rewards?.catalog || [];
  if (selectedStudentRewardId && !catalog.some((r) => r.id === selectedStudentRewardId)) {
    selectedStudentRewardId = null;
  }
  if (currentPayload) {
    render(currentPayload, { focusTarget: 'student-rewards-drawer' });
  } else {
    syncLearningBankModalState();
  }
}

function closeStudentRewardsDrawer({ restoreFocus = true } = {}) {
  if (!studentRewardsOpen) {
    if (!bankDrawerOpen && !rewardsHubOpen) document.body.classList.remove('drawer-open');
    return;
  }
  snapshotCurrentPadStrokes();
  snapshotReadingDraft();
  clearStudentRewardsOpenState();
  selectedStudentRewardId = null;
  rewardRedemptionAnimator.dismiss();
  stopRewardSpendCountAnimation({ settle: true });
  if (currentPayload) {
    render(currentPayload, {
      focusTarget: restoreFocus ? studentRewardsReturnFocus : null,
    });
  } else {
    syncLearningBankModalState();
  }
}

function renderSentenceTokens(tokens) {
  const parts = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind === 'plain') {
      parts.push(escapeHtml(tok.text));
      continue;
    }
    if (tok.kind === 'kanji_span') {
      if (tok.showFurigana) {
        parts.push(
          `<ruby data-out-of-grade="${tok.isOutOfGrade}" data-kanji-grade="${tok.requiredGrade}">${escapeHtml(tok.surface)}<rt>${escapeHtml(tok.reading)}</rt></ruby>`
        );
      } else {
        parts.push(
          `<span class="kanji-token" data-out-of-grade="false" data-kanji-grade="${tok.requiredGrade}">${escapeHtml(tok.surface)}</span>`
        );
      }
      continue;
    }
    if (tok.kind === 'target_reading') {
      if (tok.showFurigana) {
        parts.push(
          `<span class="target-reading-span" data-testid="reading-target"><ruby>${escapeHtml(tok.surface)}<rt>${escapeHtml(tok.reading)}</rt></ruby></span>`
        );
      } else {
        parts.push(
          `<span class="target-reading-span" data-testid="reading-target">${escapeHtml(tok.surface)}</span>`
        );
      }
      continue;
    }
    if (tok.kind === 'target_writing') {
      const chars = [...tok.surface];
      const slots = tok.boxIndices
        .map((boxIdx, idx) => {
          const label = tok.revealed ? escapeHtml(chars[idx] || '') : String(boxIdx + 1);
          return `<span class="slot-mini-box" data-revealed="${tok.revealed}">${label}</span>`;
        })
        .join('');
      const slotHtml = `<span class="target-writing-slot" data-testid="writing-target-slot"><span class="slot-kana">${escapeHtml(tok.reading)}</span><span class="slot-boxes-inline">${slots}</span></span>`;
      const nextTok = tokens[i + 1];
      const { particle, rest } =
        nextTok && nextTok.kind === 'plain'
          ? extractLeadingWritingParticle(nextTok.text)
          : { particle: '', rest: '' };
      if (particle) {
        parts.push(
          `<span class="writing-slot-cluster">${slotHtml}<span class="writing-slot-particle">${escapeHtml(particle)}</span></span>${escapeHtml(rest)}`
        );
        i += 1;
      } else {
        parts.push(slotHtml);
      }
    }
  }
  return parts.join('');
}

function getEffectiveDesignSlug(payload) {
  return EMBED_MODE && LOCKED_DESIGN ? getCandidateBySlug(LOCKED_DESIGN).slug : payload.designCandidate.slug;
}

function cancelStrokeSequence(animators = activeAnimators, { stopAnimators = true } = {}) {
  strokeSequenceToken += 1;
  if (strokeSequenceTimerId) {
    clearTimeout(strokeSequenceTimerId);
    strokeSequenceTimerId = null;
  }
  if (stopAnimators && Array.isArray(animators)) {
    for (const anim of animators) {
      anim.stop();
    }
  }
}

function setActiveStrokeAnimatorTab(index) {
  if (!Array.isArray(activeAnimators) || activeAnimators.length === 0) return;
  const clamped = Math.max(0, Math.min(activeAnimators.length - 1, index));
  activeStrokeCharIdx = clamped;
  const slots = rootEl.querySelectorAll('.stroke-demo-slot');
  slots.forEach((slot, idx) => {
    slot.classList.toggle('is-active-char', idx === clamped);
  });
  const tabs = rootEl.querySelectorAll('[data-action="select-stroke-char"]');
  tabs.forEach((tab, idx) => {
    const isActive = idx === clamped;
    tab.classList.toggle('active', isActive);
    tab.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
}

function playAnimatorsInOrder(animators, indices = null) {
  cancelStrokeSequence(animators, { stopAnimators: true });
  if (!Array.isArray(animators) || animators.length === 0) return;

  const sequence =
    Array.isArray(indices) && indices.length > 0
      ? indices.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < animators.length)
      : animators.map((_, idx) => idx);
  if (sequence.length === 0) return;

  const token = strokeSequenceToken;
  for (const anim of animators) {
    anim.resetToStart();
  }

  const playPos = (pos) => {
    if (token !== strokeSequenceToken) return;
    if (pos >= sequence.length) return;

    const animIdx = sequence[pos];
    setActiveStrokeAnimatorTab(animIdx);
    const current = animators[animIdx];
    current.play({
      onComplete: () => {
        if (token !== strokeSequenceToken) return;
        if (pos + 1 < sequence.length) {
          strokeSequenceTimerId = setTimeout(() => {
            if (token !== strokeSequenceToken) return;
            strokeSequenceTimerId = null;
            playPos(pos + 1);
          }, 260);
        }
      },
    });
  };

  playPos(0);
}

function teardownInteractiveWidgets() {
  stopAutoAdvanceRaf();
  stopRewardSpendCountAnimation();
  cancelStrokeSequence(activeAnimators, { stopAnimators: false });
  if (petCheerTimerId !== null) {
    clearTimeout(petCheerTimerId);
    petCheerTimerId = null;
  }
  for (const pad of activePads) pad.destroy();
  activePads = [];
  for (const anim of activeAnimators) anim.destroy();
  activeAnimators = [];
}

function snapshotCurrentPadStrokes() {
  if (activePads.length === 0) return;
  cachedBoxStrokes = activePads.map((pad) => (pad ? pad.getStrokesSnapshot() : []));
}

function snapshotReadingDraft() {
  const input = rootEl.querySelector('[data-testid="reading-text-input"]');
  if (input && !input.disabled) {
    cachedReadingDraft = input.value;
  }
}

function clearReadingDraft() {
  readingDraftKey = null;
  cachedReadingDraft = '';
}

function resetWritingCardState() {
  cachedBoxStrokes = [];
  padSessionKey = null;
  teacherOverlayHidden = false;
  activeStrokeCharIdx = 0;
  tracePracticeMessage = null;
}

function shouldShowTeacherOverlayForBox(box) {
  return Boolean(box?.showTeacherOverlay) && !teacherOverlayHidden;
}

function isAnyTeacherOverlayAvailable(writingExercise) {
  return Boolean(writingExercise?.boxes?.some((box) => box.showTeacherOverlay));
}

function isTeacherOverlayCurrentlyVisible(writingExercise) {
  if (!writingExercise?.boxes?.length) return false;
  return writingExercise.boxes.some((box) => shouldShowTeacherOverlayForBox(box));
}

const EMPTY_BOXES_CHECK_HINT = 'すべてのマスに かいてから チェックしてね';
const EMPTY_READING_CHECK_HINT = 'よみかたを いれてから チェックしてね';

function syncReadingSubmitButtonState(rawValue) {
  const submitBtn = rootEl.querySelector('[data-testid="reading-submit-btn"]');
  if (!submitBtn) return;

  const locked = Boolean(currentPayload?.card?.attempt?.canAdvance);
  const value =
    typeof rawValue === 'string'
      ? rawValue
      : rootEl.querySelector('[data-testid="reading-text-input"]')?.value || '';
  const hasReading = value.trim().length > 0;
  const disabled = locked || !hasReading;

  submitBtn.disabled = disabled;
  submitBtn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
  if (!locked && !hasReading) {
    submitBtn.title = EMPTY_READING_CHECK_HINT;
  } else {
    submitBtn.removeAttribute('title');
  }
}

function submitReadingFormValue(rawValue) {
  if (currentPayload?.card?.attempt?.canAdvance) return;
  const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (!trimmed) {
    cachedReadingDraft = '';
    dispatchCommand('submit_reading', { answer: '' }, { focusTarget: 'reading-input-end' });
    return;
  }
  cachedReadingDraft = trimmed;
  // KID-08: Place cursor at the end on retry instead of select-all wiping the child's word
  dispatchCommand('submit_reading', { answer: trimmed }, { focusTarget: 'reading-input-end' });
}

function getWritingBoxStrokeProgress() {
  const totalBoxes = currentPayload?.card?.writingExercise?.boxes?.length || 0;
  if (totalBoxes === 0 || activePads.length !== totalBoxes) {
    return { drawnCount: 0, totalBoxes, allDrawn: false };
  }
  let drawnCount = 0;
  for (const pad of activePads) {
    if (pad && pad.getStrokeCount() > 0) drawnCount += 1;
  }
  return { drawnCount, totalBoxes, allDrawn: drawnCount === totalBoxes };
}

function allWritingBoxesHaveStrokes() {
  return getWritingBoxStrokeProgress().allDrawn;
}

function syncCheckWritingButtonState() {
  const checkBtn = rootEl.querySelector('[data-testid="check-writing-btn"]');
  const locked = Boolean(currentPayload?.card?.attempt?.canAdvance);
  const { drawnCount, totalBoxes, allDrawn } = getWritingBoxStrokeProgress();

  if (checkBtn) {
    const disabled = locked || !allDrawn;
    checkBtn.disabled = disabled;
    checkBtn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
    if (!locked && !allDrawn) {
      checkBtn.title = EMPTY_BOXES_CHECK_HINT;
    } else {
      checkBtn.removeAttribute('title');
    }
  }

  const hintEl = rootEl.querySelector('[data-testid="check-boxes-hint"]');
  if (hintEl) {
    const showHint = !locked && !allDrawn && totalBoxes > 0;
    hintEl.hidden = !showHint;
    if (showHint) {
      hintEl.textContent = `${drawnCount}/${totalBoxes}マス・すべてのマスに かいてね`;
    }
  }

  const traceCheckBtn = rootEl.querySelector('[data-testid="check-trace-btn"]');
  if (traceCheckBtn) {
    const anyDrawn = drawnCount > 0;
    traceCheckBtn.disabled = !anyDrawn;
    traceCheckBtn.setAttribute('aria-disabled', anyDrawn ? 'false' : 'true');
  }
}

function syncTeacherOverlayInPlace(writingExercise) {
  if (!writingExercise?.boxes) return;
  const teacherOverlayVisible = isTeacherOverlayCurrentlyVisible(writingExercise);

  writingExercise.boxes.forEach((box, idx) => {
    const showBox = shouldShowTeacherOverlayForBox(box);
    activePads[idx]?.setGhostStrokes(
      showBox && box?.strokeData?.strokes ? box.strokeData.strokes : null
    );
    const legendEl = rootEl.querySelector(`[data-testid="box-teacher-legend-${box.boxIndex}"]`);
    if (legendEl) {
      legendEl.hidden = !showBox;
    }
  });

  const traceToggle = rootEl.querySelector('[data-action="toggle-trace"]');
  if (traceToggle) {
    traceToggle.classList.toggle('active', teacherOverlayVisible);
    traceToggle.setAttribute('aria-pressed', teacherOverlayVisible ? 'true' : 'false');
    traceToggle.innerHTML = `${renderAppIcon('guide', { size: 16 })} ${teacherOverlayVisible ? 'おてほんを かくす' : 'おてほんを みる'}`;
  }
}

function syncFeedbackTriggerBadge() {
  const badgeEl = rootEl.querySelector('[data-testid="feedback-badge"]');
  if (!badgeEl) return;
  if (feedbackBadgeState.activeCount > 0) {
    badgeEl.hidden = false;
    badgeEl.className = 'feedback-badge is-active';
    badgeEl.textContent = String(feedbackBadgeState.activeCount);
  } else if (feedbackBadgeState.hasUpdateReady) {
    badgeEl.hidden = false;
    badgeEl.className = 'feedback-badge is-ready';
    badgeEl.textContent = '新';
  } else {
    badgeEl.hidden = true;
    badgeEl.textContent = '';
  }
}

function formatSessionCardPosition(payload) {
  const sp = payload?.sessionProgress;
  if (!sp || !sp.totalItems || sp.totalItems <= 0) return '';
  return `${Math.min(sp.currentIndex + 1, sp.totalItems)}/${sp.totalItems}`;
}

function renderTopbar(payload, designSlug) {
  if (EMBED_MODE) {
    return `
      <header class="topbar" data-testid="embed-header" style="padding:8px 12px;margin-bottom:10px;">
        <div class="brand-group">
          <div class="brand-mark" style="width:32px;height:32px;font-size:16px;">漢</div>
          <div>
            <h1 class="brand-title" style="font-size:14px;">${escapeHtml(payload.designCandidate.japaneseName)}</h1>
            <p class="brand-sub">インタラクティブ みほん</p>
          </div>
        </div>
        <div class="topbar-controls">
          <span class="furigana-rule-pill">小学1〜6年生・1,026字</span>
        </div>
      </header>`;
  }

  const designButtons = payload.availableDesigns
    .map(
      (d) => `
      <button type="button"
        class="design-pill ${d.slug === designSlug ? 'active' : ''}"
        data-action="switch-design"
        data-design-slug="${escapeHtml(d.slug)}"
        data-testid="design-switch-${escapeHtml(d.finalistKey)}"
        aria-pressed="${d.slug === designSlug ? 'true' : 'false'}">
        ${escapeHtml(d.finalistKey)}: ${escapeHtml(d.slug === 'kokugo-notebook' ? 'ノート' : d.slug === 'pencil-workbench' ? '2がめん' : 'べんとう')}
      </button>`
    )
    .join('');

  const soundOn = audioPlayer.isSoundEnabled();
  const builderControls = BUILDER_MODE
    ? `
      <div class="topbar-controls builder-controls" data-testid="builder-controls">
        <div class="design-switcher" role="group" aria-label="デザインを えらぶ">
          ${designButtons}
        </div>
        <a class="studio-link" href="/prototypes" data-testid="open-prototypes-link">
          ✦ デザインスタジオ
        </a>
        <button type="button"
          class="studio-link feedback-trigger-btn"
          data-action="open-feedback"
          data-testid="feedback-trigger-btn"
          aria-haspopup="dialog"
          title="がめんの ぶぶんを えらんで かいぜんを リクエスト">
          💬 フィードバック
          <span class="feedback-badge" data-testid="feedback-badge" hidden></span>
        </button>
      </div>`
    : '';

  const coins = payload.rewards?.coins || 0;
  const streakDays = payload.streakCalendar?.stats?.currentStreak || 0;
  const totalBank = payload.learningBank.allGrades.activeCount;
  const activeGradeObj = payload.grades.find((g) => g.active) || payload.grades[0];
  const isHomeView = !EMBED_MODE && payload.activeView === 'home';
  const isWardrobeView = !EMBED_MODE && payload.activeView === 'wardrobe';
  const progressShort = isHomeView || isWardrobeView ? '' : formatSessionCardPosition(payload);
  const coinIconHtml = renderCoin(18, 'coin-wallet-icon');
  const logoHtml = renderAppLogoSvg(uiPrefs.appLogoStyle, { size: 36, className: 'topbar-app-logo' });

  const isCustomTrack = Boolean(payload.activeTrack?.id && payload.activeTrack.id !== 'mext-elem');
  const trackShortText = isCustomTrack
    ? payload.activeTrack.badgeTextJa || payload.activeTrack.level
    : activeGradeObj.shortJa;
  const gradeBadgeHtml = BUILDER_MODE
    ? `<button type="button"
          class="mobile-grade-trigger"
          data-action="open-rewards-hub"
          data-hub-tab="grade"
          data-testid="mobile-grade-trigger"
          aria-expanded="${rewardsHubOpen && rewardsHubTab === 'grade' ? 'true' : 'false'}"
          aria-label="${escapeHtml(trackShortText)}${progressShort ? ` ${progressShort}` : ''} — おとなページを ひらいて コースを かえる"
          title="おとなページ：コース・学年を かえる（おとなかくにんが 必要）">
          <span aria-hidden="true">🔒</span>
          <span>${escapeHtml(trackShortText)}</span>
          ${progressShort ? `<span class="mobile-grade-progress">${escapeHtml(progressShort)}</span>` : ''}
        </button>`
    : `<span class="kid-grade-badge" data-testid="mobile-grade-trigger" aria-label="${escapeHtml(trackShortText)}${progressShort ? ` ${progressShort}` : ''}">
          <span>${escapeHtml(trackShortText)}</span>
          ${progressShort ? `<span class="mobile-grade-progress">${escapeHtml(progressShort)}</span>` : ''}
        </span>`;

  const coinPillHtml = BUILDER_MODE
    ? `<button type="button"
          class="coin-wallet-btn"
          data-action="open-rewards-hub"
          data-hub-tab="rewards"
          data-testid="rewards-hub-toggle"
          aria-expanded="${rewardsHubOpen && rewardsHubTab === 'rewards' ? 'true' : 'false'}"
          aria-label="コイン ${coins}まい・おとなのごほうび交換を ひらく"
          title="おとなのごほうびショップを ひらく（コインを ごほうびと 交換）">
          ${coinIconHtml}
          <strong class="coin-wallet-count" data-testid="topbar-coin-count">${coins}</strong>
        </button>`
    : `<button type="button"
          class="coin-wallet-btn"
          data-action="open-student-rewards"
          data-testid="rewards-hub-toggle"
          aria-expanded="${studentRewardsOpen ? 'true' : 'false'}"
          aria-label="コイン ${coins}まい・ごほうびを みる"
          title="ごほうびを みる">
          ${coinIconHtml}
          <strong class="coin-wallet-count" data-testid="topbar-coin-count">${coins}</strong>
        </button>`;

  const streakPillHtml = BUILDER_MODE
    ? `<button type="button"
          class="streak-cal-btn"
          data-action="open-rewards-hub"
          data-hub-tab="calendar"
          data-testid="streak-calendar-toggle"
          aria-expanded="${rewardsHubOpen && rewardsHubTab === 'calendar' ? 'true' : 'false'}"
          title="学習カレンダーを ひらく">
          ${renderAppIcon('flame', { size: 18 })}
          <strong data-testid="topbar-streak-count">${streakDays}日</strong>
        </button>`
    : `<span class="streak-cal-btn is-static" data-testid="streak-calendar-toggle" aria-label="れんぞく ${streakDays}日">
          ${renderAppIcon('flame', { size: 18 })}
          <strong data-testid="topbar-streak-count">${streakDays}日</strong>
        </span>`;

  const topbarHomeBtn =
    !isHomeView && !EMBED_MODE && !BUILDER_MODE
      ? `<button type="button"
           class="home-nav-btn topbar-home-btn"
           data-action="go-home"
           data-testid="home-nav-btn"
           aria-label="ホームへ もどる"
           title="ホーム画面へ もどる（とちゅうの きろくは のこるよ）">
           ${renderAppIcon('home', { size: 19 })}
           <span class="home-nav-label">ホーム</span>
         </button>`
      : '';

  return `
    <header class="topbar kid-topbar ${BUILDER_MODE ? 'is-builder' : ''}" data-testid="app-topbar">
      <div class="brand-group">
        ${topbarHomeBtn}
        <div class="brand-mark brand-mark-svg" data-testid="app-brand-logo">${logoHtml}</div>
        <div class="brand-copy">
          <h1 class="brand-title">かぞく×かんじステップ</h1>
          ${BUILDER_MODE ? '<p class="brand-sub">常用漢字ステップ学習（小学1〜6年生対応・ビルダーモード）</p>' : ''}
        </div>
        ${gradeBadgeHtml}
      </div>

      <div class="topbar-kid-actions">
        <div class="gamify-pills" role="group" aria-label="コインと れんぞく学習">
          ${coinPillHtml}
          ${streakPillHtml}
        </div>
        <button type="button"
          class="bank-trigger-btn ${totalBank === 0 ? 'empty' : ''}"
          data-action="toggle-bank"
          data-testid="learning-bank-toggle"
          aria-label="れんしゅう (${totalBank})"
          aria-expanded="${bankDrawerOpen ? 'true' : 'false'}">
          ${renderAppIcon('star', { size: 18, className: 'bank-trigger-star' })}
          <span class="bank-trigger-label">${renderUiJa('れんしゅう', payload.preferences.grade)}</span>
          <span class="bank-count-pill" data-testid="learning-bank-count">${totalBank}</span>
        </button>
        <button type="button"
          class="sound-toggle-btn ${soundOn ? 'active' : ''}"
          data-action="toggle-sound"
          data-testid="sound-toggle-btn"
          aria-pressed="${soundOn ? 'true' : 'false'}"
          aria-label="${soundOn ? 'おとを オフにする' : 'おとを オンにする'}"
          title="${soundOn ? 'おと・チャイム：オン（おすと オフ）' : 'おと・チャイム：オフ（おすと オン）'}">
          ${renderAppIcon(soundOn ? 'sound-on' : 'sound-off', { size: 22 })}
        </button>
      </div>
      ${builderControls}
    </header>`;
}

function renderCurriculumBar(payload) {
  const activeGradeObj = payload.grades.find((g) => g.active) || payload.grades[0];
  const isCustomTrack = Boolean(payload.activeTrack?.id && payload.activeTrack.id !== 'mext-elem');
  const trackShortLabel = isCustomTrack
    ? payload.activeTrack.badgeTextJa || payload.activeTrack.level
    : activeGradeObj.shortJa;
  const progressShort = formatSessionCardPosition(payload);
  const dailyLimitReached = Boolean(payload.dailySessions?.dailyLimitReached);
  const countText = BUILDER_MODE
    ? isCustomTrack
      ? payload.activeTrack.levelLabelJa || trackShortLabel
      : `${activeGradeObj.grade}年 (${activeGradeObj.mextKanjiCount}字)`
    : progressShort;
  const indicatorAriaLabel = BUILDER_MODE
    ? isCustomTrack
      ? `いまのコース：${trackShortLabel}`
      : `いまの学年：${activeGradeObj.shortJa}（${activeGradeObj.labelJa}・漢字${activeGradeObj.mextKanjiCount}字）`
    : `いまのコース：${trackShortLabel}${progressShort ? `・もんだい ${progressShort}` : ''}`;

  return `
    <section class="curriculum-bar" aria-label="モードと なかまの せってい">
      <div class="curriculum-grade-group">
        ${
          EMBED_MODE
            ? ''
            : `<button type="button"
                 class="home-nav-btn"
                 data-action="go-home"
                 data-testid="home-nav-btn"
                 aria-label="ホームへ もどる"
                 title="ホーム画面へ もどる（とちゅうの きろくは のこるよ）">
                 <span aria-hidden="true">🏠</span>
                 <span class="home-nav-label">ホーム</span>
               </button>`
        }
        <div class="current-grade-pill"
          role="status"
          data-testid="current-grade-indicator"
          aria-label="${escapeHtml(indicatorAriaLabel)}">
          <span class="current-grade-label">${escapeHtml(trackShortLabel)}</span>
          ${countText ? `<span class="current-grade-count">${escapeHtml(countText)}</span>` : ''}
        </div>
        ${
          EMBED_MODE
            ? ''
            : `<button type="button"
                 class="parent-settings-btn"
                 data-action="open-rewards-hub"
                 data-hub-tab="grade"
                 data-testid="parent-hub-grade-toggle"
                 aria-expanded="${rewardsHubOpen && rewardsHubTab === 'grade' ? 'true' : 'false'}"
                 aria-label="おとな — おとなページを ひらいて 学年を かえる"
                 title="おとなページ：学年を かえる（おとなかくにんが 必要）">
                 <span aria-hidden="true">🔒</span>
                 <span>おとな</span>
               </button>`
        }
      </div>
      <div class="mode-bank-group">
        ${
          EMBED_MODE
            ? ''
            : `<button type="button"
                 class="home-nav-btn home-nav-btn-mobile"
                 data-action="go-home"
                 data-testid="home-nav-btn-mobile"
                 aria-label="ホームへ もどる">
                 <span aria-hidden="true">🏠</span>
               </button>`
        }
        <div class="mode-segment" role="tablist" aria-label="がくしゅうモード">
          <button type="button"
            class="mode-btn ${payload.preferences.mode === 'reading' ? 'active' : ''}"
            role="tab"
            aria-selected="${payload.preferences.mode === 'reading' ? 'true' : 'false'}"
            data-action="set-mode"
            data-mode="reading"
            data-testid="mode-btn-reading"
            ${dailyLimitReached ? 'disabled aria-disabled="true"' : ''}>
            📖 ${renderUiJa('{読|よ}み', payload.preferences.grade)}
          </button>
          <button type="button"
            class="mode-btn ${payload.preferences.mode === 'writing' ? 'active' : ''}"
            role="tab"
            aria-selected="${payload.preferences.mode === 'writing' ? 'true' : 'false'}"
            data-action="set-mode"
            data-mode="writing"
            data-testid="mode-btn-writing"
            ${dailyLimitReached ? 'disabled aria-disabled="true"' : ''}>
            ✏️ ${renderUiJa('{書|か}き', payload.preferences.grade)}
          </button>
        </div>
      </div>
      ${
        EMBED_MODE || !payload.sessionProgress
          ? ''
          : `<button type="button"
               class="mobile-order-toggle"
               data-action="toggle-mobile-order"
               data-testid="mobile-order-toggle"
               aria-expanded="${mobileOrderBarOpen ? 'true' : 'false'}"
               aria-controls="session-order-bar">
               <span>⇄ ${renderUiJa('セット{入替|いれかえ}', payload.preferences.grade)}</span>
               <span class="mobile-order-chevron" aria-hidden="true">${mobileOrderBarOpen ? '▴' : '▾'}</span>
             </button>`
      }
    </section>`;
}

function renderGardenRibbon(payload) {
  const g = payload.activeGradeMeta;
  const isCustomTrack = Boolean(payload.activeTrack?.id && payload.activeTrack.id !== 'mext-elem');
  const activeGradeObj = payload.grades.find((x) => x.active) || payload.grades[0];
  const masteredTotal = (activeGradeObj?.readingMastered || 0) + (activeGradeObj?.writingMastered || 0);
  const maxTotal = (activeGradeObj?.practiceItemCount || 12) * 2;
  const ribbonTitle = isCustomTrack
    ? `${escapeHtml(payload.activeTrack.badgeEmoji || '🌍')} ${escapeHtml(payload.activeTrack.levelLabelJa || payload.activeTrack.badgeTextJa)}`
    : `🌸 ${escapeHtml(g.labelJa)}の にわ・${escapeHtml(g.motifJa)}`;
  return `
    <div class="garden-ribbon" data-testid="bento-garden-ribbon">
      <div>
        <strong>${ribbonTitle}</strong>
        ${isCustomTrack ? '' : `<span style="color:var(--ink-muted);margin-left:8px;">かんじ ${g.mextKanjiCount}字</span>`}
      </div>
      <div>
        <strong>${masteredTotal} / ${maxTotal}</strong> せいかい
      </div>
    </div>`;
}

function renderCompanionSwitcher(payload) {
  if (EMBED_MODE) return '';
  const companion = payload.companion;
  const activeMode = companion?.mode || 'none';
  const modes = companion?.availableModes || [
    { id: 'none', labelJa: 'なし', icon: '📘' },
    { id: 'cat', labelJa: 'ねこ', icon: '🐱' },
    { id: 'corgi', labelJa: 'コーギー', icon: '🐶' },
  ];
  return `
    <div class="companion-switcher" role="group" aria-label="いっしょに べんきょうする なかま（ねこ・コーギー）" data-testid="companion-switcher">
      ${modes
        .map((m) => {
          const equippedId = payload.wardrobe?.equippedByCompanion?.[m.id] || 'default';
          const customIcon = renderCompanionMiniIconSvg(m.id, equippedId);
          const iconMarkup = customIcon || `<span aria-hidden="true">${escapeHtml(m.icon)}</span>`;
          return `
        <button type="button"
          class="companion-btn companion-btn-${escapeHtml(m.id)} ${m.id === activeMode ? 'active' : ''}"
          data-action="set-companion"
          data-companion="${escapeHtml(m.id)}"
          data-testid="companion-btn-${escapeHtml(m.id)}"
          aria-pressed="${m.id === activeMode ? 'true' : 'false'}">
          ${iconMarkup}
          <span>${escapeHtml(m.labelJa)}</span>
        </button>`;
        })
        .join('')}
    </div>`;
}

function renderCompanionBuddy(companion, effectiveGrade = 1, { isHome = false } = {}) {
  if (EMBED_MODE || !companion || !companion.active) return '';
  const mode = companion.mode;
  const mood = isHome ? companion.homeMood || companion.mood || 'study' : companion.mood || 'study';
  const displayName =
    mode === 'corgi' && uiPrefs.corgiName
      ? uiPrefs.corgiName
      : mode === 'cat' && uiPrefs.catName
        ? uiPrefs.catName
        : companion.nameJa;
  const speechText = isHome
    ? companion.homeSpeechJaAnnotated || companion.homeSpeechJa || companion.speechJaAnnotated || companion.speechJa
    : companion.speechJaAnnotated || companion.speechJa;
  const sparkle = mode === 'cat' ? '💕' : '✨';
  const isStrolling = !isHome && (mood === 'study' || mood === 'hint');
  return `
    <div class="companion-buddy companion-buddy-${escapeHtml(mode)} mood-${escapeHtml(mood)} ${isStrolling ? 'is-strolling' : ''}" data-testid="companion-buddy" data-companion-mode="${escapeHtml(mode)}" data-companion-mood="${escapeHtml(mood)}" data-strolling="${isStrolling ? 'true' : 'false'}">
      <button type="button"
        class="companion-avatar-btn"
        data-action="pet-companion"
        data-testid="companion-pet-btn"
        aria-label="${escapeHtml(displayName)}を なでる"
        title="なでてみて♪">
        <span class="companion-mover" data-testid="companion-mover">${renderCompanionMascotSvg(mode, mood, companion?.costumeId || 'default')}</span>
        <span class="companion-sparkle" aria-hidden="true">${sparkle}</span>
      </button>
      <div class="companion-bubble" data-testid="companion-speech">
        <div class="companion-bubble-head">
          <span class="companion-name-pill">${escapeHtml(displayName)}</span>
          <span class="companion-pet-hint">なでてみて♪</span>
        </div>
        <p class="companion-speech-ja" data-testid="companion-speech-ja">${renderUiJa(speechText, effectiveGrade)}</p>
      </div>
    </div>`;
}

function renderSessionStrip(payload) {
  const sp = payload.sessionProgress;
  if (!sp) return '';
  const pct =
    sp.totalItems > 0
      ? Math.max(0, Math.min(100, Math.round(((sp.finished ? sp.totalItems : sp.currentIndex) / sp.totalItems) * 100)))
      : 0;
  const isReinf = sp.source === 'reinforcement';
  const isPrevReview = sp.source === 'previous_review';

  const isCustomTrack = Boolean(payload.activeTrack?.id && payload.activeTrack.id !== 'mext-elem');
  const activeCourseLabel = isCustomTrack
    ? payload.activeTrack.badgeTextJa || payload.activeTrack.level
    : payload.activeGradeMeta.labelJa;
  const backToCourseLabel = isCustomTrack
    ? `${payload.activeTrack.badgeTextJa || payload.activeTrack.level}に もどる`
    : `${payload.preferences.grade}年生に もどる`;
  let badgeLabel = `${renderAppIcon('book', { size: 17 })} ${escapeHtml(activeCourseLabel)}`;
  let badgeClass = 'session-badge';
  if (isPrevReview) {
    badgeLabel = `${renderAppIcon('repeat', { size: 17 })} ${renderUiJa('{前回|ぜんかい}の れんしゅう', payload.preferences.grade)}`;
    badgeClass = 'session-badge prev-review';
  } else if (isReinf) {
    badgeLabel = `${renderAppIcon('repeat', { size: 17 })} れんしゅうリスト`;
    badgeClass = 'session-badge reinforcement';
  }

  const comboBadge =
    sp.comboStreak >= 2
      ? `<span class="combo-pill" data-testid="combo-streak-pill">${renderAppIcon('flame', { size: 16 })} ${sp.comboStreak}れんぞく</span>`
      : '';
  const setPill =
    !isReinf && !isPrevReview && sp.setLabelJa
      ? `<span class="session-set-pill" data-testid="session-set-badge">${escapeHtml(sp.setLabelJa)}</span>`
      : '';
  const dailyMeta = payload.dailySessions;
  const dailyBadge = dailyMeta
    ? `<span class="session-daily-pill" data-testid="session-daily-badge">きょう ${dailyMeta.sessionsCompletedToday}/${dailyMeta.limit}</span>`
    : '';
  const transitionBanner = !sp.finished ? sp.sectionTransitionBanner || null : null;
  const hasTransition = Boolean(transitionBanner && transitionBanner.messageJa);
  const transitionNoticeHtml = hasTransition
    ? renderSessionTransitionNotice(transitionBanner)
    : '';

  return `
    <div class="session-strip${hasTransition ? ' has-section-transition' : ''}" data-testid="session-strip">
      <div class="session-strip-row">
        <div class="session-strip-meta">
          <span class="${badgeClass}" data-testid="session-source-badge">
            ${badgeLabel}
          </span>
          ${setPill}
          ${dailyBadge}
          <span>もんだい <strong>${Math.min(sp.currentIndex + 1, sp.totalItems)} / ${sp.totalItems}</strong></span>
          ${comboBadge}
          ${isReinf || isPrevReview ? `<button type="button" class="mini-btn" data-action="back-to-curriculum"${dailyMeta?.dailyLimitReached ? ' disabled aria-disabled="true"' : ''}>${escapeHtml(backToCourseLabel)}</button>` : ''}
        </div>
        <div class="progress-track"
          role="progressbar"
          aria-label="もんだいの すすみぐあい"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow="${pct}">
          <div class="progress-fill" style="width:${pct}%"></div>
        </div>
      </div>
      ${transitionNoticeHtml}
    </div>`;
}

function renderSessionOrderBar(payload) {
  if (EMBED_MODE) return '';
  const sp = payload.sessionProgress;
  if (!sp) return '';
  const grade = payload.preferences.grade || 1;
  const splitFlipped = Boolean(payload.preferences.splitFlipped);
  const splitInfo = payload.splitInfo;
  const prevReview = payload.previousReview;
  const dailyLimitReached = Boolean(payload.dailySessions?.dailyLimitReached);
  const flipDisabled = dailyLimitReached || sp.hasAlternativeSet === false;
  const showDisjointBadge = Boolean(splitInfo && sp.source === 'curriculum' && sp.isChained);

  return `
    <div id="session-order-bar"
      class="session-order-bar ${mobileOrderBarOpen ? 'is-mobile-open' : ''}"
      data-testid="session-order-bar">
      <div class="session-order-group" role="group" aria-label="読みと 書きの セット">
        <button type="button"
          class="order-pill flip-pill ${splitFlipped ? 'active' : ''}"
          data-action="toggle-split-flip"
          data-testid="flip-split-btn"
          aria-pressed="${splitFlipped ? 'true' : 'false'}"
          ${flipDisabled ? 'disabled aria-disabled="true"' : ''}
          title="読みと 書きの セットを いれかえる（かんじ かさなり 0）">
          🔄 ${splitFlipped ? 'セットB/A' : renderUiJa('セット{入替|いれかえ}', grade)}
        </button>
      </div>
      <div class="session-order-meta">
        ${
          showDisjointBadge
            ? `<span class="split-info-pill" data-testid="disjoint-split-badge">
                 ✨ ${renderUiJa(`{漢字|かんじ}{重|かさ}なり0 ({読|よ}み${splitInfo.readingItemCount}・{書|か}き${splitInfo.writingItemCount})`, grade)}
               </span>`
            : ''
        }
        ${
          !dailyLimitReached && prevReview?.available
            ? `<button type="button"
                 class="prev-review-pill-btn"
                 data-action="start-previous-review"
                 data-testid="start-previous-review-btn">
                 🔁 ${renderUiJa('{前回|ぜんかい}の れんしゅう', grade)} (${prevReview.count})
               </button>`
            : ''
        }
      </div>
    </div>`;
}

function renderSessionTransitionNotice(banner) {
  if (!banner || !banner.messageJa) return '';
  return `
    <div class="session-transition-notice"
      data-testid="session-transition-notice"
      data-from-mode="${escapeHtml(banner.fromMode || '')}"
      data-to-mode="${escapeHtml(banner.toMode || '')}"
      role="status"
      aria-live="polite"
      aria-atomic="true">
      <span class="session-transition-icon" aria-hidden="true">${renderAppIcon('celebrate', { size: 22 })}</span>
      <span class="session-transition-copy">
        <strong>${escapeHtml(banner.messageJa)}</strong>
      </span>
    </div>`;
}

function renderHintPanel(card) {
  if (!card.hint.visible) return '';
  return `
    <div class="hint-panel" data-testid="english-hint-panel">
      <div class="hint-panel-header">
        <span>${renderAppIcon('hint', { size: 18 })} えいごヒント</span>
        <span>いみ：${escapeHtml(card.hint.vocabMeaningEn)}</span>
      </div>
      <p class="hint-sentence-en" data-testid="english-hint-sentence">${escapeHtml(card.hint.sentenceEn)}</p>
      <p class="hint-vocab-en" data-testid="english-hint-target">もんだいのことば：<strong>${escapeHtml(card.mode === 'writing' ? card.targetReading : card.targetSurface)}</strong> ＝ ${escapeHtml(card.hint.vocabMeaningEn)}</p>
      ${
        card.attempt.recordedInBank
          ? `<span class="hint-bank-note">${renderAppIcon('star', { size: 15 })} ヒントをつかったので れんしゅうリストに いれたよ。</span>`
          : ''
      }
    </div>`;
}

function formatAutoAdvanceCopy(snap) {
  const target = snap?.targetMeta;
  if (!target) {
    return {
      labelJa: '',
      countdownJa: '',
      ariaProgressLabel: 'じどうですすむ カウントダウン',
    };
  }
  if (snap.status === 'disabled') {
    return {
      labelJa: 'じどうですすむ',
      labelJaAnnotated: 'じどうですすむ',
      countdownJa: 'オフ',
      ariaProgressLabel: 'じどうですすむ オフ',
    };
  }
  if (snap.status === 'paused') {
    return {
      labelJa: target.labelJa,
      labelJaAnnotated: target.labelJaAnnotated || target.labelJa,
      countdownJa: `いちじていし（${snap.remainingSeconds}びょう）`,
      ariaProgressLabel: `${target.labelJa} いちじていし（のこり${snap.remainingSeconds}びょう）`,
    };
  }
  if (snap.status === 'fired') {
    return {
      labelJa: 'すすんでいます…',
      labelJaAnnotated: 'すすんでいます…',
      countdownJa: '0びょう',
      ariaProgressLabel: 'つぎへ すすんでいます',
    };
  }
  return {
    labelJa: target.labelJa,
    labelJaAnnotated: target.labelJaAnnotated || target.labelJa,
    countdownJa: `${snap.remainingSeconds}びょう`,
    ariaProgressLabel: `${target.labelJa} ${snap.remainingSeconds}びょう`,
  };
}

function ensureAutoAdvanceAnnouncerEl() {
  let el = document.querySelector('[data-testid="auto-advance-announcer"]');
  if (!el) {
    el = document.createElement('span');
    el.className = 'sr-only';
    el.setAttribute('data-testid', 'auto-advance-announcer');
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-atomic', 'true');
    document.body.appendChild(el);
  }
  return el;
}

function getAutoAdvanceAnnouncement(snap) {
  if (!snap?.visible) {
    lastAutoAdvanceAnnouncementKey = null;
    lastAutoAdvanceAnnouncementStatus = null;
    return '';
  }
  if (lastAutoAdvanceAnnouncementKey !== snap.activeKey) {
    lastAutoAdvanceAnnouncementKey = snap.activeKey;
    lastAutoAdvanceAnnouncementStatus = snap.status;
    return '';
  }
  if (lastAutoAdvanceAnnouncementStatus === snap.status) {
    return '';
  }
  const prevStatus = lastAutoAdvanceAnnouncementStatus;
  lastAutoAdvanceAnnouncementStatus = snap.status;
  if (snap.status === 'paused') {
    return `じどうですすむのを いちじていししました（のこり${snap.remainingSeconds}びょう）。`;
  }
  if (snap.status === 'disabled') {
    return 'じどうですすむを オフにしました。';
  }
  if (snap.status === 'running' && (prevStatus === 'paused' || prevStatus === 'disabled')) {
    return `じどうですすむを さいかいしました。${snap.targetMeta?.labelJa || 'つぎまで'} ${snap.remainingSeconds}びょう。`;
  }
  return '';
}

function renderAutoAdvanceBar(snap, effectiveGrade = 1) {
  if (!snap || !snap.visible) return '';
  const copy = formatAutoAdvanceCopy(snap);
  const isPaused = snap.status === 'paused';
  const isDisabled = snap.status === 'disabled';
  const isFired = snap.status === 'fired';
  const runHidden = isDisabled || isFired;
  const runLabel = isPaused
    ? `${renderAppIcon('play', { size: 15 })} さいかい`
    : `${renderAppIcon('pause', { size: 15 })} いちじていし`;
  const runAriaLabel = isPaused ? 'じどうですすむのを さいかい' : 'じどうですすむのを いちじていし';
  const prefLabel = snap.enabled ? 'じどう：オン' : 'じどう：オフ';
  const prefAriaLabel = snap.enabled
    ? 'じどう：オン（おすと オフ）'
    : 'じどう：オフ（おすと オン）';
  const ratio = Number.isFinite(snap.smoothProgressRatio)
    ? snap.smoothProgressRatio
    : Number.isFinite(snap.progressRatio)
      ? snap.progressRatio
      : 0;
  const clamped = Math.max(0, Math.min(1, ratio));
  const dashOffset = Number(((1 - clamped) * 100).toFixed(2));
  const markerAngleDeg = Number(((1 - clamped) * 360).toFixed(2));

  return `
    <div class="auto-advance-bar is-${escapeHtml(snap.status)}"
      data-testid="auto-advance-bar"
      data-auto-advance-status="${escapeHtml(snap.status)}">
      <div class="auto-advance-info" aria-live="off">
        <div class="auto-advance-dial"
          role="progressbar"
          aria-label="${escapeHtml(copy.ariaProgressLabel)}"
          aria-valuemin="0"
          aria-valuemax="${snap.durationSeconds}"
          aria-valuenow="${snap.remainingSeconds}"
          data-testid="auto-advance-progress"${isDisabled ? ' hidden' : ''}>
          <svg class="auto-advance-ring-svg" viewBox="0 0 44 44" width="42" height="42" aria-hidden="true" focusable="false">
            <circle cx="22" cy="22" r="17" class="auto-advance-ring-track" />
            <circle cx="22" cy="22" r="17" pathLength="100" stroke-dasharray="100"
              class="auto-advance-ring-arc"
              data-testid="auto-advance-fill"
              style="stroke-dashoffset:${dashOffset}" />
            <g class="auto-advance-marker-arm" data-testid="auto-advance-marker" style="transform:rotate(${markerAngleDeg}deg)">
              <circle cx="22" cy="5" r="3.4" class="auto-advance-marker-dot" />
            </g>
          </svg>
          <span class="auto-advance-ring-digit" data-testid="auto-advance-ring-digit" aria-hidden="true">${Math.max(0, snap.remainingSeconds)}</span>
        </div>
        <div class="auto-advance-copy" aria-live="off">
          <span class="auto-advance-label" data-testid="auto-advance-label">${renderUiJa(copy.labelJaAnnotated || copy.labelJa, effectiveGrade)}</span>
          <strong class="auto-advance-countdown" data-testid="auto-advance-countdown">${escapeHtml(copy.countdownJa)}</strong>
        </div>
      </div>
      <div class="auto-advance-actions" aria-live="off">
        <button type="button"
          class="auto-advance-btn auto-advance-run-btn"
          data-action="auto-advance-toggle-run"
          data-testid="auto-advance-toggle-run-btn"
          aria-pressed="${isPaused ? 'true' : 'false'}"
          aria-label="${runAriaLabel}"${runHidden ? ' hidden' : ''}>
          ${runLabel}
        </button>
        <button type="button"
          class="auto-advance-btn auto-advance-pref-btn"
          data-action="auto-advance-toggle-pref"
          data-testid="auto-advance-pref-btn"
          aria-pressed="${snap.enabled ? 'true' : 'false'}"
          aria-label="${prefAriaLabel}">
          ${prefLabel}
        </button>
      </div>
    </div>`;
}

function syncAutoAdvanceUiInPlace() {
  const bar = rootEl.querySelector('[data-testid="auto-advance-bar"]');
  if (!bar) {
    stopAutoAdvanceRaf();
    return;
  }
  const snap = autoAdvanceController.getSnapshot();
  const announcerEl = ensureAutoAdvanceAnnouncerEl();
  if (!snap.visible) {
    stopAutoAdvanceRaf();
    bar.remove();
    getAutoAdvanceAnnouncement(snap);
    announcerEl.textContent = '';
    return;
  }

  const copy = formatAutoAdvanceCopy(snap);
  const isPaused = snap.status === 'paused';
  const isDisabled = snap.status === 'disabled';
  const isFired = snap.status === 'fired';
  bar.className = `auto-advance-bar is-${snap.status}`;
  bar.dataset.autoAdvanceStatus = snap.status;

  const labelEl = bar.querySelector('[data-testid="auto-advance-label"]');
  const effectiveGrade = currentPayload?.card?.sentence?.effectiveGrade || currentPayload?.preferences?.grade || 1;
  if (labelEl) labelEl.innerHTML = renderUiJa(copy.labelJaAnnotated || copy.labelJa, effectiveGrade);
  const countEl = bar.querySelector('[data-testid="auto-advance-countdown"]');
  if (countEl) countEl.textContent = copy.countdownJa;

  const trackEl = bar.querySelector('[data-testid="auto-advance-progress"]');
  if (trackEl) {
    trackEl.hidden = isDisabled;
    trackEl.setAttribute('aria-label', copy.ariaProgressLabel);
    trackEl.setAttribute('aria-valuemax', String(snap.durationSeconds));
    trackEl.setAttribute('aria-valuenow', String(snap.remainingSeconds));
  }
  const smoothRatio =
    snap.status === 'running'
      ? autoAdvanceController.getSmoothProgressRatio()
      : Number.isFinite(snap.smoothProgressRatio)
        ? snap.smoothProgressRatio
        : snap.progressRatio;
  applyAutoAdvanceRingVisual(bar, smoothRatio, snap.remainingSeconds);

  if (snap.status === 'running') {
    startAutoAdvanceRaf();
  } else {
    stopAutoAdvanceRaf();
  }

  const runBtn = bar.querySelector('[data-testid="auto-advance-toggle-run-btn"]');
  if (runBtn) {
    runBtn.hidden = isDisabled || isFired;
    runBtn.innerHTML = isPaused
      ? `${renderAppIcon('play', { size: 15 })} さいかい`
      : `${renderAppIcon('pause', { size: 15 })} いちじていし`;
    runBtn.setAttribute('aria-pressed', isPaused ? 'true' : 'false');
    runBtn.setAttribute('aria-label', isPaused ? 'じどうですすむのを さいかい' : 'じどうですすむのを いちじていし');
  }

  const prefBtn = bar.querySelector('[data-testid="auto-advance-pref-btn"]');
  if (prefBtn) {
    prefBtn.textContent = snap.enabled ? 'じどう：オン' : 'じどう：オフ';
    prefBtn.setAttribute('aria-pressed', snap.enabled ? 'true' : 'false');
    prefBtn.setAttribute(
      'aria-label',
      snap.enabled
        ? 'じどう：オン（おすと オフ）'
        : 'じどう：オフ（おすと オン）'
    );
  }

  const announcement = getAutoAdvanceAnnouncement(snap);
  if (announcement) {
    announcerEl.textContent = announcement;
  }
}

function renderFeedbackBanner(attempt, companion = null, autoAdvanceSnapshot = null, effectiveGrade = 1) {
  if (!attempt.feedbackJa) return '';
  const isCorrect = attempt.status === 'correct';
  const coinAward = attempt.coinAward;
  const coinHtml =
    coinAward && coinAward.delta > 0
      ? `<div class="coin-award-row" data-testid="coin-award-badge">
           <span class="coin-delta-pill">${renderCoin(16)} +${coinAward.delta} コイン!</span>
           ${(coinAward.breakdown || [])
             .map((b) => `<span class="coin-breakdown-chip">${escapeHtml(b.labelJa)} +${b.amount}</span>`)
             .join('')}
         </div>`
      : '';
  const autoAdvanceHtml = isCorrect ? renderAutoAdvanceBar(autoAdvanceSnapshot, effectiveGrade) : '';
  return `
    <div class="feedback-banner ${escapeHtml(attempt.status)}" data-testid="attempt-feedback" role="status" aria-live="polite" aria-atomic="false">
      <div class="feedback-banner-main">
        ${isCorrect ? renderCompanionStampSvg(companion?.stampKind) : ''}
        <div style="flex:1;min-width:0;">
          <p class="feedback-ja">${renderUiJa(attempt.feedbackJaAnnotated || attempt.feedbackJa, effectiveGrade)}</p>
          ${coinHtml}
        </div>
      </div>
      ${autoAdvanceHtml}
    </div>`;
}

function renderMorphemeTiles(card) {
  // KID-11: Hide mysterious "？ G1" placeholder chips in Writing Mode until Hint or Answer Reveal
  if (card.mode === 'writing' && !card.hint.visible && !card.attempt.canAdvance) {
    return '';
  }
  const showChars = card.mode === 'reading' || card.attempt.canAdvance;
  const showMeanings = card.hint.visible;
  const chips = card.kanjiNotes
    .map(
      (n) => `
      <span class="morpheme-chip">
        <span class="morpheme-char">${showChars ? escapeHtml(n.char) : '？'}</span>
        <span class="morpheme-grade">${escapeHtml(n.gradeLabelJa || (n.grade >= 7 ? '中・高' : `小${n.grade}`))}</span>
        ${showMeanings ? `<span class="morpheme-meaning">${escapeHtml(n.meaningEn)}</span>` : ''}
      </span>`
    )
    .join('');

  return `
    <div class="morpheme-row" data-testid="morpheme-tiles">
      <span class="morpheme-label">ことば：</span>
      <div class="morpheme-list">
        ${chips}
      </div>
    </div>`;
}

function renderListenButton(card) {
  if (!card?.audio) return '';
  const isMasked = Boolean(card.audio.masked);
  const soundOn = audioPlayer.isSoundEnabled();
  const speaking = audioPlayer.isSpeaking();
  const iconHtml = renderAppIcon(soundOn ? 'sound-on' : 'sound-off', { size: 18 });
  const label = isMasked ? `${iconHtml} きく ♪` : `${iconHtml} きく`;
  const title = getListenButtonTitle(isMasked, soundOn);
  return `
    <button type="button"
      class="listen-btn ${isMasked ? 'is-masked' : ''} ${speaking ? 'is-speaking' : ''} ${soundOn ? '' : 'is-muted'}"
      data-action="listen-sentence"
      data-testid="listen-sentence-btn"
      data-audio-masked="${isMasked ? 'true' : 'false'}"
      aria-pressed="${speaking ? 'true' : 'false'}"
      aria-busy="${speaking ? 'true' : 'false'}"
      title="${title}"
      aria-label="${title}">
      ${label}
    </button>`;
}

function renderReadingStage(payload, autoAdvanceSnapshot = null) {
  const card = payload.card;
  const ex = card.readingExercise;
  const attempt = card.attempt;
  const locked = attempt.canAdvance;
  const effectiveGrade = card.sentence?.effectiveGrade || payload.preferences.grade;
  const showChoices = Boolean(ex.choiceHintVisible) && Array.isArray(ex.choices) && ex.choices.length > 0;

  const normalizedSubmitted = ex.submittedReading ? romajiToHiragana(ex.submittedReading) : '';

  const choicesHtml = showChoices
    ? ex.choices
        .map((choice) => {
          let cls = 'choice-btn';
          if (attempt.status === 'correct' && choice === ex.expectedReading) cls += ' correct';
          else if (attempt.status === 'gave_up' && choice === ex.expectedReading) cls += ' correct';
          else if (
            attempt.status === 'incorrect' &&
            (choice === ex.submittedReading || (normalizedSubmitted && choice === normalizedSubmitted))
          ) {
            cls += ' wrong';
          }
          return `
        <button type="button"
          class="${cls}"
          data-action="choose-reading"
          data-reading="${escapeHtml(choice)}"
          data-testid="reading-choice-${escapeHtml(choice)}"
          ${locked ? 'disabled' : ''}>
          ${escapeHtml(choice)}
        </button>`;
        })
        .join('')
    : '';

  const inputValue = locked ? ex.submittedReading || '' : cachedReadingDraft;
  const hasReadingInput = Boolean(inputValue.trim());
  const submitDisabled = locked || !hasReadingInput;
  const showRomajiPreview = hasReadingInput && containsRomaji(inputValue);
  const romajiPreviewKana = showRomajiPreview ? romajiToHiragana(inputValue) : '';

  const isCustomTrack = Boolean(payload.activeTrack?.id && payload.activeTrack.id !== 'mext-elem');
  const isLowerGradeReview =
    !isCustomTrack &&
    payload.sessionProgress?.source === 'curriculum' &&
    Number.isInteger(card.itemGrade) &&
    card.itemGrade < payload.preferences.grade;
  const enCardGlossHtml =
    card.showEnglishHintOnCard && card.targetMeaningEn
      ? `<div class="kid-card-en-gloss" data-testid="kid-card-en-gloss">🌐 Meaning: <strong>${escapeHtml(card.targetMeaningEn)}</strong></div>`
      : '';
  const reviewPillHtml = isLowerGradeReview
    ? `<span class="lower-grade-review-pill" data-testid="lower-grade-review-pill">${renderUiJa(`小${card.itemGrade}の ふくしゅう`, effectiveGrade)}</span>`
    : '';
  const eyebrowHtml = BUILDER_MODE || EMBED_MODE
    ? `<div class="card-eyebrow">
         <span class="furigana-rule-pill" data-testid="furigana-rule-badge">
           ✓ ${escapeHtml(card.sentence.furiganaRuleLabelJa || `${card.sentence.effectiveGrade}年生より上の かんじに ふりがなが つくよ`)}（${card.sentence.stats.outOfGradeCount}こ）
         </span>
         <span class="furigana-rule-pill">たいしょう：${escapeHtml(card.itemGradeLabelJa || (card.itemGrade >= 7 ? '中学・高校' : `小学${card.itemGrade}年`))}・読み</span>
         ${reviewPillHtml}
       </div>`
    : reviewPillHtml
      ? `<div class="card-eyebrow">${reviewPillHtml}</div>`
      : '';

  return `
    <main class="practice-stage reading-layout" tabindex="-1">
      <section class="card prompt-pane" data-testid="reading-card">
        ${eyebrowHtml}

        <div class="sentence-box" data-testid="sentence-display">
          <div class="sentence-box-row">
            <p class="sentence-jp">${renderSentenceTokens(card.sentence.tokens)}</p>
            ${renderListenButton(card)}
          </div>
          ${enCardGlossHtml}
        </div>

        ${renderMorphemeTiles(card)}
        ${renderHintPanel(card)}
        ${renderFeedbackBanner(attempt, payload.companion, autoAdvanceSnapshot, effectiveGrade)}

        <form class="reading-input-block" data-action="reading-form" autocomplete="off">
          <label class="reading-input-label" for="reading-text-input">
            ひらがな または ローマじで よみかたを いれよう（れい：sakura → さくら）
          </label>
          <div class="reading-input-row">
            <input type="text"
              id="reading-text-input"
              class="reading-input"
              value="${escapeHtml(inputValue)}"
              placeholder="ひらがな / ローマじ…"
              autocomplete="off"
              autocorrect="off"
              autocapitalize="none"
              spellcheck="false"
              aria-autocomplete="none"
              enterkeyhint="go"
              data-form-type="other"
              data-lpignore="true"
              data-testid="reading-text-input"
              ${locked ? 'disabled' : ''} />
            ${
              attempt.canAdvance
                ? `<button type="button"
                     class="btn btn-success"
                     data-action="next-item"
                     data-testid="next-item-btn">
                     つぎの ぶんへ →
                   </button>`
                : `<button type="submit"
                     class="btn btn-primary"
                     data-testid="reading-submit-btn"
                     ${submitDisabled ? 'disabled' : ''}
                     aria-disabled="${submitDisabled ? 'true' : 'false'}"${!hasReadingInput ? ` title="${EMPTY_READING_CHECK_HINT}"` : ''}>
                     チェック
                   </button>`
            }
          </div>
          <div class="romaji-preview" data-testid="romaji-preview" aria-live="polite"${showRomajiPreview ? '' : ' hidden'}>
            <span class="romaji-preview-arrow" aria-hidden="true">→</span>
            <span class="romaji-preview-kana" data-testid="romaji-preview-kana">${escapeHtml(romajiPreviewKana)}</span>
          </div>
        </form>

        ${
          showChoices
            ? `<div class="choice-hint-section" data-testid="choice-hint-panel">
                 <div class="choice-hint-header">
                   <span>${renderAppIcon('target', { size: 18 })} 4つのヒント</span>
                   ${card.hint.visible ? '' : `<span class="choice-hint-bank-note">${renderAppIcon('star', { size: 15 })} れんしゅうリストに いれたよ</span>`}
                 </div>
                 <div class="reading-choices" data-testid="reading-choices">
                   ${choicesHtml}
                 </div>
               </div>`
            : ''
        }

        <div class="action-bar split-action-bar">
          <div class="action-group">
            <button type="button" class="btn btn-hint" data-action="activate-hint" data-testid="hint-btn" aria-pressed="${card.hint.visible ? 'true' : 'false'}" ${card.hint.visible ? 'disabled' : ''}>
              ${renderAppIcon('hint', { size: 18 })} ${escapeHtml(card.hint.buttonLabelJa || (card.hint.visible ? 'えいごヒント ひょうじ中' : 'えいごヒント'))}
            </button>
            <button type="button" class="btn btn-hint" data-action="activate-choice-hint" data-testid="choice-hint-btn" aria-pressed="${ex.choiceHintVisible ? 'true' : 'false'}" ${ex.choiceHintVisible || locked ? 'disabled' : ''}>
              ${renderAppIcon('target', { size: 18 })} ${escapeHtml(ex.choiceHintButtonLabelJa || (ex.choiceHintVisible ? '4たくヒント ひょうじ中' : '4たくヒント'))}
            </button>
          </div>
          <div class="secondary-escape-group">
            <button type="button"
              class="btn btn-giveup btn-quiet-escape ${giveUpArmed ? 'is-armed' : ''}"
              data-action="give-up"
              data-testid="giveup-btn"
              data-giveup-armed="${giveUpArmed ? 'true' : 'false'}"
              ${locked ? 'disabled' : ''}>
              ${giveUpArmed ? `${renderAppIcon('warning', { size: 17 })} もう1かいおす・よみかたをみる` : `${renderAppIcon('flag', { size: 17 })} こたえをみる（よみかた）`}
            </button>
            <button type="button" class="btn btn-quiet-escape" data-action="skip-item" data-testid="skip-btn" ${locked ? 'disabled' : ''}>
              ${renderAppIcon('skip', { size: 17 })} スキップ
            </button>
          </div>
        </div>
        ${renderCompanionBuddy(payload.companion, effectiveGrade)}
      </section>
    </main>`;
}

function renderWritingStage(payload, designSlug, autoAdvanceSnapshot = null) {
  const card = payload.card;
  const ex = card.writingExercise;
  const attempt = card.attempt;
  const locked = attempt.canAdvance;
  const effectiveGrade = card.sentence?.effectiveGrade || payload.preferences.grade;
  const hasTeacherOverlay = isAnyTeacherOverlayAvailable(ex);
  const teacherOverlayVisible = isTeacherOverlayCurrentlyVisible(ex);

  const boxesHtml = ex.boxes
    .map((box) => {
      const evalBadge = box.evaluation
        ? `<span class="box-eval-badge ${box.evaluation.passed ? 'passed' : 'retry'}" data-testid="box-eval-${box.boxIndex}">
             ${box.evaluation.passed ? `✓ ${box.evaluation.score}%` : `${box.evaluation.score}% (${box.evaluation.userStrokeCount}/${box.evaluation.expectedStrokeCount}かく)`}
           </span>`
        : '';
      const showBoxTeacherOverlay = shouldShowTeacherOverlayForBox(box);
      const teacherLegend = box.showTeacherOverlay
        ? `<div class="box-teacher-legend" data-testid="box-teacher-legend-${box.boxIndex}"${showBoxTeacherOverlay ? '' : ' hidden'}>
             <span class="teacher-ink-dot" aria-hidden="true"></span>
             <span>うすいあかの おてほんが うしろに でているよ</span>
           </div>`
        : '';
      const circled = CIRCLED_NUMBERS[box.boxIndex] || `#${box.boxIndex + 1}`;
      return `
        <div class="writing-box-wrapper" data-testid="writing-box-${box.boxIndex}">
          <div class="writing-box-label">
            <span class="writing-box-num">${circled}${box.revealed ? ` ${escapeHtml(box.char)}` : ''}</span>
            <span data-stroke-counter="${box.boxIndex}">0かく</span>
          </div>
          <div class="kanji-canvas-frame">
            <canvas class="kanji-canvas" data-canvas-index="${box.boxIndex}" data-testid="kanji-canvas-${box.boxIndex}"></canvas>
            ${evalBadge}
          </div>
          ${teacherLegend}
          <div class="box-mini-actions">
            <button type="button" class="mini-btn" data-action="undo-box" data-box-index="${box.boxIndex}">↶ もどす</button>
            <button type="button" class="mini-btn" data-action="clear-box" data-box-index="${box.boxIndex}">✕ けす</button>
          </div>
        </div>`;
    })
    .join('');

  const isCustomTrack = Boolean(payload.activeTrack?.id && payload.activeTrack.id !== 'mext-elem');
  const isLowerGradeReview =
    !isCustomTrack &&
    payload.sessionProgress?.source === 'curriculum' &&
    Number.isInteger(card.itemGrade) &&
    card.itemGrade < payload.preferences.grade;
  const enCardGlossHtml =
    card.showEnglishHintOnCard && card.targetMeaningEn
      ? `<div class="kid-card-en-gloss" data-testid="kid-card-en-gloss">🌐 Meaning: <strong>${escapeHtml(card.targetMeaningEn)}</strong></div>`
      : '';
  const reviewPillHtml = isLowerGradeReview
    ? `<span class="lower-grade-review-pill" data-testid="lower-grade-review-pill">${renderUiJa(`小${card.itemGrade}の ふくしゅう`, effectiveGrade)}</span>`
    : '';
  const showSwap = designSlug === 'pencil-workbench';
  const eyebrowHtml = BUILDER_MODE || EMBED_MODE
    ? `<div class="card-eyebrow">
         <span class="furigana-rule-pill" data-testid="furigana-rule-badge">
           ✓ ${escapeHtml(card.sentence.furiganaRuleLabelJa || `${card.sentence.effectiveGrade}年生より上の かんじに ふりがなが つくよ`)}
         </span>
         <span class="furigana-rule-pill" data-testid="writing-target-header">かくことば：「${escapeHtml(card.targetReading)}」</span>
         ${reviewPillHtml}
       </div>`
    : `<div class="card-eyebrow kid-eyebrow">
         <span class="furigana-rule-pill" data-testid="writing-target-header">${renderAppIcon('pencil', { size: 19 })} 「${escapeHtml(card.targetReading)}」を かこう</span>
         ${reviewPillHtml}
       </div>`;

  const demoBoxes = ex.showStrokeOrderDemo ? ex.boxes.filter((box) => Boolean(box.strokeData)) : [];
  const safeActiveDemoIdx =
    demoBoxes.length > 0 ? Math.max(0, Math.min(demoBoxes.length - 1, activeStrokeCharIdx)) : 0;
  const strokeTabsHtml =
    demoBoxes.length > 0
      ? demoBoxes
          .map((box, demoIdx) => {
            const boxNum = Number.isInteger(box.boxIndex) ? box.boxIndex : demoIdx;
            const circled = CIRCLED_NUMBERS[boxNum] || `#${boxNum + 1}`;
            return `
              <button type="button"
                class="mini-btn stroke-char-tab ${demoIdx === safeActiveDemoIdx ? 'active' : ''}"
                role="tab"
                aria-selected="${demoIdx === safeActiveDemoIdx ? 'true' : 'false'}"
                data-action="select-stroke-char"
                data-stroke-char-idx="${demoIdx}"
                data-testid="stroke-tab-${demoIdx}">
                ${circled} ${escapeHtml(box.char)}
              </button>`;
          })
          .join('')
      : '';

  return `
    <main class="practice-stage writing-layout" tabindex="-1">
      <section class="card prompt-pane" data-testid="writing-prompt-pane">
        ${eyebrowHtml}

        <div class="sentence-box" data-testid="sentence-display">
          <div class="sentence-box-row">
            <p class="sentence-jp">${renderSentenceTokens(card.sentence.tokens)}</p>
            ${renderListenButton(card)}
          </div>
          ${enCardGlossHtml}
        </div>

        ${
          demoBoxes.length > 0
            ? `<div class="stroke-demo-section is-compact-tabs" data-testid="stroke-order-demo">
                 <div class="stroke-demo-title">
                   <span data-testid="stroke-demo-heading">${renderAppIcon('brush', { size: 18 })} かきじゅん — ${escapeHtml(card.targetSurface)}</span>
                   <div class="stroke-demo-title-actions">
                     <div class="stroke-char-tabs" role="tablist" aria-label="かきじゅんを みる かんじ">
                       ${strokeTabsHtml}
                     </div>
                     <button type="button" class="mini-btn stroke-replay-all-btn" data-action="replay-all-strokes" data-testid="replay-all-strokes-btn">
                       ↻ ぜんぶみる 1→${demoBoxes.length}
                     </button>
                   </div>
                 </div>
                 <div class="stroke-demo-list is-single-focus" id="stroke-demo-list"></div>
               </div>`
            : ''
        }

        ${renderMorphemeTiles(card)}
        ${renderHintPanel(card)}
        ${renderFeedbackBanner(attempt, payload.companion, autoAdvanceSnapshot, effectiveGrade)}

        <div class="action-bar split-action-bar" style="border-top:none;padding-top:4px;">
          <div class="action-group">
            <button type="button" class="btn btn-hint" data-action="activate-hint" data-testid="hint-btn" aria-pressed="${card.hint.visible ? 'true' : 'false'}" ${card.hint.visible ? 'disabled' : ''}>
              ${renderAppIcon('hint', { size: 18 })} ${escapeHtml(card.hint.buttonLabelJa || (card.hint.visible ? 'えいごヒント ひょうじ中' : 'えいごヒント'))}
            </button>
          </div>
          <div class="secondary-escape-group">
            <button type="button"
              class="btn btn-giveup btn-quiet-escape ${giveUpArmed ? 'is-armed' : ''}"
              data-action="give-up"
              data-testid="giveup-btn"
              data-giveup-armed="${giveUpArmed ? 'true' : 'false'}"
              ${locked ? 'disabled' : ''}>
              ${giveUpArmed ? `${renderAppIcon('warning', { size: 17 })} もう1かいおす・かきじゅんをみる` : `${renderAppIcon('flag', { size: 17 })} こたえをみる（かきじゅん）`}
            </button>
            <button type="button" class="btn btn-quiet-escape" data-action="skip-item" data-testid="skip-btn" ${locked ? 'disabled' : ''}>
              ${renderAppIcon('skip', { size: 17 })} スキップ
            </button>
          </div>
        </div>
      </section>

      <section class="card canvas-pane" data-testid="writing-canvas-pane">
        <div class="writing-toolbar">
          <span class="pencil-badge" data-testid="grid-spec-label">
            ${BUILDER_MODE || EMBED_MODE ? `${renderAppIcon('pencil', { size: 17 })} Apple Pencil・ゆび・4×4 てんせんマス` : `${renderAppIcon('pencil', { size: 17 })} 4×4 ますに かこう`}
          </span>
          <div class="hand-controls">
            ${
              showSwap
                ? `<button type="button"
                     class="mini-btn"
                     data-action="toggle-hand"
                     data-testid="swap-hand-btn"
                     aria-pressed="${payload.preferences.handPreference === 'left' ? 'true' : 'false'}">
                     ${renderAppIcon(payload.preferences.handPreference === 'left' ? 'hand-left' : 'hand-right', { size: 16 })} ${payload.preferences.handPreference === 'left' ? 'ひだりて' : 'みぎて'}
                   </button>`
                : ''
            }
            <button type="button"
              class="mini-btn ${payload.preferences.pencilOnly ? 'active' : ''}"
              data-action="toggle-pencil-only"
              data-testid="pencil-only-toggle"
              aria-pressed="${payload.preferences.pencilOnly ? 'true' : 'false'}">
              ${renderAppIcon('stylus', { size: 16 })} ${payload.preferences.pencilOnly ? 'ペンだけ（オン）' : 'ペン＋ゆび'}
            </button>
            ${
              hasTeacherOverlay
                ? `<button type="button"
                     class="mini-btn ${teacherOverlayVisible ? 'active' : ''}"
                     data-action="toggle-trace"
                     data-testid="trace-ghost-toggle"
                     aria-pressed="${teacherOverlayVisible ? 'true' : 'false'}">
                     ${renderAppIcon('guide', { size: 16 })} ${teacherOverlayVisible ? 'おてほんを かくす' : 'おてほんを みる'}
                   </button>`
                : ''
            }
          </div>
        </div>

        <div class="pencil-touch-alert" data-testid="pencil-only-touch-alert" role="alert"${touchRejectedBannerVisible ? '' : ' hidden'}>
          <span>${renderAppIcon('stylus', { size: 17 })} ペンだけモード中 — ゆびでの かきこみを とめています。</span>
          <button type="button" class="mini-btn active" data-action="disable-pencil-only" data-testid="allow-finger-btn">
            ゆびも つかう
          </button>
        </div>

        <div class="writing-boxes-grid" data-box-count="${ex.boxes.length}" data-testid="writing-boxes-grid">
          ${boxesHtml}
        </div>

        <div class="action-bar">
          <div class="action-group">
            ${
              attempt.canAdvance
                ? `<button type="button"
                     class="btn btn-success"
                     data-action="next-item"
                     data-testid="next-item-btn">
                     つぎの ことばへ →
                   </button>
                   ${
                     attempt.gaveUp && ex.showStrokeOrderDemo
                       ? `<button type="button"
                            class="btn btn-hint"
                            data-action="check-trace"
                            data-testid="check-trace-btn"
                            disabled
                            aria-disabled="true">
                            ${renderAppIcon('pencil', { size: 17 })} なぞりがきを チェック
                          </button>`
                       : ''
                   }`
                : `<button type="button"
                     class="btn btn-primary"
                     data-action="check-writing"
                     data-testid="check-writing-btn"
                     disabled
                     aria-disabled="true"
                     title="${EMPTY_BOXES_CHECK_HINT}">
                     ${renderAppIcon('check', { size: 18 })} チェックする
                   </button>`
            }
            <span class="check-boxes-hint" data-testid="check-boxes-hint" aria-live="polite"${locked ? ' hidden' : ''}>
              0/${ex.boxes.length}マス・すべてのマスに かいてね
            </span>
          </div>
        </div>

        ${
          tracePracticeMessage
            ? `<div class="trace-practice-banner" data-testid="trace-practice-feedback" role="status">${renderAppIcon('sparkle', { size: 17 })} ${renderUiJa(tracePracticeMessage, effectiveGrade)}</div>`
            : ''
        }
        ${renderCompanionBuddy(payload.companion, effectiveGrade)}
      </section>
    </main>`;
}

function renderDailySlotsMarkup(daily, { compact = false } = {}) {
  const slots = Array.isArray(daily?.slots) ? daily.slots : [];
  return `
    <div class="daily-slots ${compact ? 'is-compact' : ''}" data-testid="${compact ? 'complete-daily-slots' : 'home-daily-slots'}" role="list" aria-label="きょうの れんしゅう ${daily?.sessionsCompletedToday || 0} / ${daily?.limit || 4} かい">
      ${slots
        .map((slot) => {
          const icon =
            slot.status === 'completed'
              ? '✓'
              : slot.status === 'in_progress'
                ? '▶'
                : String(slot.number);
          const stateLabel =
            slot.status === 'completed'
              ? 'かんりょう'
              : slot.status === 'in_progress'
                ? 'れんしゅう中'
                : slot.status === 'next'
                  ? 'つぎ'
                  : 'まだ';
          return `
            <div class="daily-slot is-${escapeHtml(slot.status)}"
              role="listitem"
              data-slot-status="${escapeHtml(slot.status)}"
              data-testid="${compact ? 'complete' : 'home'}-daily-slot-${slot.number}"
              aria-label="${slot.number}かいめ：${stateLabel}">
              <span class="daily-slot-circle" aria-hidden="true">${escapeHtml(icon)}</span>
              ${compact ? '' : `<span class="daily-slot-label">${slot.number}かいめ</span>`}
            </div>`;
        })
        .join('')}
    </div>`;
}

function renderHomeScreen(payload) {
  const daily = payload.dailySessions || {
    limit: 4,
    sessionsCompletedToday: 0,
    remainingSessionsToday: 4,
    dailyLimitReached: false,
    nextSetLabelJa: 'セット1',
    slots: [],
    statusMessageJaAnnotated: 'きょうは あと 4かい れんしゅう できるよ！',
  };
  const home = payload.homeScreen || {};
  const grade = payload.preferences?.grade || 1;
  const activeGrade = home.activeGrade || payload.activeGradeMeta || { grade: 1, shortJa: '小1', labelJa: '小学1年生', mextKanjiCount: 80, practiceItemCount: 12, bankActiveCount: 0 };
  const quick = home.quickSummary || { currentStreak: 0, coins: 0, bankActiveCount: 0, previousReviewCount: 0 };
  const hasLocalDraft =
    Boolean(cachedReadingDraft && cachedReadingDraft.trim()) ||
    cachedBoxStrokes.some((strokes) => Array.isArray(strokes) && strokes.length > 0);
  const hasInProgress = Boolean((home.hasInProgressSession || hasLocalDraft) && !daily.dailyLimitReached);
  const inProgress =
    home.inProgressSummary ||
    (hasLocalDraft && payload.sessionProgress
      ? {
          source: payload.sessionProgress.source,
          currentIndex: payload.sessionProgress.currentIndex,
          totalItems: payload.sessionProgress.totalItems,
          remainingItems: Math.max(
            0,
            payload.sessionProgress.totalItems - payload.sessionProgress.currentIndex
          ),
          mode: payload.preferences.mode,
          setLabelJa: payload.sessionProgress.setLabelJa,
        }
      : null);
  const displayDaily =
    hasInProgress && !home.hasInProgressSession && Array.isArray(daily.slots)
      ? {
          ...daily,
          slots: daily.slots.map((slot, idx) =>
            idx === daily.sessionsCompletedToday ? { ...slot, status: 'in_progress' } : slot
          ),
        }
      : daily;
  const prevReview = payload.previousReview;

  const gradeChipsHtml = (payload.grades || [])
    .map(
      (g) => `
      <span class="home-grade-chip ${g.active ? 'is-active' : ''}" data-grade-chip="${g.grade}">
        <span>${escapeHtml(g.shortJa)}</span>
        ${g.bankActiveCount > 0 ? `<span class="home-grade-bank-dot" aria-label="れんしゅう ${g.bankActiveCount}もん">${g.bankActiveCount}</span>` : ''}
      </span>`
    )
    .join('');

  let ctaHtml = '';
  if (daily.dailyLimitReached) {
    ctaHtml = `
      <div class="home-limit-card" data-testid="daily-limit-complete-banner" role="status">
        <div class="home-limit-icon" aria-hidden="true">${renderAppIcon('hanamaru', { size: 36 })}</div>
        <strong class="home-limit-title">${renderUiJa(daily.statusMessageJaAnnotated || daily.statusMessageJa, grade)}</strong>
      </div>
      <div class="home-cta-group">
        <button type="button"
          class="btn btn-primary home-primary-cta"
          data-testid="home-start-session-btn"
          disabled
          aria-disabled="true">
          きょうの ${daily.limit}かい おわり（また あした）
        </button>
        <div class="home-cta-secondary-row">
          <button type="button"
            class="btn btn-success home-secondary-cta"
            data-action="open-student-rewards"
            data-testid="home-open-rewards-btn">
            ${renderAppIcon('gift', { size: 18 })} ごほうびを みる（${quick.coins} ${renderCoin(15)}）
          </button>
          ${
            BUILDER_MODE
              ? `<button type="button"
                   class="btn home-secondary-cta"
                   data-action="open-rewards-hub"
                   data-hub-tab="calendar"
                   data-testid="home-open-calendar-btn">
                   ${renderAppIcon('calendar', { size: 18 })} カレンダーを みる
                 </button>`
              : ''
          }
        </div>
      </div>`;
  } else if (hasInProgress && inProgress) {
    const pos = Math.min((inProgress.currentIndex || 0) + 1, inProgress.totalItems || 1);
    const secondaryLabel =
      home.nextSetHasAlternative === false || (hasLocalDraft && !home.hasInProgressSession)
        ? `${renderAppIcon('sync', { size: 17 })} はじめから やりなおす`
        : `${renderAppIcon('sync', { size: 17 })} あたらしい ${escapeHtml(daily.nextSetLabelJa)}で はじめる`;
    ctaHtml = `
      <div class="home-cta-group">
        <button type="button"
          class="btn btn-primary home-primary-cta"
          data-action="resume-session"
          data-testid="home-resume-session-btn">
          ${renderAppIcon('play', { size: 20 })} つづきから やる（${pos}/${inProgress.totalItems}もんめ）
        </button>
        <button type="button"
          class="btn home-secondary-cta"
          data-action="start-next-session"
          data-testid="home-start-session-btn">
          ${secondaryLabel}
        </button>
      </div>`;
  } else {
    const labelHtml =
      daily.sessionsCompletedToday > 0
        ? `${renderAppIcon('play', { size: 20 })} ${renderUiJa(`つぎの セットを はじめる（${daily.nextSetLabelJa}）`, grade)}`
        : `${renderAppIcon('play', { size: 20 })} ${renderUiJa(`れんしゅうを はじめる（${daily.nextSetLabelJa}）`, grade)}`;
    ctaHtml = `
      <div class="home-cta-group">
        <button type="button"
          class="btn btn-primary home-primary-cta"
          data-action="start-next-session"
          data-testid="home-start-session-btn">
          ${labelHtml}
        </button>
        ${
          prevReview?.available
            ? `<button type="button"
                 class="btn btn-hint home-secondary-cta"
                 data-action="start-previous-review"
                 data-testid="home-previous-review-btn">
                 ${renderAppIcon('repeat', { size: 18 })} ${renderUiJa(`まえの れんしゅう（${prevReview.count}もん）`, grade)}
               </button>`
            : quick.bankActiveCount > 0
              ? `<button type="button"
                   class="btn btn-hint home-secondary-cta"
                   data-action="toggle-bank"
                   data-testid="home-practice-bank-btn">
                   ${renderAppIcon('star', { size: 18 })} ${renderUiJa(`れんしゅうリストから やる（${quick.bankActiveCount}もん）`, grade)}
                 </button>`
              : ''
        }
      </div>`;
  }

  const homeLayoutSlug = uiPrefs.homeLayout || 'bento-split';
  const seasonalEvent = getActiveHomeSeasonalEvent();
  const seasonalGreeting = seasonalEvent
    ? getSeasonalCompanionGreeting(seasonalEvent, payload.companion?.mode)
    : '';
  const homeCompanion =
    seasonalGreeting && payload.companion?.active
      ? {
          ...payload.companion,
          homeSpeechJa: seasonalGreeting,
          homeSpeechJaAnnotated: seasonalGreeting,
          speechJa: seasonalGreeting,
          speechJaAnnotated: seasonalGreeting,
        }
      : payload.companion;
  const companionBottomHtml = renderCompanionBuddy(homeCompanion, grade, { isHome: true });
  const todayKeyForBanner = toLocalDateKey();
  const baseBannerYear = Number(todayKeyForBanner.slice(0, 4)) || new Date().getFullYear();
  const baseBannerMonth = Number(todayKeyForBanner.slice(5, 7)) || 1;
  const bannerYear =
    seasonalEvent?.id === 'new-year' && baseBannerMonth === 12 ? baseBannerYear + 1 : baseBannerYear;
  const seasonalTopBannerHtml = seasonalEvent
    ? renderSeasonalTopBanner(seasonalEvent, {
        year: bannerYear,
      })
    : '';
  const seasonalCornerHtml = seasonalEvent ? renderSeasonalHeroCorner(seasonalEvent) : '';
  const seasonalAttr = seasonalEvent ? ` data-seasonal-event="${escapeHtml(seasonalEvent.id)}"` : '';
  const heroSeasonalClass = seasonalEvent ? ' has-seasonal-event' : '';

  const dailyProgressCardHtml = `
    <div class="home-daily-card ${daily.dailyLimitReached ? 'is-complete' : ''}" data-testid="home-daily-progress">
      <div class="home-daily-head">
        <span class="home-daily-title">${renderAppIcon('calendar', { size: 19 })} ${renderUiJa('きょうの れんしゅう', grade)}</span>
        <strong class="home-daily-count" data-testid="home-daily-count">${renderUiJa(`${daily.sessionsCompletedToday} / ${daily.limit} かい`, grade)}</strong>
      </div>
      ${renderDailySlotsMarkup(displayDaily, { compact: false })}
      <p class="home-daily-message" data-testid="home-daily-status-message">
        ${renderUiJa(daily.statusMessageJaAnnotated || daily.statusMessageJa, grade)}
      </p>
    </div>`;

  const statsCardHtml = `
    <div class="card home-summary-card" data-testid="home-stats-card">
      <div class="home-card-head">
        <h3 class="home-card-title">${renderAppIcon('sparkle', { size: 19 })} ${renderUiJa('きょうの きろく', grade)}</h3>
      </div>
      <div class="home-kpi-row">
        ${
          BUILDER_MODE
            ? `<button type="button"
                 class="home-kpi-btn"
                 data-action="open-rewards-hub"
                 data-hub-tab="calendar"
                 data-testid="home-stat-streak">
                 ${renderAppIcon('flame', { size: 22 })}
                 <strong>${quick.currentStreak}日</strong>
                 <small>${renderUiJa('れんぞく', grade)}</small>
               </button>`
            : `<div class="home-kpi-btn is-static" data-testid="home-stat-streak">
                 ${renderAppIcon('flame', { size: 22 })}
                 <strong>${quick.currentStreak}日</strong>
                 <small>${renderUiJa('れんぞく', grade)}</small>
               </div>`
        }
        <button type="button"
          class="home-kpi-btn"
          data-action="open-student-rewards"
          data-testid="home-stat-coins">
          ${renderCoin(22)}
          <strong>${quick.coins}</strong>
          <small>コイン</small>
        </button>
        <button type="button"
          class="home-kpi-btn"
          data-action="toggle-bank"
          data-testid="home-stat-bank">
          ${renderAppIcon('star', { size: 22 })}
          <strong>${quick.bankActiveCount}</strong>
          <small>${renderUiJa('れんしゅう', grade)}</small>
        </button>
        ${
          !EMBED_MODE
            ? `<button type="button"
                 class="home-kpi-btn is-wardrobe ${(payload.wardrobe?.tickets || 0) > 0 ? 'has-tickets' : ''}"
                 data-action="open-wardrobe"
                 data-testid="home-open-wardrobe-btn">
                 ${renderAppIcon('wardrobe', { size: 22 })}
                 <strong>${
                   (payload.wardrobe?.tickets || 0) > 0
                     ? `${payload.wardrobe.tickets}まい`
                     : `${(payload.wardrobe?.unlockedCostumes || []).length}ちゃく`
                 }</strong>
                 <small>きせかえ</small>
               </button>`
            : ''
        }
      </div>
    </div>`;

  const builderGradeCardHtml = BUILDER_MODE
    ? `<div class="card home-summary-card" data-testid="home-grade-card">
         <div class="home-card-head">
           <h3 class="home-card-title">🎒 いまの ${renderUiJa('{学年|がくねん}', grade)}</h3>
           <strong class="home-grade-badge">${escapeHtml(activeGrade.labelJa)}</strong>
         </div>
         <p class="home-card-meta">
           ${renderUiJa(`かんじ ${activeGrade.mextKanjiCount}{字|じ}・1セット ${activeGrade.practiceItemCount}もん`, grade)}
         </p>
         <div class="home-grade-chips" aria-label="小学1〜6年生 いちらん">
           ${gradeChipsHtml}
         </div>
         <button type="button"
           class="btn home-card-action-btn"
           data-action="open-rewards-hub"
           data-hub-tab="grade"
           data-testid="home-change-grade-btn"
           aria-label="おとな — おとなページを ひらいて 学年を かえる">
           <span aria-hidden="true">🔒</span>
           <span>おとな（学年を かえる）</span>
         </button>
       </div>`
    : '';

  const activeTrackBadgeHtml =
    payload.activeTrack?.id && payload.activeTrack.id !== 'mext-elem'
      ? `<span class="kid-track-badge ${payload.activeTrack.id === 'mext-sec' ? 'is-secondary' : ''}" data-testid="kid-active-track-badge">${escapeHtml(payload.activeTrack.badgeEmoji || '🌍')} ${escapeHtml(payload.activeTrack.badgeTextJa || payload.activeTrack.level)}</span>`
      : '';

  const brandHeadHtml = `
    <div class="home-hero-head">
      <div class="home-hero-brand">
        <div class="home-hero-logo" data-testid="home-app-logo">${renderAppLogoSvg(uiPrefs.appLogoStyle, { size: 52 })}</div>
        <div class="home-hero-copy">
          <div class="home-title-row">
            <h2 class="home-title">${renderUiJa('きょうの かんじ れんしゅう', grade)}</h2>
            ${activeTrackBadgeHtml}
          </div>
          <p class="home-mode-note" data-testid="home-mode-note">
            ${renderUiJa(home.modeNoteJaAnnotated || '{読|よ}み と {書|か}き を こうご に れんしゅうするよ！（かんじ かさなり 0）', grade)}
          </p>
        </div>
      </div>
      ${BUILDER_MODE ? renderCompanionSwitcher(payload) : ''}
    </div>`;

  if (homeLayoutSlug === 'cockpit-strip') {
    return `
      <main class="home-screen home-layout-cockpit-strip" data-testid="home-screen" data-home-layout="cockpit-strip"${seasonalAttr} tabindex="-1">
        ${seasonalTopBannerHtml}
        <section class="card home-cockpit-top${heroSeasonalClass}">
          ${seasonalCornerHtml}
          ${brandHeadHtml}
          ${dailyProgressCardHtml}
        </section>
        <div class="home-horizontal-split">
          <section class="card home-action-panel" data-testid="home-primary-cta-area">
            ${ctaHtml}
          </section>
          ${statsCardHtml}
        </div>
        ${builderGradeCardHtml}
        ${companionBottomHtml ? `<div class="home-bottom-companion">${companionBottomHtml}</div>` : ''}
      </main>`;
  }

  if (homeLayoutSlug === 'poster-columns') {
    return `
      <main class="home-screen home-layout-poster-columns" data-testid="home-screen" data-home-layout="poster-columns"${seasonalAttr} tabindex="-1">
        ${seasonalTopBannerHtml}
        <div class="home-horizontal-split is-equal">
          <section class="card home-hero-card${heroSeasonalClass}">
            ${seasonalCornerHtml}
            ${brandHeadHtml}
            ${dailyProgressCardHtml}
            <div class="home-cta-area" data-testid="home-primary-cta-area">
              ${ctaHtml}
            </div>
          </section>
          <div class="home-right-stack">
            ${statsCardHtml}
            ${builderGradeCardHtml}
          </div>
        </div>
        ${companionBottomHtml ? `<div class="home-bottom-companion">${companionBottomHtml}</div>` : ''}
      </main>`;
  }

  // Default: 案1 `bento-split` (Left = Start/Daily Progress, Right = Today's Stats + Bottom Companion)
  return `
    <main class="home-screen home-layout-bento-split" data-testid="home-screen" data-home-layout="bento-split"${seasonalAttr} tabindex="-1">
      ${seasonalTopBannerHtml}
      <div class="home-horizontal-split">
        <section class="card home-hero-card${heroSeasonalClass}">
          ${seasonalCornerHtml}
          ${brandHeadHtml}
          ${dailyProgressCardHtml}
          <div class="home-cta-area" data-testid="home-primary-cta-area">
            ${ctaHtml}
          </div>
        </section>
        <div class="home-right-stack">
          ${statsCardHtml}
          ${builderGradeCardHtml}
          ${companionBottomHtml}
        </div>
      </div>
    </main>`;
}

function renderSessionComplete(payload) {
  const sp = payload.sessionProgress;
  const daily = payload.dailySessions || {
    limit: 4,
    sessionsCompletedToday: 0,
    remainingSessionsToday: 4,
    dailyLimitReached: false,
    nextSetLabelJa: 'セット1',
    slots: [],
    statusMessageJaAnnotated: '',
  };
  const dailyLimitReached = Boolean(daily.dailyLimitReached);
  const tier = sp?.completionTier || 'hanamaru';
  const isSkippedAll = tier === 'skipped_all';
  const isReinf = sp?.source === 'reinforcement' || Boolean(sp?.isReinforcement);
  const readingCount = payload.learningBank.allGrades.readingCount;
  const writingCount = payload.learningBank.allGrades.writingCount;
  const hasBankItems = readingCount > 0 || writingCount > 0;
  const prevReview = payload.previousReview;
  const hasPrevReview = Boolean(prevReview?.available);
  const totalCoins = payload.rewards?.coins || 0;
  const rules = payload.rewards?.rules || {};
  const cleanCoinReward = Number.isFinite(rules.CLEAN_CORRECT) ? rules.CLEAN_CORRECT : 10;
  const minEffortCoinReward = Number.isFinite(rules.MIN_EFFORT_COINS) ? rules.MIN_EFFORT_COINS : 1;
  const streakDays = payload.streakCalendar?.stats?.currentStreak || 0;
  const summaryJaAnnotated =
    sp?.completionSummaryJaAnnotated ||
    sp?.completionSummaryJa ||
    (isReinf
      ? `れんしゅうリスト（${payload.preferences.mode === 'writing' ? '{書|か}き' : '{読|よ}み'}）{全|ぜん}${sp.totalItems}もん かんりょう！`
      : `${payload.preferences.grade}年生の${payload.preferences.mode === 'writing' ? '{書|か}き' : '{読|よ}み'}もんだい {全|ぜん}${sp.totalItems}もん かんりょう！`);

  const headingHtml = dailyLimitReached
    ? `きょうの ${daily.limit}かい おわり！すごい！`
    : isSkippedAll
      ? 'つぎは いっしょに やってみよう！'
      : tier === 'effort'
        ? 'よく がんばったね！'
        : 'おつかれさま！';

  const completionHeroHtml = isSkippedAll
    ? `<div class="complete-nudge-icon" aria-hidden="true">${renderAppIcon('sprout', { size: 40 })}</div>`
    : renderHanamaruStampMarkup(
        sp?.completionStamp || {
          type: 'hanamaru',
          labelJa: 'はなまる',
          variant: payload.companion?.stampKind || 'hanamaru',
          tier,
        }
      );

  const bankButtonsMarkup = (className) => `
    ${
      readingCount > 0
        ? `<button type="button" class="${className}" data-action="start-reinforcement" data-mode="reading" data-scope="all" data-testid="review-reading-bank-from-complete">
             ${renderAppIcon('book', { size: 18 })} ${renderUiJa('{読|よ}みの れんしゅう', payload.preferences.grade)} (${readingCount})
           </button>`
        : ''
    }
    ${
      writingCount > 0
        ? `<button type="button" class="${className}" data-action="start-reinforcement" data-mode="writing" data-scope="all" data-testid="review-writing-bank-from-complete">
             ${renderAppIcon('pencil', { size: 18 })} ${renderUiJa('{書|か}きの れんしゅう', payload.preferences.grade)} (${writingCount})
           </button>`
        : ''
    }`;

  let reviewDecisionHtml = '';
  if (dailyLimitReached) {
    reviewDecisionHtml = `
      <div class="complete-decision-card is-daily-limit" data-testid="daily-limit-complete-banner" role="status">
        <div class="complete-decision-copy">
          <span class="complete-decision-badge is-done">${renderAppIcon('hanamaru', { size: 16 })} きょう ${daily.sessionsCompletedToday} / ${daily.limit} かい</span>
          <h3 class="complete-decision-title">きょうは おしまい！</h3>
          <p class="complete-decision-desc">${renderUiJa(daily.statusMessageJaAnnotated || daily.statusMessageJa, payload.preferences.grade)}</p>
        </div>
        <button type="button"
          class="btn complete-decision-btn"
          data-testid="restart-session-btn"
          disabled
          aria-disabled="true">
          また あした れんしゅうしよう
        </button>
      </div>`;
  } else if (hasPrevReview) {
    reviewDecisionHtml = `
      <div class="complete-decision-card is-review" data-testid="complete-decision-review">
        <div class="complete-decision-copy">
          <span class="complete-decision-badge">${renderCoin(16)} +${minEffortCoinReward}〜${cleanCoinReward} コインが もらえるよ！</span>
          <h3 class="complete-decision-title">まちがえたところを ふくしゅう</h3>
          <p class="complete-decision-desc">さっきの ${prevReview.count}もんに もう1かい チャレンジ！</p>
        </div>
        <button type="button"
          class="btn btn-primary complete-decision-btn"
          data-action="start-previous-review"
          data-testid="start-previous-review-from-complete">
          ${renderAppIcon('repeat', { size: 18 })} まえの れんしゅう (${prevReview.count})
        </button>
      </div>`;
  } else if (hasBankItems) {
    reviewDecisionHtml = `
      <div class="complete-decision-card is-review" data-testid="complete-decision-review">
        <div class="complete-decision-copy">
          <span class="complete-decision-badge">${renderCoin(16)} +${minEffortCoinReward}〜${cleanCoinReward} コインが もらえるよ！</span>
          <h3 class="complete-decision-title">まちがえたところを ふくしゅう</h3>
          <p class="complete-decision-desc">れんしゅうリストを クリアして コインを ゲットしよう！</p>
        </div>
        <div class="complete-decision-btn-group">
          ${bankButtonsMarkup('btn btn-primary complete-decision-btn')}
        </div>
      </div>`;
  } else {
    reviewDecisionHtml = `
      <div class="complete-decision-card is-review" data-testid="complete-decision-review">
        <div class="complete-decision-copy">
          <span class="complete-decision-badge">${renderAppIcon('sparkle', { size: 16 })} まちがえ ゼロ！</span>
          <h3 class="complete-decision-title">もう1かい チャレンジ</h3>
          <p class="complete-decision-desc">あたらしい ${escapeHtml(daily.nextSetLabelJa)}で さらに コインが もらえるよ！</p>
        </div>
        <button type="button"
          class="btn btn-primary complete-decision-btn"
          data-action="start-next-session"
          data-testid="restart-session-btn">
          ${renderAppIcon('shuffle', { size: 18 })} つぎの ${escapeHtml(daily.nextSetLabelJa)}を はじめる
        </button>
      </div>`;
  }

  const rewardDecisionHtml = !EMBED_MODE
    ? `
      <div class="complete-decision-card is-reward" data-testid="complete-decision-reward">
        <div class="complete-decision-copy">
          <span class="complete-decision-badge is-coin">${renderCoin(16)} いま ${totalCoins} コイン</span>
          <h3 class="complete-decision-title">ごほうびを えらぶ</h3>
          <p class="complete-decision-desc">おうちの ひとと いっしょに みて おはなししよう！</p>
        </div>
        <button type="button"
          class="btn btn-success complete-decision-btn"
          data-action="open-student-rewards"
          data-testid="open-rewards-from-complete"
          aria-haspopup="dialog"
          aria-expanded="${studentRewardsOpen ? 'true' : 'false'}">
          ${renderAppIcon('gift', { size: 18 })} ごほうびを えらぶ (${totalCoins} ${renderCoin(15)})
        </button>
      </div>`
    : '';

  const showRestartInSecondary = !dailyLimitReached && (hasPrevReview || hasBankItems);
  const secondaryActionsHtml = `
    <div class="complete-secondary-actions" data-testid="complete-secondary-actions">
      ${
        !EMBED_MODE
          ? `<button type="button" class="btn complete-secondary-btn" data-action="go-home" data-testid="complete-home-btn">
               ${renderAppIcon('home', { size: 18 })} ホームへ もどる
             </button>`
          : ''
      }
      ${
        !EMBED_MODE && !dailyLimitReached
          ? `<button type="button" class="btn complete-secondary-btn" data-action="toggle-split-flip" data-testid="flip-and-replay-btn">
               ${renderAppIcon('sync', { size: 18 })} ${renderUiJa('{読|よ}み{書|か}き{入替|いれかえ}でもう1かい', payload.preferences.grade)}
             </button>`
          : ''
      }
      ${
        showRestartInSecondary
          ? `<button type="button" class="btn complete-secondary-btn" data-action="start-next-session" data-testid="restart-session-btn">
               ${renderAppIcon('shuffle', { size: 18 })} つぎの ${escapeHtml(daily.nextSetLabelJa)}を はじめる
             </button>`
          : ''
      }
      ${!dailyLimitReached && hasPrevReview && hasBankItems ? bankButtonsMarkup('btn complete-secondary-btn') : ''}
    </div>`;

  const completeDailyHtml = !EMBED_MODE
    ? `
      <div class="complete-daily-progress" data-testid="complete-daily-progress">
        <span class="complete-daily-label">きょうの れんしゅう：<strong>${daily.sessionsCompletedToday} / ${daily.limit} かい</strong></span>
        ${renderDailySlotsMarkup(daily, { compact: true })}
      </div>`
    : '';

  return `
    <main class="practice-stage complete-stage" tabindex="-1">
      <section class="card complete-card tier-${escapeHtml(tier)}" data-testid="session-complete-card" data-completion-tier="${escapeHtml(tier)}" tabindex="-1">
        ${completionHeroHtml}
        <h2>${headingHtml}</h2>
        ${completeDailyHtml}
        ${renderCompanionBuddy(payload.companion, payload.preferences.grade)}
        <p class="complete-summary-text" data-testid="session-complete-summary">
          ${renderUiJa(summaryJaAnnotated, payload.preferences.grade)}
        </p>
        <div class="complete-decision-grid ${EMBED_MODE ? 'is-single-choice' : ''}" data-testid="complete-decision-grid">
          ${reviewDecisionHtml}
          ${rewardDecisionHtml}
        </div>
        <div class="complete-stats" data-testid="complete-stats">
          <div class="complete-stats-inline">
            <span class="complete-stat-chip" data-testid="session-complete-coins">
              ${renderCoin(16)} +${sp.coinsEarnedThisSession || 0} もらったコイン${sp.completionBonusCoins > 0 ? `（ボーナス +${sp.completionBonusCoins}）` : ''}
            </span>
            <span class="complete-stat-chip" data-testid="session-complete-streak">
              ${renderAppIcon('flame', { size: 17 })} ${streakDays}日 ${renderUiJa('れんぞく{学習|がくしゅう}', payload.preferences.grade)}
            </span>
          </div>
          <details class="complete-stats-details" data-testid="complete-stats-details">
            <summary class="complete-stats-toggle" data-testid="complete-stats-toggle">くわしい きろくを みる</summary>
            <div class="complete-stats-breakdown">
              <span class="complete-stat-detail"><strong>${sp.cleanCorrectCount}</strong> バッチリせいかい</span>
              <span class="complete-stat-detail"><strong>${sp.hintedCount}</strong> ヒント</span>
              <span class="complete-stat-detail"><strong>${sp.giveUpCount}</strong> こたえをみた</span>
              <span class="complete-stat-detail"><strong>${sp.skipCount}</strong> スキップ</span>
            </div>
          </details>
        </div>
        ${secondaryActionsHtml}
      </section>
    </main>`;
}

function renderStarMeter(cleanStreak) {
  const filled = Math.max(0, Math.min(2, Number(cleanStreak) || 0));
  return `${'★'.repeat(filled)}${'☆'.repeat(2 - filled)}`;
}

function renderLearningBankDrawer(payload, { entering = false } = {}) {
  if (!bankDrawerOpen) return '';
  const enterCls = entering ? ' is-entering' : '';
  const bank = payload.learningBank;
  const entries = bank.entries;
  const grade = payload.preferences.grade || 1;
  const dailyLimitReached = Boolean(payload.dailySessions?.dailyLimitReached);

  const itemsHtml =
    entries.length === 0
      ? `<p style="color:var(--ink-muted);margin:6px 0;">れんしゅうリストは からっぽだよ！ヒントを つかったり、こたえを みたり、スキップした ことばが ここに ならぶよ。★★を あつめよう！</p>`
      : `<div class="bank-list">
          ${entries
            .map((e) => {
              const tags = [];
              if (e.hintCount > 0) tags.push(`<span class="bank-tag reason">ヒント ×${e.hintCount}</span>`);
              if (e.giveUpCount > 0) tags.push(`<span class="bank-tag reason">こたえ ×${e.giveUpCount}</span>`);
              if (e.skipCount > 0) tags.push(`<span class="bank-tag reason">スキップ ×${e.skipCount}</span>`);
              if (e.wrongCount > 0) tags.push(`<span class="bank-tag reason">もう1かい ×${e.wrongCount}</span>`);
              const stars = renderStarMeter(e.cleanStreak);
              return `
                <button type="button"
                  class="bank-item-card is-clickable"
                  data-action="practice-bank-item"
                  data-item-id="${escapeHtml(e.itemId)}"
                  data-mode="${escapeHtml(e.mode)}"
                  data-testid="bank-entry-${escapeHtml(e.key)}"
                  ${dailyLimitReached ? 'disabled aria-disabled="true"' : ''}
                  title="おして「${escapeHtml(e.vocab)}」を れんしゅうする">
                  <div class="bank-item-top">
                    <span class="bank-item-vocab">${escapeHtml(e.vocab)} <small class="bank-item-reading">(${escapeHtml(e.reading)})</small></span>
                    <span class="bank-tag mode-${e.mode}">${renderUiJa(e.mode === 'reading' ? '{読|よ}み' : '{書|か}き', grade)}・${escapeHtml(e.gradeLabelJa || (e.grade >= 7 ? '中・高' : `小${e.grade}`))}</span>
                  </div>
                  <div class="bank-item-mid">
                    <span class="bank-stars" aria-label="ほし ${e.cleanStreak}/2">${stars}</span>
                  </div>
                  <div class="bank-tag-row">
                    ${tags.join('')}
                    <span class="bank-tag bank-tap-cta">${dailyLimitReached ? 'また あした' : 'やってみる →'}</span>
                  </div>
                </button>`;
            })
            .join('')}
        </div>`;

  return `
    <div class="bank-drawer-backdrop${enterCls}" data-testid="learning-bank-backdrop">
      <section class="bank-drawer${enterCls}"
        data-testid="learning-bank-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="れんしゅうリスト"
        tabindex="-1">
        <div class="bank-drawer-header">
          <div class="bank-drawer-head-row">
            <div>
              <h2 class="bank-drawer-title">${renderAppIcon('star', { size: 22 })} れんしゅうリスト</h2>
              <span style="font-size:12.5px;color:var(--ink-muted);">
                あと：<strong>${bank.allGrades.activeCount}</strong>もん（${renderUiJa('{読|よ}み', grade)} ${bank.allGrades.readingCount}・${renderUiJa('{書|か}き', grade)} ${bank.allGrades.writingCount}）・マスター：<strong>${bank.allGrades.graduatedCount}</strong>もん
              </span>
              <p class="bank-graduation-note" data-testid="bank-graduation-explainer" style="font-size:12px;color:var(--ink-muted);margin:4px 0 0;">
                ${dailyLimitReached ? `きょうの ${payload.dailySessions.limit}かいは おわったよ！また あした れんしゅうしよう！` : '2かい れんぞくで ヒントなしせいかいすると ★★ マスター！ことばを おすと すぐ れんしゅう できるよ！'}
              </p>
            </div>
            <button type="button" class="mini-btn bank-close-x" data-action="toggle-bank" data-testid="close-learning-bank-btn" aria-label="れんしゅうリストを とじる">✕</button>
          </div>
          <div class="action-group bank-drawer-actions">
            ${
              !dailyLimitReached && payload.previousReview?.available
                ? `<button type="button" class="btn btn-success" data-action="start-previous-review" data-testid="practice-previous-review-drawer-btn">
                     ${renderAppIcon('repeat', { size: 18 })} まえの れんしゅう (${payload.previousReview.count})
                   </button>`
                : ''
            }
            ${
              !dailyLimitReached && bank.allGrades.readingCount > 0 && bank.allGrades.writingCount > 0
                ? `<button type="button" class="btn btn-primary" data-action="start-reinforcement" data-mode="chained" data-scope="all" data-testid="practice-chained-bank-btn">
                     ${renderAppIcon('bolt', { size: 18 })} ${renderUiJa('{読|よ}み＋{書|か}き', grade)} (${bank.allGrades.activeCount})
                   </button>`
                : ''
            }
            ${
              !dailyLimitReached && bank.allGrades.readingCount > 0
                ? `<button type="button" class="btn btn-primary" data-action="start-reinforcement" data-mode="reading" data-scope="all" data-testid="practice-reading-bank-btn">
                     ${renderAppIcon('book', { size: 18 })} ${renderUiJa('{読|よ}みを れんしゅう', grade)} (${bank.allGrades.readingCount})
                   </button>`
                : ''
            }
            ${
              !dailyLimitReached && bank.allGrades.writingCount > 0
                ? `<button type="button" class="btn btn-giveup" data-action="start-reinforcement" data-mode="writing" data-scope="all" data-testid="practice-writing-bank-btn">
                     ${renderAppIcon('pencil', { size: 18 })} ${renderUiJa('{書|か}きを れんしゅう', grade)} (${bank.allGrades.writingCount})
                   </button>`
                : ''
            }
            ${
              BUILDER_MODE && (bank.allGrades.activeCount > 0 || bank.allGrades.graduatedCount > 0)
                ? `<button type="button" class="mini-btn" data-action="reset-all-progress" data-testid="reset-progress-btn">
                     ${renderAppIcon('trash', { size: 16 })} ぜんぶ リセット
                   </button>`
                : ''
            }
          </div>
        </div>
        ${itemsHtml}
      </section>
    </div>`;
}

function mountWritingWidgets(payload, { preserveStrokes = false } = {}) {
  const card = payload.card;
  if (!card || card.mode !== 'writing' || !card.writingExercise) return;

  const gridColor = getComputedStyle(document.body).getPropertyValue('--grid').trim() || '#3A7D7C';
  const inkColor = getComputedStyle(document.body).getPropertyValue('--ink').trim() || '#1E2430';

  const canvases = rootEl.querySelectorAll('canvas[data-canvas-index]');
  canvases.forEach((canvas) => {
    const idx = Number(canvas.dataset.canvasIndex);
    const box = card.writingExercise.boxes[idx];
    const counterEl = rootEl.querySelector(`[data-stroke-counter="${idx}"]`);

    const pad = new KanjiCanvasPad(canvas, {
      pencilOnly: payload.preferences.pencilOnly,
      gridColor,
      inkColor,
      teacherColor: '#C94A38',
      teacherAlpha: 0.28,
      onTouchRejected: () => {
        showTouchRejectedNoticeInPlace();
      },
      onChange: ({ strokeCount }) => {
        if (counterEl) {
          counterEl.textContent = `${strokeCount}かく`;
        }
        syncCheckWritingButtonState();
        if (currentPayload?.card?.attempt?.status === 'correct') {
          autoAdvanceController.pause('user');
        }
      },
    });

    if (preserveStrokes && Array.isArray(cachedBoxStrokes[idx])) {
      const restoredCount = pad.restoreStrokes(cachedBoxStrokes[idx]);
      if (counterEl) {
        counterEl.textContent = `${restoredCount}かく`;
      }
    }

    if (shouldShowTeacherOverlayForBox(box) && box?.strokeData?.strokes) {
      pad.setGhostStrokes(box.strokeData.strokes);
    } else {
      pad.redraw();
    }

    activePads[idx] = pad;
  });

  syncCheckWritingButtonState();

  // Mount Stroke-by-Stroke Order Animators when learner got a writing attempt wrong OR gave up!
  if (card.writingExercise.showStrokeOrderDemo) {
    const demoList = rootEl.querySelector('#stroke-demo-list');
    if (demoList) {
      const accentColor = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#C94A38';
      const failedAnimatorIndices = [];
      card.writingExercise.boxes.forEach((box, idx) => {
        if (!box.strokeData) return;
        const animIdx = activeAnimators.length;
        const slot = document.createElement('div');
        slot.className = `stroke-demo-slot ${animIdx === activeStrokeCharIdx ? 'is-active-char' : ''}`;
        demoList.appendChild(slot);
        const animator = new KanjiStrokeAnimator(slot, box.strokeData, {
          accentColor,
          gridColor,
          autoPlay: false,
          onManualInteract: () => cancelStrokeSequence(activeAnimators, { stopAnimators: true }),
        });
        activeAnimators.push(animator);
        if (card.attempt.status === 'incorrect' && box.evaluation && !box.evaluation.passed) {
          failedAnimatorIndices.push(animIdx);
        }
      });
      playAnimatorsInOrder(activeAnimators, failedAnimatorIndices.length > 0 ? failedAnimatorIndices : null);
    }
  }
}

function wireEvents(payload) {
  rootEl.querySelectorAll('[data-action="toggle-sound"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const enabled = audioPlayer.toggleSound();
      if (enabled) {
        void audioPlayer.playChime('pet', { force: true });
      }
    });
  });

  rootEl.querySelectorAll('[data-action="listen-sentence"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (audioPlayer.isSpeaking()) {
        audioPlayer.stop();
        return;
      }
      if (!audioPlayer.isSoundEnabled()) {
        return;
      }
      if (currentPayload?.card?.attempt?.status === 'correct') {
        autoAdvanceController.pause('user');
      }
      if (currentPayload?.card?.audio) {
        telemetry.track({
          event: 'engagement_action',
          feature: 'audio_play',
          variant: currentPayload.card.audio.masked ? 'mask' : 'mp3',
        });
        void audioPlayer.speakCardAudio(currentPayload.card.audio);
      }
    });
  });

  rootEl.querySelectorAll('[data-action="go-home"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      autoAdvanceController.pause('overlay');
      audioPlayer.stop();
      snapshotCurrentPadStrokes();
      snapshotReadingDraft();
      bankDrawerOpen = false;
      clearStudentRewardsOpenState();
      if (rewardsHubOpen) {
        rewardsHubOpen = false;
        resetParentHubTransientState();
      }
      wardrobeStatusMessage = '';
      if (!EMBED_MODE && !ISOLATED_MODE) {
        try {
          const targetPath = FAMILY_ID ? `/f/${FAMILY_ID}/kid` : '/';
          if (window.location.pathname !== targetPath) {
            window.history.replaceState(null, '', `${targetPath}${window.location.search || ''}`);
          }
        } catch {
          // ignore
        }
      }
      dispatchCommand('go_home', {}, { focusTarget: 'home-screen' });
    });
  });

  rootEl.querySelectorAll('[data-action="open-wardrobe"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      autoAdvanceController.pause('overlay');
      audioPlayer.stop();
      snapshotCurrentPadStrokes();
      snapshotReadingDraft();
      bankDrawerOpen = false;
      clearStudentRewardsOpenState();
      if (rewardsHubOpen) {
        rewardsHubOpen = false;
        resetParentHubTransientState();
      }
      wardrobePreviewCostumeId = currentPayload?.wardrobe?.activeCostumeId || 'default';
      wardrobePreviewMood = 'study';
      wardrobeStatusMessage = '';
      if (!EMBED_MODE && !ISOLATED_MODE) {
        try {
          const targetPath = FAMILY_ID ? `/f/${FAMILY_ID}/wardrobe` : '/wardrobe';
          if (window.location.pathname !== targetPath) {
            window.history.replaceState(null, '', `${targetPath}${window.location.search || ''}`);
          }
        } catch {
          // ignore
        }
      }
      dispatchCommand('open_wardrobe', {}, { focusTarget: 'kid-wardrobe-page' });
    });
  });

  rootEl.querySelectorAll('[data-action="preview-wardrobe-costume"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextId = btn.dataset.costumeId || 'default';
      wardrobePreviewCostumeId = nextId;
      wardrobeStatusMessage = '';
      if (currentPayload) {
        render(currentPayload);
      }
    });
  });

  rootEl.querySelectorAll('[data-action="set-wardrobe-mood"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      wardrobePreviewMood = btn.dataset.mood || 'study';
      if (currentPayload) {
        render(currentPayload);
      }
    });
  });

  rootEl.querySelectorAll('[data-action="equip-wardrobe-costume"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const costumeId = btn.dataset.costumeId || 'default';
      wardrobePreviewCostumeId = costumeId;
      wardrobeStatusMessage = 'きがえたよ！ホームや れんしゅうでも いっしょだよ！';
      dispatchCommand('equip_costume', { costumeId }, { focusTarget: 'kid-wardrobe-page' });
    });
  });

  rootEl.querySelectorAll('[data-action="unlock-wardrobe-costume"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const costumeId = btn.dataset.costumeId || '';
      if (!costumeId) return;
      wardrobePreviewCostumeId = costumeId;
      wardrobePreviewMood = 'celebrate';
      wardrobeStatusMessage = 'やったー！あたらしい いしょうを ゲットして きがえたよ！';
      dispatchCommand('unlock_costume', { costumeId }, { focusTarget: 'kid-wardrobe-page' });
    });
  });

  rootEl.querySelectorAll('[data-action="resume-session"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dispatchCommand('resume_session', {}, { focusTarget: 'practice-stage' });
    });
  });

  rootEl.querySelectorAll('[data-action="start-next-session"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand(
        'start_next_session',
        { shuffleSeed: String(Date.now()) },
        { focusTarget: 'practice-stage' }
      );
    });
  });

  rootEl.querySelectorAll('[data-action="toggle-mobile-order"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      mobileOrderBarOpen = !mobileOrderBarOpen;
      const bar = rootEl.querySelector('[data-testid="session-order-bar"]');
      if (bar) bar.classList.toggle('is-mobile-open', mobileOrderBarOpen);
      btn.setAttribute('aria-expanded', mobileOrderBarOpen ? 'true' : 'false');
      const chev = btn.querySelector('.mobile-order-chevron');
      if (chev) chev.textContent = mobileOrderBarOpen ? '▴' : '▾';
    });
  });

  rootEl.querySelectorAll('[data-action="select-grade"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!parentUnlocked) return;
      const targetGrade = Number(btn.dataset.grade);
      const isSameGrade = targetGrade === payload.preferences.grade;
      if (
        isSameGrade &&
        payload.sessionProgress?.source === 'curriculum' &&
        !payload.sessionProgress?.finished
      ) {
        return;
      }
      const targetMeta = payload.grades?.find((g) => g.grade === targetGrade);
      const msg = targetMeta
        ? isSameGrade
          ? `✅ ${targetMeta.shortJa}（${targetMeta.labelJa}）の学習をはじめ直しました。`
          : `✅ ${targetMeta.shortJa}（${targetMeta.labelJa}・漢字${targetMeta.mextKanjiCount}字）に切り替えました。`
        : isSameGrade
          ? `✅ 小${targetGrade}の学習をはじめ直しました。`
          : `✅ 小${targetGrade}に切り替えました。`;
      dispatchHubCommand('select_grade', { grade: targetGrade }, msg, {
        focusTarget: `drawer:grade-tab-${targetGrade}`,
      });
    });
  });

  rootEl.querySelectorAll('[data-action="set-mode"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetMode = btn.dataset.mode;
      const expectedSingleOrder = targetMode === 'writing' ? 'writing_only' : 'reading_only';
      if (
        targetMode === payload.preferences.mode &&
        payload.preferences.sessionOrder === expectedSingleOrder &&
        payload.sessionProgress?.source !== 'previous_review' &&
        !payload.sessionProgress?.finished
      ) {
        return;
      }
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand('set_mode', {
        mode: targetMode,
        source:
          currentPayload?.sessionProgress?.source === 'reinforcement'
            ? 'reinforcement'
            : 'curriculum',
      });
    });
  });

  rootEl.querySelectorAll('[data-action="switch-design"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.designSlug === getEffectiveDesignSlug(payload)) return;
      autoAdvanceController.pause('user');
      snapshotCurrentPadStrokes();
      snapshotReadingDraft();
      dispatchCommand('set_design_candidate', { designCandidate: btn.dataset.designSlug });
    });
  });

  rootEl.querySelectorAll('[data-action="open-feedback"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      autoAdvanceController.pause('overlay');
      feedbackOverlay?.openPicker();
    });
  });

  rootEl.querySelectorAll('[data-action="auto-advance-toggle-run"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      autoAdvanceController.togglePaused();
    });
  });

  rootEl.querySelectorAll('[data-action="auto-advance-toggle-pref"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      autoAdvanceController.toggleEnabled({ blocked: isAutoAdvanceBlocked() });
    });
  });

  rootEl.querySelectorAll('[data-action="set-companion"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextMode = btn.dataset.companion || 'none';
      if (nextMode === (payload.companion?.mode || 'none')) return;
      snapshotCurrentPadStrokes();
      snapshotReadingDraft();
      dispatchCommand('set_companion_mode', { companionMode: nextMode });
    });
  });

  rootEl.querySelectorAll('[data-action="replay-hanamaru"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const snap = hanamaruAnimator.replay();
      applyHanamaruAnimation(rootEl, snap);
      void audioPlayer.playChime('pet');
    });
  });

  rootEl.querySelectorAll('[data-action="pet-companion"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const buddy = btn.closest('[data-testid="companion-buddy"]');
      const companion = payload.companion;
      if (!buddy || !companion?.active) return;
      buddy.classList.remove('is-petted');
      // Force reflow so rapid taps replay the playful wiggle animation cleanly
      void buddy.offsetWidth;
      buddy.classList.add('is-petted');
      void audioPlayer.playChime('pet');
      telemetry.track({
        event: 'engagement_action',
        feature: 'mascot_pet',
        variant: companion.mode === 'corgi' ? 'corgi' : 'cat',
      });

      const speechJaEl = buddy.querySelector('[data-testid="companion-speech-ja"]');
      const isHome = !EMBED_MODE && payload.activeView === 'home';
      const grade = isHome
        ? payload.preferences.grade
        : payload.card?.sentence?.effectiveGrade || payload.preferences.grade;
      if (speechJaEl && companion.petCheerJa) {
        speechJaEl.innerHTML = renderUiJa(companion.petCheerJaAnnotated || companion.petCheerJa, grade);
      }

      if (petCheerTimerId !== null) clearTimeout(petCheerTimerId);
      petCheerTimerId = setTimeout(() => {
        petCheerTimerId = null;
        buddy.classList.remove('is-petted');
        if (speechJaEl) {
          const activeHomeSeasonal = isHome ? getActiveHomeSeasonalEvent() : null;
          const seasonalSpeech = activeHomeSeasonal
            ? getSeasonalCompanionGreeting(activeHomeSeasonal, companion.mode)
            : '';
          const restSpeech = isHome
            ? seasonalSpeech || companion.homeSpeechJaAnnotated || companion.homeSpeechJa
            : companion.speechJaAnnotated || companion.speechJa;
          speechJaEl.innerHTML = renderUiJa(restSpeech, grade);
        }
      }, 2400);
    });
  });

  rootEl.querySelectorAll('[data-action="toggle-bank"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (bankDrawerOpen) {
        closeLearningBankDrawer();
      } else {
        openLearningBankDrawer(btn.dataset.testid || 'learning-bank-toggle');
      }
    });
  });

  const bankBackdrop = rootEl.querySelector('[data-testid="learning-bank-backdrop"]');
  if (bankBackdrop) {
    bankBackdrop.addEventListener('click', (e) => {
      if (e.target === bankBackdrop) {
        closeLearningBankDrawer();
      }
    });
  }

  const dismissErrorBtn = rootEl.querySelector('[data-action="dismiss-inline-error"]');
  if (dismissErrorBtn) {
    dismissErrorBtn.addEventListener('click', () => {
      snapshotCurrentPadStrokes();
      snapshotReadingDraft();
      inlineErrorMessage = null;
      if (currentPayload) {
        render(currentPayload);
      }
    });
  }

  rootEl.querySelectorAll('[data-action="toggle-split-flip"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand('toggle_split_flip');
    });
  });

  const wireReviewLaunchHandlers = (container) => {
    container.querySelectorAll('[data-action="start-previous-review"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const launchedFromDrawer = bankDrawerOpen || studentRewardsOpen;
        bankDrawerOpen = false;
        clearStudentRewardsOpenState();
        selectedStudentRewardId = null;
        if (rewardsHubOpen) {
          rewardsHubOpen = false;
          resetParentHubTransientState();
        }
        resetWritingCardState();
        clearReadingDraft();
        dispatchCommand(
          'start_previous_review',
          {},
          { focusTarget: launchedFromDrawer ? 'practice-stage' : null }
        );
      });
    });

    container.querySelectorAll('[data-action="start-reinforcement"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const launchedFromDrawer = bankDrawerOpen || studentRewardsOpen;
        bankDrawerOpen = false;
        clearStudentRewardsOpenState();
        selectedStudentRewardId = null;
        if (rewardsHubOpen) {
          rewardsHubOpen = false;
          resetParentHubTransientState();
        }
        resetWritingCardState();
        clearReadingDraft();
        const targetMode = btn.dataset.mode || payload.preferences.mode;
        dispatchCommand(
          'start_reinforcement',
          {
            mode: targetMode,
            chained: targetMode === 'chained',
            scope: btn.dataset.scope || 'all',
          },
          { focusTarget: launchedFromDrawer ? 'practice-stage' : null }
        );
      });
    });
  };

  const syncStudentRewardsSelectionInPlace = () => {
    const drawer = rootEl.querySelector('[data-testid="student-rewards-drawer"]');
    if (!drawer || !currentPayload) return;
    const coins = currentPayload.rewards?.coins || 0;
    const catalog = Array.isArray(currentPayload.rewards?.catalog)
      ? currentPayload.rewards.catalog
      : [];
    const selectedReward = selectedStudentRewardId
      ? catalog.find((r) => r.id === selectedStudentRewardId) || null
      : null;

    const guidanceEl = drawer.querySelector('[data-testid="talk-to-parents-guidance"]');
    if (guidanceEl) {
      const { className, innerHtml } = buildTalkToParentsCardContent(
        currentPayload,
        selectedReward,
        coins,
        { parentPortalSeparated: !BUILDER_MODE, coinIconStyle: uiPrefs.coinIconStyle }
      );
      guidanceEl.className = className;
      guidanceEl.innerHTML = innerHtml;
      wireReviewLaunchHandlers(guidanceEl);
    }

    const redemptionSnap = rewardRedemptionAnimator.getSnapshot();
    const celebratedRewardId =
      redemptionSnap?.active && redemptionSnap.redemption ? redemptionSnap.redemption.rewardId : '';

    drawer.querySelectorAll('[data-action="select-student-reward"]').forEach((btn) => {
      const id = btn.dataset.rewardId || '';
      const item = catalog.find((r) => r.id === id);
      if (!item) return;
      const canAfford = coins >= item.cost;
      const missing = Math.max(0, item.cost - coins);
      const isSelected = Boolean(selectedReward && selectedReward.id === item.id);
      const isJustRedeemed = Boolean(celebratedRewardId && celebratedRewardId === item.id);
      btn.classList.toggle('selected', isSelected);
      btn.classList.toggle('is-just-redeemed', isJustRedeemed);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      const statusEl = btn.querySelector('.student-reward-status');
      if (statusEl) {
        statusEl.className = `student-reward-status ${isJustRedeemed ? 'is-redeemed' : isSelected ? 'is-selected' : canAfford ? 'is-ready' : 'is-saving'}`;
        statusEl.textContent = isJustRedeemed
          ? '🎉 ゲット！'
          : isSelected
            ? '✓ えらび中'
            : canAfford
              ? 'えらべるよ'
              : `あと ${missing} コイン`;
      }
    });
  };

  wireReviewLaunchHandlers(rootEl);

  rootEl.querySelectorAll('[data-action="open-student-rewards"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openStudentRewardsDrawer(btn.dataset.testid || 'open-rewards-from-complete');
    });
  });

  rootEl.querySelectorAll('[data-action="close-student-rewards"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeStudentRewardsDrawer();
    });
  });

  const studentRewardsBackdrop = rootEl.querySelector('[data-testid="student-rewards-backdrop"]');
  if (studentRewardsBackdrop) {
    studentRewardsBackdrop.addEventListener('click', (e) => {
      if (e.target === studentRewardsBackdrop) {
        closeStudentRewardsDrawer();
      }
    });
  }

  rootEl.querySelectorAll('[data-action="dismiss-reward-celebration"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      rewardRedemptionAnimator.dismiss();
      stopRewardSpendCountAnimation();
      if (currentPayload) {
        render(currentPayload, { focusTarget: 'student-rewards-drawer' });
      }
    });
  });

  rootEl.querySelectorAll('[data-action="select-student-reward"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rewardId = btn.dataset.rewardId || null;
      if (!rewardId) return;
      selectedStudentRewardId = selectedStudentRewardId === rewardId ? null : rewardId;
      syncStudentRewardsSelectionInPlace();
    });
  });

  rootEl.querySelectorAll('[data-action="open-rewards-hub"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.hubTab || 'rewards';
      const returnKey =
        btn.dataset.testid ||
        (targetTab === 'calendar'
          ? 'streak-calendar-toggle'
          : targetTab === 'grade'
            ? 'parent-hub-grade-toggle'
            : 'rewards-hub-toggle');
      openRewardsHubDrawer(targetTab, returnKey);
    });
  });

  rootEl.querySelectorAll('[data-action="close-rewards-hub"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeRewardsHubDrawer();
    });
  });

  const rewardsBackdrop = rootEl.querySelector('[data-testid="rewards-hub-backdrop"]');
  if (rewardsBackdrop) {
    rewardsBackdrop.addEventListener('click', (e) => {
      if (e.target === rewardsBackdrop) {
        closeRewardsHubDrawer();
      }
    });
  }

  rootEl.querySelectorAll('[data-action="switch-hub-tab"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTab =
        btn.dataset.hubTab === 'calendar' || btn.dataset.hubTab === 'grade'
          ? btn.dataset.hubTab
          : 'rewards';
      if (nextTab === rewardsHubTab) return;
      rewardsHubTab = nextTab;
      parentGateError = null;
      rewardStatusMessage = null;
      rewardErrorMessage = null;
      if (currentPayload) {
        render(currentPayload, { focusTarget: `drawer:hub-tab-${nextTab}` });
      }
    });
  });

  const parentGateForm = rootEl.querySelector('[data-action="unlock-parent-gate"]');
  if (parentGateForm) {
    parentGateForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = parentGateForm.querySelector('[data-testid="parent-gate-input"]');
      const entered = Number((input?.value || '').trim());
      let focusTarget = 'drawer:parent-gate-input';
      if (Number.isInteger(entered) && entered === parentGate.answer) {
        parentUnlocked = true;
        parentGateError = null;
        rewardErrorMessage = null;
        rewardStatusMessage = '🔓 おとなモードを解除しました。ごほうび交換や学年変更ができます。';
        focusTarget =
          rewardsHubTab === 'grade'
            ? `drawer:grade-tab-${currentPayload?.preferences?.grade || 1}`
            : 'drawer:parent-gate-lock-btn';
      } else {
        parentGateError = '答えがちがいます。もう一度かけ算を計算してください。';
        parentGate = createParentGateChallenge(Date.now() + 13);
      }
      if (currentPayload) {
        render(currentPayload, { focusTarget });
      }
    });
  }

  rootEl.querySelectorAll('[data-action="lock-parent-gate"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetParentHubTransientState();
      if (currentPayload) {
        render(currentPayload, { focusTarget: 'drawer:parent-gate-input' });
      }
    });
  });

  const dispatchHubCommand = (
    command,
    cmdPayload,
    successMsg,
    { focusTarget = 'rewards-hub-drawer' } = {}
  ) => {
    dispatchCommand(command, cmdPayload, {
      focusTarget,
      onBeforeRender: () => {
        rewardErrorMessage = null;
        rewardStatusMessage = successMsg;
      },
      onError: (errMsg) => {
        rewardStatusMessage = null;
        rewardErrorMessage = localizeErrorMessageJa(errMsg);
        inlineErrorMessage = null;
      },
    });
  };

  rootEl.querySelectorAll('[data-action="redeem-reward"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!parentUnlocked) return;
      const rewardId = btn.dataset.rewardId;
      const reward = currentPayload?.rewards?.catalog?.find((r) => r.id === rewardId);
      const msg = reward
        ? `🎉 ${reward.cost}コインを ${reward.icon} ${reward.titleJa} と交換しました！`
        : '🎉 ごほうびと交換しました！';
      dispatchHubCommand('redeem_reward', { rewardId }, msg, {
        focusTarget: 'drawer:hub-tab-rewards',
      });
    });
  });

  const addRewardForm = rootEl.querySelector('[data-action="add-parent-reward"]');
  if (addRewardForm) {
    addRewardForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!parentUnlocked) return;
      const icon = addRewardForm.querySelector('[name="icon"]')?.value || '🎁';
      const titleJa = addRewardForm.querySelector('[name="titleJa"]')?.value || '';
      const rawCost = addRewardForm.querySelector('[name="cost"]')?.value || '';
      dispatchHubCommand(
        'add_parent_reward',
        { titleJa, titleEn: titleJa, icon, cost: rawCost },
        `✅ ごほうびを追加しました：${icon} ${titleJa.trim()}（${rawCost.trim()}コイン）`,
        { focusTarget: 'drawer:new-reward-title-ja' }
      );
    });
  }

  rootEl.querySelectorAll('[data-action="remove-parent-reward"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!parentUnlocked) return;
      const rewardId = btn.dataset.rewardId;
      dispatchHubCommand('remove_parent_reward', { rewardId }, 'ごほうびを削除しました。', {
        focusTarget: 'drawer:hub-tab-rewards',
      });
    });
  });

  rootEl.querySelectorAll('[data-action="reset-parent-rewards"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!parentUnlocked) return;
      dispatchHubCommand('reset_parent_rewards', {}, '初期のごほうびリストに戻しました。', {
        focusTarget: 'drawer:reset-rewards-btn',
      });
    });
  });

  rootEl.querySelectorAll('[data-action="calendar-prev-month"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const todayKey = currentPayload?.streakCalendar?.todayDateKey || '2026-12-01';
      const [ty, tm] = todayKey.split('-').map(Number);
      const y = calendarYear || ty;
      const m = calendarMonth || tm;
      if (y === 2000 && m === 1) return;
      if (m === 1) {
        calendarYear = y - 1;
        calendarMonth = 12;
      } else {
        calendarYear = y;
        calendarMonth = m - 1;
      }
      if (currentPayload) {
        render(currentPayload, { focusTarget: 'drawer:cal-prev-month-btn' });
      }
    });
  });

  rootEl.querySelectorAll('[data-action="calendar-next-month"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const todayKey = currentPayload?.streakCalendar?.todayDateKey || '2026-12-01';
      const [ty, tm] = todayKey.split('-').map(Number);
      const y = calendarYear || ty;
      const m = calendarMonth || tm;
      if (y === 2100 && m === 12) return;
      if (m === 12) {
        calendarYear = y + 1;
        calendarMonth = 1;
      } else {
        calendarYear = y;
        calendarMonth = m + 1;
      }
      if (currentPayload) {
        render(currentPayload, { focusTarget: 'drawer:cal-next-month-btn' });
      }
    });
  });

  rootEl.querySelectorAll('[data-action="practice-bank-item"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const launchedFromDrawer = bankDrawerOpen;
      bankDrawerOpen = false;
      if (rewardsHubOpen) {
        rewardsHubOpen = false;
        resetParentHubTransientState();
      }
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand(
        'practice_bank_item',
        {
          itemId: btn.dataset.itemId,
          mode: btn.dataset.mode || payload.preferences.mode,
        },
        { focusTarget: launchedFromDrawer ? 'practice-stage' : null }
      );
    });
  });

  rootEl.querySelectorAll('[data-action="reset-all-progress"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      bankDrawerOpen = false;
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand('reset_progress');
    });
  });

  rootEl.querySelectorAll('[data-action="back-to-curriculum"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand('start_session', { source: 'curriculum' });
    });
  });

  rootEl.querySelectorAll('[data-action="restart-curriculum"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand('start_session', {
        source: 'curriculum',
        shuffle: true,
        shuffleSeed: String(Date.now()),
      });
    });
  });

  rootEl.querySelectorAll('[data-action="activate-hint"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (currentPayload?.card?.attempt?.status === 'correct') {
        autoAdvanceController.pause('hint');
      }
      snapshotCurrentPadStrokes();
      snapshotReadingDraft();
      dispatchCommand('activate_hint', {}, { focusTarget: 'reading-input-end' });
    });
  });

  rootEl.querySelectorAll('[data-action="activate-choice-hint"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      snapshotReadingDraft();
      dispatchCommand('activate_choice_hint', {}, { focusTarget: 'reading-input-end' });
    });
  });

  rootEl.querySelectorAll('[data-action="give-up"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (currentPayload?.card?.attempt?.canAdvance) return;
      // KID-17: 2-tap confirmation protects kids from accidental Give Up mis-taps
      if (!giveUpArmed) {
        giveUpArmed = true;
        syncGiveUpButtonInPlace();
        if (giveUpArmTimerId !== null) clearTimeout(giveUpArmTimerId);
        giveUpArmTimerId = setTimeout(() => {
          disarmGiveUp();
          syncGiveUpButtonInPlace();
        }, 4500);
        return;
      }
      disarmGiveUp();
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand('give_up');
    });
  });

  rootEl.querySelectorAll('[data-action="skip-item"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand('skip_item', {}, { focusTarget: 'reading-input-end' });
    });
  });

  rootEl.querySelectorAll('[data-action="next-item"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand('next_item', {}, { focusTarget: 'reading-input-end' });
    });
  });

  rootEl.querySelectorAll('[data-action="choose-reading"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      snapshotReadingDraft();
      dispatchCommand('submit_reading', { answer: btn.dataset.reading }, { focusTarget: 'reading-input-end' });
    });
  });

  const readingInput = rootEl.querySelector('[data-testid="reading-text-input"]');
  if (readingInput) {
    syncReadingSubmitButtonState(readingInput.value);
    readingInput.addEventListener('input', () => {
      cachedReadingDraft = readingInput.value;
      updateRomajiPreview(readingInput.value);
      syncReadingSubmitButtonState(readingInput.value);
    });
    readingInput.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key !== 'Enter') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (readingInput.disabled || currentPayload?.card?.attempt?.canAdvance) return;
      if (!readingInput.value.trim()) {
        e.preventDefault();
        if (e.repeat) return;
        submitReadingFormValue('');
      }
    });
  }

  const readingForm = rootEl.querySelector('[data-action="reading-form"]');
  if (readingForm) {
    readingForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (currentPayload?.card?.attempt?.canAdvance) return;
      const input = readingForm.querySelector('[data-testid="reading-text-input"]');
      submitReadingFormValue(input ? input.value : '');
    });
  }

  rootEl.querySelectorAll('[data-action="undo-box"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (currentPayload?.card?.attempt?.status === 'correct') {
        autoAdvanceController.pause('user');
      }
      const idx = Number(btn.dataset.boxIndex);
      activePads[idx]?.undo();
    });
  });

  rootEl.querySelectorAll('[data-action="clear-box"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (currentPayload?.card?.attempt?.status === 'correct') {
        autoAdvanceController.pause('user');
      }
      const idx = Number(btn.dataset.boxIndex);
      activePads[idx]?.clear();
    });
  });

  const checkWritingBtn = rootEl.querySelector('[data-action="check-writing"]');
  if (checkWritingBtn) {
    checkWritingBtn.addEventListener('click', () => {
      if (!allWritingBoxesHaveStrokes()) {
        syncCheckWritingButtonState();
        return;
      }
      const boxStrokes = activePads.map((pad) => (pad ? pad.getNormalizedStrokes() : []));
      if (boxStrokes.length === 0 || boxStrokes.some((strokes) => strokes.length === 0)) {
        syncCheckWritingButtonState();
        return;
      }
      teacherOverlayHidden = false;
      snapshotCurrentPadStrokes();
      dispatchCommand('submit_writing', { boxStrokes, selfApproved: false });
    });
  }

  const checkTraceBtn = rootEl.querySelector('[data-action="check-trace"]');
  if (checkTraceBtn) {
    checkTraceBtn.addEventListener('click', () => {
      const boxes = currentPayload?.card?.writingExercise?.boxes || [];
      if (boxes.length === 0) return;
      const results = boxes.map((box, idx) => {
        const strokes = activePads[idx]?.getNormalizedStrokes() || [];
        return evaluateKanjiHandwriting(strokes, box.strokeData);
      });
      const drawn = results.filter((r) => r.userStrokeCount > 0);
      if (drawn.length === 0) return;
      const passedAll = results.every((r) => r.passed);
      const avg = Math.round(drawn.reduce((s, r) => s + r.score, 0) / drawn.length);
      tracePracticeMessage = passedAll
        ? `すばらしい！なぞりがき バッチリ (${avg}%)！つぎの ことばへ すすもう！`
        : `なぞりがき れんしゅう{中|ちゅう} (${avg}%)！うすい{赤|あか}の おてほんに そって {書|か}いてみよう！`;
      if (passedAll) void audioPlayer.playChime('correct');
      snapshotCurrentPadStrokes();
      render(currentPayload);
    });
  }

  rootEl.querySelectorAll('[data-action="disable-pencil-only"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      clearTouchRejectedNotice();
      snapshotCurrentPadStrokes();
      dispatchCommand('set_pencil_only', { pencilOnly: false });
    });
  });

  rootEl.querySelectorAll('[data-action="select-stroke-char"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.strokeCharIdx);
      cancelStrokeSequence(activeAnimators, { stopAnimators: true });
      setActiveStrokeAnimatorTab(idx);
      activeAnimators[idx]?.play();
    });
  });

  const swapHandBtn = rootEl.querySelector('[data-action="toggle-hand"]');
  if (swapHandBtn) {
    swapHandBtn.addEventListener('click', () => {
      snapshotCurrentPadStrokes();
      const next = payload.preferences.handPreference === 'left' ? 'right' : 'left';
      dispatchCommand('set_hand_preference', { handPreference: next });
    });
  }

  const pencilToggle = rootEl.querySelector('[data-action="toggle-pencil-only"]');
  if (pencilToggle) {
    pencilToggle.addEventListener('click', () => {
      snapshotCurrentPadStrokes();
      dispatchCommand('set_pencil_only', { pencilOnly: !payload.preferences.pencilOnly });
    });
  }

  const traceToggle = rootEl.querySelector('[data-action="toggle-trace"]');
  if (traceToggle) {
    traceToggle.addEventListener('click', () => {
      if (currentPayload?.card?.attempt?.status === 'correct') {
        autoAdvanceController.pause('guide');
      }
      teacherOverlayHidden = !teacherOverlayHidden;
      syncTeacherOverlayInPlace(currentPayload?.card?.writingExercise);
    });
  }

  const replayAllStrokesBtn = rootEl.querySelector('[data-action="replay-all-strokes"]');
  if (replayAllStrokesBtn) {
    replayAllStrokesBtn.addEventListener('click', () => {
      playAnimatorsInOrder(activeAnimators);
    });
  }
}

function updateRomajiPreview(rawValue) {
  const previewEl = rootEl.querySelector('[data-testid="romaji-preview"]');
  const kanaEl = rootEl.querySelector('[data-testid="romaji-preview-kana"]');
  if (!previewEl || !kanaEl) return;
  const trimmed = typeof rawValue === 'string' ? rawValue.trim() : '';
  if (trimmed && containsRomaji(trimmed)) {
    kanaEl.textContent = romajiToHiragana(trimmed);
    previewEl.hidden = false;
  } else {
    kanaEl.textContent = '';
    previewEl.hidden = true;
  }
}

function applyPostRenderFocus(payload, focusTarget) {
  if (bankDrawerOpen || rewardsHubOpen || studentRewardsOpen) {
    const preferredTestId =
      typeof focusTarget === 'string' && focusTarget.startsWith('drawer:')
        ? focusTarget.slice(7)
        : null;
    focusLearningBankDrawer(preferredTestId);
    return;
  }

  if (!focusTarget) return;

  if (focusTarget === 'home-screen') {
    const homeEl = rootEl.querySelector('[data-testid="home-screen"]');
    if (homeEl) {
      homeEl.focus({ preventScroll: true });
    }
    return;
  }

  if (typeof focusTarget === 'string' && focusTarget.startsWith('home-')) {
    const homeBtn = findByTestId(rootEl, focusTarget);
    if (homeBtn && !homeBtn.disabled && isElementVisible(homeBtn)) {
      homeBtn.focus({ preventScroll: true });
      return;
    }
    const homeFallback = rootEl.querySelector('[data-testid="home-screen"]');
    if (homeFallback) {
      homeFallback.focus({ preventScroll: true });
    }
    return;
  }

  if (focusTarget === 'learning-bank-toggle') {
    const toggleBtn = rootEl.querySelector('[data-testid="learning-bank-toggle"]');
    if (toggleBtn) {
      toggleBtn.focus({ preventScroll: true });
    }
    return;
  }

  if (focusTarget === 'open-rewards-from-complete') {
    const btn = rootEl.querySelector('[data-testid="open-rewards-from-complete"]');
    if (btn && isElementVisible(btn)) {
      btn.focus({ preventScroll: true });
      return;
    }
    const completeCard = rootEl.querySelector('[data-testid="session-complete-card"]');
    if (completeCard) {
      completeCard.focus({ preventScroll: true });
    }
    return;
  }

  if (
    focusTarget === 'rewards-hub-toggle' ||
    focusTarget === 'streak-calendar-toggle' ||
    focusTarget === 'parent-hub-grade-toggle' ||
    focusTarget === 'mobile-grade-trigger'
  ) {
    let toggleBtn = rootEl.querySelector(`[data-testid="${focusTarget}"]`);
    if (!isElementVisible(toggleBtn)) {
      if (focusTarget === 'parent-hub-grade-toggle') {
        toggleBtn = rootEl.querySelector('[data-testid="mobile-grade-trigger"]');
      } else if (focusTarget === 'mobile-grade-trigger') {
        toggleBtn = rootEl.querySelector('[data-testid="parent-hub-grade-toggle"]');
      }
    }
    if (toggleBtn && isElementVisible(toggleBtn)) {
      toggleBtn.focus({ preventScroll: true });
    }
    return;
  }

  if (focusTarget === 'practice-stage') {
    if (payload?.card?.mode === 'reading' && !payload?.sessionProgress?.finished) {
      const input = rootEl.querySelector('[data-testid="reading-text-input"]');
      if (input && !input.disabled) {
        input.focus({ preventScroll: true });
        return;
      }
    }
    const stage = rootEl.querySelector('.practice-stage');
    if (stage) {
      stage.focus({ preventScroll: true });
    }
    return;
  }

  if (payload?.card?.mode !== 'reading' || payload?.sessionProgress?.finished) return;
  const input = rootEl.querySelector('[data-testid="reading-text-input"]');
  if (!input || input.disabled) {
    if (
      (focusTarget === 'reading-input-select' || focusTarget === 'reading-input-end') &&
      payload?.card?.attempt?.canAdvance
    ) {
      const nextBtn = rootEl.querySelector('[data-testid="next-item-btn"]');
      if (nextBtn && !nextBtn.disabled) {
        nextBtn.focus({ preventScroll: true });
      }
    }
    return;
  }

  input.focus({ preventScroll: true });
  if (focusTarget === 'reading-input-select') {
    input.select();
  } else if (focusTarget === 'reading-input-end') {
    const len = input.value.length;
    input.setSelectionRange(len, len);
  }
}

function handleGlobalFocusIn(e) {
  if (feedbackOverlay?.isOpen()) return;
  if (!bankDrawerOpen && !rewardsHubOpen && !studentRewardsOpen) return;
  const drawerEl = getActiveDrawerElement();
  if (!drawerEl) return;
  if (e.target instanceof Node && !drawerEl.contains(e.target)) {
    focusLearningBankDrawer();
  }
}

function handleGlobalKeydown(e) {
  if (feedbackOverlay?.isOpen()) return;
  if (e.isComposing || e.keyCode === 229) return;

  if (e.key === 'Tab' && (bankDrawerOpen || rewardsHubOpen || studentRewardsOpen)) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    trapLearningBankTabKey(e);
    return;
  }

  if (e.repeat) return;

  if (e.key === 'Escape') {
    if (studentRewardsOpen) {
      e.preventDefault();
      closeStudentRewardsDrawer();
    } else if (rewardsHubOpen) {
      e.preventDefault();
      closeRewardsHubDrawer();
    } else if (bankDrawerOpen) {
      e.preventDefault();
      closeLearningBankDrawer();
    }
    return;
  }

  if (e.key !== 'Enter') return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  if (bankDrawerOpen || rewardsHubOpen || studentRewardsOpen) return;
  if (!EMBED_MODE && (currentPayload?.activeView === 'home' || currentPayload?.activeView === 'wardrobe')) return;

  const card = currentPayload?.card;
  if (!card || card.mode !== 'reading' || !card.attempt?.canAdvance) return;
  if (currentPayload?.sessionProgress?.finished) return;

  const activeEl = document.activeElement;
  const targetEl = e.target instanceof HTMLElement
    ? e.target
    : activeEl instanceof HTMLElement
      ? activeEl
      : null;
  if (
    targetEl &&
    targetEl.closest('button, a, input, textarea, select, [contenteditable="true"], [data-testid="learning-bank-drawer"]')
  ) {
    return;
  }

  e.preventDefault();
  resetWritingCardState();
  clearReadingDraft();
  dispatchCommand('next_item', {}, { focusTarget: 'reading-input-end' });
}

function handleGlobalSelectStart(e) {
  if (document.body.dataset.mode !== 'writing') return;
  const target = e.target;
  const el = target instanceof Element ? target : target?.parentElement || null;
  if (
    el &&
    el.closest(
      '#feedback-root, [data-testid="rewards-hub-drawer"], [data-testid="student-rewards-drawer"], input, textarea, select, [contenteditable="true"]'
    )
  ) {
    return;
  }
  e.preventDefault();
}

function refreshIfCalendarDayRolledOver({ renderIfChanged = true } = {}) {
  if (!stateStore || !currentPayload) return false;
  const nowDateKey = toLocalDateKey();
  const payloadDailyKey = currentPayload.dailySessions?.dateKey;
  const payloadStreakKey = currentPayload.streakCalendar?.todayDateKey;
  if (payloadDailyKey === nowDateKey && payloadStreakKey === nowDateKey) {
    return false;
  }
  const [y, m] = nowDateKey.split('-').map(Number);
  calendarYear = y;
  calendarMonth = m;
  const refreshedState = stateStore.setState(
    hydrateLearnerState(stateStore.getState(), { todayDateKey: nowDateKey })
  );
  const nextPayload = buildSduiPayload(refreshedState, { todayDateKey: nowDateKey });
  if (renderIfChanged) {
    snapshotCurrentPadStrokes();
    snapshotReadingDraft();
    render(nextPayload);
  } else {
    currentPayload = nextPayload;
  }
  return true;
}

function handleVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    autoAdvanceController.pause('overlay');
    stopStudentRewardsSyncPolling();
  } else if (document.visibilityState === 'visible') {
    refreshIfCalendarDayRolledOver();
    void refreshUiPreferencesFromServer();
    void pullLearnerSyncFromServer({ allowInitialAdopt: false });
    if (studentRewardsOpen) {
      startStudentRewardsSyncPolling();
    }
  }
}

function handleWindowFocus() {
  refreshIfCalendarDayRolledOver();
  void refreshUiPreferencesFromServer();
  void pullLearnerSyncFromServer();
}

function handlePageHide() {
  autoAdvanceController.pause('overlay');
  stopStudentRewardsSyncPolling();
  stopRewardSpendCountAnimation();
}

function handlePageShow(e) {
  if (e?.persisted) {
    autoAdvanceController.pause('overlay');
    syncAutoAdvanceUiInPlace();
    void refreshUiPreferencesFromServer();
    void pullLearnerSyncFromServer({ allowInitialAdopt: false });
    if (studentRewardsOpen) {
      startStudentRewardsSyncPolling();
    }
  }
  refreshIfCalendarDayRolledOver();
}

window.addEventListener('keydown', handleGlobalKeydown);
document.addEventListener('focusin', handleGlobalFocusIn);
document.addEventListener('selectstart', handleGlobalSelectStart);
document.addEventListener('visibilitychange', handleVisibilityChange);
window.addEventListener('focus', handleWindowFocus);
window.addEventListener('pagehide', handlePageHide);
window.addEventListener('pageshow', handlePageShow);

function render(
  payload,
  { focusTarget = null, forceClearDrafts = false, resetCoinAnimation = false } = {}
) {
  const prevPayload = currentPayload;
  currentPayload = payload;
  teardownInteractiveWidgets();

  const coinEarnSnapshot = coinEarnAnimator.observe(payload?.rewards?.coins, {
    reset: resetCoinAnimation,
  });
  const redemptionSnapshot = rewardRedemptionAnimator.observe(payload?.rewards, {
    reset: resetCoinAnimation,
  });
  if (redemptionSnapshot.triggered) {
    void audioPlayer.playChime('complete');
    if (
      !studentRewardsOpen &&
      !rewardsHubOpen &&
      !EMBED_MODE &&
      (payload.activeView === 'home' || payload.sessionProgress?.finished)
    ) {
      bankDrawerOpen = false;
      studentRewardsOpen = true;
      drawerJustOpened = true;
      startStudentRewardsSyncPolling();
    }
  }
  const hanamaruSnapshot = hanamaruAnimator.observe(buildHanamaruCompletionKey(payload), {
    reset: resetCoinAnimation,
  });

  const clearDrafts = forceClearDrafts || shouldClearLocalCardDrafts(prevPayload, payload);
  if (clearDrafts) {
    autoAdvanceController.cancel();
    resetWritingCardState();
    clearReadingDraft();
  }

  let autoAdvanceSnapshot;
  isRendering = true;
  try {
    autoAdvanceSnapshot = autoAdvanceController.sync(payload, {
      blocked: isAutoAdvanceBlocked(),
    });
    const announcement = getAutoAdvanceAnnouncement(autoAdvanceSnapshot);
    const announcerEl = ensureAutoAdvanceAnnouncerEl();
    if (!autoAdvanceSnapshot.visible) {
      announcerEl.textContent = '';
    } else if (announcement) {
      announcerEl.textContent = announcement;
    }
  } finally {
    isRendering = false;
  }

  const isHomeView = !EMBED_MODE && payload.activeView === 'home';
  const isWardrobeView = !EMBED_MODE && payload.activeView === 'wardrobe';
  const isNonStudyView = isHomeView || isWardrobeView;
  const nextCardKey = buildCardSessionKey(payload);
  const isWritingCard =
    Boolean(payload.card) && !payload.sessionProgress?.finished && payload.preferences.mode === 'writing';
  let preserveWritingStrokes = false;
  if (isNonStudyView) {
    // Keep writing strokes & reading draft intact across Home/Wardrobe <-> Resume transitions
  } else if (!isWritingCard) {
    resetWritingCardState();
  } else if (clearDrafts || !nextCardKey || padSessionKey !== nextCardKey) {
    padSessionKey = nextCardKey;
    cachedBoxStrokes = [];
    teacherOverlayHidden = false;
  } else {
    preserveWritingStrokes = true;
    const prevHadOverlay = prevPayload?.card?.writingExercise?.boxes?.some((b) => b.showTeacherOverlay);
    const nextHasOverlay = payload.card.writingExercise?.boxes?.some((b) => b.showTeacherOverlay);
    if (
      (!prevPayload?.card?.writingExercise?.showStrokeOrderDemo &&
        payload.card.writingExercise?.showStrokeOrderDemo) ||
      (!prevHadOverlay && nextHasOverlay)
    ) {
      teacherOverlayHidden = false;
    }
  }

  const isReadingCard =
    Boolean(payload.card) && !payload.sessionProgress?.finished && payload.preferences.mode === 'reading';
  if (isNonStudyView) {
    // Keep reading draft intact across Home/Wardrobe <-> Resume transitions
  } else if (!isReadingCard) {
    clearReadingDraft();
  } else if (clearDrafts || !nextCardKey || readingDraftKey !== nextCardKey) {
    readingDraftKey = nextCardKey;
    cachedReadingDraft = '';
  } else if (payload.card.attempt.canAdvance) {
    cachedReadingDraft = '';
  }

  const designSlug = getEffectiveDesignSlug(payload);
  const activeMode = payload.preferences.mode === 'writing' ? 'writing' : 'reading';
  document.body.dataset.design = designSlug;
  document.body.dataset.hand = payload.preferences.handPreference || 'right';
  document.body.dataset.mode = isHomeView ? 'home' : isWardrobeView ? 'wardrobe' : activeMode;
  document.body.dataset.view = isHomeView ? 'home' : isWardrobeView ? 'wardrobe' : 'study';
  document.body.dataset.companion = EMBED_MODE ? 'none' : payload.companion?.mode || 'none';
  const activeHomeEvent = isHomeView || isWardrobeView ? getActiveHomeSeasonalEvent() : null;
  if (activeHomeEvent && isHomeView) {
    document.body.dataset.homeSeasonalEvent = activeHomeEvent.id;
  } else {
    delete document.body.dataset.homeSeasonalEvent;
  }
  if (!isNonStudyView && activeMode === 'writing') {
    try {
      window.getSelection?.()?.removeAllRanges?.();
    } catch {
      // ignore
    }
  }

  const companionDisplayName =
    payload.companion?.mode === 'corgi'
      ? uiPrefs.corgiName || payload.companion.nameJa
      : uiPrefs.catName || payload.companion?.nameJa || 'もこ';

  const mainStageHtml = isHomeView
    ? renderHomeScreen(payload)
    : isWardrobeView
      ? renderKidWardrobePage(payload, {
          previewCostumeId: wardrobePreviewCostumeId,
          previewMood: wardrobePreviewMood,
          activeSeasonalEventId: activeHomeEvent?.id || null,
          displayName: companionDisplayName,
          statusMessage: wardrobeStatusMessage,
        })
      : !payload.card || payload.sessionProgress?.finished
        ? renderSessionComplete(payload)
        : payload.preferences.mode === 'writing'
          ? renderWritingStage(payload, designSlug, autoAdvanceSnapshot)
          : renderReadingStage(payload, autoAdvanceSnapshot);

  const enteringDrawer = drawerJustOpened;
  drawerJustOpened = false;

  const showBuilderStudyBars = BUILDER_MODE || EMBED_MODE;

  rootEl.innerHTML = `
    ${renderInlineErrorBanner()}
    ${renderTopbar(payload, designSlug)}
    ${!isNonStudyView && showBuilderStudyBars ? renderCurriculumBar(payload) : ''}
    ${renderLearningBankDrawer(payload, { entering: enteringDrawer && bankDrawerOpen })}
    ${renderRewardsHubDrawer(payload, {
      open: rewardsHubOpen,
      entering: enteringDrawer && rewardsHubOpen,
      activeTab: rewardsHubTab,
      parentUnlocked,
      parentGate,
      parentGateError,
      rewardStatusMessage,
      rewardErrorMessage,
      calendarYear,
      calendarMonth,
    })}
    ${renderStudentRewardsDrawer(payload, {
      open: studentRewardsOpen,
      entering: enteringDrawer && studentRewardsOpen,
      selectedRewardId: selectedStudentRewardId,
      coinIconStyle: uiPrefs.coinIconStyle,
      parentPortalSeparated: !BUILDER_MODE,
      redemptionCelebration: redemptionSnapshot,
    })}
    ${isNonStudyView ? '' : renderGardenRibbon(payload)}
    ${isNonStudyView ? '' : renderSessionStrip(payload)}
    ${!isNonStudyView && showBuilderStudyBars ? renderSessionOrderBar(payload) : ''}
    ${mainStageHtml}
    ${
      EMBED_MODE
        ? ''
        : !BUILDER_MODE
          ? `<footer class="site-version-footer" data-testid="site-version-footer">${escapeHtml(formatVersionFooterText({ lang: 'ja' }))}</footer>`
          : `<footer class="footer-attribution">
               文部科学省 2020年度 教育漢字（小学1〜6年生・1,026字）＋ 常用漢字（中学・高校 1,110字／全2,136字） · ${escapeHtml(payload.datasetMeta.strokeAttributionJa || payload.datasetMeta.strokeAttribution)} · ${escapeHtml(formatVersionFooterText({ lang: 'ja' }))}
             </footer>`
    }
  `;

  syncLearningBankModalState();
  syncFeedbackTriggerBadge();
  applyCoinEarnAnimation(rootEl, coinEarnSnapshot);
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  applyRewardSpendCountAnimation(rootEl, redemptionSnapshot, { reducedMotion });
  applyHanamaruAnimation(rootEl, hanamaruSnapshot);
  if (autoAdvanceSnapshot?.status === 'running') {
    startAutoAdvanceRaf();
  } else {
    stopAutoAdvanceRaf();
  }
  if (!isHomeView) {
    mountWritingWidgets(payload, { preserveStrokes: preserveWritingStrokes });
  }
  wireEvents(payload);
  applyPostRenderFocus(payload, focusTarget);
}

// Expose safe hook for automated E2E inspection
window.__KANJI_APP__ = {
  getState: () => currentPayload,
  getAutoAdvance: () => autoAdvanceController.getSnapshot(),
  getCoinEarnAnimation: () => coinEarnAnimator.getSnapshot(),
  getRewardRedemptionAnimation: () => rewardRedemptionAnimator.getSnapshot(),
  getHanamaruAnimation: () => hanamaruAnimator.getSnapshot(),
  getPads: () => activePads,
  getAnimators: () => activeAnimators,
  getAudioPlayer: () => audioPlayer,
  getFeedbackOverlay: () => feedbackOverlay,
  isIsolated: () => ISOLATED_MODE,
  isBuilderMode: () => BUILDER_MODE,
  getFamilyId: () => FAMILY_ID,
  dispatchCommand: (command, payload) => dispatchCommand(command, payload),
};

if (!EMBED_MODE && BUILDER_MODE && feedbackRootEl) {
  feedbackOverlay = createFeedbackOverlay({
    mountEl: feedbackRootEl,
    appRootEl: rootEl,
    getAppContext: () => ({
      designCandidate: currentPayload ? getEffectiveDesignSlug(currentPayload) : DEFAULT_DESIGN_CANDIDATE_SLUG,
      grade: currentPayload?.preferences?.grade ?? null,
      mode: currentPayload?.preferences?.mode ?? null,
      itemId: currentPayload?.card?.itemId ?? null,
      vocab: currentPayload?.card?.vocab ?? null,
      attemptStatus: currentPayload?.card?.attempt?.status ?? null,
    }),
    onBadgeChange: (nextBadge) => {
      feedbackBadgeState = nextBadge;
      syncFeedbackTriggerBadge();
    },
    onOpenChange: (isOpen) => {
      if (isOpen) {
        autoAdvanceController.pause('overlay');
      }
    },
  });
}

initStateStore()
  .then((store) => {
    stateStore = store;
    if (INITIAL_WARDROBE_ROUTE && stateStore.getState()?.activeView !== 'wardrobe') {
      stateStore.update((prev) => applyCommand(prev, 'open_wardrobe', {}));
    }
    render(buildSduiPayload(stateStore.getState()));
    if (!ISOLATED_MODE) {
      telemetry.track({
        event: 'funnel_step',
        step: 'kid_open',
        uiLang: 'ja',
        deviceClass: detectDeviceClass(),
      });
      void refreshUiPreferencesFromServer();
      void pullLearnerSyncFromServer({ allowInitialAdopt: true });
      window.addEventListener('storage', (e) => {
        if (e.key === UI_PREFS_STORAGE_KEY) {
          uiPrefs = readCachedUiPrefs();
          telemetry.setEnabled(!ISOLATED_MODE && uiPrefs.analyticsEnabled !== false);
          if (currentPayload) {
            snapshotCurrentPadStrokes();
            snapshotReadingDraft();
            render(currentPayload);
          }
        }
      });
      stateStore.subscribeCrossTab((nextState, meta) => {
        const nextPayload = buildSduiPayload(nextState);
        const clearDrafts =
          Boolean(meta?.reset) || shouldClearLocalCardDrafts(currentPayload, nextPayload);
        if (meta?.reset) {
          clearStudentRewardsOpenState();
          selectedStudentRewardId = null;
        }
        if (clearDrafts) {
          audioPlayer.stop();
          disarmGiveUp();
          clearTouchRejectedNotice();
          activeStrokeCharIdx = 0;
          tracePracticeMessage = null;
          resetWritingCardState();
          clearReadingDraft();
        } else {
          snapshotCurrentPadStrokes();
          snapshotReadingDraft();
        }
        render(nextPayload, {
          forceClearDrafts: clearDrafts,
          resetCoinAnimation: Boolean(meta?.reset),
        });
      });
    }
  })
  .catch((err) => {
    bankDrawerOpen = false;
    document.body.classList.remove('drawer-open');
    if (err?.code === 'FAMILY_NOT_FOUND') {
      rootEl.innerHTML = `<div class="card" role="alert" data-testid="kid-family-not-found" style="max-width:520px;margin:32px auto;text-align:center;">
        <h2>かぞくスペースが みつかりませんでした</h2>
        <p>${escapeHtml(err.message)}</p>
        <a class="btn btn-primary" href="/" style="text-decoration:none;margin-top:10px;display:inline-flex;">トップページへ もどる</a>
      </div>`;
      return;
    }
    rootEl.innerHTML = `<div class="card" role="alert"><h2>アプリを よみこめませんでした</h2><p>${escapeHtml(localizeErrorMessageJa(err?.message))}</p></div>`;
  });
