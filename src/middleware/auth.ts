import type { NextFunction, Request, Response } from 'express';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { managerSignatures, reportRequests, userProfiles, users } from '../db/schema.ts';
import { adminAuth } from '../lib/firebase-admin.ts';
import { parseCookieHeader, SESSION_COOKIE_NAME, verifySessionToken } from '../server/security.ts';
import type { TimeFormat, UserRole } from '../lib/shared.ts';

export interface AuthenticatedUser {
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

export interface AuthRequest extends Request {
  authUser?: AuthenticatedUser;
  firebaseDecoded?: { uid: string; email: string; name?: string };
}

export async function loadAuthenticatedUser(userId: number): Promise<AuthenticatedUser | null> {
  const rows = await db
    .select({
      id: users.id,
      uid: users.uid,
      email: users.email,
      role: users.role,
      isActive: users.isActive,
      setupCompleted: users.setupCompleted,
      fullName: userProfiles.fullName,
      phone: userProfiles.phone,
      jobTitle: userProfiles.jobTitle,
      timeFormat: userProfiles.timeFormat,
    })
    .from(users)
    .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
    .where(eq(users.id, userId))
    .limit(1);

  if (rows.length === 0) return null;
  const u = rows[0];

  const sigRows = await db
    .select({ id: managerSignatures.id })
    .from(managerSignatures)
    .where(and(eq(managerSignatures.userId, u.id), eq(managerSignatures.isActive, true)))
    .limit(1);

  return {
    id: u.id,
    uid: u.uid,
    email: u.email,
    role: u.role === 'admin' ? 'admin' : 'manager',
    isActive: u.isActive,
    setupCompleted: u.setupCompleted,
    fullName: u.fullName ?? '',
    phone: u.phone ?? '',
    jobTitle: u.jobTitle ?? '',
    timeFormat: u.timeFormat === '12h' ? '12h' : '24h',
    hasActiveSignature: sigRows.length > 0,
    activeSignatureId: sigRows[0]?.id ?? null,
  };
}

/**
 * Verifies Bearer tokens from either:
 *  1) JBC signed HMAC session tokens (for independent Admin and Business Manager email/password accounts), OR
 *  2) Firebase Auth ID tokens via firebase-admin verifyIdToken() (for already-registered Google accounts).
 */
export async function requireFirebaseTokenOnly(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Authentication token missing.' });
    return;
  }
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email) {
      res.status(401).json({ error: 'Google account must provide an email address.' });
      return;
    }
    req.firebaseDecoded = {
      uid: decoded.uid,
      email: decoded.email.toLowerCase(),
      name: typeof decoded.name === 'string' ? decoded.name : undefined,
    };
    next();
  } catch (err) {
    console.error('Firebase token verification failed:', err);
    res.status(401).json({ error: 'Invalid or expired sign-in token.' });
  }
}

function isSameOriginOrCustomHeader(req: Request): boolean {
  const customHeader = req.headers['x-requested-with'];
  if (typeof customHeader === 'string' && customHeader.length > 0) return true;
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !origin) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim().toLowerCase();
    const host = String(req.headers.host || '').trim().toLowerCase();
    return Boolean(originHost && (originHost === forwardedHost || originHost === host));
  } catch {
    return false;
  }
}

export async function requireAuth(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  let token = '';
  let usedCookie = false;

  if (header && header.startsWith('Bearer ')) {
    token = header.slice('Bearer '.length).trim();
  } else {
    const cookies = parseCookieHeader(req.headers.cookie);
    if (cookies[SESSION_COOKIE_NAME]) {
      token = cookies[SESSION_COOKIE_NAME];
      usedCookie = true;
    }
  }

  if (!token) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }

  // CSRF check for cookie-authenticated state-changing requests
  if (usedCookie && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method.toUpperCase())) {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
  }

  try {
    let resolvedUserId: number | null = null;

    if (token.startsWith('jbc.')) {
      const payload = verifySessionToken(token);
      if (!payload) {
        res.status(401).json({ error: 'Session expired. Please sign in again.' });
        return;
      }
      resolvedUserId = payload.userId;
    } else {
      const decoded = await adminAuth.verifyIdToken(token);
      const email = decoded.email?.toLowerCase() ?? '';
      let matched = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.uid, decoded.uid))
        .limit(1);
      if (matched.length === 0 && email) {
        matched = await db
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email))
          .limit(1);
      }
      resolvedUserId = matched[0]?.id ?? null;
    }

    if (!resolvedUserId) {
      res.status(403).json({ error: 'Account not registered. Contact JBC Miner Admin.' });
      return;
    }

    const authUser = await loadAuthenticatedUser(resolvedUserId);
    if (!authUser) {
      res.status(403).json({ error: 'Account not found.' });
      return;
    }
    if (!authUser.isActive) {
      res.status(403).json({ error: 'Account access has been suspended by Admin.' });
      return;
    }
    req.authUser = authUser;
    next();
  } catch (err) {
    console.error('Auth middleware error:', err);
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authUser.role !== 'admin') {
    res.status(403).json({ error: 'Administrator permission required for this action.' });
    return;
  }
  next();
}

export function requireManager(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authUser.role !== 'manager') {
    res.status(403).json({
      error:
        'Business Manager permission required. Admin accounts have view-only access to operational records.',
    });
    return;
  }
  next();
}

/**
 * Enforces operational lock on the Business Manager account directly against PostgreSQL.
 * Whenever one or more report requests have status 'pending_submission' or 'revision_requested',
 * operational writes are blocked (HTTP 423 Locked) while read-only views and report submission remain open.
 */
export async function requireManagerUnlocked(
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.authUser) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.authUser.role !== 'manager') {
    next();
    return;
  }
  try {
    const active = await db
      .select({
        id: reportRequests.id,
        reportType: reportRequests.reportType,
        periodStart: reportRequests.periodStart,
        periodEnd: reportRequests.periodEnd,
        status: reportRequests.status,
      })
      .from(reportRequests)
      .where(inArray(reportRequests.status, ['pending_submission', 'revision_requested']));

    if (active.length > 0) {
      res.status(423).json({
        error: `Operational lock is active: ${active.length} requested report${active.length === 1 ? '' : 's'} must be submitted before recording new operational activities. You may still view records, prepare, and submit the requested report.`,
        code: 'OPERATIONAL_LOCK_ACTIVE',
        activeRequests: active,
      });
      return;
    }
    next();
  } catch (err) {
    console.error('Operational lock check failed:', err);
    res.status(500).json({ error: 'Unable to verify operational lock status.' });
  }
}

