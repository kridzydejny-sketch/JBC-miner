import { auth } from './firebase.ts';
import type { TimeFormat, UserRole } from './shared.ts';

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
  if (overrideToken) {
    headers.set('Authorization', `Bearer ${overrideToken}`);
  } else if (requireAuth) {
    const token = await getBearerToken();
    if (!token) {
      throw new ApiError('Please sign in to continue.', 401);
    }
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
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
  if (!token) throw new ApiError('Please sign in to view this file.', 401);
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    throw new ApiError('Unable to load attachment.', res.status);
  }
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
}
