/**
 * API Endpoint Configuration
 *
 * On web, `VITE_API_BASE_URL` is normally unset so requests use same-origin `/api/*`.
 * In Capacitor Android builds, set `VITE_API_BASE_URL` to your deployed HTTPS backend
 * origin (e.g. `https://your-carrom-backend.run.app`) before running `npm run build`.
 */

import { Capacitor } from '@capacitor/core';

export function getApiBaseUrl(): string {
  const raw = import.meta.env.VITE_API_BASE_URL;
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\/+$/, '');
}

export function buildApiUrl(apiPath: string): string {
  const base = getApiBaseUrl();
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function isNativeMissingApiBaseUrl(): boolean {
  return Capacitor.isNativePlatform() && getApiBaseUrl().length === 0;
}
