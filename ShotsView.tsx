import React, { useMemo, useState } from 'react';
import {
  BoardGeometry,
  BoardImageState,
  BoardPiece,
  DetectedPocket,
  PocketId,
  Point2D,
  ShotSuggestion,
} from '../modules/board/types';
import { BoardCanvas } from './BoardCanvas';
import { Loader2, RefreshCw } from 'lucide-react';

interface ShotsViewProps {
  boardImage: BoardImageState | null;
  pieces: BoardPiece[];
  pockets: DetectedPocket[];
  geometry: BoardGeometry;
  shots: ShotSuggestion[];
  selectedShotId: string | null;
  showGuides: boolean;
  includeBankShots: boolean;
  isCalculating?: boolean;
  onToggleBankShots: (value: boolean) => void;
  onSelectShot: (id: string) => void;
  onMovePiece: (id: string, position: Point2D) => void;
  onMovePocket: (id: PocketId, position: Point2D) => void;
  onRecalculate: () => void;
}

type ShotFilter = 'all' | 'direct' | 'bank' | 'queen' | 'white' | 'black';

const FILTERS: Array<{ id: ShotFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'direct', label: 'Direct' },
  { id: 'bank', label: 'Bank' },
  { id: 'queen', label: 'Queen' },
  { id: 'white', label: 'White' },
  { id: 'black', label: 'Black' },
];

export const ShotsView: React.FC<ShotsViewProps> = ({
  boardImage,
  pieces,
  pockets,
  geometry,
  shots,
  selectedShotId,
  showGuides,
  includeBankShots,
  isCalculating = false,
  onToggleBankShots,
  onSelectShot,
  onMovePiece,
  onMovePocket,
  onRecalculate,
}) => {
  const [filter, setFilter] = useState<ShotFilter>('all');
  const striker = pieces.find((p) => p.type === 'striker') ?? null;
  const coinsCount = pieces.filter((p) => p.type !== 'striker').length;

  const filteredShots = useMemo(() => {
    return shots.filter((shot) => {
      if (filter === 'all') return true;
      if (filter === 'direct' || filter === 'bank') return shot.kind === filter;
      return shot.targetType === filter;
    });
  }, [shots, filter]);

  const activeShot =
    filteredShots.find((s) => s.id === selectedShotId) ?? filteredShots[0] ?? null;

  const sliderMin = Math.round(((geometry.bounds?.minX ?? geometry.minBound) + 4) * 10) / 10;
  const sliderMax = Math.round(((geometry.bounds?.maxX ?? geometry.maxBound) - 4) * 10) / 10;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#1F4A3A] pb-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#F5F2E8]">
            Predicted Shot Directions
          </h1>
          <p className="mt-1.5 text-sm text-[#9BB5A8]">
            Ranked direct corner pockets and single-cushion bank trajectories from the current striker line.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 text-sm text-[#F5F2E8] min-h-[44px] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeBankShots}
              onChange={(e) => onToggleBankShots(e.target.checked)}
              className="w-4 h-4 accent-[#D99B3C]"
            />
            Include bank shots
          </label>
          <button
            type="button"
            onClick={onRecalculate}
            disabled={isCalculating}
            className="inline-flex items-center gap-2 px-4 min-h-[44px] rounded-lg bg-[#D99B3C] hover:bg-[#E5AA4C] text-[#081C15] text-sm font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer touch-manipulation active:scale-[0.98] disabled:cursor-wait"
          >
            {isCalculating ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <RefreshCw className="w-4 h-4" />
            )}
            {isCalculating ? 'Calculating...' : 'Recalculate'}
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#0E281F] border border-[#1F4A3A] w-fit">
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setFilter(item.id)}
            className={`min-h-[38px] px-3.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
              filter === item.id
                ? 'bg-[#D99B3C] text-[#081C15]'
                : 'text-[#9BB5A8] hover:text-[#F5F2E8]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* Main Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-6 space-y-4">
          <BoardCanvas
            boardImage={boardImage}
            pieces={pieces}
            pockets={pockets}
            geometry={geometry}
            shots={filteredShots}
            selectedShotId={activeShot?.id ?? null}
            selectedPieceId={activeShot?.targetPieceId ?? null}
            showGuides={showGuides}
            showAllVectors
            placementTool={null}
            onMovePiece={onMovePiece}
            onMovePocket={onMovePocket}
            onSelectShot={onSelectShot}
          />

          {/* Baseline Striker Sweep Slider */}
          {striker && (
            <div className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] p-4 space-y-2.5">
              <div className="flex items-center justify-between text-sm">
                <label htmlFor="striker-sweep" className="font-medium text-[#F5F2E8]">
                  Slide striker position along baseline
                </label>
                <span className="font-mono text-xs text-[#9BB5A8] tabular-nums">
                  X: {striker.position.x.toFixed(1)} · Y: {striker.position.y.toFixed(1)}
                </span>
              </div>
              <input
                id="striker-sweep"
                type="range"
                min={sliderMin}
                max={sliderMax}
                step={0.5}
                value={Math.max(sliderMin, Math.min(sliderMax, striker.position.x))}
                onChange={(e) =>
                  onMovePiece(striker.id, {
                    x: Number(e.target.value),
                    y: striker.position.y,
                  })
                }
                className="w-full accent-[#D99B3C] h-2 cursor-pointer"
              />
            </div>
          )}
        </div>

        {/* Ranked Shot List & Selected Breakdown */}
        <div className="lg:col-span-6 space-y-4">
          {activeShot && (
            <div className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] p-5 space-y-4">
              <div className="flex items-baseline justify-between gap-4 border-b border-[#1F4A3A] pb-3">
                <div>
                  <h2 className="text-lg font-semibold text-[#F5F2E8]">
                    {activeShot.targetLabel} to {activeShot.pocketLabel}
                  </h2>
                  <p className="mt-0.5 text-xs text-[#9BB5A8]">
                    {activeShot.kind === 'direct'
                      ? 'Direct corner shot'
                      : `Bank shot · ${activeShot.cushion} cushion`}
                    {' · '}
                    {activeShot.clearPath
                      ? 'Clear line of sight'
                      : `${activeShot.blockedByCount} obstructing piece${activeShot.blockedByCount === 1 ? '' : 's'}`}
                  </p>
                </div>
                <span className="text-sm font-semibold text-[#D99B3C] whitespace-nowrap">
                  {activeShot.difficulty}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 tabular-nums">
                <div>
                  <p className="text-xs text-[#9BB5A8]">Cut angle</p>
                  <p className="mt-1 font-mono text-lg font-semibold text-[#F5F2E8]">
                    {activeShot.cutAngleDeg.toFixed(1)}°
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#9BB5A8]">Aim heading</p>
                  <p className="mt-1 font-mono text-lg font-semibold text-[#F5F2E8]">
                    {activeShot.aimAngleDeg.toFixed(1)}°
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#9BB5A8]">Est. power</p>
                  <p className="mt-1 font-mono text-lg font-semibold text-[#F5F2E8]">
                    {activeShot.powerEstimate}%
                  </p>
                </div>
                <div>
                  <p className="text-xs text-[#9BB5A8]">Path length</p>
                  <p className="mt-1 font-mono text-lg font-semibold text-[#F5F2E8]">
                    {activeShot.totalDistance.toFixed(1)}
                  </p>
                </div>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#1F4A3A] flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#F5F2E8]">Candidate Trajectories</h3>
              <span className="text-xs text-[#9BB5A8] tabular-nums">
                {filter === 'all'
                  ? `${filteredShots.length} shown`
                  : `${filteredShots.length} of ${shots.length} shown`}
              </span>
            </div>

            {filteredShots.length === 0 ? (
              <div className="p-8 text-center space-y-3">
                {isCalculating ? (
                  <p className="text-sm text-[#D8E5DE] inline-flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-[#D99B3C]" />
                    Calculating shot trajectories...
                  </p>
                ) : shots.length > 0 && filter !== 'all' ? (
                  <>
                    <p className="text-sm text-[#9BB5A8]">
                      No <span className="text-[#F5F2E8] font-medium">{filter}</span> candidates found ({shots.length} total shots available under All).
                    </p>
                    <button
                      type="button"
                      onClick={() => setFilter('all')}
                      className="inline-flex items-center gap-2 px-4 min-h-[40px] rounded-lg bg-[#D99B3C] hover:bg-[#E5AA4C] text-[#081C15] text-xs font-semibold transition-colors cursor-pointer touch-manipulation"
                    >
                      Show All ({shots.length})
                    </button>
                  </>
                ) : !striker || coinsCount === 0 ? (
                  <p className="text-sm text-[#9BB5A8]">
                    {!striker && coinsCount === 0
                      ? 'Upload a board image and tap Detect Coins (or load a practice board) before calculating shots.'
                      : !striker
                        ? 'No striker detected yet. Classify a disc as Striker or add one in Positions.'
                        : 'No target coins detected yet. Run Detect Coins or add a coin in Positions.'}
                  </p>
                ) : (
                  <>
                    <p className="text-sm text-[#9BB5A8]">
                      No valid shot trajectories found yet for the current striker position. Tap Recalculate or slide the striker along the baseline.
                    </p>
                    <button
                      type="button"
                      onClick={onRecalculate}
                      className="inline-flex items-center gap-2 px-4 min-h-[40px] rounded-lg bg-[#D99B3C] hover:bg-[#E5AA4C] text-[#081C15] text-xs font-semibold transition-colors cursor-pointer touch-manipulation"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Recalculate
                    </button>
                  </>
                )}
              </div>
            ) : (
              <ul className="divide-y divide-[#1F4A3A]/70 max-h-[440px] overflow-y-auto">
                {filteredShots.map((shot, idx) => {
                  const selected = shot.id === activeShot?.id;
                  return (
                    <li key={shot.id}>
                      <button
                        type="button"
                        onClick={() => onSelectShot(shot.id)}
                        className={`w-full text-left px-4 py-3.5 flex items-center justify-between gap-4 transition-colors cursor-pointer ${
                          selected ? 'bg-[#1B4434]/75' : 'hover:bg-[#133327]'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[#F5F2E8] truncate">
                            {idx + 1}. {shot.targetLabel} to {shot.pocketLabel}
                          </p>
                          <p className="mt-0.5 text-xs text-[#9BB5A8] tabular-nums">
                            {shot.kind === 'direct' ? 'Direct' : `Bank (${shot.cushion})`}
                            {' · '}
                            {shot.cutAngleDeg.toFixed(1)}° cut
                            {' · '}
                            {shot.clearPath ? 'Clear' : `${shot.blockedByCount} blocked`}
                          </p>
                        </div>
                        <div className="text-right shrink-0 tabular-nums">
                          <p className="text-xs font-semibold text-[#D99B3C]">
                            {shot.difficulty}
                          </p>
                          <p className="font-mono text-xs text-[#9BB5A8]">
                            {shot.powerEstimate}% pwr
                          </p>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
