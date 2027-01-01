import test from 'node:test';
import assert from 'node:assert/strict';

import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { enforceLearnerSyncAuthority } from '../../src/domain/syncAuthority.js';
import {
  DEFAULT_WARDROBE_TICKET_COST,
  WARDROBE_TICKET_REWARD_ID,
  sanitizeWardrobeState,
} from '../../src/domain/mascotWardrobe.js';
import { DEFAULT_PARENT_REWARDS } from '../../src/domain/rewardEngine.js';
import { renderCompanionMascotSvg, renderCompanionMiniIconSvg } from '../../public/js/companionMascot.js';
import { renderKidWardrobePage } from '../../public/js/kidWardrobeView.js';
import { renderStudentRewardsDrawer } from '../../public/js/studentRewardsView.js';

test('Parent reward catalog includes built-in 1,500-coin wardrobe ticket and grants +1 ticket on redemption', () => {
  const ticketItem = DEFAULT_PARENT_REWARDS.find((r) => r.id === WARDROBE_TICKET_REWARD_ID);
  assert.ok(ticketItem, 'Default parent rewards should include wardrobe-ticket');
  assert.equal(ticketItem.titleJa, 'マスコットきせかえチケット 1まい');
  assert.equal(ticketItem.cost, DEFAULT_WARDROBE_TICKET_COST);
  assert.equal(ticketItem.cost, 1500);

  let state = createInitialAppState({ grade: 1, companionMode: 'corgi' });
  state = {
    ...state,
    rewards: { ...state.rewards, coins: 1600, lifetimeCoins: 1600 },
  };

  const afterRedeem = applyCommand(state, 'redeem_reward', {
    rewardId: WARDROBE_TICKET_REWARD_ID,
  });
  assert.equal(afterRedeem.rewards.coins, 100);
  assert.equal(afterRedeem.rewards.spentCoins, 1500);
  assert.equal(afterRedeem.wardrobe.tickets, 1);
  assert.equal(afterRedeem.rewards.redemptions[0].rewardId, WARDROBE_TICKET_REWARD_ID);
});

test('Legacy families without wardrobe-ticket in saved catalog can still issue a ticket via redeem_wardrobe_ticket', () => {
  let state = createInitialAppState({ grade: 1, companionMode: 'cat' });
  state = {
    ...state,
    rewards: {
      ...state.rewards,
      coins: 1500,
      lifetimeCoins: 1500,
      catalog: state.rewards.catalog.filter((r) => r.id !== WARDROBE_TICKET_REWARD_ID),
    },
  };

  const next = applyCommand(state, 'redeem_wardrobe_ticket', {});
  assert.equal(next.rewards.coins, 0);
  assert.equal(next.wardrobe.tickets, 1);
});

test('Child can unlock New Year costume with 1 ticket and freely switch collected outfits with 0 tickets', () => {
  let state = createInitialAppState({ grade: 1, companionMode: 'corgi' });

  // Without tickets, unlocking throws HTTP 400 error
  assert.throws(
    () => applyCommand(state, 'unlock_costume', { costumeId: 'new-year' }),
    /Not enough wardrobe tickets/i
  );

  // Grant 1 ticket via parent approval
  state = {
    ...state,
    rewards: { ...state.rewards, coins: 1500, lifetimeCoins: 1500 },
  };
  state = applyCommand(state, 'redeem_reward', { rewardId: WARDROBE_TICKET_REWARD_ID });
  assert.equal(state.wardrobe.tickets, 1);

  // Open dedicated wardrobe page & unlock New Year costume
  state = applyCommand(state, 'open_wardrobe', {});
  assert.equal(state.activeView, 'wardrobe');

  state = applyCommand(state, 'unlock_costume', { costumeId: 'new-year' });
  assert.equal(state.wardrobe.tickets, 0);
  assert.deepEqual(state.wardrobe.unlockedCostumes, ['default', 'new-year']);
  assert.equal(state.wardrobe.equippedByCompanion.corgi, 'new-year');

  // Switch back to default and back to new-year with 0 tickets (no parent approval)
  state = applyCommand(state, 'equip_costume', { costumeId: 'default' });
  assert.equal(state.wardrobe.equippedByCompanion.corgi, 'default');
  state = applyCommand(state, 'equip_costume', { costumeId: 'new-year' });
  assert.equal(state.wardrobe.equippedByCompanion.corgi, 'new-year');

  // Unavailable coming-soon seasonal costume is rejected cleanly
  assert.throws(
    () => applyCommand(state, 'unlock_costume', { costumeId: 'sakura' }),
    /not available yet/i
  );

  const payload = buildSduiPayload(state);
  assert.equal(payload.activeView, 'wardrobe');
  assert.equal(payload.companion.costumeId, 'new-year');
  assert.equal(payload.wardrobe.activeCostumeId, 'new-year');
});

test('syncAuthority prevents kid ticket forging/free unlocks while allowing legitimate ticket spend & outfit equip', () => {
  const baseExisting = createInitialAppState({ grade: 1, companionMode: 'corgi' });
  const existingWithTicket = {
    ...baseExisting,
    wardrobe: {
      tickets: 1,
      unlockedCostumes: ['default'],
      equippedByCompanion: { cat: 'default', corgi: 'default' },
    },
  };

  // 1. Kid tries to forge +5 tickets -> blocked & clamped to existing 1
  const forgedTickets = {
    ...existingWithTicket,
    wardrobe: { ...existingWithTicket.wardrobe, tickets: 6 },
  };
  const res1 = enforceLearnerSyncAuthority({
    incomingState: forgedTickets,
    existingState: existingWithTicket,
    isParentAuthorized: false,
  });
  assert.equal(res1.adjusted, true);
  assert.equal(res1.state.wardrobe.tickets, 1);

  // 2. Kid tries to unlock new-year WITHOUT spending ticket -> blocked
  const forgedUnlock = {
    ...existingWithTicket,
    wardrobe: {
      tickets: 1,
      unlockedCostumes: ['default', 'new-year'],
      equippedByCompanion: { cat: 'default', corgi: 'new-year' },
    },
  };
  const res2 = enforceLearnerSyncAuthority({
    incomingState: forgedUnlock,
    existingState: existingWithTicket,
    isParentAuthorized: false,
  });
  assert.equal(res2.adjusted, true);
  assert.deepEqual(res2.state.wardrobe.unlockedCostumes, ['default']);
  assert.equal(res2.state.wardrobe.equippedByCompanion.corgi, 'default');

  // 3. Kid legitimately spends 1 parent-granted ticket to unlock & equip new-year -> allowed cleanly!
  const legitUnlock = applyCommand(existingWithTicket, 'unlock_costume', { costumeId: 'new-year' });
  const res3 = enforceLearnerSyncAuthority({
    incomingState: legitUnlock,
    existingState: existingWithTicket,
    isParentAuthorized: false,
  });
  assert.equal(res3.adjusted, false);
  assert.equal(res3.state.wardrobe.tickets, 0);
  assert.deepEqual(res3.state.wardrobe.unlockedCostumes, ['default', 'new-year']);
  assert.equal(res3.state.wardrobe.equippedByCompanion.corgi, 'new-year');

  // 4. Kid freely switches equipped costume back to default with 0 tickets -> allowed cleanly!
  const legitSwitch = applyCommand(res3.state, 'equip_costume', { costumeId: 'default' });
  const res4 = enforceLearnerSyncAuthority({
    incomingState: legitSwitch,
    existingState: res3.state,
    isParentAuthorized: false,
  });
  assert.equal(res4.adjusted, false);
  assert.equal(res4.state.wardrobe.equippedByCompanion.corgi, 'default');
});

test('hydrateLearnerState safely defaults legacy state and sanitizes unowned equipped costumes', () => {
  const sanitized = sanitizeWardrobeState({
    tickets: -5,
    unlockedCostumes: ['new-year-bogus'],
    equippedByCompanion: { cat: 'new-year', corgi: 'sakura' },
  });
  assert.equal(sanitized.tickets, 0);
  assert.deepEqual(sanitized.unlockedCostumes, ['default']);
  assert.equal(sanitized.equippedByCompanion.cat, 'default');
  assert.equal(sanitized.equippedByCompanion.corgi, 'default');

  const hydrated = hydrateLearnerState({ grade: 2, activeView: 'wardrobe' });
  assert.equal(hydrated.activeView, 'wardrobe');
  assert.equal(hydrated.wardrobe.tickets, 0);
  assert.deepEqual(hydrated.wardrobe.unlockedCostumes, ['default']);
});

test('Kid Wardrobe page uses gender-neutral naming, zero ribbon icons, and renders New Year sprites', () => {
  let state = createInitialAppState({ grade: 1, companionMode: 'corgi' });
  state = {
    ...state,
    wardrobe: {
      tickets: 1,
      unlockedCostumes: ['default'],
      equippedByCompanion: { cat: 'default', corgi: 'default' },
    },
  };
  const payload = buildSduiPayload(state);
  const html = renderKidWardrobePage(payload, {
    previewCostumeId: 'new-year',
    previewMood: 'celebrate',
    activeSeasonalEventId: 'new-year',
    displayName: 'こむぎ',
  });

  assert.match(html, /こむぎの きせかえルーム/);
  assert.doesNotMatch(html, /おめかし/);
  assert.doesNotMatch(html, /🎀/);
  assert.match(html, /\/assets\/mascots\/new-year\/komugi-celebrate\.png/);
  assert.match(html, /data-testid="wardrobe-unlock-btn-new-year"/);
  assert.match(html, /いまの きせつ！/);

  const rewardsHtml = renderStudentRewardsDrawer(payload, { open: true });
  assert.match(rewardsHtml, /data-testid="student-open-wardrobe-btn"/);
  assert.doesNotMatch(rewardsHtml, /🎀/);

  // Sprite helpers resolve both default and new-year assets cleanly
  assert.match(renderCompanionMascotSvg('cat', 'study', 'new-year'), /\/assets\/mascots\/new-year\/moko-study\.png/);
  assert.match(renderCompanionMascotSvg('corgi', 'hint', 'new-year'), /\/assets\/mascots\/new-year\/komugi-hint\.png/);
  assert.match(renderCompanionMiniIconSvg('corgi', 'new-year'), /\/assets\/mascots\/new-year\/komugi-mini\.png/);
  assert.match(renderCompanionMascotSvg('cat', 'study', 'default'), /\/assets\/mascots\/moko-study\.png/);
});
