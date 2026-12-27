/**
 * Isolated Capacitor Native Bridge Module
 *
 * Wraps `@capacitor/camera` and `@capacitor/app` behind clean platform checks
 * so the web application stays 100% intact on desktop and mobile browsers while
 * gaining native camera/gallery selection and hardware back-button handling on
 * Android.
 */

import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Camera, CameraResultType, CameraSource } from '@capacitor/camera';

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

export function isNativeAndroid(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export type NativePhotoPickResult =
  | { status: 'picked'; file: File }
  | { status: 'cancelled' };

function dataUrlToFile(dataUrl: string, baseName: string): File {
  const match = dataUrl.match(/^data:([^;,]+);base64,(.+)$/s);
  if (!match) {
    throw new Error('Captured photo did not contain valid base64 image data.');
  }
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const base64 = match[2].replace(/\s+/g, '');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const ext =
    mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
  const fileName = `${baseName}.${ext}`;
  return new File([bytes], fileName, { type: mimeType, lastModified: Date.now() });
}

function isCancellationError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /cancel|no image picked|user cancelled|user canceled|dismissed/i.test(msg);
}

/**
 * Opens Android's native Camera / Gallery prompt via `@capacitor/camera` and
 * returns a standard `File` ready for the existing `handleLoadImageFile` pipeline.
 */
export async function pickBoardPhotoNative(): Promise<NativePhotoPickResult> {
  try {
    const permissions = await Camera.checkPermissions();
    if (permissions.camera === 'denied' && permissions.photos === 'denied') {
      const requested = await Camera.requestPermissions({ permissions: ['camera', 'photos'] });
      if (requested.camera === 'denied' && requested.photos === 'denied') {
        throw new Error(
          'Camera and photo access are denied. Enable them in Android Settings → Apps → Carrom AI Assistant → Permissions.',
        );
      }
    }

    const photo = await Camera.getPhoto({
      resultType: CameraResultType.DataUrl,
      source: CameraSource.Prompt,
      quality: 92,
      width: 1600,
      allowEditing: false,
      correctOrientation: true,
      promptLabelHeader: 'Select Carrom Board Photo',
      promptLabelPhoto: 'Choose from Gallery',
      promptLabelPicture: 'Take Photo',
      promptLabelCancel: 'Cancel',
    });

    if (!photo.dataUrl) {
      return { status: 'cancelled' };
    }

    const file = dataUrlToFile(photo.dataUrl, `carrom-board-${Date.now()}`);
    return { status: 'picked', file };
  } catch (err) {
    if (isCancellationError(err)) {
      return { status: 'cancelled' };
    }
    throw err instanceof Error
      ? err
      : new Error('Unable to capture or select a board photo.');
  }
}

/**
 * Registers the Android hardware back button listener when running natively.
 * Return `true` from `onBack` to consume the event (e.g. navigate to Home),
 * or `false` to exit the app.
 */
export function registerAndroidBackButton(onBack: () => boolean): () => void {
  if (!isNativeAndroid()) {
    return () => {};
  }

  let disposed = false;
  let removeHandle: { remove: () => Promise<void> } | null = null;

  void CapApp.addListener('backButton', () => {
    const handled = onBack();
    if (!handled) {
      void CapApp.exitApp();
    }
  })
    .then((handle) => {
      if (disposed) {
        void handle.remove();
      } else {
        removeHandle = handle;
      }
    })
    .catch(() => {
      // Ignore listener registration errors in non-standard WebViews
    });

  return () => {
    disposed = true;
    if (removeHandle) {
      void removeHandle.remove();
      removeHandle = null;
    }
  };
}
