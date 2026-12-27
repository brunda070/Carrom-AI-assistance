import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppScreen,
  BoardBounds,
  BoardGeometry,
  BoardImageState,
  BoardPiece,
  createBoardGeometryFromDetections,
  createPieceLabel,
  DetectedPocket,
  DetectionResult,
  PieceType,
  PocketId,
  Point2D,
  relabelPieces,
  ShotSuggestion,
  STANDARD_BOARD_GEOMETRY,
} from './modules/board/types';
import { coinDetector } from './modules/recognition/coinDetector';
import { geminiCoinDetector } from './modules/recognition/geminiCoinDetector';
import {
  captureFileSynchronously,
  formatBytes,
  ImmediateFileCapture,
  loadHtmlImageSafe,
  prepareBoardImageFile,
} from './modules/recognition/imageLoader';
import { aimCalculator } from './modules/physics/aimCalculator';
import {
  isNativePlatform,
  pickBoardPhotoNative,
  registerAndroidBackButton,
} from './modules/platform/nativeBridge';
import { NavigationChrome } from './components/NavigationChrome';
import { BoardCanvas } from './components/BoardCanvas';
import { PositionsView } from './components/PositionsView';
import { ShotsView } from './components/ShotsView';
import { ModulesView } from './components/ModulesView';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  Crosshair,
  Eye,
  Loader2,
  ScanSearch,
  Trash2,
  Upload,
} from 'lucide-react';

const PRACTICE_BOARDS: Array<{ id: string; label: string; fileName: string; src: string }> = [
  {
    id: 'tournament-green',
    label: 'Tournament Green',
    fileName: 'sample-carrom-board.jpg',
    src: '/src/assets/images/sample_carrom_board_1798293358371.jpg',
  },
  {
    id: 'dense-green',
    label: 'Dense Mid-Game',
    fileName: 'practice-dense-green.jpg',
    src: '/src/assets/images/practice_board_dense_green_1798294183017.jpg',
  },
  {
    id: 'classic-wood',
    label: 'Classic Birch Wood',
    fileName: 'practice-classic-wood.jpg',
    src: '/src/assets/images/practice_board_classic_wood_1798294180902.jpg',
  },
];

const DEFAULT_POCKETS: DetectedPocket[] = STANDARD_BOARD_GEOMETRY.pockets.map((p) => ({
  ...p,
  confidence: 0,
  source: 'default',
}));

function getTypeTextLabel(type: PieceType): string {
  switch (type) {
    case 'striker':
      return 'Striker';
    case 'queen':
      return 'Queen';
    case 'white':
      return 'White';
    case 'black':
      return 'Black';
  }
}

function getTypeDotClass(type: PieceType): string {
  switch (type) {
    case 'striker':
      return 'bg-[#D99B3C]';
    case 'queen':
      return 'bg-[#E04848]';
    case 'white':
      return 'bg-[#F5F2E8]';
    case 'black':
      return 'bg-[#1D2723] border border-[#7DE2B8]';
  }
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadRequestIdRef = useRef(0);
  const activePreviewObjectUrlRef = useRef<string | null>(null);

  const [activeScreen, setActiveScreen] = useState<AppScreen>('home');
  const [boardImage, setBoardImage] = useState<BoardImageState | null>(null);
  const [pieces, setPieces] = useState<BoardPiece[]>([]);
  const [pockets, setPockets] = useState<DetectedPocket[]>(DEFAULT_POCKETS);
  const [boardBounds, setBoardBounds] = useState<BoardBounds | undefined>(STANDARD_BOARD_GEOMETRY.bounds);
  const [detectionResult, setDetectionResult] = useState<DetectionResult | null>(null);
  const [shots, setShots] = useState<ShotSuggestion[]>([]);
  const [selectedShotId, setSelectedShotId] = useState<string | null>(null);
  const [selectedPieceId, setSelectedPieceId] = useState<string | null>(null);

  const [isLoadingImage, setIsLoadingImage] = useState(false);
  const [isDetecting, setIsDetecting] = useState(false);
  const [isCalculating, setIsCalculating] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [detectionEngine, setDetectionEngine] = useState<'gemini' | 'local'>('gemini');
  const [detectionFallbackAvailable, setDetectionFallbackAvailable] = useState(false);

  const [includeBankShots, setIncludeBankShots] = useState(true);
  const [showGuides, setShowGuides] = useState(true);
  const [showAllVectors, setShowAllVectors] = useState(false);
  const [placementTool, setPlacementTool] = useState<PieceType | null>(null);

  const activeGeometry: BoardGeometry = useMemo(
    () => createBoardGeometryFromDetections(pockets, boardBounds),
    [pockets, boardBounds],
  );

  useEffect(() => {
    return () => {
      uploadRequestIdRef.current += 1;
      if (activePreviewObjectUrlRef.current) {
        try {
          URL.revokeObjectURL(activePreviewObjectUrlRef.current);
        } catch {
          // ignore
        }
        activePreviewObjectUrlRef.current = null;
      }
    };
  }, []);

  const resetAnalysisState = useCallback(() => {
    setPieces([]);
    setPockets(DEFAULT_POCKETS);
    setBoardBounds(STANDARD_BOARD_GEOMETRY.bounds);
    setShots([]);
    setDetectionResult(null);
    setSelectedShotId(null);
    setSelectedPieceId(null);
    setPlacementTool(null);
    setDetectionFallbackAvailable(false);
  }, []);

  const waitNextPaint = useCallback(
    (delayMs = 180) =>
      new Promise<void>((resolve) => {
        if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => window.setTimeout(resolve, delayMs));
        } else {
          setTimeout(resolve, delayMs);
        }
      }),
    [],
  );

  const replacePreviewObjectUrl = useCallback((nextUrl: string | null) => {
    const prev = activePreviewObjectUrlRef.current;
    activePreviewObjectUrlRef.current = nextUrl;
    if (prev && prev !== nextUrl) {
      try {
        URL.revokeObjectURL(prev);
      } catch {
        // ignore
      }
    }
  }, []);

  const handleLoadImageFile = useCallback(
    async (fileOrCapture: File | ImmediateFileCapture) => {
      // Capture synchronously BEFORE any await, state update, or animation frame
      // so Android Chrome gallery content:// read permissions never expire mid-read.
      const capture =
        fileOrCapture instanceof File
          ? captureFileSynchronously(fileOrCapture)
          : fileOrCapture;
      const requestId = ++uploadRequestIdRef.current;

      setErrorMessage(null);
      setIsLoadingImage(true);
      setStatusMessage(`Loading and preparing "${capture.file.name || 'board image'}"...`);

      try {
        const prepared = await prepareBoardImageFile(capture);
        if (requestId !== uploadRequestIdRef.current) {
          if (prepared.ownsObjectUrl) {
            try {
              URL.revokeObjectURL(prepared.src);
            } catch {
              // ignore
            }
          }
          return;
        }

        // Only revoke any previous fallback blob URL AFTER the new image is committed
        replacePreviewObjectUrl(prepared.ownsObjectUrl ? prepared.src : null);

        setBoardImage({
          src: prepared.src,
          name: prepared.name,
          width: prepared.width,
          height: prepared.height,
          originalWidth: prepared.originalWidth,
          originalHeight: prepared.originalHeight,
          fileSizeBytes: prepared.fileSizeBytes,
          mimeType: prepared.mimeType,
          isSample: false,
        });
        resetAnalysisState();

        const resizeNote = prepared.wasResized
          ? ` (resized from ${prepared.originalWidth}×${prepared.originalHeight} to ${prepared.width}×${prepared.height} preserving aspect ratio)`
          : '';
        if (prepared.warning) {
          setStatusMessage(
            `Loaded "${prepared.name}" · ${formatBytes(prepared.fileSizeBytes)}. ${prepared.warning} Tap Detect Coins to analyze.`,
          );
        } else {
          setStatusMessage(
            `Loaded "${prepared.name}" · ${formatBytes(prepared.fileSizeBytes)}${resizeNote}. Tap Detect Coins to analyze.`,
          );
        }
      } catch (err) {
        if (requestId !== uploadRequestIdRef.current) return;
        const detail =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to read or decode that image file.';
        setErrorMessage(detail);
        setStatusMessage(null);
      } finally {
        if (requestId === uploadRequestIdRef.current) {
          setIsLoadingImage(false);
        }
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
    },
    [resetAnalysisState, replacePreviewObjectUrl],
  );

  const triggerFilePicker = useCallback(() => {
    if (!isNativePlatform()) {
      fileInputRef.current?.click();
      return;
    }

    void (async () => {
      try {
        setErrorMessage(null);
        const result = await pickBoardPhotoNative();
        if (result.status === 'picked') {
          await handleLoadImageFile(result.file);
        }
      } catch (err) {
        const detail =
          err instanceof Error && err.message
            ? err.message
            : 'Unable to open camera or gallery.';
        setErrorMessage(detail);
        setStatusMessage(null);
      }
    })();
  }, [handleLoadImageFile]);

  useEffect(() => {
    return registerAndroidBackButton(() => {
      if (placementTool) {
        setPlacementTool(null);
        return true;
      }
      if (activeScreen !== 'home') {
        setActiveScreen('home');
        if (typeof window !== 'undefined') {
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        return true;
      }
      return false;
    });
  }, [activeScreen, placementTool]);

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      // Immediately start reading bytes + binding objectURL synchronously in onChange
      const capture = captureFileSynchronously(file);
      void handleLoadImageFile(capture);
    } else if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleLoadPracticeBoard = useCallback(
    async (board: (typeof PRACTICE_BOARDS)[number]) => {
      const requestId = ++uploadRequestIdRef.current;
      setErrorMessage(null);
      setIsLoadingImage(true);
      setStatusMessage(`Loading practice board "${board.label}"...`);

      try {
        const img = await loadHtmlImageSafe(board.src, board.label);
        if (requestId !== uploadRequestIdRef.current) return;

        replacePreviewObjectUrl(null);
        setBoardImage({
          src: board.src,
          name: board.fileName,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          isSample: true,
        });
        resetAnalysisState();
        setStatusMessage(`Loaded practice board "${board.label}". Click Detect Coins to run detection.`);
      } catch (err) {
        if (requestId !== uploadRequestIdRef.current) return;
        const detail = err instanceof Error && err.message ? err.message : 'Could not load practice board.';
        setErrorMessage(`Could not load "${board.label}": ${detail}`);
        setStatusMessage(null);
      } finally {
        if (requestId === uploadRequestIdRef.current) {
          setIsLoadingImage(false);
        }
      }
    },
    [resetAnalysisState, replacePreviewObjectUrl],
  );

  const handleDetectCoins = useCallback(async (overrideEngine?: 'gemini' | 'local') => {
    if (!boardImage) {
      setErrorMessage('Upload a board image or load a practice board first.');
      return;
    }
    if (isLoadingImage || isDetecting) return;

    const activeEngine = overrideEngine ?? detectionEngine;
    const engineLabel = activeEngine === 'gemini' ? 'Gemini Vision' : 'Local CV';
    const detector = activeEngine === 'gemini' ? geminiCoinDetector : coinDetector;

    setErrorMessage(null);
    setDetectionFallbackAvailable(false);
    setIsDetecting(true);
    setStatusMessage(
      activeEngine === 'gemini'
        ? 'Analyzing board with Gemini Vision for striker, queen, coins, and all four corner pockets...'
        : 'Analyzing board image locally for coins, striker, and all four corner pockets...',
    );

    try {
      // Yield a paint frame so Android Chrome displays the loading indicator before analysis
      await waitNextPaint(60);

      const result = await detector.detect(boardImage.src, activeGeometry);
      const cleanPieces = result.pieces.filter(
        (p) =>
          p &&
          p.position &&
          Number.isFinite(p.position.x) &&
          Number.isFinite(p.position.y),
      );
      const cleanPockets = result.pockets.map((p, idx) => {
        if (p && p.position && Number.isFinite(p.position.x) && Number.isFinite(p.position.y)) {
          return p;
        }
        return DEFAULT_POCKETS[idx] ?? p;
      });
      const cleanStriker = cleanPieces.find((p) => p.type === 'striker') ?? null;

      setDetectionResult({
        ...result,
        pieces: cleanPieces,
        striker: cleanStriker,
        coins: cleanPieces.filter((p) => p.type !== 'striker'),
        pockets: cleanPockets,
      });
      setPieces(cleanPieces);
      setPockets(cleanPockets);
      setBoardBounds(result.boardBounds);
      setShots([]);
      setSelectedShotId(null);
      setSelectedPieceId(cleanStriker?.id ?? cleanPieces[0]?.id ?? null);
      setDetectionFallbackAvailable(false);

      const detectedPockets = cleanPockets.filter((p) => p.source === 'detected').length;
      const whiteCount = cleanPieces.filter((c) => c.type === 'white').length;
      const blackCount = cleanPieces.filter((c) => c.type === 'black').length;
      const queenCount = cleanPieces.filter((c) => c.type === 'queen').length;

      if (!cleanStriker) {
        setStatusMessage(
          `[${engineLabel}] Detected ${detectedPockets}/4 pockets, ${queenCount} queen, ${whiteCount} white, and ${blackCount} black coins. No striker auto-detected — select a disc and tap Reclassify as Striker, or tap Place Striker to enable Calculate Aim.`,
        );
      } else {
        setStatusMessage(
          `[${engineLabel}] Detected ${detectedPockets}/4 pockets, striker at (${cleanStriker.position.x.toFixed(1)}, ${cleanStriker.position.y.toFixed(1)}), ${queenCount} queen, ${whiteCount} white, and ${blackCount} black coins. Ready to Calculate Aim.`,
        );
      }
    } catch (err) {
      const detail =
        err instanceof Error && err.message
          ? err.message
          : 'Object detection failed. Try uploading a clearer overhead photo.';
      if (activeEngine === 'gemini') {
        setDetectionFallbackAvailable(true);
      }
      setErrorMessage(detail);
      setStatusMessage(null);
    } finally {
      setIsDetecting(false);
    }
  }, [boardImage, isLoadingImage, isDetecting, activeGeometry, detectionEngine, waitNextPaint]);

  const runAimCalculation = useCallback(
    (sourcePieces: BoardPiece[], bankEnabled: boolean, geometry: BoardGeometry): ShotSuggestion[] => {
      return aimCalculator.calculateShots(sourcePieces, geometry, {
        includeBankShots: bankEnabled,
        maxResults: 24,
      });
    },
    [],
  );

  const handleCalculateAim = useCallback(async (navigateToShots = false) => {
    setErrorMessage(null);
    if (isCalculating || isDetecting || isLoadingImage) return;

    setIsCalculating(true);
    setStatusMessage('Calculating shot trajectories...');

    try {
      // Yield a paint frame so Android Chrome & desktop immediately render the loading spinner
      await waitNextPaint();

      let currentPieces = pieces;
      let currentPockets = pockets;
      let currentBounds = boardBounds;
      let currentGeometry = activeGeometry;

      // If user uploaded/selected a board image and tapped Calculate Aim before Detect Coins, run detection automatically
      if (currentPieces.length === 0 && boardImage) {
        const detector = detectionEngine === 'gemini' ? geminiCoinDetector : coinDetector;
        setDetectionFallbackAvailable(false);
        setStatusMessage(
          detectionEngine === 'gemini'
            ? 'Detecting coins and pockets with Gemini Vision before calculating aim...'
            : 'Detecting coins and pockets locally before calculating aim...',
        );
        try {
          const detected = await detector.detect(boardImage.src, activeGeometry);
          setDetectionResult(detected);
          currentPieces = detected.pieces;
          currentPockets = detected.pockets;
          currentBounds = detected.boardBounds;
          currentGeometry = createBoardGeometryFromDetections(currentPockets, currentBounds);
          setPieces(currentPieces);
          setPockets(currentPockets);
          setBoardBounds(currentBounds);
          setSelectedPieceId(detected.striker?.id ?? currentPieces[0]?.id ?? null);
        } catch (detectErr) {
          if (detectionEngine === 'gemini') {
            setDetectionFallbackAvailable(true);
          }
          throw detectErr;
        }
      }

      if (currentPieces.length === 0) {
        setErrorMessage('Upload a board image (or choose a practice board) and tap Detect Coins first.');
        setStatusMessage(null);
        return;
      }

      const validPieces = currentPieces.filter(
        (p) =>
          p &&
          p.position &&
          Number.isFinite(p.position.x) &&
          Number.isFinite(p.position.y),
      );
      const striker = validPieces.find((p) => p.type === 'striker');
      const coins = validPieces.filter((p) => p.type !== 'striker');

      if (!striker) {
        setErrorMessage('No striker found. Select a disc and reclassify it as Striker, or place one manually.');
        setStatusMessage(null);
        return;
      }
      if (coins.length === 0) {
        setErrorMessage('No target coins found. Run Detect Coins or add at least one coin to calculate aim.');
        setStatusMessage(null);
        return;
      }

      const validPockets = currentPockets.filter(
        (p) =>
          p &&
          p.position &&
          Number.isFinite(p.position.x) &&
          Number.isFinite(p.position.y),
      );
      if (validPockets.length === 0) {
        setErrorMessage('Corner pocket coordinates are invalid. Reset or drag pocket markers into the four corners.');
        setStatusMessage(null);
        return;
      }

      const calculationGeometry = createBoardGeometryFromDetections(validPockets, currentBounds);
      const calculated = runAimCalculation(validPieces, includeBankShots, calculationGeometry);
      setShots(calculated);
      setSelectedShotId(calculated[0]?.id ?? null);

      if (calculated.length === 0) {
        setErrorMessage(
          `No valid shots found from striker (${striker.position.x.toFixed(1)}, ${striker.position.y.toFixed(1)}) across ${coins.length} coin${coins.length === 1 ? '' : 's'} and ${validPockets.length} pocket${validPockets.length === 1 ? '' : 's'}. Try sliding the striker along the baseline or enabling bank shots.`,
        );
        setStatusMessage(null);
      } else {
        const top = calculated[0];
        setErrorMessage(null);
        setStatusMessage(
          `Calculated ${calculated.length} shot option${calculated.length === 1 ? '' : 's'} from striker (${striker.position.x.toFixed(1)}, ${striker.position.y.toFixed(1)}) across ${coins.length} coins and ${validPockets.length} pockets. Top shot: ${top.targetLabel} to ${top.pocketLabel} (${top.cutAngleDeg.toFixed(1)}° cut, ${top.powerEstimate}% power).`,
        );
        if (navigateToShots) {
          setActiveScreen('shots');
          if (typeof window !== 'undefined') {
            window.scrollTo({ top: 0, behavior: 'smooth' });
          }
        } else if (typeof window !== 'undefined' && window.innerWidth < 1024) {
          document.getElementById('board-section-heading')?.scrollIntoView({
            behavior: 'smooth',
            block: 'start',
          });
        }
      }
    } catch (err) {
      const detail =
        err instanceof Error && err.message
          ? err.message
          : 'An unexpected error occurred while calculating shot directions.';
      setErrorMessage(`Could not calculate aim: ${detail}`);
      setStatusMessage(null);
    } finally {
      setIsCalculating(false);
    }
  }, [
    isCalculating,
    isDetecting,
    isLoadingImage,
    pieces,
    pockets,
    boardBounds,
    boardImage,
    activeGeometry,
    detectionEngine,
    includeBankShots,
    runAimCalculation,
    waitNextPaint,
  ]);

  const handleMovePiece = useCallback(
    (pieceId: string, position: Point2D) => {
      if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return;
      const updated = pieces.map((piece) =>
        piece.id === pieceId ? { ...piece, position, verified: true } : piece,
      );
      setPieces(updated);
      if (shots.length > 0 || activeScreen === 'shots') {
        try {
          const recalculated = runAimCalculation(updated, includeBankShots, activeGeometry);
          setShots(recalculated);
          setSelectedShotId((current) =>
            recalculated.some((s) => s.id === current) ? current : recalculated[0]?.id ?? null,
          );
          if (recalculated.length > 0) setErrorMessage(null);
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : 'Failed to update shot trajectories.');
        }
      }
    },
    [pieces, shots.length, activeScreen, includeBankShots, activeGeometry, runAimCalculation],
  );

  const handleMovePocket = useCallback(
    (pocketId: PocketId, position: Point2D) => {
      if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return;
      const updated = pockets.map((p) =>
        p.id === pocketId ? { ...p, position, source: 'manual' as const, confidence: 1 } : p,
      );
      setPockets(updated);
      if (shots.length > 0 || activeScreen === 'shots') {
        try {
          const nextGeo = createBoardGeometryFromDetections(updated, boardBounds);
          const recalculated = runAimCalculation(pieces, includeBankShots, nextGeo);
          setShots(recalculated);
          setSelectedShotId((current) =>
            recalculated.some((s) => s.id === current) ? current : recalculated[0]?.id ?? null,
          );
          if (recalculated.length > 0) setErrorMessage(null);
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : 'Failed to recalculate shots for pocket move.');
        }
      }
    },
    [pockets, shots.length, activeScreen, boardBounds, pieces, includeBankShots, runAimCalculation],
  );

  const handleAddPieceAt = useCallback(
    (position: Point2D, type: PieceType) => {
      if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return;
      const bounds = activeGeometry.bounds;
      const clampedPosition: Point2D = {
        x: Math.round(Math.max((bounds?.minX ?? activeGeometry.minBound) + 1.5, Math.min((bounds?.maxX ?? activeGeometry.maxBound) - 1.5, position.x)) * 10) / 10,
        y: Math.round(Math.max((bounds?.minY ?? activeGeometry.minBound) + 1.5, Math.min((bounds?.maxY ?? activeGeometry.maxBound) - 1.5, position.y)) * 10) / 10,
      };
      const existingOfType = pieces.filter((p) => p.type === type).length;
      const base = type === 'striker' ? pieces.filter((p) => p.type !== 'striker') : pieces;
      const newPiece: BoardPiece = {
        id: `manual-${type}-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        label: createPieceLabel(type, existingOfType + 1),
        type,
        position: clampedPosition,
        radius:
          type === 'striker'
            ? STANDARD_BOARD_GEOMETRY.strikerRadius
            : STANDARD_BOARD_GEOMETRY.coinRadius,
        source: 'manual',
        verified: true,
        classificationNote: type === 'striker' ? 'Manually placed striker centre' : undefined,
      };
      const next = relabelPieces([...base, newPiece]);
      setPieces(next);
      setSelectedPieceId(newPiece.id);
      if (type === 'striker') {
        setPlacementTool(null);
        setErrorMessage(null);
      }
      if (shots.length > 0 || (activeScreen === 'shots' && next.some((p) => p.type === 'striker'))) {
        try {
          const recalculated = runAimCalculation(next, includeBankShots, activeGeometry);
          setShots(recalculated);
          setSelectedShotId((current) =>
            recalculated.some((s) => s.id === current) ? current : recalculated[0]?.id ?? null,
          );
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : 'Failed to recalculate shots.');
        }
      }
      setStatusMessage(
        type === 'striker'
          ? `Striker saved at (${clampedPosition.x.toFixed(1)}, ${clampedPosition.y.toFixed(1)}). Calculate Aim is now enabled.`
          : `Placed ${getTypeTextLabel(type)} at (${clampedPosition.x.toFixed(1)}, ${clampedPosition.y.toFixed(1)}).`,
      );
    },
    [pieces, shots.length, activeScreen, includeBankShots, activeGeometry, runAimCalculation],
  );

  const handleUpdatePieceType = useCallback(
    (id: string, nextType: PieceType) => {
      const target = pieces.find((p) => p.id === id);
      if (!target) return;

      // Ensure only one active striker exists when reclassifying a disc as Striker
      const updated = pieces.map((p) => {
        if (p.id === id) {
          return {
            ...p,
            type: nextType,
            verified: true,
            radius:
              nextType === 'striker'
                ? STANDARD_BOARD_GEOMETRY.strikerRadius
                : STANDARD_BOARD_GEOMETRY.coinRadius,
            classificationNote:
              nextType === 'striker'
                ? 'Reclassified as striker'
                : p.classificationNote,
          };
        }
        if (nextType === 'striker' && p.type === 'striker') {
          return {
            ...p,
            type: 'white' as PieceType,
            radius: STANDARD_BOARD_GEOMETRY.coinRadius,
            classificationNote: 'Demoted from striker to white coin',
          };
        }
        return p;
      });
      const next = relabelPieces(updated);
      setPieces(next);
      setSelectedPieceId(id);

      if (nextType === 'striker') {
        setPlacementTool(null);
        setErrorMessage(null);
        setStatusMessage(
          `Reclassified ${target.label} as Striker at (${target.position.x.toFixed(1)}, ${target.position.y.toFixed(1)}). Calculate Aim is now enabled.`,
        );
      } else {
        setStatusMessage(
          `Updated ${target.label} to ${getTypeTextLabel(nextType)} at (${target.position.x.toFixed(1)}, ${target.position.y.toFixed(1)}).`,
        );
      }

      if (shots.length > 0 || activeScreen === 'shots') {
        try {
          const recalculated = runAimCalculation(next, includeBankShots, activeGeometry);
          setShots(recalculated);
          setSelectedShotId((current) =>
            recalculated.some((s) => s.id === current) ? current : recalculated[0]?.id ?? null,
          );
        } catch (err) {
          setErrorMessage(err instanceof Error ? err.message : 'Failed to recalculate shots.');
        }
      }
    },
    [pieces, shots.length, activeScreen, includeBankShots, activeGeometry, runAimCalculation],
  );

  const handleToggleVerifyPiece = useCallback((id: string) => {
    setPieces((prev) =>
      prev.map((p) => (p.id === id ? { ...p, verified: !p.verified } : p)),
    );
  }, []);

  const handleNudgePiece = useCallback(
    (id: string, dx: number, dy: number) => {
      const target = pieces.find((p) => p.id === id);
      if (!target) return;
      const nextPos: Point2D = {
        x: Math.round(Math.max(5, Math.min(95, target.position.x + dx)) * 10) / 10,
        y: Math.round(Math.max(5, Math.min(95, target.position.y + dy)) * 10) / 10,
      };
      handleMovePiece(id, nextPos);
    },
    [pieces, handleMovePiece],
  );

  const handleRemovePiece = useCallback(
    (id: string) => {
      const next = relabelPieces(pieces.filter((p) => p.id !== id));
      setPieces(next);
      if (shots.length > 0) {
        const recalc = runAimCalculation(next, includeBankShots, activeGeometry);
        setShots(recalc);
        setSelectedShotId(recalc[0]?.id ?? null);
      }
      if (selectedPieceId === id) setSelectedPieceId(null);
    },
    [pieces, shots.length, includeBankShots, activeGeometry, runAimCalculation, selectedPieceId],
  );

  const handleClearAllPieces = useCallback(() => {
    setPieces([]);
    setShots([]);
    setSelectedShotId(null);
    setSelectedPieceId(null);
    setDetectionResult(null);
    setErrorMessage(null);
    setStatusMessage('Cleared all piece markers from the board.');
  }, []);

  const handleToggleBankShots = useCallback(
    (value: boolean) => {
      setIncludeBankShots(value);
      if (shots.length > 0 || pieces.some((p) => p.type === 'striker')) {
        const recalc = runAimCalculation(pieces, value, activeGeometry);
        setShots(recalc);
        setSelectedShotId(recalc[0]?.id ?? null);
      }
    },
    [pieces, shots.length, activeGeometry, runAimCalculation],
  );

  const strikerPiece = useMemo(
    () =>
      pieces.find(
        (p) =>
          p.type === 'striker' &&
          p.position &&
          Number.isFinite(p.position.x) &&
          Number.isFinite(p.position.y),
      ) ?? null,
    [pieces],
  );
  const coinPieces = useMemo(
    () =>
      pieces.filter(
        (p) =>
          p.type !== 'striker' &&
          p.position &&
          Number.isFinite(p.position.x) &&
          Number.isFinite(p.position.y),
      ),
    [pieces],
  );
  const validPockets = useMemo(
    () =>
      pockets.filter(
        (p) =>
          p &&
          p.position &&
          Number.isFinite(p.position.x) &&
          Number.isFinite(p.position.y),
      ),
    [pockets],
  );

  const missingDataReason = useMemo(() => {
    if (!boardImage && pieces.length === 0) {
      return 'Upload a board image (or choose a practice board) to begin.';
    }
    if (boardImage && pieces.length === 0) {
      return 'Tap Detect Coins to locate striker, coins, and corner pockets.';
    }
    const missing: string[] = [];
    if (!strikerPiece) {
      missing.push('striker missing (select a disc and tap Reclassify as Striker, or tap Place Striker)');
    }
    if (coinPieces.length === 0) {
      missing.push('no target coins detected (tap Detect Coins or + Add Coin)');
    }
    if (validPockets.length === 0) {
      missing.push('corner pocket coordinates missing');
    }
    return missing.length > 0 ? `Calculate Aim waiting: ${missing.join(' · ')}.` : null;
  }, [boardImage, pieces.length, strikerPiece, coinPieces.length, validPockets.length]);

  const canCalculateAim = Boolean(
    strikerPiece &&
      coinPieces.length > 0 &&
      validPockets.length > 0 &&
      !isLoadingImage &&
      !isDetecting &&
      !isCalculating,
  );

  const counts = useMemo(
    () => ({
      striker: pieces.filter((p) => p.type === 'striker').length,
      queen: pieces.filter((p) => p.type === 'queen').length,
      white: pieces.filter((p) => p.type === 'white').length,
      black: pieces.filter((p) => p.type === 'black').length,
    }),
    [pieces],
  );

  const selectedPiece = pieces.find((p) => p.id === selectedPieceId) ?? null;
  const activeShot = shots.find((s) => s.id === selectedShotId) ?? shots[0] ?? null;

  const handleNavigate = useCallback(
    (nextScreen: AppScreen) => {
      setActiveScreen(nextScreen);
      if (nextScreen === 'shots' && shots.length === 0) {
        const hasStriker = pieces.some((p) => p.type === 'striker');
        const hasCoins = pieces.some((p) => p.type !== 'striker');
        if (hasStriker && hasCoins) {
          try {
            const calculated = runAimCalculation(pieces, includeBankShots, activeGeometry);
            setShots(calculated);
            setSelectedShotId(calculated[0]?.id ?? null);
            if (calculated.length === 0) {
              setErrorMessage('No valid shot candidates found for the current striker position. Slide the striker or tap Recalculate.');
            } else {
              const top = calculated[0];
              setErrorMessage(null);
              setStatusMessage(
                `Calculated ${calculated.length} shot option${calculated.length === 1 ? '' : 's'}. Top shot: ${top.targetLabel} to ${top.pocketLabel} (${top.cutAngleDeg.toFixed(1)}° cut).`,
              );
            }
          } catch (err) {
            setErrorMessage(err instanceof Error ? err.message : 'Could not calculate shots.');
          }
        }
      }
    },
    [shots.length, pieces, includeBankShots, activeGeometry, runAimCalculation],
  );

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/*"
        onChange={handleFileInputChange}
        tabIndex={-1}
        className="sr-only"
        aria-label="Upload carrom board image"
      />

      <NavigationChrome
        activeScreen={activeScreen}
        onNavigate={handleNavigate}
        onTriggerUpload={triggerFilePicker}
      >
        {activeScreen === 'home' && (
          <div className="space-y-6">
            {/* Compact Hero Action Row */}
            <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#1F4A3A] pb-5">
              <div>
                <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F5F2E8]">
                  Carrom AI Assistant
                </h1>
                <p className="mt-1 text-sm text-[#9BB5A8]">
                  Detect individual black and white coins, separate the striker, locate all four corner pockets, and predict shot directions.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={triggerFilePicker}
                  disabled={isLoadingImage}
                  className="inline-flex items-center justify-center gap-2 px-4 min-h-[46px] rounded-lg bg-[#D99B3C] hover:bg-[#E5AA4C] disabled:opacity-80 text-[#081C15] text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer touch-manipulation disabled:cursor-wait"
                >
                  {isLoadingImage ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Upload className="w-4 h-4" />
                  )}
                  {isLoadingImage ? 'Loading...' : 'Upload Board Image'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleDetectCoins()}
                  disabled={!boardImage || isDetecting || isLoadingImage}
                  className="inline-flex items-center justify-center gap-2 px-4 min-h-[46px] rounded-lg bg-[#133327] hover:bg-[#1B4434] disabled:bg-[#0E281F] disabled:text-[#739083] border border-[#1F4A3A] text-[#F5F2E8] text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer touch-manipulation disabled:cursor-not-allowed"
                >
                  {isDetecting ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#D99B3C]" />
                  ) : (
                    <ScanSearch className="w-4 h-4" />
                  )}
                  {isDetecting ? 'Analyzing...' : 'Detect Coins'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCalculateAim(true)}
                  disabled={!canCalculateAim}
                  className={`inline-flex items-center justify-center gap-2 px-4 min-h-[46px] rounded-lg border text-sm font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer touch-manipulation active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-55 ${
                    canCalculateAim
                      ? 'bg-[#D99B3C] hover:bg-[#E5AA4C] border-[#D99B3C] text-[#081C15]'
                      : 'bg-[#0E281F] border-[#1F4A3A] text-[#739083]'
                  }`}
                >
                  {isCalculating ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#D99B3C]" />
                  ) : (
                    <Crosshair className="w-4 h-4" />
                  )}
                  {isCalculating ? 'Calculating...' : 'Calculate Aim'}
                </button>
              </div>
            </section>

            {/* Always-visible readiness line on mobile & desktop explaining button state */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs -mt-2">
              <p className={`tabular-nums ${canCalculateAim ? 'text-[#7DE2B8]' : 'text-[#9BB5A8]'}`}>
                {canCalculateAim && strikerPiece
                  ? `Ready to calculate: striker (${strikerPiece.position.x.toFixed(1)}, ${strikerPiece.position.y.toFixed(1)}) · ${coinPieces.length} coin${coinPieces.length === 1 ? '' : 's'} · ${validPockets.length} pockets`
                  : missingDataReason}
              </p>
              {!strikerPiece && boardImage && (
                <button
                  type="button"
                  onClick={() => {
                    setPlacementTool('striker');
                    setErrorMessage(null);
                    setStatusMessage('Tap anywhere on the board to set the striker centre coordinates.');
                  }}
                  className="inline-flex items-center gap-1 px-2.5 min-h-[32px] rounded-md border border-[#D99B3C] bg-[#D99B3C]/15 hover:bg-[#D99B3C] text-[#F5D592] hover:text-[#081C15] font-semibold transition-colors cursor-pointer touch-manipulation whitespace-nowrap"
                >
                  <Crosshair className="w-3 h-3" />
                  Place Striker
                </button>
              )}
            </div>

            {/* Feedback Banner */}
            {(errorMessage || statusMessage || isLoadingImage || isDetecting || isCalculating) && (
              <div
                role={errorMessage ? 'alert' : 'status'}
                aria-live="polite"
                className={`rounded-lg px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-3 border ${
                  errorMessage
                    ? 'bg-[#3A1616] border-[#E04848]/50 text-[#FFE4E4]'
                    : 'bg-[#0E281F] border-[#1F4A3A] text-[#D8E5DE]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  {errorMessage && <AlertCircle className="w-4 h-4 text-[#E04848] shrink-0" />}
                  {!errorMessage && (isLoadingImage || isDetecting || isCalculating) && (
                    <Loader2 className="w-4 h-4 animate-spin text-[#D99B3C] shrink-0" />
                  )}
                  <span className="leading-snug break-words">{errorMessage ?? statusMessage}</span>
                </div>
                {errorMessage && detectionFallbackAvailable && boardImage && (
                  <button
                    type="button"
                    onClick={() => {
                      setDetectionEngine('local');
                      setDetectionFallbackAvailable(false);
                      void handleDetectCoins('local');
                    }}
                    disabled={isDetecting || isLoadingImage}
                    className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-md border border-[#D99B3C] bg-[#D99B3C] hover:bg-[#E5AA4C] text-[#081C15] text-xs font-semibold whitespace-nowrap cursor-pointer touch-manipulation shrink-0 disabled:opacity-60"
                  >
                    Use Local CV
                  </button>
                )}
              </div>
            )}

            {/* Main 2-Column Workspace */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Carrom Board Image & Quick Correction Column */}
              <section className="lg:col-span-7 space-y-3" aria-labelledby="board-section-heading">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <h2 id="board-section-heading" className="text-base font-semibold text-[#F5F2E8]">
                      Carrom Board
                    </h2>
                    {boardImage && (
                      <span className="text-xs text-[#9BB5A8] truncate max-w-[210px] tabular-nums">
                        {boardImage.name} · {boardImage.width}×{boardImage.height}
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <div
                      className="inline-flex items-center rounded-md border border-[#1F4A3A] bg-[#0B241B] p-0.5"
                      role="group"
                      aria-label="Coin detection engine"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setDetectionEngine('gemini');
                          setDetectionFallbackAvailable(false);
                        }}
                        className={`px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          detectionEngine === 'gemini'
                            ? 'bg-[#1B4434] text-[#7DE2B8]'
                            : 'text-[#9BB5A8] hover:text-[#F5F2E8]'
                        }`}
                      >
                        Gemini Vision
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setDetectionEngine('local');
                          setDetectionFallbackAvailable(false);
                        }}
                        className={`px-2 py-1 rounded text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          detectionEngine === 'local'
                            ? 'bg-[#1B4434] text-[#F5D592]'
                            : 'text-[#9BB5A8] hover:text-[#F5F2E8]'
                        }`}
                      >
                        Local CV
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowGuides((v) => !v)}
                      className={`inline-flex items-center gap-1.5 font-medium whitespace-nowrap cursor-pointer transition-colors ${
                        showGuides ? 'text-[#7DE2B8]' : 'text-[#9BB5A8] hover:text-[#F5F2E8]'
                      }`}
                    >
                      <Eye className="w-3.5 h-3.5" />
                      {showGuides ? 'Pockets & Guides' : 'Guides Off'}
                    </button>
                    {shots.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setShowAllVectors((v) => !v)}
                        className={`font-medium whitespace-nowrap cursor-pointer transition-colors ${
                          showAllVectors ? 'text-[#D99B3C]' : 'text-[#9BB5A8] hover:text-[#F5F2E8]'
                        }`}
                      >
                        {showAllVectors ? 'All Vectors' : 'Top Vector'}
                      </button>
                    )}
                  </div>
                </div>

                {/* Quick Practice Board Selector Row */}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="text-[#9BB5A8]">Practice boards:</span>
                  {PRACTICE_BOARDS.map((board) => {
                    const active = boardImage?.name === board.fileName;
                    return (
                      <button
                        key={board.id}
                        type="button"
                        onClick={() => handleLoadPracticeBoard(board)}
                        className={`px-2.5 min-h-[32px] rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                          active
                            ? 'bg-[#1B4434] border-[#D99B3C] text-[#F5F2E8] font-medium'
                            : 'bg-[#0E281F] border-[#1F4A3A] text-[#9BB5A8] hover:text-[#F5F2E8] hover:bg-[#133327]'
                        }`}
                      >
                        {board.label}
                      </button>
                    );
                  })}
                  <div className="ml-auto flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        const activating = placementTool !== 'striker';
                        setPlacementTool(activating ? 'striker' : null);
                        if (activating) {
                          setErrorMessage(null);
                          setStatusMessage('Tap anywhere on the board to set the striker centre coordinates.');
                        }
                      }}
                      className={`px-2.5 min-h-[34px] rounded-md border text-xs font-semibold whitespace-nowrap cursor-pointer touch-manipulation transition-colors ${
                        placementTool === 'striker'
                          ? 'bg-[#D99B3C] border-[#D99B3C] text-[#081C15]'
                          : !strikerPiece && boardImage
                            ? 'bg-[#D99B3C]/18 border-[#D99B3C] text-[#F5D592] hover:bg-[#D99B3C] hover:text-[#081C15]'
                            : 'bg-[#0E281F] border-[#D99B3C]/50 text-[#F5D592] hover:bg-[#133327]'
                      }`}
                    >
                      {placementTool === 'striker' ? 'Cancel Striker' : strikerPiece ? 'Move Striker' : 'Place Striker'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPlacementTool((curr) => (curr === 'white' ? null : 'white'));
                        if (placementTool !== 'white') {
                          setStatusMessage('Tap anywhere on the board to add a missing White coin, or switch type in the correction bar.');
                        }
                      }}
                      className="text-[#9BB5A8] hover:text-[#F5F2E8] font-medium whitespace-nowrap cursor-pointer"
                    >
                      {placementTool === 'white' ? 'Done' : '+ Add Coin'}
                    </button>
                  </div>
                </div>

                <BoardCanvas
                  boardImage={boardImage}
                  pieces={pieces}
                  pockets={pockets}
                  geometry={activeGeometry}
                  shots={shots}
                  selectedShotId={activeShot?.id ?? null}
                  selectedPieceId={selectedPieceId}
                  showGuides={showGuides}
                  showAllVectors={showAllVectors}
                  placementTool={placementTool}
                  onMovePiece={handleMovePiece}
                  onMovePocket={handleMovePocket}
                  onSelectPiece={setSelectedPieceId}
                  onSelectShot={setSelectedShotId}
                  onAddPieceAt={handleAddPieceAt}
                  onUploadFile={(file) => void handleLoadImageFile(file)}
                  onTriggerUpload={triggerFilePicker}
                  onImageError={(msg) => setErrorMessage(msg)}
                  isLoading={isLoadingImage || isDetecting}
                  loadingLabel={
                    isLoadingImage
                      ? 'Loading and resizing image...'
                      : detectionEngine === 'gemini'
                        ? 'Analyzing with Gemini Vision...'
                        : 'Analyzing board objects locally...'
                  }
                />

                {/* Inline Quick Manual Correction Bar when an object is selected */}
                {selectedPiece && (
                  <div className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#F5F2E8] flex items-center gap-2">
                          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${getTypeDotClass(selectedPiece.type)}`} />
                          {selectedPiece.label}
                          <span className="font-mono text-xs font-normal text-[#9BB5A8] tabular-nums">
                            ({selectedPiece.position.x.toFixed(1)}, {selectedPiece.position.y.toFixed(1)})
                          </span>
                        </p>
                        <p className="text-[11px] text-[#9BB5A8] tabular-nums">
                          {selectedPiece.verified
                            ? 'Manually verified or adjusted'
                            : selectedPiece.confidence
                              ? `Confidence: ${Math.round(selectedPiece.confidence * 100)}%`
                              : 'Manually placed'}
                          {selectedPiece.classificationNote ? ` · ${selectedPiece.classificationNote}` : ''}
                        </p>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleToggleVerifyPiece(selectedPiece.id)}
                          className={`inline-flex items-center gap-1 px-2.5 min-h-[34px] rounded-md text-xs font-medium border transition-colors cursor-pointer ${
                            selectedPiece.verified
                              ? 'bg-[#7DE2B8]/15 border-[#7DE2B8]/60 text-[#7DE2B8]'
                              : 'border-[#1F4A3A] text-[#F5F2E8] hover:bg-[#133327]'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" />
                          {selectedPiece.verified ? 'Verified' : 'Verify'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemovePiece(selectedPiece.id)}
                          aria-label={`Remove ${selectedPiece.label}`}
                          className="inline-flex items-center gap-1 px-2.5 min-h-[34px] rounded-md border border-[#1F4A3A] text-xs text-[#9BB5A8] hover:text-[#E04848] hover:border-[#E04848]/40 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Remove
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#1F4A3A]/70">
                      {/* Prominent Reclassify as Striker + type switcher */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        {selectedPiece.type !== 'striker' && (
                          <button
                            type="button"
                            onClick={() => handleUpdatePieceType(selectedPiece.id, 'striker')}
                            className="inline-flex items-center gap-1.5 px-3 min-h-[38px] rounded-md bg-[#D99B3C] hover:bg-[#E5AA4C] text-[#081C15] text-xs font-semibold transition-colors cursor-pointer touch-manipulation"
                          >
                            <Crosshair className="w-3.5 h-3.5" />
                            Reclassify as Striker
                          </button>
                        )}
                        <div className="flex flex-wrap items-center gap-1">
                          {(['striker', 'queen', 'white', 'black'] as PieceType[]).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => handleUpdatePieceType(selectedPiece.id, t)}
                              className={`px-2.5 min-h-[36px] rounded-md text-xs font-medium transition-colors cursor-pointer touch-manipulation ${
                                selectedPiece.type === t
                                  ? 'bg-[#D99B3C] text-[#081C15] font-semibold'
                                  : 'bg-[#0B241B] text-[#9BB5A8] hover:text-[#F5F2E8]'
                              }`}
                            >
                              {getTypeTextLabel(t)}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Precision Nudge Controls */}
                      <div className="flex items-center gap-1" aria-label="Nudge object center">
                        <span className="text-[11px] text-[#9BB5A8] mr-1">Nudge:</span>
                        <button
                          type="button"
                          onClick={() => handleNudgePiece(selectedPiece.id, -0.5, 0)}
                          aria-label="Nudge left"
                          className="min-w-[34px] min-h-[34px] rounded-md bg-[#0B241B] border border-[#1F4A3A] hover:bg-[#133327] flex items-center justify-center cursor-pointer"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleNudgePiece(selectedPiece.id, 0, -0.5)}
                          aria-label="Nudge up"
                          className="min-w-[34px] min-h-[34px] rounded-md bg-[#0B241B] border border-[#1F4A3A] hover:bg-[#133327] flex items-center justify-center cursor-pointer"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleNudgePiece(selectedPiece.id, 0, 0.5)}
                          aria-label="Nudge down"
                          className="min-w-[34px] min-h-[34px] rounded-md bg-[#0B241B] border border-[#1F4A3A] hover:bg-[#133327] flex items-center justify-center cursor-pointer"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleNudgePiece(selectedPiece.id, 0.5, 0)}
                          aria-label="Nudge right"
                          className="min-w-[34px] min-h-[34px] rounded-md bg-[#0B241B] border border-[#1F4A3A] hover:bg-[#133327] flex items-center justify-center cursor-pointer"
                        >
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <p className="text-xs text-[#9BB5A8]">
                  Drag any coin, striker, or corner pocket ring (TL/TR/BL/BR) on the board to manually adjust center coordinates.
                </p>
              </section>

              {/* Right Column: Predicted Shot Directions + Detected Striker, Pockets & Coins */}
              <div className="lg:col-span-5 space-y-6">
                {/* Predicted Shot Directions */}
                <section
                  aria-labelledby="shots-section-heading"
                  className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] overflow-hidden"
                >
                  <div className="px-4 py-3.5 border-b border-[#1F4A3A] flex items-center justify-between gap-3">
                    <div>
                      <h2 id="shots-section-heading" className="text-base font-semibold text-[#F5F2E8]">
                        Predicted Shot Directions
                      </h2>
                      <p className="text-xs text-[#9BB5A8] tabular-nums">
                        {shots.length > 0
                          ? `${shots.length} candidate${shots.length === 1 ? '' : 's'} · ${shots.filter((s) => s.clearPath).length} unobstructed`
                          : 'Awaiting aim calculation'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleNavigate('shots')}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#D99B3C] hover:text-[#E5AA4C] whitespace-nowrap cursor-pointer"
                    >
                      Full View
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {shots.length === 0 ? (
                    <div className="px-5 py-6 text-center space-y-2.5">
                      <p className="text-sm text-[#9BB5A8]">
                        {!strikerPiece && pieces.length > 0
                          ? 'No striker selected yet. Select a detected disc and tap Reclassify as Striker, or tap Place Striker.'
                          : pieces.length >= 2 && strikerPiece
                            ? 'Ready to predict trajectories using the detected pocket centers.'
                            : 'Load a board photo, detect objects, select or place a striker, then tap Calculate Aim.'}
                      </p>
                      <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                        {!strikerPiece && (
                          <button
                            type="button"
                            onClick={() => {
                              setPlacementTool('striker');
                              setErrorMessage(null);
                              setStatusMessage('Tap anywhere on the board to set the striker centre coordinates.');
                            }}
                            className="inline-flex items-center gap-1.5 px-4 min-h-[42px] rounded-lg border border-[#D99B3C] bg-[#D99B3C]/15 hover:bg-[#D99B3C] text-[#F5D592] hover:text-[#081C15] text-xs font-semibold transition-colors cursor-pointer touch-manipulation"
                          >
                            <Crosshair className="w-3.5 h-3.5" />
                            Place Striker
                          </button>
                        )}
                        {pieces.length >= 2 && (
                          <button
                            type="button"
                            onClick={() => void handleCalculateAim(true)}
                            disabled={!canCalculateAim}
                            className="inline-flex items-center gap-1.5 px-4 min-h-[42px] rounded-lg bg-[#D99B3C] hover:bg-[#E5AA4C] disabled:bg-[#133327] disabled:text-[#739083] disabled:border disabled:border-[#1F4A3A] text-[#081C15] text-xs font-semibold transition-all cursor-pointer touch-manipulation active:scale-[0.98] disabled:cursor-not-allowed"
                          >
                            {isCalculating ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Crosshair className="w-3.5 h-3.5" />
                            )}
                            {isCalculating ? 'Calculating...' : 'Calculate Aim'}
                          </button>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div>
                      {activeShot && (
                        <div className="px-4 py-3.5 bg-[#133327]/70 border-b border-[#1F4A3A] space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-[#F5F2E8] truncate">
                                {activeShot.targetLabel} to {activeShot.pocketLabel}
                              </p>
                              <p className="mt-0.5 text-xs text-[#9BB5A8]">
                                {activeShot.kind === 'direct'
                                  ? 'Direct shot'
                                  : `Bank shot · ${activeShot.cushion} cushion`}
                                {' · '}
                                {activeShot.clearPath
                                  ? 'Clear line'
                                  : `${activeShot.blockedByCount} blocker${activeShot.blockedByCount === 1 ? '' : 's'}`}
                              </p>
                            </div>
                            <span className="text-xs font-semibold text-[#D99B3C] whitespace-nowrap">
                              {activeShot.difficulty}
                            </span>
                          </div>
                          <div className="grid grid-cols-3 gap-3 tabular-nums">
                            <div>
                              <p className="text-[11px] text-[#9BB5A8]">Cut Angle</p>
                              <p className="font-mono text-sm font-semibold text-[#F5F2E8]">
                                {activeShot.cutAngleDeg.toFixed(1)}°
                              </p>
                            </div>
                            <div>
                              <p className="text-[11px] text-[#9BB5A8]">Heading</p>
                              <p className="font-mono text-sm font-semibold text-[#F5F2E8]">
                                {activeShot.aimAngleDeg.toFixed(1)}°
                              </p>
                            </div>
                            <div>
                              <p className="text-[11px] text-[#9BB5A8]">Est. Power</p>
                              <p className="font-mono text-sm font-semibold text-[#F5F2E8]">
                                {activeShot.powerEstimate}%
                              </p>
                            </div>
                          </div>
                        </div>
                      )}

                      <ul className="divide-y divide-[#1F4A3A]/70 max-h-[180px] overflow-y-auto">
                        {shots.slice(0, 5).map((shot, idx) => {
                          const isSelected = shot.id === activeShot?.id;
                          return (
                            <li key={shot.id}>
                              <button
                                type="button"
                                onClick={() => setSelectedShotId(shot.id)}
                                className={`w-full px-4 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                                  isSelected ? 'bg-[#1B4434]/65' : 'hover:bg-[#133327]'
                                }`}
                              >
                                <div className="min-w-0">
                                  <p className="text-xs font-medium text-[#F5F2E8] truncate">
                                    {idx + 1}. {shot.targetLabel} to {shot.pocketLabel}
                                  </p>
                                  <p className="mt-0.5 text-[11px] text-[#9BB5A8] tabular-nums">
                                    {shot.kind === 'direct' ? 'Direct' : `Bank (${shot.cushion})`} · {shot.cutAngleDeg.toFixed(1)}° cut
                                  </p>
                                </div>
                                <span className="font-mono text-xs text-[#9BB5A8] shrink-0 tabular-nums">
                                  {shot.powerEstimate}%
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}
                </section>

                {/* Detected Striker, Four Corner Pockets, and Individual Coins */}
                <section
                  aria-labelledby="positions-section-heading"
                  className="rounded-xl border border-[#1F4A3A] bg-[#0E281F] overflow-hidden"
                >
                  <div className="px-4 py-3.5 border-b border-[#1F4A3A] flex items-center justify-between gap-3">
                    <div>
                      <h2 id="positions-section-heading" className="text-base font-semibold text-[#F5F2E8]">
                        Detected Objects
                      </h2>
                      <p className="text-xs text-[#9BB5A8] tabular-nums">
                        Striker: {counts.striker} · Q: {counts.queen} · W: {counts.white} · B: {counts.black}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActiveScreen('positions')}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#D99B3C] hover:text-[#E5AA4C] whitespace-nowrap cursor-pointer"
                    >
                      Edit All
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Separate Striker Row */}
                  <div
                    className={`px-4 py-3 border-b border-[#1F4A3A] flex items-center justify-between gap-3 transition-colors ${
                      strikerPiece && selectedPieceId === strikerPiece.id
                        ? 'bg-[#D99B3C]/18 border-l-2 border-l-[#D99B3C]'
                        : strikerPiece
                          ? 'bg-[#133327]/50'
                          : 'bg-[#2C1F10]/45'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (strikerPiece) {
                          setSelectedPieceId(strikerPiece.id);
                        } else {
                          setPlacementTool('striker');
                          setErrorMessage(null);
                          setStatusMessage('Tap anywhere on the board to set the striker centre coordinates.');
                        }
                      }}
                      className="w-full flex items-center justify-between gap-3 text-left cursor-pointer touch-manipulation"
                    >
                      <span className="inline-flex items-center gap-2 text-xs font-semibold text-[#F5F2E8]">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#D99B3C] shrink-0" />
                        Striker (Separated)
                      </span>
                      {strikerPiece ? (
                        <span className="font-mono text-xs text-[#F5D592] tabular-nums">
                          ({strikerPiece.position.x.toFixed(1)}, {strikerPiece.position.y.toFixed(1)})
                          {' · '}
                          {strikerPiece.verified
                            ? 'Verified'
                            : strikerPiece.confidence
                              ? `${Math.round(strikerPiece.confidence * 100)}%`
                              : 'Manual'}
                        </span>
                      ) : (
                        <span className="text-xs font-semibold text-[#D99B3C]">
                          Tap to Place Striker
                        </span>
                      )}
                    </button>
                  </div>

                  {/* Four Corner Pockets Grid */}
                  <div className="px-4 py-3 border-b border-[#1F4A3A] space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-[#9BB5A8]">
                      <span>Corner Pockets (center X, Y)</span>
                      <span className="tabular-nums">
                        {pockets.filter((p) => p.source === 'detected').length}/4 detected
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2 tabular-nums">
                      {pockets.map((pocket) => (
                        <div
                          key={pocket.id}
                          className="rounded-md bg-[#0B241B] border border-[#1F4A3A]/80 px-2.5 py-1.5 flex items-center justify-between gap-1 text-[11px]"
                        >
                          <span className="font-semibold text-[#7DE2B8]">{pocket.shortLabel}</span>
                          <span className="font-mono text-[#F5F2E8]">
                            {pocket.position.x.toFixed(1)}, {pocket.position.y.toFixed(1)}
                          </span>
                          <span className="text-[#9BB5A8]">
                            {pocket.source === 'detected'
                              ? `${Math.round(pocket.confidence * 100)}%`
                              : pocket.source === 'manual'
                                ? 'Man'
                                : 'Def'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Individual Coins Table */}
                  {coinPieces.length === 0 ? (
                    <div className="px-5 py-6 text-center">
                      <p className="text-sm text-[#9BB5A8]">
                        {boardImage
                          ? 'Click Detect Coins to identify black/white coins and the queen.'
                          : 'No coin coordinates available yet.'}
                      </p>
                    </div>
                  ) : (
                    <div className="max-h-[250px] overflow-y-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="sticky top-0 bg-[#0E281F] border-b border-[#1F4A3A] text-[#9BB5A8]">
                          <tr>
                            <th className="py-2 px-4 font-medium">Coin</th>
                            <th className="py-2 px-2 font-medium text-right">Center (X, Y)</th>
                            <th className="py-2 px-4 font-medium text-right">Conf.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#1F4A3A]/70 tabular-nums">
                          {coinPieces.map((piece) => {
                            const selected = selectedPieceId === piece.id;
                            return (
                              <tr
                                key={piece.id}
                                onClick={() => setSelectedPieceId(piece.id)}
                                className={`cursor-pointer transition-colors ${
                                  selected ? 'bg-[#1B4434]/65' : 'hover:bg-[#133327]'
                                }`}
                              >
                                <td className="py-2 px-4 font-medium text-[#F5F2E8]">
                                  <span className="inline-flex items-center gap-2">
                                    <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${getTypeDotClass(piece.type)}`} />
                                    {piece.label}
                                  </span>
                                </td>
                                <td className="py-2 px-2 text-right font-mono text-[#F5F2E8]">
                                  {piece.position.x.toFixed(1)}, {piece.position.y.toFixed(1)}
                                </td>
                                <td className="py-2 px-4 text-right font-mono">
                                  <span className={piece.verified ? 'text-[#7DE2B8]' : 'text-[#9BB5A8]'}>
                                    {piece.verified
                                      ? '✓'
                                      : piece.confidence
                                        ? `${Math.round(piece.confidence * 100)}%`
                                        : 'Man'}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {detectionResult && (
                    <div className="px-4 py-2.5 border-t border-[#1F4A3A] text-[11px] text-[#9BB5A8] flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {detectionResult.methodName}
                        {' · '}
                        {detectionResult.surfaceType === 'dark-felt' ? 'Dark felt board' : 'Light wood board'}
                        {' · '}
                        {detectionResult.rejectedMarkingsCount} markings ignored
                      </span>
                      <span className="tabular-nums">
                        {detectionResult.coins.length} coins
                      </span>
                    </div>
                  )}
                </section>
              </div>
            </div>
          </div>
        )}

        {activeScreen === 'positions' && (
          <div className="space-y-5">
            {(errorMessage || statusMessage || isLoadingImage || isDetecting || isCalculating) && (
              <div
                role={errorMessage ? 'alert' : 'status'}
                aria-live="polite"
                className={`rounded-lg px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-3 border ${
                  errorMessage
                    ? 'bg-[#3A1616] border-[#E04848]/50 text-[#FFE4E4]'
                    : 'bg-[#0E281F] border-[#1F4A3A] text-[#D8E5DE]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  {errorMessage && <AlertCircle className="w-4 h-4 text-[#E04848] shrink-0" />}
                  {!errorMessage && (isLoadingImage || isDetecting || isCalculating) && (
                    <Loader2 className="w-4 h-4 animate-spin text-[#D99B3C] shrink-0" />
                  )}
                  <span className="leading-snug break-words">{errorMessage ?? statusMessage}</span>
                </div>
                {errorMessage && detectionFallbackAvailable && boardImage && (
                  <button
                    type="button"
                    onClick={() => {
                      setDetectionEngine('local');
                      setDetectionFallbackAvailable(false);
                      void handleDetectCoins('local');
                    }}
                    disabled={isDetecting || isLoadingImage}
                    className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-md border border-[#D99B3C] bg-[#D99B3C] hover:bg-[#E5AA4C] text-[#081C15] text-xs font-semibold whitespace-nowrap cursor-pointer touch-manipulation shrink-0 disabled:opacity-60"
                  >
                    Use Local CV
                  </button>
                )}
              </div>
            )}
            <PositionsView
              boardImage={boardImage}
              pieces={pieces}
              pockets={pockets}
              geometry={activeGeometry}
              selectedPieceId={selectedPieceId}
              placementTool={placementTool}
              showGuides={showGuides}
              isCalculating={isCalculating}
              canCalculateAim={canCalculateAim}
              missingDataReason={missingDataReason}
              onSetPlacementTool={setPlacementTool}
              onSelectPiece={setSelectedPieceId}
              onMovePiece={handleMovePiece}
              onMovePocket={handleMovePocket}
              onAddPieceAt={handleAddPieceAt}
              onUpdatePieceType={handleUpdatePieceType}
              onToggleVerifyPiece={handleToggleVerifyPiece}
              onRemovePiece={handleRemovePiece}
              onClearAll={handleClearAllPieces}
              onCalculateAndViewShots={() => void handleCalculateAim(true)}
            />
          </div>
        )}

        {activeScreen === 'shots' && (
          <div className="space-y-5">
            {(errorMessage || statusMessage || isLoadingImage || isDetecting || isCalculating) && (
              <div
                role={errorMessage ? 'alert' : 'status'}
                aria-live="polite"
                className={`rounded-lg px-4 py-3 text-sm flex flex-wrap items-center justify-between gap-3 border ${
                  errorMessage
                    ? 'bg-[#3A1616] border-[#E04848]/50 text-[#FFE4E4]'
                    : 'bg-[#0E281F] border-[#1F4A3A] text-[#D8E5DE]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1">
                  {errorMessage && <AlertCircle className="w-4 h-4 text-[#E04848] shrink-0" />}
                  {!errorMessage && (isLoadingImage || isDetecting || isCalculating) && (
                    <Loader2 className="w-4 h-4 animate-spin text-[#D99B3C] shrink-0" />
                  )}
                  <span className="leading-snug break-words">{errorMessage ?? statusMessage}</span>
                </div>
                {errorMessage && detectionFallbackAvailable && boardImage && (
                  <button
                    type="button"
                    onClick={() => {
                      setDetectionEngine('local');
                      setDetectionFallbackAvailable(false);
                      void handleDetectCoins('local');
                    }}
                    disabled={isDetecting || isLoadingImage}
                    className="inline-flex items-center gap-1.5 px-3 min-h-[34px] rounded-md border border-[#D99B3C] bg-[#D99B3C] hover:bg-[#E5AA4C] text-[#081C15] text-xs font-semibold whitespace-nowrap cursor-pointer touch-manipulation shrink-0 disabled:opacity-60"
                  >
                    Use Local CV
                  </button>
                )}
              </div>
            )}
            <ShotsView
              key={boardImage?.src ?? 'no-board'}
              boardImage={boardImage}
              pieces={pieces}
              pockets={pockets}
              geometry={activeGeometry}
              shots={shots}
              selectedShotId={selectedShotId}
              showGuides={showGuides}
              includeBankShots={includeBankShots}
              isCalculating={isCalculating}
              onToggleBankShots={handleToggleBankShots}
              onSelectShot={setSelectedShotId}
              onMovePiece={handleMovePiece}
              onMovePocket={handleMovePocket}
              onRecalculate={() => void handleCalculateAim(false)}
            />
          </div>
        )}

        {activeScreen === 'modules' && <ModulesView />}
      </NavigationChrome>
    </>
  );
}
