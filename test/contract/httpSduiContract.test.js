import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createAppServer, parseRequestUrl, readJsonBody } from '../../src/server/createAppServer.js';
import { FeedbackStore } from '../../src/server/feedbackStore.js';
import { FeedbackDispatcher } from '../../src/server/feedbackDispatcher.js';
import { DEFAULT_DESIGN_CANDIDATE_SLUG } from '../../src/data/designCandidates.js';
import { getStrokeDataForChar } from '../../src/domain/curriculum.js';
import { parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';

async function startTempServer({
  initialDesignSelection = null,
  feedbackStore = null,
  feedbackDispatcher = null,
  buildId = 'test-build-1',
  onPublishReload = null,
} = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-contract-'));
  if (initialDesignSelection !== null) {
    fs.writeFileSync(
      path.join(tmpDir, 'design-selection.json'),
      JSON.stringify(initialDesignSelection, null, 2),
      'utf8'
    );
  }
  const fbStore = feedbackStore || new FeedbackStore(tmpDir);
  const fbDispatcher =
    feedbackDispatcher ||
    new FeedbackDispatcher({
      store: fbStore,
      workspaceDir: tmpDir,
      getAppBaseUrl: () => 'http://127.0.0.1:0',
      env: {},
    });
  const { server } = createAppServer({
    dataDir: tmpDir,
    feedbackStore: fbStore,
    feedbackDispatcher: fbDispatcher,
    buildId,
    onPublishReload,
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    tmpDir,
    feedbackStore: fbStore,
    feedbackDispatcher: fbDispatcher,
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('HTTP & stateless uibuilder.v1 SDUI contract, static allowlist security, and design-selection persistence', async () => {
  const srv = await startTempServer();
  try {
    // 1. Health & dataset verification
    const health = await (await fetch(`${srv.baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.dataset.totalElementaryKanji, 1026);

    // 2. HTML routes return 200 with required DOM markers & chosen finalist body attribute (QA-008)
    const mainHtml = await (await fetch(`${srv.baseUrl}/`)).text();
    assert.match(mainHtml, /data-testid="kanji-app-root"/);
    assert.match(mainHtml, /<body data-design="pencil-workbench" data-hand="right">/);
    // QA-020: Viewport meta must preserve pinch-zoom accessibility (no user-scalable=no or maximum-scale=1)
    const viewportMetaMatch = mainHtml.match(/<meta\s+name="viewport"\s+content="([^"]+)"\s*\/?>/i);
    assert.ok(viewportMetaMatch, 'QA-020: Main HTML must include a viewport meta tag');
    assert.doesNotMatch(
      viewportMetaMatch[1],
      /user-scalable\s*=\s*no/i,
      'QA-020: Viewport meta must not contain user-scalable=no'
    );
    assert.doesNotMatch(
      viewportMetaMatch[1],
      /maximum-scale\s*=\s*1(?:\.0+)?\b/i,
      'QA-020: Viewport meta must not contain maximum-scale=1'
    );
    assert.equal(mainHtml.includes('user-scalable=no'), false);
    assert.equal(mainHtml.includes('maximum-scale=1'), false);
    const protoHtml = await (await fetch(`${srv.baseUrl}/prototypes`)).text();
    assert.match(protoHtml, /data-testid="prototypes-studio-root"/);

    // 2b. Static allowlist & strict 404 blocking for server/data/dotfiles/traversal
    const allowedDomainRes = await fetch(`${srv.baseUrl}/src/domain/curriculum.js`);
    assert.equal(allowedDomainRes.status, 200);
    assert.match(allowedDomainRes.headers.get('content-type') || '', /javascript/);

    const allowedDataRes = await fetch(`${srv.baseUrl}/src/data/mextGrades.js`);
    assert.equal(allowedDataRes.status, 200);
    assert.match(allowedDataRes.headers.get('content-type') || '', /javascript/);

    for (const blockedPath of [
      '/src/server/main.js',
      '/src/server/createAppServer.js',
      '/src/server/stateStore.js',
      '/data/design-selection.json',
      '/data/learner-state.json',
      '/src/data/mextGrades.json',
      '/src/domain/%2e%2e/server/main.js',
      '/.env',
    ]) {
      const res = await fetch(`${srv.baseUrl}${blockedPath}`);
      assert.equal(res.status, 404, `Expected 404 for blocked path: ${blockedPath}`);
    }

    // 3. Initial stateless SDUI schema check (returns clientState)
    const initial = await (await fetch(`${srv.baseUrl}/api/state`)).json();
    assert.equal(initial.schemaVersion, 'uibuilder.v1');
    assert.equal(initial.designCandidate.slug, DEFAULT_DESIGN_CANDIDATE_SLUG);
    assert.equal(initial.clientState.designCandidate, DEFAULT_DESIGN_CANDIDATE_SLUG);
    assert.equal(initial.grades.length, 6);
    assert.equal(initial.preferences.grade, 1);
    assert.equal(initial.preferences.mode, 'reading');
    assert.ok(initial.card.sentence.stats.outOfGradeCount >= 1);
    assert.equal(initial.card.readingExercise.choiceHintVisible, false);
    assert.equal(initial.card.readingExercise.choiceHintButtonLabel, 'Hint (4 Choices)');
    assert.deepEqual(initial.card.readingExercise.choices, []);
    assert.ok(initial.clientState && initial.clientState.session);

    let clientState = initial.clientState;

    // 4. Reject middle-school grade (Grade 7) for MVP
    const badGradeRes = await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: clientState, command: 'select_grade', payload: { grade: 7 } }),
    });
    assert.equal(badGradeRes.status, 400);

    // 5a. 4-Choice Hint Mode in Reading reveals 4 choices & adds to Learning Bank independently of English Hint
    const choiceHinted = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: clientState, command: 'activate_choice_hint' }),
      })
    ).json();
    clientState = choiceHinted.clientState;
    assert.equal(choiceHinted.card.readingExercise.choiceHintVisible, true);
    assert.equal(choiceHinted.card.readingExercise.choiceHintButtonLabel, '4-Choice Hint Shown');
    assert.equal(choiceHinted.card.readingExercise.choices.length, 4);
    assert.equal(choiceHinted.card.hint.visible, false);
    assert.equal(choiceHinted.learningBank.allGrades.readingCount, 1);
    assert.equal(choiceHinted.learningBank.entries[0].hintCount, 1);

    // 5b. English Hint Mode in Reading works independently alongside 4-Choice Hint without double-counting hintCount
    const hinted = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: clientState, command: 'activate_hint' }),
      })
    ).json();
    clientState = hinted.clientState;
    assert.equal(hinted.card.hint.visible, true);
    assert.ok(hinted.card.hint.sentenceEn.length > 5);
    assert.equal(hinted.card.readingExercise.choiceHintVisible, true);
    assert.equal(hinted.learningBank.allGrades.readingCount, 1);
    assert.equal(hinted.learningBank.entries[0].hintCount, 1);

    // Verify server itself remains strictly stateless (fresh GET /api/state has 0 bank entries)
    const freshCheck = await (await fetch(`${srv.baseUrl}/api/state`)).json();
    assert.equal(freshCheck.learningBank.allGrades.readingCount, 0);

    // 6. Switch to Writing Mode -> verify 4x4 dotted square grid spec, KanjiVG strokes & showTeacherOverlay=false before grading
    const writing = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: clientState, command: 'set_mode', payload: { mode: 'writing' } }),
      })
    ).json();
    clientState = writing.clientState;
    assert.equal(writing.card.mode, 'writing');
    assert.equal(writing.card.writingExercise.gridSpec.subdivisions, 4);
    assert.equal(writing.card.writingExercise.gridSpec.lineStyle, 'dotted');
    assert.equal(writing.card.writingExercise.boxes.length, 2); // 学校 -> 2 boxes
    assert.equal(
      writing.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === false),
      true,
      'QA-003: showTeacherOverlay must be false before grading or Give Up'
    );

    // 7. Give Up in Writing -> shows Stroke-by-Stroke order demo, enables showTeacherOverlay & logs to Learning Bank
    const gaveUp = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: clientState, command: 'give_up' }),
      })
    ).json();
    clientState = gaveUp.clientState;
    assert.equal(gaveUp.card.writingExercise.showStrokeOrderDemo, true);
    assert.equal(
      gaveUp.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === true),
      true,
      'QA-003: showTeacherOverlay must be true after Give Up'
    );
    assert.equal(gaveUp.card.hint.visible, true);
    assert.equal(gaveUp.learningBank.allGrades.writingCount, 1);

    // 8. Next writing item -> verify showTeacherOverlay resets to false, then becomes true on BOTH incorrect and correct submit_writing
    const nextRes = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: clientState, command: 'next_item' }),
      })
    ).json();
    clientState = nextRes.clientState;
    assert.equal(
      nextRes.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === false),
      true,
      'QA-003: showTeacherOverlay must reset to false on next writing card'
    );

    // 8a. QA-019: Blank boxes on submit_writing keep status='pending', do NOT leak writingResult, do NOT penalize Learning Bank, and do NOT spoil kanji
    const blankWritten = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: clientState,
          command: 'submit_writing',
          payload: { boxStrokes: [[], []] },
        }),
      })
    ).json();
    clientState = blankWritten.clientState;
    assert.equal(blankWritten.card.attempt.status, 'pending');
    assert.equal(blankWritten.clientState.session.attempt.writingResult, null, 'QA-019: Blank submit must NOT leak ungraded writingResult');
    assert.equal(blankWritten.card.writingExercise.boxes.every((b) => b.evaluation === null), true);
    assert.equal(blankWritten.learningBank.allGrades.writingCount, 1, 'QA-019: Blank writing submit must NOT add item to Learning Bank');
    assert.match(blankWritten.card.attempt.feedbackEn, /every character box/i);
    assert.equal(
      blankWritten.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === false),
      true,
      'QA-003/QA-019: Blank boxes must NOT show teacher overlay before learner draws any strokes'
    );

    // 8b. QA-019: Partial strokes (box 0 drawn, box 1 blank) keep status='pending', do NOT leak writingResult, do NOT penalize Learning Bank, and do NOT reveal overlay
    const partialWritten = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: clientState,
          command: 'submit_writing',
          payload: {
            boxStrokes: [[[{ x: 20, y: 20 }, { x: 40, y: 40 }]], []],
          },
        }),
      })
    ).json();
    clientState = partialWritten.clientState;
    assert.equal(partialWritten.card.attempt.status, 'pending');
    assert.equal(partialWritten.clientState.session.attempt.writingResult, null, 'QA-019: Partial submit must NOT leak ungraded writingResult');
    assert.equal(partialWritten.card.writingExercise.boxes.every((b) => b.evaluation === null), true);
    assert.equal(partialWritten.learningBank.allGrades.writingCount, 1, 'QA-019: Partial writing submit must NOT add item to Learning Bank');
    assert.equal(partialWritten.card.writingExercise.boxes[0].showTeacherOverlay, false);
    assert.equal(partialWritten.card.writingExercise.boxes[1].showTeacherOverlay, false);

    // 8c. KID-03 & QA-019: Try 1 fail keeps showTeacherOverlay=false (visual feedback only), Try 2 fail unlocks showTeacherOverlay=true
    const wrongWritten = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: clientState,
          command: 'submit_writing',
          payload: {
            boxStrokes: [
              [[{ x: 20, y: 20 }, { x: 40, y: 40 }]],
              [[{ x: 20, y: 20 }, { x: 40, y: 40 }]],
            ],
            selfApproved: true,
          },
        }),
      })
    ).json();
    clientState = wrongWritten.clientState;
    assert.equal(wrongWritten.card.attempt.status, 'incorrect', 'QA-019: selfApproved:true on pending must NOT bypass evaluation');
    assert.equal(wrongWritten.clientState.session.attempt.writingResult.selfApproved, false);
    assert.equal(wrongWritten.card.writingExercise.showStrokeOrderDemo, true, 'Wrong writing attempt must automatically open stroke-order demo');
    assert.equal(wrongWritten.learningBank.allGrades.writingCount, 2);
    assert.equal(
      wrongWritten.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === false),
      true,
      'KID-03: showTeacherOverlay must stay false after Try 1 fail (2 tries before revealing)'
    );

    const wrongWrittenTry2 = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: clientState,
          command: 'submit_writing',
          payload: {
            boxStrokes: [
              [[{ x: 20, y: 20 }, { x: 40, y: 40 }]],
              [[{ x: 20, y: 20 }, { x: 40, y: 40 }]],
            ],
          },
        }),
      })
    ).json();
    clientState = wrongWrittenTry2.clientState;
    assert.equal(wrongWrittenTry2.card.attempt.status, 'incorrect');
    assert.equal(
      wrongWrittenTry2.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === true),
      true,
      'KID-03: showTeacherOverlay must unlock after 2 failed writing attempts'
    );

    // 8d. Correct writing attempt after retry -> logs lastReason='correct_after_retry' (NOT 'hint_used') & keeps showTeacherOverlay=true
    const strokes0 = getStrokeDataForChar('先').strokes.map((s) => parseSvgPathToPoints(s.d));
    const strokes1 = getStrokeDataForChar('生').strokes.map((s) => parseSvgPathToPoints(s.d));
    const written = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: clientState,
          command: 'submit_writing',
          payload: { boxStrokes: [strokes0, strokes1] },
        }),
      })
    ).json();
    assert.equal(written.card.attempt.status, 'correct');
    assert.equal(written.card.writingExercise.showStrokeOrderDemo, false, 'Correct retry must clear stroke-order demo cleanly');
    const retryBankEntry = written.learningBank.entries.find((e) => e.key === 'writing:g1-02');
    assert.ok(retryBankEntry);
    assert.equal(retryBankEntry.lastReason, 'correct_after_retry', 'QA-019: Retry-then-correct must log correct_after_retry, not hint_used');
    assert.equal(retryBankEntry.hintCount, 0);
    assert.equal(written.card.attempt.feedbackJa.includes('はなまる'), false);
    assert.match(written.card.attempt.feedbackEn, /Learning Bank/i);
    assert.equal(
      written.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === true),
      true,
      'QA-003: showTeacherOverlay must be true after correct submit_writing'
    );

    // 9. KanjiVG stroke endpoint
    const strokeRes = await (await fetch(`${srv.baseUrl}/api/kanji-strokes/${encodeURIComponent('学')}`)).json();
    assert.equal(strokeRes.char, '学');
    assert.equal(strokeRes.strokeCount, 8);

    // 10. 10->3 Design Candidates & Inline Selection Persistence
    const candidates = await (await fetch(`${srv.baseUrl}/api/design-candidates`)).json();
    assert.equal(candidates.allCandidates.length, 10);
    assert.equal(candidates.topThree.length, 3);

    const selRes = await (
      await fetch(`${srv.baseUrl}/api/design-selection`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ candidateSlug: 'pencil-workbench', notes: 'Great Apple Pencil split layout!' }),
      })
    ).json();
    assert.equal(selRes.ok, true);
    assert.equal(selRes.selection.candidateSlug, 'pencil-workbench');
    assert.equal(selRes.sdui.designCandidate.slug, 'pencil-workbench');

    // Verify design-selection.json IS persisted cleanly to disk
    const persisted = JSON.parse(fs.readFileSync(path.join(srv.tmpDir, 'design-selection.json'), 'utf8'));
    assert.equal(persisted.candidateSlug, 'pencil-workbench');

    // Verify learner-state.json is NEVER created on disk!
    assert.equal(fs.existsSync(path.join(srv.tmpDir, 'learner-state.json')), false);
  } finally {
    await srv.close();
  }
});

test('QA-008: Fresh startup boots as pencil-workbench on empty dataDir or pencil-workbench selection, and honors explicit bento-garden override', async () => {
  // 1. Empty dataDir -> defaults to pencil-workbench across /api/state, /api/design-candidates, and /api/command
  const emptySrv = await startTempServer();
  try {
    const state = await (await fetch(`${emptySrv.baseUrl}/api/state`)).json();
    assert.equal(state.designCandidate.slug, 'pencil-workbench');
    assert.equal(state.clientState.designCandidate, 'pencil-workbench');

    const candidates = await (await fetch(`${emptySrv.baseUrl}/api/design-candidates`)).json();
    assert.equal(candidates.activeDesignSlug, 'pencil-workbench');
    assert.equal(candidates.savedSelection, null);

    const cmdRes = await (
      await fetch(`${emptySrv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'select_grade', payload: { grade: 2 } }),
      })
    ).json();
    assert.equal(cmdRes.designCandidate.slug, 'pencil-workbench');
    assert.equal(cmdRes.clientState.designCandidate, 'pencil-workbench');
  } finally {
    await emptySrv.close();
  }

  // 2. Explicit design-selection.json with pencil-workbench -> boots as pencil-workbench
  const pencilSrv = await startTempServer({
    initialDesignSelection: {
      candidateSlug: 'pencil-workbench',
      notes: 'Selected finalist B',
      selectedAt: '2026-12-29T05:40:22.003Z',
    },
  });
  try {
    const state = await (await fetch(`${pencilSrv.baseUrl}/api/state`)).json();
    assert.equal(state.designCandidate.slug, 'pencil-workbench');
    assert.equal(state.clientState.designCandidate, 'pencil-workbench');

    const candidates = await (await fetch(`${pencilSrv.baseUrl}/api/design-candidates`)).json();
    assert.equal(candidates.activeDesignSlug, 'pencil-workbench');
    assert.equal(candidates.savedSelection.candidateSlug, 'pencil-workbench');
  } finally {
    await pencilSrv.close();
  }

  // 3. Explicit design-selection.json with bento-garden -> overrides to bento-garden everywhere
  const bentoSrv = await startTempServer({
    initialDesignSelection: {
      candidateSlug: 'bento-garden',
      notes: 'Garden override test',
      selectedAt: '2026-12-29T06:00:00.000Z',
    },
  });
  try {
    const state = await (await fetch(`${bentoSrv.baseUrl}/api/state`)).json();
    assert.equal(state.designCandidate.slug, 'bento-garden');
    assert.equal(state.clientState.designCandidate, 'bento-garden');

    const candidates = await (await fetch(`${bentoSrv.baseUrl}/api/design-candidates`)).json();
    assert.equal(candidates.activeDesignSlug, 'bento-garden');
    assert.equal(candidates.savedSelection.candidateSlug, 'bento-garden');

    const cmdRes = await (
      await fetch(`${bentoSrv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'select_grade', payload: { grade: 3 } }),
      })
    ).json();
    assert.equal(cmdRes.designCandidate.slug, 'bento-garden');
    assert.equal(cmdRes.clientState.designCandidate, 'bento-garden');
  } finally {
    await bentoSrv.close();
  }
});

test('QA-014: malformed percent-encoding, non-object command payload, and malformed boxStrokes never return HTTP 500 or null/NaN scores', async () => {
  const srv = await startTempServer();
  try {
    // 1. Malformed percent-encoding on /api/kanji-strokes/:char -> HTTP 400 (NOT 500)
    const badEncodeRes = await fetch(`${srv.baseUrl}/api/kanji-strokes/%E0%A4%A`);
    assert.equal(badEncodeRes.status, 400);
    const badEncodeBody = await badEncodeRes.json();
    assert.equal(badEncodeBody.error, 'Invalid kanji character encoding');

    // 2. Non-plain-object payload on POST /api/command -> HTTP 400 cleanly (NOT 500)
    for (const badPayload of [null, [], 'not-an-object', 42]) {
      const badPayloadRes = await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'submit_writing', payload: badPayload }),
      });
      assert.equal(badPayloadRes.status, 400, `Expected HTTP 400 for payload=${JSON.stringify(badPayload)}`);
      const errBody = await badPayloadRes.json();
      assert.equal(typeof errBody.error, 'string');
    }

    // Enter writing mode for submit_writing contract checks
    const writingInitRes = await fetch(`${srv.baseUrl}/api/state?grade=1&mode=writing`);
    assert.equal(writingInitRes.status, 200);
    const writingInit = await writingInitRes.json();
    const writingState = writingInit.clientState;

    const malformedBoxCases = [
      { label: '[[[null, null]]]', boxStrokes: [[[null, null]]] },
      { label: '[[[{}, {}]]]', boxStrokes: [[[{}, {}]]] },
      { label: '[[[{ x: NaN, y: 10 }, { x: 20, y: 30 }]]]', boxStrokes: [[[{ x: NaN, y: 10 }, { x: 20, y: 30 }]]] },
      {
        label: '[[[{ x: NaN, y: Infinity }, { x: "1", y: 2 }]]]',
        boxStrokes: [[[{ x: NaN, y: Infinity }, { x: '1', y: 2 }]]],
      },
      { label: '"not-an-array"', boxStrokes: 'not-an-array' },
      { label: 'null', boxStrokes: null },
    ];

    for (const { label, boxStrokes } of malformedBoxCases) {
      const res = await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: writingState,
          command: 'submit_writing',
          payload: { boxStrokes },
        }),
      });
      assert.equal(res.status, 200, `Expected HTTP 200 for boxStrokes=${label}`);

      const rawText = await res.text();
      assert.equal(rawText.includes('NaN'), false, `Serialized response must not contain NaN for ${label}`);

      const data = JSON.parse(rawText);
      assert.equal(data.card.attempt.status, 'pending', `Expected status=pending for empty/malformed ${label}`);
      assert.equal(data.clientState.session.attempt.writingResult, null, `Expected writingResult=null (no leak) for ${label}`);
      assert.equal(data.learningBank.allGrades.activeCount, 0, `Expected zero Learning Bank penalty for ${label}`);
      for (const sduiBox of data.card.writingExercise.boxes) {
        assert.equal(sduiBox.evaluation, null);
      }
    }

    // Mixed malformed + valid strokes across all boxes -> graded cleanly with finite integer scores and zero null/NaN
    const validLine = [{ x: 20, y: 20 }, { x: 40, y: 40 }];
    const mixedRes = await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: writingState,
        command: 'submit_writing',
        payload: {
          boxStrokes: [
            [[null, null], [{ x: NaN, y: Infinity }, { x: '1', y: 2 }], validLine],
            [[{}, {}], validLine],
          ],
        },
      }),
    });
    assert.equal(mixedRes.status, 200);
    const mixedRaw = await mixedRes.text();
    assert.equal(mixedRaw.includes('NaN'), false);
    const mixedData = JSON.parse(mixedRaw);
    const mixedResult = mixedData.clientState.session.attempt.writingResult;
    assert.ok(mixedResult);
    assert.equal(Number.isInteger(mixedResult.averageScore), true);
    for (const box of mixedResult.boxes) {
      assert.equal(Number.isInteger(box.score), true);
    }
    for (const sduiBox of mixedData.card.writingExercise.boxes) {
      assert.equal(Number.isInteger(sduiBox.evaluation.score), true);
    }
    const serializedMixed = JSON.stringify(mixedResult);
    assert.equal(serializedMixed.includes('null'), false);
    assert.equal(serializedMixed.includes('NaN'), false);
  } finally {
    await srv.close();
  }
});

test('QA-023: GET /api/kanji-strokes/:char returns HTTP 404 valid JSON for Object.prototype property names', async () => {
  const srv = await startTempServer();
  try {
    const protoKeys = ['toString', 'valueOf', 'constructor', 'hasOwnProperty', '__proto__'];
    for (const key of protoKeys) {
      const res = await fetch(`${srv.baseUrl}/api/kanji-strokes/${encodeURIComponent(key)}`);
      assert.equal(res.status, 404, `Expected HTTP 404 for /api/kanji-strokes/${key}`);
      assert.match(res.headers.get('content-type') || '', /application\/json/);
      const raw = await res.text();
      assert.ok(raw.length > 0, `Expected non-empty JSON body for /api/kanji-strokes/${key}`);
      const body = JSON.parse(raw);
      assert.equal(typeof body.error, 'string');
      assert.match(body.error, /No stroke data found/);
    }

    // Valid kanji lookup still returns HTTP 200 valid JSON
    const validRes = await fetch(`${srv.baseUrl}/api/kanji-strokes/${encodeURIComponent('山')}`);
    assert.equal(validRes.status, 200);
    const validBody = await validRes.json();
    assert.equal(validBody.char, '山');
    assert.equal(validBody.strokeCount, 3);
  } finally {
    await srv.close();
  }
});

test('QA-024: Corrupted/eliminated design-selection.json sanitizes cleanly and non-string notes never coerce to [object Object]', async () => {
  // 1. Corrupted or eliminated design-selection.json payloads must return savedSelection: null
  //    and activeDesignSlug: DEFAULT_DESIGN_CANDIDATE_SLUG from GET /api/design-candidates
  const corruptedPayloads = [
    { label: 'eliminated slug', value: { candidateSlug: 'morpheme-tiles' } },
    { label: 'empty array', value: [] },
    { label: 'empty object', value: {} },
    { label: 'string literal', value: 'str' },
    { label: 'number literal', value: 123 },
  ];

  for (const { label, value } of corruptedPayloads) {
    const srv = await startTempServer({ initialDesignSelection: value });
    try {
      const res = await fetch(`${srv.baseUrl}/api/design-candidates`);
      assert.equal(res.status, 200, `Expected HTTP 200 for corrupted design-selection.json (${label})`);
      const body = await res.json();
      assert.equal(body.savedSelection, null, `Expected savedSelection=null for ${label}`);
      assert.equal(
        body.activeDesignSlug,
        DEFAULT_DESIGN_CANDIDATE_SLUG,
        `Expected activeDesignSlug=${DEFAULT_DESIGN_CANDIDATE_SLUG} for ${label}`
      );
    } finally {
      await srv.close();
    }
  }

  // 2. Valid finalist slug with non-string notes/selectedAt on disk sanitizes notes to '' and selectedAt to null
  const dirtyFieldsSrv = await startTempServer({
    initialDesignSelection: {
      candidateSlug: 'bento-garden',
      notes: { bad: 1 },
      selectedAt: 99999,
    },
  });
  try {
    const res = await fetch(`${dirtyFieldsSrv.baseUrl}/api/design-candidates`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.savedSelection, {
      candidateSlug: 'bento-garden',
      notes: '',
      selectedAt: null,
    });
    assert.equal(body.activeDesignSlug, 'bento-garden');
  } finally {
    await dirtyFieldsSrv.close();
  }

  // 3. POST /api/design-selection with non-string notes: { bad: 1 } stores notes: '' (NOT "[object Object]")
  const postSrv = await startTempServer();
  try {
    const postRes = await fetch(`${postSrv.baseUrl}/api/design-selection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        candidateSlug: 'kokugo-notebook',
        notes: { bad: 1 },
      }),
    });
    assert.equal(postRes.status, 200);
    const postBody = await postRes.json();
    assert.equal(postBody.ok, true);
    assert.equal(postBody.selection.candidateSlug, 'kokugo-notebook');
    assert.equal(postBody.selection.notes, '');
    assert.notEqual(postBody.selection.notes, '[object Object]');

    const persisted = JSON.parse(fs.readFileSync(path.join(postSrv.tmpDir, 'design-selection.json'), 'utf8'));
    assert.equal(persisted.notes, '');

    const getRes = await fetch(`${postSrv.baseUrl}/api/design-candidates`);
    assert.equal(getRes.status, 200);
    const getBody = await getRes.json();
    assert.equal(getBody.savedSelection.candidateSlug, 'kokugo-notebook');
    assert.equal(getBody.savedSelection.notes, '');
  } finally {
    await postSrv.close();
  }
});

test('QA-026: POST /api/command submit_reading with non-string or blank answer keeps pending status, zero Learning Bank penalty, and submittedReading=null', async () => {
  const srv = await startTempServer();
  try {
    const init = await (await fetch(`${srv.baseUrl}/api/state?grade=1&mode=reading`)).json();
    let clientState = init.clientState;

    const invalidCases = [
      { label: 'object payload', payload: { answer: { foo: 'bar' } } },
      { label: 'numeric payload', payload: { answer: 123 } },
      { label: 'whitespace-only payload', payload: { answer: '   ' } },
    ];

    for (const { label, payload } of invalidCases) {
      const res = await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: clientState,
          command: 'submit_reading',
          payload,
        }),
      });
      assert.equal(res.status, 200, `Expected HTTP 200 for ${label}`);
      const data = await res.json();
      assert.equal(data.card.attempt.status, 'pending', `Expected status=pending for ${label}`);
      assert.equal(data.learningBank.allGrades.activeCount, 0, `Expected activeCount=0 for ${label}`);
      assert.equal(data.card.readingExercise.submittedReading, null, `Expected SDUI submittedReading=null for ${label}`);
      assert.equal(
        data.clientState.session.attempt.submittedReading,
        null,
        `Expected clientState submittedReading=null for ${label}`
      );
      assert.equal(data.card.attempt.feedbackJa, 'よみかたを入力してからチェックしよう！');
      assert.equal(data.card.attempt.feedbackEn, 'Type the reading before checking.');
      clientState = data.clientState;
    }

    // Valid reading with leading/trailing spaces succeeds and stores trimmed string
    const validRes = await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: clientState,
        command: 'submit_reading',
        payload: { answer: '  がっこう  ' },
      }),
    });
    assert.equal(validRes.status, 200);
    const validData = await validRes.json();
    assert.equal(validData.card.attempt.status, 'correct');
    assert.equal(validData.learningBank.allGrades.activeCount, 0);
    assert.equal(validData.card.readingExercise.submittedReading, 'がっこう');
    assert.equal(validData.clientState.session.attempt.submittedReading, 'がっこう');
  } finally {
    await srv.close();
  }
});

test('QA-027: POST /api/command select_grade strictly rejects booleans, arrays, blanks, objects, and floats with HTTP 400', async () => {
  const srv = await startTempServer();
  try {
    const init = await (await fetch(`${srv.baseUrl}/api/state?grade=1&mode=reading`)).json();
    const clientState = init.clientState;

    for (const badGrade of [true, false, [3], '', '   ', {}, null, 1.5]) {
      const res = await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: clientState,
          command: 'select_grade',
          payload: { grade: badGrade },
        }),
      });
      assert.equal(
        res.status,
        400,
        `Expected HTTP 400 for select_grade with grade=${JSON.stringify(badGrade)}`
      );
      const errBody = await res.json();
      assert.equal(typeof errBody.error, 'string');
    }

    // Valid integer and digit string grades succeed with HTTP 200
    for (const validGrade of ['3', 3]) {
      const res = await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: clientState,
          command: 'select_grade',
          payload: { grade: validGrade },
        }),
      });
      assert.equal(res.status, 200, `Expected HTTP 200 for select_grade with grade=${JSON.stringify(validGrade)}`);
      const data = await res.json();
      assert.equal(data.preferences.grade, 3);
      assert.equal(data.clientState.grade, 3);
    }
  } finally {
    await srv.close();
  }
});

test('QA-038: Oversized POST bodies (>512KB) flush clean HTTP 413 JSON with Connection: close for fetch and chunked requests without resetting the socket', async () => {
  const srv = await startTempServer();
  const { port } = new URL(srv.baseUrl);
  const oversizedPayload = JSON.stringify({
    command: 'select_grade',
    payload: { grade: 1, padding: 'a'.repeat(600 * 1024) },
  });
  const oversizedDesignPayload = JSON.stringify({
    candidateSlug: 'pencil-workbench',
    notes: 'n'.repeat(600 * 1024),
  });

  try {
    // 1. fetch() POSTing ~600KB JSON body (Content-Length > 512KB) to /api/command
    const cmdRes = await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedPayload,
    });
    assert.equal(cmdRes.status, 413);
    assert.match(cmdRes.headers.get('content-type') || '', /application\/json/);
    assert.equal((cmdRes.headers.get('connection') || '').toLowerCase(), 'close');
    const cmdBody = await cmdRes.json();
    assert.equal(cmdBody.ok, false);
    assert.equal(typeof cmdBody.error, 'string');
    assert.match(cmdBody.error, /too large/i);

    // 2. fetch() POSTing ~600KB JSON body (Content-Length > 512KB) to /api/design-selection
    const designRes = await fetch(`${srv.baseUrl}/api/design-selection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: oversizedDesignPayload,
    });
    assert.equal(designRes.status, 413);
    assert.match(designRes.headers.get('content-type') || '', /application\/json/);
    assert.equal((designRes.headers.get('connection') || '').toLowerCase(), 'close');
    const designBody = await designRes.json();
    assert.equal(designBody.ok, false);
    assert.equal(typeof designBody.error, 'string');
    assert.match(designBody.error, /too large/i);

    // 3. Chunked http.request (no Content-Length header) streaming >512KB and ending normally
    const chunk64k = Buffer.alloc(64 * 1024, 'x');
    const chunkedResult = await new Promise((resolve, reject) => {
      let responseRead = false;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: Number(port),
          path: '/api/command',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Transfer-Encoding': 'chunked',
          },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (d) => {
            raw += d;
          });
          res.on('error', reject);
          res.on('aborted', () => {
            if (!responseRead) reject(new Error('Chunked response aborted before completion'));
          });
          res.on('end', () => {
            responseRead = true;
            try {
              resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                body: JSON.parse(raw),
              });
            } catch (parseErr) {
              reject(parseErr);
            }
          });
        }
      );
      req.on('error', reject);
      // 10 * 64KB = 640KB (> 512KB)
      for (let i = 0; i < 10; i += 1) {
        req.write(chunk64k);
      }
      req.end();
    });
    assert.equal(chunkedResult.statusCode, 413);
    assert.match(chunkedResult.headers['content-type'] || '', /application\/json/);
    assert.equal((chunkedResult.headers.connection || '').toLowerCase(), 'close');
    assert.equal(chunkedResult.body.ok, false);
    assert.equal(typeof chunkedResult.body.error, 'string');
    assert.match(chunkedResult.body.error, /too large/i);

    // 4. Chunked http.request streaming >512KB without calling req.end() still flushes 413 cleanly
    const unendedChunkedResult = await new Promise((resolve, reject) => {
      let responseRead = false;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: Number(port),
          path: '/api/design-selection',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Transfer-Encoding': 'chunked',
          },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (d) => {
            raw += d;
          });
          res.on('error', reject);
          res.on('aborted', () => {
            if (!responseRead) reject(new Error('Unended chunked response aborted before completion'));
          });
          res.on('end', () => {
            responseRead = true;
            req.destroy();
            try {
              resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                body: JSON.parse(raw),
              });
            } catch (parseErr) {
              reject(parseErr);
            }
          });
        }
      );
      req.on('error', (err) => {
        if (!responseRead) reject(err);
      });
      for (let i = 0; i < 10; i += 1) {
        req.write(chunk64k);
      }
      // Deliberately omit req.end() to confirm bounded drain avoids deadlocking the client
    });
    assert.equal(unendedChunkedResult.statusCode, 413);
    assert.match(unendedChunkedResult.headers['content-type'] || '', /application\/json/);
    assert.equal((unendedChunkedResult.headers.connection || '').toLowerCase(), 'close');
    assert.equal(unendedChunkedResult.body.ok, false);
    assert.match(unendedChunkedResult.body.error, /too large/i);

    // 5. Huge declared Content-Length (>4MB drain cap) fast-rejects immediately with 413 + Connection: close
    const fastRejectStart = Date.now();
    const hugeDeclaredResult = await new Promise((resolve, reject) => {
      let responseRead = false;
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: Number(port),
          path: '/api/command',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': '10000000',
          },
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (d) => {
            raw += d;
          });
          res.on('error', reject);
          res.on('aborted', () => {
            if (!responseRead) reject(new Error('Fast-reject response aborted before completion'));
          });
          res.on('end', () => {
            responseRead = true;
            req.destroy();
            try {
              resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                body: JSON.parse(raw),
              });
            } catch (parseErr) {
              reject(parseErr);
            }
          });
        }
      );
      req.on('error', (err) => {
        if (!responseRead) reject(err);
      });
      // Send headers only (no 10MB payload) — server must reject immediately without waiting
      req.flushHeaders();
    });
    const fastRejectElapsedMs = Date.now() - fastRejectStart;
    assert.equal(hugeDeclaredResult.statusCode, 413);
    assert.match(hugeDeclaredResult.headers['content-type'] || '', /application\/json/);
    assert.equal((hugeDeclaredResult.headers.connection || '').toLowerCase(), 'close');
    assert.equal(hugeDeclaredResult.body.ok, false);
    assert.match(hugeDeclaredResult.body.error, /too large/i);
    assert.ok(
      fastRejectElapsedMs < 120,
      `Expected fast reject for >4MB Content-Length (<120ms), took ${fastRejectElapsedMs}ms`
    );

    // 6. Mid-body client abort / TCP RST does not crash the server or trigger unhandled rejections
    await new Promise((resolve) => {
      let done = false;
      let abortTimer = null;
      const finish = () => {
        if (done) return;
        done = true;
        if (abortTimer !== null) {
          clearTimeout(abortTimer);
          abortTimer = null;
        }
        resolve();
      };
      const req = http.request({
        hostname: '127.0.0.1',
        port: Number(port),
        path: '/api/command',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': '2048',
        },
      });
      req.on('error', finish);
      req.on('close', finish);
      req.write('{"command":"select_grade"');
      abortTimer = setTimeout(() => {
        req.socket?.resetAndDestroy?.();
        if (!req.destroyed) req.destroy(new Error('Client aborted mid-body'));
      }, 15);
    });

    // 7. Server remains healthy and processes subsequent normal requests cleanly
    const healthRes = await fetch(`${srv.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthBody = await healthRes.json();
    assert.equal(healthBody.ok, true);

    const normalCmdRes = await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'select_grade', payload: { grade: 2 } }),
    });
    assert.equal(normalCmdRes.status, 200);
    const normalCmdBody = await normalCmdRes.json();
    assert.equal(normalCmdBody.preferences.grade, 2);
  } finally {
    await srv.close();
  }
});

test('QA-038: readJsonBody guards nextTick error after sync aborted on destroy(err) and handles already-destroyed/ended streams', async () => {
  // 1. Simulate IncomingMessage._destroy(err): emits 'aborted' synchronously, then 'error' on nextTick while !req.complete
  const abortStream = new PassThrough();
  abortStream.headers = {};
  abortStream.complete = false;
  const origDestroy = abortStream.destroy.bind(abortStream);
  abortStream.destroy = (err) => {
    if (!abortStream.complete) {
      abortStream.emit('aborted');
    }
    return origDestroy(err);
  };

  const abortPromise = readJsonBody(abortStream);
  abortStream.write('{"partial":');
  abortStream.destroy(new Error('simulated socket reset'));

  await assert.rejects(abortPromise, (err) => {
    assert.equal(err.statusCode, 400);
    assert.equal(err.aborted, true);
    return true;
  });
  // Flush nextTick + event loop turn to prove the deferred 'error' event is safely swallowed with zero uncaught crash
  await new Promise((resolve) => setImmediate(resolve));

  // 2. Entry guard: already-destroyed stream rejects immediately without stalling
  const alreadyDestroyed = new PassThrough();
  alreadyDestroyed.headers = {};
  alreadyDestroyed.complete = false;
  alreadyDestroyed.on('error', () => {});
  alreadyDestroyed.destroy();
  await assert.rejects(readJsonBody(alreadyDestroyed), (err) => {
    assert.equal(err.statusCode, 400);
    assert.equal(err.aborted, true);
    return true;
  });

  // 3. Entry guard: already-ended stream resolves {} immediately without stalling
  const alreadyEnded = new PassThrough();
  alreadyEnded.headers = {};
  alreadyEnded.end();
  alreadyEnded.resume();
  await new Promise((resolve) => alreadyEnded.once('end', resolve));
  assert.equal(alreadyEnded.readableEnded, true);
  const emptyBody = await readJsonBody(alreadyEnded);
  assert.deepEqual(emptyBody, {});
});

test('QA-049: parseRequestUrl and createAppServer reject malformed and protocol-relative request URLs with HTTP 400', async () => {
  // 1. Unit checks for parseRequestUrl
  assert.equal(parseRequestUrl(undefined)?.pathname, '/');
  assert.equal(parseRequestUrl(null)?.pathname, '/');
  assert.equal(parseRequestUrl('')?.pathname, '/');

  const validPaths = [
    { raw: '/', pathname: '/' },
    { raw: '/api/health', pathname: '/api/health' },
    { raw: '/api/state?grade=1&mode=reading', pathname: '/api/state', grade: '1', mode: 'reading' },
    { raw: '/api/kanji-strokes/%E5%AD%A6', pathname: '/api/kanji-strokes/%E5%AD%A6' },
    { raw: '/prototypes', pathname: '/prototypes' },
  ];
  for (const { raw, pathname, grade, mode } of validPaths) {
    const parsed = parseRequestUrl(raw);
    assert.ok(parsed, `Expected parseRequestUrl(${JSON.stringify(raw)}) to succeed`);
    assert.equal(parsed.origin, 'http://127.0.0.1');
    assert.equal(parsed.pathname, pathname);
    if (grade) assert.equal(parsed.searchParams.get('grade'), grade);
    if (mode) assert.equal(parsed.searchParams.get('mode'), mode);
  }

  const invalidUnitInputs = [
    '//[invalid',
    '//127.0.0.1:99999/api/health',
    '//evil.com/api/health',
    '/\\evil.com/api/health',
    'http://evil.com/api/health',
    'http://127.0.0.1/api/health',
    '//127.0.0.1/api/health',
    '/\t/evil.com/api/health',
    '/api/health\x00',
    '/api/health\x7f',
    '*',
    123,
    {},
  ];
  for (const raw of invalidUnitInputs) {
    assert.equal(
      parseRequestUrl(raw),
      null,
      `Expected parseRequestUrl(${JSON.stringify(raw)}) to return null`
    );
  }

  // 2. Live HTTP contract tests via raw http.request
  const srv = await startTempServer();
  const { port } = new URL(srv.baseUrl);

  function rawGet(requestPath) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: Number(port),
          method: 'GET',
          path: requestPath,
        },
        (res) => {
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            raw += chunk;
          });
          res.on('error', reject);
          res.on('end', () => {
            try {
              resolve({
                statusCode: res.statusCode,
                headers: res.headers,
                body: JSON.parse(raw),
              });
            } catch (parseErr) {
              reject(new Error(`Expected JSON response for ${requestPath}, got: ${raw} (${parseErr.message})`));
            }
          });
        }
      );
      req.on('error', reject);
      req.end();
    });
  }

  try {
    const badHttpPaths = [
      '//[invalid',
      '//127.0.0.1:99999/api/health',
      '//evil.com/api/health',
      '/\\evil.com/api/health',
      'http://evil.com/api/health',
      '//evil.com/index.html',
    ];

    for (const badPath of badHttpPaths) {
      const result = await rawGet(badPath);
      assert.equal(result.statusCode, 400, `Expected HTTP 400 for GET ${badPath}`);
      assert.match(result.headers['content-type'] || '', /application\/json/);
      assert.equal(result.body.ok, false, `Expected ok=false for GET ${badPath}`);
      assert.equal(result.body.error, 'Invalid request URL');
    }

    // Normal origin-form requests still succeed on the same server
    const healthResult = await rawGet('/api/health');
    assert.equal(healthResult.statusCode, 200);
    assert.equal(healthResult.body.ok, true);
    assert.equal(healthResult.body.app, 'kazoku-kanjistep');

    const stateResult = await rawGet('/api/state?grade=1&mode=reading');
    assert.equal(stateResult.statusCode, 200);
    assert.equal(stateResult.body.schemaVersion, 'uibuilder.v1');
    assert.equal(stateResult.body.preferences.grade, 1);
    assert.equal(stateResult.body.preferences.mode, 'reading');
  } finally {
    await srv.close();
  }
});

test('QA-050: POST /api/command prunes active learningBank keys from masteredIds on hydration while preserving graduated and non-bank mastery', async () => {
  const srv = await startTempServer();
  try {
    // 1. Exact repro payload: active learningBank['reading:g1-01'] + masteredIds['reading:g1-01'] = true
    const reproRes = await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: {
          grade: 1,
          mode: 'reading',
          learningBank: {
            'reading:g1-01': {
              itemId: 'g1-01',
              mode: 'reading',
              grade: 1,
              status: 'active',
              box: 1,
              hintCount: 1,
            },
          },
          masteredIds: {
            'reading:g1-01': true,
          },
        },
        command: 'set_hand_preference',
        payload: { handPreference: 'right' },
      }),
    });
    assert.equal(reproRes.status, 200);
    const reproBody = await reproRes.json();
    assert.equal(reproBody.grades[0].readingMastered, 0);
    assert.equal(reproBody.grades[0].bankActiveCount, 1);
    assert.equal(reproBody.clientState.masteredIds['reading:g1-01'], undefined);
    assert.equal(Object.hasOwn(reproBody.clientState.masteredIds, 'reading:g1-01'), false);
    assert.equal(reproBody.clientState.learningBank['reading:g1-01'].status, 'active');

    // 2. Mixed state: active reading:g1-01 pruned, while graduated reading:g1-02, non-bank reading:g1-03, and writing:g1-01 remain preserved
    const mixedRes = await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        state: {
          grade: 1,
          mode: 'reading',
          learningBank: {
            'reading:g1-01': {
              itemId: 'g1-01',
              mode: 'reading',
              grade: 1,
              status: 'active',
              box: 1,
              hintCount: 1,
            },
            'reading:g1-02': {
              itemId: 'g1-02',
              mode: 'reading',
              grade: 1,
              status: 'graduated',
              box: 3,
              cleanStreak: 2,
            },
          },
          masteredIds: {
            'reading:g1-01': true,
            'reading:g1-02': true,
            'reading:g1-03': true,
            'writing:g1-01': true,
          },
        },
        command: 'set_hand_preference',
        payload: { handPreference: 'right' },
      }),
    });
    assert.equal(mixedRes.status, 200);
    const mixedBody = await mixedRes.json();
    assert.equal(mixedBody.grades[0].readingMastered, 2);
    assert.equal(mixedBody.grades[0].writingMastered, 1);
    assert.equal(mixedBody.grades[0].bankActiveCount, 1);
    assert.equal(mixedBody.clientState.masteredIds['reading:g1-01'], undefined);
    assert.equal(mixedBody.clientState.masteredIds['reading:g1-02'], true);
    assert.equal(mixedBody.clientState.masteredIds['reading:g1-03'], true);
    assert.equal(mixedBody.clientState.masteredIds['writing:g1-01'], true);
  } finally {
    await srv.close();
  }
});

test('QA-051: Serves /favicon.svg and /favicon.ico with valid headers/bytes and declares icon links in HTML pages', async () => {
  const srv = await startTempServer();
  try {
    // 1. GET /favicon.svg -> HTTP 200, image/svg+xml, contains <svg and 漢
    const svgRes = await fetch(`${srv.baseUrl}/favicon.svg`);
    assert.equal(svgRes.status, 200);
    assert.match(svgRes.headers.get('content-type') || '', /image\/svg\+xml/);
    const svgBody = await svgRes.text();
    assert.ok(svgBody.includes('<svg'), 'Expected /favicon.svg to contain <svg');
    assert.ok(svgBody.includes('漢'), 'Expected /favicon.svg to contain 漢');

    // 2. GET /favicon.ico -> HTTP 200, image/x-icon, valid ICO magic bytes 00 00 01 00 + PNG payload
    const icoRes = await fetch(`${srv.baseUrl}/favicon.ico`);
    assert.equal(icoRes.status, 200);
    assert.match(icoRes.headers.get('content-type') || '', /image\/x-icon/);
    const icoBuf = Buffer.from(await icoRes.arrayBuffer());
    assert.ok(icoBuf.length >= 30, 'Expected non-empty valid ICO binary');
    assert.deepEqual(
      [...icoBuf.subarray(0, 4)],
      [0x00, 0x00, 0x01, 0x00],
      'Expected /favicon.ico to start with ICO magic header 00 00 01 00'
    );
    assert.deepEqual(
      [...icoBuf.subarray(22, 30)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      'Expected /favicon.ico to embed a valid PNG payload at offset 22'
    );

    // 3. GET / and GET /prototypes HTML declare <link rel="icon" ... href="/favicon.svg"> and alternate /favicon.ico
    for (const route of ['/', '/prototypes']) {
      const htmlRes = await fetch(`${srv.baseUrl}${route}`);
      assert.equal(htmlRes.status, 200);
      const html = await htmlRes.text();
      assert.match(
        html,
        /<link\s+rel="icon"\s+type="image\/svg\+xml"\s+href="\/favicon\.svg"\s*\/?>/i,
        `Expected ${route} HTML to declare SVG favicon link`
      );
      assert.match(
        html,
        /<link\s+rel="alternate icon"\s+href="\/favicon\.ico"\s*\/?>/i,
        `Expected ${route} HTML to declare alternate ICO favicon link`
      );
    }
  } finally {
    await srv.close();
  }
});

test('Feedback API contract: CSRF/Bearer auth, EGM stage gate, deferred publish-reload dispatch, cancel & retry', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-fb-contract-'));
  const fbStore = new FeedbackStore(tmpDir);
  const dispatchedCalls = [];
  let reloadCount = 0;

  const fbDispatcher = new FeedbackDispatcher({
    store: fbStore,
    workspaceDir: tmpDir,
    getAppBaseUrl: () => 'http://127.0.0.1:3456',
    env: {
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:59998',
      ANTIGRAVITY_CSRF_TOKEN: 'contract-csrf',
      ANTIGRAVITY_PROJECT_ID: 'proj-test',
    },
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      dispatchedCalls.push({ url, body });
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ conversation: { conversationId: `conv-${dispatchedCalls.length}` } }),
      };
    },
  });

  const srv = await startTempServer({
    feedbackStore: fbStore,
    feedbackDispatcher: fbDispatcher,
    buildId: 'sha111-boot1',
    onPublishReload: () => {
      reloadCount += 1;
    },
  });

  try {
    // Health exposes buildId
    const health = await (await fetch(`${srv.baseUrl}/api/health`)).json();
    assert.equal(health.buildId, 'sha111-boot1');

    // Initial GET /api/feedback returns csrfToken + empty items
    const initial = await (await fetch(`${srv.baseUrl}/api/feedback`)).json();
    assert.equal(initial.ok, true);
    assert.equal(initial.buildId, 'sha111-boot1');
    assert.equal(initial.dispatcherConfigured, true);
    assert.ok(typeof initial.csrfToken === 'string' && initial.csrfToken.length >= 32);
    assert.deepEqual(initial.items, []);
    const csrfToken = initial.csrfToken;

    // 1. CSRF & Content-Type enforcement against drive-by localhost attacks
    const plainTextRes = await fetch(`${srv.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'X-Feedback-Token': csrfToken },
      body: JSON.stringify({ description: 'x', region: { x: 0, y: 0, width: 10, height: 10 } }),
    });
    assert.equal(plainTextRes.status, 415);

    const crossSiteRes = await fetch(`${srv.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Feedback-Token': csrfToken,
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ description: 'x', region: { x: 0, y: 0, width: 10, height: 10 } }),
    });
    assert.equal(crossSiteRes.status, 403);

    const evilOriginRes = await fetch(`${srv.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Feedback-Token': csrfToken,
        Origin: 'https://evil.example',
      },
      body: JSON.stringify({ description: 'x', region: { x: 0, y: 0, width: 10, height: 10 } }),
    });
    assert.equal(evilOriginRes.status, 403);

    const noTokenRes = await fetch(`${srv.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: 'x', region: { x: 0, y: 0, width: 10, height: 10 } }),
    });
    assert.equal(noTokenRes.status, 403);

    // Reject invalid payloads & prototype keys cleanly
    const badRes = await fetch(`${srv.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Feedback-Token': csrfToken },
      body: JSON.stringify({ description: '', region: { x: 0, y: 0, width: 10, height: 10 } }),
    });
    assert.equal(badRes.status, 400);

    const badEnc = await fetch(`${srv.baseUrl}/api/feedback/%E0%A4%A/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer dummy' },
      body: JSON.stringify({ status: 'implementing' }),
    });
    assert.equal(badEnc.status, 400);

    const protoStatus = await fetch(`${srv.baseUrl}/api/feedback/constructor/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer dummy' },
      body: JSON.stringify({ status: 'failed' }),
    });
    assert.equal(protoStatus.status, 403);

    // 2. Submit FB-001 with valid CSRF token -> auto-dispatches immediately
    const create1 = await fetch(`${srv.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Feedback-Token': csrfToken },
      body: JSON.stringify({
        title: 'Larger ruby on mobile',
        description: 'Make furigana slightly more legible on small screens.',
        region: { x: 20, y: 80, width: 320, height: 64, selectionMode: 'drag', label: 'sentence-display' },
        context: { designCandidate: 'pencil-workbench', grade: 1, mode: 'reading', itemId: 'g1-01' },
      }),
    });
    assert.equal(create1.status, 201);
    const body1 = await create1.json();
    assert.equal(body1.ok, true);
    assert.equal(body1.item.id, 'FB-001');
    assert.equal('workerToken' in body1.item, false);

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dispatchedCalls.length, 1);
    assert.equal(fbStore.getById('FB-001').status, 'implementing');
    const fb1Token = fbStore.getWorkerToken('FB-001');
    assert.ok(fb1Token && fb1Token.length >= 32);

    // Submit FB-002 while FB-001 is active -> stays queued (single-flight)
    const create2 = await fetch(`${srv.baseUrl}/api/feedback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Feedback-Token': csrfToken },
      body: JSON.stringify({
        description: 'Add subtle keyboard shortcut tooltip to Next button.',
        region: { x: 100, y: 300, width: 120, height: 44, selectionMode: 'click' },
      }),
    });
    assert.equal(create2.status, 201);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dispatchedCalls.length, 1);
    assert.equal(fbStore.getById('FB-002').status, 'queued');

    // 3. Unauthorized /status & /publish-reload must return 403
    const unauthStatus = await fetch(`${srv.baseUrl}/api/feedback/FB-001/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'egm_review', egmRounds: 1 }),
    });
    assert.equal(unauthStatus.status, 403);

    const earlyReload = await fetch(`${srv.baseUrl}/api/feedback/publish-reload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fb1Token}` },
      body: JSON.stringify({ feedbackId: 'FB-001', commitSha: 'feed123' }),
    });
    assert.equal(earlyReload.status, 409, 'Must reject publish-reload before item is published');

    // Skipping EGM gate (implementing -> published directly) must return 409
    const skipEgm = await fetch(`${srv.baseUrl}/api/feedback/FB-001/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fb1Token}` },
      body: JSON.stringify({ status: 'published', commitSha: 'feed123', egmVerdict: 'PASS', egmRounds: 1 }),
    });
    assert.equal(skipEgm.status, 409);

    // 4. Advance FB-001 properly through egm_review -> verifying -> published
    for (const patch of [
      { status: 'egm_review', egmRounds: 1, message: 'Running EGM verification' },
      { status: 'verifying', egmVerdict: 'PASS', egmSummary: 'EGM verified cleanly' },
      { status: 'published', commitSha: 'feed123', summary: 'Updated ruby size', egmVerdict: 'PASS' },
    ]) {
      const stRes = await fetch(`${srv.baseUrl}/api/feedback/FB-001/status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fb1Token}` },
        body: JSON.stringify(patch),
      });
      assert.equal(stRes.status, 200);
    }

    // Because onPublishReload is configured, FB-002 stays queued (NOT mid-dispatching) until freshly reloaded worker boots!
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(dispatchedCalls.length, 1, 'With onPublishReload configured, next item must not enter dispatching right before process exit');
    assert.equal(fbStore.getById('FB-002').status, 'queued');

    // 5. Test /cancel + /retry on FB-002 BEFORE publish-reload exits the server
    // First test /cancel on FB-002 while queued, then requeue cleanly
    const cancelQueued = await fetch(`${srv.baseUrl}/api/feedback/FB-002/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Feedback-Token': csrfToken },
      body: JSON.stringify({ reason: 'Testing cancel/retry flow' }),
    });
    assert.equal(cancelQueued.status, 200);
    assert.equal(fbStore.getById('FB-002').status, 'failed');

    const retryQueued = await fetch(`${srv.baseUrl}/api/feedback/FB-002/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Feedback-Token': csrfToken },
      body: '{}',
    });
    assert.equal(retryQueued.status, 200);
    // Deferred kick timer is still pending from FB-001 publish, so FB-002 stays safely queued until reload!
    assert.equal(fbStore.getById('FB-002').status, 'queued');
    assert.equal(dispatchedCalls.length, 1);

    // 6. Publish-reload with valid worker token & matching commitSha fires onPublishReload exactly once
    const rel1 = await fetch(`${srv.baseUrl}/api/feedback/publish-reload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fb1Token}` },
      body: JSON.stringify({ feedbackId: 'FB-001', commitSha: 'feed123' }),
    });
    assert.equal(rel1.status, 200);
    assert.equal((await rel1.json()).reloading, true);

    const rel2 = await fetch(`${srv.baseUrl}/api/feedback/publish-reload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fb1Token}` },
      body: JSON.stringify({ feedbackId: 'FB-001', commitSha: 'feed123' }),
    });
    assert.equal(rel2.status, 200);
    assert.equal((await rel2.json()).reloading, false);

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(reloadCount, 1);

    // 7. Simulate freshly rebooted worker kicking FB-002 cleanly after supervisor restart
    await fbDispatcher.kick();
    assert.equal(dispatchedCalls.length, 2);
    assert.equal(fbStore.getById('FB-002').status, 'implementing');

    // 8. LAN / iPad same-host Origin (e.g. Host: 192.168.86.68:3456 + Origin: http://192.168.86.68:3456) is accepted with valid CSRF token
    const lanRes = await new Promise((resolve, reject) => {
      const payload = JSON.stringify({
        description: 'iPad Safari LAN feedback submission test',
        region: { x: 10, y: 20, width: 120, height: 60, selectionMode: 'click' },
      });
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: new URL(srv.baseUrl).port,
          path: '/api/feedback',
          method: 'POST',
          headers: {
            Host: '192.168.86.68:3456',
            Origin: 'http://192.168.86.68:3456',
            'Sec-Fetch-Site': 'same-origin',
            'Content-Type': 'application/json',
            'X-Feedback-Token': csrfToken,
            'Content-Length': Buffer.byteLength(payload),
          },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (c) => {
            data += c;
          });
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
        }
      );
      req.on('error', reject);
      req.end(payload);
    });
    assert.equal(lanRes.status, 201);
    assert.equal(lanRes.body.ok, true);
    assert.equal(lanRes.body.item.id, 'FB-003');
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('FB-003: stateless /api/command reading incorrect feedback adapts across all 4 hint combinations and normalizes stale state', async () => {
  const srv = await startTempServer();
  const postCommand = async (state, command, payload = {}) => {
    const res = await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state, command, payload }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };

  try {
    const init = await (await fetch(`${srv.baseUrl}/api/state?grade=1&mode=reading`)).json();

    // Flow A: wrong with neither hint -> activate 4-Choice -> activate English
    const wrongNone = await postCommand(init.clientState, 'submit_reading', { answer: 'ちがう' });
    assert.equal(
      wrongNone.card.attempt.feedbackJa,
      'おしい！もういちど考えるか、英語ヒント・4択ヒントを見てみよう。'
    );
    assert.equal(
      wrongNone.card.attempt.feedbackEn,
      'Not quite! Try again, use English Hint or 4-Choice Hint, or tap Give Up to see the reading.'
    );

    const postChoice = await postCommand(wrongNone.clientState, 'activate_choice_hint');
    assert.equal(
      postChoice.card.attempt.feedbackJa,
      'おしい！もういちど考えるか、英語ヒントを見てみよう。'
    );
    assert.equal(
      postChoice.card.attempt.feedbackEn,
      'Not quite! Try again, use English Hint, or tap Give Up to see the reading.'
    );

    const postBoth = await postCommand(postChoice.clientState, 'activate_hint');
    assert.equal(
      postBoth.card.attempt.feedbackJa,
      'おしい！もういちど考えるか、「こたえをみる」でよみかたを見てみよう。'
    );
    assert.equal(
      postBoth.card.attempt.feedbackEn,
      'Not quite! Try again, or tap Give Up to see the reading.'
    );

    // Flow B: English Hint before wrong submit -> suggests 4-Choice only
    const engHintFirst = await postCommand(init.clientState, 'activate_hint');
    const wrongEngOnly = await postCommand(engHintFirst.clientState, 'submit_reading', {
      answer: 'ちがう',
    });
    assert.equal(
      wrongEngOnly.card.attempt.feedbackJa,
      'おしい！もういちど考えるか、4択ヒントを見てみよう。'
    );
    assert.equal(
      wrongEngOnly.card.attempt.feedbackEn,
      'Not quite! Try again, use 4-Choice Hint, or tap Give Up to see the reading.'
    );

    // Flow C: 4-Choice Hint before wrong submit with stale legacy copy normalized via /api/command hydration
    const staleChoiceState = structuredClone(postChoice.clientState);
    staleChoiceState.session.attempt.feedbackJa =
      'おしい！もういちど考えるか、英語ヒント・4択ヒントを見てみよう。';
    staleChoiceState.session.attempt.feedbackEn =
      'Not quite! Try again, use English Hint or 4-Choice Hint, or tap Give Up to see the reading.';
    const normalizedRes = await postCommand(staleChoiceState, 'submit_reading', {
      answer: 'ちがう',
    });
    assert.equal(
      normalizedRes.card.attempt.feedbackJa,
      'おしい！もういちど考えるか、英語ヒントを見てみよう。'
    );
    assert.equal(
      normalizedRes.card.attempt.feedbackEn,
      'Not quite! Try again, use English Hint, or tap Give Up to see the reading.'
    );
    // Also verify no-op hydration path on stale state via set_hand_preference
    const noopHydrateRes = await postCommand(staleChoiceState, 'set_hand_preference', {
      handPreference: 'left',
    });
    assert.equal(
      noopHydrateRes.card.attempt.feedbackJa,
      'おしい！もういちど考えるか、英語ヒントを見てみよう。'
    );
    assert.equal(
      noopHydrateRes.card.attempt.feedbackEn,
      'Not quite! Try again, use English Hint, or tap Give Up to see the reading.'
    );
  } finally {
    await srv.close();
  }
});

test('FB-004: HTTP /api/command exposes readingFailedAttempts, reduces coins incrementally on g1-04 (with hint), resets on next_item, and defaults legacy states to 0', async () => {
  const srv = await startTempServer();
  const postCommand = async (state, command, payload = {}) => {
    const res = await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state, command, payload }),
    });
    assert.equal(res.status, 200);
    return res.json();
  };

  try {
    const init = await (await fetch(`${srv.baseUrl}/api/state?grade=1&mode=reading`)).json();
    assert.equal(init.rewards.rules.READING_RETRY_PENALTY, 1);
    assert.equal(init.rewards.rules.MIN_EFFORT_COINS, 1);
    assert.equal(init.card.attempt.readingFailedAttempts, 0);

    // Advance to g1-04 (山川)
    let current = init;
    while (current.card.itemId !== 'g1-04') {
      current = await postCommand(current.clientState, 'skip_item');
    }
    assert.equal(current.card.vocab, '山川');

    // 3 wrong attempts -> readingFailedAttempts rises 1 -> 2 -> 3, coins remain 0
    for (let i = 1; i <= 3; i += 1) {
      current = await postCommand(current.clientState, 'submit_reading', { answer: `ちがう${i}` });
      assert.equal(current.card.attempt.status, 'incorrect');
      assert.equal(current.card.attempt.readingFailedAttempts, i);
      assert.equal(current.rewards.coins, 0);
    }

    // Activate English Hint -> readingFailedAttempts stays 3
    current = await postCommand(current.clientState, 'activate_hint');
    assert.equal(current.card.attempt.readingFailedAttempts, 3);

    // Correct reading after 3 errors + hint -> +3 coins with incremental breakdown chip label
    current = await postCommand(current.clientState, 'submit_reading', { answer: 'やまかわ' });
    assert.equal(current.card.attempt.status, 'correct');
    assert.equal(current.card.attempt.coinAward.delta, 3);
    assert.deepEqual(current.card.attempt.coinAward.breakdown, [
      {
        labelJa: 'がんばり（3かいまちがい）',
        labelEn: 'Effort (3 errors)',
        amount: 3,
      },
    ]);
    assert.equal(current.rewards.coins, 3);

    // Legacy persisted effort-coin breakdown labels normalize cleanly over /api/command
    const legacyLabelState = structuredClone(current.clientState);
    legacyLabelState.session.attempt.coinAward = {
      delta: 5,
      breakdown: [
        { labelJa: 'がんばりコイン', labelEn: 'Effort Coin', amount: 5 },
        { labelJa: 'がんばりコイン（3かいまちがい）', labelEn: 'Effort Coin (3 errors)', amount: 3 },
      ],
    };
    legacyLabelState.rewards.lastCoinEvent = {
      delta: 5,
      reason: 'reading_correct',
      breakdown: [{ labelJa: 'がんばりコイン', labelEn: 'Effort Coin', amount: 5 }],
      timestamp: '2026-12-30T00:00:00.000Z',
    };
    const normalizedPayload = await postCommand(legacyLabelState, 'set_pencil_only', {
      pencilOnly: Boolean(legacyLabelState.pencilOnly),
    });
    assert.deepEqual(normalizedPayload.card.attempt.coinAward.breakdown, [
      { labelJa: 'がんばり', labelEn: 'Effort', amount: 5 },
      { labelJa: 'がんばり（3かいまちがい）', labelEn: 'Effort (3 errors)', amount: 3 },
    ]);
    assert.deepEqual(normalizedPayload.rewards.lastCoinEvent.breakdown, [
      { labelJa: 'がんばり', labelEn: 'Effort', amount: 5 },
    ]);

    // Advancing resets readingFailedAttempts to 0 on next card
    const nextCard = await postCommand(current.clientState, 'next_item');
    assert.equal(nextCard.card.attempt.readingFailedAttempts, 0);

    // Legacy state missing readingFailedAttempts defaults cleanly to 0 via hydration
    const legacyState = structuredClone(current.clientState);
    delete legacyState.session.attempt.readingFailedAttempts;
    legacyState.session.attempt.status = 'pending';
    legacyState.session.attempt.coinAward = null;
    const afterLegacy = await postCommand(legacyState, 'submit_reading', { answer: 'ちがう' });
    assert.equal(afterLegacy.card.attempt.readingFailedAttempts, 1);
  } finally {
    await srv.close();
  }
});

test('FB-010: uibuilder.v1 SDUI contract exposes completionStamp for hanamaru/effort completions and null for active or skipped_all sessions', async () => {
  const srv = await startTempServer();
  try {
    const postCommand = async (state, command, payload = {}) => {
      const res = await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state, command, payload }),
      });
      assert.equal(res.status, 200);
      return res.json();
    };

    const initialRes = await fetch(`${srv.baseUrl}/api/state?grade=1&mode=reading`);
    assert.equal(initialRes.status, 200);
    const initial = await initialRes.json();
    assert.equal(initial.sessionProgress.completionStamp, null);

    // Finish via clean reading answers -> hanamaru completionStamp
    let current = initial;
    for (let i = 0; i < 12; i += 1) {
      const expected = current.card.readingExercise.expectedReading;
      current = await postCommand(current.clientState, 'submit_reading', { answer: expected });
      if (!current.sessionProgress.finished) {
        current = await postCommand(current.clientState, 'next_item');
      }
    }
    assert.equal(current.sessionProgress.finished, true);
    assert.equal(current.sessionProgress.completionTier, 'hanamaru');
    assert.deepEqual(current.sessionProgress.completionStamp, {
      type: 'hanamaru',
      labelJa: 'はなまる',
      labelEn: 'hanamaru',
      variant: 'cat_paw',
      tier: 'hanamaru',
      animateOnEnter: true,
      replayable: true,
    });

    // Skip all 12 items -> skipped_all with completionStamp: null
    let skipped = await postCommand(initial.clientState, 'start_session', {
      source: 'curriculum',
      mode: 'reading',
    });
    for (let i = 0; i < 12; i += 1) {
      skipped = await postCommand(skipped.clientState, 'skip_item');
    }
    assert.equal(skipped.sessionProgress.finished, true);
    assert.equal(skipped.sessionProgress.completionTier, 'skipped_all');
    assert.equal(skipped.sessionProgress.completionStamp, null);
  } finally {
    await srv.close();
  }
});

test('FB-014 HTTP/SDUI contract: chained sessions default to interleaved and normalize legacy non-alternating orders', async () => {
  const srv = await startTempServer();
  try {
    const initialRes = await fetch(`${srv.baseUrl}/api/state`);
    assert.equal(initialRes.status, 200);
    const initial = await initialRes.json();

    assert.equal(initial.preferences.sessionOrder, 'interleaved');
    assert.equal(initial.preferences.isChained, true);
    assert.equal(initial.splitInfo.overlapCount, 0);
    assert.deepEqual(
      initial.availableSessionOrders.map((o) => o.id),
      ['interleaved']
    );
    const expectedAlternating = [
      'reading',
      'writing',
      'reading',
      'writing',
      'reading',
      'writing',
      'reading',
      'writing',
      'reading',
      'writing',
      'reading',
      'writing',
    ];
    assert.deepEqual(
      initial.sessionProgress.stepsOverview.map((s) => s.mode),
      expectedAlternating
    );

    const postCmd = async (state, command, payload = {}) => {
      const res = await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state, command, payload }),
      });
      return { status: res.status, body: await res.json() };
    };

    // Legacy reading_first and writing_first normalize cleanly to interleaved (200)
    for (const legacyOrder of ['reading_first', 'writing_first']) {
      const setRes = await postCmd(initial.clientState, 'set_session_order', {
        sessionOrder: legacyOrder,
      });
      assert.equal(setRes.status, 200);
      assert.equal(setRes.body.preferences.sessionOrder, 'interleaved');
      assert.equal(setRes.body.preferences.mode, 'reading');
      assert.deepEqual(
        setRes.body.sessionProgress.stepsOverview.map((s) => s.mode),
        expectedAlternating
      );

      const startRes = await postCmd(initial.clientState, 'start_session', {
        grade: 3,
        mode: 'writing',
        sessionOrder: legacyOrder,
      });
      assert.equal(startRes.status, 200);
      assert.equal(startRes.body.preferences.sessionOrder, 'interleaved');
      assert.equal(startRes.body.splitInfo.overlapCount, 0);
      assert.deepEqual(
        startRes.body.sessionProgress.stepsOverview.map((s) => s.mode),
        expectedAlternating
      );
    }

    // Standalone single-mode quick tabs still work via set_mode / start_session
    const writeOnlyRes = await postCmd(initial.clientState, 'set_mode', { mode: 'writing' });
    assert.equal(writeOnlyRes.status, 200);
    assert.equal(writeOnlyRes.body.preferences.sessionOrder, 'writing_only');

    // Invalid arbitrary sessionOrder returns 400 with updated message
    const invalidRes = await postCmd(initial.clientState, 'set_session_order', {
      sessionOrder: 'bogus_order',
    });
    assert.equal(invalidRes.status, 400);
    assert.match(
      invalidRes.body.error,
      /^sessionOrder must be one of: interleaved, reading_only, writing_only$/
    );
  } finally {
    await srv.close();
  }
});

test('FB-015 HTTP/SDUI contract: Home Screen default, 4 distinct non-repeating sessions per day, HTTP 400 cap on session 5, and stale-date reset', async () => {
  const srv = await startTempServer();
  try {
    const postCmd = async (state, command, payload = {}) => {
      const res = await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state, command, payload }),
      });
      return { status: res.status, body: await res.json() };
    };

    // 1. Fresh GET /api/state defaults to Home Screen with 0/4 daily sessions
    const initial = await (await fetch(`${srv.baseUrl}/api/state`)).json();
    assert.equal(initial.activeView, 'home');
    assert.equal(initial.homeScreen.active, true);
    assert.equal(initial.homeScreen.hasInProgressSession, false);
    assert.equal(initial.homeScreen.primaryCta.action, 'start_session');
    assert.equal(initial.dailySessions.limit, 4);
    assert.equal(initial.dailySessions.sessionsCompletedToday, 0);
    assert.equal(initial.dailySessions.remainingSessionsToday, 4);
    assert.equal(initial.dailySessions.dailyLimitReached, false);

    // Optional ?view=study query param opens directly into study view (used by prototype embeds)
    const studyPreview = await (await fetch(`${srv.baseUrl}/api/state?view=study&design=pencil-workbench&grade=1&mode=reading`)).json();
    assert.equal(studyPreview.activeView, 'study');
    assert.equal(studyPreview.homeScreen.active, false);

    // 2. Start Session 1 -> activeView='study', navigate home & resume without losing state
    let res = await postCmd(initial.clientState, 'start_next_session');
    assert.equal(res.status, 200);
    assert.equal(res.body.activeView, 'study');
    assert.equal(res.body.sessionProgress.setVariant, 0);

    res = await postCmd(res.body.clientState, 'give_up');
    assert.equal(res.status, 200);
    const homeRes = await postCmd(res.body.clientState, 'go_home');
    assert.equal(homeRes.status, 200);
    assert.equal(homeRes.body.activeView, 'home');
    assert.equal(homeRes.body.homeScreen.hasInProgressSession, true);
    assert.equal(homeRes.body.homeScreen.primaryCta.action, 'resume_session');

    res = await postCmd(homeRes.body.clientState, 'resume_session');
    assert.equal(res.status, 200);
    assert.equal(res.body.activeView, 'study');
    assert.equal(res.body.card.attempt.status, 'gave_up');

    // 3. Complete 4 sessions on the same day -> strictly 4 distinct non-repeating signatures!
    const signatures = [];
    let state = res.body.clientState;
    for (let s = 1; s <= 4; s += 1) {
      signatures.push(state.session.sessionSignature);
      if (state.session.attempt.status === 'pending') {
        const g = await postCmd(state, 'give_up');
        assert.equal(g.status, 200);
        state = g.body.clientState;
      }
      while (!state.session.finished) {
        const nx = await postCmd(state, state.session.attempt.status === 'pending' ? 'skip_item' : 'next_item');
        assert.equal(nx.status, 200);
        res = nx;
        state = nx.body.clientState;
      }
      assert.equal(res.body.dailySessions.sessionsCompletedToday, s);
      assert.equal(res.body.dailySessions.remainingSessionsToday, 4 - s);

      if (s < 4) {
        const nextSess = await postCmd(state, 'start_next_session');
        assert.equal(nextSess.status, 200);
        assert.equal(nextSess.body.activeView, 'study');
        state = nextSess.body.clientState;
      } else {
        assert.equal(res.body.dailySessions.dailyLimitReached, true);
        assert.equal(res.body.homeScreen.primaryCta.disabled, true);
      }
    }
    assert.equal(new Set(signatures).size, 4, 'All 4 same-day sessions must have unique set signatures');

    // 4. Attempting a 5th session on the same day returns HTTP 400 with code DAILY_LIMIT_REACHED
    const refused = await postCmd(state, 'start_next_session');
    assert.equal(refused.status, 400);
    assert.equal(refused.body.ok, false);
    assert.equal(refused.body.code, 'DAILY_LIMIT_REACHED');
    assert.match(refused.body.error, /Daily session limit reached/i);

    const refusedStart = await postCmd(state, 'start_session', { source: 'curriculum' });
    assert.equal(refusedStart.status, 400);
    assert.equal(refusedStart.body.code, 'DAILY_LIMIT_REACHED');

    // Additional session-launching commands must also return HTTP 400 DAILY_LIMIT_REACHED
    for (const [cmd, payload] of [
      ['toggle_split_flip', {}],
      ['practice_bank_item', { itemId: 'g1-01', mode: 'reading' }],
      ['set_mode', { mode: 'writing' }],
      ['start_previous_review', {}],
      ['set_session_order', { sessionOrder: 'interleaved' }],
      ['resume_session', {}],
      ['start_reinforcement', { mode: 'reading' }],
    ]) {
      const extraRefused = await postCmd(state, cmd, payload);
      assert.equal(extraRefused.status, 400, `Expected 400 for ${cmd} at 4/4`);
      assert.equal(extraRefused.body.code, 'DAILY_LIMIT_REACHED', `Expected DAILY_LIMIT_REACHED for ${cmd}`);
    }

    // Client-supplied todayDateKey / dateKey inside payload MUST NOT bypass the server-authoritative daily cap
    const spoofAttempt = await postCmd(state, 'start_next_session', {
      todayDateKey: '2099-01-01',
      dateKey: '2099-01-01',
    });
    assert.equal(spoofAttempt.status, 400);
    assert.equal(spoofAttempt.body.code, 'DAILY_LIMIT_REACHED');

    // EGM Round 2 BLOCKER regression: parent switches Grade 1 -> Grade 5 at 4/4;
    // subsequent POST /api/command (go_home / set_companion_mode) & rehydration MUST preserve the finished Grade 1 session!
    const switchGradeCap = await postCmd(state, 'select_grade', { grade: 5 });
    assert.equal(switchGradeCap.status, 200);
    assert.equal(switchGradeCap.body.preferences.grade, 5);
    assert.equal(switchGradeCap.body.sessionProgress.finished, true);
    assert.equal(switchGradeCap.body.dailySessions.dailyLimitReached, true);
    assert.match(switchGradeCap.body.sessionProgress.completionSummaryJa, /^1年生のもんだい/);

    const afterGoHomeCap = await postCmd(switchGradeCap.body.clientState, 'go_home');
    assert.equal(afterGoHomeCap.status, 200);
    assert.equal(afterGoHomeCap.body.preferences.grade, 5);
    assert.equal(afterGoHomeCap.body.sessionProgress.finished, true);
    assert.equal(afterGoHomeCap.body.clientState.session.grade, 1);
    assert.equal(afterGoHomeCap.body.clientState.session.queueSteps.length, 12);
    assert.ok(afterGoHomeCap.body.clientState.session.queueSteps.every((s) => s.itemId.startsWith('g1-')));
    assert.equal(afterGoHomeCap.body.dailySessions.dailyLimitReached, true);
    assert.match(afterGoHomeCap.body.sessionProgress.completionSummaryJa, /^1年生のもんだい/);
    assert.match(afterGoHomeCap.body.sessionProgress.completionSummaryEn, /for Grade 1\./);

    const afterCompanionCap = await postCmd(afterGoHomeCap.body.clientState, 'set_companion_mode', {
      companionMode: 'cat',
    });
    assert.equal(afterCompanionCap.status, 200);
    assert.equal(afterCompanionCap.body.sessionProgress.finished, true);
    assert.equal(afterCompanionCap.body.dailySessions.dailyLimitReached, true);
    assert.match(afterCompanionCap.body.sessionProgress.completionSummaryJa, /^1年生のもんだい/);

    const freshGetState = await (await fetch(`${srv.baseUrl}/api/state`)).json();
    assert.equal(freshGetState.activeView, 'home');

    // 5. Stale prior-day dailyProgress resets automatically on server command dispatch (simulating day rollover)
    const staleState = {
      ...state,
      dailyProgress: {
        ...state.dailyProgress,
        dateKey: '2020-01-01',
      },
    };
    const nextDayRes = await postCmd(staleState, 'start_next_session');
    assert.equal(nextDayRes.status, 200);
    assert.equal(nextDayRes.body.dailySessions.sessionsCompletedToday, 0);
    assert.equal(nextDayRes.body.dailySessions.remainingSessionsToday, 4);
    assert.equal(nextDayRes.body.dailySessions.dailyLimitReached, false);
    // Expanded Grade 1 progresses to unseen expanded variants (>= 2) on Day 2 instead of repeating Variant 0/1
    assert.ok(
      nextDayRes.body.sessionProgress.setVariant >= 2,
      `Expected Day 2 expanded variant >= 2, got ${nextDayRes.body.sessionProgress.setVariant}`
    );
  } finally {
    await srv.close();
  }
});
