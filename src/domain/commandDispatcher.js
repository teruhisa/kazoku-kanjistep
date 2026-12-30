/**
 * Single-responsibility domain module: Pure Command Dispatcher.
 *
 * Applies declarative UI commands to learner state without side effects or I/O.
 * Shared identically by the browser client (`public/js/app.js`) and the thin
 * stateless HTTP API (`src/server/createAppServer.js`).
 */

import { clampElementaryGrade, isValidElementaryGrade } from './curriculum.js';
import { getActiveBankEntries } from './reinforcementEngine.js';
import {
  activateChoiceHint,
  activateHint,
  advanceToNextItem,
  createInitialAppState,
  giveUpCurrentItem,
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
  redeemParentReward,
  removeParentReward,
  resetParentRewardsCatalog,
} from './rewardEngine.js';

export function applyCommand(state, command, rawPayload = {}) {
  const payload =
    rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload) ? rawPayload : {};
  switch (command) {
    case 'select_grade': {
      if (!isValidElementaryGrade(payload.grade)) {
        const err = new Error('Grade must be an integer between 1 and 6 (middle school excluded for MVP).');
        err.statusCode = 400;
        throw err;
      }
      return startSession(state, {
        grade: Number(payload.grade),
        mode: state.mode,
        sessionOrder: state.sessionOrder,
        splitFlipped: state.splitFlipped,
        source: 'curriculum',
        preserveProgress: true,
      });
    }
    case 'set_mode': {
      const mode = payload.mode === 'writing' ? 'writing' : 'reading';
      const singleOrder = mode === 'writing' ? 'writing_only' : 'reading_only';
      const keepReinforcement =
        payload.source === 'reinforcement' ||
        (payload.source == null &&
          state.source === 'reinforcement' &&
          getActiveBankEntries(state.learningBank, { mode }).length > 0);
      return startSession(state, {
        grade: state.grade,
        mode,
        sessionOrder: singleOrder,
        splitFlipped: state.splitFlipped,
        source: keepReinforcement ? 'reinforcement' : 'curriculum',
        scope: payload.scope === 'grade' ? 'grade' : 'all',
        preserveProgress: !keepReinforcement,
      });
    }
    case 'set_session_order': {
      if (
        !isValidSessionOrder(payload.sessionOrder) &&
        !isLegacyChainedSessionOrder(payload.sessionOrder)
      ) {
        const err = new Error('sessionOrder must be one of: interleaved, reading_only, writing_only');
        err.statusCode = 400;
        throw err;
      }
      const keepPreviousReview =
        state.source === 'previous_review' &&
        Array.isArray(state.lastSessionFlagged?.steps) &&
        state.lastSessionFlagged.steps.length > 0;
      const nextOrder = keepPreviousReview
        ? DEFAULT_CHAINED_SESSION_ORDER
        : sanitizeSessionOrder(payload.sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);
      const nextSplitFlipped =
        payload.splitFlipped !== undefined ? Boolean(payload.splitFlipped) : state.splitFlipped;
      const nextMode = nextOrder === 'writing_only' ? 'writing' : 'reading';
      return startSession(state, {
        grade: state.grade,
        mode: nextMode,
        sessionOrder: nextOrder,
        splitFlipped: nextSplitFlipped,
        source: keepPreviousReview ? 'previous_review' : 'curriculum',
      });
    }
    case 'toggle_split_flip': {
      return startSession(state, {
        grade: state.grade,
        mode: 'reading',
        sessionOrder: DEFAULT_CHAINED_SESSION_ORDER,
        splitFlipped: !state.splitFlipped,
        source: 'curriculum',
      });
    }
    case 'start_session': {
      const hasKnownOrder =
        isValidSessionOrder(payload.sessionOrder) ||
        isLegacyChainedSessionOrder(payload.sessionOrder);
      const requestedOrder = hasKnownOrder
        ? sanitizeSessionOrder(payload.sessionOrder, DEFAULT_CHAINED_SESSION_ORDER)
        : payload.mode === 'writing'
          ? 'writing_only'
          : payload.mode === 'reading'
            ? 'reading_only'
            : sanitizeSessionOrder(state.sessionOrder, DEFAULT_CHAINED_SESSION_ORDER);
      return startSession(state, {
        grade: payload.grade != null ? clampElementaryGrade(payload.grade) : state.grade,
        mode:
          payload.mode === 'writing'
            ? 'writing'
            : payload.mode === 'reading'
              ? 'reading'
              : state.mode,
        sessionOrder: requestedOrder,
        splitFlipped:
          payload.splitFlipped !== undefined ? Boolean(payload.splitFlipped) : state.splitFlipped,
        source:
          payload.source === 'reinforcement'
            ? 'reinforcement'
            : payload.source === 'previous_review'
              ? 'previous_review'
              : 'curriculum',
        scope: payload.scope === 'grade' ? 'grade' : 'all',
        chainedReinforcement: Boolean(payload.chained),
        shuffle: Boolean(payload.shuffle),
        shuffleSeed: typeof payload.shuffleSeed === 'string' ? payload.shuffleSeed : '',
      });
    }
    case 'practice_bank_item': {
      const targetMode = payload.mode === 'writing' ? 'writing' : 'reading';
      const itemId = typeof payload.itemId === 'string' ? payload.itemId.trim() : '';
      return startSession(state, {
        grade: state.grade,
        mode: targetMode,
        sessionOrder: targetMode === 'writing' ? 'writing_only' : 'reading_only',
        splitFlipped: state.splitFlipped,
        source: 'reinforcement',
        scope: 'all',
        focusItemId: itemId,
      });
    }
    case 'start_reinforcement': {
      const chained = payload.mode === 'chained' || Boolean(payload.chained);
      const targetMode =
        payload.mode === 'writing'
          ? 'writing'
          : payload.mode === 'reading'
            ? 'reading'
            : state.mode;
      const targetOrder = chained
        ? DEFAULT_CHAINED_SESSION_ORDER
        : targetMode === 'writing'
          ? 'writing_only'
          : 'reading_only';
      return startSession(state, {
        grade: payload.grade != null ? clampElementaryGrade(payload.grade) : state.grade,
        mode: targetMode,
        sessionOrder: targetOrder,
        splitFlipped: state.splitFlipped,
        source: 'reinforcement',
        scope: payload.scope === 'grade' ? 'grade' : 'all',
        chainedReinforcement: chained,
      });
    }
    case 'start_previous_review': {
      if (!Array.isArray(state.lastSessionFlagged?.steps) || state.lastSessionFlagged.steps.length === 0) {
        return state;
      }
      const order =
        isValidSessionOrder(payload.sessionOrder) || isLegacyChainedSessionOrder(payload.sessionOrder)
          ? sanitizeSessionOrder(payload.sessionOrder, DEFAULT_CHAINED_SESSION_ORDER)
          : DEFAULT_CHAINED_SESSION_ORDER;
      return startSession(state, {
        grade: state.grade,
        mode: state.mode,
        sessionOrder: order,
        splitFlipped: state.splitFlipped,
        source: 'previous_review',
      });
    }
    case 'activate_hint':
      return activateHint(state);
    case 'activate_choice_hint':
      return activateChoiceHint(state);
    case 'submit_reading':
      return submitReadingAnswer(state, typeof payload.answer === 'string' ? payload.answer : '');
    case 'submit_writing':
      return submitWritingAttempt(state, {
        boxStrokes: Array.isArray(payload.boxStrokes) ? payload.boxStrokes : [],
        selfApproved: Boolean(payload.selfApproved),
      });
    case 'give_up':
      return giveUpCurrentItem(state);
    case 'skip_item':
      return skipCurrentItem(state);
    case 'next_item':
      return advanceToNextItem(state);
    case 'redeem_reward':
      return {
        ...state,
        rewards: redeemParentReward(state.rewards, { rewardId: payload.rewardId }),
      };
    case 'add_parent_reward':
      return {
        ...state,
        rewards: addParentReward(state.rewards, {
          titleJa: payload.titleJa,
          titleEn: payload.titleEn,
          icon: payload.icon,
          cost: payload.cost,
        }),
      };
    case 'remove_parent_reward':
      return {
        ...state,
        rewards: removeParentReward(state.rewards, { rewardId: payload.rewardId }),
      };
    case 'reset_parent_rewards':
      return {
        ...state,
        rewards: resetParentRewardsCatalog(state.rewards),
      };
    case 'set_design_candidate': {
      const candidate = getCandidateBySlug(payload.designCandidate);
      return { ...state, designCandidate: candidate.slug };
    }
    case 'set_hand_preference':
      return { ...state, handPreference: payload.handPreference === 'left' ? 'left' : 'right' };
    case 'set_pencil_only':
      return { ...state, pencilOnly: Boolean(payload.pencilOnly) };
    case 'set_companion_mode': {
      if (!isValidCompanionMode(payload.companionMode)) {
        const err = new Error('companionMode must be one of: none, cat, corgi');
        err.statusCode = 400;
        throw err;
      }
      return { ...state, companionMode: payload.companionMode };
    }
    case 'reset_progress':
      return createInitialAppState({
        grade: state.grade,
        sessionOrder: state.sessionOrder,
        splitFlipped: state.splitFlipped,
        designCandidate: state.designCandidate,
        handPreference: state.handPreference,
        pencilOnly: state.pencilOnly,
        companionMode: state.companionMode,
      });
    default: {
      const err = new Error(`Unknown command: ${command}`);
      err.statusCode = 400;
      throw err;
    }
  }
}
