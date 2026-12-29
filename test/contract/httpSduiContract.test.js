import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppServer } from '../../src/server/createAppServer.js';
import { getStrokeDataForChar } from '../../src/domain/curriculum.js';
import { parseSvgPathToPoints } from '../../src/domain/strokeMatcher.js';

async function startTempServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kanji-contract-'));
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

test('HTTP & uibuilder.v1 SDUI contract across Reading, Writing, 4x4 Strokes, Learning Bank & 10->3 Selection', async () => {
  const srv = await startTempServer();
  try {
    // 1. Health & dataset verification
    const health = await (await fetch(`${srv.baseUrl}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.dataset.totalElementaryKanji, 1026);

    // 2. HTML routes return 200 with required DOM markers
    const mainHtml = await (await fetch(`${srv.baseUrl}/`)).text();
    assert.match(mainHtml, /data-testid="kanji-app-root"/);
    const protoHtml = await (await fetch(`${srv.baseUrl}/prototypes`)).text();
    assert.match(protoHtml, /data-testid="prototypes-studio-root"/);

    // 3. Initial SDUI schema check
    const initial = await (await fetch(`${srv.baseUrl}/api/state`)).json();
    assert.equal(initial.schemaVersion, 'uibuilder.v1');
    assert.equal(initial.grades.length, 6);
    assert.equal(initial.preferences.grade, 1);
    assert.equal(initial.preferences.mode, 'reading');
    assert.ok(initial.card.sentence.stats.outOfGradeCount >= 1);

    // 4. Reject middle-school grade (Grade 7) for MVP
    const badGradeRes = await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'select_grade', payload: { grade: 7 } }),
    });
    assert.equal(badGradeRes.status, 400);

    // 5. Hint Mode in Reading adds to Learning Bank
    const hinted = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'activate_hint' }),
      })
    ).json();
    assert.equal(hinted.card.hint.visible, true);
    assert.ok(hinted.card.hint.sentenceEn.length > 5);
    assert.equal(hinted.learningBank.allGrades.readingCount, 1);

    // 6. Switch to Writing Mode -> verify 4x4 dotted square grid spec & KanjiVG strokes
    const writing = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'set_mode', payload: { mode: 'writing' } }),
      })
    ).json();
    assert.equal(writing.card.mode, 'writing');
    assert.equal(writing.card.writingExercise.gridSpec.subdivisions, 4);
    assert.equal(writing.card.writingExercise.gridSpec.lineStyle, 'dotted');
    assert.equal(writing.card.writingExercise.boxes.length, 2); // 学校 -> 2 boxes

    // 7. Give Up in Writing -> shows Stroke-by-Stroke order demo & logs to Learning Bank
    const gaveUp = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'give_up' }),
      })
    ).json();
    assert.equal(gaveUp.card.writingExercise.showStrokeOrderDemo, true);
    assert.equal(gaveUp.card.hint.visible, true);
    assert.equal(gaveUp.learningBank.allGrades.writingCount, 1);

    // 8. Next writing item & submit valid free-form strokes
    await fetch(`${srv.baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'next_item' }),
    });
    const strokes0 = getStrokeDataForChar('先').strokes.map((s) => parseSvgPathToPoints(s.d));
    const strokes1 = getStrokeDataForChar('生').strokes.map((s) => parseSvgPathToPoints(s.d));
    const written = await (
      await fetch(`${srv.baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: 'submit_writing', payload: { boxStrokes: [strokes0, strokes1] } }),
      })
    ).json();
    assert.equal(written.card.attempt.status, 'correct');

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

    // Verify selection persisted cleanly to disk
    const persisted = JSON.parse(fs.readFileSync(path.join(srv.tmpDir, 'design-selection.json'), 'utf8'));
    assert.equal(persisted.candidateSlug, 'pencil-workbench');
  } finally {
    await srv.close();
  }
});
