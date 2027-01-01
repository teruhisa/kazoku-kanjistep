/**
 * Single-responsibility domain module: Pure Command Dispatcher.
 *
 * Applies declarative UI commands to learner state without side effects or I/O.
 * Shared identically by the browser client (`public/js/app.js`) and the thin
 * stateless HTTP API (`src/server/createAppServer.js`).
 */

import { clampElementaryGrade, isValidElementaryGrade } from './curriculum.js';
import {
  getEffectiveFuriganaGradeForTrack,
  isValidLearningTrack,
  isValidTrackLevel,
  sanitizeTrackLevel,
} from './learningTracks.js';
import { getActiveBankEntries } from './reinforcementEngine.js';
import {
  activateChoiceHint,
  activateHint,
  advanceToNextItem,
  createInitialAppState,
  giveUpCurrentItem,
  hasActiveInProgressSession,
  skipCurrentItem,
  startSession,
  submitReadingAnswer,
  submitWritingAttempt,
} from './sessionEngine.js';
import { getCandidateBySlug } from '../data/designCandidates.js';
import { isValidCompanionMode } from './companionPresenter.js';
import {
  DEFAULT_CHAINED_SESSION_ORDER,
  isLegacyChainedSessionOrder,
  isValidSessionOrder,
  sanitizeSessionOrder,
} from './sessionPlanner.js';
import {
  addParentReward,
  isWardrobeTicketReward,
  redeemParentReward,
  redeemStandaloneWardrobeTicket,
  removeParentReward,
  resetParentRewardsCatalog,
} from './rewardEngine.js';
import {
  equipWardrobeCostume,
  grantWardrobeTicket,
  unlockWardrobeCostume,
} from './mascotWardrobe.js';
import {
  assertDailySessionAllowed,
  ensureDailyProgressForDate,
  isDailyLimitReached,
} from './dailySessionTracker.js';
import { toLocalDateKey } from './streakCalendar.js';

export function applyCommand(state, command, rawPayload = {}, options = {}) {
  const payload =
    rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload) ? rawPayload : {};
  const nowIso =
    typeof options?.nowIso === 'string' && options.nowIso ? options.nowIso : new Date().toISOString();
  const todayDateKey =
    typeof options?.todayDateKey === 'string' && options.todayDateKey
      ? options.todayDateKey
      : toLocalDateKey(nowIso);
  const dailyProgress = ensureDailyProgressForDate(state.dailyProgress, todayDateKey);
  const normalizedState =
    dailyProgress === state.dailyProgress ? state : { ...state, dailyProgress };

  switch (command) {
    case 'go_home':
      return {
        ...normalizedState,
        activeView: 'home',
      };
    case 'open_wardrobe':
      return {
        ...normalizedState,
        activeView: 'wardrobe',
      };
    case 'unlock_costume': {
      const targetCompanion =
        payload.companionMode === 'cat' || payload.companionMode === 'corgi'
          ? payload.companionMode
          : normalizedState.companionMode;
      return {
        ...normalizedState,
        wardrobe: unlockWardrobeCostume(normalizedState.wardrobe, {
          costumeId: payload.costumeId,
          companionMode: targetCompanion,
        }),
      };
    }
    case 'equip_costume': {
      const targetCompanion =
        payload.companionMode === 'cat' || payload.companionMode === 'corgi'
          ? payload.companionMode
          : normalizedState.companionMode;
      return {
        ...normalizedState,
        wardrobe: equipWardrobeCostume(normalizedState.wardrobe, {
          costumeId: payload.costumeId,
          companionMode: targetCompanion,
        }),
      };
    }
    case 'resume_session': {
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      if (normalizedState.session && !normalizedState.session.finished) {
        return {
          ...normalizedState,
          activeView: 'study',
        };
      }
      return startSession(normalizedState, {
        grade: normalizedState.grade,
        mode: 'reading',
        sessionOrder: DEFAULT_CHAINED_SESSION_ORDER,
        splitFlipped: normalizedState.splitFlipped,
        source: 'curriculum',
        refreshForSameDay: true,
        activeView: 'study',
        nowIso,
        todayDateKey,
      });
    }
    case 'start_next_session': {
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      const hasKnownOrder =
        isValidSessionOrder(payload.sessionOrder) ||
        isLegacyChainedSessionOrder(payload.sessionOrder);
      const requestedOrder = hasKnownOrder
        ? sanitizeSessionOrder(payload.sessionOrder, DEFAULT_CHAINED_SESSION_ORDER)
        : DEFAULT_CHAINED_SESSION_ORDER;
      const requestedMode = requestedOrder === 'writing_only' ? 'writing' : 'reading';
      const activeCurriculum =
        normalizedState.session &&
        !normalizedState.session.finished &&
        normalizedState.session.source === 'curriculum' &&
        (hasActiveInProgressSession(normalizedState) || normalizedState.activeView === 'study')
          ? normalizedState.session
          : null;
      return startSession(normalizedState, {
        grade: payload.grade != null ? clampElementaryGrade(payload.grade) : normalizedState.grade,
        mode: requestedMode,
        sessionOrder: requestedOrder,
        splitFlipped: normalizedState.splitFlipped,
        source: 'curriculum',
        refreshForSameDay: true,
        excludeSignatures: activeCurriculum?.sessionSignature ? [activeCurriculum.sessionSignature] : [],
        excludeSequenceSignatures: activeCurriculum?.sequenceSignature
          ? [activeCurriculum.sequenceSignature]
          : [],
        preserveProgress: false,
        activeView: 'study',
        shuffle: Boolean(payload.shuffle),
        shuffleSeed: typeof payload.shuffleSeed === 'string' ? payload.shuffleSeed : '',
        nowIso,
        todayDateKey,
      });
    }
    case 'select_grade': {
      if (!isValidElementaryGrade(payload.grade)) {
        const err = new Error('Grade must be an integer between 1 and 6 (middle school excluded for MVP).');
        err.statusCode = 400;
        throw err;
      }
      const nextGrade = Number(payload.grade);
      if (isDailyLimitReached(dailyProgress, todayDateKey)) {
        return {
          ...normalizedState,
          grade: nextGrade,
          learningTrack: 'mext-elem',
          trackLevel: String(nextGrade),
        };
      }
      return startSession(normalizedState, {
        grade: nextGrade,
        learningTrack: 'mext-elem',
        trackLevel: String(nextGrade),
        mode: normalizedState.mode,
        sessionOrder: normalizedState.sessionOrder,
        splitFlipped: normalizedState.splitFlipped,
        source: 'curriculum',
        preserveProgress: true,
        activeView: normalizedState.activeView === 'home' ? 'home' : 'study',
        nowIso,
        todayDateKey,
      });
    }
    case 'select_learning_track': {
      if (!isValidLearningTrack(payload.trackId)) {
        const err = new Error('trackId must be one of: mext-elem, jlpt, mext-sec');
        err.statusCode = 400;
        throw err;
      }
      const nextTrack = payload.trackId;
      if (payload.level != null && !isValidTrackLevel(nextTrack, payload.level)) {
        const err = new Error(`Invalid level for learning track "${nextTrack}".`);
        err.statusCode = 400;
        throw err;
      }
      const nextLevel = sanitizeTrackLevel(nextTrack, payload.level, normalizedState.grade);
      const nextGrade =
        nextTrack === 'mext-elem'
          ? Number(nextLevel)
          : getEffectiveFuriganaGradeForTrack(nextTrack, nextLevel);
      if (isDailyLimitReached(dailyProgress, todayDateKey)) {
        return {
          ...normalizedState,
          grade: nextGrade,
          learningTrack: nextTrack,
          trackLevel: nextLevel,
        };
      }
      return startSession(normalizedState, {
        grade: nextGrade,
        learningTrack: nextTrack,
        trackLevel: nextLevel,
        mode: normalizedState.mode,
        sessionOrder: normalizedState.sessionOrder,
        splitFlipped: normalizedState.splitFlipped,
        source: 'curriculum',
        preserveProgress: true,
        activeView: normalizedState.activeView === 'home' ? 'home' : 'study',
        nowIso,
        todayDateKey,
      });
    }
    case 'set_english_card_hint': {
      return {
        ...normalizedState,
        showEnglishHintOnCard: Boolean(payload.enabled),
      };
    }
    case 'set_mode': {
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      const mode = payload.mode === 'writing' ? 'writing' : 'reading';
      const singleOrder = mode === 'writing' ? 'writing_only' : 'reading_only';
      const keepReinforcement =
        payload.source === 'reinforcement' ||
        (payload.source == null &&
          normalizedState.source === 'reinforcement' &&
          getActiveBankEntries(normalizedState.learningBank, { mode }).length > 0);
      return startSession(normalizedState, {
        grade: normalizedState.grade,
        mode,
        sessionOrder: singleOrder,
        splitFlipped: normalizedState.splitFlipped,
        source: keepReinforcement ? 'reinforcement' : 'curriculum',
        scope: payload.scope === 'grade' ? 'grade' : 'all',
        preserveProgress: !keepReinforcement,
        activeView: 'study',
        nowIso,
        todayDateKey,
      });
    }
    case 'set_session_order': {
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      if (
        !isValidSessionOrder(payload.sessionOrder) &&
        !isLegacyChainedSessionOrder(payload.sessionOrder)
      ) {
        const err = new Error('sessionOrder must be one of: interleaved, reading_only, writing_only');
        err.statusCode = 400;
        throw err;
      }
      const keepPreviousReview =
        normalizedState.source === 'previous_review' &&
        Array.isArray(normalizedState.lastSessionFlagged?.steps) &&
        normalizedState.lastSessionFlagged.steps.length > 0;
      const nextOrder = keepPreviousReview
        ? DEFAULT_CHAINED_SESSION_ORDER
        : sanitizeSessionOrder(payload.sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);
      const nextSplitFlipped =
        payload.splitFlipped !== undefined
          ? Boolean(payload.splitFlipped)
          : normalizedState.splitFlipped;
      const nextMode = nextOrder === 'writing_only' ? 'writing' : 'reading';
      return startSession(normalizedState, {
        grade: normalizedState.grade,
        mode: nextMode,
        sessionOrder: nextOrder,
        splitFlipped: nextSplitFlipped,
        source: keepPreviousReview ? 'previous_review' : 'curriculum',
        activeView: 'study',
        nowIso,
        todayDateKey,
      });
    }
    case 'toggle_split_flip': {
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      const nextSplitFlipped = !normalizedState.splitFlipped;
      const activeCurriculum =
        normalizedState.session &&
        !normalizedState.session.finished &&
        normalizedState.session.source === 'curriculum' &&
        (hasActiveInProgressSession(normalizedState) || normalizedState.activeView === 'study')
          ? normalizedState.session
          : null;
      return startSession(normalizedState, {
        grade: normalizedState.grade,
        mode: 'reading',
        sessionOrder: DEFAULT_CHAINED_SESSION_ORDER,
        splitFlipped: nextSplitFlipped,
        preferredSplitFlipped: nextSplitFlipped,
        excludeSignatures: activeCurriculum?.sessionSignature ? [activeCurriculum.sessionSignature] : [],
        excludeSequenceSignatures: activeCurriculum?.sequenceSignature
          ? [activeCurriculum.sequenceSignature]
          : [],
        source: 'curriculum',
        refreshForSameDay: true,
        activeView: 'study',
        nowIso,
        todayDateKey,
      });
    }
    case 'start_session': {
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      const hasKnownOrder =
        isValidSessionOrder(payload.sessionOrder) ||
        isLegacyChainedSessionOrder(payload.sessionOrder);
      const requestedOrder = hasKnownOrder
        ? sanitizeSessionOrder(payload.sessionOrder, DEFAULT_CHAINED_SESSION_ORDER)
        : payload.mode === 'writing'
          ? 'writing_only'
          : payload.mode === 'reading'
            ? 'reading_only'
            : sanitizeSessionOrder(normalizedState.sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);
      const targetSource =
        payload.source === 'reinforcement'
          ? 'reinforcement'
          : payload.source === 'previous_review'
            ? 'previous_review'
            : 'curriculum';
      return startSession(normalizedState, {
        grade: payload.grade != null ? clampElementaryGrade(payload.grade) : normalizedState.grade,
        mode:
          payload.mode === 'writing'
            ? 'writing'
            : payload.mode === 'reading'
              ? 'reading'
              : normalizedState.mode,
        sessionOrder: requestedOrder,
        splitFlipped:
          payload.splitFlipped !== undefined
            ? Boolean(payload.splitFlipped)
            : normalizedState.splitFlipped,
        source: targetSource,
        scope: payload.scope === 'grade' ? 'grade' : 'all',
        chainedReinforcement: Boolean(payload.chained),
        refreshForSameDay: targetSource === 'curriculum' && !payload.preserveProgress,
        preserveProgress: Boolean(payload.preserveProgress),
        activeView: 'study',
        shuffle: Boolean(payload.shuffle),
        shuffleSeed: typeof payload.shuffleSeed === 'string' ? payload.shuffleSeed : '',
        nowIso,
        todayDateKey,
      });
    }
    case 'practice_bank_item': {
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      const targetMode = payload.mode === 'writing' ? 'writing' : 'reading';
      const itemId = typeof payload.itemId === 'string' ? payload.itemId.trim() : '';
      return startSession(normalizedState, {
        grade: normalizedState.grade,
        mode: targetMode,
        sessionOrder: targetMode === 'writing' ? 'writing_only' : 'reading_only',
        splitFlipped: normalizedState.splitFlipped,
        source: 'reinforcement',
        scope: 'all',
        focusItemId: itemId,
        activeView: 'study',
        nowIso,
        todayDateKey,
      });
    }
    case 'start_reinforcement': {
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      const chained = payload.mode === 'chained' || Boolean(payload.chained);
      const targetMode =
        payload.mode === 'writing'
          ? 'writing'
          : payload.mode === 'reading'
            ? 'reading'
            : normalizedState.mode;
      const targetOrder = chained
        ? DEFAULT_CHAINED_SESSION_ORDER
        : targetMode === 'writing'
          ? 'writing_only'
          : 'reading_only';
      return startSession(normalizedState, {
        grade: payload.grade != null ? clampElementaryGrade(payload.grade) : normalizedState.grade,
        mode: targetMode,
        sessionOrder: targetOrder,
        splitFlipped: normalizedState.splitFlipped,
        source: 'reinforcement',
        scope: payload.scope === 'grade' ? 'grade' : 'all',
        chainedReinforcement: chained,
        activeView: 'study',
        nowIso,
        todayDateKey,
      });
    }
    case 'start_previous_review': {
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      if (
        !Array.isArray(normalizedState.lastSessionFlagged?.steps) ||
        normalizedState.lastSessionFlagged.steps.length === 0
      ) {
        return normalizedState;
      }
      const order =
        isValidSessionOrder(payload.sessionOrder) || isLegacyChainedSessionOrder(payload.sessionOrder)
          ? sanitizeSessionOrder(payload.sessionOrder, DEFAULT_CHAINED_SESSION_ORDER)
          : DEFAULT_CHAINED_SESSION_ORDER;
      return startSession(normalizedState, {
        grade: normalizedState.grade,
        mode: normalizedState.mode,
        sessionOrder: order,
        splitFlipped: normalizedState.splitFlipped,
        source: 'previous_review',
        activeView: 'study',
        nowIso,
        todayDateKey,
      });
    }
    case 'activate_hint':
      return activateHint(normalizedState, nowIso);
    case 'activate_choice_hint':
      return activateChoiceHint(normalizedState, nowIso);
    case 'submit_reading':
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      return submitReadingAnswer(
        normalizedState,
        typeof payload.answer === 'string' ? payload.answer : '',
        nowIso,
        todayDateKey
      );
    case 'submit_writing':
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      return submitWritingAttempt(
        normalizedState,
        {
          boxStrokes: Array.isArray(payload.boxStrokes) ? payload.boxStrokes : [],
          selfApproved: Boolean(payload.selfApproved),
        },
        nowIso,
        todayDateKey
      );
    case 'give_up':
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      return giveUpCurrentItem(normalizedState, nowIso, todayDateKey);
    case 'skip_item':
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      return skipCurrentItem(normalizedState, nowIso, todayDateKey);
    case 'next_item':
      assertDailySessionAllowed(dailyProgress, { todayDateKey });
      return advanceToNextItem(normalizedState, nowIso, todayDateKey);
    case 'redeem_reward': {
      const nextRewards = redeemParentReward(normalizedState.rewards, {
        rewardId: payload.rewardId,
        nowIso,
      });
      const redeemedEntry = nextRewards.redemptions?.[0] || null;
      const grantsTicket = Boolean(redeemedEntry && isWardrobeTicketReward(redeemedEntry));
      return {
        ...normalizedState,
        rewards: nextRewards,
        wardrobe: grantsTicket
          ? grantWardrobeTicket(normalizedState.wardrobe, 1)
          : normalizedState.wardrobe,
      };
    }
    case 'redeem_wardrobe_ticket': {
      const nextRewards = redeemStandaloneWardrobeTicket(normalizedState.rewards, {
        cost: payload.cost,
        nowIso,
      });
      return {
        ...normalizedState,
        rewards: nextRewards,
        wardrobe: grantWardrobeTicket(normalizedState.wardrobe, 1),
      };
    }
    case 'add_parent_reward':
      return {
        ...normalizedState,
        rewards: addParentReward(normalizedState.rewards, {
          titleJa: payload.titleJa,
          titleEn: payload.titleEn,
          icon: payload.icon,
          cost: payload.cost,
        }),
      };
    case 'remove_parent_reward':
      return {
        ...normalizedState,
        rewards: removeParentReward(normalizedState.rewards, { rewardId: payload.rewardId }),
      };
    case 'reset_parent_rewards':
      return {
        ...normalizedState,
        rewards: resetParentRewardsCatalog(normalizedState.rewards),
      };
    case 'set_design_candidate': {
      const candidate = getCandidateBySlug(payload.designCandidate);
      return { ...normalizedState, designCandidate: candidate.slug };
    }
    case 'set_hand_preference':
      return { ...normalizedState, handPreference: payload.handPreference === 'left' ? 'left' : 'right' };
    case 'set_pencil_only':
      return { ...normalizedState, pencilOnly: Boolean(payload.pencilOnly) };
    case 'set_include_lower_grades': {
      const nextInclude = Boolean(payload.includeLowerGrades);
      const updated = { ...normalizedState, includeLowerGrades: nextInclude };
      if (
        normalizedState.session?.source === 'curriculum' &&
        !normalizedState.session?.finished &&
        !isDailyLimitReached(dailyProgress, todayDateKey)
      ) {
        return startSession(updated, {
          source: 'curriculum',
          grade: updated.grade,
          sessionOrder: updated.sessionOrder,
          splitFlipped: updated.splitFlipped,
          activeView: updated.activeView,
          todayDateKey,
          nowIso,
        });
      }
      return updated;
    }
    case 'set_companion_mode': {
      if (!isValidCompanionMode(payload.companionMode)) {
        const err = new Error('companionMode must be one of: none, cat, corgi');
        err.statusCode = 400;
        throw err;
      }
      return { ...normalizedState, companionMode: payload.companionMode };
    }
    case 'reset_progress':
      return createInitialAppState({
        grade: normalizedState.grade,
        learningTrack: normalizedState.learningTrack,
        trackLevel: normalizedState.trackLevel,
        showEnglishHintOnCard: normalizedState.showEnglishHintOnCard,
        sessionOrder: normalizedState.sessionOrder,
        splitFlipped: false,
        designCandidate: normalizedState.designCandidate,
        handPreference: normalizedState.handPreference,
        pencilOnly: normalizedState.pencilOnly,
        includeLowerGrades: normalizedState.includeLowerGrades !== false,
        companionMode: normalizedState.companionMode,
        activeView: 'home',
        todayDateKey,
      });
    default: {
      const err = new Error(`Unknown command: ${command}`);
      err.statusCode = 400;
      throw err;
    }
  }
}
