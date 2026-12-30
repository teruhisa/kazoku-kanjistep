import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceToNextItem,
  createInitialAppState,
  giveUpCurrentItem,
  submitReadingAnswer,
} from '../../src/domain/sessionEngine.js';
import { awardCoins } from '../../src/domain/rewardEngine.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import {
  buildTalkToParentsCardContent,
  renderStudentRewardsDrawer,
} from '../../public/js/studentRewardsView.js';

const FORBIDDEN_EN_RE =
  /\b(Parent Hub|Parent Mode|Parent Gate|Parent Approval|Parent Only|Unlock|Redeem|Available Coins|Select Grade|OK|Cancel|Close|Review|Reward)\b/i;

function finishWithOneFlaggedItem() {
  let state = createInitialAppState({ grade: 1, sessionOrder: 'reading_only' });
  state = giveUpCurrentItem(state);
  state = advanceToNextItem(state);
  while (!state.session.finished) {
    const exp = buildSduiPayload(state).card.readingExercise.expectedReading;
    state = submitReadingAnswer(state, exp);
    state = advanceToNextItem(state);
  }
  return state;
}

test('FB-012: renderStudentRewardsDrawer returns empty string when closed or missing payload', () => {
  const payload = buildSduiPayload(createInitialAppState({ grade: 1, mode: 'reading' }));
  assert.equal(renderStudentRewardsDrawer(payload, { open: false }), '');
  assert.equal(renderStudentRewardsDrawer(null, { open: true }), '');
});

test('FB-012: Student rewards drawer exposes catalog freely with NO parent gate or coin-consumption controls', () => {
  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  state = { ...state, rewards: awardCoins(state.rewards, { delta: 60, reason: 'test' }) };
  const payload = buildSduiPayload(state);
  const html = renderStudentRewardsDrawer(payload, { open: true });

  assert.match(html, /data-testid="student-rewards-drawer"/);
  assert.match(
    html,
    /data-testid="student-wallet-coin-balance"><span aria-hidden="true">🪙<\/span> 60</
  );
  assert.match(
    html,
    /data-testid="talk-to-parents-guidance"[\s\S]*?role="status"[\s\S]*?aria-live="polite"[\s\S]*?aria-atomic="true"/
  );
  assert.match(html, /おうちの ひとと おはなししよう/);
  assert.match(html, /上の「<span aria-hidden="true">🪙<\/span>コイン」ボタン（おとなかくにん）から おこなうよ/);
  assert.equal(html.includes('🔒 おとな'), false, 'Must direct parents to always-visible coin wallet button, not hidden mobile button');
  assert.match(html, /data-testid="student-reward-option-tv-15"/);
  assert.match(html, /data-testid="student-reward-option-tv-30"/);
  assert.match(html, /<span class="reward-cost-pill"><span aria-hidden="true">🪙<\/span> 50 コイン<\/span>/);
  assert.match(html, /えらべるよ/);
  assert.match(html, /あと 40 コイン/);

  // Strictly NO inline parent gate or coin redemption/editing actions in student view
  for (const forbidden of [
    'parent-gate-panel',
    'parent-gate-question',
    'parent-gate-input',
    'parent-gate-unlock-btn',
    'unlock-parent-gate',
    'redeem-reward-btn-',
    'data-action="redeem-reward"',
    'add-parent-reward-form',
    'remove-parent-reward',
    'reset-parent-rewards',
    'disabled',
  ]) {
    assert.equal(
      html.includes(forbidden),
      false,
      `Student rewards drawer must NOT contain "${forbidden}"`
    );
  }

  // Zero leaked English labels in visible text and aria attributes
  const textOnly = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.equal(FORBIDDEN_EN_RE.test(textOnly), false, `Found English copy: ${textOnly.match(FORBIDDEN_EN_RE)?.[0]}`);
});

test('FB-012: Selecting an affordable reward guides student to talk to parents and review work together', () => {
  const state = finishWithOneFlaggedItem();
  const payload = buildSduiPayload(state);
  assert.ok(payload.rewards.coins >= 50);

  const html = renderStudentRewardsDrawer(payload, {
    open: true,
    selectedRewardId: 'tv-15',
  });

  assert.match(html, /data-testid="student-reward-option-tv-15"[^>]*aria-pressed="true"/);
  assert.match(html, /data-testid="student-reward-option-tv-30"[^>]*aria-pressed="false"/);
  assert.match(html, /✓ えらび中/);
  assert.match(html, /テレビ 15ふん/);
  assert.match(html, /おうちの ひとに おはなしして/);
  assert.match(html, /上の「<span aria-hidden="true">🪙<\/span>コイン」ボタン（おとなかくにん）で コイン（50）を つかうよ/);
  assert.equal(html.includes('🔒 おとな'), false);
  assert.match(html, /data-testid="student-review-summary-note"/);
  assert.match(html, /きょうの きろく/);
  // Grade 1 furigana annotation applied to 全
  assert.match(html, /<ruby class="ui-ruby">全<rt>ぜん<\/rt><\/ruby>12もん/);
  assert.equal(html.includes('data-testid="student-rewards-review-cta"'), false);

  const content = buildTalkToParentsCardContent(payload, payload.rewards.catalog[0], payload.rewards.coins);
  assert.equal(content.className, 'talk-to-parents-card is-ready');
  assert.match(content.innerHtml, /コイン（50）を つかうよ/);

  const textOnly = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  assert.equal(FORBIDDEN_EN_RE.test(textOnly), false, `Found English copy: ${textOnly.match(FORBIDDEN_EN_RE)?.[0]}`);
});

test('FB-012: Selecting an unaffordable reward shows coins remaining and review CTA with grade-aware furigana', () => {
  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  state = giveUpCurrentItem(state);
  state = advanceToNextItem(state);
  while (!state.session.finished) {
    const exp = buildSduiPayload(state).card.readingExercise.expectedReading;
    state = submitReadingAnswer(state, exp);
    state = advanceToNextItem(state);
  }
  const lowCoinState = {
    ...state,
    rewards: { ...state.rewards, coins: 20 },
  };
  const payload = buildSduiPayload(lowCoinState);

  const html = renderStudentRewardsDrawer(payload, {
    open: true,
    selectedRewardId: 'tv-15',
  });

  assert.match(html, /あと 30 コイン/);
  assert.match(html, /data-testid="student-rewards-review-cta"/);
  assert.match(html, /data-action="start-previous-review"/);
  assert.match(html, /まえの れんしゅうで コインを ためる \(1もん\)/);

  // Also test fallback when previousReview is empty while Learning Bank has active items
  const bankOnlyPayload = {
    ...payload,
    previousReview: { available: false, count: 0, readingCount: 0, writingCount: 0, items: [] },
    learningBank: {
      ...payload.learningBank,
      allGrades: { ...payload.learningBank.allGrades, activeCount: 2, readingCount: 1, writingCount: 1 },
    },
  };
  const bankHtml = renderStudentRewardsDrawer(bankOnlyPayload, {
    open: true,
    selectedRewardId: 'tv-15',
  });
  assert.match(bankHtml, /data-action="start-reinforcement"/);
  assert.match(bankHtml, /data-mode="chained"/);
  assert.match(bankHtml, /れんしゅうリストで コインを ためる \(2もん\)/);

  // Single reading bank entry uses grade-aware furigana on 読み for Grade 1
  const readingOnlyBankPayload = {
    ...bankOnlyPayload,
    learningBank: {
      ...payload.learningBank,
      allGrades: { ...payload.learningBank.allGrades, activeCount: 1, readingCount: 1, writingCount: 0 },
    },
  };
  const readingBankHtml = renderStudentRewardsDrawer(readingOnlyBankPayload, {
    open: true,
    selectedRewardId: 'tv-15',
  });
  assert.match(readingBankHtml, /<ruby class="ui-ruby">読<rt>よ<\/rt><\/ruby>みの れんしゅうで コインを ためる \(1もん\)/);
});

test('FB-012: Student rewards drawer escapes custom titles and handles empty catalog or stale selection safely', () => {
  const payload = buildSduiPayload(createInitialAppState({ grade: 1, mode: 'reading' }));
  const customPayload = {
    ...payload,
    rewards: {
      ...payload.rewards,
      coins: 100,
      catalog: [
        {
          id: 'custom-xss',
          titleJa: '<img src=x onerror=alert(1)> おやつ',
          titleEn: 'Snack',
          icon: '🍨',
          cost: 30,
          isDefault: false,
        },
      ],
    },
  };

  const escapedHtml = renderStudentRewardsDrawer(customPayload, {
    open: true,
    selectedRewardId: 'custom-xss',
  });
  assert.equal(escapedHtml.includes('<img src=x'), false);
  assert.match(escapedHtml, /&lt;img src=x onerror=alert\(1\)&gt; おやつ/);

  const staleSelectionHtml = renderStudentRewardsDrawer(customPayload, {
    open: true,
    selectedRewardId: 'deleted-reward-id',
  });
  assert.match(staleSelectionHtml, /おうちの ひとと おはなししよう/);

  const emptyCatalogHtml = renderStudentRewardsDrawer(
    { ...payload, rewards: { ...payload.rewards, catalog: [] } },
    { open: true }
  );
  assert.match(emptyCatalogHtml, /まだ ごほうびが ないよ/);
});
