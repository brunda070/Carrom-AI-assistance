import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BoardGeometry,
  BoardImageState,
  BoardPiece,
  DetectedPocket,
  PieceType,
  PocketId,
  Point2D,
  ShotSuggestion,
  STANDARD_BOARD_GEOMETRY,
} from '../modules/board/types';
import { Loader2, Upload } from 'lucide-react';
import { isLikelyImageFile } from '../modules/recognition/imageLoader';

interface BoardCanvasProps {
  boardImage: BoardImageState | null;
  pieces: BoardPiece[];
  pockets?: DetectedPocket[];
  shots: ShotSuggestion[];
  selectedShotId: string | null;
  selectedPieceId: string | null;
  showGuides: boolean;
  showAllVectors: boolean;
  placementTool: PieceType | null;
  geometry?: BoardGeometry;
  onMovePiece?: (pieceId: string, position: Point2D) => void;
  onMovePocket?: (pocketId: PocketId, position: Point2D) => void;
  onSelectPiece?: (pieceId: string) => void;
  onSelectShot?: (shotId: string) => void;
  onAddPieceAt?: (position: Point2D, type: PieceType) => void;
  onUploadFile?: (file: File) => void;
  onTriggerUpload?: () => void;
  onImageError?: (message: string) => void;
  isLoading?: boolean;
  loadingLabel?: string;
  interactive?: boolean;
  compact?: boolean;
}

function getPieceStyle(type: PieceType): {
  fill: string;
  stroke: string;
  text: string;
  short: string;
} {
  switch (type) {
    case 'striker':
      return { fill: 'rgba(217, 155, 60, 0.24)', stroke: '#D99B3C', text: '#F5F2E8', short: 'S' };
    case 'queen':
      return { fill: 'rgba(224, 72, 72, 0.24)', stroke: '#E04848', text: '#FFE4E4', short: 'Q' };
    case 'white':
      return { fill: 'rgba(245, 242, 232, 0.2)', stroke: '#F5F2E8', text: '#FFFFFF', short: 'W' };
    case 'black':
      return { fill: 'rgba(155, 181, 168, 0.22)', stroke: '#7DE2B8', text: '#E8FFF5', short: 'B' };
  }
}

export const BoardCanvas: React.FC<BoardCanvasProps> = ({
  boardImage,
  pieces,
  pockets,
  shots,
  selectedShotId,
  selectedPieceId,
  showGuides,
  showAllVectors,
  placementTool,
  geometry = STANDARD_BOARD_GEOMETRY,
  onMovePiece,
  onMovePocket,
  onSelectPiece,
  onSelectShot,
  onAddPieceAt,
  onUploadFile,
  onTriggerUpload,
  onImageError,
  isLoading = false,
  loadingLabel = 'Processing image...',
  interactive = true,
  compact = false,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [draggingPocketId, setDraggingPocketId] = useState<PocketId | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [boardImage?.src]);

  const clientToBoard = useCallback((clientX: number, clientY: number, allowCorner = false): Point2D | null => {
    const el = containerRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const x = ((clientX - rect.left) / rect.width) * 100;
    const y = ((clientY - rect.top) / rect.height) * 100;
    const minX = allowCorner ? 4 : (geometry.bounds?.minX ?? geometry.minBound) + 1.5;
    const maxX = allowCorner ? 96 : (geometry.bounds?.maxX ?? geometry.maxBound) - 1.5;
    const minY = allowCorner ? 4 : (geometry.bounds?.minY ?? geometry.minBound) + 1.5;
    const maxY = allowCorner ? 96 : (geometry.bounds?.maxY ?? geometry.maxBound) - 1.5;
    return {
      x: Math.round(Math.max(minX, Math.min(maxX, x)) * 10) / 10,
      y: Math.round(Math.max(minY, Math.min(maxY, y)) * 10) / 10,
    };
  }, [geometry.bounds, geometry.maxBound, geometry.minBound]);

  const handleBoardPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!interactive || !placementTool || !onAddPieceAt) return;
    if (placementTool !== 'striker' && (e.target as Element).getAttribute('data-piece-handle') === 'true') return;
    const pt = clientToBoard(e.clientX, e.clientY);
    if (pt) {
      e.preventDefault();
      onAddPieceAt(pt, placementTool);
    }
  };

  const handlePiecePointerDown = (e: React.PointerEvent<SVGGElement>, pieceId: string) => {
    if (!interactive) return;
    // While placing a striker, let taps anywhere on the board set the striker center
    if (placementTool === 'striker') return;
    e.stopPropagation();
    onSelectPiece?.(pieceId);
    if (onMovePiece) {
      setDraggingId(pieceId);
      setDraggingPocketId(null);
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
  };

  const handlePocketPointerDown = (e: React.PointerEvent<SVGGElement>, pocketId: PocketId) => {
    if (!interactive || !onMovePocket) return;
    e.stopPropagation();
    setDraggingPocketId(pocketId);
    setDraggingId(null);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draggingId && onMovePiece) {
      const pt = clientToBoard(e.clientX, e.clientY);
      if (pt) onMovePiece(draggingId, pt);
    } else if (draggingPocketId && onMovePocket) {
      const pt = clientToBoard(e.clientX, e.clientY, true);
      if (pt) onMovePocket(draggingPocketId, pt);
    }
  };

  const handlePointerUp = () => {
    if (draggingId) setDraggingId(null);
    if (draggingPocketId) setDraggingPocketId(null);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    if (!onUploadFile) return;
    const file = e.dataTransfer.files?.[0];
    if (file && isLikelyImageFile(file)) {
      onUploadFile(file);
    }
  };

  const activeShot = shots.find((s) => s.id === selectedShotId) ?? shots[0] ?? null;
  const secondaryShots = showAllVectors
    ? shots.filter((s) => s.id !== activeShot?.id && s.clearPath).slice(0, 4)
    : [];

  return (
    <div
      ref={containerRef}
      onDragOver={(e) => {
        if (!onUploadFile) return;
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
      className={`relative w-full aspect-square overflow-hidden rounded-xl border transition-colors ${
        isDragOver ? 'border-[#D99B3C] ring-2 ring-[#D99B3C]/40' : 'border-[#1F4A3A]'
      } bg-[#0B241B] select-none`}
    >
      {/* Background: Either uploaded/sample carrom photo or built-in regulation SVG board */}
      {boardImage && !imgFailed ? (
        <img
          src={boardImage.src}
          alt={boardImage.name || 'Carrom board preview'}
          decoding="async"
          onError={() => {
            setImgFailed(true);
            onImageError?.(`Preview failed to render "${boardImage.name || 'board image'}". Try re-uploading as JPG, PNG, or WebP.`);
          }}
          className="absolute inset-0 w-full h-full object-cover [image-orientation:from-image] pointer-events-none"
        />
      ) : (
        <svg
          viewBox="0 0 100 100"
          className="absolute inset-0 w-full h-full pointer-events-none"
          aria-hidden="true"
        >
          {/* Walnut wooden outer frame */}
          <rect x="0" y="0" width="100" height="100" fill="#462F20" />
          <rect x="1.2" y="1.2" width="97.6" height="97.6" fill="none" stroke="#6B4A34" strokeWidth="0.6" />
          <rect x="6.5" y="6.5" width="87" height="87" fill="#2A1B12" />
          {/* Dark green matte tournament playing surface */}
          <rect x="7.4" y="7.4" width="85.2" height="85.2" fill="#0F3A2B" />
          <rect x="7.4" y="7.4" width="85.2" height="85.2" fill="none" stroke="#1F5943" strokeWidth="0.4" />

          {/* Four corner pockets */}
          {geometry.pockets.map((pocket) => (
            <g key={pocket.id}>
              <circle cx={pocket.position.x} cy={pocket.position.y} r={pocket.radius + 0.5} fill="#06120D" />
              <circle cx={pocket.position.x} cy={pocket.position.y} r={pocket.radius} fill="#030A07" />
            </g>
          ))}

          {/* Four regulation baselines */}
          {[
            { x: 24.4, y: 17.6, w: 51.2, h: 4, ends: [24.4, 75.6], ey: 19.6 },
            { x: 24.4, y: 78.4, w: 51.2, h: 4, ends: [24.4, 75.6], ey: 80.4 },
          ].map((bar, i) => (
            <g key={`hb-${i}`}>
              <rect
                x={bar.x}
                y={bar.y}
                width={bar.w}
                height={bar.h}
                rx="2"
                fill="none"
                stroke="#E8E1CF"
                strokeWidth="0.55"
                strokeOpacity="0.65"
              />
              {bar.ends.map((ex, j) => (
                <circle
                  key={`he-${j}`}
                  cx={ex}
                  cy={bar.ey}
                  r="1.75"
                  fill="#B44632"
                  stroke="#E8E1CF"
                  strokeWidth="0.4"
                />
              ))}
            </g>
          ))}
          {[
            { x: 17.6, y: 24.4, w: 4, h: 51.2, ends: [24.4, 75.6], ex: 19.6 },
            { x: 78.4, y: 24.4, w: 4, h: 51.2, ends: [24.4, 75.6], ex: 80.4 },
          ].map((bar, i) => (
            <g key={`vb-${i}`}>
              <rect
                x={bar.x}
                y={bar.y}
                width={bar.w}
                height={bar.h}
                rx="2"
                fill="none"
                stroke="#E8E1CF"
                strokeWidth="0.55"
                strokeOpacity="0.65"
              />
              {bar.ends.map((ey, j) => (
                <circle
                  key={`ve-${j}`}
                  cx={bar.ex}
                  cy={ey}
                  r="1.75"
                  fill="#B44632"
                  stroke="#E8E1CF"
                  strokeWidth="0.4"
                />
              ))}
            </g>
          ))}

          {/* Diagonal corner aim arrows */}
          <g stroke="#E8E1CF" strokeWidth="0.45" strokeOpacity="0.55" strokeLinecap="round">
            <line x1="36" y1="36" x2="17" y2="17" />
            <line x1="64" y1="36" x2="83" y2="17" />
            <line x1="36" y1="64" x2="17" y2="83" />
            <line x1="64" y1="64" x2="83" y2="83" />
            {/* Small arrowheads */}
            <polyline points="19.5,17 17,17 17,19.5" fill="none" />
            <polyline points="80.5,17 83,17 83,19.5" fill="none" />
            <polyline points="19.5,83 17,83 17,80.5" fill="none" />
            <polyline points="80.5,83 83,83 83,80.5" fill="none" />
          </g>

          {/* Center circle & 8-point geometric star */}
          <circle cx="50" cy="50" r="11" fill="none" stroke="#E8E1CF" strokeWidth="0.6" strokeOpacity="0.65" />
          <circle cx="50" cy="50" r="9.6" fill="none" stroke="#E8E1CF" strokeWidth="0.25" strokeOpacity="0.4" />
          <polygon
            points="50,39.4 52,48 60.6,50 52,52 50,60.6 48,52 39.4,50 48,48"
            fill="none"
            stroke="#E8E1CF"
            strokeWidth="0.4"
            strokeOpacity="0.55"
          />
          <circle cx="50" cy="50" r="2.2" fill="#B44632" stroke="#E8E1CF" strokeWidth="0.35" />

          {/* Subtle board empty-state callout centered inside star only when no photo and no coins */}
          {!pieces.length && !compact && (
            <g>
              <rect x="26" y="42.5" width="48" height="15" rx="2.5" fill="rgba(6, 21, 16, 0.88)" stroke="#2A614A" strokeWidth="0.4" />
              <text
                x="50"
                y="49"
                textAnchor="middle"
                fill="#F5F2E8"
                fontSize="3.4"
                fontWeight="600"
              >
                No board photo uploaded
              </text>
              <text
                x="50"
                y="53.8"
                textAnchor="middle"
                fill="#9BB5A8"
                fontSize="2.4"
              >
                Upload or drop an image to begin
              </text>
            </g>
          )}
        </svg>
      )}

      {/* Interactive SVG Annotation & Shot Prediction Layer */}
      <svg
        viewBox="0 0 100 100"
        onPointerDown={handleBoardPointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        className={`absolute inset-0 w-full h-full touch-none ${
          placementTool ? 'cursor-crosshair' : draggingId ? 'cursor-grabbing' : 'cursor-default'
        }`}
        role="img"
        aria-label="Interactive carrom board with detected piece markers and predicted shot trajectories"
      >
        <defs>
          <marker
            id="arrow-amber"
            viewBox="0 0 10 10"
            refX="7.5"
            refY="5"
            markerWidth="4.2"
            markerHeight="4.2"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="#D99B3C" />
          </marker>
          <marker
            id="arrow-ivory"
            viewBox="0 0 10 10"
            refX="7.5"
            refY="5"
            markerWidth="4.2"
            markerHeight="4.2"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="#7DE2B8" />
          </marker>
        </defs>

        {/* Optional calibration grid and interactive detected corner pockets */}
        {showGuides && (
          <g>
            <rect
              pointerEvents="none"
              x={geometry.bounds?.minX ?? geometry.minBound}
              y={geometry.bounds?.minY ?? geometry.minBound}
              width={(geometry.bounds?.maxX ?? geometry.maxBound) - (geometry.bounds?.minX ?? geometry.minBound)}
              height={(geometry.bounds?.maxY ?? geometry.maxBound) - (geometry.bounds?.minY ?? geometry.minBound)}
              fill="none"
              stroke="#7DE2B8"
              strokeWidth="0.3"
              strokeDasharray="1.4 1.4"
              opacity="0.6"
            />
            {(pockets ?? geometry.pockets.map((p) => ({ ...p, confidence: 1, source: 'default' as const }))).map((pocket) => (
              <g
                key={`guide-${pocket.id}`}
                data-piece-handle="true"
                onPointerDown={(e) => handlePocketPointerDown(e, pocket.id)}
                className={onMovePocket && interactive ? 'cursor-grab active:cursor-grabbing' : ''}
              >
                <circle
                  cx={pocket.position.x}
                  cy={pocket.position.y}
                  r={pocket.radius}
                  fill="rgba(217, 155, 60, 0.08)"
                  stroke={pocket.source === 'detected' ? '#7DE2B8' : '#D99B3C'}
                  strokeWidth="0.45"
                  strokeDasharray={pocket.source === 'manual' ? undefined : '1.2 1.0'}
                />
                <circle
                  cx={pocket.position.x}
                  cy={pocket.position.y}
                  r="0.55"
                  fill={pocket.source === 'detected' ? '#7DE2B8' : '#D99B3C'}
                  pointerEvents="none"
                />
                <text
                  x={pocket.position.x}
                  y={pocket.position.y + (pocket.position.y < 50 ? pocket.radius + 2.8 : -pocket.radius - 1.2)}
                  textAnchor="middle"
                  fill="#F5F2E8"
                  fontSize="2.1"
                  fontWeight="600"
                  pointerEvents="none"
                >
                  {pocket.shortLabel}{pocket.source === 'detected' ? ` ${Math.round(pocket.confidence * 100)}%` : pocket.source === 'manual' ? ' ·' : ''}
                </text>
              </g>
            ))}
          </g>
        )}

        {/* Secondary predicted candidate shots */}
        {secondaryShots.map((shot) => (
          <g
            key={shot.id}
            opacity="0.38"
            className={onSelectShot ? 'cursor-pointer hover:opacity-75 transition-opacity' : ''}
            onClick={(e) => {
              e.stopPropagation();
              onSelectShot?.(shot.id);
            }}
          >
            <line
              x1={shot.strikerStart.x}
              y1={shot.strikerStart.y}
              x2={shot.ghostBall.x}
              y2={shot.ghostBall.y}
              stroke="#D99B3C"
              strokeWidth="0.45"
              strokeDasharray="1.5 1.3"
            />
            {shot.bouncePoint ? (
              <>
                <line
                  x1={shot.targetPosition.x}
                  y1={shot.targetPosition.y}
                  x2={shot.bouncePoint.x}
                  y2={shot.bouncePoint.y}
                  stroke="#7DE2B8"
                  strokeWidth="0.45"
                  strokeDasharray="1.5 1.3"
                />
                <line
                  x1={shot.bouncePoint.x}
                  y1={shot.bouncePoint.y}
                  x2={shot.pocketPosition.x}
                  y2={shot.pocketPosition.y}
                  stroke="#7DE2B8"
                  strokeWidth="0.45"
                  strokeDasharray="1.5 1.3"
                />
              </>
            ) : (
              <line
                x1={shot.targetPosition.x}
                y1={shot.targetPosition.y}
                x2={shot.pocketPosition.x}
                y2={shot.pocketPosition.y}
                stroke="#7DE2B8"
                strokeWidth="0.45"
                strokeDasharray="1.5 1.3"
              />
            )}
          </g>
        ))}

        {/* Primary active predicted shot trajectory */}
        {activeShot && (
          <g pointerEvents="none">
            {/* Highlight target pocket ring */}
            <circle
              cx={activeShot.pocketPosition.x}
              cy={activeShot.pocketPosition.y}
              r={5.1}
              fill="rgba(125, 226, 184, 0.14)"
              stroke="#7DE2B8"
              strokeWidth="0.6"
            />

            {/* Striker -> Ghost ball path */}
            <line
              x1={activeShot.strikerStart.x}
              y1={activeShot.strikerStart.y}
              x2={activeShot.ghostBall.x}
              y2={activeShot.ghostBall.y}
              stroke="#061510"
              strokeWidth="1.35"
              strokeOpacity="0.65"
            />
            <line
              x1={activeShot.strikerStart.x}
              y1={activeShot.strikerStart.y}
              x2={activeShot.ghostBall.x}
              y2={activeShot.ghostBall.y}
              stroke="#D99B3C"
              strokeWidth="0.72"
              strokeDasharray="2 1.1"
              markerEnd="url(#arrow-amber)"
            />

            {/* Ghost-ball impact point ring */}
            <circle
              cx={activeShot.ghostBall.x}
              cy={activeShot.ghostBall.y}
              r={geometry.strikerRadius}
              fill="rgba(217, 155, 60, 0.12)"
              stroke="#D99B3C"
              strokeWidth="0.5"
              strokeDasharray="1.1 0.9"
            />

            {/* Target coin -> (Bounce) -> Pocket path */}
            {activeShot.bouncePoint ? (
              <>
                <line
                  x1={activeShot.targetPosition.x}
                  y1={activeShot.targetPosition.y}
                  x2={activeShot.bouncePoint.x}
                  y2={activeShot.bouncePoint.y}
                  stroke="#061510"
                  strokeWidth="1.3"
                  strokeOpacity="0.65"
                />
                <line
                  x1={activeShot.targetPosition.x}
                  y1={activeShot.targetPosition.y}
                  x2={activeShot.bouncePoint.x}
                  y2={activeShot.bouncePoint.y}
                  stroke="#7DE2B8"
                  strokeWidth="0.72"
                />
                <polygon
                  points={`${activeShot.bouncePoint.x},${activeShot.bouncePoint.y - 1.5} ${activeShot.bouncePoint.x + 1.5},${activeShot.bouncePoint.y} ${activeShot.bouncePoint.x},${activeShot.bouncePoint.y + 1.5} ${activeShot.bouncePoint.x - 1.5},${activeShot.bouncePoint.y}`}
                  fill="#D99B3C"
                  stroke="#061510"
                  strokeWidth="0.35"
                />
                <line
                  x1={activeShot.bouncePoint.x}
                  y1={activeShot.bouncePoint.y}
                  x2={activeShot.pocketPosition.x}
                  y2={activeShot.pocketPosition.y}
                  stroke="#061510"
                  strokeWidth="1.3"
                  strokeOpacity="0.65"
                />
                <line
                  x1={activeShot.bouncePoint.x}
                  y1={activeShot.bouncePoint.y}
                  x2={activeShot.pocketPosition.x}
                  y2={activeShot.pocketPosition.y}
                  stroke="#7DE2B8"
                  strokeWidth="0.72"
                  markerEnd="url(#arrow-ivory)"
                />
              </>
            ) : (
              <>
                <line
                  x1={activeShot.targetPosition.x}
                  y1={activeShot.targetPosition.y}
                  x2={activeShot.pocketPosition.x}
                  y2={activeShot.pocketPosition.y}
                  stroke="#061510"
                  strokeWidth="1.3"
                  strokeOpacity="0.65"
                />
                <line
                  x1={activeShot.targetPosition.x}
                  y1={activeShot.targetPosition.y}
                  x2={activeShot.pocketPosition.x}
                  y2={activeShot.pocketPosition.y}
                  stroke={activeShot.clearPath ? '#7DE2B8' : '#E0885A'}
                  strokeWidth="0.72"
                  strokeDasharray={activeShot.clearPath ? undefined : '1.4 1.2'}
                  markerEnd="url(#arrow-ivory)"
                />
              </>
            )}

            {/* Compact cut-angle tag positioned cleanly near ghost ball */}
            {!compact && (
              <g
                transform={`translate(${Math.max(18, Math.min(82, activeShot.ghostBall.x + (activeShot.ghostBall.x > 65 ? -10 : 7)))}, ${Math.max(13, Math.min(87, activeShot.ghostBall.y + (activeShot.ghostBall.y < 24 ? 7 : -5)))})`}
              >
                <rect
                  x="-7.5"
                  y="-2.6"
                  width="15"
                  height="4.8"
                  rx="1"
                  fill="rgba(6, 21, 16, 0.9)"
                  stroke="#D99B3C"
                  strokeWidth="0.32"
                />
                <text
                  x="0"
                  y="0.75"
                  textAnchor="middle"
                  fill="#F5F2E8"
                  fontSize="2.2"
                  fontWeight="600"
                >
                  {activeShot.cutAngleDeg.toFixed(0)}° cut
                </text>
              </g>
            )}
          </g>
        )}

        {/* Detected & Manual Piece Markers */}
        {pieces.map((piece) => {
          const style = getPieceStyle(piece.type);
          const isStriker = piece.type === 'striker';
          const isSelectedPiece = selectedPieceId === piece.id;
          const isShotTarget = activeShot?.targetPieceId === piece.id;
          const isSelected = isSelectedPiece || isShotTarget;
          const isDragging = draggingId === piece.id;
          return (
            <g
              key={piece.id}
              data-piece-handle="true"
              role="button"
              tabIndex={interactive ? 0 : -1}
              aria-label={`Select ${piece.label} at ${piece.position.x.toFixed(1)}, ${piece.position.y.toFixed(1)}`}
              onPointerDown={(e) => handlePiecePointerDown(e, piece.id)}
              onKeyDown={(e) => {
                if (interactive && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  onSelectPiece?.(piece.id);
                }
              }}
              className={
                interactive
                  ? placementTool === 'striker'
                    ? 'cursor-crosshair'
                    : 'cursor-grab active:cursor-grabbing focus:outline-none'
                  : ''
              }
            >
              {/* Generous invisible touch hit-target for accurate mobile taps */}
              <circle
                cx={piece.position.x}
                cy={piece.position.y}
                r={Math.max(piece.radius + 2.0, 4.6)}
                fill="transparent"
                pointerEvents={placementTool === 'striker' ? 'none' : 'all'}
              />

              {/* Dedicated prominent highlight ring & crosshair for the active striker */}
              {isStriker && (
                <g pointerEvents="none">
                  <circle
                    cx={piece.position.x}
                    cy={piece.position.y}
                    r={piece.radius + 2.15}
                    fill="none"
                    stroke="#061510"
                    strokeWidth="1.25"
                    strokeOpacity="0.82"
                  />
                  <circle
                    cx={piece.position.x}
                    cy={piece.position.y}
                    r={piece.radius + 2.15}
                    fill="none"
                    stroke="#D99B3C"
                    strokeWidth={isSelectedPiece ? '0.8' : '0.6'}
                    strokeDasharray={isSelectedPiece ? undefined : '2.0 1.2'}
                  />
                  <line
                    x1={piece.position.x - piece.radius - 3.0}
                    y1={piece.position.y}
                    x2={piece.position.x - piece.radius - 1.1}
                    y2={piece.position.y}
                    stroke="#D99B3C"
                    strokeWidth="0.55"
                    strokeLinecap="round"
                  />
                  <line
                    x1={piece.position.x + piece.radius + 1.1}
                    y1={piece.position.y}
                    x2={piece.position.x + piece.radius + 3.0}
                    y2={piece.position.y}
                    stroke="#D99B3C"
                    strokeWidth="0.55"
                    strokeLinecap="round"
                  />
                  <line
                    x1={piece.position.x}
                    y1={piece.position.y - piece.radius - 3.0}
                    x2={piece.position.x}
                    y2={piece.position.y - piece.radius - 1.1}
                    stroke="#D99B3C"
                    strokeWidth="0.55"
                    strokeLinecap="round"
                  />
                  <line
                    x1={piece.position.x}
                    y1={piece.position.y + piece.radius + 1.1}
                    x2={piece.position.x}
                    y2={piece.position.y + piece.radius + 3.0}
                    stroke="#D99B3C"
                    strokeWidth="0.55"
                    strokeLinecap="round"
                  />
                </g>
              )}

              {/* Soft outer halo for selected piece */}
              {isSelected && !isStriker && (
                <circle
                  cx={piece.position.x}
                  cy={piece.position.y}
                  r={piece.radius + 1.65}
                  fill="none"
                  stroke="#D99B3C"
                  strokeWidth="0.55"
                  strokeOpacity="0.95"
                  pointerEvents="none"
                />
              )}

              {/* Subtle synthetic disc fill when no photo is loaded */}
              {(!boardImage || imgFailed) && (
                <circle
                  cx={piece.position.x}
                  cy={piece.position.y}
                  r={piece.radius}
                  fill={
                    piece.type === 'striker'
                      ? '#E5CE9A'
                      : piece.type === 'queen'
                        ? '#D13B3B'
                        : piece.type === 'white'
                          ? '#F0ECE0'
                          : '#181E1C'
                  }
                  stroke="#091511"
                  strokeWidth="0.3"
                  pointerEvents="none"
                />
              )}

              {/* Dark contrast backing ring so markers pop on light-wood & dark-felt boards */}
              <circle
                cx={piece.position.x}
                cy={piece.position.y}
                r={piece.radius + 0.5}
                fill="none"
                stroke="#061510"
                strokeWidth={isStriker || isDragging || isSelected ? '1.15' : '0.85'}
                strokeOpacity="0.6"
                pointerEvents="none"
              />

              {/* Detection ring overlay */}
              <circle
                cx={piece.position.x}
                cy={piece.position.y}
                r={piece.radius + 0.5}
                fill={boardImage && !imgFailed ? style.fill : 'none'}
                stroke={style.stroke}
                strokeWidth={isStriker || isDragging || isSelected ? '0.8' : '0.54'}
                pointerEvents="none"
              />

              {/* Crisp center dot */}
              <circle
                cx={piece.position.x}
                cy={piece.position.y}
                r={isStriker ? 0.72 : 0.55}
                fill={style.stroke}
                pointerEvents="none"
              />

              {/* Explicit non-hue-only letter tag offset neatly */}
              <g
                transform={`translate(${piece.position.x + piece.radius * 0.72}, ${piece.position.y - piece.radius * 0.72})`}
                pointerEvents="none"
              >
                <circle r={isStriker ? '2.05' : '1.85'} fill={isStriker ? '#D99B3C' : '#061510'} stroke={isStriker ? '#061510' : style.stroke} strokeWidth="0.32" />
                <text
                  y="0.72"
                  textAnchor="middle"
                  fill={isStriker ? '#061510' : style.text}
                  fontSize="2.1"
                  fontWeight="700"
                >
                  {style.short}
                </text>
              </g>

              {/* Show confidence, verified state, or striker coordinates on selected piece */}
              {isSelectedPiece && !compact && (
                <g
                  transform={`translate(${Math.max(16, Math.min(84, piece.position.x))}, ${Math.min(93, piece.position.y + piece.radius + (isStriker ? 4.4 : 3.2))})`}
                  pointerEvents="none"
                >
                  <rect
                    x={isStriker ? '-10.5' : '-7.5'}
                    y="-2.2"
                    width={isStriker ? '21' : '15'}
                    height="3.9"
                    rx="0.9"
                    fill="rgba(6, 21, 16, 0.94)"
                    stroke={isStriker ? '#D99B3C' : piece.verified ? '#7DE2B8' : style.stroke}
                    strokeWidth="0.32"
                  />
                  <text
                    y="0.55"
                    textAnchor="middle"
                    fill={isStriker ? '#F5D592' : '#F5F2E8'}
                    fontSize="1.9"
                    fontWeight="600"
                  >
                    {isStriker
                      ? `Striker ${piece.position.x.toFixed(0)}, ${piece.position.y.toFixed(0)}`
                      : piece.verified
                        ? 'Verified'
                        : piece.confidence
                          ? `${Math.round(piece.confidence * 100)}% conf`
                          : 'Manual'}
                  </text>
                </g>
              )}
            </g>
          );
        })}
      </svg>

      {/* Live placement mode guidance pill on board */}
      {placementTool && !isDragOver && !isLoading && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 max-w-[90%] rounded-lg bg-[#061510]/92 border border-[#D99B3C]/80 px-3 py-1.5 text-xs font-medium text-[#F5F2E8] pointer-events-none text-center">
          {placementTool === 'striker'
            ? 'Tap anywhere on the board to set striker centre'
            : `Tap board to place a ${placementTool} coin`}
        </div>
      )}

      {/* Drag-and-drop overlay indicator */}
      {isDragOver && (
        <div className="absolute inset-0 bg-[#081C15]/85 backdrop-blur-xs flex flex-col items-center justify-center gap-2 pointer-events-none">
          <Upload className="w-8 h-8 text-[#D99B3C]" />
          <p className="text-sm font-semibold text-[#F5F2E8]">Drop board image to load</p>
        </div>
      )}

      {/* Loading overlay while decoding/resizing or running detection */}
      {isLoading && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 bg-[#081C15]/78 backdrop-blur-[2px] flex flex-col items-center justify-center gap-2.5 px-6 text-center pointer-events-none"
        >
          <Loader2 className="w-7 h-7 animate-spin text-[#D99B3C]" />
          <p className="text-sm font-semibold text-[#F5F2E8]">{loadingLabel}</p>
        </div>
      )}

      {/* Subtle quick upload overlay CTA only on empty Home board */}
      {!boardImage && !pieces.length && !compact && !isLoading && onTriggerUpload && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2">
          <button
            type="button"
            onClick={onTriggerUpload}
            className="inline-flex items-center gap-2 px-4 min-h-[44px] rounded-lg bg-[#D99B3C] hover:bg-[#E5AA4C] text-[#081C15] text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Upload className="w-4 h-4" />
            Upload Board Image
          </button>
        </div>
      )}
    </div>
  );
};
