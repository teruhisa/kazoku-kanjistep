import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOT_REPLY_MARKER,
  classifyOwnerPrComment,
  extractActionablePrComments,
  isBotMarkedBody,
} from '../../scripts/check-pr-review-comments.mjs';

test('classifyOwnerPrComment distinguishes merge/accept commands from revision feedback', () => {
  assert.equal(classifyOwnerPrComment('/merge'), 'merge');
  assert.equal(classifyOwnerPrComment('/ship'), 'merge');
  assert.equal(classifyOwnerPrComment('/lgtm'), 'merge');
  assert.equal(classifyOwnerPrComment('/accept'), 'merge');
  assert.equal(classifyOwnerPrComment('LGTM!'), 'merge');
  assert.equal(classifyOwnerPrComment('ship it.'), 'merge');
  assert.equal(classifyOwnerPrComment('訓読みの送り仮名が足りないので追加して'), 'revise');
  assert.equal(classifyOwnerPrComment('Please merge after fixing button spacing'), 'revise');
  assert.equal(classifyOwnerPrComment('   '), 'ignore');
});

test('extractActionablePrComments ignores bot replies, handles already-addressed threads, and captures inline review feedback', () => {
  const pr = {
    number: 8,
    title: 'fix(kanji-detail): add okurigana',
    headRefName: 'fix/kunyomi-okurigana-kanji-detail',
    url: 'https://github.com/teruhisa/kazoku-kanjistep/pull/8',
  };

  assert.equal(isBotMarkedBody(`Preview ready\n${BOT_REPLY_MARKER}`), true);
  assert.equal(isBotMarkedBody('Please tweak spacing'), false);

  // 1. Only a bot-marked Preview comment -> no action needed
  assert.equal(
    extractActionablePrComments({
      pr,
      ownerLogin: 'teruhisa',
      issueComments: [
        {
          id: 1,
          user: { login: 'teruhisa' },
          body: `Preview URL: https://pr-8.example\n${BOT_REPLY_MARKER}`,
          created_at: '2027-01-01T10:00:00Z',
        },
      ],
    }),
    null
  );

  // 2. Owner leaves revision feedback after bot reply -> actionable 'revise'
  const reviseRes = extractActionablePrComments({
    pr,
    ownerLogin: 'teruhisa',
    issueComments: [
      {
        id: 1,
        user: { login: 'teruhisa' },
        body: `Preview URL\n${BOT_REPLY_MARKER}`,
        created_at: '2027-01-01T10:00:00Z',
      },
      {
        id: 2,
        user: { login: 'teruhisa' },
        body: '送り仮名を追加して',
        created_at: '2027-01-01T10:05:00Z',
      },
      {
        id: 3,
        user: { login: 'random-stranger' },
        body: '/merge',
        created_at: '2027-01-01T10:06:00Z',
      },
    ],
    reviewComments: [
      {
        id: 10,
        user: { login: 'teruhisa' },
        path: 'public/js/parentKanjiView.js',
        line: 168,
        body: 'Render okurigana outside ruby',
        created_at: '2027-01-01T10:07:00Z',
      },
    ],
  });
  assert.ok(reviseRes);
  assert.equal(reviseRes.action, 'revise');
  assert.equal(reviseRes.comments.length, 2);
  assert.equal(reviseRes.comments[1].path, 'public/js/parentKanjiView.js');
  assert.equal(reviseRes.comments[1].line, 168);

  // 3. Bot replies after owner comment -> no longer actionable
  assert.equal(
    extractActionablePrComments({
      pr,
      ownerLogin: 'teruhisa',
      issueComments: [
        {
          id: 2,
          user: { login: 'teruhisa' },
          body: '送り仮名を追加して',
          created_at: '2027-01-01T10:05:00Z',
        },
        {
          id: 4,
          user: { login: 'teruhisa' },
          body: `Updated & redeployed Preview!\n${BOT_REPLY_MARKER}`,
          created_at: '2027-01-01T10:10:00Z',
        },
      ],
    }),
    null
  );

  // 4. Owner comments /merge after bot reply -> actionable 'merge'
  const mergeRes = extractActionablePrComments({
    pr,
    ownerLogin: 'teruhisa',
    issueComments: [
      {
        id: 4,
        user: { login: 'teruhisa' },
        body: `Updated & redeployed Preview!\n${BOT_REPLY_MARKER}`,
        created_at: '2027-01-01T10:10:00Z',
      },
      {
        id: 5,
        user: { login: 'teruhisa' },
        body: '/merge',
        created_at: '2027-01-01T10:12:00Z',
      },
    ],
  });
  assert.ok(mergeRes);
  assert.equal(mergeRes.action, 'merge');
  assert.equal(mergeRes.comments.length, 1);
});
