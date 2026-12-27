/**
 * Isolated Carrom Physics & Aim Calculation Module
 *
 * Computes direct pocket trajectories, ghost-ball impact points, cut angles,
 * and single-cushion bank shots from normalized board coordinates.
 *
 * Future swap-in point: Replace `GeometricAimCalculator` with a full
 * rigid-body engine (friction, coefficient of restitution, spin transfer,
 * double-rail rebounds, or native Kotlin physics module) implementing
 * `AimCalculator` without changing UI or image recognition code.
 */

import {
  BoardGeometry,
  BoardPiece,
  CushionId,
  Point2D,
  ShotDifficulty,
  ShotSuggestion,
  STANDARD_BOARD_GEOMETRY,
} from '../board/types';

export interface AimCalculationOptions {
  /** Include single-cushion bank shots alongside direct pocket shots */
  includeBankShots?: boolean;
  /** Maximum allowable cut angle in degrees for direct shots */
  maxDirectCutAngle?: number;
  /** Maximum allowable cut angle in degrees for bank shots */
  maxBankCutAngle?: number;
  /** Filter targets to specific coin types (defaults to all non-striker pieces) */
  targetFilter?: Array<'queen' | 'white' | 'black'>;
  /** Maximum number of ranked shots to return */
  maxResults?: number;
}

export interface AimCalculator {
  readonly id: string;
  readonly displayName: string;
  calculateShots(
    pieces: BoardPiece[],
    geometry?: BoardGeometry,
    options?: AimCalculationOptions,
  ): ShotSuggestion[];
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function normalize(v: Point2D): Point2D {
  const len = Math.hypot(v.x, v.y);
  if (len < 1e-6) return { x: 0, y: 0 };
  return { x: v.x / len, y: v.y / len };
}

function dot(a: Point2D, b: Point2D): number {
  return a.x * b.x + a.y * b.y;
}

function pointToSegmentDistance(p: Point2D, a: Point2D, b: Point2D): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abLenSq = abx * abx + aby * aby;
  if (abLenSq < 1e-6) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / abLenSq));
  return Math.hypot(p.x - (a.x + t * abx), p.y - (a.y + t * aby));
}

function countSegmentBlockers(
  a: Point2D,
  b: Point2D,
  obstacles: BoardPiece[],
  movingRadius: number,
  ignoreIds: Set<string>,
): number {
  let blockers = 0;
  for (const obs of obstacles) {
    if (ignoreIds.has(obs.id)) continue;
    const minClearance = movingRadius + obs.radius * 0.92;
    const d = pointToSegmentDistance(obs.position, a, b);
    // Also exclude circles sitting directly behind/at start or destination
    if (d < minClearance && dist(obs.position, a) > minClearance * 0.65 && dist(obs.position, b) > minClearance * 0.65) {
      blockers++;
    }
  }
  return blockers;
}

function isValidPoint(pt: Point2D | undefined): pt is Point2D {
  return (
    !!pt &&
    typeof pt.x === 'number' &&
    typeof pt.y === 'number' &&
    Number.isFinite(pt.x) &&
    Number.isFinite(pt.y)
  );
}

function getBounds(geometry: BoardGeometry): { minX: number; maxX: number; minY: number; maxY: number } {
  if (
    geometry.bounds &&
    Number.isFinite(geometry.bounds.minX) &&
    Number.isFinite(geometry.bounds.maxX) &&
    Number.isFinite(geometry.bounds.minY) &&
    Number.isFinite(geometry.bounds.maxY)
  ) {
    return geometry.bounds;
  }
  return {
    minX: geometry.minBound,
    maxX: geometry.maxBound,
    minY: geometry.minBound,
    maxY: geometry.maxBound,
  };
}

function isInsideRails(pt: Point2D, radius: number, geometry: BoardGeometry): boolean {
  const b = getBounds(geometry);
  // Allow slight edge contact tolerance so valid shots near rails/corners aren't discarded
  const pad = Math.max(0.5, radius * 0.25);
  return (
    pt.x >= b.minX + pad &&
    pt.x <= b.maxX - pad &&
    pt.y >= b.minY + pad &&
    pt.y <= b.maxY - pad
  );
}

function classifyDifficulty(cutAngleDeg: number, totalDistance: number, isBank: boolean, clear: boolean): ShotDifficulty {
  if (!clear) return 'Hard';
  const effectiveCut = cutAngleDeg + (isBank ? 16 : 0);
  if (effectiveCut <= 24 && totalDistance <= 78) return 'Easy';
  if (effectiveCut <= 46 && totalDistance <= 118) return 'Medium';
  return 'Hard';
}

function estimatePower(totalDistance: number, cutAngleDeg: number, isBank: boolean): number {
  const distanceFactor = (totalDistance / 135) * 68;
  const cutFactor = (cutAngleDeg / 75) * 14;
  const bankBonus = isBank ? 15 : 0;
  return Math.round(Math.max(22, Math.min(98, distanceFactor + cutFactor + bankBonus + 12)));
}

function computeReflectiveBounce(
  coin: Point2D,
  pocket: Point2D,
  cushion: CushionId,
  coinRadius: number,
  geometry: BoardGeometry,
): Point2D | null {
  const b = getBounds(geometry);
  let wallCoord: number;
  let mirroredPocket: Point2D;

  switch (cushion) {
    case 'left':
      wallCoord = b.minX + coinRadius;
      mirroredPocket = { x: 2 * wallCoord - pocket.x, y: pocket.y };
      break;
    case 'right':
      wallCoord = b.maxX - coinRadius;
      mirroredPocket = { x: 2 * wallCoord - pocket.x, y: pocket.y };
      break;
    case 'top':
      wallCoord = b.minY + coinRadius;
      mirroredPocket = { x: pocket.x, y: 2 * wallCoord - pocket.y };
      break;
    case 'bottom':
      wallCoord = b.maxY - coinRadius;
      mirroredPocket = { x: pocket.x, y: 2 * wallCoord - pocket.y };
      break;
  }

  let bounce: Point2D;
  if (cushion === 'left' || cushion === 'right') {
    const dx = mirroredPocket.x - coin.x;
    if (Math.abs(dx) < 1e-4) return null;
    const t = (wallCoord - coin.x) / dx;
    if (t <= 0.08 || t >= 0.92) return null;
    bounce = { x: wallCoord, y: coin.y + t * (mirroredPocket.y - coin.y) };
    if (bounce.y <= b.minY + 8 || bounce.y >= b.maxY - 8) return null;
  } else {
    const dy = mirroredPocket.y - coin.y;
    if (Math.abs(dy) < 1e-4) return null;
    const t = (wallCoord - coin.y) / dy;
    if (t <= 0.08 || t >= 0.92) return null;
    bounce = { x: coin.x + t * (mirroredPocket.x - coin.x), y: wallCoord };
    if (bounce.x <= b.minX + 8 || bounce.x >= b.maxX - 8) return null;
  }

  return isValidPoint(bounce) ? bounce : null;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export class GeometricAimCalculator implements AimCalculator {
  readonly id = 'geometric-ghost-ball-v1';
  readonly displayName = 'Ghost-Ball & Cushion Reflection Solver';

  calculateShots(
    pieces: BoardPiece[],
    geometry: BoardGeometry = STANDARD_BOARD_GEOMETRY,
    options: AimCalculationOptions = {},
  ): ShotSuggestion[] {
    const validPieces = pieces.filter((p) => isValidPoint(p?.position));
    const striker = validPieces.find((p) => p.type === 'striker');
    if (!striker) return [];

    const validPockets = (geometry.pockets?.length ? geometry.pockets : STANDARD_BOARD_GEOMETRY.pockets)
      .filter((p) => isValidPoint(p?.position));
    if (validPockets.length === 0) return [];

    const {
      includeBankShots = true,
      maxDirectCutAngle = 76,
      maxBankCutAngle = 58,
      targetFilter = ['queen', 'white', 'black'],
      maxResults = 24,
    } = options;

    const targets = validPieces.filter(
      (p) => p.id !== striker.id && p.type !== 'striker' && targetFilter.includes(p.type),
    );

    const results: ShotSuggestion[] = [];
    const cushions: CushionId[] = ['left', 'right', 'top', 'bottom'];

    for (const target of targets) {
      const strikerRadius = Number.isFinite(striker.radius) && striker.radius > 0 ? striker.radius : geometry.strikerRadius;
      const targetRadius = Number.isFinite(target.radius) && target.radius > 0 ? target.radius : geometry.coinRadius;
      const contactDistance = strikerRadius + targetRadius;

      // 1. Direct corner pocket shots
      for (const pocket of validPockets) {
        const coinToPocketVec = {
          x: pocket.position.x - target.position.x,
          y: pocket.position.y - target.position.y,
        };
        if (Math.hypot(coinToPocketVec.x, coinToPocketVec.y) < 1) continue;
        const coinToPocket = normalize(coinToPocketVec);
        const ghostBall: Point2D = {
          x: target.position.x - coinToPocket.x * contactDistance,
          y: target.position.y - coinToPocket.y * contactDistance,
        };

        if (!isInsideRails(ghostBall, strikerRadius, geometry)) continue;

        const strikerToGhostVec = {
          x: ghostBall.x - striker.position.x,
          y: ghostBall.y - striker.position.y,
        };
        const strikerDist = Math.hypot(strikerToGhostVec.x, strikerToGhostVec.y);
        if (strikerDist < contactDistance * 0.95) continue;

        const strikerDir = normalize(strikerToGhostVec);
        const cosine = Math.max(-1, Math.min(1, dot(strikerDir, coinToPocket)));
        const cutAngleDeg = (Math.acos(cosine) * 180) / Math.PI;
        if (!Number.isFinite(cutAngleDeg) || cutAngleDeg > maxDirectCutAngle) continue;

        const ignore = new Set<string>([striker.id, target.id]);
        const blockedLeg1 = countSegmentBlockers(striker.position, ghostBall, validPieces, strikerRadius, ignore);
        const blockedLeg2 = countSegmentBlockers(target.position, pocket.position, validPieces, targetRadius, ignore);
        const blockedByCount = blockedLeg1 + blockedLeg2;
        const clearPath = blockedByCount === 0;

        const coinDist = dist(target.position, pocket.position);
        const totalDistance = strikerDist + coinDist;
        const aimAngleDeg = (Math.atan2(strikerDir.y, strikerDir.x) * 180) / Math.PI;
        const difficulty = classifyDifficulty(cutAngleDeg, totalDistance, false, clearPath);
        const powerEstimate = estimatePower(totalDistance, cutAngleDeg, false);

        const queenBonus = target.type === 'queen' ? -10 : 0;
        const rankScore =
          cutAngleDeg * 1.15 +
          totalDistance * 0.35 +
          blockedByCount * 95 +
          queenBonus;

        results.push({
          id: `direct-${target.id}-${pocket.id}`,
          targetPieceId: target.id,
          targetLabel: target.label,
          targetType: target.type,
          pocketId: pocket.id,
          pocketLabel: pocket.label,
          kind: 'direct',
          strikerStart: { x: round1(striker.position.x), y: round1(striker.position.y) },
          ghostBall: { x: round1(ghostBall.x), y: round1(ghostBall.y) },
          targetPosition: { x: round1(target.position.x), y: round1(target.position.y) },
          pocketPosition: { ...pocket.position },
          cutAngleDeg: round1(cutAngleDeg),
          aimAngleDeg: round1(aimAngleDeg),
          powerEstimate,
          totalDistance: round1(totalDistance),
          difficulty,
          clearPath,
          blockedByCount,
          rankScore,
        });
      }

      // 2. Single-cushion bank shots
      if (!includeBankShots) continue;

      for (const pocket of validPockets) {
        for (const cushion of cushions) {
          const bouncePoint = computeReflectiveBounce(
            target.position,
            pocket.position,
            cushion,
            targetRadius,
            geometry,
          );
          if (!bouncePoint) continue;

          // Skip cushion behind the same pocket corner (too shallow to be practical)
          if (dist(bouncePoint, pocket.position) < 16 || dist(bouncePoint, target.position) < 10) continue;

          const coinToBounce = normalize({
            x: bouncePoint.x - target.position.x,
            y: bouncePoint.y - target.position.y,
          });
          const ghostBall: Point2D = {
            x: target.position.x - coinToBounce.x * contactDistance,
            y: target.position.y - coinToBounce.y * contactDistance,
          };

          if (!isInsideRails(ghostBall, strikerRadius, geometry)) continue;

          const strikerToGhostVec = {
            x: ghostBall.x - striker.position.x,
            y: ghostBall.y - striker.position.y,
          };
          const strikerDist = Math.hypot(strikerToGhostVec.x, strikerToGhostVec.y);
          if (strikerDist < contactDistance * 1.2) continue;

          const strikerDir = normalize(strikerToGhostVec);
          const cosine = Math.max(-1, Math.min(1, dot(strikerDir, coinToBounce)));
          const cutAngleDeg = (Math.acos(cosine) * 180) / Math.PI;
          if (cutAngleDeg > maxBankCutAngle) continue;

          const ignore = new Set<string>([striker.id, target.id]);
          const blocked1 = countSegmentBlockers(striker.position, ghostBall, validPieces, strikerRadius, ignore);
          const blocked2 = countSegmentBlockers(target.position, bouncePoint, validPieces, targetRadius, ignore);
          const blocked3 = countSegmentBlockers(bouncePoint, pocket.position, validPieces, targetRadius, ignore);
          const blockedByCount = blocked1 + blocked2 + blocked3;
          const clearPath = blockedByCount === 0;
          if (!clearPath) continue;

          const totalDistance =
            strikerDist + dist(target.position, bouncePoint) + dist(bouncePoint, pocket.position);
          if (totalDistance > 175) continue;

          const aimAngleDeg = (Math.atan2(strikerDir.y, strikerDir.x) * 180) / Math.PI;
          const difficulty = classifyDifficulty(cutAngleDeg, totalDistance, true, clearPath);
          const powerEstimate = estimatePower(totalDistance, cutAngleDeg, true);
          const rankScore = cutAngleDeg * 1.25 + totalDistance * 0.4 + 34;

          results.push({
            id: `bank-${target.id}-${pocket.id}-${cushion}`,
            targetPieceId: target.id,
            targetLabel: target.label,
            targetType: target.type,
            pocketId: pocket.id,
            pocketLabel: pocket.label,
            kind: 'bank',
            cushion,
            strikerStart: { x: round1(striker.position.x), y: round1(striker.position.y) },
            ghostBall: { x: round1(ghostBall.x), y: round1(ghostBall.y) },
            targetPosition: { x: round1(target.position.x), y: round1(target.position.y) },
            bouncePoint: { x: round1(bouncePoint.x), y: round1(bouncePoint.y) },
            pocketPosition: { ...pocket.position },
            cutAngleDeg: round1(cutAngleDeg),
            aimAngleDeg: round1(aimAngleDeg),
            powerEstimate,
            totalDistance: round1(totalDistance),
            difficulty,
            clearPath,
            blockedByCount,
            rankScore,
          });
        }
      }
    }

    return results.sort((a, b) => a.rankScore - b.rankScore).slice(0, maxResults);
  }
}

/** Default calculator instance used by the UI; swap here to plug in a full physics engine later. */
export const aimCalculator: AimCalculator = new GeometricAimCalculator();
