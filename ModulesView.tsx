import React, { useState } from 'react';
import { coinDetector } from '../modules/recognition/coinDetector';
import { aimCalculator } from '../modules/physics/aimCalculator';
import { Check, Copy } from 'lucide-react';

const KOTLIN_BLUEPRINT = `// Separated module interfaces for Android (Kotlin + Jetpack Compose)

interface CoinDetector {
    suspend fun detect(bitmap: Bitmap): DetectionResult
}

interface AimCalculator {
    fun calculateShots(
        pieces: List<BoardPiece>,
        geometry: BoardGeometry = BoardGeometry.Standard
    ): List<ShotSuggestion>
}

class CarromViewModel(
    private val detector: CoinDetector,
    private val calculator: AimCalculator
) : ViewModel() {
    // 1. UploadBoardImage -> ActivityResultContracts.PickVisualMedia()
    // 2. DetectCoins      -> detector.detect(boardBitmap)
    // 3. CalculateAim     -> calculator.calculateShots(uiState.pieces)
}`;

export const ModulesView: React.FC = () => {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(KOTLIN_BLUEPRINT);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[#1F4A3A] pb-4">
        <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-[#F5F2E8]">
          Module Architecture
        </h1>
        <p className="mt-1.5 text-sm text-[#9BB5A8] max-w-2xl">
          Image recognition and shot physics are isolated behind clean interfaces so either module can be replaced independently with ML or rigid-body solvers later.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] p-5 space-y-2.5">
          <p className="text-xs font-medium text-[#D99B3C]">01. Shared Board Model</p>
          <h2 className="text-base font-semibold text-[#F5F2E8]">Board Types & Geometry</h2>
          <p className="text-sm text-[#9BB5A8] leading-relaxed">
            Normalized 0–100 coordinate space defining pocket positions, rail walls, striker baseline, and coin radii shared by both modules.
          </p>
          <p className="pt-1 font-mono text-xs text-[#739083] break-all">
            src/modules/board/types.ts
          </p>
        </div>

        <div className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] p-5 space-y-2.5">
          <p className="text-xs font-medium text-[#D99B3C]">02. Recognition Layer</p>
          <h2 className="text-base font-semibold text-[#F5F2E8]">Gemini Vision & Local CV</h2>
          <p className="text-sm text-[#9BB5A8] leading-relaxed">
            Primary detection runs via the server-side <span className="font-mono text-xs text-[#F5F2E8]">/api/detect-board</span> Gemini proxy. Includes the offline {coinDetector.displayName} fallback implementing the same interface.
          </p>
          <p className="pt-1 font-mono text-xs text-[#739083] break-all">
            src/modules/recognition/geminiCoinDetector.ts · coinDetector.ts
          </p>
        </div>

        <div className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] p-5 space-y-2.5">
          <p className="text-xs font-medium text-[#D99B3C]">03. Physics Layer</p>
          <h2 className="text-base font-semibold text-[#F5F2E8]">{aimCalculator.displayName}</h2>
          <p className="text-sm text-[#9BB5A8] leading-relaxed">
            Computes ghost-ball contact points, cut angles, obstruction checks, and cushion mirror reflections. Replaceable with a spin/friction solver.
          </p>
          <p className="pt-1 font-mono text-xs text-[#739083] break-all">
            src/modules/physics/aimCalculator.ts
          </p>
        </div>
      </div>

      {/* Kotlin / Jetpack Compose mapping */}
      <div className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#1F4A3A] flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[#F5F2E8]">
              Kotlin & Jetpack Compose Contract
            </h2>
            <p className="text-xs text-[#9BB5A8]">
              Drop-in interface mapping for a native Android port using PickVisualMedia and ViewModel.
            </p>
          </div>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3.5 min-h-[40px] rounded-lg border border-[#1F4A3A] hover:bg-[#133327] text-xs font-medium text-[#F5F2E8] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-[#7DE2B8]" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'Copied' : 'Copy Kotlin'}
          </button>
        </div>
        <pre className="p-5 overflow-x-auto text-xs font-mono leading-relaxed text-[#D8E5DE] bg-[#061510]">
          <code>{KOTLIN_BLUEPRINT}</code>
        </pre>
      </div>
    </div>
  );
};
