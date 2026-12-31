import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../../src/server/createAppServer.js';
import { createInitialAppState } from '../../src/domain/sessionEngine.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import {
  enforceLearnerSyncAuthority,
  MAX_KID_COIN_DELTA_PER_SYNC,
  MAX_KID_COINS_PER_DAY,
} from '../../src/domain/syncAuthority.js';
import { createLearnerSyncClient } from '../../public/js/learnerSyncClient.js';

test('Security: enforceLearnerSyncAuthority blocks unprivileged tampering (including nested session.grade & daily coin cap)', () => {
  const parentState = hydrateLearnerState({
    ...createInitialAppState({ grade: 3, companionMode: 'corgi' }),
    includeLowerGrades: false,
    rewards: {
      coins: 120,
      lifetimeCoins: 170,
      spentCoins: 50,
      catalog: [
        { id: 'custom-1', titleJa: 'えいが 1ほん', titleEn: '1 Movie', icon: '🎬', cost: 100, isDefault: false },
      ],
      redemptions: [
        { id: 'red-1', rewardId: 'tv-15', titleJa: 'テレビ', titleEn: 'TV', icon: '📺', cost: 50, redeemedAt: '2026-12-30T00:00:00Z' },
      ],
    },
  });

  // 1. Nested session.grade mismatch (top-level grade stays 3, but session.grade tries to sneak Grade 6!)
  const g6Session = createInitialAppState({ grade: 6 }).session;
  const tamperedNested = hydrateLearnerState({
    ...parentState,
    grade: 3,
    includeLowerGrades: true,
    companionMode: 'none',
    masteredIds: { 'reading:g3-01': true },
    session: g6Session,
    rewards: {
      coins: 999_999_999,
      lifetimeCoins: 999_999_999,
      spentCoins: 0,
      catalog: [
        { id: 'hack-1', titleJa: 'むげんゲーム', titleEn: 'Infinite Games', icon: '🎮', cost: 1, isDefault: false },
      ],
      redemptions: [],
    },
  });

  const enforced = enforceLearnerSyncAuthority({
    incomingState: tamperedNested,
    existingState: parentState,
    isParentAuthorized: false,
    dailyKidCoinsUsed: 0,
  });

  assert.equal(enforced.adjusted, true);
  assert.equal(enforced.state.grade, 3, 'Kid sync must not alter parent-locked grade');
  assert.equal(enforced.state.session.grade, 3, 'Nested session.grade tampering must roll back to locked grade');
  assert.equal(enforced.state.companionMode, 'corgi', 'Kid sync must not alter parent-locked mascot');
  assert.equal(enforced.state.includeLowerGrades, false, 'Kid sync must not alter includeLowerGrades');
  assert.equal(enforced.state.rewards.catalog.length, 1);
  assert.equal(enforced.state.rewards.catalog[0].id, 'custom-1', 'Kid sync must not overwrite parent reward catalog');
  assert.equal(enforced.state.rewards.redemptions.length, 1, 'Kid sync must not wipe redemption ledger');
  assert.equal(enforced.state.rewards.spentCoins, 50, 'Kid sync must preserve spentCoins');
  assert.equal(enforced.coinGain, MAX_KID_COIN_DELTA_PER_SYNC);
  assert.equal(enforced.state.rewards.coins, 120 + MAX_KID_COIN_DELTA_PER_SYNC);
  assert.equal(enforced.state.masteredIds['reading:g3-01'], true, 'Legitimate kid mastery progress must still sync');

  // 2. Daily coin budget exhaustion prevents repeated +250 minting
  const exhausted = enforceLearnerSyncAuthority({
    incomingState: {
      ...enforced.state,
      rewards: { ...enforced.state.rewards, coins: enforced.state.rewards.coins + 200 },
    },
    existingState: enforced.state,
    isParentAuthorized: false,
    dailyKidCoinsUsed: MAX_KID_COINS_PER_DAY,
  });
  assert.equal(exhausted.coinGain, 0);
  assert.equal(exhausted.adjusted, true);
  assert.equal(exhausted.state.rewards.coins, enforced.state.rewards.coins);

  // 3. Authorized parent payload passes through completely
  const parentAllowed = enforceLearnerSyncAuthority({
    incomingState: tamperedNested,
    existingState: parentState,
    isParentAuthorized: true,
  });
  assert.equal(parentAllowed.adjusted, false);
  assert.equal(parentAllowed.state.rewards.catalog[0].id, 'hack-1');
});

test('Security: HTTP API enforces parent auth, 403 on bad X-Parent-Key, required baseRevision, daily coin cap, headers, and CSRF', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-sec-test-'));
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // 1. Create family
  const createRes = await fetch(`${baseUrl}/api/families`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(createRes.status, 201);
  const fam = await createRes.json();

  // 2. HTML Security Headers on Parent Portal & Kid page
  const parentHtmlRes = await fetch(`${baseUrl}/f/${fam.familyId}/parent`);
  assert.equal(parentHtmlRes.status, 200);
  const parentCsp = parentHtmlRes.headers.get('content-security-policy') || '';
  assert.match(parentCsp, /script-src 'self'/);
  assert.match(parentCsp, /object-src 'none'/);
  assert.match(parentCsp, /frame-ancestors 'self'/);
  assert.equal(parentHtmlRes.headers.get('x-frame-options'), 'SAMEORIGIN');
  assert.equal(parentHtmlRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(parentHtmlRes.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(parentHtmlRes.headers.get('cache-control'), 'no-store');

  const kidHtmlRes = await fetch(`${baseUrl}/f/${fam.familyId}/kid`);
  assert.equal(kidHtmlRes.status, 200);
  assert.equal(kidHtmlRes.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');

  // 3. Parent sets Grade 4 + Corgi + custom reward WITH X-Parent-Key -> accepted
  const parentInitial = hydrateLearnerState({
    ...createInitialAppState({ grade: 4, companionMode: 'corgi' }),
    rewards: {
      coins: 30,
      lifetimeCoins: 30,
      spentCoins: 0,
      catalog: [
        { id: 'c1', titleJa: 'アイス 1こ', titleEn: 'Ice Cream', icon: '🍨', cost: 40, isDefault: false },
      ],
      redemptions: [],
    },
  });
  const parentSyncRes = await fetch(`${baseUrl}/api/f/${fam.familyId}/learner-sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Parent-Key': fam.parentKey,
    },
    body: JSON.stringify({ state: parentInitial, baseRevision: 0 }),
  });
  assert.equal(parentSyncRes.status, 200);
  const parentSaved = await parentSyncRes.json();
  assert.equal(parentSaved.adjusted, false);
  assert.equal(parentSaved.state.grade, 4);
  assert.equal(parentSaved.state.companionMode, 'corgi');
  assert.equal(parentSaved.state.rewards.catalog[0].id, 'c1');

  // 4. Explicit INVALID X-Parent-Key must return 403 (never silently downgrade to Kid!)
  const badKeySyncRes = await fetch(`${baseUrl}/api/f/${fam.familyId}/learner-sync`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Parent-Key': 'WrongKey_123456789012345',
    },
    body: JSON.stringify({ state: parentSaved.state, baseRevision: parentSaved.revision }),
  });
  assert.equal(badKeySyncRes.status, 403);

  // 5. Unprivileged Kid sync WITHOUT baseRevision must return 400 (no optimistic-lock bypass!)
  const missingRevRes = await fetch(`${baseUrl}/api/f/${fam.familyId}/learner-sync`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: parentSaved.state }),
  });
  assert.equal(missingRevRes.status, 400);

  // 6. Kid repeated forged syncs WITHOUT X-Parent-Key -> parent settings preserved AND total daily coin gain capped at MAX_KID_COINS_PER_DAY!
  let curRev = parentSaved.revision;
  let curState = parentSaved.state;
  for (let i = 0; i < 5; i += 1) {
    const forgedKidState = {
      ...curState,
      grade: 1,
      companionMode: 'none',
      rewards: {
        ...curState.rewards,
        coins: curState.rewards.coins + 500_000,
        catalog: [],
      },
    };
    const kidSyncRes = await fetch(`${baseUrl}/api/f/${fam.familyId}/learner-sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: forgedKidState, baseRevision: curRev }),
    });
    assert.equal(kidSyncRes.status, 200);
    const kidSaved = await kidSyncRes.json();
    assert.equal(kidSaved.adjusted, true);
    curRev = kidSaved.revision;
    curState = kidSaved.state;
  }
  assert.equal(curState.grade, 4, 'Server must preserve parent grade against unprivileged sync');
  assert.equal(curState.companionMode, 'corgi', 'Server must preserve parent mascot');
  assert.equal(curState.rewards.catalog[0].id, 'c1', 'Server must preserve parent reward catalog');
  assert.equal(
    curState.rewards.coins,
    30 + MAX_KID_COINS_PER_DAY,
    'Repeated Kid pushes must never exceed MAX_KID_COINS_PER_DAY'
  );

  // 7. Cross-site CSRF checks on /api/command, /api/design-selection, and /api/feedback
  const crossCmd = await fetch(`${baseUrl}/api/command`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Sec-Fetch-Site': 'cross-site',
      Origin: 'https://evil.example',
    },
    body: JSON.stringify({ command: 'show_hint' }),
  });
  assert.equal(crossCmd.status, 403);

  const crossDesign = await fetch(`${baseUrl}/api/design-selection`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://evil.example',
    },
    body: JSON.stringify({ candidateSlug: 'pencil-workbench' }),
  });
  assert.equal(crossDesign.status, 403);

  const crossFeedbackGet = await fetch(`${baseUrl}/api/feedback`, {
    headers: { 'Sec-Fetch-Site': 'cross-site' },
  });
  assert.equal(crossFeedbackGet.status, 403);
});

test('Security: hydrateLearnerState clamps oversized strings & boxes and sync client forwards X-Parent-Key + reconciles adjusted state', async () => {
  const huge = 'あ'.repeat(10_000);
  const base = createInitialAppState({ grade: 1 });
  const hydrated = hydrateLearnerState({
    ...base,
    session: {
      ...base.session,
      attempt: {
        ...base.session.attempt,
        submittedReading: huge,
        feedbackJa: huge,
        feedbackJaAnnotated: huge,
        feedbackEn: huge,
        writingResult: {
          passed: true,
          averageScore: 95,
          boxes: Array.from({ length: 100 }, () => ({
            char: '一',
            passed: true,
            score: 95,
            feedbackJa: huge,
            feedbackEn: huge,
          })),
        },
      },
    },
  });

  assert.ok(hydrated.session.attempt.submittedReading.length <= 120);
  assert.ok(hydrated.session.attempt.feedbackJa.length <= 400);
  assert.ok(hydrated.session.attempt.feedbackJaAnnotated.length <= 400);
  assert.ok(hydrated.session.attempt.feedbackEn.length <= 400);
  assert.ok(hydrated.session.attempt.writingResult.boxes.length <= 12);
  assert.ok(hydrated.session.attempt.writingResult.boxes[0].feedbackJa.length <= 240);

  // Verify learnerSyncClient forwards X-Parent-Key and adopts server state when adjusted === true
  let capturedHeaders = null;
  let adoptedState = null;
  const authoritativeState = createInitialAppState({ grade: 3 });
  const syncClient = createLearnerSyncClient({
    familyId: 'abcdefghij123456',
    getParentKey: () => 'SecretParentKey_12345678',
    onRemoteState: (st) => {
      adoptedState = st;
    },
    fetchFn: async (_url, opts = {}) => {
      if (opts.method === 'POST') {
        capturedHeaders = opts.headers;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            adjusted: true,
            revision: 1,
            updatedAt: '2026-12-30T00:00:00Z',
            state: authoritativeState,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, hasData: false, revision: 0, state: null }),
      };
    },
  });
  syncClient.push(base);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(capturedHeaders?.['X-Parent-Key'], 'SecretParentKey_12345678');
  assert.equal(adoptedState?.grade, 3, 'Client must reconcile server state when response has adjusted=true');
});
