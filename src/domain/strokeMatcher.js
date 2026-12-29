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
const PASS_THRESHOLD = 62;
const SHAPE_SCORE_FLOOR = 62;
const MAX_HUNGARIAN_DIM = 24;
const MAX_COORD_ABS = 1000;
const MAX_RAW_STROKES = 200;
const MAX_POINTS_PER_STROKE = 256;

const refDescriptorCache = new WeakMap();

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
  if (typeof d !== 'string' || d.length === 0) return [];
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
    const prevI = i;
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
      cmd = '';
    } else {
      i += 1;
    }
    if (i === prevI) {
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

function polylineLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += distance(points[i - 1], points[i]);
  }
  return total;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function toClampedScoreInt(value) {
  return Number.isFinite(value) ? clamp(Math.round(value), 0, 100) : 0;
}

export function resamplePolyline(points, n = RESAMPLE_POINTS) {
  if (!Array.isArray(points) || points.length === 0) return [];
  const count = Number.isFinite(n) ? Math.max(2, Math.floor(n)) : RESAMPLE_POINTS;
  if (points.length === 1) {
    return Array.from({ length: count }, () => ({ x: points[0].x, y: points[0].y }));
  }

  const segLengths = [];
  let totalLen = 0;
  for (let i = 1; i < points.length; i += 1) {
    const len = distance(points[i - 1], points[i]);
    segLengths.push(len);
    totalLen += len;
  }

  if (totalLen < 1e-6) {
    return Array.from({ length: count }, () => ({ x: points[0].x, y: points[0].y }));
  }

  const out = [{ x: points[0].x, y: points[0].y }];
  const step = totalLen / (count - 1);
  let accum = 0;
  let segIdx = 0;

  for (let k = 1; k < count - 1; k += 1) {
    const target = k * step;
    while (segIdx < segLengths.length - 1 && accum + segLengths[segIdx] < target) {
      accum += segLengths[segIdx];
      segIdx += 1;
    }
    const segLen = segLengths[segIdx] || 1e-6;
    const ratio = clamp((target - accum) / segLen, 0, 1);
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

/**
 * Spatial-aware tremor filter operating in normalized [10..90] coordinates:
 * smooths high-frequency stylus/point jitter on densely sampled strokes while
 * leaving sparse corner vertices (e.g. 3-point L-bends) intact.
 */
function smoothDenseTremor(points, maxStep = 12, passes = 2) {
  if (points.length <= 3) return points;
  const maxStepSq = maxStep * maxStep;
  let cur = points;

  for (let pass = 0; pass < passes; pass += 1) {
    const len = cur.length;
    const closeSeg = new Uint8Array(len - 1);
    for (let i = 0; i < len - 1; i += 1) {
      const dx = cur[i + 1].x - cur[i].x;
      const dy = cur[i + 1].y - cur[i].y;
      if (dx * dx + dy * dy <= maxStepSq) {
        closeSeg[i] = 1;
      }
    }

    const next = new Array(len);
    next[0] = closeSeg[0]
      ? { x: cur[0].x * 0.7 + cur[1].x * 0.3, y: cur[0].y * 0.7 + cur[1].y * 0.3 }
      : cur[0];
    for (let i = 1; i < len - 1; i += 1) {
      if (closeSeg[i - 1] && closeSeg[i]) {
        next[i] = {
          x: cur[i - 1].x * 0.25 + cur[i].x * 0.5 + cur[i + 1].x * 0.25,
          y: cur[i - 1].y * 0.25 + cur[i].y * 0.5 + cur[i + 1].y * 0.25,
        };
      } else {
        next[i] = cur[i];
      }
    }
    const last = len - 1;
    next[last] = closeSeg[last - 1]
      ? { x: cur[last].x * 0.7 + cur[last - 1].x * 0.3, y: cur[last].y * 0.7 + cur[last - 1].y * 0.3 }
      : cur[last];
    cur = next;
  }
  return cur;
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

function createEmptyStrokeDescriptor() {
  return {
    points: [],
    start: { x: 50, y: 50 },
    end: { x: 50, y: 50 },
    chordDx: 0,
    chordDy: 0,
    chordLength: 0,
    arcLength: 0,
    isShortDot: true,
    segments: [],
    validSegments: 0,
    tangents: [],
    dx: 0,
    dy: 0,
    straightness: 1,
  };
}

function buildStrokeDescriptor(scaledPoints) {
  if (!Array.isArray(scaledPoints) || scaledPoints.length === 0) {
    return createEmptyStrokeDescriptor();
  }
  const points = resamplePolyline(scaledPoints, RESAMPLE_POINTS);
  if (points.length === 0) {
    return createEmptyStrokeDescriptor();
  }
  const arcLength = polylineLength(points);
  const tangents = [];

  for (let i = 1; i < points.length; i += 1) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    const mag = Math.hypot(dx, dy);
    tangents.push(
      mag > 1e-4 ? { dx: dx / mag, dy: dy / mag, valid: true } : { dx: 0, dy: 0, valid: false }
    );
  }

  const dx = points[points.length - 1].x - points[0].x;
  const dy = points[points.length - 1].y - points[0].y;
  const chordLength = Math.hypot(dx, dy);
  const straightness = arcLength > 2 ? Math.min(1, chordLength / arcLength) : 1;

  return { points, arcLength, tangents, dx, dy, chordLength, straightness };
}

/**
 * Normalizes a character's strokes into a centered [10..90] square while preserving
 * aspect ratio (so a horizontal line '一' stays flat and wide rather than distorting).
 * Optional tremor smoothing runs in normalized [10..90] space so it is scale-invariant.
 */
function normalizeCharacterStrokes(strokes, { smoothUserTremor = false } = {}) {
  const bbox = getBoundingBox(strokes);
  const scale = 80 / Math.max(bbox.width, bbox.height, 18);
  const cx = bbox.minX + (bbox.maxX - bbox.minX) / 2;
  const cy = bbox.minY + (bbox.maxY - bbox.minY) / 2;

  return strokes.map((stroke) => {
    const scaled = stroke.map((p) => ({
      x: 50 + (p.x - cx) * scale,
      y: 50 + (p.y - cy) * scale,
    }));
    return buildStrokeDescriptor(smoothUserTremor ? smoothDenseTremor(scaled) : scaled);
  });
}

function getRefStrokeDescriptors(refKanjiData) {
  if (!refKanjiData || !Array.isArray(refKanjiData.strokes)) {
    return [];
  }
  const cached = refDescriptorCache.get(refKanjiData);
  if (
    cached &&
    cached.strokesRef === refKanjiData.strokes &&
    cached.count === refKanjiData.strokes.length
  ) {
    return cached.descriptors;
  }
  const refPolylines = refKanjiData.strokes
    .map((s) => parseSvgPathToPoints(typeof s?.d === 'string' ? s.d : ''))
    .filter((pts) => pts.length > 0);
  const descriptors =
    refPolylines.length > 0
      ? normalizeCharacterStrokes(refPolylines, { smoothUserTremor: false })
      : [];
  refDescriptorCache.set(refKanjiData, {
    strokesRef: refKanjiData.strokes,
    count: refKanjiData.strokes.length,
    descriptors,
  });
  return descriptors;
}

/**
 * Sharp directional gate: penalizes perpendicular and reversed strokes heavily
 * instead of mapping [-1, 1] -> [0, 100].
 */
function computeDirectionGate(effectiveDirCos) {
  if (effectiveDirCos < 0.1) {
    return Math.max(0.05, 0.25 * Math.max(0, (effectiveDirCos + 0.5) / 0.6));
  }
  if (effectiveDirCos < 0.35) {
    return 0.45 + ((effectiveDirCos - 0.1) / 0.25) * 0.55;
  }
  return 1;
}

function compareStrokeDescriptors(userStroke, refStroke) {
  if (
    !userStroke?.points?.length ||
    !refStroke?.points?.length ||
    userStroke.points.length !== refStroke.points.length
  ) {
    return { score: 0, meanDist: 100, directionOk: false };
  }
  let distSum = 0;
  for (let i = 0; i < userStroke.points.length; i += 1) {
    distSum += distance(userStroke.points[i], refStroke.points[i]);
  }
  const meanDist = distSum / userStroke.points.length;
  const posScore = clamp(100 * (1 - meanDist / 24), 0, 100);

  let cosSum = 0;
  let posCosSqSum = 0;
  let validSegments = 0;
  for (let i = 0; i < userStroke.tangents.length; i += 1) {
    const ut = userStroke.tangents[i];
    const rt = refStroke.tangents[i];
    if (ut.valid && rt.valid) {
      const cos = clamp(ut.dx * rt.dx + ut.dy * rt.dy, -1, 1);
      cosSum += cos;
      const posCos = Math.max(0, cos);
      posCosSqSum += posCos * posCos;
      validSegments += 1;
    }
  }
  const zeroLengthAgainstLongRef = validSegments === 0 && refStroke.arcLength >= 12;
  const meanTangentCos = validSegments > 0 ? cosSum / validSegments : zeroLengthAgainstLongRef ? 0 : 1;

  const startEndCos =
    userStroke.chordLength > 3 && refStroke.chordLength > 3
      ? clamp(
          (userStroke.dx * refStroke.dx + userStroke.dy * refStroke.dy) /
            (userStroke.chordLength * refStroke.chordLength),
          -1,
          1
        )
      : meanTangentCos;

  // Short reference dots/ticks rely on start->end direction rather than noisy sub-segments
  const isShortDot = refStroke.arcLength < 16 && userStroke.arcLength < 24;
  const tangentScore = isShortDot
    ? Math.pow(Math.max(0, startEndCos), 1.5) * 100
    : validSegments > 0
      ? (posCosSqSum / validSegments) * 100
      : zeroLengthAgainstLongRef
        ? 0
        : 100;

  const maxLen = Math.max(userStroke.arcLength, refStroke.arcLength);
  const lenRatio =
    refStroke.arcLength < 10 && userStroke.arcLength < 14
      ? 0.9
      : Math.min(userStroke.arcLength, refStroke.arcLength) / Math.max(maxLen, 1e-6);
  const lengthScore = lenRatio * 100;

  const effectiveDirCos = isShortDot ? startEndCos : Math.min(startEndCos, meanTangentCos);
  const dirGate = computeDirectionGate(effectiveDirCos);

  // Position proximity gate: distant strokes cannot earn high credit from tangent/length alone
  const posGate = Math.min(1, posScore / 35);

  // Bend/straightness gate on substantial strokes distinguishes L-bends/hooks from straight slashes
  const bendDiff = Math.abs(userStroke.straightness - refStroke.straightness);
  const bendGate =
    refStroke.arcLength < 18 || bendDiff <= 0.14
      ? 1
      : Math.max(0.25, 1 - (bendDiff - 0.14) * 2.2);

  const rawScore = posScore * 0.5 + tangentScore * 0.35 + lengthScore * 0.15;

  return {
    score: toClampedScoreInt(rawScore * dirGate * posGate * bendGate),
    meanDist: Number.isFinite(meanDist) ? Math.round(meanDist * 10) / 10 : 100,
    directionOk: effectiveDirCos >= 0.15,
  };
}

/**
 * Exact O(K^3) Kuhn-Munkres (Hungarian) maximum-weight 1-to-1 bipartite assignment.
 * Returns an Int32Array of length `rows` mapping each reference stroke to its uniquely
 * assigned user stroke index (or -1 if unmatched).
 */
function solveMaxAssignmentHungarian(scoreMatrix) {
  const rows = scoreMatrix.length;
  const cols = scoreMatrix[0]?.length || 0;
  const n = Math.max(rows, cols);
  if (n === 0) return new Int32Array(0);

  let maxVal = 0;
  for (let i = 0; i < rows; i += 1) {
    for (let j = 0; j < cols; j += 1) {
      const raw = scoreMatrix[i][j];
      const val = Number.isFinite(raw) ? raw : 0;
      if (val > maxVal) maxVal = val;
    }
  }

  const cost = Array.from({ length: n + 1 }, () => new Float64Array(n + 1));
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const raw = i <= rows && j <= cols ? scoreMatrix[i - 1][j - 1] : 0;
      const val = Number.isFinite(raw) ? raw : 0;
      cost[i][j] = maxVal - val;
    }
  }

  const u = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1);
  const way = new Int32Array(n + 1);

  for (let i = 1; i <= n; i += 1) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(Infinity);
    const used = new Uint8Array(n + 1);
    let aborted = false;

    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j += 1) {
        if (!used[j]) {
          const cur = cost[i0][j] - u[i0] - v[j];
          if (cur < minv[j]) {
            minv[j] = cur;
            way[j] = j0;
          }
          if (minv[j] < delta) {
            delta = minv[j];
            j1 = j;
          }
        }
      }
      if (j1 === 0 || !Number.isFinite(delta)) {
        aborted = true;
        break;
      }
      for (let j = 0; j <= n; j += 1) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);

    if (aborted) continue;

    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const result = new Int32Array(rows).fill(-1);
  for (let j = 1; j <= cols; j += 1) {
    if (p[j] >= 1 && p[j] <= rows) {
      result[p[j] - 1] = j - 1;
    }
  }
  return result;
}

/**
 * Deterministic 1-to-1 greedy fallback without replacement for extreme stroke counts (> 24).
 */
function solveMaxAssignmentGreedy(scoreMatrix) {
  const rows = scoreMatrix.length;
  const cols = scoreMatrix[0]?.length || 0;
  const edges = [];
  for (let r = 0; r < rows; r += 1) {
    for (let u = 0; u < cols; u += 1) {
      edges.push({ r, u, score: scoreMatrix[r][u] });
    }
  }
  edges.sort((a, b) => b.score - a.score || a.r - b.r || a.u - b.u);

  const result = new Int32Array(rows).fill(-1);
  const usedCols = new Uint8Array(cols);
  for (const edge of edges) {
    if (result[edge.r] === -1 && !usedCols[edge.u]) {
      result[edge.r] = edge.u;
      usedCols[edge.u] = 1;
    }
  }
  return result;
}

function solveUniqueStrokeAssignment(scoreMatrix) {
  const rows = scoreMatrix.length;
  const cols = scoreMatrix[0]?.length || 0;
  if (Math.max(rows, cols) <= MAX_HUNGARIAN_DIM) {
    return solveMaxAssignmentHungarian(scoreMatrix);
  }
  return solveMaxAssignmentGreedy(scoreMatrix);
}

function decimateStrokePoints(rawStroke, maxPoints = MAX_POINTS_PER_STROKE) {
  const len = rawStroke.length;
  if (len <= maxPoints) return rawStroke;
  const sampled = new Array(maxPoints);
  const lastIdx = len - 1;
  const step = lastIdx / (maxPoints - 1);
  for (let k = 0; k < maxPoints - 1; k += 1) {
    sampled[k] = rawStroke[Math.floor(k * step)];
  }
  sampled[maxPoints - 1] = rawStroke[lastIdx];
  return sampled;
}

function isValidCoordPoint(pt) {
  return (
    Boolean(pt) &&
    typeof pt === 'object' &&
    typeof pt.x === 'number' &&
    typeof pt.y === 'number' &&
    Number.isFinite(pt.x) &&
    Number.isFinite(pt.y) &&
    Math.abs(pt.x) <= MAX_COORD_ABS &&
    Math.abs(pt.y) <= MAX_COORD_ABS
  );
}

function sanitizeUserStrokes(userStrokes) {
  if (!Array.isArray(userStrokes)) return [];
  const limit = Math.min(userStrokes.length, MAX_RAW_STROKES);
  const clean = [];

  for (let s = 0; s < limit; s += 1) {
    const rawStroke = userStrokes[s];
    if (!Array.isArray(rawStroke) || rawStroke.length < 2) continue;
    const decimated = decimateStrokePoints(rawStroke, MAX_POINTS_PER_STROKE);
    const validPts = [];
    for (let p = 0; p < decimated.length; p += 1) {
      const pt = decimated[p];
      if (isValidCoordPoint(pt)) {
        validPts.push({ x: pt.x, y: pt.y });
      }
    }
    if (validPts.length >= 2) {
      clean.push(validPts);
    }
  }
  return clean;
}

function computeAllowedCountDiff(expectedCount) {
  if (expectedCount <= 4) return 0;
  return Math.min(2, Math.floor(expectedCount * 0.25));
}

function buildFeedback({ passed, finalScore, countDiff, userCount, expectedCount, reversedRatio }) {
  if (passed && finalScore >= 82 && countDiff === 0) {
    return {
      feedbackJa: 'はなまる！とてもきれいな形と画数です！',
      feedbackEn: 'Hanamaru! Great shape and exact stroke count!',
    };
  }
  if (passed) {
    return {
      feedbackJa:
        countDiff === 0
          ? 'よく書けました！バランスのよい漢字です。'
          : `よく書けました！（正しい画数は ${expectedCount} 画だよ）`,
      feedbackEn:
        countDiff === 0
          ? 'Nice job! Clear and well-balanced kanji.'
          : `Good job! (Exact stroke count is ${expectedCount} strokes.)`,
    };
  }
  if (countDiff > 0) {
    return {
      feedbackJa: `画数がちがうみたい（書いた数: ${userCount}画 / 正しい数: ${expectedCount}画）。お手本を見てみよう！`,
      feedbackEn: `Stroke count differs (you drew ${userCount}, expected ${expectedCount}). Check the stroke order guide!`,
    };
  }
  if (reversedRatio >= 0.5) {
    return {
      feedbackJa: '書く向きが反対の画があるみたい！お手本を見て上から下・左から右に書いてみよう。',
      feedbackEn: 'Some strokes look reversed! Check the guide and write top-to-bottom, left-to-right.',
    };
  }
  return {
    feedbackJa: 'もう少し！4×4の点線ガイドに合わせて書いてみよう。',
    feedbackEn: 'Almost there! Try aligning the strokes with the 4×4 dotted guides.',
  };
}

function buildNoReferenceFallback(refKanjiData, cleanUser) {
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

/**
 * Evaluates user-drawn strokes for one kanji character against KanjiVG reference data.
 *
 * @param {Array<Array<{x: number, y: number}>>} userStrokes - Normalized [0..100] strokes.
 * @param {object} refKanjiData - Entry from kanjiStrokes.json (`{ char, strokeCount, strokes: [{ d }] }`).
 */
export function evaluateKanjiHandwriting(userStrokes, refKanjiData) {
  const cleanUser = sanitizeUserStrokes(userStrokes);

  if (!refKanjiData || !Array.isArray(refKanjiData.strokes) || refKanjiData.strokes.length === 0) {
    return buildNoReferenceFallback(refKanjiData, cleanUser);
  }

  const normRef = getRefStrokeDescriptors(refKanjiData);
  if (normRef.length === 0) {
    return buildNoReferenceFallback(refKanjiData, cleanUser);
  }

  const expectedCount = normRef.length;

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

  const countDiff = Math.abs(cleanUser.length - expectedCount);

  // Short-circuit excessive stroke spam before allocating any R x U matrix or sorting edges
  if (cleanUser.length > Math.max(expectedCount * 3, 48)) {
    const { feedbackJa, feedbackEn } = buildFeedback({
      passed: false,
      finalScore: 0,
      countDiff,
      userCount: cleanUser.length,
      expectedCount,
      reversedRatio: 0,
    });
    return {
      char: refKanjiData.char,
      passed: false,
      score: 0,
      userStrokeCount: cleanUser.length,
      expectedStrokeCount: expectedCount,
      strokeCountMatch: false,
      feedbackJa,
      feedbackEn,
      strokeDetails: [],
    };
  }

  const normUser = normalizeCharacterStrokes(cleanUser, { smoothUserTremor: true });

  const maxCountDiff = computeAllowedCountDiff(expectedCount);
  const countScore =
    countDiff === 0 ? 100 : countDiff === 1 ? 72 : countDiff === 2 ? 42 : Math.max(10, 35 - countDiff * 8);

  // Pairwise stroke comparison matrix + optimal 1-to-1 unique assignment without replacement
  const compMatrix = normRef.map((refStroke) =>
    normUser.map((userStroke) => compareStrokeDescriptors(userStroke, refStroke))
  );
  const scoreMatrix = compMatrix.map((row) => row.map((entry) => entry.score));
  const assignment = solveUniqueStrokeAssignment(scoreMatrix);

  const strokeDetails = [];
  const matchedScores = [];
  let blendedSum = 0;
  let reversedCount = 0;

  for (let i = 0; i < expectedCount; i += 1) {
    const matchedIdx = assignment[i];
    const matchedComp = matchedIdx >= 0 ? compMatrix[i][matchedIdx] : null;
    const matchedScore = matchedComp ? matchedComp.score : 0;
    const orderedScore = i < normUser.length ? compMatrix[i][i].score : 0;
    const blended = toClampedScoreInt(orderedScore * 0.35 + matchedScore * 0.65);

    blendedSum += blended;
    matchedScores.push(matchedScore);
    const directionOk = matchedComp ? matchedComp.directionOk : false;
    if (matchedComp && !directionOk) reversedCount += 1;

    strokeDetails.push({
      strokeIndex: i + 1,
      score: blended,
      directionOk,
    });
  }

  const denom = Math.max(expectedCount, normUser.length);
  const meanShape = denom > 0 ? blendedSum / denom : 0;

  // Blend mean stroke shape with worst quartile to catch single completely misplaced strokes (e.g. 太 vs 犬)
  const sortedMatched = [...matchedScores].sort((a, b) => a - b);
  const worstCount = Math.max(1, Math.ceil(sortedMatched.length * 0.25));
  let worstSum = 0;
  for (let i = 0; i < worstCount; i += 1) worstSum += sortedMatched[i];
  const worstQuartile = worstSum / worstCount;
  const shapeScore = meanShape * 0.8 + worstQuartile * 0.2;

  // Reject single-dot or tiny scribbles that occupy < 12% of the box
  const rawBbox = getBoundingBox(cleanUser);
  const span = Math.max(rawBbox.width, rawBbox.height);
  const sizeFactor = span < 12 ? 0.35 : span < 22 ? 0.75 : 1;

  const finalScore = toClampedScoreInt((shapeScore * 0.78 + countScore * 0.22) * sizeFactor);
  const passed =
    finalScore >= PASS_THRESHOLD &&
    shapeScore >= SHAPE_SCORE_FLOOR &&
    countDiff <= maxCountDiff;

  const reversedRatio = expectedCount > 0 ? reversedCount / expectedCount : 0;
  const { feedbackJa, feedbackEn } = buildFeedback({
    passed,
    finalScore,
    countDiff,
    userCount: cleanUser.length,
    expectedCount,
    reversedRatio,
  });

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
