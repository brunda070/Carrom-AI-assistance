import React from 'react';
import {
  BoardGeometry,
  BoardImageState,
  BoardPiece,
  DetectedPocket,
  PieceType,
  PocketId,
  Point2D,
} from '../modules/board/types';
import { BoardCanvas } from './BoardCanvas';
import { Check, Crosshair, Loader2, Plus, Trash2 } from 'lucide-react';

interface PositionsViewProps {
  boardImage: BoardImageState | null;
  pieces: BoardPiece[];
  pockets: DetectedPocket[];
  geometry: BoardGeometry;
  selectedPieceId: string | null;
  placementTool: PieceType | null;
  showGuides: boolean;
  isCalculating?: boolean;
  canCalculateAim?: boolean;
  missingDataReason?: string | null;
  onSetPlacementTool: (tool: PieceType | null) => void;
  onSelectPiece: (id: string) => void;
  onMovePiece: (id: string, position: Point2D) => void;
  onMovePocket: (id: PocketId, position: Point2D) => void;
  onAddPieceAt: (position: Point2D, type: PieceType) => void;
  onUpdatePieceType: (id: string, type: PieceType) => void;
  onToggleVerifyPiece: (id: string) => void;
  onRemovePiece: (id: string) => void;
  onClearAll: () => void;
  onCalculateAndViewShots: () => void;
}

const TOOL_OPTIONS: Array<{ type: PieceType; label: string; swatch: string }> = [
  { type: 'striker', label: 'Striker', swatch: 'bg-[#D99B3C]' },
  { type: 'queen', label: 'Queen', swatch: 'bg-[#E04848]' },
  { type: 'white', label: 'White', swatch: 'bg-[#F5F2E8]' },
  { type: 'black', label: 'Black', swatch: 'bg-[#1D2723] border border-[#9BB5A8]' },
];

export const PositionsView: React.FC<PositionsViewProps> = ({
  boardImage,
  pieces,
  pockets,
  geometry,
  selectedPieceId,
  placementTool,
  showGuides,
  isCalculating = false,
  canCalculateAim,
  missingDataReason,
  onSetPlacementTool,
  onSelectPiece,
  onMovePiece,
  onMovePocket,
  onAddPieceAt,
  onUpdatePieceType,
  onToggleVerifyPiece,
  onRemovePiece,
  onClearAll,
  onCalculateAndViewShots,
}) => {
  const counts = {
    striker: pieces.filter((p) => p.type === 'striker').length,
    queen: pieces.filter((p) => p.type === 'queen').length,
    white: pieces.filter((p) => p.type === 'white').length,
    black: pieces.filter((p) => p.type === 'black').length,
  };
  const validCoinsCount = pieces.filter(
    (p) => p.type !== 'striker' && Number.isFinite(p.position.x) && Number.isFinite(p.position.y),
  ).length;
  const validPocketsCount = pockets.filter(
    (p) => Number.isFinite(p.position.x) && Number.isFinite(p.position.y),
  ).length;
  const isReadyToCalculate =
    canCalculateAim ?? (counts.striker > 0 && validCoinsCount > 0 && validPocketsCount > 0);
  const blockedReason =
    missingDataReason ??
    (counts.striker === 0
      ? 'Striker missing — select a disc and tap Set Striker, or tap Place Striker.'
      : validCoinsCount === 0
        ? 'No target coins found — run Detect Coins or add a coin on the board.'
        : validPocketsCount === 0
          ? 'Corner pocket coordinates are missing.'
          : null);

  return (
    <div className="space-y-6">
      {/* Header & Summary */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#1F4A3A] pb-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#F5F2E8]">
            Coin, Striker & Pocket Positions
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-[#9BB5A8] tabular-nums">
            <span>Striker: {counts.striker}</span>
            <span aria-hidden="true">·</span>
            <span>Queen: {counts.queen}</span>
            <span aria-hidden="true">·</span>
            <span>White: {counts.white}</span>
            <span aria-hidden="true">·</span>
            <span>Black: {counts.black}</span>
            <span aria-hidden="true">·</span>
            <span>Pockets: {pockets.length}</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onSetPlacementTool(placementTool === 'striker' ? null : 'striker')}
            className={`inline-flex items-center gap-2 px-4 min-h-[44px] rounded-lg border text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer touch-manipulation ${
              placementTool === 'striker'
                ? 'bg-[#D99B3C] border-[#D99B3C] text-[#081C15] font-semibold'
                : 'border-[#D99B3C]/60 bg-[#133327] hover:bg-[#1B4434] text-[#F5F2E8]'
            }`}
          >
            <Plus className="w-4 h-4" />
            {placementTool === 'striker' ? 'Tap Board...' : 'Place Striker'}
          </button>
          <button
            type="button"
            onClick={onCalculateAndViewShots}
            disabled={isCalculating || !isReadyToCalculate}
            className={`inline-flex items-center gap-2 px-4 min-h-[44px] rounded-lg text-sm font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer touch-manipulation active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-55 ${
              isReadyToCalculate
                ? 'bg-[#D99B3C] hover:bg-[#E5AA4C] text-[#081C15]'
                : 'bg-[#1B4434] text-[#9BB5A8]'
            }`}
          >
            {isCalculating ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Crosshair className="w-4 h-4" />
            )}
            {isCalculating ? 'Calculating...' : 'Calculate Aim'}
          </button>
          <button
            type="button"
            onClick={onClearAll}
            disabled={pieces.length === 0}
            className="inline-flex items-center gap-2 px-4 min-h-[44px] rounded-lg border border-[#1F4A3A] hover:bg-[#133327] disabled:opacity-40 text-[#F5F2E8] text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
          >
            <Trash2 className="w-4 h-4" />
            Clear All
          </button>
        </div>
      </div>

      {/* Interactive Split Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Interactive Board Calibration Canvas */}
        <div className="lg:col-span-5 space-y-3">
          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#0E281F] border border-[#1F4A3A]">
            <button
              type="button"
              onClick={() => onSetPlacementTool(null)}
              className={`flex-1 min-h-[40px] px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                placementTool === null
                  ? 'bg-[#1B4434] text-[#F5F2E8]'
                  : 'text-[#9BB5A8] hover:text-[#F5F2E8]'
              }`}
            >
              Move / Drag
            </button>
            {TOOL_OPTIONS.map((tool) => (
              <button
                key={tool.type}
                type="button"
                onClick={() => onSetPlacementTool(placementTool === tool.type ? null : tool.type)}
                className={`flex-1 min-h-[40px] px-2.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                  placementTool === tool.type
                    ? 'bg-[#D99B3C] text-[#081C15]'
                    : 'text-[#9BB5A8] hover:text-[#F5F2E8]'
                }`}
              >
                <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${tool.swatch}`} />
                {tool.label}
              </button>
            ))}
          </div>

          <BoardCanvas
            boardImage={boardImage}
            pieces={pieces}
            pockets={pockets}
            geometry={geometry}
            shots={[]}
            selectedShotId={null}
            selectedPieceId={selectedPieceId}
            showGuides={showGuides}
            showAllVectors={false}
            placementTool={placementTool}
            onMovePiece={onMovePiece}
            onMovePocket={onMovePocket}
            onSelectPiece={onSelectPiece}
            onAddPieceAt={onAddPieceAt}
            compact
          />

          <p className="text-xs text-[#9BB5A8] leading-relaxed">
            {placementTool === 'striker'
              ? 'Tap anywhere on the board to set the striker centre coordinates.'
              : placementTool
                ? `Tap anywhere on the playing surface to place a ${placementTool}. Switch back to Move / Drag to adjust pieces or corner pockets.`
                : !isReadyToCalculate && blockedReason
                  ? blockedReason
                  : 'Drag any coin, striker, or corner pocket marker (TL/TR/BL/BR) to correct its center coordinate.'}
          </p>
        </div>

        {/* Right Tables: Objects + Corner Pockets */}
        <div className="lg:col-span-7 space-y-6">
          <div className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#1F4A3A] flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#F5F2E8]">
                Detected Striker & Coin Coordinates
              </h2>
              <span className="text-xs text-[#9BB5A8] tabular-nums">
                {pieces.length} total objects
              </span>
            </div>

            {pieces.length === 0 ? (
              <div className="p-10 text-center space-y-3">
                <p className="text-sm text-[#9BB5A8]">
                  No coins or striker have been detected or placed yet.
                </p>
                <button
                  type="button"
                  onClick={() => onSetPlacementTool('striker')}
                  className="inline-flex items-center gap-2 px-4 min-h-[44px] rounded-lg border border-[#1F4A3A] hover:bg-[#133327] text-sm font-medium text-[#F5F2E8] transition-colors cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Place Striker on Board
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead>
                    <tr className="border-b border-[#1F4A3A] text-xs font-medium text-[#9BB5A8]">
                      <th className="py-3 px-4">Object</th>
                      <th className="py-3 px-3">Type</th>
                      <th className="py-3 px-3">Center X</th>
                      <th className="py-3 px-3">Center Y</th>
                      <th className="py-3 px-3">Confidence</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1F4A3A]/70">
                    {pieces.map((piece) => {
                      const isSelected = selectedPieceId === piece.id;
                      const confPct = piece.confidence ? `${Math.round(piece.confidence * 100)}%` : '—';
                      return (
                        <tr
                          key={piece.id}
                          onClick={() => onSelectPiece(piece.id)}
                          className={`transition-colors cursor-pointer ${
                            piece.type === 'striker'
                              ? 'bg-[#D99B3C]/12 border-l-2 border-l-[#D99B3C]'
                              : isSelected
                                ? 'bg-[#1B4434]/60'
                                : 'hover:bg-[#133327]'
                          }`}
                        >
                          <td className="py-2.5 px-4 font-medium text-[#F5F2E8] whitespace-nowrap">
                            <span className="inline-flex items-center gap-2">
                              {piece.type === 'striker' && (
                                <span className="w-2 h-2 rounded-full bg-[#D99B3C] shrink-0" />
                              )}
                              {piece.label}
                            </span>
                          </td>
                          <td className="py-2.5 px-3">
                            <select
                              aria-label={`Change type for ${piece.label}`}
                              value={piece.type}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => onUpdatePieceType(piece.id, e.target.value as PieceType)}
                              className="bg-[#0B241B] border border-[#1F4A3A] rounded-md px-2 py-1.5 text-xs text-[#F5F2E8] min-h-[36px]"
                            >
                              <option value="striker">Striker</option>
                              <option value="queen">Queen</option>
                              <option value="white">White</option>
                              <option value="black">Black</option>
                            </select>
                          </td>
                          <td className="py-2.5 px-3">
                            <input
                              type="number"
                              min={5}
                              max={95}
                              step={0.5}
                              aria-label={`${piece.label} X coordinate`}
                              value={piece.position.x}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const nextX = Number(e.target.value);
                                if (!Number.isNaN(nextX)) {
                                  onMovePiece(piece.id, {
                                    x: Math.max(5, Math.min(95, nextX)),
                                    y: piece.position.y,
                                  });
                                }
                              }}
                              className="w-20 bg-[#0B241B] border border-[#1F4A3A] rounded-md px-2 py-1.5 font-mono text-xs tabular-nums text-[#F5F2E8] min-h-[36px]"
                            />
                          </td>
                          <td className="py-2.5 px-3">
                            <input
                              type="number"
                              min={5}
                              max={95}
                              step={0.5}
                              aria-label={`${piece.label} Y coordinate`}
                              value={piece.position.y}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                const nextY = Number(e.target.value);
                                if (!Number.isNaN(nextY)) {
                                  onMovePiece(piece.id, {
                                    x: piece.position.x,
                                    y: Math.max(5, Math.min(95, nextY)),
                                  });
                                }
                              }}
                              className="w-20 bg-[#0B241B] border border-[#1F4A3A] rounded-md px-2 py-1.5 font-mono text-xs tabular-nums text-[#F5F2E8] min-h-[36px]"
                            />
                          </td>
                          <td className="py-2.5 px-3 text-xs whitespace-nowrap tabular-nums">
                            <span className={piece.verified ? 'text-[#7DE2B8]' : 'text-[#D8E5DE]'}>
                              {piece.verified
                                ? 'Verified'
                                : piece.source === 'detected'
                                  ? confPct
                                  : 'Manual'}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              {piece.type !== 'striker' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onUpdatePieceType(piece.id, 'striker');
                                  }}
                                  className="inline-flex items-center px-2 min-h-[34px] rounded-md border border-[#D99B3C]/60 bg-[#D99B3C]/12 hover:bg-[#D99B3C] text-[#F5D592] hover:text-[#081C15] text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap"
                                >
                                  Set Striker
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onToggleVerifyPiece(piece.id);
                                }}
                                aria-label={piece.verified ? `Unverify ${piece.label}` : `Mark ${piece.label} verified`}
                                className={`inline-flex items-center justify-center min-w-[36px] min-h-[36px] rounded-md transition-colors cursor-pointer ${
                                  piece.verified
                                    ? 'bg-[#7DE2B8]/20 text-[#7DE2B8]'
                                    : 'text-[#9BB5A8] hover:text-[#7DE2B8] hover:bg-[#7DE2B8]/10'
                                }`}
                              >
                                <Check className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRemovePiece(piece.id);
                                }}
                                aria-label={`Remove ${piece.label}`}
                                className="inline-flex items-center justify-center min-w-[36px] min-h-[36px] rounded-md text-[#9BB5A8] hover:text-[#E04848] hover:bg-[#E04848]/10 transition-colors cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Corner Pockets Table */}
          <div className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#1F4A3A] flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#F5F2E8]">
                Corner Pocket Centers
              </h2>
              <span className="text-xs text-[#9BB5A8] tabular-nums">
                {pockets.filter((p) => p.source === 'detected').length}/4 detected
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead>
                  <tr className="border-b border-[#1F4A3A] text-xs font-medium text-[#9BB5A8]">
                    <th className="py-2.5 px-4">Pocket</th>
                    <th className="py-2.5 px-3">Center X</th>
                    <th className="py-2.5 px-3">Center Y</th>
                    <th className="py-2.5 px-4 text-right">Status / Conf.</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1F4A3A]/70 tabular-nums">
                  {pockets.map((pocket) => (
                    <tr key={pocket.id} className="hover:bg-[#133327]">
                      <td className="py-2.5 px-4 font-medium text-[#F5F2E8] whitespace-nowrap">
                        {pocket.label} ({pocket.shortLabel})
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          min={4}
                          max={96}
                          step={0.5}
                          aria-label={`${pocket.label} X coordinate`}
                          value={pocket.position.x}
                          onChange={(e) => {
                            const nextX = Number(e.target.value);
                            if (!Number.isNaN(nextX)) {
                              onMovePocket(pocket.id, {
                                x: Math.max(4, Math.min(96, nextX)),
                                y: pocket.position.y,
                              });
                            }
                          }}
                          className="w-20 bg-[#0B241B] border border-[#1F4A3A] rounded-md px-2 py-1.5 font-mono text-xs text-[#F5F2E8] min-h-[36px]"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <input
                          type="number"
                          min={4}
                          max={96}
                          step={0.5}
                          aria-label={`${pocket.label} Y coordinate`}
                          value={pocket.position.y}
                          onChange={(e) => {
                            const nextY = Number(e.target.value);
                            if (!Number.isNaN(nextY)) {
                              onMovePocket(pocket.id, {
                                x: pocket.position.x,
                                y: Math.max(4, Math.min(96, nextY)),
                              });
                            }
                          }}
                          className="w-20 bg-[#0B241B] border border-[#1F4A3A] rounded-md px-2 py-1.5 font-mono text-xs text-[#F5F2E8] min-h-[36px]"
                        />
                      </td>
                      <td className="py-2.5 px-4 text-right text-xs text-[#9BB5A8] whitespace-nowrap">
                        {pocket.source === 'detected'
                          ? `Detected · ${Math.round(pocket.confidence * 100)}%`
                          : pocket.source === 'manual'
                            ? 'Manual'
                            : 'Default'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
