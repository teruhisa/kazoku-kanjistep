/**
 * Single-responsibility pure domain module: Zero-dependency ISO/IEC 18004 QR Code Generator.
 *
 * Supports UTF-8 Byte Mode, Error Correction Level M, Versions 1–10 (up to 213 UTF-8 bytes —
 * plenty for multi-family kid & parent pairing URLs) and renders crisp inline SVG with
 * a standard 4-module quiet zone so iPad/iPhone Camera scans instantaneously with zero external APIs.
 */

// GF(256) with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecLen) {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < ecLen; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    for (let j = 0; j < ecLen - 1; j += 1) {
      rem[j] = rem[j + 1] ^ gfMul(gen[j + 1], factor);
    }
    rem[ecLen - 1] = gfMul(gen[ecLen], factor);
  }
  return rem;
}

// ISO/IEC 18004 Table 9 — Error Correction Level M, Versions 1..10:
// [totalDataCodewords, ecCodewordsPerBlock, group1Blocks, group1DataLen, group2Blocks, group2DataLen]
const VERSION_M_SPECS = Object.freeze([
  null,
  [16, 10, 1, 16, 0, 0], // V1  (21x21, max 14 bytes)
  [28, 16, 1, 28, 0, 0], // V2  (25x25, max 26 bytes)
  [44, 26, 1, 44, 0, 0], // V3  (29x29, max 42 bytes)
  [64, 18, 2, 32, 0, 0], // V4  (33x33, max 62 bytes)
  [86, 24, 2, 43, 0, 0], // V5  (37x37, max 84 bytes)
  [108, 16, 4, 27, 0, 0], // V6  (41x41, max 106 bytes)
  [124, 18, 4, 31, 0, 0], // V7  (45x45, max 122 bytes)
  [154, 22, 2, 38, 2, 39], // V8  (49x49, max 152 bytes)
  [182, 22, 3, 36, 2, 37], // V9  (53x53, max 180 bytes)
  [216, 26, 4, 43, 1, 44], // V10 (57x57, max 213 bytes)
]);

const ALIGNMENT_CENTERS = Object.freeze([
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
]);

// Precomputed BCH(15,5) format strings for EC Level M (00) + Masks 0..7, XORed with 0x5412
const FORMAT_BITS_M = Object.freeze([
  0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0,
]);

// Precomputed BCH(18,6) version info bits for Versions 7..10
const VERSION_INFO_BITS = Object.freeze({
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
});

function utf8Bytes(text) {
  return new TextEncoder().encode(String(text ?? ''));
}

function chooseVersion(byteLen) {
  for (let v = 1; v < VERSION_M_SPECS.length; v += 1) {
    const totalDataCw = VERSION_M_SPECS[v][0];
    const countBits = v <= 9 ? 8 : 16;
    const overheadBits = 4 + countBits;
    const capacityBytes = Math.floor((totalDataCw * 8 - overheadBits) / 8);
    if (byteLen <= capacityBytes) return v;
  }
  throw new Error(`QR payload too long (${byteLen} bytes; max 213 bytes supported)`);
}

function buildDataCodewords(bytes, version) {
  const totalDataCw = VERSION_M_SPECS[version][0];
  const totalBits = totalDataCw * 8;
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode indicator: Byte mode (0100)
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for V1-9, 16 bits for V10)
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bytes[i], 8);
  }
  // Terminator (up to 4 zero bits)
  const termLen = Math.min(4, totalBits - bits.length);
  pushBits(0, termLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(totalDataCw);
  const usedBytes = bits.length / 8;
  for (let i = 0; i < usedBytes; i += 1) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | bits[i * 8 + j];
    }
    codewords[i] = b;
  }
  // Pad codewords alternating 0xEC, 0x11
  for (let i = usedBytes; i < totalDataCw; i += 1) {
    codewords[i] = (i - usedBytes) % 2 === 0 ? 0xec : 0x11;
  }
  return codewords;
}

function interleaveBlocks(dataCw, version) {
  const [, ecLen, g1Count, g1Len, g2Count, g2Len] = VERSION_M_SPECS[version];
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let i = 0; i < g1Count; i += 1) {
    const blk = dataCw.subarray(offset, offset + g1Len);
    offset += g1Len;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEc(blk, ecLen));
  }
  for (let i = 0; i < g2Count; i += 1) {
    const blk = dataCw.subarray(offset, offset + g2Len);
    offset += g2Len;
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEc(blk, ecLen));
  }

  const out = [];
  const maxDataLen = Math.max(g1Len, g2Len);
  for (let i = 0; i < maxDataLen; i += 1) {
    for (let b = 0; b < dataBlocks.length; b += 1) {
      if (i < dataBlocks[b].length) out.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < ecLen; i += 1) {
    for (let b = 0; b < ecBlocks.length; b += 1) {
      out.push(ecBlocks[b][i]);
    }
  }
  return new Uint8Array(out);
}

function createEmptyMatrix(size) {
  return {
    size,
    modules: Array.from({ length: size }, () => new Uint8Array(size)),
    isFunction: Array.from({ length: size }, () => new Uint8Array(size)),
  };
}

function setFunctionModule(mat, r, c, dark) {
  if (r < 0 || c < 0 || r >= mat.size || c >= mat.size) return;
  mat.modules[r][c] = dark ? 1 : 0;
  mat.isFunction[r][c] = 1;
}

function drawFinderPattern(mat, topR, leftC) {
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = topR + dr;
      const c = leftC + dc;
      if (r < 0 || c < 0 || r >= mat.size || c >= mat.size) continue;
      const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setFunctionModule(mat, r, c, inOuter && (onBorder || inCenter));
    }
  }
}

function drawAlignmentPattern(mat, centerR, centerC) {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFunctionModule(mat, centerR + dr, centerC + dc, dist !== 1);
    }
  }
}

function drawFunctionPatterns(mat, version) {
  const n = mat.size;
  // Finder patterns (3 corners)
  drawFinderPattern(mat, 0, 0);
  drawFinderPattern(mat, 0, n - 7);
  drawFinderPattern(mat, n - 7, 0);

  // Alignment patterns
  const centers = ALIGNMENT_CENTERS[version];
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      const r = centers[i];
      const c = centers[j];
      if ((i === 0 && j === 0) || (i === 0 && j === centers.length - 1) || (i === centers.length - 1 && j === 0)) {
        continue;
      }
      drawAlignmentPattern(mat, r, c);
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i += 1) {
    if (!mat.isFunction[6][i]) setFunctionModule(mat, 6, i, i % 2 === 0);
    if (!mat.isFunction[i][6]) setFunctionModule(mat, i, 6, i % 2 === 0);
  }

  // Reserve format info areas (filled after masking)
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunctionModule(mat, 8, i, false);
      setFunctionModule(mat, i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunctionModule(mat, 8, n - 1 - i, false);
  }
  for (let i = 0; i < 7; i += 1) {
    setFunctionModule(mat, n - 1 - i, 8, false);
  }
  // Dark module
  setFunctionModule(mat, n - 8, 8, true);

  // Version info for V7+
  if (version >= 7) {
    const bits = VERSION_INFO_BITS[version];
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = n - 11 + (i % 3);
      setFunctionModule(mat, a, b, dark);
      setFunctionModule(mat, b, a, dark);
    }
  }
}

function placeCodewords(mat, codewords) {
  const n = mat.size;
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  let upward = true;

  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column
    for (let step = 0; step < n; step += 1) {
      const r = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = right - dx;
        if (mat.isFunction[r][c]) continue;
        let dark = false;
        if (bitIndex < totalBits) {
          dark = ((codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) === 1;
        }
        mat.modules[r][c] = dark ? 1 : 0;
        bitIndex += 1;
      }
    }
    upward = !upward;
  }
}

function maskCondition(maskId, r, c) {
  switch (maskId) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyFormatBits(mat, maskId) {
  const n = mat.size;
  const bits = FORMAT_BITS_M[maskId];
  // Top-left around finder
  for (let i = 0; i <= 5; i += 1) mat.modules[8][i] = (bits >>> (14 - i)) & 1;
  mat.modules[8][7] = (bits >>> 8) & 1;
  mat.modules[8][8] = (bits >>> 7) & 1;
  mat.modules[7][8] = (bits >>> 6) & 1;
  for (let i = 0; i <= 5; i += 1) mat.modules[5 - i][8] = (bits >>> (5 - i)) & 1;

  // Bottom-left vertical + Top-right horizontal
  for (let i = 0; i < 7; i += 1) mat.modules[n - 1 - i][8] = (bits >>> (14 - i)) & 1;
  for (let i = 0; i < 8; i += 1) mat.modules[8][n - 8 + i] = (bits >>> (7 - i)) & 1;
}

function computePenalty(mat) {
  const n = mat.size;
  let penalty = 0;

  // N1: 5+ consecutive same-color modules in row or column
  for (let r = 0; r < n; r += 1) {
    let runColor = mat.modules[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (mat.modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = mat.modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }
  for (let c = 0; c < n; c += 1) {
    let runColor = mat.modules[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (mat.modules[r][c] === runColor) {
        runLen += 1;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = mat.modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // N2: 2x2 same-color blocks
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = mat.modules[r][c];
      if (v === mat.modules[r][c + 1] && v === mat.modules[r + 1][c] && v === mat.modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // N3: 1:1:3:1:1 finder-like patterns preceded or followed by 4 light modules (+40 each)
  const isFinderLike11 = (getAt, start) => {
    const p1 =
      getAt(start) === 1 &&
      getAt(start + 1) === 0 &&
      getAt(start + 2) === 1 &&
      getAt(start + 3) === 1 &&
      getAt(start + 4) === 1 &&
      getAt(start + 5) === 0 &&
      getAt(start + 6) === 1 &&
      getAt(start + 7) === 0 &&
      getAt(start + 8) === 0 &&
      getAt(start + 9) === 0 &&
      getAt(start + 10) === 0;
    const p2 =
      getAt(start) === 0 &&
      getAt(start + 1) === 0 &&
      getAt(start + 2) === 0 &&
      getAt(start + 3) === 0 &&
      getAt(start + 4) === 1 &&
      getAt(start + 5) === 0 &&
      getAt(start + 6) === 1 &&
      getAt(start + 7) === 1 &&
      getAt(start + 8) === 1 &&
      getAt(start + 9) === 0 &&
      getAt(start + 10) === 1;
    return p1 || p2;
  };
  for (let r = 0; r < n; r += 1) {
    const row = mat.modules[r];
    for (let c = 0; c <= n - 11; c += 1) {
      if (isFinderLike11((i) => row[i], c)) penalty += 40;
    }
  }
  for (let c = 0; c < n; c += 1) {
    for (let r = 0; r <= n - 11; r += 1) {
      if (isFinderLike11((i) => mat.modules[i][c], r)) penalty += 40;
    }
  }

  // N4: dark ratio balance
  let darkCount = 0;
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      darkCount += mat.modules[r][c];
    }
  }
  const pct = (darkCount * 100) / (n * n);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

export function encodeQrMatrix(text) {
  const bytes = utf8Bytes(text);
  const version = chooseVersion(bytes.length);
  const dataCw = buildDataCodewords(bytes, version);
  const finalCw = interleaveBlocks(dataCw, version);
  const size = version * 4 + 17;

  const base = createEmptyMatrix(size);
  drawFunctionPatterns(base, version);
  placeCodewords(base, finalCw);

  let bestMask = 0;
  let bestScore = Infinity;
  let bestModules = null;

  for (let maskId = 0; maskId < 8; maskId += 1) {
    const candidate = {
      size,
      modules: base.modules.map((row) => Uint8Array.from(row)),
      isFunction: base.isFunction,
    };
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!candidate.isFunction[r][c] && maskCondition(maskId, r, c)) {
          candidate.modules[r][c] ^= 1;
        }
      }
    }
    applyFormatBits(candidate, maskId);
    const score = computePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestMask = maskId;
      bestModules = candidate.modules;
    }
  }

  return {
    version,
    size,
    maskId: bestMask,
    modules: bestModules,
  };
}

function escapeAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderQrCodeSvg(
  text,
  { size = 180, quietZone = 4, darkColor = '#0F172A', lightColor = '#FFFFFF', label = 'QRコード', className = '' } = {}
) {
  const qr = encodeQrMatrix(text);
  const total = qr.size + quietZone * 2;
  const px = Math.max(80, Math.min(512, Number(size) || 180));
  const pathParts = [];

  for (let r = 0; r < qr.size; r += 1) {
    const row = qr.modules[r];
    for (let c = 0; c < qr.size; c += 1) {
      if (row[c]) {
        pathParts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }

  const cls = className ? `qr-code-svg ${escapeAttr(className)}` : 'qr-code-svg';
  return `<svg class="${cls}" viewBox="0 0 ${total} ${total}" width="${px}" height="${px}" role="img" aria-label="${escapeAttr(label)}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${escapeAttr(lightColor)}"/><path d="${pathParts.join('')}" fill="${escapeAttr(darkColor)}"/></svg>`;
}
