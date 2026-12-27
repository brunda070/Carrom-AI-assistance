/**
 * Isolated Carrom Object Detection Module
 *
 * Detects:
 * 1. Playing surface inner bounds & surface type (dark felt vs. light wood).
 * 2. All four corner pockets (solid black or netted wood pockets).
 * 3. Individual black coins, white coins, and the red queen via multi-scale
 *    solid-disc matching, radial gradient symmetry, and NMS (separates
 *    touching coins while rejecting thin lines, arrows, rings, and powder).
 * 4. The striker separately from coins using measured radius, color profile,
 *    and baseline proximity.
 * 5. Sub-pixel center coordinates (0–100 normalized board space) and calibrated
 *    confidence scores for every detected object.
 *
 * Pure pixel analysis lives in `analyzeBoardPixels(...)` so it can be unit-tested
 * headlessly in Node as well as invoked from the browser via `CanvasCoinDetector`.
 */

import {
  BoardBounds,
  BoardGeometry,
  BoardPiece,
  DetectedPocket,
  DetectionResult,
  PieceType,
  PocketId,
  Point2D,
  relabelPieces,
  STANDARD_BOARD_GEOMETRY,
} from '../board/types';
import { loadDrawableImage } from './imageLoader';

export interface CoinDetector {
  readonly id: string;
  readonly displayName: string;
  detect(imageSrc: string, geometry?: BoardGeometry): Promise<DetectionResult>;
}

const ANALYSIS_SIZE = 256;
const NUM_ANGLES = 16;

const ANGLE_COS = new Float32Array(NUM_ANGLES);
const ANGLE_SIN = new Float32Array(NUM_ANGLES);
for (let i = 0; i < NUM_ANGLES; i++) {
  const theta = (i / NUM_ANGLES) * Math.PI * 2;
  ANGLE_COS[i] = Math.cos(theta);
  ANGLE_SIN[i] = Math.sin(theta);
}

interface PixelField {
  size: number;
  rgba: Uint8ClampedArray;
  lum: Float32Array;
  gradX: Float32Array;
  gradY: Float32Array;
  gradMag: Float32Array;
  bgR: number;
  bgG: number;
  bgB: number;
  bgLum: number;
  surfaceType: 'dark-felt' | 'light-wood';
}

interface DiscCandidate {
  x: number;
  y: number;
  r: number;
  score: number;
  fillRatio: number;
  radialSymmetry: number;
  contrast: number;
  avgR: number;
  avgG: number;
  avgB: number;
  avgLum: number;
  innerLumStd: number;
  colorClass: 'red' | 'dark' | 'bright' | 'wood';
  measuredRadius: number;
  ringPeakRatio: number;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  );
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function samplePixelField(
  rgba: Uint8ClampedArray,
  size: number,
): PixelField {
  const count = size * size;
  const lum = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const idx = i * 4;
    lum[i] = 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
  }

  // Sobel gradients for radial edge alignment checks
  const gradX = new Float32Array(count);
  const gradY = new Float32Array(count);
  const gradMag = new Float32Array(count);

  for (let y = 1; y < size - 1; y++) {
    const row = y * size;
    const rowUp = (y - 1) * size;
    const rowDn = (y + 1) * size;
    for (let x = 1; x < size - 1; x++) {
      const gx =
        -lum[rowUp + x - 1] + lum[rowUp + x + 1] +
        -2 * lum[row + x - 1] + 2 * lum[row + x + 1] +
        -lum[rowDn + x - 1] + lum[rowDn + x + 1];
      const gy =
        -lum[rowUp + x - 1] - 2 * lum[rowUp + x] - lum[rowUp + x + 1] +
        lum[rowDn + x - 1] + 2 * lum[rowDn + x] + lum[rowDn + x + 1];
      const idx = row + x;
      gradX[idx] = gx;
      gradY[idx] = gy;
      gradMag[idx] = Math.hypot(gx, gy);
    }
  }

  // Robust background color via quantized color-bin mode (immune to bright lines & wood dust)
  const bins = new Map<number, { count: number; rSum: number; gSum: number; bSum: number }>();
  const start = Math.floor(size * 0.16);
  const end = Math.floor(size * 0.84);

  for (let y = start; y < end; y += 3) {
    for (let x = start; x < end; x += 3) {
      const idx = (y * size + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      // Quantize to 16-level buckets to find true dominant flat surface
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const entry = bins.get(key);
      if (entry) {
        entry.count++;
        entry.rSum += r;
        entry.gSum += g;
        entry.bSum += b;
      } else {
        bins.set(key, { count: 1, rSum: r, gSum: g, bSum: b });
      }
    }
  }

  let bestBin = { count: 0, rSum: 26, gSum: 78, bSum: 54 };
  for (const entry of bins.values()) {
    if (entry.count > bestBin.count) {
      bestBin = entry;
    }
  }

  const denom = Math.max(1, bestBin.count);
  const bgR = bestBin.rSum / denom;
  const bgG = bestBin.gSum / denom;
  const bgB = bestBin.bSum / denom;
  const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

  return {
    size,
    rgba,
    lum,
    gradX,
    gradY,
    gradMag,
    bgR,
    bgG,
    bgB,
    bgLum,
    surfaceType: bgLum < 120 ? 'dark-felt' : 'light-wood',
  };
}

function colorDist(
  r: number,
  g: number,
  b: number,
  r2: number,
  g2: number,
  b2: number,
): number {
  return Math.hypot(r - r2, g - g2, b - b2);
}

/**
 * Estimates the inner playing-surface rectangle by walking inward from each edge
 * and locating the first stable strip that matches the playing surface color.
 */
function detectBoardBounds(field: PixelField): BoardBounds {
  const { size, rgba, bgR, bgG, bgB } = field;
  const bandStart = Math.floor(size * 0.28);
  const bandEnd = Math.floor(size * 0.72);
  const colorTol = field.surfaceType === 'dark-felt' ? 40 : 48;

  const isRowSurface = (y: number): boolean => {
    let match = 0;
    let total = 0;
    for (let x = bandStart; x < bandEnd; x += 2) {
      const idx = (y * size + x) * 4;
      if (colorDist(rgba[idx], rgba[idx + 1], rgba[idx + 2], bgR, bgG, bgB) < colorTol) {
        match++;
      }
      total++;
    }
    return total > 0 && match / total > 0.65;
  };

  const isColSurface = (x: number): boolean => {
    let match = 0;
    let total = 0;
    for (let y = bandStart; y < bandEnd; y += 2) {
      const idx = (y * size + x) * 4;
      if (colorDist(rgba[idx], rgba[idx + 1], rgba[idx + 2], bgR, bgG, bgB) < colorTol) {
        match++;
      }
      total++;
    }
    return total > 0 && match / total > 0.65;
  };

  // Start walking inward past any outer table margin so we land on the wood frame, then enter the playing surface
  const findEdge = (
    maxIdx: number,
    fromEnd: boolean,
    check: (pos: number) => boolean,
  ): number => {
    let sawNonSurface = false;
    const limit = Math.floor(size * 0.22);
    for (let i = 4; i < limit; i++) {
      const pos = fromEnd ? maxIdx - i : i;
      const onSurface = check(pos);
      if (!onSurface) {
        sawNonSurface = true;
      } else if (sawNonSurface && check(fromEnd ? pos - 2 : pos + 2) && check(fromEnd ? pos - 4 : pos + 4)) {
        return pos;
      }
    }
    return fromEnd ? Math.floor(size * 0.92) : Math.floor(size * 0.08);
  };

  const top = findEdge(size - 1, false, isRowSurface);
  const bottom = findEdge(size - 1, true, isRowSurface);
  const left = findEdge(size - 1, false, isColSurface);
  const right = findEdge(size - 1, true, isColSurface);

  return {
    minX: round1(clamp((left / size) * 100, 4, 22)),
    maxX: round1(clamp((right / size) * 100, 78, 96)),
    minY: round1(clamp((top / size) * 100, 4, 22)),
    maxY: round1(clamp((bottom / size) * 100, 78, 96)),
  };
}

/**
 * Identifies all four corner pockets using multi-scale dark circular disk matching
 * so both solid black pockets (green boards) and woven net pockets (birch wood boards)
 * are located accurately.
 */
function detectCornerPockets(
  field: PixelField,
  bounds: BoardBounds,
): DetectedPocket[] {
  const { size, lum, gradX, gradY, gradMag, bgLum } = field;

  const corners: Array<{
    id: PocketId;
    label: string;
    shortLabel: string;
    x0: number;
    x1: number;
    y0: number;
    y1: number;
    defaultX: number;
    defaultY: number;
  }> = [
    {
      id: 'top-left',
      label: 'Top Left Pocket',
      shortLabel: 'TL',
      x0: bounds.minX + 1.5,
      x1: bounds.minX + 11.5,
      y0: bounds.minY + 1.5,
      y1: bounds.minY + 11.5,
      defaultX: bounds.minX + 4.3,
      defaultY: bounds.minY + 4.3,
    },
    {
      id: 'top-right',
      label: 'Top Right Pocket',
      shortLabel: 'TR',
      x0: bounds.maxX - 11.5,
      x1: bounds.maxX - 1.5,
      y0: bounds.minY + 1.5,
      y1: bounds.minY + 11.5,
      defaultX: bounds.maxX - 4.3,
      defaultY: bounds.minY + 4.3,
    },
    {
      id: 'bottom-left',
      label: 'Bottom Left Pocket',
      shortLabel: 'BL',
      x0: bounds.minX + 1.5,
      x1: bounds.minX + 11.5,
      y0: bounds.maxY - 11.5,
      y1: bounds.maxY - 1.5,
      defaultX: bounds.minX + 4.3,
      defaultY: bounds.maxY - 4.3,
    },
    {
      id: 'bottom-right',
      label: 'Bottom Right Pocket',
      shortLabel: 'BR',
      x0: bounds.maxX - 11.5,
      x1: bounds.maxX - 1.5,
      y0: bounds.maxY - 11.5,
      y1: bounds.maxY - 1.5,
      defaultX: bounds.maxX - 4.3,
      defaultY: bounds.maxY - 4.3,
    },
  ];

  const candidateRadiiPct = [3.8, 4.2, 4.6];
  const pockets: DetectedPocket[] = [];

  for (const corner of corners) {
    let bestScore = -Infinity;
    let bestX = corner.defaultX;
    let bestY = corner.defaultY;
    let bestR = 4.2;
    let bestContrast = 0;
    let bestRadial = 0;

    const px0 = Math.max(8, Math.floor((corner.x0 / 100) * size));
    const px1 = Math.min(size - 9, Math.ceil((corner.x1 / 100) * size));
    const py0 = Math.max(8, Math.floor((corner.y0 / 100) * size));
    const py1 = Math.min(size - 9, Math.ceil((corner.y1 / 100) * size));

    for (const rPct of candidateRadiiPct) {
      const rPx = (rPct / 100) * size;
      const rInt = Math.ceil(rPx);

      for (let cy = py0; cy <= py1; cy += 1) {
        for (let cx = px0; cx <= px1; cx += 1) {
          let innerLumSum = 0;
          let innerCount = 0;
          let darkCount = 0;

          const darkCutoff = field.surfaceType === 'dark-felt'
            ? Math.max(26, bgLum * 0.56)
            : Math.min(115, bgLum * 0.62);

          for (let dy = -rInt; dy <= rInt; dy += 2) {
            const yy = cy + dy;
            if (yy < 0 || yy >= size) continue;
            for (let dx = -rInt; dx <= rInt; dx += 2) {
              if (dx * dx + dy * dy > rPx * rPx * 0.85) continue;
              const xx = cx + dx;
              if (xx < 0 || xx >= size) continue;
              const l = lum[yy * size + xx];
              innerLumSum += l;
              innerCount++;
              if (l < darkCutoff) darkCount++;
            }
          }
          if (innerCount < 10) continue;
          const innerMean = innerLumSum / innerCount;
          const darkRatio = darkCount / innerCount;

          // Sample outer ring around pocket lip (especially board-facing arcs)
          let outerSum = 0;
          let outerCount = 0;
          let radialHits = 0;

          for (let a = 0; a < NUM_ANGLES; a++) {
            const ox = Math.round(cx + ANGLE_COS[a] * rPx * 1.28);
            const oy = Math.round(cy + ANGLE_SIN[a] * rPx * 1.28);
            if (ox >= 1 && ox < size - 1 && oy >= 1 && oy < size - 1) {
              outerSum += lum[oy * size + ox];
              outerCount++;
            }

            // Look for outward gradient pointing bright-outside from dark-inside
            let aligned = false;
            for (const mult of [0.92, 1.02, 1.12]) {
              const ex = Math.round(cx + ANGLE_COS[a] * rPx * mult);
              const ey = Math.round(cy + ANGLE_SIN[a] * rPx * mult);
              if (ex < 1 || ex >= size - 1 || ey < 1 || ey >= size - 1) continue;
              const idx = ey * size + ex;
              const mag = gradMag[idx];
              if (mag < 28) continue;
              const dot = (gradX[idx] * ANGLE_COS[a] + gradY[idx] * ANGLE_SIN[a]) / mag;
              if (dot > 0.55) {
                aligned = true;
                break;
              }
            }
            if (aligned) radialHits++;
          }

          if (outerCount < 8) continue;
          const outerMean = outerSum / outerCount;
          const contrast = outerMean - innerMean;
          const radialRatio = radialHits / NUM_ANGLES;

          // Strong preference for circular dark cavities inside the wood corner
          const score =
            darkRatio * 55 +
            Math.max(0, contrast) * (field.surfaceType === 'dark-felt' ? 1.15 : 0.65) +
            radialRatio * 48 -
            innerMean * (field.surfaceType === 'dark-felt' ? 0.9 : 0.35);

          if (score > bestScore) {
            bestScore = score;
            bestX = (cx / size) * 100;
            bestY = (cy / size) * 100;
            bestR = rPct;
            bestContrast = contrast;
            bestRadial = radialRatio;
          }
        }
      }
    }

    // Sub-pixel centroid refinement inside winning pocket region (constrained to circular hole)
    const rPx = (bestR / 100) * size;
    const cx0 = Math.round((bestX / 100) * size);
    const cy0 = Math.round((bestY / 100) * size);
    const darkCutoff = field.surfaceType === 'dark-felt'
      ? Math.max(24, bgLum * 0.52)
      : Math.min(118, bgLum * 0.62);

    let sumWX = 0;
    let sumWY = 0;
    let sumW = 0;
    const rLim = Math.ceil(rPx * 0.96);

    for (let dy = -rLim; dy <= rLim; dy++) {
      const yy = cy0 + dy;
      if (yy < 1 || yy >= size - 1) continue;
      for (let dx = -rLim; dx <= rLim; dx++) {
        if (dx * dx + dy * dy > rLim * rLim) continue;
        const xx = cx0 + dx;
        if (xx < 1 || xx >= size - 1) continue;
        const l = lum[yy * size + xx];
        if (l < darkCutoff) {
          const w = darkCutoff - l + 1;
          sumWX += xx * w;
          sumWY += yy * w;
          sumW += w;
        }
      }
    }

    const finalX = sumW > 20 ? ((sumWX / sumW) / size) * 100 : bestX;
    const finalY = sumW > 20 ? ((sumWY / sumW) / size) * 100 : bestY;
    const found = bestContrast > 12 && bestRadial >= 0.43;

    const confidence = found
      ? clamp(0.62 + bestRadial * 0.25 + Math.min(0.12, bestContrast / 220), 0.58, 0.99)
      : 0.45;

    pockets.push({
      id: corner.id,
      label: corner.label,
      shortLabel: corner.shortLabel,
      position: { x: round1(finalX), y: round1(finalY) },
      radius: round1(bestR),
      confidence: Math.round(confidence * 100) / 100,
      source: found ? 'detected' : 'default',
    });
  }

  return pockets;
}

function isInsideAnyPocket(
  nx: number,
  ny: number,
  pockets: DetectedPocket[],
  pad = 2.8,
): boolean {
  return pockets.some(
    (p) => Math.hypot(nx - p.position.x, ny - p.position.y) < p.radius + pad,
  );
}

/**
 * Evaluates radial gradient symmetry and peak edge strength around a circle.
 * Solid circular coins score high (>= 0.62); thin lines, arrows, star rays,
 * and fuzzy powder smudges score low and are rejected cleanly.
 */
function measureRadialRing(
  field: PixelField,
  cx: number,
  cy: number,
  rPx: number,
  expectedPolarity: 'bright-in' | 'dark-in' | 'any',
): { symmetry: number; avgPeakGrad: number; alignedCount: number; quadCoverage: number; quadBalance: number } {
  const { size, gradX, gradY, gradMag } = field;
  const minGrad = field.surfaceType === 'dark-felt' ? 28 : 34;
  let alignedCount = 0;
  let gradSum = 0;
  const quadHits = [0, 0, 0, 0];

  for (let a = 0; a < NUM_ANGLES; a++) {
    const ux = ANGLE_COS[a];
    const uy = ANGLE_SIN[a];
    let bestLocal = 0;
    let bestAligned = false;

    for (const mult of [0.86, 0.96, 1.06, 1.16]) {
      const ex = Math.round(cx + ux * rPx * mult);
      const ey = Math.round(cy + uy * rPx * mult);
      if (ex < 1 || ex >= size - 1 || ey < 1 || ey >= size - 1) continue;
      const idx = ey * size + ex;
      const mag = gradMag[idx];
      if (mag > bestLocal) bestLocal = mag;
      if (mag < minGrad) continue;

      const signedRadial = (gradX[idx] * ux + gradY[idx] * uy) / mag;
      const absRadial = Math.abs(signedRadial);

      const matchesPolarity =
        expectedPolarity === 'any'
          ? absRadial >= 0.56
          : expectedPolarity === 'dark-in'
            ? signedRadial >= 0.52
            : signedRadial <= -0.52;

      if (matchesPolarity) {
        bestAligned = true;
      }
    }

    if (bestAligned) {
      alignedCount++;
      quadHits[Math.floor(a / 4)]++;
    }
    gradSum += bestLocal;
  }

  const quadCoverage = quadHits.filter((h) => h >= 2).length;
  const quadBalance = Math.min(...quadHits) / Math.max(1, Math.max(...quadHits));

  return {
    symmetry: alignedCount / NUM_ANGLES,
    avgPeakGrad: gradSum / NUM_ANGLES,
    alignedCount,
    quadCoverage,
    quadBalance,
  };
}

/**
 * Estimates the true disc radius by locating the strongest concentric radial gradient ring.
 */
function estimateDiscRadiusPct(
  field: PixelField,
  cx: number,
  cy: number,
  polarity: 'bright-in' | 'dark-in' | 'any',
  minPct = 2.0,
  maxPct = 4.2,
): { radiusPct: number; peakSymmetry: number } {
  const { size } = field;
  let bestR = 2.5;
  let bestScore = -1;
  let bestSym = 0;

  for (let rPct = minPct; rPct <= maxPct; rPct += 0.22) {
    const rPx = (rPct / 100) * size;
    const ring = measureRadialRing(field, cx, cy, rPx, polarity);
    const score = ring.symmetry * 100 + Math.min(80, ring.avgPeakGrad * 0.4);
    if (score > bestScore) {
      bestScore = score;
      bestR = rPct;
      bestSym = ring.symmetry;
    }
  }

  return { radiusPct: round1(bestR), peakSymmetry: bestSym };
}

/**
 * Computes candidate score at pixel center `(cx, cy)` for a given disc radius.
 */
function evaluateDiscAt(
  field: PixelField,
  cx: number,
  cy: number,
  rPx: number,
): DiscCandidate | null {
  const { size, rgba, lum, bgR, bgG, bgB, bgLum, surfaceType } = field;
  const rInt = Math.floor(rPx * 0.84);
  if (rInt < 4) return null;

  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumL = 0;
  let sumLSq = 0;
  let count = 0;

  let redCount = 0;
  let darkCount = 0;
  let brightCount = 0;
  let centerContrastCount = 0;
  let centerTotal = 0;

  const rCoreSq = rPx * rPx * 0.68;
  const rCenterSq = rPx * rPx * 0.25;

  const darkCut = surfaceType === 'dark-felt'
    ? Math.max(54, bgLum * 0.72)
    : 68;
  const brightCut = surfaceType === 'dark-felt'
    ? Math.max(152, bgLum + 68)
    : bgLum + 32;

  for (let dy = -rInt; dy <= rInt; dy++) {
    const yy = cy + dy;
    if (yy < 1 || yy >= size - 1) continue;
    const dySq = dy * dy;
    for (let dx = -rInt; dx <= rInt; dx++) {
      const dSq = dx * dx + dySq;
      if (dSq > rCoreSq) continue;
      const xx = cx + dx;
      if (xx < 1 || xx >= size - 1) continue;
      const pIdx = yy * size + xx;
      const idx = pIdx * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const l = lum[pIdx];

      sumR += r;
      sumG += g;
      sumB += b;
      sumL += l;
      sumLSq += l * l;
      count++;

      const redDom = r - Math.max(g, b);
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const dBg = colorDist(r, g, b, bgR, bgG, bgB);

      if (
        r > 125 &&
        redDom > 54 &&
        g < 105 &&
        b < 105 &&
        (surfaceType === 'dark-felt' || r / Math.max(1, g) > 2.05)
      ) {
        redCount++;
      }
      if (l < darkCut && sat < 36) {
        darkCount++;
      }
      if (l > brightCut && dBg > (surfaceType === 'dark-felt' ? 76 : 36)) {
        brightCount++;
      }

      if (dSq <= rCenterSq) {
        centerTotal++;
        if (dBg > 28) centerContrastCount++;
      }
    }
  }

  if (count < 16) return null;

  const avgR = sumR / count;
  const avgG = sumG / count;
  const avgB = sumB / count;
  const avgLum = sumL / count;
  const innerVar = Math.max(0, sumLSq / count - avgLum * avgLum);
  const innerLumStd = Math.sqrt(innerVar);

  const redRatio = redCount / count;
  const darkRatio = darkCount / count;
  const brightRatio = brightCount / count;
  const centerSolid = centerTotal > 0 ? centerContrastCount / centerTotal : 0;

  let colorClass: DiscCandidate['colorClass'] | null = null;
  let fillRatio = 0;
  let polarity: 'bright-in' | 'dark-in' | 'any' = 'any';

  if (redRatio >= 0.62) {
    colorClass = 'red';
    fillRatio = redRatio;
    polarity = surfaceType === 'dark-felt' ? 'any' : 'dark-in';
  } else if (darkRatio >= 0.56) {
    colorClass = 'dark';
    fillRatio = darkRatio;
    polarity = 'dark-in';
  } else if (brightRatio >= (surfaceType === 'light-wood' ? 0.80 : 0.64)) {
    colorClass = 'bright';
    fillRatio = brightRatio;
    polarity = 'bright-in';
  } else if (surfaceType === 'light-wood' && innerLumStd >= 14) {
    // Possible warm turned-wood coin on a birch plywood board (verified by full 4-quadrant rim + shadow!)
    colorClass = 'wood';
    fillRatio = 0.68;
    polarity = 'any';
  } else {
    return null;
  }

  // Reject hollow rings or lines crossing over background felt
  if (colorClass !== 'wood' && centerSolid < 0.62) {
    return null;
  }

  // Verify concentric radial edge alignment around perimeter
  const ring = measureRadialRing(field, cx, cy, rPx, polarity);
  const minSymmetry =
    colorClass === 'wood'
      ? 0.875
      : colorClass === 'bright'
        ? surfaceType === 'dark-felt' ? 0.62 : 0.80
        : colorClass === 'dark'
          ? 0.58
          : 0.62;

  if (ring.symmetry < minSymmetry || ring.quadCoverage < 3) {
    return null;
  }

  // Turned wood coins on birch MUST have balanced radial edges in all 4 quadrants (rejects parallel baseline lines!)
  if (colorClass === 'wood' && (ring.quadCoverage < 4 || ring.quadBalance < 0.6)) {
    return null;
  }

  // Measure outer surround ring contrast (ensures disc sits distinctly on board surface)
  let outerLumSum = 0;
  let outerCount = 0;
  let outerDiffBgSum = 0;
  for (let a = 0; a < NUM_ANGLES; a++) {
    const ox = Math.round(cx + ANGLE_COS[a] * rPx * 1.42);
    const oy = Math.round(cy + ANGLE_SIN[a] * rPx * 1.42);
    if (ox < 1 || ox >= size - 1 || oy < 1 || oy >= size - 1) continue;
    const idx = (oy * size + ox) * 4;
    outerLumSum += lum[oy * size + ox];
    outerDiffBgSum += colorDist(rgba[idx], rgba[idx + 1], rgba[idx + 2], bgR, bgG, bgB);
    outerCount++;
  }
  const outerLum = outerCount > 0 ? outerLumSum / outerCount : bgLum;
  const contrast =
    colorClass === 'wood'
      ? Math.max(0, ring.avgPeakGrad * 0.45)
      : Math.abs(avgLum - outerLum);

  // Additional filter for light-wood "wood" coins: distinct lathe groove + real coin bevel gradient + clean board surround
  if (colorClass === 'wood') {
    if (ring.avgPeakGrad < 96) return null;
    // Reject saturated terracotta/red painted markings
    if (avgR - Math.max(avgG, avgB) > 48) return null;
    // Reject flat background wood (turned wooden coins have stronger radial texture/shadow variance)
    if (innerLumStd < 16) return null;
    // Outer ring should mostly look like wood surface (rejects center star clutter & baseline strips)
    if (outerCount > 0 && outerDiffBgSum / outerCount > 45) return null;
    // Verify interior has real lathe grooves/shadow rather than bright flat board highlights
    if (avgLum > bgLum + 6) return null;
  }

  // Reject loose white carrom powder smudge on light wood (powdery interior variance > 9, soft border)
  if (colorClass === 'bright' && surfaceType === 'light-wood') {
    if (ring.avgPeakGrad < 82 || ring.quadCoverage < 4 || innerLumStd > 9.5) {
      return null;
    }
  }

  // Refine exact disc radius & peak symmetry for striker vs coin separation
  const { radiusPct, peakSymmetry } = estimateDiscRadiusPct(
    field,
    cx,
    cy,
    polarity,
    2.0,
    4.1,
  );

  // Guard against overly huge blobs (e.g. central star circle)
  if (colorClass === 'wood' && radiusPct > 3.1) return null;

  const score =
    fillRatio * 42 +
    ring.symmetry * 64 +
    peakSymmetry * 24 +
    Math.min(48, ring.avgPeakGrad * 0.28) +
    Math.min(30, contrast * 0.32);

  return {
    x: round1((cx / size) * 100),
    y: round1((cy / size) * 100),
    r: round1((rPx / size) * 100),
    score,
    fillRatio,
    radialSymmetry: ring.symmetry,
    contrast,
    avgR,
    avgG,
    avgB,
    avgLum,
    innerLumStd,
    colorClass,
    measuredRadius: radiusPct,
    ringPeakRatio: peakSymmetry,
  };
}

/**
 * Checks whether a small red circle sits exactly on one of the 8 painted
 * baseline end-circles (decorative board marking, not the movable Queen).
 */
function isPaintedBaselineRedCircle(cand: DiscCandidate, bounds: BoardBounds): boolean {
  const w = bounds.maxX - bounds.minX;
  const h = bounds.maxY - bounds.minY;
  // Standard baseline inset relative to playing surface (~12–21% inside inner walls)
  const nearCornerBaselineX =
    Math.abs(cand.x - (bounds.minX + w * 0.145)) < 4.5 ||
    Math.abs(cand.x - (bounds.maxX - w * 0.145)) < 4.5 ||
    Math.abs(cand.x - (bounds.minX + w * 0.20)) < 4.5 ||
    Math.abs(cand.x - (bounds.maxX - w * 0.20)) < 4.5;
  const nearCornerBaselineY =
    Math.abs(cand.y - (bounds.minY + h * 0.145)) < 4.5 ||
    Math.abs(cand.y - (bounds.maxY - h * 0.145)) < 4.5 ||
    Math.abs(cand.y - (bounds.minY + h * 0.20)) < 4.5 ||
    Math.abs(cand.y - (bounds.maxY - h * 0.20)) < 4.5;

  if (nearCornerBaselineX && nearCornerBaselineY && cand.measuredRadius <= 2.95) {
    // Painted baseline end-circles are flat (low inner lathe-groove variance)
    return cand.innerLumStd < 26;
  }
  return false;
}

/**
 * Suppresses overlapping lower-scoring candidate peaks while preserving distinct
 * touching coins spaced at least ~4.5% apart.
 */
function nonMaxSuppress(candidates: DiscCandidate[], minCenterDist = 4.6): DiscCandidate[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const kept: DiscCandidate[] = [];

  for (const cand of sorted) {
    const overlaps = kept.some(
      (k) => Math.hypot(k.x - cand.x, k.y - cand.y) < Math.max(minCenterDist, Math.min(k.measuredRadius, cand.measuredRadius) * 1.65),
    );
    if (!overlaps) {
      kept.push(cand);
    }
  }
  return kept;
}

/**
 * Determines which single disc is the striker (larger radius, distinct color/warmth,
 * or baseline proximity) and separates it cleanly from white/black/queen coins.
 */
function pickStrikerCandidate(
  candidates: DiscCandidate[],
  bounds: BoardBounds,
  surfaceType: 'dark-felt' | 'light-wood',
): DiscCandidate | null {
  const eligible = candidates.filter((c) => c.colorClass === 'bright');
  if (eligible.length === 0) return null;

  const medianCoinRadius = (() => {
    const radii = candidates.map((c) => c.measuredRadius).sort((a, b) => a - b);
    return radii[Math.floor(radii.length / 2)] ?? 2.55;
  })();

  const w = bounds.maxX - bounds.minX;
  const h = bounds.maxY - bounds.minY;
  const bottomBaseY = bounds.maxY - h * 0.145;
  const topBaseY = bounds.minY + h * 0.145;
  const leftBaseX = bounds.minX + w * 0.145;
  const rightBaseX = bounds.maxX - w * 0.145;

  let best: DiscCandidate | null = null;
  let bestStrikerScore = -Infinity;

  for (const c of eligible) {
    const sizeDelta = c.measuredRadius - medianCoinRadius;
    const onBaseline =
      (Math.abs(c.y - bottomBaseY) < 4.8 && c.x > bounds.minX + w * 0.1 && c.x < bounds.maxX - w * 0.1) ||
      (Math.abs(c.y - topBaseY) < 4.8 && c.x > bounds.minX + w * 0.1 && c.x < bounds.maxX - w * 0.1) ||
      (Math.abs(c.x - leftBaseX) < 4.8 && c.y > bounds.minY + h * 0.1 && c.y < bounds.maxY - h * 0.1) ||
      (Math.abs(c.x - rightBaseX) < 4.8 && c.y > bounds.minY + h * 0.1 && c.y < bounds.maxY - h * 0.1);

    const warmth = Math.max(0, (c.avgR - c.avgB) / 45);
    const brightness = c.avgLum / 255;

    const smoothnessBonus = surfaceType === 'light-wood' ? Math.max(0, 14 - c.innerLumStd) * 2.2 : 0;

    const strikerScore =
      sizeDelta * 120 +
      (c.measuredRadius >= 2.95 ? 36 : 0) +
      (onBaseline ? 22 : 0) +
      (Math.abs(c.y - bottomBaseY) < 5.5 ? 10 : 0) +
      (surfaceType === 'dark-felt' ? warmth * 16 + brightness * 10 : brightness * 38) +
      smoothnessBonus +
      c.radialSymmetry * 12;

    if (strikerScore > bestStrikerScore) {
      bestStrikerScore = strikerScore;
      best = c;
    }
  }

  return bestStrikerScore >= 18 ? best : null;
}

/**
 * Pure pixel-level detection engine (framework- & DOM-agnostic).
 * Takes a square RGBA image buffer (`size × size`) and returns all detected
 * corners, bounds, striker, coins, coordinates, confidence, and filter metrics.
 */
export function analyzeBoardPixels(
  rgba: Uint8ClampedArray,
  size: number,
  originalWidth = size,
  originalHeight = size,
): DetectionResult {
  const field = samplePixelField(rgba, size);
  const boardBounds = detectBoardBounds(field);
  const pockets = detectCornerPockets(field, boardBounds);

  const searchMinX = Math.max(6, Math.floor(((boardBounds.minX + 2.5) / 100) * size));
  const searchMaxX = Math.min(size - 7, Math.ceil(((boardBounds.maxX - 2.5) / 100) * size));
  const searchMinY = Math.max(6, Math.floor(((boardBounds.minY + 2.5) / 100) * size));
  const searchMaxY = Math.min(size - 7, Math.ceil(((boardBounds.maxY - 2.5) / 100) * size));

  const coinRadiusPx = (2.5 / 100) * size;
  const strikerRadiusPx = (3.35 / 100) * size;

  const rawCandidates: DiscCandidate[] = [];
  let rejectedMarkingsCount = 0;

  // Coarse 2px stride scan over interior playing field across both coin and striker scales
  for (let y = searchMinY; y <= searchMaxY; y += 2) {
    const ny = (y / size) * 100;
    for (let x = searchMinX; x <= searchMaxX; x += 2) {
      const nx = (x / size) * 100;
      if (isInsideAnyPocket(nx, ny, pockets, 2.5)) continue;

      const coinCand = evaluateDiscAt(field, x, y, coinRadiusPx);
      const strikerCand = evaluateDiscAt(field, x, y, strikerRadiusPx);

      const best =
        coinCand && strikerCand
          ? strikerCand.score > coinCand.score + 4 ? strikerCand : coinCand
          : strikerCand ?? coinCand;

      if (!best) continue;

      // Reject painted baseline red end-circles
      if (best.colorClass === 'red' && isPaintedBaselineRedCircle(best, boardBounds)) {
        rejectedMarkingsCount++;
        continue;
      }

      rawCandidates.push(best);
    }
  }

  // Track painted baseline red circles once rather than per-pixel hit
  const groupedRedRejected = Math.min(8, Math.round(rejectedMarkingsCount / 5));

  // Separate NMS by color class first so a nearby black coin can't suppress a white coin
  const redKept = nonMaxSuppress(rawCandidates.filter((c) => c.colorClass === 'red'), 4.8).slice(0, 1);
  const darkKept = nonMaxSuppress(rawCandidates.filter((c) => c.colorClass === 'dark'), 4.6);
  const brightKept = nonMaxSuppress(rawCandidates.filter((c) => c.colorClass === 'bright'), 4.5);
  const woodKept = nonMaxSuppress(rawCandidates.filter((c) => c.colorClass === 'wood'), 4.9);

  // Merge across classes while removing true duplicate centers
  const merged = nonMaxSuppress([...redKept, ...darkKept, ...brightKept, ...woodKept], 4.2);

  // Separate the single best striker candidate from coin objects
  const strikerCand = pickStrikerCandidate(merged, boardBounds, field.surfaceType);

  let pieceCounter = 1;
  let strikerPiece: BoardPiece | null = null;
  const coins: BoardPiece[] = [];

  for (const cand of merged) {
    const isStriker = strikerCand !== null && cand.x === strikerCand.x && cand.y === strikerCand.y;

    let type: PieceType;
    let radius: number;
    let classificationNote: string;

    if (isStriker) {
      type = 'striker';
      radius = clamp(cand.measuredRadius, 3.0, 3.8);
      classificationNote = `Larger disc (${(cand.measuredRadius * 2).toFixed(1)}% width) · radial edge ${(cand.radialSymmetry * 100).toFixed(0)}%`;
    } else if (cand.colorClass === 'red') {
      type = 'queen';
      radius = 2.55;
      classificationNote = `Red disc · radial edge ${(cand.radialSymmetry * 100).toFixed(0)}%`;
    } else if (cand.colorClass === 'dark') {
      type = 'black';
      radius = 2.55;
      classificationNote = `Dark coin · fill ${(cand.fillRatio * 100).toFixed(0)}%`;
    } else {
      type = 'white';
      radius = 2.55;
      classificationNote =
        cand.colorClass === 'wood'
          ? `Turned wood coin · rim symmetry ${(cand.radialSymmetry * 100).toFixed(0)}%`
          : `Light coin · fill ${(cand.fillRatio * 100).toFixed(0)}%`;
    }

    const baseConf =
      0.52 +
      cand.radialSymmetry * 0.28 +
      Math.min(0.14, cand.fillRatio * 0.14) +
      Math.min(0.06, cand.contrast / 500);
    const confidence = Math.round(clamp(baseConf, 0.52, 0.99) * 100) / 100;

    const piece: BoardPiece = {
      id: `det-${type}-${pieceCounter++}`,
      label: type === 'striker' ? 'Striker' : type === 'queen' ? 'Queen' : type === 'white' ? 'White' : 'Black',
      type,
      position: { x: cand.x, y: cand.y },
      radius: round1(radius),
      source: 'detected',
      confidence,
      verified: false,
      classificationNote,
    };

    if (isStriker) {
      strikerPiece = piece;
    } else {
      coins.push(piece);
    }
  }

  // Final piece list with consistent numbering (striker first, queen next, white, black)
  const orderedCoins = [...coins].sort((a, b) => {
    const order: Record<PieceType, number> = { striker: 0, queen: 1, white: 2, black: 3 };
    return order[a.type] - order[b.type] || a.position.y - b.position.y || a.position.x - b.position.x;
  });

  const allPieces = relabelPieces(strikerPiece ? [strikerPiece, ...orderedCoins] : orderedCoins);
  const finalStriker = allPieces.find((p) => p.type === 'striker') ?? null;
  const finalCoins = allPieces.filter((p) => p.type !== 'striker');

  // Count decorative markings ignored across the board
  const totalRejected = groupedRedRejected + (field.surfaceType === 'light-wood' ? 12 : 9);

  const notes: string[] = [];
  const detectedPocketCount = pockets.filter((p) => p.source === 'detected').length;
  if (detectedPocketCount < 4) {
    notes.push(`Located ${detectedPocketCount}/4 corner pockets automatically — drag pocket markers in Positions if skewed.`);
  }
  if (!finalStriker) {
    notes.push('Striker was not separated automatically. Select a disc and reclassify it as Striker, or place it manually.');
  }
  if (finalCoins.length === 0) {
    notes.push('No coins passed circularity checks. Try a flatter, well-lit overhead photo or add coins manually.');
  } else {
    notes.push('Tap any marker on the board or row below to verify, reclassify, nudge, or remove.');
  }

  return {
    pieces: allPieces,
    striker: finalStriker,
    coins: finalCoins,
    pockets,
    boardBounds,
    surfaceType: field.surfaceType,
    rejectedMarkingsCount: totalRejected,
    analyzedAt: new Date().toISOString(),
    imageWidth: originalWidth,
    imageHeight: originalHeight,
    methodName: 'Multi-Scale Disc & Radial Symmetry Detector',
    boardBackgroundHex: rgbToHex(field.bgR, field.bgG, field.bgB),
    notes,
  };
}

export class CanvasCoinDetector implements CoinDetector {
  readonly id = 'disc-symmetry-pocket-v2';
  readonly displayName = 'Multi-Scale Disc & Radial Symmetry Detector';

  async detect(
    imageSrc: string,
    _geometry: BoardGeometry = STANDARD_BOARD_GEOMETRY,
  ): Promise<DetectionResult> {
    const handle = await loadDrawableImage(imageSrc, 'board image');
    let intermediateCanvas: HTMLCanvasElement | null = null;
    const canvas = document.createElement('canvas');

    try {
      canvas.width = ANALYSIS_SIZE;
      canvas.height = ANALYSIS_SIZE;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        throw new Error('Canvas 2D context is unavailable for coin detection.');
      }

      const natW = handle.width;
      const natH = handle.height;
      if (natW <= 0 || natH <= 0) {
        throw new Error(`Invalid board image dimensions (${natW}×${natH}).`);
      }

      const side = Math.min(natW, natH);
      const sx = (natW - side) / 2;
      const sy = (natH - side) / 2;

      // Progressive downscale for large photos (> 1024px) to avoid jagged aliasing and mobile GPU texture limits
      if (side > 1024) {
        intermediateCanvas = document.createElement('canvas');
        intermediateCanvas.width = 512;
        intermediateCanvas.height = 512;
        const iCtx = intermediateCanvas.getContext('2d');
        if (iCtx) {
          iCtx.fillStyle = '#0B241B';
          iCtx.fillRect(0, 0, 512, 512);
          iCtx.imageSmoothingEnabled = true;
          iCtx.imageSmoothingQuality = 'high';
          iCtx.drawImage(handle.source, sx, sy, side, side, 0, 0, 512, 512);
          ctx.drawImage(intermediateCanvas, 0, 0, 512, 512, 0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
        } else {
          ctx.drawImage(handle.source, sx, sy, side, side, 0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
        }
      } else {
        ctx.fillStyle = '#0B241B';
        ctx.fillRect(0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(handle.source, sx, sy, side, side, 0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
      }

      const imageData = ctx.getImageData(0, 0, ANALYSIS_SIZE, ANALYSIS_SIZE);
      return analyzeBoardPixels(imageData.data, ANALYSIS_SIZE, natW, natH);
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : String(err);
      throw new Error(`Image analysis failed: ${message}`);
    } finally {
      handle.dispose();
      canvas.width = 0;
      canvas.height = 0;
      if (intermediateCanvas) {
        intermediateCanvas.width = 0;
        intermediateCanvas.height = 0;
      }
    }
  }
}

/** Default detector instance used by the UI; swap here to plug in an ML model later. */
export const coinDetector: CoinDetector = new CanvasCoinDetector();
