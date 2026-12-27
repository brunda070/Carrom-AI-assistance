export type PieceType = 'striker' | 'queen' | 'white' | 'black';

export type PocketId = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export type CushionId = 'top' | 'bottom' | 'left' | 'right';

export type ShotKind = 'direct' | 'bank';

export type ShotDifficulty = 'Easy' | 'Medium' | 'Hard';

export type AppScreen = 'home' | 'positions' | 'shots' | 'modules';

export interface Point2D {
  /** Normalized board coordinate from 0 to 100 (left to right) */
  x: number;
  /** Normalized board coordinate from 0 to 100 (top to bottom) */
  y: number;
}

export interface BoardPiece {
  id: string;
  label: string;
  type: PieceType;
  position: Point2D;
  /** Normalized disc radius in board units (0–100) */
  radius: number;
  /** Whether the piece came from image detection or manual placement/correction */
  source: 'detected' | 'manual';
  /** Optional detector confidence (0–1) */
  confidence?: number;
  /** True when the user manually verified or adjusted a detected object */
  verified?: boolean;
  /** Optional diagnostic reason explaining classification */
  classificationNote?: string;
}

export interface PocketSpec {
  id: PocketId;
  label: string;
  shortLabel: string;
  position: Point2D;
  radius: number;
}

export interface DetectedPocket extends PocketSpec {
  confidence: number;
  source: 'detected' | 'manual' | 'default';
}

export interface BoardBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface BoardGeometry {
  /** Inner playable wall boundary left/top (normalized 0–100) */
  minBound: number;
  /** Inner playable wall boundary right/bottom (normalized 0–100) */
  maxBound: number;
  /** Optional precise 4-sided detected playing field bounds */
  bounds?: BoardBounds;
  pockets: PocketSpec[];
  defaultStrikerY: number;
  coinRadius: number;
  strikerRadius: number;
}

export interface ShotSuggestion {
  id: string;
  targetPieceId: string;
  targetLabel: string;
  targetType: PieceType;
  pocketId: PocketId;
  pocketLabel: string;
  kind: ShotKind;
  cushion?: CushionId;
  strikerStart: Point2D;
  ghostBall: Point2D;
  targetPosition: Point2D;
  bouncePoint?: Point2D;
  pocketPosition: Point2D;
  /** Angle in degrees between striker approach vector and coin-to-pocket line */
  cutAngleDeg: number;
  /** Compass aim heading in degrees (0 = right, 90 = down, -90 = up) */
  aimAngleDeg: number;
  /** Estimated strike force on a 1–100 scale based on path length & deflection */
  powerEstimate: number;
  /** Total travel distance across striker + target paths in board units */
  totalDistance: number;
  difficulty: ShotDifficulty;
  clearPath: boolean;
  blockedByCount: number;
  /** Ranking score used internally to order best shots first */
  rankScore: number;
}

export interface DetectionResult {
  /** All detected pieces including striker (kept for backwards compatibility) */
  pieces: BoardPiece[];
  /** Detected striker separated explicitly from coins */
  striker: BoardPiece | null;
  /** Detected coin objects only (white, black, queen) */
  coins: BoardPiece[];
  /** All four corner pockets identified from the image */
  pockets: DetectedPocket[];
  /** Detected playing surface inner bounds */
  boardBounds: BoardBounds;
  /** Detected surface palette class */
  surfaceType: 'dark-felt' | 'light-wood';
  /** Number of decorative lines, rings, or smudges rejected during filtering */
  rejectedMarkingsCount: number;
  analyzedAt: string;
  imageWidth: number;
  imageHeight: number;
  methodName: string;
  boardBackgroundHex: string;
  notes: string[];
}

export interface BoardImageState {
  src: string;
  name: string;
  width: number;
  height: number;
  isSample: boolean;
  originalWidth?: number;
  originalHeight?: number;
  fileSizeBytes?: number;
  mimeType?: string;
}

export const STANDARD_BOARD_GEOMETRY: BoardGeometry = {
  minBound: 7.4,
  maxBound: 92.6,
  bounds: { minX: 7.4, maxX: 92.6, minY: 7.4, maxY: 92.6 },
  defaultStrikerY: 80.5,
  coinRadius: 2.55,
  strikerRadius: 3.45,
  pockets: [
    { id: 'top-left', label: 'Top Left Pocket', shortLabel: 'TL', position: { x: 11.4, y: 11.4 }, radius: 4.3 },
    { id: 'top-right', label: 'Top Right Pocket', shortLabel: 'TR', position: { x: 88.6, y: 11.4 }, radius: 4.3 },
    { id: 'bottom-left', label: 'Bottom Left Pocket', shortLabel: 'BL', position: { x: 11.4, y: 88.6 }, radius: 4.3 },
    { id: 'bottom-right', label: 'Bottom Right Pocket', shortLabel: 'BR', position: { x: 88.6, y: 88.6 }, radius: 4.3 },
  ],
};

export function createBoardGeometryFromDetections(
  pockets: DetectedPocket[],
  bounds?: BoardBounds,
): BoardGeometry {
  const effectivePockets = pockets.length === 4 ? pockets : STANDARD_BOARD_GEOMETRY.pockets;
  const effectiveBounds = bounds ?? STANDARD_BOARD_GEOMETRY.bounds!;
  return {
    ...STANDARD_BOARD_GEOMETRY,
    minBound: Math.round(((effectiveBounds.minX + effectiveBounds.minY) / 2) * 10) / 10,
    maxBound: Math.round(((effectiveBounds.maxX + effectiveBounds.maxY) / 2) * 10) / 10,
    bounds: effectiveBounds,
    pockets: effectivePockets.map((p) => ({
      id: p.id,
      label: p.label,
      shortLabel: p.shortLabel,
      position: { ...p.position },
      radius: p.radius,
    })),
  };
}

export function createPieceLabel(type: PieceType, index: number): string {
  switch (type) {
    case 'striker':
      return 'Striker';
    case 'queen':
      return 'Queen';
    case 'white':
      return `White ${index}`;
    case 'black':
      return `Black ${index}`;
  }
}

export function relabelPieces(pieces: BoardPiece[]): BoardPiece[] {
  let whiteIdx = 0;
  let blackIdx = 0;
  let strikerSeen = false;
  let queenSeen = false;
  return pieces.map((piece) => {
    if (piece.type === 'striker') {
      const label = strikerSeen ? `Striker ${2}` : 'Striker';
      strikerSeen = true;
      return { ...piece, label };
    }
    if (piece.type === 'queen') {
      const label = queenSeen ? 'Queen 2' : 'Queen';
      queenSeen = true;
      return { ...piece, label };
    }
    if (piece.type === 'white') {
      whiteIdx += 1;
      return { ...piece, label: `White ${whiteIdx}` };
    }
    blackIdx += 1;
    return { ...piece, label: `Black ${blackIdx}` };
  });
}
