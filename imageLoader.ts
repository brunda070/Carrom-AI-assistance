/**
 * Android Chrome & mobile-safe board image capture, validation, orientation
 * normalization, and resizing module.
 *
 * Key Android Gallery / Chrome fixes:
 * 1. Capture the File's bytes synchronously on user selection (ZERO prior `await`,
 *    ZERO `requestAnimationFrame`, ZERO `file.slice()` pre-reads) so transient
 *    `content://` gallery URI read grants never expire or break mid-read.
 * 2. Keep a pure in-memory `Uint8Array` + RAM `Blob` copy once read — subsequent
 *    format sniffing, decoding, resizing, and coin detection NEVER touch the
 *    original Android `File` handle or expired temporary URL again.
 * 3. Provide a pure-JS chunked Base64 data-URL encoder fallback so decoding works
 *    even when Android WebView/Chrome rejects `FileReader` (`NotReadableError`).
 * 4. Keep `syncObjectUrl` alive strictly as a display fallback when canvas export
 *    fails, returning `ownsObjectUrl` so callers revoke it only after replacement.
 * 5. Never set `crossOrigin = "anonymous"` on `data:`, `blob:`, or same-origin URLs.
 */

export interface PreparedBoardImage {
  /** Self-contained resized JPEG data URL (or active blob URL in direct-display fallback) */
  src: string;
  /** Original filename */
  name: string;
  /** Working image width (px) */
  width: number;
  /** Working image height (px) */
  height: number;
  /** Original decoded width before safe resizing (px) */
  originalWidth: number;
  /** Original decoded height before safe resizing (px) */
  originalHeight: number;
  /** True when the image was safely resized down while preserving aspect ratio */
  wasResized: boolean;
  /** Original file size in bytes */
  fileSizeBytes: number;
  /** Detected or normalized MIME type */
  mimeType: string;
  /** True when `src` is a live `blob:` URL that caller must revoke when replaced/unmounted */
  ownsObjectUrl: boolean;
  /** True if resizing/re-encoding failed and the browser is displaying the original directly */
  usedDirectDisplay?: boolean;
  /** Optional non-fatal warning message when fallback mode was used */
  warning?: string;
}

export interface ImmediateFileCapture {
  file: File;
  /** Created synchronously inside the file-input change handler before any await */
  syncObjectUrl: string | null;
  /** Single atomic byte read started synchronously before any await or slice */
  bytesPromise: Promise<Uint8Array> | null;
}

export interface DrawableImageHandle {
  source: HTMLImageElement | ImageBitmap;
  width: number;
  height: number;
  dispose: () => void;
}

const MAX_DISPLAY_DIM = 1280;
const FALLBACK_DISPLAY_DIM = 800;
const SUPPORTED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
const SUPPORTED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/pjpeg',
  'image/png',
  'image/x-png',
  'image/webp',
]);

function getFileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot === -1 || dot === fileName.length - 1) return '';
  return fileName.slice(dot + 1).trim().toLowerCase();
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Checks whether a File looks like a supported image using MIME type or extension.
 * Lenient when Android pickers supply an empty MIME type or `application/octet-stream`.
 */
export function isLikelyImageFile(file: File): boolean {
  const mime = (file.type || '').trim().toLowerCase();
  if (SUPPORTED_MIME_TYPES.has(mime)) return true;
  if (mime.startsWith('image/')) return true;

  const ext = getFileExtension(file.name || '');
  if (SUPPORTED_EXTENSIONS.has(ext)) return true;

  if (!mime || mime === 'application/octet-stream') return true;
  return false;
}

/**
 * Must be called synchronously inside the `<input type="file">` `onChange` or drop
 * handler — BEFORE any `await`, `setTimeout`, `requestAnimationFrame`, or `file.slice()`.
 */
export function captureFileSynchronously(file: File): ImmediateFileCapture {
  let syncObjectUrl: string | null = null;
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      syncObjectUrl = URL.createObjectURL(file);
    }
  } catch {
    syncObjectUrl = null;
  }

  // Kick off one atomic read of the full file immediately while the Android
  // content:// read grant is guaranteed fresh.
  let bytesPromise: Promise<Uint8Array> | null = null;
  if (typeof file.arrayBuffer === 'function') {
    bytesPromise = file
      .arrayBuffer()
      .then((buf) => new Uint8Array(buf));
    // Prevent unhandled rejection if fallback finishes first
    bytesPromise.catch(() => {});
  } else {
    bytesPromise = readBlobViaFileReaderArrayBuffer(file);
    bytesPromise.catch(() => {});
  }

  return { file, syncObjectUrl, bytesPromise };
}

function readBlobViaFileReaderArrayBuffer(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('FileReader returned unexpected data format.'));
      }
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('FileReader could not read the file.'));
    };
    reader.onabort = () => {
      reject(new Error('Reading the image file was aborted.'));
    };
    reader.readAsArrayBuffer(blob);
  });
}

function readBlobViaFileReaderDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.length > 0) {
        resolve(reader.result);
      } else {
        reject(new Error('FileReader returned empty data.'));
      }
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('FileReader could not read the file.'));
    };
    reader.onabort = () => {
      reject(new Error('Reading the image file was aborted.'));
    };
    reader.readAsDataURL(blob);
  });
}

/**
 * Pure-JS magic-byte inspection over already-read RAM bytes (never calls `file.slice()`).
 */
export function sniffMimeFromBytes(bytes: Uint8Array): string | null {
  if (bytes.length < 4) return null;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  // WebP: RIFF....WEBP
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  // GIF: GIF8
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
    return 'image/gif';
  }
  // HEIC / HEIF / AVIF ISO BMFF box ("ftyp")
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    if (brand.includes('hei') || brand.includes('mif') || brand.includes('msf')) {
      return 'image/heic';
    }
    if (brand.includes('avi')) {
      return 'image/avif';
    }
  }
  return null;
}

function normalizeMimeType(file: File, sniffedMime: string | null): string {
  if (sniffedMime) return sniffedMime;
  const rawMime = (file.type || '').trim().toLowerCase();
  if (rawMime === 'image/jpg' || rawMime === 'image/pjpeg') return 'image/jpeg';
  if (rawMime === 'image/x-png') return 'image/png';
  if (rawMime && rawMime !== 'application/octet-stream') return rawMime;

  const ext = getFileExtension(file.name || '');
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'webp') return 'image/webp';
  return 'unknown';
}

/**
 * Pure-JS chunked Base64 conversion from an in-memory Uint8Array.
 * Bypasses `FileReader` completely for reliable decoding on Android WebView/Chrome.
 */
function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  const CHUNK_SIZE = 0x8000; // 32KB chunks avoid call-stack limits
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    const sub = bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length));
    parts.push(String.fromCharCode.apply(null, Array.from(sub)));
  }
  const safeMime = mimeType && mimeType.startsWith('image/') ? mimeType : 'image/jpeg';
  return `data:${safeMime};base64,${btoa(parts.join(''))}`;
}

function describeError(err: unknown): string {
  if (!err) return 'Unknown error';
  if (err instanceof Error) {
    if (err.name === 'NotReadableError') {
      return 'Permission denied or file could not be read from device storage.';
    }
    if (err.name === 'SecurityError') {
      return 'Browser blocked access to this file due to security restrictions.';
    }
    if (err.name === 'AbortError') {
      return 'File read was cancelled before completing.';
    }
    return err.message ? `${err.name}: ${err.message}` : err.name;
  }
  return String(err);
}

function isCrossOriginHttpUrl(src: string): boolean {
  if (!src || src.startsWith('data:') || src.startsWith('blob:') || src.startsWith('/')) {
    return false;
  }
  try {
    if (typeof window === 'undefined') return false;
    const parsed = new URL(src, window.location.href);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.origin !== window.location.origin;
  } catch {
    return false;
  }
}

/**
 * Loads an HTMLImageElement safely without forcing `crossOrigin` on local `data:`,
 * `blob:`, or same-origin URLs (fixes Android Chrome / WebView CORS load failures).
 */
export function loadHtmlImageSafe(src: string, label = 'board image'): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (isCrossOriginHttpUrl(src)) {
      img.crossOrigin = 'anonymous';
    }

    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      img.onload = null;
      img.onerror = null;
      if (err) {
        reject(err);
      } else {
        resolve(img);
      }
    };

    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (w <= 0 || h <= 0) {
        finish(new Error(`Decoded "${label}" has invalid dimensions (${w}×${h}).`));
        return;
      }
      finish();
    };

    img.onerror = () => {
      const scheme = src.startsWith('blob:')
        ? 'temporary URL'
        : src.startsWith('data:')
          ? 'in-memory image data'
          : 'image URL';
      finish(new Error(`Browser could not decode "${label}" from ${scheme}.`));
    };

    img.src = src;
  });
}

/**
 * Loads a drawable image handle for canvas analysis.
 */
export async function loadDrawableImage(src: string, label = 'board image'): Promise<DrawableImageHandle> {
  if (!src || typeof src !== 'string') {
    throw new Error('No board image source was provided for analysis.');
  }

  let htmlErr: unknown = null;
  try {
    const img = await loadHtmlImageSafe(src, label);
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      dispose: () => {},
    };
  } catch (err) {
    htmlErr = err;
  }

  if (typeof createImageBitmap === 'function' && (src.startsWith('data:') || src.startsWith('blob:') || src.startsWith('/'))) {
    try {
      const response = await fetch(src);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} while loading "${label}".`);
      }
      const blob = await response.blob();
      const bitmap = await decodeBitmapFlexible(blob);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        dispose: () => {
          try {
            bitmap.close();
          } catch {
            // ignore
          }
        },
      };
    } catch (fallbackErr) {
      throw new Error(`${describeError(htmlErr)} Fallback decode failed: ${describeError(fallbackErr)}`);
    }
  }

  throw htmlErr instanceof Error ? htmlErr : new Error(`Could not load "${label}" for analysis.`);
}

async function decodeBitmapFlexible(blob: Blob): Promise<ImageBitmap> {
  let lastErr: unknown = null;
  // First honor EXIF orientation explicitly
  try {
    const bm = await createImageBitmap(blob, { imageOrientation: 'from-image' });
    if (bm.width > 0 && bm.height > 0) return bm;
    bm.close();
    throw new Error('Decoded bitmap has zero dimensions.');
  } catch (err) {
    lastErr = err;
  }

  // Fallback without options bag for older Android Chrome / WebView builds
  try {
    const bm = await createImageBitmap(blob);
    if (bm.width > 0 && bm.height > 0) return bm;
    bm.close();
    throw new Error('Decoded bitmap has zero dimensions.');
  } catch (err) {
    throw lastErr instanceof Error && err instanceof Error
      ? new Error(`${err.message}`)
      : err ?? lastErr;
  }
}

function renderResizedJpegDataUrl(
  source: HTMLImageElement | ImageBitmap,
  srcW: number,
  srcH: number,
  maxDim: number,
  quality = 0.9,
): { dataUrl: string; width: number; height: number; wasResized: boolean } {
  if (srcW <= 0 || srcH <= 0) {
    throw new Error(`Invalid image dimensions (${srcW}×${srcH}).`);
  }

  const longest = Math.max(srcW, srcH);
  const scale = longest > maxDim ? maxDim / longest : 1;
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas 2D context is unavailable for image resizing.');
  }

  // Fill matte dark-green background so transparent PNG/WebP never turn black
  ctx.fillStyle = '#0B241B';
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, srcW, srcH, 0, 0, targetW, targetH);

  let dataUrl = '';
  try {
    dataUrl = canvas.toDataURL('image/jpeg', quality);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }

  if (!dataUrl || !dataUrl.startsWith('data:image/')) {
    throw new Error('Failed to encode resized board image data.');
  }

  return {
    dataUrl,
    width: targetW,
    height: targetH,
    wasResized: scale < 1,
  };
}

/**
 * Processes an Android gallery / desktop File captured synchronously via `captureFileSynchronously`.
 *
 * Strategy:
 * 1. Await the single atomic RAM byte copy started synchronously in `onChange`
 *    (if that fails due to `content://` quirks, also try `fetch(syncObjectUrl)`).
 * 2. Build a pure RAM `Blob` (never tied to Android's expiring `content://` URI).
 * 3. Decode using resilient order:
 *    - `createImageBitmap(ramBlob, { imageOrientation: 'from-image' })`
 *    - `<img>` from a RAM `Blob` ObjectURL
 *    - `<img>` from pure-JS chunked Base64 `data:` URL (no `FileReader`!)
 *    - `<img>` from `syncObjectUrl` (direct from user gesture grant)
 *    - `createImageBitmap(file)` & `FileReader.readAsDataURL(file)` as last resorts
 * 4. Safely resize while preserving aspect ratio into a self-contained JPEG data URL.
 *    If canvas export fails on low-memory devices while `<img>` succeeded, return the
 *    live `blob:` URL so the uploaded image is STILL displayed immediately!
 */
export async function prepareBoardImageFile(
  fileOrCapture: File | ImmediateFileCapture,
): Promise<PreparedBoardImage> {
  const capture: ImmediateFileCapture =
    fileOrCapture instanceof File
      ? captureFileSynchronously(fileOrCapture)
      : fileOrCapture;

  const { file, syncObjectUrl } = capture;
  if (!file) {
    throw new Error('No file was received from the image picker.');
  }

  const label = file.name || 'board image';
  const errors: string[] = [];
  let ramBytes: Uint8Array | null = null;
  let ramObjectUrl: string | null = null;
  let decodedHandle: DrawableImageHandle | null = null;
  let keepSyncObjectUrl = false;
  let keepRamObjectUrl = false;

  try {
    // 1. Capture raw bytes into pure JS memory once (never slices or re-reads Android URI)
    if (capture.bytesPromise) {
      try {
        const bytes = await capture.bytesPromise;
        if (bytes && bytes.byteLength > 0) {
          ramBytes = bytes;
        }
      } catch (err) {
        errors.push(`Byte read: ${describeError(err)}`);
      }
    }

    // Secondary byte capture through the synchronously bound object URL
    if (!ramBytes && syncObjectUrl) {
      try {
        const resp = await fetch(syncObjectUrl);
        if (resp.ok) {
          const buf = await resp.arrayBuffer();
          if (buf.byteLength > 0) {
            ramBytes = new Uint8Array(buf);
          }
        }
      } catch (err) {
        errors.push(`URL fetch: ${describeError(err)}`);
      }
    }

    if (!ramBytes && file.size === 0 && !syncObjectUrl) {
      throw new Error(
        `Selected file "${label}" is empty (0 bytes). If it is stored in Google Photos or cloud storage, download it to the device first and try again.`,
      );
    }

    // 2. Determine MIME type purely from RAM bytes (zero file.slice()!) + metadata
    const sniffedMime = ramBytes ? sniffMimeFromBytes(ramBytes) : null;
    const mimeType = normalizeMimeType(file, sniffedMime);
    const ext = getFileExtension(file.name || '');

    if (
      mimeType !== 'unknown' &&
      !SUPPORTED_MIME_TYPES.has(mimeType) &&
      !mimeType.startsWith('image/') &&
      !SUPPORTED_EXTENSIONS.has(ext)
    ) {
      throw new Error(
        `Unsupported file format (${mimeType}). Please select a JPG, JPEG, or PNG image.`,
      );
    }

    const effectiveSize = ramBytes ? ramBytes.byteLength : file.size;

    // 3. Build pure RAM Blob if we captured bytes
    const ramBlob = ramBytes
      ? new Blob([ramBytes.buffer.slice(ramBytes.byteOffset, ramBytes.byteOffset + ramBytes.byteLength) as ArrayBuffer], {
          type: mimeType !== 'unknown' && mimeType.startsWith('image/') ? mimeType : 'image/jpeg',
        })
      : null;

    // Tier A: createImageBitmap on pure RAM Blob (handles EXIF orientation & high-res fast)
    if (!decodedHandle && ramBlob && typeof createImageBitmap === 'function') {
      try {
        const bitmap = await decodeBitmapFlexible(ramBlob);
        decodedHandle = {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          dispose: () => {
            try {
              bitmap.close();
            } catch {
              // ignore
            }
          },
        };
      } catch (err) {
        errors.push(`Bitmap decode: ${describeError(err)}`);
      }
    }

    // Tier B: <img> from pure RAM Blob ObjectURL (bypasses Android content:// expiration)
    if (!decodedHandle && ramBlob && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      try {
        ramObjectUrl = URL.createObjectURL(ramBlob);
        const img = await loadHtmlImageSafe(ramObjectUrl, label);
        decodedHandle = {
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          dispose: () => {},
        };
      } catch (err) {
        errors.push(`RAM URL decode: ${describeError(err)}`);
      }
    }

    // Tier C: <img> from pure-JS Base64 data URL built from RAM bytes (no FileReader needed!)
    if (!decodedHandle && ramBytes && ramBytes.byteLength <= 18 * 1024 * 1024) {
      try {
        const dataUrl = bytesToDataUrl(ramBytes, mimeType);
        const img = await loadHtmlImageSafe(dataUrl, label);
        decodedHandle = {
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          dispose: () => {},
        };
      } catch (err) {
        errors.push(`Data URL decode: ${describeError(err)}`);
      }
    }

    // Tier D: <img> directly from synchronously created picker ObjectURL (native Android decoder)
    if (!decodedHandle && syncObjectUrl) {
      try {
        const img = await loadHtmlImageSafe(syncObjectUrl, label);
        decodedHandle = {
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          dispose: () => {},
        };
      } catch (err) {
        errors.push(`ObjectURL decode: ${describeError(err)}`);
      }
    }

    // Tier E: Direct createImageBitmap(file) fallback when byte read failed
    if (!decodedHandle && !ramBlob && typeof createImageBitmap === 'function') {
      try {
        const bitmap = await decodeBitmapFlexible(file);
        decodedHandle = {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          dispose: () => {
            try {
              bitmap.close();
            } catch {
              // ignore
            }
          },
        };
      } catch (err) {
        errors.push(`Direct bitmap decode: ${describeError(err)}`);
      }
    }

    // Tier F: FileReader data URL fallback as final attempt
    if (!decodedHandle) {
      try {
        const rawDataUrl = await readBlobViaFileReaderDataUrl(ramBlob ?? file);
        const img = await loadHtmlImageSafe(rawDataUrl, label);
        decodedHandle = {
          source: img,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          dispose: () => {},
        };
      } catch (err) {
        errors.push(`FileReader decode: ${describeError(err)}`);
      }
    }

    if (!decodedHandle) {
      const isHeic = mimeType === 'image/heic' || mimeType === 'image/heif' || ext === 'heic' || ext === 'heif';
      const hint = isHeic
        ? ' This photo appears to be HEIC/HEIF, which Android Chrome often cannot decode — convert or screenshot it as JPG or PNG and try again.'
        : !ramBytes
          ? ' Android did not grant read access to this gallery item. Try selecting the photo via "Browse / Files" or saving a local JPG/PNG copy first.'
          : ' The file may be corrupted or an unsupported photo format. Try another JPG or PNG image.';
      throw new Error(
        `Could not decode "${label}" (${mimeType === 'unknown' ? 'unknown type' : mimeType}${effectiveSize > 0 ? `, ${formatBytes(effectiveSize)}` : ''}).${hint} [${errors.join(' | ')}]`,
      );
    }

    // 4. Safely resize preserving aspect ratio into a permanent JPEG data URL
    try {
      const resized = renderResizedJpegDataUrl(
        decodedHandle.source,
        decodedHandle.width,
        decodedHandle.height,
        MAX_DISPLAY_DIM,
        0.9,
      );
      return {
        src: resized.dataUrl,
        name: label,
        width: resized.width,
        height: resized.height,
        originalWidth: decodedHandle.width,
        originalHeight: decodedHandle.height,
        wasResized: resized.wasResized,
        fileSizeBytes: effectiveSize,
        mimeType: mimeType === 'unknown' ? 'image/jpeg' : mimeType,
        ownsObjectUrl: false,
      };
    } catch (resizeErr) {
      try {
        const resized = renderResizedJpegDataUrl(
          decodedHandle.source,
          decodedHandle.width,
          decodedHandle.height,
          FALLBACK_DISPLAY_DIM,
          0.85,
        );
        return {
          src: resized.dataUrl,
          name: label,
          width: resized.width,
          height: resized.height,
          originalWidth: decodedHandle.width,
          originalHeight: decodedHandle.height,
          wasResized: resized.wasResized,
          fileSizeBytes: effectiveSize,
          mimeType: mimeType === 'unknown' ? 'image/jpeg' : mimeType,
          ownsObjectUrl: false,
        };
      } catch (fallbackResizeErr) {
        // Still display the uploaded image using an active ObjectURL so user sees their photo!
        const directUrl = ramObjectUrl ?? syncObjectUrl;
        if (directUrl) {
          if (ramObjectUrl && directUrl === ramObjectUrl) {
            keepRamObjectUrl = true;
          } else if (syncObjectUrl && directUrl === syncObjectUrl) {
            keepSyncObjectUrl = true;
          }
          return {
            src: directUrl,
            name: label,
            width: decodedHandle.width,
            height: decodedHandle.height,
            originalWidth: decodedHandle.width,
            originalHeight: decodedHandle.height,
            wasResized: false,
            fileSizeBytes: effectiveSize,
            mimeType: mimeType === 'unknown' ? 'image/jpeg' : mimeType,
            ownsObjectUrl: true,
            usedDirectDisplay: true,
            warning: `Image displayed directly, but safe resizing failed (${describeError(fallbackResizeErr)}).`,
          };
        }

        throw new Error(
          `Image "${label}" (${decodedHandle.width}×${decodedHandle.height}) could not be resized for processing. Primary: ${describeError(resizeErr)}. Fallback: ${describeError(fallbackResizeErr)}.`,
        );
      }
    }
  } finally {
    decodedHandle?.dispose();
    if (syncObjectUrl && !keepSyncObjectUrl) {
      try {
        URL.revokeObjectURL(syncObjectUrl);
      } catch {
        // ignore
      }
    }
    if (ramObjectUrl && !keepRamObjectUrl) {
      try {
        URL.revokeObjectURL(ramObjectUrl);
      } catch {
        // ignore
      }
    }
  }
}
