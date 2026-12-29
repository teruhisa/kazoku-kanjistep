/**
 * Single-responsibility domain module: Free-Form Kanji Stroke Matcher.
 *
 * Evaluates free-form handwriting strokes (drawn via Apple Pencil, touch, or mouse
 * inside a normalized [0..100] x [0..100] 4x4 square grid) against official KanjiVG
 * SVG stroke paths (native 109x109 viewBox).
 *
 * Pure JS (zero browser DOM dependency) so the exact same matcher runs in both
 * backend validation / unit tests and client instant feedback.
 */

const RESAMPLE_POINTS = 16;
const PASS_THRESHOLD = 58;

function tokenizeSvgPath(d) {
  const tokens = [];
  const regex = /([a-zA-Z])|(-?\d*\.?\d+(?:e[-+]?\d+)?)/g;
  let match;
  while ((match = regex.exec(d)) !== null) {
    if (match[1]) tokens.push(match[1]);
    else tokens.push(Number(match[2]));
  }
  return tokens;
}

function sampleCubicBezier(p0, p1, p2, p3, steps = 8) {
  const pts = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    const x =
      mt * mt * mt * p0.x +
      3 * mt * mt * t * p1.x +
      3 * mt * t * t * p2.x +
      t * t * t * p3.x;
    const y =
      mt * mt * mt * p0.y +
      3 * mt * mt * t * p1.y +
      3 * mt * t * t * p2.y +
      t * t * t * p3.y;
    pts.push({ x, y });
  }
  return pts;
}

function sampleQuadraticBezier(p0, p1, p2, steps = 6) {
  const pts = [];
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * p0.x + 2 * mt * t * p1.x + t * t * p2.x;
    const y = mt * mt * p0.y + 2 * mt * t * p1.y + t * t * p2.y;
    pts.push({ x, y });
  }
  return pts;
}

/**
 * Parses a KanjiVG SVG path `d` string into an ordered array of `{ x, y }` points
 * scaled from KanjiVG's 109x109 viewBox to [0..100] x [0..100].
 */
export function parseSvgPathToPoints(d) {
  const tokens = tokenizeSvgPath(d);
  const points = [];
  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let lastCtrlX = 0;
  let lastCtrlY = 0;
  let prevCmd = '';

  const readNum = () => (typeof tokens[i] === 'number' ? tokens[i++] : 0);

  while (i < tokens.length) {
    if (typeof tokens[i] === 'string') {
      cmd = tokens[i++];
    }
    const isRel = cmd === cmd.toLowerCase();
    const upper = cmd.toUpperCase();

    if (upper === 'M') {
      const x = readNum() + (isRel ? cx : 0);
      const y = readNum() + (isRel ? cy : 0);
      cx = x;
      cy = y;
      points.push({ x, y });
      cmd = isRel ? 'l' : 'L';
    } else if (upper === 'L') {
      const x = readNum() + (isRel ? cx : 0);
      const y = readNum() + (isRel ? cy : 0);
      cx = x;
      cy = y;
      points.push({ x, y });
    } else if (upper === 'H') {
      const x = readNum() + (isRel ? cx : 0);
      cx = x;
      points.push({ x: cx, y: cy });
    } else if (upper === 'V') {
      const y = readNum() + (isRel ? cy : 0);
      cy = y;
      points.push({ x: cx, y: cy });
    } else if (upper === 'C') {
      const x1 = readNum() + (isRel ? cx : 0);
      const y1 = readNum() + (isRel ? cy : 0);
      const x2 = readNum() + (isRel ? cx : 0);
      const y2 = readNum() + (isRel ? cy : 0);
      const x = readNum() + (isRel ? cx : 0);
      const y = readNum() + (isRel ? cy : 0);
      points.push(...sampleCubicBezier({ x: cx, y: cy }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x, y }));
      lastCtrlX = x2;
      lastCtrlY = y2;
      cx = x;
      cy = y;
    } else if (upper === 'S') {
      const x1 = prevCmd === 'C' || prevCmd === 'S' ? 2 * cx - lastCtrlX : cx;
      const y1 = prevCmd === 'C' || prevCmd === 'S' ? 2 * cy - lastCtrlY : cy;
      const x2 = readNum() + (isRel ? cx : 0);
      const y2 = readNum() + (isRel ? cy : 0);
      const x = readNum() + (isRel ? cx : 0);
      const y = readNum() + (isRel ? cy : 0);
      points.push(...sampleCubicBezier({ x: cx, y: cy }, { x: x1, y: y1 }, { x: x2, y: y2 }, { x, y }));
      lastCtrlX = x2;
      lastCtrlY = y2;
      cx = x;
      cy = y;
    } else if (upper === 'Q') {
      const x1 = readNum() + (isRel ? cx : 0);
      const y1 = readNum() + (isRel ? cy : 0);
      const x = readNum() + (isRel ? cx : 0);
      const y = readNum() + (isRel ? cy : 0);
      points.push(...sampleQuadraticBezier({ x: cx, y: cy }, { x: x1, y: y1 }, { x, y }));
      lastCtrlX = x1;
      lastCtrlY = y1;
      cx = x;
      cy = y;
    } else if (upper === 'Z') {
      if (points.length > 0) {
        points.push({ ...points[0] });
      }
    } else {
      i += 1;
    }
    prevCmd = upper;
  }

  return points.map((p) => ({
    x: (p.x / 109) * 100,
    y: (p.y / 109) * 100,
  }));
}

function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function resamplePolyline(points, n = RESAMPLE_POINTS) {
  if (!Array.isArray(points) || points.length === 0) return [];
  if (points.length === 1) {
    return Array.from({ length: n }, () => ({ x: points[0].x, y: points[0].y }));
  }

  const segLengths = [];
  let totalLen = 0;
  for (let i = 1; i < points.length; i += 1) {
    const len = distance(points[i - 1], points[i]);
    segLengths.push(len);
    totalLen += len;
  }

  if (totalLen < 1e-6) {
    return Array.from({ length: n }, () => ({ x: points[0].x, y: points[0].y }));
  }

  const out = [{ x: points[0].x, y: points[0].y }];
  const step = totalLen / (n - 1);
  let accum = 0;
  let segIdx = 0;

  for (let k = 1; k < n - 1; k += 1) {
    const target = k * step;
    while (segIdx < segLengths.length - 1 && accum + segLengths[segIdx] < target) {
      accum += segLengths[segIdx];
      segIdx += 1;
    }
    const segLen = segLengths[segIdx] || 1e-6;
    const ratio = Math.max(0, Math.min(1, (target - accum) / segLen));
    const pA = points[segIdx];
    const pB = points[segIdx + 1];
    out.push({
      x: pA.x + (pB.x - pA.x) * ratio,
      y: pA.y + (pB.y - pA.y) * ratio,
    });
  }
  out.push({ x: points[points.length - 1].x, y: points[points.length - 1].y });
  return out;
}

function getBoundingBox(strokes) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const stroke of strokes) {
    for (const p of stroke) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (!Number.isFinite(minX)) {
    return { minX: 0, minY: 0, maxX: 100, maxY: 100, width: 100, height: 100 };
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

/**
 * Normalizes a character's strokes into a centered [10..90] square while preserving
 * aspect ratio (so a horizontal line '一' stays flat and wide rather than distorting).
 */
function normalizeCharacterStrokes(strokes) {
  const bbox = getBoundingBox(strokes);
  const scale = 80 / Math.max(bbox.width, bbox.height, 18);
  const cx = (bbox.minX + bbox.maxX) / 2;
  const cy = (bbox.minY + bbox.maxY) / 2;

  return strokes.map((stroke) =>
    resamplePolyline(
      stroke.map((p) => ({
        x: 50 + (p.x - cx) * scale,
        y: 50 + (p.y - cy) * scale,
      })),
      RESAMPLE_POINTS
    )
  );
}

function compareTwoResampledStrokes(userPts, refPts) {
  let distSum = 0;
  for (let i = 0; i < userPts.length; i += 1) {
    distSum += distance(userPts[i], refPts[i]);
  }
  const meanDist = distSum / userPts.length;
  // Direction cosine between overall start->end vectors
  const udx = userPts[userPts.length - 1].x - userPts[0].x;
  const udy = userPts[userPts.length - 1].y - userPts[0].y;
  const rdx = refPts[refPts.length - 1].x - refPts[0].x;
  const rdy = refPts[refPts.length - 1].y - refPts[0].y;
  const uMag = Math.hypot(udx, udy);
  const rMag = Math.hypot(rdx, rdy);
  const dirCos = uMag > 2 && rMag > 2 ? (udx * rdx + udy * rdy) / (uMag * rMag) : 1;

  // Position similarity (0..100): 0px error = 100, 38px average error = 0
  const posScore = Math.max(0, Math.min(100, 100 * (1 - meanDist / 42)));
  // Direction bonus/penalty (maps [-1, 1] -> [0, 100])
  const dirScore = Math.max(0, Math.min(100, ((dirCos + 1) / 2) * 100));

  return {
    score: Math.round(posScore * 0.72 + dirScore * 0.28),
    meanDist: Math.round(meanDist * 10) / 10,
    directionOk: dirCos >= 0.15,
  };
}

/**
 * Evaluates user-drawn strokes for one kanji character against KanjiVG reference data.
 *
 * @param {Array<Array<{x: number, y: number}>>} userStrokes - Normalized [0..100] strokes.
 * @param {object} refKanjiData - Entry from kanjiStrokes.json (`{ char, strokeCount, strokes: [{ d }] }`).
 */
export function evaluateKanjiHandwriting(userStrokes, refKanjiData) {
  const cleanUser = (Array.isArray(userStrokes) ? userStrokes : []).filter(
    (s) => Array.isArray(s) && s.length >= 2
  );

  if (!refKanjiData || !Array.isArray(refKanjiData.strokes) || refKanjiData.strokes.length === 0) {
    return {
      char: refKanjiData?.char || '?',
      passed: cleanUser.length > 0,
      score: cleanUser.length > 0 ? 75 : 0,
      userStrokeCount: cleanUser.length,
      expectedStrokeCount: 0,
      strokeCountMatch: false,
      feedbackJa: cleanUser.length > 0 ? '書けました！お手本と見くらべよう。' : 'まずはマスの中に書いてみよう！',
      feedbackEn: cleanUser.length > 0 ? 'Written! Compare with the model.' : 'Draw inside the 4×4 box first.',
      strokeDetails: [],
    };
  }

  const expectedCount = refKanjiData.strokes.length;

  if (cleanUser.length === 0) {
    return {
      char: refKanjiData.char,
      passed: false,
      score: 0,
      userStrokeCount: 0,
      expectedStrokeCount: expectedCount,
      strokeCountMatch: false,
      feedbackJa: 'マスの中に漢字を書いてみよう！',
      feedbackEn: 'Write the kanji inside the 4×4 grid box.',
      strokeDetails: [],
    };
  }

  const refPolylines = refKanjiData.strokes.map((s) => parseSvgPathToPoints(s.d));
  const normUser = normalizeCharacterStrokes(cleanUser);
  const normRef = normalizeCharacterStrokes(refPolylines);

  // Stroke count score (generous for kids: exact = 100, off by 1 = 72, off by 2 = 42, else 15)
  const countDiff = Math.abs(cleanUser.length - expectedCount);
  const countScore =
    countDiff === 0 ? 100 : countDiff === 1 ? 72 : countDiff === 2 ? 42 : Math.max(10, 35 - countDiff * 8);

  // Match each reference stroke against the best available user stroke (preferring stroke order)
  const strokeDetails = [];
  const pairCount = Math.min(normUser.length, normRef.length);
  let orderedScoreSum = 0;

  for (let i = 0; i < pairCount; i += 1) {
    const direct = compareTwoResampledStrokes(normUser[i], normRef[i]);
    // Also check if stroke matches closely in unordered position (rewards shape even if stroke order swapped)
    let bestUnordered = direct.score;
    for (let j = 0; j < normUser.length; j += 1) {
      if (j === i) continue;
      const alt = compareTwoResampledStrokes(normUser[j], normRef[i]);
      if (alt.score > bestUnordered) bestUnordered = alt.score;
    }
    const blended = Math.round(direct.score * 0.65 + bestUnordered * 0.35);
    orderedScoreSum += blended;
    strokeDetails.push({
      strokeIndex: i + 1,
      score: blended,
      directionOk: direct.directionOk,
    });
  }

  const shapeScore = pairCount > 0 ? orderedScoreSum / Math.max(expectedCount, normUser.length) : 0;

  // Reject single-dot or tiny scribbles that occupy < 10% of the box
  const rawBbox = getBoundingBox(cleanUser);
  const span = Math.max(rawBbox.width, rawBbox.height);
  const sizeFactor = span < 12 ? 0.35 : span < 22 ? 0.75 : 1;

  const finalScore = Math.round((shapeScore * 0.7 + countScore * 0.3) * sizeFactor);
  const passed = finalScore >= PASS_THRESHOLD && countDiff <= Math.max(1, Math.floor(expectedCount * 0.35));

  let feedbackJa;
  let feedbackEn;
  if (passed && finalScore >= 82 && countDiff === 0) {
    feedbackJa = 'はなまる！とてもきれいな形と画数です！';
    feedbackEn = 'Hanamaru! Great shape and exact stroke count!';
  } else if (passed) {
    feedbackJa = countDiff === 0
      ? 'よく書けました！バランスのよい漢字です。'
      : `よく書けました！（正しい画数は ${expectedCount} 画だよ）`;
    feedbackEn = countDiff === 0
      ? 'Nice job! Clear and well-balanced kanji.'
      : `Good job! (Exact stroke count is ${expectedCount} strokes.)`;
  } else if (countDiff > 0) {
    feedbackJa = `画数がちがうみたい（書いた数: ${cleanUser.length}画 / 正しい数: ${expectedCount}画）。お手本を見てみよう！`;
    feedbackEn = `Stroke count differs (you drew ${cleanUser.length}, expected ${expectedCount}). Check the stroke order guide!`;
  } else {
    feedbackJa = 'もう少し！4×4の点線ガイドに合わせて書いてみよう。';
    feedbackEn = 'Almost there! Try aligning the strokes with the 4×4 dotted guides.';
  }

  return {
    char: refKanjiData.char,
    passed,
    score: finalScore,
    userStrokeCount: cleanUser.length,
    expectedStrokeCount: expectedCount,
    strokeCountMatch: countDiff === 0,
    feedbackJa,
    feedbackEn,
    strokeDetails,
  };
}
