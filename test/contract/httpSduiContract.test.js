import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../../src/server/createAppServer.js';
import { DEFAULT_DESIGN_CANDIDATE_SLUG } from '../../src/data/designCandidates.js';
import { getStrokeDataForChar } from '../../src/domain/curriculum.js';
import { parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';

async function startTempServer({ initialDesignSelection = null } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-contract-'));
  if (initialDesignSelection) {
    fs.writeFileSync(
      path.join(tmpDir, 'design-selection.json'),
      JSON.stringify(initialDesignSelection, null, 2),
      'utf8'
    );
  }
  const { server } = createAppServer({ dataDir: tmpDir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    tmpDir,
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

    // 8a. Blank boxes on submit_writing must NOT spoil the kanji (showTeacherOverlay stays false for blank boxes)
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
    assert.equal(blankWritten.card.attempt.status, 'incorrect');
    assert.equal(
      blankWritten.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === false),
      true,
      'QA-003: Blank boxes must NOT show teacher overlay before learner draws any strokes'
    );

    // 8b. Partial strokes (box 0 drawn, box 1 blank) -> ONLY box 0 shows teacher overlay; blank box 1 stays hidden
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
    assert.equal(partialWritten.card.attempt.status, 'incorrect');
    assert.equal(partialWritten.card.writingExercise.boxes[0].showTeacherOverlay, true);
    assert.equal(partialWritten.card.writingExercise.boxes[1].showTeacherOverlay, false);

    // 8c. Incorrect writing attempt with strokes in both boxes -> showTeacherOverlay becomes true for both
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
          },
        }),
      })
    ).json();
    clientState = wrongWritten.clientState;
    assert.equal(wrongWritten.card.attempt.status, 'incorrect');
    assert.equal(
      wrongWritten.card.writingExercise.boxes.every((b) => b.showTeacherOverlay === true),
      true,
      'QA-003: showTeacherOverlay must be true after incorrect submit_writing on drawn boxes'
    );

    // 8d. Correct writing attempt -> showTeacherOverlay remains true so learner can compare their strokes with teacher style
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
      const writingResult = data.clientState.session.attempt.writingResult;
      assert.ok(writingResult, `Expected writingResult for ${label}`);
      assert.equal(Number.isInteger(writingResult.averageScore), true, `averageScore must be finite integer for ${label}`);
      assert.equal(writingResult.averageScore, 0, `Expected averageScore === 0 for ${label}`);
      assert.ok(writingResult.boxes.length >= 1);

      for (const box of writingResult.boxes) {
        assert.equal(Number.isInteger(box.score), true, `box.score must be finite integer for ${label}`);
        assert.equal(box.score, 0, `Expected box.score === 0 for ${label}`);
      }
      for (const sduiBox of data.card.writingExercise.boxes) {
        assert.equal(Number.isInteger(sduiBox.evaluation.score), true);
        assert.equal(sduiBox.evaluation.score, 0);
      }

      const serializedResult = JSON.stringify(writingResult);
      assert.equal(serializedResult.includes('null'), false, `writingResult JSON must have ZERO null for ${label}`);
      assert.equal(serializedResult.includes('NaN'), false, `writingResult JSON must have ZERO NaN for ${label}`);
    }
  } finally {
    await srv.close();
  }
});
