import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activateChoiceHint,
  activateHint,
  advanceToNextItem,
  createInitialAppState,
  giveUpCurrentItem,
  isReadingNearMissFeedback,
  submitReadingAnswer,
  submitWritingAttempt,
} from '../../src/domain/sessionEngine.js';
import { applyCommand } from '../../src/domain/commandDispatcher.js';
import { buildSduiPayload } from '../../src/domain/sduiPresenter.js';
import { hydrateLearnerState } from '../../src/domain/stateHydrator.js';
import { renderRewardsHubDrawer } from '../../public/js/rewardsHubDrawer.js';
import { renderHanamaruStampMarkup } from '../../public/js/hanamaruStamp.js';
import { renderChubbyCatSvg, renderRedWhiteCorgiSvg } from '../../public/js/companionMascot.js';
import {
  FEEDBACK_STAGE_META,
  formatRegionSummary,
  localizeFeedbackErrorJa,
} from '../../public/js/feedbackOverlay.js';
import { localizeErrorMessageJa } from '../../public/js/uiErrorMessages.js';

const FORBIDDEN_UI_ENGLISH_RE =
  /\b(Session Complete|Nice Effort|Ready to Try|Tap to pet|Finished \d|Reading|Writing|Coins Earned|Learning Streak|Clean Recalls|Hints Used|Give-Ups|Skipped|Practice List|Parent Hub|Parent Mode|Parent Approval|Parent Only|Unlock|Redeem|Defaults|Select Grade|Available Coins|Redemption History|Studied|Previous month|Next month|Auto-furigana|Hint \(English\)|Hint \(4 Choices\)|hanamaru|Chubby Cat|Red (?:and|&) White Corgi)\b/i;

test('FB-011: SDUI emits natural Japanese UI labels and completion summaries across all session types', () => {
  // Active Grade 1 Reading
  const initRead = buildSduiPayload(createInitialAppState({ grade: 1, sessionOrder: 'reading_first' }));
  assert.equal(initRead.card.sentence.furiganaRuleLabelJa, '1年生より上の かんじに ふりがなが つくよ（文部科学省 2020）');
  assert.equal(initRead.card.hint.buttonLabelJa, 'えいごヒント');
  assert.equal(initRead.card.readingExercise.choiceHintButtonLabelJa, '4たくヒント');

  const hinted = buildSduiPayload(
    applyCommand(
      applyCommand(createInitialAppState({ grade: 1, sessionOrder: 'reading_first' }), 'activate_hint'),
      'activate_choice_hint'
    )
  );
  assert.equal(hinted.card.hint.buttonLabelJa, 'えいごヒント ひょうじ中');
  assert.equal(hinted.card.readingExercise.choiceHintButtonLabelJa, '4たくヒント ひょうじ中');

  // Writing grid description
  const initWrite = buildSduiPayload(createInitialAppState({ grade: 1, mode: 'writing' }));
  assert.equal(initWrite.card.writingExercise.gridSpec.descriptionJa, '1もじごとの 4×4 てんせんマス');

  // Chained curriculum summary preserves dynamic overlap count & uses 字 counter
  let chained = createInitialAppState({ grade: 1, sessionOrder: 'reading_first' });
  while (!chained.session.finished) {
    chained = giveUpCurrentItem(chained);
    chained = advanceToNextItem(chained);
  }
  const chainedPayload = buildSduiPayload(chained);
  assert.equal(chainedPayload.splitInfo.overlapCount, 0);
  assert.equal(
    chainedPayload.sessionProgress.completionSummaryJa,
    `1年生のもんだい 全12もん（読み 6もん ＋ 書き 6もん・かんじ かさなり ${chainedPayload.splitInfo.overlapCount}字）かんりょう！`
  );
  assert.equal(
    chainedPayload.sessionProgress.completionSummaryJaAnnotated,
    `1年生のもんだい {全|ぜん}12もん（{読|よ}み 6もん ＋ {書|か}き 6もん・かんじ かさなり ${chainedPayload.splitInfo.overlapCount}{字|じ}）かんりょう！`
  );
  assert.equal(FORBIDDEN_UI_ENGLISH_RE.test(chainedPayload.sessionProgress.completionSummaryJa), false);

  // Single reading curriculum summary
  let single = createInitialAppState({ grade: 2, mode: 'reading' });
  while (!single.session.finished) {
    const exp = buildSduiPayload(single).card.readingExercise.expectedReading;
    single = submitReadingAnswer(single, exp);
    single = advanceToNextItem(single);
  }
  const singlePayload = buildSduiPayload(single);
  assert.equal(singlePayload.sessionProgress.completionSummaryJa, '2年生の読みもんだい 全12もん かんりょう！');
  assert.equal(FORBIDDEN_UI_ENGLISH_RE.test(singlePayload.sessionProgress.completionSummaryJa), false);

  // Reinforcement chained summary
  let reinfSeed = createInitialAppState({ grade: 1, mode: 'reading' });
  reinfSeed = giveUpCurrentItem(reinfSeed);
  const reinfWriteSeed = applyCommand(reinfSeed, 'set_mode', { mode: 'writing' });
  const reinfBothState = applyCommand(giveUpCurrentItem(reinfWriteSeed), 'start_reinforcement', {
    mode: 'chained',
    scope: 'all',
  });
  const reinfBothPayload = buildSduiPayload(reinfBothState);
  assert.equal(
    reinfBothPayload.sessionProgress.completionSummaryJa,
    'れんしゅうリスト 全2もん（読み 1もん ＋ 書き 1もん）かんりょう！'
  );

  // Previous-session review summary
  const prevRevState = applyCommand(chained, 'start_previous_review');
  const prevRevPayload = buildSduiPayload(prevRevState);
  assert.equal(
    prevRevPayload.sessionProgress.completionSummaryJa,
    'まえの れんしゅう 全12もんが おわったよ！'
  );
});

test('FB-011: Hanamaru stamp, companion SVGs, Parent Hub tabs, and feedback overlay labels are Japanese-only', () => {
  const stampHtml = renderHanamaruStampMarkup({
    type: 'hanamaru',
    labelJa: 'はなまる',
    labelEn: 'hanamaru',
    variant: 'hanamaru',
    tier: 'hanamaru',
  });
  const stampText = stampHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const stampAttrs = [...stampHtml.matchAll(/(?:aria-label|title|placeholder)="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(FORBIDDEN_UI_ENGLISH_RE.test(stampText), false);
  for (const attr of stampAttrs) {
    assert.equal(FORBIDDEN_UI_ENGLISH_RE.test(attr), false, `Stamp attr leaked English: "${attr}"`);
  }
  assert.match(stampHtml, /はなまる/);

  const catSvg = renderChubbyCatSvg('celebrate');
  const corgiSvg = renderRedWhiteCorgiSvg('study');
  assert.match(catSvg, /aria-label="ぽっちゃりねこ"/);
  assert.match(corgiSvg, /aria-label="あかしろコーギー"/);
  const catText = catSvg.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').trim();
  const corgiText = corgiSvg.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').trim();
  assert.equal(FORBIDDEN_UI_ENGLISH_RE.test(catText), false);
  assert.equal(FORBIDDEN_UI_ENGLISH_RE.test(corgiText), false);

  const payload = buildSduiPayload(createInitialAppState({ grade: 1, mode: 'reading' }));
  for (const activeTab of ['rewards', 'calendar', 'grade']) {
    for (const parentUnlocked of [false, true]) {
      const html = renderRewardsHubDrawer(payload, { open: true, activeTab, parentUnlocked });
      const textOnly = html
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      assert.equal(
        FORBIDDEN_UI_ENGLISH_RE.test(textOnly),
        false,
        `Parent Hub (${activeTab}, unlocked=${parentUnlocked}) leaked English copy: ${textOnly.match(FORBIDDEN_UI_ENGLISH_RE)?.[0]}`
      );
      const attrs = [...html.matchAll(/(?:aria-label|title|placeholder)="([^"]+)"/g)].map((m) => m[1]);
      for (const attr of attrs) {
        assert.equal(
          FORBIDDEN_UI_ENGLISH_RE.test(attr),
          false,
          `Parent Hub attr leaked English copy: "${attr}"`
        );
      }
    }
  }

  // Feedback overlay status keys remain unchanged while display labels are Japanese
  assert.deepEqual(Object.keys(FEEDBACK_STAGE_META), [
    'queued',
    'dispatching',
    'implementing',
    'egm_review',
    'verifying',
    'published',
    'failed',
  ]);
  for (const meta of Object.values(FEEDBACK_STAGE_META)) {
    assert.match(meta.label, /[\u3040-\u30ff\u4e00-\u9faf]/);
    assert.equal(/[A-Za-z]/.test(meta.label), false);
  }
  assert.equal(formatRegionSummary(null), '選択した範囲');
  assert.match(formatRegionSummary({ width: 100, height: 50, elements: [{}] }), /範囲・1個の要素/);
});

test('FB-011 EGM: localizeErrorMessageJa and localizeFeedbackErrorJa localize known, mixed, HTTP, and network errors', () => {
  // App command error localizer (including mixed English prefix + Japanese input)
  assert.equal(localizeErrorMessageJa('Unknown command: かんじ'), 'この操作はできません。');
  assert.equal(localizeErrorMessageJa('Grade must be an integer between 1 and 6'), '学年は 1〜6 の整数でえらんでください。');
  assert.equal(localizeErrorMessageJa('Not enough coins (need 50, have 10).'), 'コインが足りません（必要：50まい・いま：10まい）。');
  assert.equal(localizeErrorMessageJa('Reward catalog is full (max 24 items).'), 'ごほうびの登録上限（最大24こ）にたっしています。');
  assert.equal(localizeErrorMessageJa('Reward title is required.'), 'ごほうびのなまえを入力してください。');
  assert.equal(localizeErrorMessageJa('Something unexpected failed'), 'うまく できませんでした。もういちど ためしてください。');
  assert.equal(localizeErrorMessageJa('すでに日本語のエラーです。'), 'すでに日本語のエラーです。');
  assert.equal(localizeErrorMessageJa(''), 'うまく できませんでした。もういちど ためしてください。');

  // Feedback API error localizer
  assert.equal(
    localizeFeedbackErrorJa(new Error('Cross-site requests to feedback endpoints are forbidden')),
    '外部サイトからのリクエストは許可されていません。'
  );
  assert.equal(
    localizeFeedbackErrorJa('Missing or invalid X-Feedback-Token'),
    '認証トークンが無効です。ページを再読み込みしてもう一度お試しください。'
  );
  assert.equal(
    localizeFeedbackErrorJa('Content-Type must be application/json'),
    '送信データの形式（JSON）が正しくありません。'
  );
  assert.equal(
    localizeFeedbackErrorJa('Request body too large'),
    '送信データが大きすぎます。内容を短くしてもう一度お試しください。'
  );
  assert.equal(localizeFeedbackErrorJa('Invalid JSON payload'), '送信データの形式が正しくありません。');
  assert.equal(localizeFeedbackErrorJa('Feedback item \'FB-999\' not found'), '対象のフィードバックが見つかりませんでした。');
  assert.equal(localizeFeedbackErrorJa('HTTP 403'), 'アクセスが許可されませんでした（403）。ページを再読み込みしてお試しください。');
  assert.equal(localizeFeedbackErrorJa('HTTP 502'), 'サーバーエラーが発生しました（502）。少し待ってからもう一度お試しください。');
  assert.equal(
    localizeFeedbackErrorJa(new TypeError('Failed to fetch')),
    'ネットワークエラーが発生しました。接続を確認してもう一度お試しください。'
  );
  assert.equal(
    localizeFeedbackErrorJa('Unknown server failure'),
    'つうしんエラーが はっせいしました。もういちど ためしてください。'
  );
});

test('FB-011 EGM: nearMiss reading feedback survives activateHint, activateChoiceHint, and hydrateLearnerState', () => {
  const init = createInitialAppState({ grade: 1, mode: 'reading' }); // g1-01 がっこう
  const near = submitReadingAnswer(init, 'gakko');
  assert.equal(near.session.attempt.status, 'incorrect');
  assert.equal(isReadingNearMissFeedback(near.session.attempt.feedbackJa), true);
  assert.match(near.session.attempt.feedbackJa, /^すごくおしい！/);
  assert.match(near.session.attempt.feedbackJaAnnotated, /^すごくおしい！/);

  // English Hint after near-miss preserves near-miss prefix & updates suggested hint
  const withEng = activateHint(near);
  assert.match(withEng.session.attempt.feedbackJa, /^すごくおしい！/);
  assert.match(withEng.session.attempt.feedbackJaAnnotated, /^すごくおしい！/);
  assert.match(withEng.session.attempt.feedbackJa, /4択ヒント/);
  assert.equal(withEng.session.attempt.feedbackJa.includes('英語ヒント'), false);

  // 4-Choice Hint after English Hint preserves near-miss prefix & suggests こたえをみる
  const withBoth = activateChoiceHint(withEng);
  assert.match(withBoth.session.attempt.feedbackJa, /^すごくおしい！/);
  assert.match(withBoth.session.attempt.feedbackJaAnnotated, /^すごくおしい！/);
  assert.match(withBoth.session.attempt.feedbackJa, /「こたえをみる」/);

  // Hydrating legacy persisted state (without any nearMiss boolean) preserves nearMiss
  const hydrated = hydrateLearnerState(withBoth);
  assert.match(hydrated.session.attempt.feedbackJa, /^すごくおしい！/);
  assert.match(hydrated.session.attempt.feedbackJaAnnotated, /^すごくおしい！/);
  assert.match(hydrated.session.attempt.feedbackJa, /「こたえをみる」/);
});

test('FB-011 EGM: blank-writing guard updates feedbackJaAnnotated after a prior incorrect writing attempt', () => {
  const init = createInitialAppState({ grade: 1, mode: 'writing' }); // g1-01 学校 (2 boxes)
  const slash = [[{ x: 10, y: 10 }, { x: 90, y: 90 }]];
  const wrong = submitWritingAttempt(init, { boxStrokes: [slash, slash] });
  assert.equal(wrong.session.attempt.status, 'incorrect');
  assert.match(wrong.session.attempt.feedbackJaAnnotated, /おしい！/);

  const blankAfterWrong = submitWritingAttempt(wrong, { boxStrokes: [slash, []] });
  assert.equal(blankAfterWrong.session.attempt.feedbackJa, 'すべてのマスに書いてからチェックしよう！');
  assert.equal(
    blankAfterWrong.session.attempt.feedbackJaAnnotated,
    'すべてのマスに{書|か}いてからチェックしよう！'
  );
  assert.equal(
    buildSduiPayload(blankAfterWrong).card.attempt.feedbackJaAnnotated,
    'すべてのマスに{書|か}いてからチェックしよう！'
  );
});
