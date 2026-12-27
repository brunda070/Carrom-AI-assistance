/**
 * Gemini Vision Object Detector (Server-Side Proxy Client)
 *
 * Implements the existing `CoinDetector` interface so it plugs cleanly into
 * the app alongside the local `CanvasCoinDetector` fallback without coupling
 * UI components or the physics engine to any AI SDK.
 *
 * Sends a center-cropped square JPEG matching `BoardCanvas`'s `object-cover`
 * display so returned normalized coordinates (0–100) align 1:1 on portrait,
 * landscape, and square mobile photos.
 */

import {
  BoardGeometry,
  DetectionResult,
  relabelPieces,
  STANDARD_BOARD_GEOMETRY,
} from '../board/types';
import type { CoinDetector } from './coinDetector';
import { buildApiUrl, isNativeMissingApiBaseUrl } from '../../config/api';
import { loadDrawableImage } from './imageLoader';

const GEMINI_IMAGE_SIZE = 1024;
const REQUEST_TIMEOUT_MS = 60000;

async function prepareSquareJpegDataUrl(imageSrc: string): Promise<{
  dataUrl: string;
  width: number;
  height: number;
}> {
  const handle = await loadDrawableImage(imageSrc, 'board image');
  const canvas = document.createElement('canvas');

  try {
    const natW = handle.width;
    const natH = handle.height;
    const side = Math.min(natW, natH);
    if (side <= 0) {
      throw new Error(`Invalid board image dimensions (${natW}×${natH}).`);
    }

    const outSize = Math.min(side, GEMINI_IMAGE_SIZE);
    const sx = (natW - side) / 2;
    const sy = (natH - side) / 2;

    canvas.width = outSize;
    canvas.height = outSize;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Browser canvas 2D context is unavailable for preparing the image.');
    }

    ctx.fillStyle = '#0B241B';
    ctx.fillRect(0, 0, outSize, outSize);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(handle.source, sx, sy, side, side, 0, 0, outSize, outSize);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    if (!dataUrl || !dataUrl.startsWith('data:image/jpeg;base64,')) {
      throw new Error('Failed to encode square board image for Gemini Vision.');
    }

    return { dataUrl, width: natW, height: natH };
  } finally {
    handle.dispose();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export class GeminiVisionCoinDetector implements CoinDetector {
  readonly id = 'gemini-vision-helium-v1';
  readonly displayName = 'Gemini Vision (gemini-helium)';

  async detect(
    imageSrc: string,
    _geometry: BoardGeometry = STANDARD_BOARD_GEOMETRY,
  ): Promise<DetectionResult> {
    if (isNativeMissingApiBaseUrl()) {
      throw new Error(
        'Gemini backend URL is not configured for this Android build. Set VITE_API_BASE_URL to your deployed HTTPS server and rebuild, or tap Use Local CV for offline detection.',
      );
    }

    const prepared = await prepareSquareJpegDataUrl(imageSrc);
    const endpoint = buildApiUrl('/api/detect-board');

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl: prepared.dataUrl,
          imageWidth: prepared.width,
          imageHeight: prepared.height,
        }),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('Gemini Vision request timed out. Check your connection and retry, or switch to Local CV.');
      }
      throw new Error(
        `Could not reach ${endpoint}: ${err instanceof Error ? err.message : 'Network error.'}`,
      );
    } finally {
      window.clearTimeout(timeoutId);
    }

    let payload: Record<string, unknown> = {};
    try {
      payload = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new Error(`Server returned an unreadable response (HTTP ${response.status}).`);
    }

    if (!response.ok) {
      const serverMsg =
        typeof payload.error === 'string' && payload.error.trim().length > 0
          ? payload.error.trim()
          : `Gemini Vision detection failed (HTTP ${response.status}).`;
      throw new Error(serverMsg);
    }

    const rawResult = payload as unknown as DetectionResult;
    if (!Array.isArray(rawResult.pieces) || !Array.isArray(rawResult.pockets)) {
      throw new Error('Gemini Vision response is missing required pieces or pockets data.');
    }

    const relabeled = relabelPieces(rawResult.pieces);
    const striker = relabeled.find((p) => p.type === 'striker') ?? null;
    const coins = relabeled.filter((p) => p.type !== 'striker');

    return {
      ...rawResult,
      pieces: relabeled,
      striker,
      coins,
    };
  }
}

export const geminiCoinDetector: CoinDetector = new GeminiVisionCoinDetector();
