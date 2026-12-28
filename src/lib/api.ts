import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { auth } from './firebase.ts';
import type { TimeFormat, UserRole } from './shared.ts';

// Hosted HTTPS backend used by the native Android APK (no database credentials ever enter the APK).
const DEFAULT_NATIVE_API_BASE = 'https://ais-pre-doiuyjd76isgbxycpzbdxd-601863345609.europe-west2.run.app';

export function resolveApiUrl(url: string): string {
  if (/^https?:\/\//i.test(url)) return url;
  if (!Capacitor.isNativePlatform()) return url;
  const configured = (import.meta.env.VITE_API_BASE_URL as string | undefined) || DEFAULT_NATIVE_API_BASE;
  const base = configured.trim().replace(/\/+$/, '');
  const path = url.startsWith('/') ? url : `/${url}`;
  return `${base}${path}`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode file for Android sharing.'));
    reader.readAsDataURL(blob);
  });
}

export async function saveAndShareBlob(blob: Blob, fileName: string, dialogTitle?: string): Promise<void> {
  const safeName = fileName.replace(/[/\\?%*:|"<>]/g, '_').trim() || 'jbc-miner-file';
  if (Capacitor.isNativePlatform()) {
    const base64Data = await blobToBase64(blob);
    const written = await Filesystem.writeFile({
      path: safeName,
      data: base64Data,
      directory: Directory.Cache,
      recursive: true,
    });
    try {
      await Share.share({
        title: safeName,
        url: written.uri,
        dialogTitle: dialogTitle || `Save or share ${safeName}`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/cancel/i.test(msg)) {
        throw err;
      }
    }
    return;
  }

  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = safeName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 30000);
}

// Custom email/password session token kept strictly in JS memory (never localStorage/sessionStorage).
let inMemorySessionToken: string | null = null;

export function setSessionToken(token: string | null) {
  inMemorySessionToken = token;
}

export function hasSessionToken(): boolean {
  return Boolean(inMemorySessionToken);
}

export interface ClientUser {
  id: number;
  uid: string | null;
  email: string;
  role: UserRole;
  isActive: boolean;
  setupCompleted: boolean;
  fullName: string;
  phone: string;
  jobTitle: string;
  timeFormat: TimeFormat;
  hasActiveSignature: boolean;
  activeSignatureId: number | null;
}

export interface ReportRequestItem {
  id: number;
  reportType: string;
  periodStart: string;
  periodEnd: string;
  instructions: string;
  status: string;
  reportId: number | null;
  reportRef?: string | null;
  parentRequestId: number | null;
  requestedBy: number;
  requestedByName: string;
  requestedAt: string;
  submittedAt?: string | null;
  resolvedAt?: string | null;
}

export interface OperationalLockInfo {
  isLocked: boolean;
  activeRequestCount: number;
  activeRequests: ReportRequestItem[];
}

export interface LockEventItem {
  id: number;
  eventType: string;
  reason: string;
  reportRequestId: number | null;
  reportId: number | null;
  triggeredByUserId: number;
  triggeredByName: string;
  activePendingCount: number;
  createdAt: string;
}

async function getBearerToken(): Promise<string | null> {
  if (inMemorySessionToken) return inMemorySessionToken;
  await auth.authStateReady();
  if (auth.currentUser) {
    return auth.currentUser.getIdToken();
  }
  return null;
}

export class ApiError extends Error {
  status: number;
  data?: unknown;
  constructor(message: string, status: number, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit & { requireAuth?: boolean; overrideToken?: string } = {},
): Promise<T> {
  const { requireAuth = true, overrideToken, ...init } = options;
  const headers = new Headers(init.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'JBCMiner');
  }
  if (overrideToken) {
    headers.set('Authorization', `Bearer ${overrideToken}`);
  } else if (requireAuth) {
    const token = await getBearerToken();
    if (token) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(resolveApiUrl(url), {
    ...init,
    headers,
    credentials: Capacitor.isNativePlatform() ? 'include' : 'same-origin',
  });
  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await res.json() : await res.text();

  if (!res.ok) {
    const msg =
      typeof data === 'object' && data && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${res.status})`;
    throw new ApiError(msg, res.status, data);
  }
  return data as T;
}

export async function openProtectedFile(url: string, fileName: string) {
  const token = await getBearerToken();
  const headers: Record<string, string> = { 'X-Requested-With': 'JBCMiner' };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const res = await fetch(resolveApiUrl(url), {
    headers,
    credentials: Capacitor.isNativePlatform() ? 'include' : 'same-origin',
  });
  if (!res.ok) {
    let msg = 'Unable to load attachment.';
    try {
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const body = (await res.json()) as { error?: string };
        if (body.error) msg = body.error;
      }
    } catch {
      // keep default
    }
    throw new ApiError(msg, res.status);
  }
  const blob = await res.blob();
  await saveAndShareBlob(blob, fileName, `Save or share ${fileName}`);
}
