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
        source: 'curriculum',
      });
    }
    case 'set_mode': {
      const mode = payload.mode === 'writing' ? 'writing' : 'reading';
      const keepReinforcement =
        payload.source === 'reinforcement' ||
        (payload.source == null &&
          state.source === 'reinforcement' &&
          getActiveBankEntries(state.learningBank, { mode }).length > 0);
      return startSession(state, {
        grade: state.grade,
        mode,
        source: keepReinforcement ? 'reinforcement' : 'curriculum',
        scope: payload.scope === 'grade' ? 'grade' : 'all',
      });
    }
    case 'start_session': {
      return startSession(state, {
        grade: payload.grade != null ? clampElementaryGrade(payload.grade) : state.grade,
        mode: payload.mode === 'writing' ? 'writing' : payload.mode === 'reading' ? 'reading' : state.mode,
        source: payload.source === 'reinforcement' ? 'reinforcement' : 'curriculum',
        scope: payload.scope === 'grade' ? 'grade' : 'all',
      });
    }
    case 'start_reinforcement': {
      return startSession(state, {
        grade: payload.grade != null ? clampElementaryGrade(payload.grade) : state.grade,
        mode: payload.mode === 'writing' ? 'writing' : payload.mode === 'reading' ? 'reading' : state.mode,
        source: 'reinforcement',
        scope: payload.scope === 'grade' ? 'grade' : 'all',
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
        mode: state.mode,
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
