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
  applyHanamaruAnimation,
  buildHanamaruCompletionKey,
  clearHanamaruAnimation,
  createHanamaruStampAnimator,
  renderHanamaruStampMarkup,
} from './hanamaruStamp.js';
import { createFeedbackOverlay } from './feedbackOverlay.js';
import { renderCompanionMascotSvg, renderCompanionStampSvg } from './companionMascot.js';
import { createParentGateChallenge, renderRewardsHubDrawer } from './rewardsHubDrawer.js';
import { clampElementaryGrade } from '../../src/domain/curriculum.js';
import { extractLeadingWritingParticle } from '../../src/domain/furiganaTokenizer.js';
import { renderGradeAwareUiJaHtml } from '../../src/domain/uiFurigana.js';
import { evaluateKanjiHandwriting } from '../../src/domain/strokeMatcher.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { containsRomaji, romajiToHiragana } from '../../src/domain/romajiConverter.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import {
  DEFAULT_DESIGN_CANDIDATE_SLUG,
  getCandidateBySlug,
  isFinalistSlug,
} from '../../src/data/designCandidates.js';

const urlParams = new URLSearchParams(window.location.search);
const EMBED_MODE = urlParams.get('embed') === '1';
const PREVIEW_MODE = urlParams.get('preview') === '1';
const BUILDER_MODE = urlParams.get('builder') === '1';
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
let rewardsHubOpen = false;
let rewardsHubTab = 'rewards';
let rewardsHubReturnFocus = 'rewards-hub-toggle';
let parentUnlocked = false;
let parentGate = createParentGateChallenge();
let parentGateError = null;
let rewardStatusMessage = null;
let rewardErrorMessage = null;
let calendarYear = null;
let calendarMonth = null;
let inlineErrorMessage = null;
let teacherOverlayHidden = false;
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
});

audioPlayer.subscribe(({ soundEnabled, isSpeaking }) => {
  const soundBtn = rootEl?.querySelector('[data-testid="sound-toggle-btn"]');
  if (soundBtn) {
    soundBtn.setAttribute('aria-pressed', soundEnabled ? 'true' : 'false');
    soundBtn.textContent = soundEnabled ? '🔊' : '🔇';
    soundBtn.title = soundEnabled ? 'Sound & Chimes ON (tap to mute)' : 'Sound & Chimes OFF (tap to unmute)';
  }
  const listenBtn = rootEl?.querySelector('[data-testid="listen-sentence-btn"]');
  if (listenBtn) {
    listenBtn.classList.toggle('is-speaking', Boolean(isSpeaking));
  }
});

function isAutoAdvanceBlocked() {
  return Boolean(
    bankDrawerOpen ||
      rewardsHubOpen ||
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
  'set_mode',
  'set_session_order',
  'toggle_split_flip',
  'start_session',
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
    btn.textContent = isWriting
      ? '⚠️ Tap again · Show Stroke Order'
      : '⚠️ Tap again · Show Reading';
  } else {
    btn.textContent = isWriting ? '🏳️ Give Up (Stroke Order)' : '🏳️ Give Up (Reading)';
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
    const initialState = createInitialAppState({
      grade: INITIAL_GRADE_OVERRIDE ? clampElementaryGrade(INITIAL_GRADE_OVERRIDE) : 1,
      mode: INITIAL_MODE_OVERRIDE === 'writing' ? 'writing' : 'reading',
      designCandidate: LOCKED_DESIGN
        ? getCandidateBySlug(LOCKED_DESIGN).slug
        : DEFAULT_DESIGN_CANDIDATE_SLUG,
    });
    return createMemoryStateStore(initialState);
  }

  const store = createLocalStateStore({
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
    const prevStatus = currentPayload?.card?.attempt?.status || 'pending';
    const prevFinished = Boolean(currentPayload?.sessionProgress?.finished);
    const nextState = applyCommand(stateStore.getState(), command, payload);
    const storedState = stateStore.setState(nextState);
    inlineErrorMessage = null;
    const forceClearDrafts = SESSION_RESET_COMMANDS.has(command);
    if (forceClearDrafts) {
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

    if (!prevFinished && nextFinished) {
      if (nextPayload.sessionProgress?.completionTier !== 'skipped_all') {
        void audioPlayer.playChime('complete');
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

    render(nextPayload, {
      focusTarget,
      forceClearDrafts,
      resetCoinAnimation: command === 'reset_progress',
    });
    return true;
  } catch (err) {
    const errMessage =
      err instanceof Error && err.message
        ? err.message
        : 'Unable to complete that action. Please try again.';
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
        <span class="inline-error-icon" aria-hidden="true">⚠️</span>
        <span class="inline-error-text" data-testid="inline-error-text">${escapeHtml(inlineErrorMessage)}</span>
      </div>
      <button type="button"
        class="mini-btn inline-error-close-btn"
        data-action="dismiss-inline-error"
        data-testid="dismiss-inline-error-btn"
        aria-label="Close error message">
        ✕ Close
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
  if (rewardsHubOpen) {
    return rootEl.querySelector('[data-testid="rewards-hub-backdrop"]');
  }
  if (bankDrawerOpen) {
    return rootEl.querySelector('[data-testid="learning-bank-backdrop"]');
  }
  return null;
}

function getActiveDrawerElement() {
  if (rewardsHubOpen) {
    return rootEl.querySelector('[data-testid="rewards-hub-drawer"]');
  }
  if (bankDrawerOpen) {
    return rootEl.querySelector('[data-testid="learning-bank-drawer"]');
  }
  return null;
}

function syncLearningBankModalState() {
  const anyOpen = bankDrawerOpen || rewardsHubOpen;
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

function focusLearningBankDrawer(preferredTestId = null) {
  const drawerEl = getActiveDrawerElement();
  if (!drawerEl) return;
  if (preferredTestId) {
    const preferredEl = drawerEl.querySelector(`[data-testid="${preferredTestId}"]`);
    if (preferredEl && !preferredEl.disabled && isElementVisible(preferredEl)) {
      preferredEl.focus({ preventScroll: true });
      return;
    }
  }
  const closeBtn = drawerEl.querySelector(
    '[data-testid="close-learning-bank-btn"], [data-testid="close-rewards-hub-btn"]'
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

function openLearningBankDrawer() {
  if (bankDrawerOpen) return;
  snapshotCurrentPadStrokes();
  snapshotReadingDraft();
  if (rewardsHubOpen) {
    rewardsHubOpen = false;
    resetParentHubTransientState();
  }
  bankDrawerOpen = true;
  if (currentPayload) {
    render(currentPayload, { focusTarget: 'learning-bank-drawer' });
  } else {
    syncLearningBankModalState();
  }
}

function closeLearningBankDrawer({ restoreFocus = true } = {}) {
  if (!bankDrawerOpen) {
    if (!rewardsHubOpen) document.body.classList.remove('drawer-open');
    return;
  }
  snapshotCurrentPadStrokes();
  snapshotReadingDraft();
  bankDrawerOpen = false;
  if (currentPayload) {
    render(currentPayload, {
      focusTarget: restoreFocus ? 'learning-bank-toggle' : null,
    });
  } else {
    syncLearningBankModalState();
  }
}

function openRewardsHubDrawer(tab = 'rewards', returnFocus = 'rewards-hub-toggle') {
  snapshotCurrentPadStrokes();
  snapshotReadingDraft();
  bankDrawerOpen = false;
  rewardsHubOpen = true;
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
    if (!bankDrawerOpen) document.body.classList.remove('drawer-open');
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

function playAnimatorsInOrder(animators) {
  cancelStrokeSequence(animators, { stopAnimators: true });
  if (!Array.isArray(animators) || animators.length === 0) return;

  const token = strokeSequenceToken;
  for (const anim of animators) {
    anim.resetToStart();
  }

  const playAt = (index) => {
    if (token !== strokeSequenceToken) return;
    if (index >= animators.length) return;

    setActiveStrokeAnimatorTab(index);
    const current = animators[index];
    current.play({
      onComplete: () => {
        if (token !== strokeSequenceToken) return;
        if (index + 1 < animators.length) {
          strokeSequenceTimerId = setTimeout(() => {
            if (token !== strokeSequenceToken) return;
            strokeSequenceTimerId = null;
            playAt(index + 1);
          }, 260);
        }
      },
    });
  };

  playAt(0);
}

function teardownInteractiveWidgets() {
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

const EMPTY_BOXES_CHECK_HINT = 'Write in every character box to check';
const EMPTY_READING_CHECK_HINT = 'Type the reading before checking.';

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
  if (!checkBtn) return;

  const locked = Boolean(currentPayload?.card?.attempt?.canAdvance);
  const { drawnCount, totalBoxes, allDrawn } = getWritingBoxStrokeProgress();
  const disabled = locked || !allDrawn;
  checkBtn.disabled = disabled;
  checkBtn.setAttribute('aria-disabled', disabled ? 'true' : 'false');
  if (!locked && !allDrawn) {
    checkBtn.title = EMPTY_BOXES_CHECK_HINT;
  } else {
    checkBtn.removeAttribute('title');
  }

  const hintEl = rootEl.querySelector('[data-testid="check-boxes-hint"]');
  if (hintEl) {
    const showHint = !locked && !allDrawn && totalBoxes > 0;
    hintEl.hidden = !showHint;
    if (showHint) {
      hintEl.textContent = `${drawnCount}/${totalBoxes} boxes · Write in every box`;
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
    traceToggle.textContent = `👻 ${teacherOverlayVisible ? 'Hide Teacher Guide' : 'Show Teacher Guide'}`;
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
    badgeEl.textContent = 'New';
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
            <h1 class="brand-title" style="font-size:14px;">${escapeHtml(payload.designCandidate.name)}</h1>
            <p class="brand-sub">${escapeHtml(payload.designCandidate.japaneseName)} · Live Interactive Prototype</p>
          </div>
        </div>
        <div class="topbar-controls">
          <span class="furigana-rule-pill">MEXT G1–G6 · 1,026 Kanji</span>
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
        ${escapeHtml(d.finalistKey)}: ${escapeHtml(d.slug === 'kokugo-notebook' ? 'Notebook' : d.slug === 'pencil-workbench' ? 'Pencil Split' : 'Bento')}
      </button>`
    )
    .join('');

  const soundOn = audioPlayer.isSoundEnabled();
  const builderControls = BUILDER_MODE
    ? `
      <div class="topbar-controls builder-controls" data-testid="builder-controls">
        <div class="design-switcher" role="group" aria-label="Switch Top 3 Product Designs">
          ${designButtons}
        </div>
        <a class="studio-link" href="/prototypes" data-testid="open-prototypes-link">
          ✦ 10→3 Design Studio
        </a>
        <button type="button"
          class="studio-link feedback-trigger-btn"
          data-action="open-feedback"
          data-testid="feedback-trigger-btn"
          aria-haspopup="dialog"
          title="Select a UI region to request an automatic improvement">
          💬 Feedback
          <span class="feedback-badge" data-testid="feedback-badge" hidden></span>
        </button>
      </div>`
    : '';

  const coins = payload.rewards?.coins || 0;
  const streakDays = payload.streakCalendar?.stats?.currentStreak || 0;
  const totalBank = payload.learningBank.allGrades.activeCount;
  const activeGradeObj = payload.grades.find((g) => g.active) || payload.grades[0];
  const progressShort = formatSessionCardPosition(payload);

  return `
    <header class="topbar kid-topbar ${BUILDER_MODE ? 'is-builder' : ''}" data-testid="app-topbar">
      <div class="brand-group">
        <div class="brand-mark">漢</div>
        <div class="brand-copy">
          <h1 class="brand-title">${renderUiJa('{小学生|しょうがくせい}かんじ{学習|がくしゅう}', payload.preferences.grade)}</h1>
          ${BUILDER_MODE ? '<p class="brand-sub">MEXT 2020 Curriculum (Grades 1–6 · Builder Mode)</p>' : ''}
        </div>
        <button type="button"
          class="mobile-grade-trigger"
          data-action="open-rewards-hub"
          data-hub-tab="grade"
          data-testid="mobile-grade-trigger"
          aria-expanded="${rewardsHubOpen && rewardsHubTab === 'grade' ? 'true' : 'false'}"
          aria-label="${escapeHtml(activeGradeObj.shortJa)}${progressShort ? ` ${progressShort}` : ''} — Open Parent Hub to change grade (${escapeHtml(activeGradeObj.labelEn)})"
          title="Parent Hub: change grade (parent check required)">
          <span aria-hidden="true">🔒</span>
          <span>${escapeHtml(activeGradeObj.shortJa)}</span>
          ${progressShort ? `<span class="mobile-grade-progress">${escapeHtml(progressShort)}</span>` : ''}
        </button>
      </div>

      <div class="topbar-kid-actions">
        <div class="gamify-pills" role="group" aria-label="Coins and Study Streak">
          <button type="button"
            class="coin-wallet-btn"
            data-action="open-rewards-hub"
            data-hub-tab="rewards"
            data-testid="rewards-hub-toggle"
            aria-expanded="${rewardsHubOpen && rewardsHubTab === 'rewards' ? 'true' : 'false'}"
            title="Open Parent Reward Shop (exchange coins for TV time & treats)">
            <span class="coin-wallet-icon" aria-hidden="true">🪙</span>
            <strong class="coin-wallet-count" data-testid="topbar-coin-count">${coins}</strong>
          </button>
          <button type="button"
            class="streak-cal-btn"
            data-action="open-rewards-hub"
            data-hub-tab="calendar"
            data-testid="streak-calendar-toggle"
            aria-expanded="${rewardsHubOpen && rewardsHubTab === 'calendar' ? 'true' : 'false'}"
            title="Open Parent Learning Streak Calendar">
            <span aria-hidden="true">🔥</span>
            <strong data-testid="topbar-streak-count">${streakDays}日</strong>
          </button>
        </div>
        <button type="button"
          class="bank-trigger-btn ${totalBank === 0 ? 'empty' : ''}"
          data-action="toggle-bank"
          data-testid="learning-bank-toggle"
          aria-label="れんしゅう (${totalBank})"
          aria-expanded="${bankDrawerOpen ? 'true' : 'false'}">
          <span class="bank-trigger-star" aria-hidden="true">★</span>
          <span class="bank-trigger-label">${renderUiJa('れんしゅう', payload.preferences.grade)}</span>
          <span class="bank-count-pill" data-testid="learning-bank-count">${totalBank}</span>
        </button>
        <button type="button"
          class="sound-toggle-btn ${soundOn ? 'active' : ''}"
          data-action="toggle-sound"
          data-testid="sound-toggle-btn"
          aria-pressed="${soundOn ? 'true' : 'false'}"
          aria-label="${soundOn ? 'Mute sound and chimes' : 'Unmute sound and chimes'}"
          title="${soundOn ? 'Sound & Chimes ON (tap to mute)' : 'Sound & Chimes OFF (tap to unmute)'}">
          ${soundOn ? '🔊' : '🔇'}
        </button>
      </div>
      ${builderControls}
    </header>`;
}

function renderCurriculumBar(payload) {
  const activeGradeObj = payload.grades.find((g) => g.active) || payload.grades[0];
  const progressShort = formatSessionCardPosition(payload);
  const countText = BUILDER_MODE
    ? `G${activeGradeObj.grade} (${activeGradeObj.mextKanjiCount})`
    : progressShort;
  const indicatorAriaLabel = BUILDER_MODE
    ? `Current grade: ${activeGradeObj.shortJa} ${activeGradeObj.labelEn} (${activeGradeObj.mextKanjiCount} MEXT kanji)`
    : `Current grade: ${activeGradeObj.shortJa} ${activeGradeObj.labelEn}${progressShort ? `, card ${progressShort}` : ''}`;

  return `
    <section class="curriculum-bar" aria-label="Mode and Buddy Controls">
      <div class="curriculum-grade-group">
        <div class="current-grade-pill"
          role="status"
          data-testid="current-grade-indicator"
          aria-label="${escapeHtml(indicatorAriaLabel)}">
          <span class="current-grade-label">${escapeHtml(activeGradeObj.shortJa)}</span>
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
                 aria-label="おとな — Open Parent Hub to change grade"
                 title="Parent Hub: change grade (parent check required)">
                 <span aria-hidden="true">🔒</span>
                 <span>おとな</span>
               </button>`
        }
      </div>
      <div class="mode-bank-group">
        <div class="mode-segment" role="tablist" aria-label="Learning Mode">
          <button type="button"
            class="mode-btn ${payload.preferences.mode === 'reading' ? 'active' : ''}"
            role="tab"
            aria-selected="${payload.preferences.mode === 'reading' ? 'true' : 'false'}"
            data-action="set-mode"
            data-mode="reading"
            data-testid="mode-btn-reading">
            📖 ${renderUiJa('{読|よ}み', payload.preferences.grade)} · Read
          </button>
          <button type="button"
            class="mode-btn ${payload.preferences.mode === 'writing' ? 'active' : ''}"
            role="tab"
            aria-selected="${payload.preferences.mode === 'writing' ? 'true' : 'false'}"
            data-action="set-mode"
            data-mode="writing"
            data-testid="mode-btn-writing">
            ✏️ ${renderUiJa('{書|か}き', payload.preferences.grade)} · Write
          </button>
        </div>
        ${renderCompanionSwitcher(payload)}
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
               <span>⇄ じゅんばん・セット入替</span>
               <span class="mobile-order-chevron" aria-hidden="true">${mobileOrderBarOpen ? '▴' : '▾'}</span>
             </button>`
      }
    </section>`;
}

function renderGardenRibbon(payload) {
  const g = payload.activeGradeMeta;
  const activeGradeObj = payload.grades.find((x) => x.active) || payload.grades[0];
  const masteredTotal = (activeGradeObj?.readingMastered || 0) + (activeGradeObj?.writingMastered || 0);
  const maxTotal = (activeGradeObj?.practiceItemCount || 12) * 2;
  return `
    <div class="garden-ribbon" data-testid="bento-garden-ribbon">
      <div>
        <strong>🌸 ${escapeHtml(g.labelEn)} Garden · ${escapeHtml(g.motifJa)} (${escapeHtml(g.motif)})</strong>
        <span style="color:var(--ink-muted);margin-left:8px;">MEXT ${g.mextKanjiCount} kanji year</span>
      </div>
      <div>
        <strong>${masteredTotal} / ${maxTotal}</strong> clean recalls watered
      </div>
    </div>`;
}

function renderCompanionSwitcher(payload) {
  if (EMBED_MODE) return '';
  const companion = payload.companion;
  const activeMode = companion?.mode || 'none';
  const modes = companion?.availableModes || [
    { id: 'none', labelJa: '通常', labelEn: 'Classic', icon: '📘' },
    { id: 'cat', labelJa: 'ねこ', labelEn: 'Chubby Cat', icon: '🐱' },
    { id: 'corgi', labelJa: 'コーギー', labelEn: 'Corgi', icon: '🐶' },
  ];
  return `
    <div class="companion-switcher" role="group" aria-label="Study Buddy Mode (ねこ・コーギー)" data-testid="companion-switcher">
      ${modes
        .map(
          (m) => `
        <button type="button"
          class="companion-btn companion-btn-${escapeHtml(m.id)} ${m.id === activeMode ? 'active' : ''}"
          data-action="set-companion"
          data-companion="${escapeHtml(m.id)}"
          data-testid="companion-btn-${escapeHtml(m.id)}"
          aria-pressed="${m.id === activeMode ? 'true' : 'false'}">
          <span aria-hidden="true">${escapeHtml(m.icon)}</span>
          <span>${escapeHtml(m.labelJa)}</span>
        </button>`
        )
        .join('')}
    </div>`;
}

function renderCompanionBuddy(companion, effectiveGrade = 1) {
  if (EMBED_MODE || !companion || !companion.active) return '';
  const mode = companion.mode;
  const mood = companion.mood || 'study';
  const sparkle = mode === 'cat' ? '💕' : '✨';
  return `
    <div class="companion-buddy companion-buddy-${escapeHtml(mode)} mood-${escapeHtml(mood)}" data-testid="companion-buddy" data-companion-mode="${escapeHtml(mode)}" data-companion-mood="${escapeHtml(mood)}">
      <button type="button"
        class="companion-avatar-btn"
        data-action="pet-companion"
        data-testid="companion-pet-btn"
        aria-label="${escapeHtml(companion.nameJa)}をなでる (Pet ${escapeHtml(companion.nameEn)})"
        title="なでてみて♪ / Tap to pet">
        ${renderCompanionMascotSvg(mode, mood)}
        <span class="companion-sparkle" aria-hidden="true">${sparkle}</span>
      </button>
      <div class="companion-bubble" data-testid="companion-speech">
        <div class="companion-bubble-head">
          <span class="companion-name-pill">${escapeHtml(companion.nameJa)}</span>
          <span class="companion-pet-hint">なでてみて♪ · Tap to pet</span>
        </div>
        <p class="companion-speech-ja" data-testid="companion-speech-ja">${renderUiJa(companion.speechJaAnnotated || companion.speechJa, effectiveGrade)}</p>
        <p class="companion-speech-en" data-testid="companion-speech-en">${escapeHtml(companion.speechEn)}</p>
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

  let badgeLabel = `📚 ${escapeHtml(payload.activeGradeMeta.labelJa)} (${escapeHtml(payload.activeGradeMeta.labelEn)})`;
  let badgeClass = 'session-badge';
  if (isPrevReview) {
    badgeLabel = `🔁 ${renderUiJa('{前回|ぜんかい}の れんしゅう', payload.preferences.grade)} (Review)`;
    badgeClass = 'session-badge prev-review';
  } else if (isReinf) {
    badgeLabel = '🔁 れんしゅうリスト · Practice List';
    badgeClass = 'session-badge reinforcement';
  }

  const comboBadge =
    sp.comboStreak >= 2
      ? `<span class="combo-pill" data-testid="combo-streak-pill">🔥 ${sp.comboStreak}れんぞく</span>`
      : '';
  const transitionBanner = !sp.finished ? sp.sectionTransitionBanner || null : null;
  const hasTransition = Boolean(
    transitionBanner && (transitionBanner.messageJa || transitionBanner.messageEn)
  );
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
          <span>Card <strong>${Math.min(sp.currentIndex + 1, sp.totalItems)} / ${sp.totalItems}</strong></span>
          ${comboBadge}
          ${isReinf || isPrevReview ? `<button type="button" class="mini-btn" data-action="back-to-curriculum">Return to Grade ${payload.preferences.grade}</button>` : ''}
        </div>
        <div class="progress-track"
          role="progressbar"
          aria-label="Session progress"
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
  const activeOrder = payload.preferences.sessionOrder || 'reading_first';
  const splitFlipped = Boolean(payload.preferences.splitFlipped);
  const splitInfo = payload.splitInfo;
  const prevReview = payload.previousReview;
  const orders = payload.availableSessionOrders || [];

  const orderButtons = orders
    .map(
      (ord) => `
      <button type="button"
        class="order-pill ${activeOrder === ord.id ? 'active' : ''}"
        data-action="set-session-order"
        data-session-order="${escapeHtml(ord.id)}"
        data-testid="order-btn-${escapeHtml(ord.id)}"
        aria-pressed="${activeOrder === ord.id ? 'true' : 'false'}">
        <span aria-hidden="true">${escapeHtml(ord.icon)}</span>
        <span>${escapeHtml(ord.labelJa)}</span>
      </button>`
    )
    .join('');

  return `
    <div id="session-order-bar"
      class="session-order-bar ${mobileOrderBarOpen ? 'is-mobile-open' : ''}"
      data-testid="session-order-bar">
      <div class="session-order-group" role="group" aria-label="Chained Reading and Writing Order">
        <span class="order-bar-label">1セッション連携:</span>
        ${orderButtons}
        <button type="button"
          class="order-pill flip-pill ${splitFlipped ? 'active' : ''}"
          data-action="toggle-split-flip"
          data-testid="flip-split-btn"
          aria-pressed="${splitFlipped ? 'true' : 'false'}"
          title="Flip Reading and Writing kanji sets (always 0 kanji overlap)">
          🔄 ${splitFlipped ? 'セットB/A' : 'セット入替'}
        </button>
      </div>
      <div class="session-order-meta">
        ${
          splitInfo
            ? `<span class="split-info-pill" data-testid="disjoint-split-badge">
                 ✨ 漢字重なり0 (読み${splitInfo.readingItemCount}・書き${splitInfo.writingItemCount})
               </span>`
            : ''
        }
        ${
          prevReview?.available
            ? `<button type="button"
                 class="prev-review-pill-btn"
                 data-action="start-previous-review"
                 data-testid="start-previous-review-btn">
                 🔁 前回の復習 (${prevReview.count})
               </button>`
            : ''
        }
      </div>
    </div>`;
}

function renderSessionTransitionNotice(banner) {
  if (!banner || (!banner.messageJa && !banner.messageEn)) return '';
  return `
    <div class="session-transition-notice"
      data-testid="session-transition-notice"
      data-from-mode="${escapeHtml(banner.fromMode || '')}"
      data-to-mode="${escapeHtml(banner.toMode || '')}"
      role="status"
      aria-live="polite"
      aria-atomic="true">
      <span class="session-transition-icon" aria-hidden="true">🎉</span>
      <span class="session-transition-copy">
        ${banner.messageJa ? `<strong>${escapeHtml(banner.messageJa)}</strong>` : ''}
        ${banner.messageEn ? `<span class="session-transition-en">${escapeHtml(banner.messageEn)}</span>` : ''}
      </span>
    </div>`;
}

function renderHintPanel(card) {
  if (!card.hint.visible) return '';
  return `
    <div class="hint-panel" data-testid="english-hint-panel">
      <div class="hint-panel-header">
        <span>💡 English Hint Mode</span>
        <span>Vocab: ${escapeHtml(card.hint.vocabMeaningEn)}</span>
      </div>
      <p class="hint-sentence-en" data-testid="english-hint-sentence">${escapeHtml(card.hint.sentenceEn)}</p>
      <p class="hint-vocab-en" data-testid="english-hint-target">Target word: <strong>${escapeHtml(card.mode === 'writing' ? card.targetReading : card.targetSurface)}</strong> = ${escapeHtml(card.hint.vocabMeaningEn)}</p>
      ${
        card.attempt.recordedInBank
          ? '<span class="hint-bank-note">★ Saved to Learning Bank so you can practice it again without hints.</span>'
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
      subEn: '',
      ariaProgressLabel: 'Auto-advance countdown',
    };
  }
  if (snap.status === 'disabled') {
    return {
      labelJa: '自動すすみ',
      countdownJa: 'オフ',
      subEn: `(${target.disabledLabelEn})`,
      ariaProgressLabel: 'Auto-advance off',
    };
  }
  if (snap.status === 'paused') {
    return {
      labelJa: target.labelJa,
      countdownJa: `いちじていし (${snap.remainingSeconds}びょう)`,
      subEn: `(${target.pausedLabelEn} · ${snap.remainingSeconds}s)`,
      ariaProgressLabel: `${target.pausedLabelEn} with ${snap.remainingSeconds} seconds remaining`,
    };
  }
  if (snap.status === 'fired') {
    return {
      labelJa: 'すすんでいます…',
      countdownJa: '0びょう',
      subEn: '(Advancing…)',
      ariaProgressLabel: 'Advancing now',
    };
  }
  return {
    labelJa: target.labelJa,
    countdownJa: `${snap.remainingSeconds}びょう`,
    subEn: `(${target.labelEn} ${snap.remainingSeconds}s)`,
    ariaProgressLabel: `${target.labelEn} ${snap.remainingSeconds} seconds`,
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
    return `Auto-advance paused with ${snap.remainingSeconds} seconds remaining.`;
  }
  if (snap.status === 'disabled') {
    return 'Auto-advance turned off.';
  }
  if (snap.status === 'running' && (prevStatus === 'paused' || prevStatus === 'disabled')) {
    return `Auto-advance resumed. ${snap.targetMeta?.labelEn || 'Next in'} ${snap.remainingSeconds} seconds.`;
  }
  return '';
}

function renderAutoAdvanceBar(snap) {
  if (!snap || !snap.visible) return '';
  const copy = formatAutoAdvanceCopy(snap);
  const isPaused = snap.status === 'paused';
  const isDisabled = snap.status === 'disabled';
  const isFired = snap.status === 'fired';
  const runHidden = isDisabled || isFired;
  const runLabel = isPaused ? '▶ Resume' : '⏸ Pause';
  const runAriaLabel = isPaused ? 'Resume auto-advance' : 'Pause auto-advance';
  const prefLabel = snap.enabled ? 'Auto: ON' : 'Auto: OFF';
  const prefAriaLabel = snap.enabled
    ? 'Auto: ON — click to turn auto-advance off.'
    : 'Auto: OFF — click to turn auto-advance on.';
  const ratio = Number.isFinite(snap.progressRatio) ? snap.progressRatio : 0;

  return `
    <div class="auto-advance-bar is-${escapeHtml(snap.status)}"
      data-testid="auto-advance-bar"
      data-auto-advance-status="${escapeHtml(snap.status)}">
      <div class="auto-advance-info" aria-live="off">
        <div class="auto-advance-copy" aria-live="off">
          <span class="auto-advance-label" data-testid="auto-advance-label">${escapeHtml(copy.labelJa)}</span>
          <strong class="auto-advance-countdown" data-testid="auto-advance-countdown">${escapeHtml(copy.countdownJa)}</strong>
          <span class="auto-advance-sub" data-testid="auto-advance-sub">${escapeHtml(copy.subEn)}</span>
        </div>
        <div class="auto-advance-track"
          role="progressbar"
          aria-label="${escapeHtml(copy.ariaProgressLabel)}"
          aria-valuemin="0"
          aria-valuemax="${snap.durationSeconds}"
          aria-valuenow="${snap.remainingSeconds}"
          data-testid="auto-advance-progress"${isDisabled ? ' hidden' : ''}>
          <div class="auto-advance-fill" data-testid="auto-advance-fill" style="transform:scaleX(${ratio})"></div>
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
  if (!bar) return;
  const snap = autoAdvanceController.getSnapshot();
  const announcerEl = ensureAutoAdvanceAnnouncerEl();
  if (!snap.visible) {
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
  if (labelEl) labelEl.textContent = copy.labelJa;
  const countEl = bar.querySelector('[data-testid="auto-advance-countdown"]');
  if (countEl) countEl.textContent = copy.countdownJa;
  const subEl = bar.querySelector('[data-testid="auto-advance-sub"]');
  if (subEl) subEl.textContent = copy.subEn;

  const trackEl = bar.querySelector('[data-testid="auto-advance-progress"]');
  if (trackEl) {
    trackEl.hidden = isDisabled;
    trackEl.setAttribute('aria-label', copy.ariaProgressLabel);
    trackEl.setAttribute('aria-valuemax', String(snap.durationSeconds));
    trackEl.setAttribute('aria-valuenow', String(snap.remainingSeconds));
  }
  const fillEl = bar.querySelector('[data-testid="auto-advance-fill"]');
  if (fillEl) {
    fillEl.style.transform = `scaleX(${Number.isFinite(snap.progressRatio) ? snap.progressRatio : 0})`;
  }

  const runBtn = bar.querySelector('[data-testid="auto-advance-toggle-run-btn"]');
  if (runBtn) {
    runBtn.hidden = isDisabled || isFired;
    runBtn.textContent = isPaused ? '▶ Resume' : '⏸ Pause';
    runBtn.setAttribute('aria-pressed', isPaused ? 'true' : 'false');
    runBtn.setAttribute('aria-label', isPaused ? 'Resume auto-advance' : 'Pause auto-advance');
  }

  const prefBtn = bar.querySelector('[data-testid="auto-advance-pref-btn"]');
  if (prefBtn) {
    prefBtn.textContent = snap.enabled ? 'Auto: ON' : 'Auto: OFF';
    prefBtn.setAttribute('aria-pressed', snap.enabled ? 'true' : 'false');
    prefBtn.setAttribute(
      'aria-label',
      snap.enabled
        ? 'Auto: ON — click to turn auto-advance off.'
        : 'Auto: OFF — click to turn auto-advance on.'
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
           <span class="coin-delta-pill">🪙 +${coinAward.delta} コイン!</span>
           ${(coinAward.breakdown || [])
             .map((b) => `<span class="coin-breakdown-chip">${escapeHtml(b.labelJa)} +${b.amount}</span>`)
             .join('')}
         </div>`
      : '';
  const autoAdvanceHtml = isCorrect ? renderAutoAdvanceBar(autoAdvanceSnapshot) : '';
  return `
    <div class="feedback-banner ${escapeHtml(attempt.status)}" data-testid="attempt-feedback" role="status" aria-live="polite" aria-atomic="false">
      <div class="feedback-banner-main">
        ${isCorrect ? renderCompanionStampSvg(companion?.stampKind) : ''}
        <div style="flex:1;min-width:0;">
          <p class="feedback-ja">${renderUiJa(attempt.feedbackJaAnnotated || attempt.feedbackJa, effectiveGrade)}</p>
          <p class="feedback-en">${escapeHtml(attempt.feedbackEn)}</p>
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
  const showMeanings = card.hint.visible || card.attempt.canAdvance;
  const chips = card.kanjiNotes
    .map(
      (n) => `
      <span class="morpheme-chip">
        <span class="morpheme-char">${showChars ? escapeHtml(n.char) : '？'}</span>
        <span class="morpheme-grade">G${n.grade}</span>
        ${showMeanings ? `<span class="morpheme-meaning">${escapeHtml(n.meaningEn)}</span>` : ''}
      </span>`
    )
    .join('');

  return `
    <div class="morpheme-row" data-testid="morpheme-tiles">
      <span class="morpheme-label">Vocab context:</span>
      <div class="morpheme-list">
        ${chips}
      </div>
    </div>`;
}

function renderListenButton(card) {
  if (!card?.audio) return '';
  const isMasked = Boolean(card.audio.masked);
  const label = isMasked ? '🔊 きく ♪' : '🔊 きく';
  const title = isMasked
    ? 'Listen to sentence (target kanji masked with chime ♪)'
    : 'Listen to full Japanese sentence';
  return `
    <button type="button"
      class="listen-btn ${isMasked ? 'is-masked' : ''}"
      data-action="listen-sentence"
      data-testid="listen-sentence-btn"
      data-audio-masked="${isMasked ? 'true' : 'false'}"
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

  const eyebrowHtml = BUILDER_MODE || EMBED_MODE
    ? `<div class="card-eyebrow">
         <span class="furigana-rule-pill" data-testid="furigana-rule-badge">
           ✓ ${escapeHtml(card.sentence.furiganaRuleLabel)} (${card.sentence.stats.outOfGradeCount} auto-furigana)
         </span>
         <span class="furigana-rule-pill">Target: Grade ${card.itemGrade} · Reading</span>
       </div>`
    : '';

  return `
    <main class="practice-stage reading-layout" tabindex="-1">
      <section class="card prompt-pane" data-testid="reading-card">
        ${eyebrowHtml}
        ${renderCompanionBuddy(payload.companion, effectiveGrade)}

        <div class="sentence-box" data-testid="sentence-display">
          <div class="sentence-box-row">
            <p class="sentence-jp">${renderSentenceTokens(card.sentence.tokens)}</p>
            ${renderListenButton(card)}
          </div>
        </div>

        ${renderMorphemeTiles(card)}
        ${renderHintPanel(card)}
        ${renderFeedbackBanner(attempt, payload.companion, autoAdvanceSnapshot, effectiveGrade)}

        <form class="reading-input-block" data-action="reading-form" autocomplete="off">
          <label class="reading-input-label" for="reading-text-input">
            Type the reading in hiragana or romaji (e.g. sakura → さくら)
          </label>
          <div class="reading-input-row">
            <input type="text"
              id="reading-text-input"
              class="reading-input"
              value="${escapeHtml(inputValue)}"
              placeholder="Hiragana or romaji (ひらがな / romaji)…"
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
                     Next Sentence →
                   </button>`
                : `<button type="submit"
                     class="btn btn-primary"
                     data-testid="reading-submit-btn"
                     ${submitDisabled ? 'disabled' : ''}
                     aria-disabled="${submitDisabled ? 'true' : 'false'}"${!hasReadingInput ? ` title="${EMPTY_READING_CHECK_HINT}"` : ''}>
                     Check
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
                   <span>🎯 4つのヒント · 4-Choice Hint</span>
                   ${card.hint.visible ? '' : '<span class="choice-hint-bank-note">★ Saved to Practice List</span>'}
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
              💡 ${escapeHtml(card.hint.buttonLabel)}
            </button>
            <button type="button" class="btn btn-hint" data-action="activate-choice-hint" data-testid="choice-hint-btn" aria-pressed="${ex.choiceHintVisible ? 'true' : 'false'}" ${ex.choiceHintVisible || locked ? 'disabled' : ''}>
              🎯 ${escapeHtml(ex.choiceHintButtonLabel)}
            </button>
          </div>
          <div class="secondary-escape-group">
            <button type="button"
              class="btn btn-giveup btn-quiet-escape ${giveUpArmed ? 'is-armed' : ''}"
              data-action="give-up"
              data-testid="giveup-btn"
              data-giveup-armed="${giveUpArmed ? 'true' : 'false'}"
              ${locked ? 'disabled' : ''}>
              ${giveUpArmed ? '⚠️ Tap again · Show Reading' : '🏳️ Give Up (Reading)'}
            </button>
            <button type="button" class="btn btn-quiet-escape" data-action="skip-item" data-testid="skip-btn" ${locked ? 'disabled' : ''}>
              ⏭ Skip
            </button>
          </div>
        </div>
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
             ${box.evaluation.passed ? `✓ ${box.evaluation.score}%` : `${box.evaluation.score}% (${box.evaluation.userStrokeCount}/${box.evaluation.expectedStrokeCount}画)`}
           </span>`
        : '';
      const showBoxTeacherOverlay = shouldShowTeacherOverlayForBox(box);
      const teacherLegend = box.showTeacherOverlay
        ? `<div class="box-teacher-legend" data-testid="box-teacher-legend-${box.boxIndex}"${showBoxTeacherOverlay ? '' : ' hidden'}>
             <span class="teacher-ink-dot" aria-hidden="true"></span>
             <span>Teacher style behind your ink</span>
           </div>`
        : '';
      const circled = CIRCLED_NUMBERS[box.boxIndex] || `#${box.boxIndex + 1}`;
      return `
        <div class="writing-box-wrapper" data-testid="writing-box-${box.boxIndex}">
          <div class="writing-box-label">
            <span class="writing-box-num">${circled}${box.revealed ? ` ${escapeHtml(box.char)}` : ''}</span>
            <span data-stroke-counter="${box.boxIndex}">0 strokes</span>
          </div>
          <div class="kanji-canvas-frame">
            <canvas class="kanji-canvas" data-canvas-index="${box.boxIndex}" data-testid="kanji-canvas-${box.boxIndex}"></canvas>
            ${evalBadge}
          </div>
          ${teacherLegend}
          <div class="box-mini-actions">
            <button type="button" class="mini-btn" data-action="undo-box" data-box-index="${box.boxIndex}">↶ Undo</button>
            <button type="button" class="mini-btn" data-action="clear-box" data-box-index="${box.boxIndex}">✕ Clear</button>
          </div>
        </div>`;
    })
    .join('');

  const showSwap = designSlug === 'pencil-workbench';
  const eyebrowHtml = BUILDER_MODE || EMBED_MODE
    ? `<div class="card-eyebrow">
         <span class="furigana-rule-pill" data-testid="furigana-rule-badge">
           ✓ ${escapeHtml(card.sentence.furiganaRuleLabel)}
         </span>
         <span class="furigana-rule-pill" data-testid="writing-target-header">Write Vocab: 「${escapeHtml(card.targetReading)}」</span>
       </div>`
    : `<div class="card-eyebrow kid-eyebrow">
         <span class="furigana-rule-pill" data-testid="writing-target-header">✏️ 「${escapeHtml(card.targetReading)}」を かこう</span>
       </div>`;

  const strokeTabsHtml = ex.showStrokeOrderDemo
    ? ex.boxes
        .map((box, idx) => {
          const circled = CIRCLED_NUMBERS[idx] || `#${idx + 1}`;
          return `
            <button type="button"
              class="mini-btn stroke-char-tab ${idx === activeStrokeCharIdx ? 'active' : ''}"
              role="tab"
              aria-selected="${idx === activeStrokeCharIdx ? 'true' : 'false'}"
              data-action="select-stroke-char"
              data-stroke-char-idx="${idx}"
              data-testid="stroke-tab-${idx}">
              ${circled} ${escapeHtml(box.char)}
            </button>`;
        })
        .join('')
    : '';

  return `
    <main class="practice-stage writing-layout" tabindex="-1">
      <section class="card prompt-pane" data-testid="writing-prompt-pane">
        ${eyebrowHtml}
        ${renderCompanionBuddy(payload.companion, effectiveGrade)}

        <div class="sentence-box" data-testid="sentence-display">
          <div class="sentence-box-row">
            <p class="sentence-jp">${renderSentenceTokens(card.sentence.tokens)}</p>
            ${renderListenButton(card)}
          </div>
        </div>

        ${renderMorphemeTiles(card)}
        ${renderHintPanel(card)}
        ${renderFeedbackBanner(attempt, payload.companion, autoAdvanceSnapshot, effectiveGrade)}

        <div class="action-bar split-action-bar" style="border-top:none;padding-top:4px;">
          <div class="action-group">
            <button type="button" class="btn btn-hint" data-action="activate-hint" data-testid="hint-btn" aria-pressed="${card.hint.visible ? 'true' : 'false'}" ${card.hint.visible ? 'disabled' : ''}>
              💡 ${escapeHtml(card.hint.buttonLabel)}
            </button>
          </div>
          <div class="secondary-escape-group">
            <button type="button"
              class="btn btn-giveup btn-quiet-escape ${giveUpArmed ? 'is-armed' : ''}"
              data-action="give-up"
              data-testid="giveup-btn"
              data-giveup-armed="${giveUpArmed ? 'true' : 'false'}"
              ${locked ? 'disabled' : ''}>
              ${giveUpArmed ? '⚠️ Tap again · Show Stroke Order' : '🏳️ Give Up (Stroke Order)'}
            </button>
            <button type="button" class="btn btn-quiet-escape" data-action="skip-item" data-testid="skip-btn" ${locked ? 'disabled' : ''}>
              ⏭ Skip
            </button>
          </div>
        </div>
      </section>

      <section class="card canvas-pane" data-testid="writing-canvas-pane">
        <div class="writing-toolbar">
          <span class="pencil-badge" data-testid="grid-spec-label">
            ${BUILDER_MODE || EMBED_MODE ? '✏️ Free-Form Apple Pencil / Touch · 4×4 Light Dotted Square Grid' : '✏️ 4×4 ますに かこう'}
          </span>
          <div class="hand-controls">
            ${
              showSwap
                ? `<button type="button"
                     class="mini-btn"
                     data-action="toggle-hand"
                     data-testid="swap-hand-btn"
                     aria-pressed="${payload.preferences.handPreference === 'left' ? 'true' : 'false'}">
                     ⇄ ${payload.preferences.handPreference === 'left' ? 'Left-Hand' : 'Right-Hand'}
                   </button>`
                : ''
            }
            <button type="button"
              class="mini-btn ${payload.preferences.pencilOnly ? 'active' : ''}"
              data-action="toggle-pencil-only"
              data-testid="pencil-only-toggle"
              aria-pressed="${payload.preferences.pencilOnly ? 'true' : 'false'}">
              ✎ ${payload.preferences.pencilOnly ? 'Apple Pencil Only (ON)' : 'Pencil + Finger'}
            </button>
            ${
              hasTeacherOverlay
                ? `<button type="button"
                     class="mini-btn ${teacherOverlayVisible ? 'active' : ''}"
                     data-action="toggle-trace"
                     data-testid="trace-ghost-toggle"
                     aria-pressed="${teacherOverlayVisible ? 'true' : 'false'}">
                     👻 ${teacherOverlayVisible ? 'Hide Teacher Guide' : 'Show Teacher Guide'}
                   </button>`
                : ''
            }
          </div>
        </div>

        <div class="pencil-touch-alert" data-testid="pencil-only-touch-alert" role="alert"${touchRejectedBannerVisible ? '' : ' hidden'}>
          <span>✏️ Apple Pencil Only is ON — finger drawing is paused.</span>
          <button type="button" class="mini-btn active" data-action="disable-pencil-only" data-testid="allow-finger-btn">
            Allow Finger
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
                     Next Word →
                   </button>
                   ${
                     ex.showStrokeOrderDemo
                       ? `<button type="button"
                            class="btn btn-hint"
                            data-action="check-trace"
                            data-testid="check-trace-btn"
                            disabled
                            aria-disabled="true">
                            ✏️ Check My Trace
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
                     ✓ Check My Kanji
                   </button>`
            }
            <span class="check-boxes-hint" data-testid="check-boxes-hint" aria-live="polite"${locked ? ' hidden' : ''}>
              0/${ex.boxes.length} boxes · Write in every box
            </span>
          </div>
        </div>

        ${
          tracePracticeMessage
            ? `<div class="trace-practice-banner" data-testid="trace-practice-feedback" role="status">${escapeHtml(tracePracticeMessage)}</div>`
            : ''
        }

        ${
          ex.showStrokeOrderDemo
            ? `<div class="stroke-demo-section is-compact-tabs" data-testid="stroke-order-demo">
                 <div class="stroke-demo-title">
                   <span data-testid="stroke-demo-heading">🖌️ かきじゅん (Stroke Order) — ${escapeHtml(card.targetSurface)}</span>
                   <div class="stroke-demo-title-actions">
                     <div class="stroke-char-tabs" role="tablist" aria-label="Select kanji stroke order">
                       ${strokeTabsHtml}
                     </div>
                     <button type="button" class="mini-btn stroke-replay-all-btn" data-action="replay-all-strokes" data-testid="replay-all-strokes-btn">
                       ↻ Replay 1→${ex.boxes.length}
                     </button>
                   </div>
                 </div>
                 <div class="stroke-demo-list is-single-focus" id="stroke-demo-list"></div>
               </div>`
            : ''
        }
      </section>
    </main>`;
}

function renderSessionComplete(payload) {
  const sp = payload.sessionProgress;
  const tier = sp?.completionTier || 'hanamaru';
  const isSkippedAll = tier === 'skipped_all';
  const isReinf = sp?.source === 'reinforcement' || Boolean(sp?.isReinforcement);
  const readingCount = payload.learningBank.allGrades.readingCount;
  const writingCount = payload.learningBank.allGrades.writingCount;
  const prevReview = payload.previousReview;
  const totalCoins = payload.rewards?.coins || 0;
  const streakDays = payload.streakCalendar?.stats?.currentStreak || 0;
  const summaryText =
    sp?.completionSummaryEn ||
    (isReinf
      ? `Finished ${sp.totalItems} reinforcement ${payload.preferences.mode} items.`
      : `Finished ${sp.totalItems} ${payload.preferences.mode} items for ${payload.activeGradeMeta.labelEn}.`);

  const headingHtml = isSkippedAll
    ? 'つぎは いっしょに やってみよう！ Ready to Try?'
    : tier === 'effort'
      ? 'よく がんばったね！ Nice Effort!'
      : 'おつかれさま！Session Complete!';

  const completionHeroHtml = isSkippedAll
    ? '<div class="complete-nudge-icon" aria-hidden="true">🌱</div>'
    : renderHanamaruStampMarkup(
        sp?.completionStamp || {
          type: 'hanamaru',
          labelJa: 'はなまる',
          labelEn: 'hanamaru',
          variant: payload.companion?.stampKind || 'hanamaru',
          tier,
        }
      );

  return `
    <section class="card complete-card tier-${escapeHtml(tier)}" data-testid="session-complete-card" data-completion-tier="${escapeHtml(tier)}">
      ${completionHeroHtml}
      <h2>${headingHtml}</h2>
      ${renderCompanionBuddy(payload.companion, payload.preferences.grade)}
      <p style="color:var(--ink-muted);margin:0;" data-testid="session-complete-summary">
        ${escapeHtml(summaryText)}
      </p>
      <div class="complete-stats">
        <div class="stat-pill coin-stat" data-testid="session-complete-coins">
          <strong>🪙 +${sp.coinsEarnedThisSession || 0}</strong>
          <span>Coins Earned${sp.completionBonusCoins > 0 ? ` (incl. +${sp.completionBonusCoins} bonus)` : ''}</span>
        </div>
        <div class="stat-pill streak-stat" data-testid="session-complete-streak">
          <strong>🔥 ${streakDays}日</strong>
          <span>Learning Streak</span>
        </div>
        <div class="stat-pill"><strong>${sp.cleanCorrectCount}</strong><span>Clean Recalls</span></div>
        <div class="stat-pill"><strong>${sp.hintedCount}</strong><span>Hints Used</span></div>
        <div class="stat-pill"><strong>${sp.giveUpCount}</strong><span>Give-Ups</span></div>
        <div class="stat-pill"><strong>${sp.skipCount}</strong><span>Skipped</span></div>
      </div>
      <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
        ${
          prevReview?.available
            ? `<button type="button" class="btn btn-giveup" data-action="start-previous-review" data-testid="start-previous-review-from-complete">
                 🔁 まえの れんしゅう (${prevReview.count})
               </button>`
            : ''
        }
        ${
          !EMBED_MODE
            ? `<button type="button" class="btn btn-primary" data-action="toggle-split-flip" data-testid="flip-and-replay-btn">
                 🔄 読み書き入替でもう1回
               </button>
               <button type="button" class="btn btn-success" data-action="open-rewards-hub" data-hub-tab="rewards" data-testid="open-rewards-from-complete">
                 🎁 ごほうびショップ (${totalCoins} 🪙)
               </button>`
            : ''
        }
        <button type="button" class="btn ${isSkippedAll ? 'btn-primary' : ''}" data-action="restart-curriculum" data-testid="restart-session-btn">
          🔀 Practice Grade ${payload.preferences.grade} Again (Shuffle)
        </button>
        ${
          readingCount > 0
            ? `<button type="button" class="btn btn-giveup" data-action="start-reinforcement" data-mode="reading" data-scope="all" data-testid="review-reading-bank-from-complete">
                 📖 Practice Reading List (${readingCount})
               </button>`
            : ''
        }
        ${
          writingCount > 0
            ? `<button type="button" class="btn btn-giveup" data-action="start-reinforcement" data-mode="writing" data-scope="all" data-testid="review-writing-bank-from-complete">
                 ✏️ Practice Writing List (${writingCount})
               </button>`
            : ''
        }
      </div>
    </section>`;
}

function renderStarMeter(cleanStreak) {
  const filled = Math.max(0, Math.min(2, Number(cleanStreak) || 0));
  return `${'★'.repeat(filled)}${'☆'.repeat(2 - filled)}`;
}

function renderLearningBankDrawer(payload) {
  if (!bankDrawerOpen) return '';
  const bank = payload.learningBank;
  const entries = bank.entries;

  const itemsHtml =
    entries.length === 0
      ? `<p style="color:var(--ink-muted);margin:6px 0;">Your Practice List is all clear! Words where you use a Hint, Give Up, or Skip will show up here so you can earn ★★ stars on them.</p>`
      : `<div class="bank-list">
          ${entries
            .map((e) => {
              const tags = [];
              if (e.hintCount > 0) tags.push(`<span class="bank-tag reason">Hint ×${e.hintCount}</span>`);
              if (e.giveUpCount > 0) tags.push(`<span class="bank-tag reason">Give Up ×${e.giveUpCount}</span>`);
              if (e.skipCount > 0) tags.push(`<span class="bank-tag reason">Skip ×${e.skipCount}</span>`);
              if (e.wrongCount > 0) tags.push(`<span class="bank-tag reason">Retry ×${e.wrongCount}</span>`);
              const stars = renderStarMeter(e.cleanStreak);
              return `
                <button type="button"
                  class="bank-item-card is-clickable"
                  data-action="practice-bank-item"
                  data-item-id="${escapeHtml(e.itemId)}"
                  data-mode="${escapeHtml(e.mode)}"
                  data-testid="bank-entry-${escapeHtml(e.key)}"
                  title="Tap to practice ${escapeHtml(e.vocab)} now">
                  <div class="bank-item-top">
                    <span class="bank-item-vocab">${escapeHtml(e.vocab)} <small class="bank-item-reading">(${escapeHtml(e.reading)})</small></span>
                    <span class="bank-tag mode-${e.mode}">${e.mode === 'reading' ? 'Reading' : 'Writing'} · G${e.grade}</span>
                  </div>
                  <div class="bank-item-mid">
                    <span style="font-size:12px;color:var(--ink-muted);">${escapeHtml(e.vocabMeaningEn)}</span>
                    <span class="bank-stars" aria-label="${e.cleanStreak} of 2 stars">${stars}</span>
                  </div>
                  <div class="bank-tag-row">
                    ${tags.join('')}
                    <span class="bank-tag bank-tap-cta">Tap to practice →</span>
                  </div>
                </button>`;
            })
            .join('')}
        </div>`;

  return `
    <div class="bank-drawer-backdrop" data-testid="learning-bank-backdrop">
      <section class="bank-drawer"
        data-testid="learning-bank-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="Practice List"
        tabindex="-1">
        <div class="bank-drawer-header">
          <div class="bank-drawer-head-row">
            <div>
              <h2 class="bank-drawer-title">★ れんしゅうリスト · Practice List</h2>
              <span style="font-size:12.5px;color:var(--ink-muted);">
                To practice: <strong>${bank.allGrades.activeCount}</strong> (Read: ${bank.allGrades.readingCount}, Write: ${bank.allGrades.writingCount}) · Mastered: <strong>${bank.allGrades.graduatedCount}</strong>
              </span>
              <p class="bank-graduation-note" data-testid="bank-graduation-explainer" style="font-size:12px;color:var(--ink-muted);margin:4px 0 0;">
                Earn ★★ (2 clean answers in a row) to master a word — or tap any word below to practice it right now!
              </p>
            </div>
            <button type="button" class="mini-btn bank-close-x" data-action="toggle-bank" data-testid="close-learning-bank-btn" aria-label="Close Practice List">✕</button>
          </div>
          <div class="action-group bank-drawer-actions">
            ${
              payload.previousReview?.available
                ? `<button type="button" class="btn btn-success" data-action="start-previous-review" data-testid="practice-previous-review-drawer-btn">
                     🔁 まえの れんしゅう (${payload.previousReview.count})
                   </button>`
                : ''
            }
            ${
              bank.allGrades.readingCount > 0 && bank.allGrades.writingCount > 0
                ? `<button type="button" class="btn btn-primary" data-action="start-reinforcement" data-mode="chained" data-scope="all" data-testid="practice-chained-bank-btn">
                     ⚡ Read + Write (${bank.allGrades.activeCount})
                   </button>`
                : ''
            }
            ${
              bank.allGrades.readingCount > 0
                ? `<button type="button" class="btn btn-primary" data-action="start-reinforcement" data-mode="reading" data-scope="all" data-testid="practice-reading-bank-btn">
                     📖 Practice Reading (${bank.allGrades.readingCount})
                   </button>`
                : ''
            }
            ${
              bank.allGrades.writingCount > 0
                ? `<button type="button" class="btn btn-giveup" data-action="start-reinforcement" data-mode="writing" data-scope="all" data-testid="practice-writing-bank-btn">
                     ✏️ Practice Writing (${bank.allGrades.writingCount})
                   </button>`
                : ''
            }
            ${
              BUILDER_MODE && (bank.allGrades.activeCount > 0 || bank.allGrades.graduatedCount > 0)
                ? `<button type="button" class="mini-btn" data-action="reset-all-progress" data-testid="reset-progress-btn">
                     🗑️ Reset All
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
          counterEl.textContent = `${strokeCount} stroke${strokeCount === 1 ? '' : 's'}`;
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
        counterEl.textContent = `${restoredCount} stroke${restoredCount === 1 ? '' : 's'}`;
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

  // Mount Stroke-by-Stroke Order Animators when learner Gave Up (compact 1-at-a-time tabs)!
  if (card.writingExercise.showStrokeOrderDemo) {
    const demoList = rootEl.querySelector('#stroke-demo-list');
    if (demoList) {
      const accentColor = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#C94A38';
      card.writingExercise.boxes.forEach((box, idx) => {
        if (!box.strokeData) return;
        const slot = document.createElement('div');
        slot.className = `stroke-demo-slot ${idx === activeStrokeCharIdx ? 'is-active-char' : ''}`;
        demoList.appendChild(slot);
        const animator = new KanjiStrokeAnimator(slot, box.strokeData, {
          accentColor,
          gridColor,
          autoPlay: false,
          onManualInteract: () => cancelStrokeSequence(activeAnimators, { stopAnimators: true }),
        });
        activeAnimators.push(animator);
      });
      playAnimatorsInOrder(activeAnimators);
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
      if (currentPayload?.card?.audio) {
        void audioPlayer.speakCardAudio(currentPayload.card.audio);
      }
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
          ? `✅ Refreshed ${targetMeta.shortJa} (${targetMeta.labelEn}) session.`
          : `✅ Switched to ${targetMeta.shortJa} (${targetMeta.labelEn} · ${targetMeta.mextKanjiCount} MEXT kanji).`
        : isSameGrade
          ? `✅ Refreshed Grade ${targetGrade} session.`
          : `✅ Switched to Grade ${targetGrade}.`;
      dispatchHubCommand('select_grade', { grade: targetGrade }, msg, {
        focusTarget: `drawer:grade-tab-${targetGrade}`,
      });
    });
  });

  rootEl.querySelectorAll('[data-action="set-mode"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetMode = btn.dataset.mode;
      if (
        targetMode === payload.preferences.mode &&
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

      const speechJaEl = buddy.querySelector('[data-testid="companion-speech-ja"]');
      const speechEnEl = buddy.querySelector('[data-testid="companion-speech-en"]');
      const grade = payload.card?.sentence?.effectiveGrade || payload.preferences.grade;
      if (speechJaEl && companion.petCheerJa) {
        speechJaEl.innerHTML = renderUiJa(companion.petCheerJaAnnotated || companion.petCheerJa, grade);
      }
      if (speechEnEl && companion.petCheerEn) speechEnEl.textContent = companion.petCheerEn;

      if (petCheerTimerId !== null) clearTimeout(petCheerTimerId);
      petCheerTimerId = setTimeout(() => {
        petCheerTimerId = null;
        buddy.classList.remove('is-petted');
        if (speechJaEl) {
          speechJaEl.innerHTML = renderUiJa(companion.speechJaAnnotated || companion.speechJa, grade);
        }
        if (speechEnEl) speechEnEl.textContent = companion.speechEn;
      }, 2400);
    });
  });

  rootEl.querySelectorAll('[data-action="toggle-bank"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (bankDrawerOpen) {
        closeLearningBankDrawer();
      } else {
        openLearningBankDrawer();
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

  rootEl.querySelectorAll('[data-action="set-session-order"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextOrder = btn.dataset.sessionOrder;
      if (
        nextOrder === payload.preferences.sessionOrder &&
        payload.sessionProgress?.source === 'curriculum' &&
        !payload.sessionProgress?.finished
      ) {
        return;
      }
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand('set_session_order', { sessionOrder: nextOrder });
    });
  });

  rootEl.querySelectorAll('[data-action="toggle-split-flip"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      resetWritingCardState();
      clearReadingDraft();
      dispatchCommand('toggle_split_flip');
    });
  });

  rootEl.querySelectorAll('[data-action="start-previous-review"]').forEach((btn) => {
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
        'start_previous_review',
        {},
        { focusTarget: launchedFromDrawer ? 'practice-stage' : null }
      );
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
        rewardStatusMessage = '🔓 Parent mode unlocked! Ready to approve rewards or change grade.';
        focusTarget =
          rewardsHubTab === 'grade'
            ? `drawer:grade-tab-${currentPayload?.preferences?.grade || 1}`
            : 'drawer:parent-gate-lock-btn';
      } else {
        parentGateError = 'Incorrect answer — try the multiplication again.';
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
        rewardErrorMessage = errMsg || 'Could not complete Parent Hub update.';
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
        ? `🎉 Exchanged ${reward.cost} coins for ${reward.icon} ${reward.titleJa}!`
        : '🎉 Reward redeemed!';
      dispatchHubCommand('redeem_reward', { rewardId }, msg);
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
        `✅ Added custom reward: ${icon} ${titleJa.trim()} (${rawCost.trim()} coins)`
      );
    });
  }

  rootEl.querySelectorAll('[data-action="remove-parent-reward"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!parentUnlocked) return;
      const rewardId = btn.dataset.rewardId;
      dispatchHubCommand('remove_parent_reward', { rewardId }, 'Removed reward from catalog.');
    });
  });

  rootEl.querySelectorAll('[data-action="reset-parent-rewards"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!parentUnlocked) return;
      dispatchHubCommand('reset_parent_rewards', {}, 'Restored default parent rewards.');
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
        render(currentPayload, { focusTarget: 'rewards-hub-drawer' });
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
        render(currentPayload, { focusTarget: 'rewards-hub-drawer' });
      }
    });
  });

  rootEl.querySelectorAll('[data-action="start-reinforcement"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const launchedFromDrawer = bankDrawerOpen;
      bankDrawerOpen = false;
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
        ? `🌟 すばらしい！なぞりがき バッチリ (${avg}%)！つぎの ことばへ すすもう！`
        : `✏️ なぞりがき れんしゅう中 (${avg}%)！うすい赤の おてほんに そって 書いてみよう！`;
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
  if (bankDrawerOpen || rewardsHubOpen) {
    const preferredTestId =
      typeof focusTarget === 'string' && focusTarget.startsWith('drawer:')
        ? focusTarget.slice(7)
        : null;
    focusLearningBankDrawer(preferredTestId);
    return;
  }

  if (!focusTarget) return;

  if (focusTarget === 'learning-bank-toggle') {
    const toggleBtn = rootEl.querySelector('[data-testid="learning-bank-toggle"]');
    if (toggleBtn) {
      toggleBtn.focus({ preventScroll: true });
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
  if (!bankDrawerOpen && !rewardsHubOpen) return;
  const drawerEl = getActiveDrawerElement();
  if (!drawerEl) return;
  if (e.target instanceof Node && !drawerEl.contains(e.target)) {
    focusLearningBankDrawer();
  }
}

function handleGlobalKeydown(e) {
  if (feedbackOverlay?.isOpen()) return;
  if (e.isComposing || e.keyCode === 229) return;

  if (e.key === 'Tab' && (bankDrawerOpen || rewardsHubOpen)) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    trapLearningBankTabKey(e);
    return;
  }

  if (e.repeat) return;

  if (e.key === 'Escape') {
    if (rewardsHubOpen) {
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
  if (bankDrawerOpen || rewardsHubOpen) return;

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
      '#feedback-root, [data-testid="rewards-hub-drawer"], input, textarea, select, [contenteditable="true"]'
    )
  ) {
    return;
  }
  e.preventDefault();
}

function handleVisibilityChange() {
  if (document.visibilityState === 'hidden') {
    autoAdvanceController.pause('overlay');
  }
}

function handlePageHide() {
  autoAdvanceController.pause('overlay');
}

function handlePageShow(e) {
  if (e?.persisted) {
    autoAdvanceController.pause('overlay');
    syncAutoAdvanceUiInPlace();
  }
}

window.addEventListener('keydown', handleGlobalKeydown);
document.addEventListener('focusin', handleGlobalFocusIn);
document.addEventListener('selectstart', handleGlobalSelectStart);
document.addEventListener('visibilitychange', handleVisibilityChange);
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

  const nextCardKey = buildCardSessionKey(payload);
  const isWritingCard =
    Boolean(payload.card) && !payload.sessionProgress?.finished && payload.preferences.mode === 'writing';
  let preserveWritingStrokes = false;
  if (!isWritingCard) {
    resetWritingCardState();
  } else if (clearDrafts || !nextCardKey || padSessionKey !== nextCardKey) {
    padSessionKey = nextCardKey;
    cachedBoxStrokes = [];
    teacherOverlayHidden = false;
  } else {
    preserveWritingStrokes = true;
    if (
      !prevPayload?.card?.writingExercise?.showStrokeOrderDemo &&
      payload.card.writingExercise?.showStrokeOrderDemo
    ) {
      teacherOverlayHidden = false;
    }
  }

  const isReadingCard =
    Boolean(payload.card) && !payload.sessionProgress?.finished && payload.preferences.mode === 'reading';
  if (!isReadingCard) {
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
  document.body.dataset.mode = activeMode;
  document.body.dataset.companion = EMBED_MODE ? 'none' : payload.companion?.mode || 'none';
  if (activeMode === 'writing') {
    try {
      window.getSelection?.()?.removeAllRanges?.();
    } catch {
      // ignore
    }
  }

  const mainStageHtml =
    !payload.card || payload.sessionProgress?.finished
      ? renderSessionComplete(payload)
      : payload.preferences.mode === 'writing'
        ? renderWritingStage(payload, designSlug, autoAdvanceSnapshot)
        : renderReadingStage(payload, autoAdvanceSnapshot);

  rootEl.innerHTML = `
    ${renderInlineErrorBanner()}
    ${renderTopbar(payload, designSlug)}
    ${renderCurriculumBar(payload)}
    ${renderLearningBankDrawer(payload)}
    ${renderRewardsHubDrawer(payload, {
      open: rewardsHubOpen,
      activeTab: rewardsHubTab,
      parentUnlocked,
      parentGate,
      parentGateError,
      rewardStatusMessage,
      rewardErrorMessage,
      calendarYear,
      calendarMonth,
    })}
    ${renderGardenRibbon(payload)}
    ${renderSessionStrip(payload)}
    ${renderSessionOrderBar(payload)}
    ${mainStageHtml}
    ${
      EMBED_MODE || !BUILDER_MODE
        ? ''
        : `<footer class="footer-attribution">
             MEXT 2020 Gakunenbetsu Kanji Haitōhyō (1,026 Kyōiku Kanji, Grades 1–6) · ${escapeHtml(payload.datasetMeta.strokeAttribution)}
           </footer>`
    }
  `;

  syncLearningBankModalState();
  syncFeedbackTriggerBadge();
  applyCoinEarnAnimation(rootEl, coinEarnSnapshot);
  applyHanamaruAnimation(rootEl, hanamaruSnapshot);
  mountWritingWidgets(payload, { preserveStrokes: preserveWritingStrokes });
  wireEvents(payload);
  applyPostRenderFocus(payload, focusTarget);
}

// Expose safe hook for automated E2E inspection
window.__KANJI_APP__ = {
  getState: () => currentPayload,
  getAutoAdvance: () => autoAdvanceController.getSnapshot(),
  getCoinEarnAnimation: () => coinEarnAnimator.getSnapshot(),
  getHanamaruAnimation: () => hanamaruAnimator.getSnapshot(),
  getPads: () => activePads,
  getAnimators: () => activeAnimators,
  getAudioPlayer: () => audioPlayer,
  getFeedbackOverlay: () => feedbackOverlay,
  isIsolated: () => ISOLATED_MODE,
  isBuilderMode: () => BUILDER_MODE,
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
    render(buildSduiPayload(stateStore.getState()));
    if (!ISOLATED_MODE) {
      stateStore.subscribeCrossTab((nextState, meta) => {
        const nextPayload = buildSduiPayload(nextState);
        const clearDrafts =
          Boolean(meta?.reset) || shouldClearLocalCardDrafts(currentPayload, nextPayload);
        if (clearDrafts) {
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
    rootEl.innerHTML = `<div class="card" role="alert"><h2>Could not load app</h2><p>${escapeHtml(err.message)}</p></div>`;
  });
