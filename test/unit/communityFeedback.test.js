import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildPreviewReviewUrl,
  formatGitHubIssuePayload,
  formatTelegramNotificationText,
  isValidGitHubIssueUrl,
  isValidGitHubPrUrl,
  isValidGitHubRepo,
  parseReviewTargetFromSearch,
  scrubPotentialPii,
  validateCommunityFeedbackSubmission,
  validateStatusUpdate,
  validateTriageDecision,
} from '../../src/domain/communityFeedback.js';
import { createAppServer } from '../../src/server/createAppServer.js';

test('communityFeedback domain validates submissions, traps honeypot, scrubs PII, and formats GitHub/Telegram payloads', () => {
  // Honeypot trap
  const hp = validateCommunityFeedbackSubmission({
    category: 'bug',
    message: 'Spam message here',
    website: 'https://spam.example.com',
  });
  assert.equal(hp.ok, false);
  assert.equal(hp.spam, true);

  // PII scrubbing redacts email, phone, ?k=, and /f/<familyId>
  const dirty =
    '連絡先は parent.test@example.com か 090-1234-5678 まで。URLは https://example.com/f/abcd1234efgh5678/parent?k=secretkey999999 です';
  const scrubbed = scrubPotentialPii(dirty);
  assert.ok(!scrubbed.includes('parent.test@example.com'));
  assert.ok(!scrubbed.includes('090-1234-5678'));
  assert.ok(!scrubbed.includes('secretkey999999'));
  assert.ok(!scrubbed.includes('abcd1234efgh5678'));
  assert.ok(scrubbed.includes('[メール非公開]'));
  assert.ok(scrubbed.includes('[電話番号非公開]'));

  // Triage validation requires implementationPlan on approve
  assert.equal(validateTriageDecision({ decision: 'approve', implementationPlan: '' }).ok, false);
  assert.equal(
    validateTriageDecision({
      decision: 'approve',
      implementationPlan: 'ホーム画面にトグルを追加しE2E検証',
      priority: 'P0',
    }).ok,
    true
  );
  assert.equal(validateTriageDecision({ decision: 'reject', rejectReason: '対象外' }).ok, true);

  // GitHub Issue payload formatting (including tab/kanji context & review path)
  const issue = formatGitHubIssuePayload({
    id: 'CFB-20261231-a1b2c3',
    category: 'feature',
    priority: 'P0',
    publicSummary: '書き取りの判定を少しやさしくしてほしい parent@example.com',
    implementationPlan: 'strokeMatcher.jsのしきい値を検証して微調整',
    context: { sourcePage: 'parent', tab: 'kanji', grade: 2, kanji: '学', deviceHint: 'iPad' },
  });
  assert.match(issue.title, /^\[Feedback\]\[新機能のアイデア\]/);
  assert.ok(!issue.body.includes('parent@example.com'));
  assert.ok(issue.body.includes('保護者専用ポータル (kanji)'));
  assert.ok(issue.body.includes('漢字: 学'));
  assert.ok(issue.body.includes('/?review=parent&tab=kanji&grade=2&kanji=%E5%AD%A6'));
  assert.ok(issue.body.includes('strokeMatcher.jsのしきい値を検証して微調整'));
  assert.ok(issue.labels.includes('triage:approved'));

  // Preview deep-link URL builder & search parser (zero-PII public vs direct familyId)
  assert.equal(
    buildPreviewReviewUrl('https://pr-5-kazoku-kanjistep.kanjistep.workers.dev', {
      sourcePage: 'parent',
      tab: 'kanji',
      grade: 3,
      kanji: '学',
    }),
    'https://pr-5-kazoku-kanjistep.kanjistep.workers.dev/?review=parent&tab=kanji&grade=3&kanji=%E5%AD%A6'
  );
  assert.equal(
    buildPreviewReviewUrl(
      'https://pr-5-kazoku-kanjistep.kanjistep.workers.dev',
      { sourcePage: 'parent', tab: 'kanji', grade: 3 },
      { familyId: 'abcd1234efgh5678' }
    ),
    'https://pr-5-kazoku-kanjistep.kanjistep.workers.dev/f/abcd1234efgh5678/parent?tab=kanji&grade=3'
  );
  assert.deepEqual(parseReviewTargetFromSearch('?review=parent&tab=kanji&grade=3&kanji=学'), {
    review: 'parent',
    tab: 'kanji',
    grade: 3,
    kanji: '学',
  });
  assert.deepEqual(parseReviewTargetFromSearch('?review=evil&tab=bad&grade=99&kanji=secretname'), {
    review: '',
    tab: '',
    grade: null,
    kanji: '',
  });
  const validSub = validateCommunityFeedbackSubmission({
    category: 'bug',
    message: '検索欄の文字が見切れています',
    context: { sourcePage: 'parent', tab: 'kanji', grade: 3, kanji: '校', deviceHint: 'Mac' },
  });
  assert.equal(validSub.ok, true);
  assert.equal(validSub.value.context.tab, 'kanji');
  assert.equal(validSub.value.context.kanji, '校');
  const invalidKanjiSub = validateCommunityFeedbackSubmission({
    category: 'bug',
    message: '検索欄の文字が見切れています',
    context: { sourcePage: 'parent', tab: 'invalid', grade: 3, kanji: 'John Doe' },
  });
  assert.equal(invalidKanjiSub.ok, true);
  assert.equal(invalidKanjiSub.value.context.tab, '');
  assert.equal(invalidKanjiSub.value.context.kanji, '');

  // Telegram formatting scrubs PII before sending to external Telegram API
  const tg = formatTelegramNotificationText(
    {
      id: 'CFB-20261231-a1b2c3',
      category: 'usability',
      message: 'ボタンをもう少し大きくしてほしい secret@example.com 090-1111-2222',
      context: { sourcePage: 'parent', grade: 1, deviceHint: 'iPad' },
    },
    'https://kazoku-kanjistep.kanjistep.workers.dev/admin/feedback'
  );
  assert.ok(tg.includes('使いやすさ改善'));
  assert.ok(tg.includes('CFB-20261231-a1b2c3'));
  assert.ok(tg.includes('/admin/feedback'));
  assert.ok(!tg.includes('secret@example.com'));
  assert.ok(!tg.includes('090-1111-2222'));

  // Strict GitHub URL & repo validators
  assert.equal(isValidGitHubRepo('teruhisa/kazoku-kanjistep'), true);
  assert.equal(isValidGitHubRepo('teruhisa/kazoku-kanjistep;rm -rf'), false);
  assert.equal(isValidGitHubIssueUrl('https://github.com/teruhisa/kazoku-kanjistep/issues/12'), true);
  assert.equal(isValidGitHubIssueUrl('javascript:alert(1)'), false);
  assert.equal(isValidGitHubPrUrl('https://github.com/teruhisa/kazoku-kanjistep/pull/34'), true);
  assert.equal(isValidGitHubPrUrl('data:text/html,<script>alert(1)</script>'), false);

  // Status update URL validation blocks non-GitHub URLs
  assert.equal(validateStatusUpdate({ githubPrUrl: 'javascript:alert(1)' }).ok, false);
  assert.equal(
    validateStatusUpdate({
      status: 'pr_opened',
      githubPrUrl: 'https://github.com/teruhisa/kazoku-kanjistep/pull/42',
    }).ok,
    true
  );
});

test('Community feedback HTTP endpoints enforce X-Parent-Key auth, anti-spam limits/dedup, and X-Admin-Key triage', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-cfb-api-'));
  const ADMIN_KEY = 'test-super-secret-admin-key-1234';
  const srv = createAppServer({ dataDir: tmpDir, adminTriageKey: ADMIN_KEY });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const { port } = srv.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Create a real family space
    const famRes = await fetch(`${baseUrl}/api/families`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(famRes.status, 201);
    const fam = await famRes.json();

    // 2. Unauthenticated feedback submission (missing / wrong X-Parent-Key) -> 403
    const unauthRes = await fetch(`${baseUrl}/api/f/${fam.familyId}/community-feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: 'usability', message: '認証なしのスパム投稿テストです' }),
    });
    assert.equal(unauthRes.status, 403);

    // 3. Honeypot trap -> 202 silent accept, NOT stored in admin inbox
    const hpRes = await fetch(`${baseUrl}/api/f/${fam.familyId}/community-feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Parent-Key': fam.parentKey },
      body: JSON.stringify({
        category: 'bug',
        message: '自動ボットからのテスト送信です',
        website: 'http://bot.invalid',
      }),
    });
    assert.equal(hpRes.status, 202);

    // 4. Legitimate Parent-authenticated submission -> 201
    const sub1 = await fetch(`${baseUrl}/api/f/${fam.familyId}/community-feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Parent-Key': fam.parentKey },
      body: JSON.stringify({
        category: 'feature',
        message: 'カレンダーに週間まとめグラフがあると嬉しいです',
        context: { sourcePage: 'parent', grade: 3, deviceHint: 'iPad' },
      }),
    });
    assert.equal(sub1.status, 201);
    const sub1Data = await sub1.json();
    assert.match(sub1Data.id, /^CFB-\d{8}-[0-9a-f]{6}$/);

    // 5. Duplicate submission within 24h -> 409
    const dupRes = await fetch(`${baseUrl}/api/f/${fam.familyId}/community-feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Parent-Key': fam.parentKey },
      body: JSON.stringify({
        category: 'feature',
        message: 'カレンダーに 週間まとめグラフが あると嬉しいです',
      }),
    });
    assert.equal(dupRes.status, 409);

    // 6. Per-family daily cap (max 3/day): #2 & #3 succeed, #4 -> 429
    const sub2 = await fetch(`${baseUrl}/api/f/${fam.familyId}/community-feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Parent-Key': fam.parentKey },
      body: JSON.stringify({ category: 'usability', message: '2件目の正当なフィードバックです' }),
    });
    assert.equal(sub2.status, 201);
    const sub2Data = await sub2.json();

    const sub3 = await fetch(`${baseUrl}/api/f/${fam.familyId}/community-feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Parent-Key': fam.parentKey },
      body: JSON.stringify({ category: 'kanji', message: '3件目の正当なフィードバックです' }),
    });
    assert.equal(sub3.status, 201);

    const sub4 = await fetch(`${baseUrl}/api/f/${fam.familyId}/community-feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Parent-Key': fam.parentKey },
      body: JSON.stringify({ category: 'bug', message: '4件目は1家族あたりの日次上限でブロックされます' }),
    });
    assert.equal(sub4.status, 429);

    // 7. Admin triage endpoint requires valid X-Admin-Key
    const badAdmin = await fetch(`${baseUrl}/api/admin/feedback`, {
      headers: { 'X-Admin-Key': 'wrong-key' },
    });
    assert.equal(badAdmin.status, 403);

    const listRes = await fetch(`${baseUrl}/api/admin/feedback?status=pending`, {
      headers: { 'X-Admin-Key': ADMIN_KEY },
    });
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    assert.equal(listData.counts.pending, 3, 'Honeypot trap must not be stored; 3 legitimate items present');

    // 8. Approve sub1 with implementation plan -> status becomes approved
    const approveRes = await fetch(`${baseUrl}/api/admin/feedback/${sub1Data.id}/triage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': ADMIN_KEY },
      body: JSON.stringify({
        decision: 'approve',
        priority: 'P1',
        publicSummary: 'カレンダーに週間まとめグラフを追加',
        implementationPlan: 'streakCalendar.jsに週次集計を追加し保護者ポータルに表示',
      }),
    });
    assert.equal(approveRes.status, 200);
    const approved = await approveRes.json();
    assert.equal(approved.item.status, 'approved');
    assert.equal(approved.item.implementationPlan, 'streakCalendar.jsに週次集計を追加し保護者ポータルに表示');

    // 9. Reject sub2 -> status becomes rejected
    const rejectRes = await fetch(`${baseUrl}/api/admin/feedback/${sub2Data.id}/triage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': ADMIN_KEY },
      body: JSON.stringify({ decision: 'reject', rejectReason: '優先度低' }),
    });
    assert.equal(rejectRes.status, 200);
    assert.equal((await rejectRes.json()).item.status, 'rejected');

    // 10. Status update records GitHub Issue + PR link cleanly
    const prRes = await fetch(`${baseUrl}/api/admin/feedback/${sub1Data.id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': ADMIN_KEY },
      body: JSON.stringify({
        status: 'pr_opened',
        githubIssueNumber: 7,
        githubIssueUrl: 'https://github.com/teruhisa/kazoku-kanjistep/issues/7',
        githubPrUrl: 'https://github.com/teruhisa/kazoku-kanjistep/pull/8',
      }),
    });
    assert.equal(prRes.status, 200);
    const prData = await prRes.json();
    assert.equal(prData.item.status, 'pr_opened');
    assert.equal(prData.item.githubIssueNumber, 7);
    assert.equal(prData.item.githubPrUrl, 'https://github.com/teruhisa/kazoku-kanjistep/pull/8');

    // 11. Re-approving a pr_opened item updates implementationPlan WITHOUT regressing status
    const reApproveRes = await fetch(`${baseUrl}/api/admin/feedback/${sub1Data.id}/triage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': ADMIN_KEY },
      body: JSON.stringify({
        decision: 'approve',
        priority: 'P0',
        implementationPlan: '追記：週次グラフに連続学習バッジも追加',
      }),
    });
    assert.equal(reApproveRes.status, 200);
    const reApproved = await reApproveRes.json();
    assert.equal(reApproved.item.status, 'pr_opened');
    assert.equal(reApproved.item.priority, 'P0');

    // 12. Malformed percent-encoding in feedback ID returns 400 (never 500)
    const badPctRes = await fetch(`${baseUrl}/api/admin/feedback/%E0%A4%A/triage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Key': ADMIN_KEY },
      body: JSON.stringify({ decision: 'reject' }),
    });
    assert.equal(badPctRes.status, 400);

    // 13. Direct /admin-feedback.html serves private no-store + noindex headers
    const directHtmlRes = await fetch(`${baseUrl}/admin-feedback.html`);
    assert.equal(directHtmlRes.status, 200);
    assert.equal(directHtmlRes.headers.get('cache-control'), 'no-store');
    assert.equal(directHtmlRes.headers.get('x-robots-tag'), 'noindex, nofollow');
  } finally {
    await new Promise((resolve) => srv.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Admin triage endpoint fails closed with 503 when ADMIN_TRIAGE_KEY is unset', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-cfb-503-'));
  const srv = createAppServer({ dataDir: tmpDir, adminTriageKey: '' });
  await new Promise((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const { port } = srv.server.address();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/admin/feedback`, {
      headers: { 'X-Admin-Key': 'anything' },
    });
    assert.equal(res.status, 503);
  } finally {
    await new Promise((resolve) => srv.server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
