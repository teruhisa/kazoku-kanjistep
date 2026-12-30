import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialAppState, giveUpCurrentItem } from '../../src/domain/sessionEngine.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import {
  createParentGateChallenge,
  renderRewardsHubDrawer,
} from '../../public/js/rewardsHubDrawer.js';

test('FB-009: renderRewardsHubDrawer returns empty string when closed', () => {
  const payload = buildSduiPayload(createInitialAppState({ grade: 1, mode: 'reading' }));
  assert.equal(renderRewardsHubDrawer(payload, { open: false, activeTab: 'grade' }), '');
  assert.equal(renderRewardsHubDrawer(null, { open: true, activeTab: 'grade' }), '');
});

test('FB-009: Parent Hub renders 3 tabs including Grade tab with active aria-pressed state', () => {
  const payload = buildSduiPayload(createInitialAppState({ grade: 2, mode: 'reading' }));
  const html = renderRewardsHubDrawer(payload, {
    open: true,
    activeTab: 'grade',
    parentUnlocked: false,
  });

  assert.match(html, /data-testid="hub-tab-rewards"[^>]*aria-pressed="false"/);
  assert.match(html, /data-testid="hub-tab-calendar"[^>]*aria-pressed="false"/);
  assert.match(html, /data-testid="hub-tab-grade"[^>]*aria-pressed="true"/);
  assert.match(html, /小2/);
  assert.match(html, /data-testid="parent-current-grade-summary"/);
  assert.match(html, /MEXT: <strong>160<\/strong> kanji/);
});

test('FB-009: Grade tab hides all G1-G6 selector buttons until Parent Gate is unlocked', () => {
  const payload = buildSduiPayload(createInitialAppState({ grade: 1, mode: 'reading' }));
  const gate = createParentGateChallenge(42);
  const lockedHtml = renderRewardsHubDrawer(payload, {
    open: true,
    activeTab: 'grade',
    parentUnlocked: false,
    parentGate: gate,
    parentGateError: '<bad> error',
  });

  assert.match(lockedHtml, /data-testid="parent-gate-panel"/);
  assert.match(lockedHtml, /data-testid="parent-grade-locked-note"/);
  assert.match(lockedHtml, /&lt;bad&gt; error/);
  assert.equal(lockedHtml.includes('data-testid="parent-grade-selector"'), false);
  for (let g = 1; g <= 6; g += 1) {
    assert.equal(
      lockedHtml.includes(`data-testid="grade-tab-${g}"`),
      false,
      `Locked Grade tab must not expose grade-tab-${g}`
    );
  }
});

test('FB-009: Unlocked Grade tab renders all MEXT G1-G6 grade buttons with active state and bank dots', () => {
  let state = createInitialAppState({ grade: 1, mode: 'reading' });
  state = giveUpCurrentItem(state); // seeds 1 active Learning Bank entry in Grade 1
  const payload = buildSduiPayload(state);

  const unlockedHtml = renderRewardsHubDrawer(payload, {
    open: true,
    activeTab: 'grade',
    parentUnlocked: true,
    rewardStatusMessage: 'Switched to 小1 <safe>',
  });

  assert.match(unlockedHtml, /data-testid="parent-gate-unlocked"/);
  assert.match(unlockedHtml, /data-testid="parent-grade-selector"/);
  assert.match(unlockedHtml, /role="group"\s+aria-label="Elementary Grades 1 to 6"/);
  assert.match(unlockedHtml, /Switched to 小1 &lt;safe&gt;/);
  assert.equal(unlockedHtml.includes('data-testid="parent-grade-locked-note"'), false);

  const expectedCounts = [80, 160, 200, 202, 193, 191];
  for (let g = 1; g <= 6; g += 1) {
    assert.match(unlockedHtml, new RegExp(`data-testid="grade-tab-${g}"`));
    assert.match(unlockedHtml, new RegExp(`G${g} \\(${expectedCounts[g - 1]}\\)`));
    const expectedPressed = g === 1 ? 'true' : 'false';
    assert.match(
      unlockedHtml,
      new RegExp(`aria-pressed="${expectedPressed}"\\s+data-action="select-grade"\\s+data-grade="${g}"`)
    );
  }

  assert.match(unlockedHtml, /<span class="grade-bank-dot">1<\/span>/);
});

test('FB-009: Locked Grade tab contains zero data-action="select-grade" buttons', () => {
  const payload = buildSduiPayload(createInitialAppState({ grade: 3, mode: 'reading' }));
  const lockedHtml = renderRewardsHubDrawer(payload, {
    open: true,
    activeTab: 'grade',
    parentUnlocked: false,
  });

  assert.equal(lockedHtml.includes('data-action="select-grade"'), false);
  assert.match(lockedHtml, /小3/);
});

test('FB-009: Invalid activeTab falls back to rewards and calendar tab sets aria-pressed cleanly', () => {
  const payload = buildSduiPayload(createInitialAppState({ grade: 1, mode: 'reading' }));
  const fallbackHtml = renderRewardsHubDrawer(payload, {
    open: true,
    activeTab: 'nonexistent-tab',
    parentUnlocked: false,
  });
  assert.match(fallbackHtml, /data-testid="hub-tab-rewards"[^>]*aria-pressed="true"/);
  assert.match(fallbackHtml, /data-testid="rewards-wallet-hero"/);

  const calendarHtml = renderRewardsHubDrawer(payload, {
    open: true,
    activeTab: 'calendar',
    parentUnlocked: false,
  });
  assert.match(calendarHtml, /data-testid="hub-tab-calendar"[^>]*aria-pressed="true"/);
  assert.match(calendarHtml, /data-testid="hub-tab-rewards"[^>]*aria-pressed="false"/);
  assert.match(calendarHtml, /data-testid="hub-tab-grade"[^>]*aria-pressed="false"/);
  assert.match(calendarHtml, /data-testid="streak-calendar-grid"/);
});

test('FB-009: Grade tab escapes rewardErrorMessage and tolerates empty/missing grades array', () => {
  const payload = buildSduiPayload(createInitialAppState({ grade: 4, mode: 'reading' }));
  const errorHtml = renderRewardsHubDrawer(
    { ...payload, grades: undefined, activeGradeMeta: undefined },
    {
      open: true,
      activeTab: 'grade',
      parentUnlocked: true,
      rewardErrorMessage: '<script>alert(1)</script> failed',
    }
  );

  assert.match(errorHtml, /data-testid="reward-error-banner"/);
  assert.match(errorHtml, /&lt;script&gt;alert\(1\)&lt;\/script&gt; failed/);
  assert.match(errorHtml, /小4/);
  assert.match(errorHtml, /Grade 4/);
  assert.equal(errorHtml.includes('data-testid="grade-tab-1"'), false);
});

test('FB-009: Rewards tab continues to enforce the shared Parent Gate when locked', () => {
  const payload = buildSduiPayload(createInitialAppState({ grade: 1, mode: 'reading' }));
  const lockedHtml = renderRewardsHubDrawer(payload, {
    open: true,
    activeTab: 'rewards',
    parentUnlocked: false,
  });

  assert.match(lockedHtml, /data-testid="parent-gate-panel"/);
  assert.match(lockedHtml, /data-testid="redeem-reward-btn-tv-15"[^>]*disabled/);
  assert.equal(lockedHtml.includes('data-testid="add-parent-reward-form"'), false);
});
