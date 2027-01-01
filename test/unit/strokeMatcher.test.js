import test from 'node:test';
import assert from 'node:assert/strict';
import kanjiStrokesData from '../../src/data/kanjiStrokes.js';
import {
  evaluateKanjiHandwriting,
  parseSvgPathToPoints,
  resamplePolyline,
} from '../../src/domain/strokeMatcher.js';

const ALL_KANJI = Object.values(kanjiStrokesData.characters);
const KANJI_BY_CHAR = kanjiStrokesData.characters;
const REF_POLYLINES = new Map(
  ALL_KANJI.map((entry) => [entry.char, entry.strokes.map((s) => parseSvgPathToPoints(s.d))])
);

function createPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function polylineLength(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i += 1) {
    total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return total;
}

/**
 * Generates deterministic realistic child-like handwriting:
 * uniform scale [0.85..1.15], translation offset [±8], per-stroke drift [±3],
 * slight curved bow wobble on strokes, and point jitter.
 */
function makeRealisticChildStrokes(char, rand) {
  const scale = 0.85 + rand() * 0.3;
  const offsetX = (rand() * 2 - 1) * 8;
  const offsetY = (rand() * 2 - 1) * 8;

  return REF_POLYLINES.get(char).map((stroke) => {
    const strokeDriftX = (rand() * 2 - 1) * 3.2;
    const strokeDriftY = (rand() * 2 - 1) * 3.2;
    const wobble = (rand() * 2 - 1) * 2.8;
    const len = polylineLength(stroke);
    const sampleCount = Math.max(4, Math.min(12, Math.round(len / 5)));
    const resampled = resamplePolyline(stroke, sampleCount);

    return resampled.map((pt, idx) => {
      const t = idx / Math.max(1, resampled.length - 1);
      const bow = Math.sin(t * Math.PI) * wobble * Math.min(1, len / 25);
      const jitter = Math.min(2.0, Math.max(0.8, len * 0.14));
      return {
        x: (pt.x - 50) * scale + 50 + offsetX + strokeDriftX + (rand() * 2 - 1) * jitter + bow,
        y: (pt.y - 50) * scale + 50 + offsetY + strokeDriftY + (rand() * 2 - 1) * jitter + bow * 0.5,
      };
    });
  });
}

test('QA-004: all exact KanjiVG kanji pass with score >= 85 and fast execution (< 5ms/char)', () => {
  assert.equal(ALL_KANJI.length, 1026, `Expected all 1,026 MEXT KanjiVG characters, got ${ALL_KANJI.length}`);

  let minScore = 100;
  let maxSingleMs = 0;
  const tStart = performance.now();

  for (const entry of ALL_KANJI) {
    const t0 = performance.now();
    const res = evaluateKanjiHandwriting(REF_POLYLINES.get(entry.char), entry);
    const elapsed = performance.now() - t0;
    if (elapsed > maxSingleMs) maxSingleMs = elapsed;

    assert.equal(res.passed, true, `Exact KanjiVG failed for ${entry.char} (score=${res.score})`);
    assert.ok(res.score >= 85, `Expected score >= 85 for exact ${entry.char}, got ${res.score}`);
    assert.equal(res.strokeCountMatch, true, `Stroke count match should be true for ${entry.char}`);
    assert.equal(res.strokeDetails.length, entry.strokeCount);
    if (res.score < minScore) minScore = res.score;
  }

  const avgMs = (performance.now() - tStart) / ALL_KANJI.length;
  assert.ok(minScore >= 85, `Min exact score across ${ALL_KANJI.length} kanji was ${minScore}`);
  assert.ok(avgMs < 5, `Expected average eval < 5ms, got ${avgMs.toFixed(3)}ms`);
  assert.ok(maxSingleMs < 35, `Single character eval spike too high: ${maxSingleMs.toFixed(3)}ms`);
});

test('QA-004: realistic child-jittered handwriting passes diverse Grade 1-6 kanji and >= 95% of all kanji', () => {
  const rand = createPrng(202604);

  // Explicit Grade 1-6 representative kanji check
  const representativeChars = ['一', '山', '川', '学', '校', '図', '書', '館', '憲', '観'];
  for (const ch of representativeChars) {
    const childStrokes = makeRealisticChildStrokes(ch, rand);
    const res = evaluateKanjiHandwriting(childStrokes, KANJI_BY_CHAR[ch]);
    assert.equal(
      res.passed,
      true,
      `Realistic child writing failed for ${ch} (score=${res.score}, feedback=${res.feedbackEn})`
    );
  }

  // Empirical pass rate across all KanjiVG kanji
  let passCount = 0;
  const failures = [];
  for (const entry of ALL_KANJI) {
    const childStrokes = makeRealisticChildStrokes(entry.char, rand);
    const res = evaluateKanjiHandwriting(childStrokes, entry);
    if (res.passed) passCount += 1;
    else failures.push(`${entry.char}(${res.score})`);
  }

  const passRate = passCount / ALL_KANJI.length;
  assert.ok(
    passRate >= 0.95,
    `Expected >= 95% child handwriting pass rate, got ${(passRate * 100).toFixed(1)}% (fails: ${failures.join(', ')})`
  );

  // Hand-drawn sparse 2-3 point strokes (e.g. fast mouse/touch straight-line strokes) also pass cleanly
  const sparseHandDrawn = [
    ['一', [[{ x: 18, y: 52 }, { x: 50, y: 49 }, { x: 84, y: 48 }]]],
    [
      '川',
      [
        [{ x: 26, y: 20 }, { x: 25, y: 55 }, { x: 19, y: 82 }],
        [{ x: 51, y: 22 }, { x: 50, y: 76 }],
        [{ x: 76, y: 16 }, { x: 76, y: 86 }],
      ],
    ],
    [
      '山',
      [
        [{ x: 50, y: 16 }, { x: 50, y: 78 }],
        [{ x: 22, y: 44 }, { x: 21, y: 80 }, { x: 78, y: 76 }],
        [{ x: 80, y: 40 }, { x: 79, y: 84 }],
      ],
    ],
  ];
  for (const [ch, strokes] of sparseHandDrawn) {
    const res = evaluateKanjiHandwriting(strokes, KANJI_BY_CHAR[ch]);
    assert.equal(res.passed, true, `Hand-drawn ${ch} should pass (score=${res.score})`);
  }
});

test('QA-004: 45-degree diagonal slashes fail 一 while clean horizontal line passes 一', () => {
  const ichi = KANJI_BY_CHAR['一'];
  const diagDown = [[{ x: 10, y: 10 }, { x: 90, y: 90 }]];
  const diagUp = [[{ x: 10, y: 90 }, { x: 90, y: 10 }]];
  const horiz = [[{ x: 12, y: 51 }, { x: 88, y: 49 }]];

  const resDown = evaluateKanjiHandwriting(diagDown, ichi);
  const resUp = evaluateKanjiHandwriting(diagUp, ichi);
  const resHoriz = evaluateKanjiHandwriting(horiz, ichi);

  assert.equal(resDown.passed, false, `45° diagonal (\\) must fail 一, got score=${resDown.score}`);
  assert.equal(resUp.passed, false, `45° diagonal (/) must fail 一, got score=${resUp.score}`);
  assert.equal(resHoriz.passed, true, `Clean horizontal stroke must pass 一, got score=${resHoriz.score}`);
});

test('QA-004: specific confusable wrong-kanji pairs fail cleanly', () => {
  const pairs = [
    ['山', '川'],
    ['川', '山'],
    ['大', '犬'],
    ['犬', '大'],
    ['元', '天'],
    ['天', '元'],
    ['表', '青'],
    ['青', '表'],
    ['太', '犬'],
    ['犬', '太'],
  ];

  for (const [drawnChar, targetChar] of pairs) {
    const res = evaluateKanjiHandwriting(REF_POLYLINES.get(drawnChar), KANJI_BY_CHAR[targetChar]);
    assert.equal(
      res.passed,
      false,
      `Drawing ${drawnChar} for ${targetChar} must fail, but passed with score=${res.score}`
    );
  }
});

test('QA-004: N stacked horizontal lines, N identical lines, and N diagonal slashes have < 3% FP rate across all kanji', () => {
  const stackedPasses = [];
  const identicalPasses = [];
  const diagonalPasses = [];

  for (const entry of ALL_KANJI) {
    const n = entry.strokeCount;

    const stacked = Array.from({ length: n }, (_, i) => {
      const y = n === 1 ? 50 : 15 + (70 * i) / (n - 1);
      return [{ x: 15, y }, { x: 85, y }];
    });
    if (evaluateKanjiHandwriting(stacked, entry).passed) {
      stackedPasses.push(entry.char);
    }

    const identical = Array.from({ length: n }, () => [
      { x: 15, y: 50 },
      { x: 85, y: 50 },
    ]);
    if (evaluateKanjiHandwriting(identical, entry).passed) {
      identicalPasses.push(entry.char);
    }

    const diagonals = Array.from({ length: n }, (_, i) => {
      const offset = n === 1 ? 0 : -15 + (30 * i) / (n - 1);
      return [
        { x: Math.max(5, 15 + offset), y: 15 },
        { x: Math.min(95, 85 + offset), y: 85 },
      ];
    });
    if (evaluateKanjiHandwriting(diagonals, entry).passed) {
      diagonalPasses.push(entry.char);
    }
  }

  // Only simple horizontal-line kanji (一, 二, 三) could ever match stacked horizontal lines; FP must remain <= 2%
  assert.ok(
    stackedPasses.length / ALL_KANJI.length <= 0.02,
    `Stacked horizontal FP rate too high: ${stackedPasses.length}/${ALL_KANJI.length} (${stackedPasses.join(', ')})`
  );
  assert.ok(
    stackedPasses.every((ch) => ['一', '二', '三'].includes(ch)),
    `Only 一/二/三 should match stacked horizontal lines, got: ${stackedPasses.join(', ')}`
  );

  assert.ok(
    identicalPasses.length / ALL_KANJI.length <= 0.02,
    `Identical horizontal FP rate too high: ${identicalPasses.length}/${ALL_KANJI.length} (${identicalPasses.join(', ')})`
  );
  assert.ok(
    identicalPasses.every((ch) => ch === '一'),
    `Only 一 should match identical horizontal lines, got: ${identicalPasses.join(', ')}`
  );

  assert.equal(
    diagonalPasses.length,
    0,
    `Diagonal slashes must fail all ${ALL_KANJI.length} kanji, but passed: ${diagonalPasses.join(', ')}`
  );
});

test('QA-004: fully reversed strokes fail across >= 95% of all kanji', () => {
  const reversedPasses = [];

  for (const entry of ALL_KANJI) {
    const reversedStrokes = REF_POLYLINES.get(entry.char).map((stroke) => [...stroke].reverse());
    const res = evaluateKanjiHandwriting(reversedStrokes, entry);
    if (res.passed) {
      reversedPasses.push(`${entry.char}(${res.score})`);
    }
  }

  const failRate = (ALL_KANJI.length - reversedPasses.length) / ALL_KANJI.length;
  assert.ok(
    failRate >= 0.95,
    `Expected >= 95% failure on reversed strokes, got ${(failRate * 100).toFixed(1)}% (passed: ${reversedPasses.join(', ')})`
  );

  // Verify direction feedback is surfaced when strokes are drawn backwards
  const revGaku = REF_POLYLINES.get('学').map((s) => [...s].reverse());
  const revGakuRes = evaluateKanjiHandwriting(revGaku, KANJI_BY_CHAR['学']);
  assert.equal(revGakuRes.passed, false);
  assert.match(revGakuRes.feedbackEn, /reversed/i);
});

test('QA-004: same-stroke-count wrong-kanji false positive rate is < 3% across representative same-stroke pairs', () => {
  // Deterministic stride so runtime stays fast even with 680–1,026 kanji while testing >= 2,500 distinct pairs
  const byStrokeCount = new Map();
  for (const entry of ALL_KANJI) {
    if (!byStrokeCount.has(entry.strokeCount)) byStrokeCount.set(entry.strokeCount, []);
    byStrokeCount.get(entry.strokeCount).push(entry);
  }

  let totalPairs = 0;
  const falsePositives = [];

  for (const group of byStrokeCount.values()) {
    if (group.length < 2) continue;
    const step = Math.max(1, Math.floor(group.length / 8));
    for (let i = 0; i < group.length; i += 1) {
      const drawn = group[i];
      const drawnStrokes = REF_POLYLINES.get(drawn.char);
      for (let offset = 1; offset <= Math.min(group.length - 1, 8); offset += 1) {
        const target = group[(i + offset * step) % group.length];
        if (drawn.char === target.char) continue;
        totalPairs += 1;
        const res = evaluateKanjiHandwriting(drawnStrokes, target);
        if (res.passed) {
          falsePositives.push(`${drawn.char}->${target.char}(${res.score})`);
        }
      }
    }
  }

  assert.ok(totalPairs >= 2500, `Expected >= 2500 same-stroke pairs tested, got ${totalPairs}`);
  const fpRate = falsePositives.length / totalPairs;
  assert.ok(
    fpRate < 0.03,
    `Same-stroke-count FP rate too high: ${falsePositives.length}/${totalPairs} (${(fpRate * 100).toFixed(2)}%): ${falsePositives.slice(0, 20).join(', ')}`
  );
});

test('QA-004: enforces strict countDiff on low-stroke kanji and handles degenerate / high-stroke inputs safely', () => {
  // Expected count <= 4 requires exact stroke count
  const mountain = KANJI_BY_CHAR['山']; // 3 strokes
  const mountainPlusExtra = [
    ...REF_POLYLINES.get('山'),
    [{ x: 20, y: 20 }, { x: 80, y: 20 }],
  ];
  const resExtra = evaluateKanjiHandwriting(mountainPlusExtra, mountain);
  assert.equal(resExtra.passed, false, '3-stroke 山 with 4 strokes must fail exact-count rule');

  // Complex kanji (10 strokes) allows omitting 1 stroke when remaining 9 strokes match cleanly
  const school = KANJI_BY_CHAR['校'];
  const schoolMissingLast = REF_POLYLINES.get('校').slice(0, -1);
  const resMissingOne = evaluateKanjiHandwriting(schoolMissingLast, school);
  assert.equal(resMissingOne.passed, true, '10-stroke 校 missing 1 stroke with accurate shape should still pass');

  // Excessive stroke count (> 24, exercises greedy 1-to-1 fallback) fails cleanly and quickly
  const manyLines = Array.from({ length: 30 }, (_, i) => [
    { x: 10, y: 10 + (i % 10) * 8 },
    { x: 90, y: 10 + (i % 10) * 8 },
  ]);
  const resMany = evaluateKanjiHandwriting(manyLines, KANJI_BY_CHAR['憲']);
  assert.equal(resMany.passed, false);
  assert.equal(resMany.userStrokeCount, 30);

  // Corrupted / NaN / tiny dot inputs fail cleanly without throwing
  const resDegenerate = evaluateKanjiHandwriting(
    [
      [{ x: Number.NaN, y: 10 }, { x: 20, y: 30 }],
      [{ x: 50, y: 50 }],
      null,
    ],
    mountain
  );
  assert.equal(resDegenerate.passed, false);
  assert.equal(resDegenerate.score, 0);
  assert.equal(resDegenerate.userStrokeCount, 0);
});

test('QA-004 security/DoS: extreme 1e308 and Infinity coordinates finish < 5ms with finite score and no hang', () => {
  const gaku = KANJI_BY_CHAR['学'];

  const extremeStrokes = [
    [{ x: 1e308, y: 1e308 }, { x: -1e308, y: 1e308 }],
    [{ x: Number.POSITIVE_INFINITY, y: 10 }, { x: 50, y: Number.NEGATIVE_INFINITY }],
    [{ x: 10, y: 50 }, { x: 1e308, y: 50 }, { x: 90, y: 50 }],
  ];

  const t0 = performance.now();
  const res = evaluateKanjiHandwriting(extremeStrokes, gaku);
  const elapsed = performance.now() - t0;

  assert.ok(elapsed < 5, `Extreme coordinate evaluation took too long: ${elapsed.toFixed(3)}ms`);
  assert.equal(res.passed, false);
  assert.equal(Number.isFinite(res.score), true);
  assert.equal(res.userStrokeCount, 1);

  // Pure 1e308 input (all points rejected)
  const t1 = performance.now();
  const resPure = evaluateKanjiHandwriting(
    [[{ x: 1e308, y: 1e308 }, { x: 1e308, y: -1e308 }]],
    KANJI_BY_CHAR['一']
  );
  const elapsedPure = performance.now() - t1;
  assert.ok(elapsedPure < 5, `Pure 1e308 evaluation took too long: ${elapsedPure.toFixed(3)}ms`);
  assert.equal(resPure.passed, false);
  assert.equal(resPure.score, 0);
});

test('QA-004 security/DoS: malicious 500 strokes x 10,000 points/stroke short-circuits fast (< 50ms) and fails cleanly', () => {
  const singleHugeStroke = Array.from({ length: 10000 }, (_, i) => ({
    x: 10 + (i % 80),
    y: 10 + ((i * 7) % 80),
  }));
  const maliciousStrokes = Array.from({ length: 500 }, () => singleHugeStroke);

  const t0 = performance.now();
  const res = evaluateKanjiHandwriting(maliciousStrokes, KANJI_BY_CHAR['憲']);
  const elapsed = performance.now() - t0;

  assert.ok(elapsed < 50, `Malicious 500x10000 payload took too long: ${elapsed.toFixed(2)}ms`);
  assert.equal(res.passed, false);
  assert.equal(res.score, 0);
  assert.equal(res.expectedStrokeCount, 16);
  assert.ok(res.userStrokeCount > 48);
  assert.match(res.feedbackEn, /Stroke count differs/i);
});

test('QA-004 robustness: parseSvgPathToPoints terminates on Z + trailing number, handles non-strings, and resamplePolyline guards n < 2', () => {
  const t0 = performance.now();
  const pts = parseSvgPathToPoints('M 0 0 L 10 10 Z 5');
  const elapsed = performance.now() - t0;

  assert.ok(elapsed < 5, `parseSvgPathToPoints('M 0 0 L 10 10 Z 5') took too long: ${elapsed.toFixed(3)}ms`);
  assert.equal(pts.length, 3);
  assert.ok(pts.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));

  assert.deepEqual(parseSvgPathToPoints(null), []);
  assert.deepEqual(parseSvgPathToPoints(''), []);

  const line = [{ x: 10, y: 10 }, { x: 90, y: 90 }];
  const resampled1 = resamplePolyline(line, 1);
  const resampled0 = resamplePolyline(line, 0);
  assert.equal(resampled1.length, 2);
  assert.equal(resampled0.length, 2);
  assert.ok(resampled1.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)));
});

test('QA-004 robustness: zero-length duplicate-point stroke receives no tangent credit and fails', () => {
  const zeroStroke = [[{ x: 50, y: 50 }, { x: 50, y: 50 }]];
  const resIchi = evaluateKanjiHandwriting(zeroStroke, KANJI_BY_CHAR['一']);
  assert.equal(resIchi.passed, false, `Zero-length stroke must fail 一, got score=${resIchi.score}`);
  assert.ok(resIchi.score < 30, `Zero-length stroke score should be very low, got ${resIchi.score}`);

  const zeroThree = [
    [{ x: 25, y: 50 }, { x: 25, y: 50 }],
    [{ x: 50, y: 50 }, { x: 50, y: 50 }],
    [{ x: 75, y: 50 }, { x: 75, y: 50 }],
  ];
  const resKawa = evaluateKanjiHandwriting(zeroThree, KANJI_BY_CHAR['川']);
  assert.equal(resKawa.passed, false, `Zero-length strokes must fail 川, got score=${resKawa.score}`);
  assert.ok(resKawa.score < 30, `Zero-length strokes score should be very low, got ${resKawa.score}`);
});

test('QA-014: evaluateKanjiHandwriting handles null, non-array, empty-object, and NaN/Infinity/string point strokes with finite integer score === 0', () => {
  const gaku = KANJI_BY_CHAR['学'];
  const malformedInputs = [
    null,
    undefined,
    'bad',
    123,
    [[null, null]],
    [[{}, {}]],
    [[{ x: Number.NaN, y: Number.POSITIVE_INFINITY }, { x: '1', y: 2 }]],
    [[{ x: Number.NaN, y: 10 }, { x: 20, y: 30 }]],
  ];

  for (const input of malformedInputs) {
    const res = evaluateKanjiHandwriting(input, gaku);
    assert.equal(res.passed, false);
    assert.equal(Number.isInteger(res.score), true);
    assert.equal(res.score, 0);
    assert.equal(res.userStrokeCount, 0);
    const json = JSON.stringify(res);
    assert.equal(json.includes('null'), false);
    assert.equal(json.includes('NaN'), false);
  }
});

test('QA-029: malformed reference strokes (empty d, null, mixed valid/invalid) never throw and return finite [0..100] integer scores', () => {
  const oneHorizStroke = [[{ x: 10, y: 50 }, { x: 90, y: 50 }]];
  const twoHorizStrokes = [
    [{ x: 10, y: 35 }, { x: 90, y: 35 }],
    [{ x: 10, y: 65 }, { x: 90, y: 65 }],
  ];

  const allInvalidRefs = [
    { char: '一', strokes: [{ d: '' }] },
    { char: '一', strokes: [null] },
    { char: '一', strokes: [undefined, { d: 123 }, { d: 'Z' }] },
  ];

  for (const refData of allInvalidRefs) {
    for (const userInput of [oneHorizStroke, []]) {
      const res = evaluateKanjiHandwriting(userInput, refData);
      assert.equal(res.char, '一');
      assert.equal(res.expectedStrokeCount, 0);
      assert.equal(Number.isInteger(res.score), true);
      assert.ok(res.score >= 0 && res.score <= 100, `Expected [0..100] integer score, got ${res.score}`);
      assert.equal(res.passed, userInput.length > 0);
      assert.deepEqual(res.strokeDetails, []);
      const json = JSON.stringify(res);
      assert.equal(json.includes('NaN'), false);
      assert.equal(json.includes('null'), false);
    }
  }

  const mixedRef = { char: '二', strokes: [{ d: 'M10,50 L90,50' }, null, { d: '' }] };
  for (const userInput of [oneHorizStroke, twoHorizStrokes, []]) {
    const res = evaluateKanjiHandwriting(userInput, mixedRef);
    assert.equal(res.char, '二');
    assert.equal(res.expectedStrokeCount, 1);
    assert.equal(Number.isInteger(res.score), true);
    assert.ok(res.score >= 0 && res.score <= 100, `Expected [0..100] integer score, got ${res.score}`);
    const json = JSON.stringify(res);
    assert.equal(json.includes('NaN'), false);
    assert.equal(json.includes('null'), false);
  }
});
