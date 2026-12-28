import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from './src/db/index.ts';
import {
  adminComments,
  auditLogs,
  capitalContributions,
  expenseCategories,
  expenseReceipts,
  expenseRecords,
  goldProduction,
  managerSignatures,
  miningActivityRecords,
  notifications,
  operationalLockEvents,
  reportApprovals,
  reportRequests,
  reportVersions,
  taskAssignments,
  taskProgressUpdates,
  tasks,
  userProfiles,
  users,
  weeklyReports,
} from './src/db/schema.ts';
import {
  loadAuthenticatedUser,
  requireAdmin,
  requireAuth,
  requireFirebaseTokenOnly,
  requireManager,
  requireManagerUnlocked,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  checkRateLimit,
  createSessionToken,
  generateInviteCode,
  hashInviteCode,
  hashPassword,
  safeEqualHex,
  sanitizeFileName,
  validateAttachmentDataUrl,
  verifyPassword,
} from './src/server/security.ts';
import {
  buildWeeklyReportSnapshot,
  createNotification,
  enrichTasks,
  ensureDefaultExpenseCategories,
  getFinancialSummary,
  getMiningProductionSummary,
  getOperationalLockState,
  getRecentLockEvents,
  getSynchronizedTaskProduction,
  notifyRole,
  writeAuditLog,
} from './src/server/services.ts';
import {
  calculateFineGoldGrams,
  calculateTargetAchievementPercent,
  calculateTaskProgress,
  formatTZS,
  getMiningTaskSpec,
  getUtcBoundsForTZDateRange,
  MINING_TASK_TYPES,
  resolveTaskStatus,
  SYSTEM_TASK_COST_CATEGORY,
  toKg,
  todayISOTZ,
} from './src/lib/shared.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '12mb' }));

// Security headers & strict CORS allowlist (enables native Capacitor Android clients without wildcard CORS)
const ALLOWED_ORIGINS = new Set<string>([
  'https://localhost',
  'capacitor://localhost',
  'http://localhost',
]);
if (process.env['APP_URL']) {
  try {
    ALLOWED_ORIGINS.add(new URL(process.env['APP_URL']).origin.toLowerCase());
  } catch {
    // ignore malformed APP_URL
  }
}
if (process.env['ALLOWED_CORS_ORIGINS']) {
  for (const raw of process.env['ALLOWED_CORS_ORIGINS'].split(',')) {
    const trimmed = raw.trim().replace(/\/+$/, '').toLowerCase();
    if (trimmed) ALLOWED_ORIGINS.add(trimmed);
  }
}

app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  const origin = req.headers.origin;
  if (typeof origin === 'string' && ALLOWED_ORIGINS.has(origin.toLowerCase())) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});

// Helper: clean database/unexpected error response
function sendServerError(res: Response, err: unknown, fallbackMessage: string) {
  console.error(fallbackMessage, err);
  res.status(500).json({ error: fallbackMessage });
}

function parseId(raw: string | string[]): number | null {
  const s = Array.isArray(raw) ? raw[0] : raw;
  const n = Number(s);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  return e.code === '23505' || e.cause?.code === '23505';
}

const dateStrSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');

// =========================================================================
// 1. PUBLIC AUTH STATUS & INITIAL SETUP
// =========================================================================

app.get('/api/auth/status', async (_req: Request, res: Response) => {
  try {
    const adminRows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, 'admin'))
      .limit(1);
    const managerRows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, 'manager'))
      .limit(1);
    res.json({
      hasAdmin: adminRows.length > 0,
      hasManager: managerRows.length > 0,
      timezone: 'Africa/Dar_es_Salaam',
      serverTimeUtc: new Date().toISOString(),
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to check system status.');
  }
});

// Optional Google Sign-In sync strictly for already-registered accounts (never alters roles or auto-creates privileged accounts)
app.post('/api/auth/google-sync', requireFirebaseTokenOnly, async (req: AuthRequest, res: Response) => {
  try {
    const decoded = req.firebaseDecoded!;
    const email = decoded.email.toLowerCase();

    let existing = await db.select().from(users).where(eq(users.uid, decoded.uid)).limit(1);
    if (existing.length === 0) {
      existing = await db.select().from(users).where(eq(users.email, email)).limit(1);
    }

    if (existing.length === 0) {
      res.status(403).json({
        error: 'No JBC Miner account is linked to this Google email. Please register using the Admin or Business Manager portal.',
      });
      return;
    }

    const user = existing[0];
    if (!user.isActive) {
      res.status(403).json({ error: 'This account has been suspended by an Admin.' });
      return;
    }
    await db
      .update(users)
      .set({ uid: decoded.uid, lastLoginAt: new Date() })
      .where(eq(users.id, user.id));

    const authUser = await loadAuthenticatedUser(user.id);
    res.json({ user: authUser });
  } catch (err) {
    sendServerError(res, err, 'Unable to sign in with Google at this time.');
  }
});

// Independent Email/Password Login with server-side portal role verification
app.post('/api/auth/login', async (req: Request, res: Response) => {
  const schema = z.object({
    email: z.string().email().max(200),
    password: z.string().min(6).max(200),
    expectedRole: z.enum(['admin', 'manager']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid email address and password.' });
    return;
  }

  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const emailKey = parsed.data.email.trim().toLowerCase();
  if (!checkRateLimit(`login:${ip}:${emailKey}`, 20, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Too many login attempts. Please wait a few minutes and try again.' });
    return;
  }

  try {
    const email = emailKey;
    const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (rows.length === 0) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const user = rows[0];
    if (!user.passwordHash || !user.passwordSalt) {
      res.status(401).json({
        error: 'This account has no password set yet. Use password reset or contact an Admin.',
      });
      return;
    }
    if (!verifyPassword(parsed.data.password, user.passwordSalt, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    if (!user.isActive) {
      res.status(403).json({ error: 'Account access has been suspended by an Admin.' });
      return;
    }

    const storedRole: 'admin' | 'manager' = user.role === 'admin' ? 'admin' : 'manager';
    if (parsed.data.expectedRole && storedRole !== parsed.data.expectedRole) {
      res.status(403).json({
        error:
          storedRole === 'admin'
            ? 'This email belongs to an Admin account. Please choose "Log In as Admin".'
            : 'This email belongs to a Business Manager account. Please choose "Log In as Business Manager".',
      });
      return;
    }

    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    const token = createSessionToken({
      userId: user.id,
      email: user.email,
      role: storedRole,
    });
    const authUser = await loadAuthenticatedUser(user.id);
    await writeAuditLog({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: storedRole,
      action: 'login',
      entityType: 'user',
      entityId: user.id,
      summary: `${user.email} signed in to the ${storedRole === 'admin' ? 'Admin' : 'Business Manager'} portal.`,
    });
    res.setHeader('Set-Cookie', buildSessionCookieHeader(token, req.secure));
    res.json({ token, user: authUser });
  } catch (err) {
    sendServerError(res, err, 'Login failed. Please try again.');
  }
});

// Independent Admin Self-Registration (role is hardcoded server-side to 'admin')
app.post('/api/auth/register-admin', async (req: Request, res: Response) => {
  const schema = z.object({
    fullName: z.string().trim().min(2, 'Enter your full name.').max(120),
    email: z.string().email('Enter a valid email address.').max(200),
    phone: z.string().trim().max(40).optional(),
    password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
    timeFormat: z.enum(['24h', '12h']).default('24h'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration details.' });
    return;
  }

  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(`reg-admin:${ip}`, 10, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Too many registration attempts. Please try again shortly.' });
    return;
  }

  try {
    const email = parsed.data.email.trim().toLowerCase();
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing.length > 0) {
      res.status(409).json({ error: 'An account with this email address already exists.' });
      return;
    }

    const { hash, salt } = hashPassword(parsed.data.password);
    const created = await db.transaction(async (tx) => {
      const [newUser] = await tx
        .insert(users)
        .values({
          email,
          passwordHash: hash,
          passwordSalt: salt,
          role: 'admin',
          isActive: true,
          setupCompleted: true,
          lastLoginAt: new Date(),
        })
        .returning();

      await tx.insert(userProfiles).values({
        userId: newUser.id,
        fullName: parsed.data.fullName,
        phone: parsed.data.phone ?? '',
        jobTitle: 'Owner / Administrator',
        timeFormat: parsed.data.timeFormat,
        timezone: 'Africa/Dar_es_Salaam',
      });
      return newUser;
    });

    await ensureDefaultExpenseCategories();
    const token = createSessionToken({ userId: created.id, email: created.email, role: 'admin' });
    const authUser = await loadAuthenticatedUser(created.id);
    await writeAuditLog({
      actorUserId: created.id,
      actorEmail: email,
      actorRole: 'admin',
      action: 'admin_registered',
      entityType: 'user',
      entityId: created.id,
      summary: `New Admin account registered for ${parsed.data.fullName} (${email}).`,
    });
    res.setHeader('Set-Cookie', buildSessionCookieHeader(token, req.secure));
    res.status(201).json({ token, user: authUser });
  } catch (err) {
    if (isUniqueViolation(err)) {
      res.status(409).json({ error: 'An account with this email address already exists.' });
      return;
    }
    sendServerError(res, err, 'Unable to create Admin account.');
  }
});

// Independent Business Manager Self-Registration (NO invitation or activation code required; role hardcoded to 'manager')
app.post('/api/auth/register-manager', async (req: Request, res: Response) => {
  const schema = z.object({
    fullName: z.string().trim().min(2, 'Enter your full name.').max(120),
    email: z.string().email('Enter a valid email address.').max(200),
    phone: z.string().trim().max(40).optional(),
    password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
    timeFormat: z.enum(['24h', '12h']).default('24h'),
    signatureDataUrl: z.string().optional(),
    signatureMethod: z.enum(['drawn', 'uploaded']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration details.' });
    return;
  }

  let validatedSig: { mimeType: string; base64: string } | null = null;
  if (parsed.data.signatureDataUrl && parsed.data.signatureDataUrl.trim().length > 0) {
    const sigCheck = validateAttachmentDataUrl(parsed.data.signatureDataUrl, 'signature');
    if (!sigCheck.ok) {
      res.status(400).json({ error: sigCheck.error });
      return;
    }
    validatedSig = sigCheck;
  }

  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(`reg-mgr:${ip}`, 10, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Too many registration attempts. Please try again shortly.' });
    return;
  }

  try {
    const email = parsed.data.email.trim().toLowerCase();
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing.length > 0) {
      res.status(409).json({ error: 'An account with this email address already exists.' });
      return;
    }

    const { hash, salt } = hashPassword(parsed.data.password);
    const created = await db.transaction(async (tx) => {
      const [newUser] = await tx
        .insert(users)
        .values({
          email,
          passwordHash: hash,
          passwordSalt: salt,
          role: 'manager',
          isActive: true,
          setupCompleted: Boolean(validatedSig),
          lastLoginAt: new Date(),
        })
        .returning();

      await tx.insert(userProfiles).values({
        userId: newUser.id,
        fullName: parsed.data.fullName,
        phone: parsed.data.phone ?? '',
        jobTitle: 'Business Manager',
        timeFormat: parsed.data.timeFormat,
        timezone: 'Africa/Dar_es_Salaam',
      });

      if (validatedSig) {
        await tx.insert(managerSignatures).values({
          userId: newUser.id,
          signatureDataUrl: `data:${validatedSig.mimeType};base64,${validatedSig.base64}`,
          method: parsed.data.signatureMethod ?? 'drawn',
          isActive: true,
        });
      }
      return newUser;
    });

    await ensureDefaultExpenseCategories();
    await writeAuditLog({
      actorUserId: created.id,
      actorEmail: email,
      actorRole: 'manager',
      action: 'manager_registered',
      entityType: 'user',
      entityId: created.id,
      summary: `New Business Manager account registered for ${parsed.data.fullName} (${email}).`,
    });
    await notifyRole('admin', {
      title: 'New Business Manager Registered',
      message: `${parsed.data.fullName} (${email}) created a Business Manager account.`,
      type: 'account_setup',
      entityType: 'user',
      entityId: created.id,
    });

    const token = createSessionToken({ userId: created.id, email: created.email, role: 'manager' });
    const authUser = await loadAuthenticatedUser(created.id);
    res.setHeader('Set-Cookie', buildSessionCookieHeader(token, req.secure));
    res.status(201).json({ token, user: authUser });
  } catch (err) {
    if (isUniqueViolation(err)) {
      res.status(409).json({ error: 'An account with this email address already exists.' });
      return;
    }
    sendServerError(res, err, 'Unable to create Business Manager account.');
  }
});

// Password reset request (logs request for Admins without disclosing whether the email exists)
app.post('/api/auth/request-password-reset', async (req: Request, res: Response) => {
  const parsed = z
    .object({
      email: z.string().email('Enter a valid email address.').max(200),
      expectedRole: z.enum(['admin', 'manager']).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Enter a valid email address.' });
    return;
  }

  const neutralMessage =
    'If an active account matches that email, a password reset request has been logged. Obtain a one-time reset code from an Administrator in Account Settings and enter it below.';

  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(`reset-req:${ip}`, 10, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Too many reset requests. Please wait a few minutes and try again.' });
    return;
  }

  try {
    const email = parsed.data.email.trim().toLowerCase();
    const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (rows.length > 0 && rows[0].isActive) {
      const target = rows[0];
      if (!parsed.data.expectedRole || target.role === parsed.data.expectedRole) {
        await writeAuditLog({
          actorUserId: target.id,
          actorEmail: email,
          actorRole: target.role,
          action: 'password_reset_requested',
          entityType: 'user',
          entityId: target.id,
          summary: `Password reset requested for ${email} (${target.role}).`,
        });
        await notifyRole('admin', {
          title: 'Password Reset Requested',
          message: `${email} requested a password reset. Open Account Settings to issue a 24-hour reset code.`,
          type: 'account_setup',
          entityType: 'user',
          entityId: target.id,
        });
      }
    }
    res.json({ ok: true, message: neutralMessage });
  } catch (err) {
    sendServerError(res, err, 'Unable to submit password reset request.');
  }
});

// Complete password reset using a SHA-256 hashed, expiring, one-time reset code
app.post('/api/auth/reset-password', async (req: Request, res: Response) => {
  const schema = z.object({
    email: z.string().email('Enter a valid email address.').max(200),
    resetCode: z.string().trim().min(6, 'Enter the one-time reset code.').max(32),
    newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(200),
    expectedRole: z.enum(['admin', 'manager']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reset details.' });
    return;
  }

  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkRateLimit(`reset:${ip}`, 15, 15 * 60 * 1000)) {
    res.status(429).json({ error: 'Too many password reset attempts. Please wait a few minutes and try again.' });
    return;
  }

  try {
    const email = parsed.data.email.trim().toLowerCase();
    const rows = await db.select().from(users).where(eq(users.email, email)).limit(1);
    if (rows.length === 0) {
      res.status(401).json({ error: 'Invalid email or reset code.' });
      return;
    }
    const user = rows[0];
    if (!user.isActive) {
      res.status(403).json({ error: 'This account has been suspended by an Admin.' });
      return;
    }
    const storedRole: 'admin' | 'manager' = user.role === 'admin' ? 'admin' : 'manager';
    if (parsed.data.expectedRole && storedRole !== parsed.data.expectedRole) {
      res.status(403).json({
        error:
          storedRole === 'admin'
            ? 'This email belongs to an Admin account. Please reset from the Admin login screen.'
            : 'This email belongs to a Business Manager account. Please reset from the Business Manager login screen.',
      });
      return;
    }
    if (!user.inviteCodeHash || !user.inviteExpiresAt || user.inviteExpiresAt < new Date()) {
      res.status(400).json({ error: 'Reset code is missing or expired. Request a new code from an Admin.' });
      return;
    }
    const incomingHash = hashInviteCode(parsed.data.resetCode);
    if (!safeEqualHex(incomingHash, user.inviteCodeHash)) {
      res.status(401).json({ error: 'Invalid email or reset code.' });
      return;
    }

    const { hash, salt } = hashPassword(parsed.data.newPassword);
    await db
      .update(users)
      .set({
        passwordHash: hash,
        passwordSalt: salt,
        inviteCodeHash: null,
        inviteExpiresAt: null,
      })
      .where(eq(users.id, user.id));

    await writeAuditLog({
      actorUserId: user.id,
      actorEmail: email,
      actorRole: storedRole,
      action: 'password_reset_completed',
      entityType: 'user',
      entityId: user.id,
      summary: `${email} reset their account password using a verified one-time reset code.`,
    });

    res.json({ ok: true, message: 'Password updated successfully. You can now log in with your new password.' });
  } catch (err) {
    sendServerError(res, err, 'Unable to reset password.');
  }
});

// Complete initial setup for Google-authenticated Admin or Manager
app.post('/api/auth/complete-setup', requireAuth, async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    phone: z.string().trim().max(40).optional(),
    jobTitle: z.string().trim().max(80).optional(),
    timeFormat: z.enum(['24h', '12h']).default('24h'),
    password: z.string().min(8).max(200).optional(),
    signatureDataUrl: z.string().optional(),
    signatureMethod: z.enum(['drawn', 'uploaded']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid setup fields.' });
    return;
  }

  const user = req.authUser!;
  if (user.role === 'manager' && !user.hasActiveSignature && !parsed.data.signatureDataUrl) {
    res.status(400).json({ error: 'Digital signature is required to complete Manager setup.' });
    return;
  }

  let validatedSig: { mimeType: string; base64: string } | null = null;
  if (parsed.data.signatureDataUrl) {
    const check = validateAttachmentDataUrl(parsed.data.signatureDataUrl, 'signature');
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    validatedSig = check;
  }

  try {
    await db.transaction(async (tx) => {
      const userUpdates: Partial<typeof users.$inferInsert> = {
        setupCompleted: true,
        inviteCodeHash: null,
        inviteExpiresAt: null,
      };
      if (parsed.data.password) {
        const { hash, salt } = hashPassword(parsed.data.password);
        userUpdates.passwordHash = hash;
        userUpdates.passwordSalt = salt;
      }
      await tx.update(users).set(userUpdates).where(eq(users.id, user.id));

      await tx
        .insert(userProfiles)
        .values({
          userId: user.id,
          fullName: parsed.data.fullName,
          phone: parsed.data.phone ?? '',
          jobTitle: parsed.data.jobTitle ?? (user.role === 'admin' ? 'Owner / Administrator' : 'Business Manager'),
          timeFormat: parsed.data.timeFormat,
          timezone: 'Africa/Dar_es_Salaam',
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: userProfiles.userId,
          set: {
            fullName: parsed.data.fullName,
            phone: parsed.data.phone ?? '',
            jobTitle:
              parsed.data.jobTitle ??
              (user.role === 'admin' ? 'Owner / Administrator' : 'Business Manager'),
            timeFormat: parsed.data.timeFormat,
            updatedAt: new Date(),
          },
        });

      if (validatedSig) {
        await tx
          .update(managerSignatures)
          .set({ isActive: false, supersededAt: new Date() })
          .where(and(eq(managerSignatures.userId, user.id), eq(managerSignatures.isActive, true)));
        await tx.insert(managerSignatures).values({
          userId: user.id,
          signatureDataUrl: `data:${validatedSig.mimeType};base64,${validatedSig.base64}`,
          method: parsed.data.signatureMethod ?? 'drawn',
          isActive: true,
        });
      }
    });

    await writeAuditLog({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: user.role,
      action: 'account_setup_completed',
      entityType: 'user',
      entityId: user.id,
      summary: `${parsed.data.fullName} completed initial ${user.role} account setup.`,
    });

    const refreshed = await loadAuthenticatedUser(user.id);
    res.json({ user: refreshed });
  } catch (err) {
    sendServerError(res, err, 'Failed to save setup information.');
  }
});

app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const user = req.authUser!;
    const unreadRows = await db
      .select({ count: sql<string>`COUNT(*)` })
      .from(notifications)
      .where(and(eq(notifications.recipientUserId, user.id), eq(notifications.isRead, false)));

    const activeSig = user.activeSignatureId
      ? await db
          .select({
            id: managerSignatures.id,
            signatureDataUrl: managerSignatures.signatureDataUrl,
            method: managerSignatures.method,
            createdAt: managerSignatures.createdAt,
          })
          .from(managerSignatures)
          .where(eq(managerSignatures.id, user.activeSignatureId))
          .limit(1)
      : [];

    const operationalLock = await getOperationalLockState();

    res.json({
      user,
      unreadNotifications: Number(unreadRows[0]?.count ?? 0),
      activeSignature: activeSig[0] ?? null,
      operationalLock,
    });
  } catch (err) {
    sendServerError(res, err, 'Failed to load profile.');
  }
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  res.setHeader('Set-Cookie', buildClearSessionCookieHeader(req.secure));
  res.json({ ok: true });
});

// =========================================================================
// 2. ACCOUNT SETTINGS & DIGITAL SIGNATURE
// =========================================================================

app.put('/api/account/profile', requireAuth, async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    fullName: z.string().trim().min(2).max(120),
    phone: z.string().trim().max(40).optional(),
    jobTitle: z.string().trim().max(80).optional(),
    timeFormat: z.enum(['24h', '12h']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid profile data.' });
    return;
  }
  try {
    const u = req.authUser!;
    await db
      .insert(userProfiles)
      .values({
        userId: u.id,
        fullName: parsed.data.fullName,
        phone: parsed.data.phone ?? '',
        jobTitle: parsed.data.jobTitle ?? u.jobTitle,
        timeFormat: parsed.data.timeFormat,
        timezone: 'Africa/Dar_es_Salaam',
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userProfiles.userId,
        set: {
          fullName: parsed.data.fullName,
          phone: parsed.data.phone ?? '',
          jobTitle: parsed.data.jobTitle ?? u.jobTitle,
          timeFormat: parsed.data.timeFormat,
          updatedAt: new Date(),
        },
      });
    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'profile_updated',
      entityType: 'user_profile',
      entityId: u.id,
      summary: `${parsed.data.fullName} updated profile settings (time display: ${parsed.data.timeFormat}).`,
    });
    res.json({ user: await loadAuthenticatedUser(u.id) });
  } catch (err) {
    sendServerError(res, err, 'Unable to update profile.');
  }
});

app.put('/api/account/password', requireAuth, async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    currentPassword: z.string().optional(),
    newPassword: z.string().min(8, 'New password must be at least 8 characters.').max(200),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid password input.' });
    return;
  }
  try {
    const u = req.authUser!;
    const rows = await db.select().from(users).where(eq(users.id, u.id)).limit(1);
    const dbUser = rows[0];
    if (dbUser.passwordHash && dbUser.passwordSalt) {
      if (!parsed.data.currentPassword || !verifyPassword(parsed.data.currentPassword, dbUser.passwordSalt, dbUser.passwordHash)) {
        res.status(401).json({ error: 'Current password is incorrect.' });
        return;
      }
    }
    const { hash, salt } = hashPassword(parsed.data.newPassword);
    await db
      .update(users)
      .set({ passwordHash: hash, passwordSalt: salt })
      .where(eq(users.id, u.id));
    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'password_changed',
      entityType: 'user',
      entityId: u.id,
      summary: `${u.email} changed account password.`,
    });
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, err, 'Unable to update password.');
  }
});

app.post('/api/account/signature', requireAuth, async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    signatureDataUrl: z.string().min(20),
    method: z.enum(['drawn', 'uploaded']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Signature image is required.' });
    return;
  }
  const check = validateAttachmentDataUrl(parsed.data.signatureDataUrl, 'signature');
  if (!check.ok) {
    res.status(400).json({ error: check.error });
    return;
  }
  try {
    const u = req.authUser!;
    const normalized = `data:${check.mimeType};base64,${check.base64}`;
    const inserted = await db.transaction(async (tx) => {
      await tx
        .update(managerSignatures)
        .set({ isActive: false, supersededAt: new Date() })
        .where(and(eq(managerSignatures.userId, u.id), eq(managerSignatures.isActive, true)));
      const [row] = await tx
        .insert(managerSignatures)
        .values({
          userId: u.id,
          signatureDataUrl: normalized,
          method: parsed.data.method,
          isActive: true,
        })
        .returning();
      return row;
    });
    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'signature_updated',
      entityType: 'manager_signature',
      entityId: inserted.id,
      summary: `${u.fullName || u.email} updated their digital signature (${parsed.data.method}). Historical signed reports remain preserved.`,
    });
    res.status(201).json({ signature: inserted });
  } catch (err) {
    sendServerError(res, err, 'Failed to save digital signature.');
  }
});

app.get('/api/account/signatures', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const u = req.authUser!;
    const targetUserId = u.role === 'admin' && req.query.userId ? parseId(String(req.query.userId)) ?? u.id : u.id;
    const rows = await db
      .select({
        id: managerSignatures.id,
        userId: managerSignatures.userId,
        signatureDataUrl: managerSignatures.signatureDataUrl,
        method: managerSignatures.method,
        isActive: managerSignatures.isActive,
        createdAt: managerSignatures.createdAt,
        supersededAt: managerSignatures.supersededAt,
      })
      .from(managerSignatures)
      .where(eq(managerSignatures.userId, targetUserId))
      .orderBy(desc(managerSignatures.createdAt));
    res.json({ signatures: rows });
  } catch (err) {
    sendServerError(res, err, 'Unable to load signatures.');
  }
});

// =========================================================================
// 3. ADMIN USER MANAGEMENT
// =========================================================================

app.get('/api/admin/users', requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    const rows = await db
      .select({
        id: users.id,
        email: users.email,
        role: users.role,
        isActive: users.isActive,
        setupCompleted: users.setupCompleted,
        hasPassword: sql<boolean>`${users.passwordHash} IS NOT NULL`,
        hasPendingReset: sql<boolean>`${users.inviteCodeHash} IS NOT NULL AND ${users.inviteExpiresAt} > NOW()`,
        lastLoginAt: users.lastLoginAt,
        createdAt: users.createdAt,
        fullName: userProfiles.fullName,
        phone: userProfiles.phone,
        jobTitle: userProfiles.jobTitle,
        timeFormat: userProfiles.timeFormat,
      })
      .from(users)
      .leftJoin(userProfiles, eq(users.id, userProfiles.userId))
      .orderBy(desc(users.createdAt));

    const sigs = await db
      .select({ userId: managerSignatures.userId, createdAt: managerSignatures.createdAt })
      .from(managerSignatures)
      .where(eq(managerSignatures.isActive, true));
    const sigMap = new Map(sigs.map((s) => [s.userId, s.createdAt.toISOString()]));

    res.json({
      users: rows.map((r) => ({
        ...r,
        hasActiveSignature: sigMap.has(r.id),
        signatureUpdatedAt: sigMap.get(r.id) ?? null,
      })),
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to load users.');
  }
});

app.patch('/api/admin/users/:id/access', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const parsed = z.object({ isActive: z.boolean() }).safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Invalid request.' });
    return;
  }
  if (id === req.authUser!.id) {
    res.status(400).json({ error: 'You cannot suspend your own Admin account.' });
    return;
  }
  try {
    const [updated] = await db
      .update(users)
      .set({ isActive: parsed.data.isActive })
      .where(eq(users.id, id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: 'admin',
      action: parsed.data.isActive ? 'user_reactivated' : 'user_suspended',
      entityType: 'user',
      entityId: id,
      summary: `${updated.email} access set to ${parsed.data.isActive ? 'active' : 'suspended'}.`,
    });
    res.json({ ok: true, isActive: updated.isActive });
  } catch (err) {
    sendServerError(res, err, 'Unable to update user access.');
  }
});

app.post('/api/admin/users/:id/reset-password', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid user ID.' });
    return;
  }
  try {
    const invite = generateInviteCode();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h
    const [updated] = await db
      .update(users)
      .set({
        inviteCodeHash: invite.hash,
        inviteExpiresAt: expiresAt,
      })
      .where(eq(users.id, id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: 'admin',
      action: 'password_reset_code_issued',
      entityType: 'user',
      entityId: id,
      summary: `Issued a 24-hour password reset code for ${updated.email}.`,
    });
    res.json({ email: updated.email, resetCode: invite.plain, expiresAt: expiresAt.toISOString() });
  } catch (err) {
    sendServerError(res, err, 'Unable to issue password reset code.');
  }
});

// Admin-only: Preview exact operational record counts before resetting system data
const RESET_CONFIRMATION_PHRASE = 'RESET JBC MINER';

app.get('/api/admin/system-reset/preview', requireAuth, requireAdmin, async (_req: AuthRequest, res: Response) => {
  try {
    const [
      tasksCnt,
      assignmentsCnt,
      progressCnt,
      goldCnt,
      miningActivityCnt,
      expensesCnt,
      receiptsCnt,
      capitalCnt,
      reportsCnt,
      reportVersionsCnt,
      commentsCnt,
      approvalsCnt,
      requestsCnt,
      lockEventsCnt,
      notificationsCnt,
      auditLogsCnt,
      usersCnt,
      profilesCnt,
      signaturesCnt,
      categoriesCnt,
    ] = await Promise.all([
      db.select({ c: sql<number>`COUNT(*)::int` }).from(tasks),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(taskAssignments),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(taskProgressUpdates),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(goldProduction),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(miningActivityRecords),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(expenseRecords),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(expenseReceipts),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(capitalContributions),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(weeklyReports),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(reportVersions),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(adminComments),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(reportApprovals),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(reportRequests),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(operationalLockEvents),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(notifications),
      db
        .select({ c: sql<number>`COUNT(*)::int` })
        .from(auditLogs)
        .where(sql`${auditLogs.action} <> 'system_data_reset'`),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(users),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(userProfiles),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(managerSignatures),
      db.select({ c: sql<number>`COUNT(*)::int` }).from(expenseCategories),
    ]);

    const toDelete = {
      tasks: Number(tasksCnt[0]?.c ?? 0),
      taskAssignments: Number(assignmentsCnt[0]?.c ?? 0),
      taskProgressUpdates: Number(progressCnt[0]?.c ?? 0),
      goldProduction: Number(goldCnt[0]?.c ?? 0),
      miningActivityRecords: Number(miningActivityCnt[0]?.c ?? 0),
      expenseRecords: Number(expensesCnt[0]?.c ?? 0),
      expenseReceipts: Number(receiptsCnt[0]?.c ?? 0),
      capitalContributions: Number(capitalCnt[0]?.c ?? 0),
      weeklyReports: Number(reportsCnt[0]?.c ?? 0),
      reportVersions: Number(reportVersionsCnt[0]?.c ?? 0),
      adminComments: Number(commentsCnt[0]?.c ?? 0),
      reportApprovals: Number(approvalsCnt[0]?.c ?? 0),
      reportRequests: Number(requestsCnt[0]?.c ?? 0),
      operationalLockEvents: Number(lockEventsCnt[0]?.c ?? 0),
      notifications: Number(notificationsCnt[0]?.c ?? 0),
      operationalAuditLogs: Number(auditLogsCnt[0]?.c ?? 0),
    };

    const totalToDelete = Object.values(toDelete).reduce((sum, n) => sum + n, 0);

    const preserved = {
      users: Number(usersCnt[0]?.c ?? 0),
      userProfiles: Number(profilesCnt[0]?.c ?? 0),
      managerSignatures: Number(signaturesCnt[0]?.c ?? 0),
      expenseCategories: Number(categoriesCnt[0]?.c ?? 0),
    };

    res.json({ toDelete, totalToDelete, preserved, requiredPhrase: RESET_CONFIRMATION_PHRASE });
  } catch (err) {
    sendServerError(res, err, 'Unable to load system reset preview.');
  }
});

// Admin-only: Safely reset all operational data in a single atomic transaction
app.post('/api/admin/system-reset', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    confirmation: z.string(),
    acknowledged: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: `Type "${RESET_CONFIRMATION_PHRASE}" exactly to confirm reset.` });
    return;
  }

  if (parsed.data.confirmation !== RESET_CONFIRMATION_PHRASE) {
    res.status(400).json({ error: `Confirmation phrase must match "${RESET_CONFIRMATION_PHRASE}" exactly.` });
    return;
  }

  if (parsed.data.acknowledged === false) {
    res.status(400).json({ error: 'Confirm that you understand this action permanently clears operational records.' });
    return;
  }

  try {
    const actor = req.authUser!;
    const resetAt = new Date();

    const deletedCounts = await db.transaction(async (tx) => {
      // Delete operational records strictly in child-to-parent foreign key order
      const delLockEvents = await tx.delete(operationalLockEvents).returning({ id: operationalLockEvents.id });
      const delReportRequests = await tx.delete(reportRequests).returning({ id: reportRequests.id });
      const delReportApprovals = await tx.delete(reportApprovals).returning({ id: reportApprovals.id });
      const delAdminComments = await tx.delete(adminComments).returning({ id: adminComments.id });
      const delReportVersions = await tx.delete(reportVersions).returning({ id: reportVersions.id });
      const delWeeklyReports = await tx.delete(weeklyReports).returning({ id: weeklyReports.id });
      const delExpenseReceipts = await tx.delete(expenseReceipts).returning({ id: expenseReceipts.id });
      const delExpenseRecords = await tx.delete(expenseRecords).returning({ id: expenseRecords.id });
      const delMiningActivity = await tx.delete(miningActivityRecords).returning({ id: miningActivityRecords.id });
      const delGoldProduction = await tx.delete(goldProduction).returning({ id: goldProduction.id });
      const delTaskProgress = await tx.delete(taskProgressUpdates).returning({ id: taskProgressUpdates.id });
      const delTaskAssignments = await tx.delete(taskAssignments).returning({ id: taskAssignments.id });
      const delTasks = await tx.delete(tasks).returning({ id: tasks.id });
      const delCapital = await tx.delete(capitalContributions).returning({ id: capitalContributions.id });
      const delNotifications = await tx.delete(notifications).returning({ id: notifications.id });
      // Clear operational audit logs while keeping any prior immutable system_data_reset entries
      const delOperationalAuditLogs = await tx
        .delete(auditLogs)
        .where(sql`${auditLogs.action} <> 'system_data_reset'`)
        .returning({ id: auditLogs.id });

      const counts = {
        operationalLockEvents: delLockEvents.length,
        reportRequests: delReportRequests.length,
        reportApprovals: delReportApprovals.length,
        adminComments: delAdminComments.length,
        reportVersions: delReportVersions.length,
        weeklyReports: delWeeklyReports.length,
        expenseReceipts: delExpenseReceipts.length,
        expenseRecords: delExpenseRecords.length,
        miningActivityRecords: delMiningActivity.length,
        goldProduction: delGoldProduction.length,
        taskProgressUpdates: delTaskProgress.length,
        taskAssignments: delTaskAssignments.length,
        tasks: delTasks.length,
        capitalContributions: delCapital.length,
        notifications: delNotifications.length,
        operationalAuditLogs: delOperationalAuditLogs.length,
      };

      const totalDeleted = Object.values(counts).reduce((sum, n) => sum + n, 0);

      // Record the reset event atomically inside the same transaction
      await tx.insert(auditLogs).values({
        actorUserId: actor.id,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'system_data_reset',
        entityType: 'system',
        entityId: 'operational_data',
        summary: `Admin ${actor.fullName || actor.email} reset all operational data (${totalDeleted} records removed). User accounts, authentication, roles, signatures, and system configuration were preserved.`,
        metadata: {
          deletedCounts: counts,
          totalDeleted,
          preserved: ['users', 'user_profiles', 'manager_signatures', 'expense_categories'],
        },
        isBackdated: false,
      });

      return counts;
    });

    await ensureDefaultExpenseCategories();

    const totalDeleted = Object.values(deletedCounts).reduce((sum, n) => sum + n, 0);
    res.json({
      ok: true,
      deletedCounts,
      totalDeleted,
      resetAt: resetAt.toISOString(),
    });
  } catch (err) {
    sendServerError(res, err, 'System data reset failed and was rolled back. No operational data was deleted.');
  }
});

// =========================================================================
// 4. DASHBOARD & FINANCE SUMMARY
// =========================================================================

app.get('/api/dashboard', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const startDate = typeof req.query.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.startDate)
      ? req.query.startDate
      : undefined;
    const endDate = typeof req.query.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.endDate)
      ? req.query.endDate
      : undefined;

    const financial = await getFinancialSummary({ startDate, endDate });
    const allTaskRows = await db.select().from(tasks).orderBy(desc(tasks.lastUpdatedAt));
    const enrichedTasks = await enrichTasks(allTaskRows);

    const taskStats = {
      total: enrichedTasks.length,
      active: enrichedTasks.filter((t) => t.status !== 'completed').length,
      completed: enrichedTasks.filter((t) => t.status === 'completed').length,
      almostCompleted: enrichedTasks.filter((t) => t.status === 'almost_completed').length,
      inProgress: enrichedTasks.filter((t) => t.status === 'in_progress').length,
      pending: enrichedTasks.filter((t) => t.status === 'pending').length,
      overdue: enrichedTasks.filter((t) => t.status === 'overdue').length,
      overallProgress:
        enrichedTasks.length > 0
          ? Number(
              (
                enrichedTasks.reduce((s, t) => s + t.progressPercent, 0) / enrichedTasks.length
              ).toFixed(2),
            )
          : 0,
    };

    const allProdRows = await db
      .select()
      .from(goldProduction)
      .orderBy(desc(goldProduction.productionTimestamp));
    const dashBounds =
      startDate && endDate ? getUtcBoundsForTZDateRange(startDate, endDate) : null;
    const prodRows = dashBounds
      ? allProdRows.filter((r) => {
          const dt =
            r.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(r.eventDate)
              ? new Date(`${r.eventDate}T12:00:00+03:00`)
              : r.productionTimestamp;
          return dt >= dashBounds.startUtc && dt <= dashBounds.endUtc;
        })
      : allProdRows;
    const goldSummary = {
      entriesCount: prodRows.length,
      totalOreMinedKg: Number(
        prodRows
          .reduce((s, r) => s + toKg(Number(r.oreMinedValue), r.oreMinedUnit as 'kg' | 'tonnes'), 0)
          .toFixed(2),
      ),
      totalOreProcessedKg: Number(
        prodRows
          .reduce(
            (s, r) => s + toKg(Number(r.oreProcessedValue), r.oreProcessedUnit as 'kg' | 'tonnes'),
            0,
          )
          .toFixed(2),
      ),
      totalRecoveredGoldGrams: Number(
        prodRows.reduce((s, r) => s + Number(r.recoveredGoldGrams), 0).toFixed(3),
      ),
      totalGrossDoreGrams: Number(
        prodRows.reduce((s, r) => s + Number(r.grossDoreWeightGrams), 0).toFixed(3),
      ),
      totalFineGoldGrams: Number(
        prodRows.reduce((s, r) => s + Number(r.fineGoldGrams), 0).toFixed(3),
      ),
      totalTargetGoldGrams: Number(
        prodRows.reduce((s, r) => s + Number(r.targetGoldGrams || 0), 0).toFixed(3),
      ),
      targetAchievementPercent: calculateTargetAchievementPercent(
        prodRows.reduce((s, r) => s + Number(r.fineGoldGrams), 0) ||
          prodRows.reduce((s, r) => s + Number(r.recoveredGoldGrams), 0),
        prodRows.reduce((s, r) => s + Number(r.targetGoldGrams || 0), 0),
      ),
    };

    const reportRows = await db.select().from(weeklyReports);
    const reportStats = {
      total: reportRows.length,
      awaitingReview: reportRows.filter(
        (r) => r.status === 'submitted' || r.status === 'resubmitted' || r.status === 'under_review',
      ).length,
      approved: reportRows.filter((r) => r.status === 'approved').length,
      correctionRequired: reportRows.filter((r) => r.status === 'correction_required').length,
      draft: reportRows.filter((r) => r.status === 'draft').length,
    };

    const recentActivity = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(12);

    const recentNotifications = await db
      .select()
      .from(notifications)
      .where(eq(notifications.recipientUserId, req.authUser!.id))
      .orderBy(desc(notifications.createdAt))
      .limit(8);

    const unreadCount = await db
      .select({ count: sql<string>`COUNT(*)` })
      .from(notifications)
      .where(and(eq(notifications.recipientUserId, req.authUser!.id), eq(notifications.isRead, false)));

    const operationalLock = await getOperationalLockState();

    res.json({
      financial,
      taskStats,
      goldSummary,
      reportStats,
      recentTasks: enrichedTasks.slice(0, 6),
      recentActivity,
      recentNotifications,
      unreadNotifications: Number(unreadCount[0]?.count ?? 0),
      operationalLock,
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to load dashboard data.');
  }
});

app.get('/api/finance/summary', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const startDate =
      typeof req.query.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.startDate)
        ? req.query.startDate
        : undefined;
    const endDate =
      typeof req.query.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.endDate)
        ? req.query.endDate
        : undefined;
    const summary = await getFinancialSummary({ startDate, endDate });
    res.json(summary);
  } catch (err) {
    sendServerError(res, err, 'Unable to compute financial summary.');
  }
});

// =========================================================================
// 5. CAPITAL MANAGEMENT (ADMIN WRITES ONLY)
// =========================================================================

app.get('/api/capital', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const rows = await db
      .select({
        id: capitalContributions.id,
        amountTzs: capitalContributions.amountTzs,
        contributionDate: capitalContributions.contributionDate,
        description: capitalContributions.description,
        source: capitalContributions.source,
        referenceNumber: capitalContributions.referenceNumber,
        isBackdated: capitalContributions.isBackdated,
        backdateReason: capitalContributions.backdateReason,
        createdAt: capitalContributions.createdAt,
        recordedByName: userProfiles.fullName,
      })
      .from(capitalContributions)
      .leftJoin(userProfiles, eq(capitalContributions.recordedBy, userProfiles.userId))
      .orderBy(desc(capitalContributions.contributionDate), desc(capitalContributions.createdAt));

    const totalCapital = rows.reduce((s, r) => s + Number(r.amountTzs || 0), 0);
    res.json({
      totalCapital,
      contributions: rows.map((r) => ({
        ...r,
        amountTzs: Number(r.amountTzs),
        createdAt: r.createdAt.toISOString(),
      })),
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to load capital contributions.');
  }
});

app.post('/api/capital', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    amountTzs: z.number().positive('Capital amount must be greater than 0.'),
    contributionDate: dateStrSchema.optional(),
    description: z.string().trim().min(2).max(300),
    source: z.string().trim().max(160).optional(),
    referenceNumber: z.string().trim().max(100).optional(),
    backdateReason: z.string().trim().max(300).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid capital entry.' });
    return;
  }

  const today = todayISOTZ();
  const contributionDate = parsed.data.contributionDate || today;
  const isBackdated = contributionDate < today;
  if (isBackdated && !parsed.data.backdateReason?.trim()) {
    res.status(400).json({ error: 'A reason is required for backdated capital entries.' });
    return;
  }

  try {
    const u = req.authUser!;
    const [created] = await db
      .insert(capitalContributions)
      .values({
        amountTzs: String(parsed.data.amountTzs.toFixed(2)),
        contributionDate,
        description: parsed.data.description,
        source: parsed.data.source ?? '',
        referenceNumber: parsed.data.referenceNumber ?? '',
        isBackdated,
        backdateReason: isBackdated ? parsed.data.backdateReason!.trim() : null,
        authorizedBy: u.id,
        recordedBy: u.id,
      })
      .returning();

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'capital_added',
      entityType: 'capital_contribution',
      entityId: created.id,
      summary: `Capital added: ${formatTZS(parsed.data.amountTzs)} — ${parsed.data.description}`,
      metadata: { amountTzs: parsed.data.amountTzs, contributionDate },
      isBackdated,
      backdateReason: isBackdated ? parsed.data.backdateReason!.trim() : null,
    });
    await notifyRole('manager', {
      title: 'New Capital Contribution',
      message: `Admin introduced ${formatTZS(parsed.data.amountTzs)} (${parsed.data.description}).`,
      type: 'capital_added',
      entityType: 'capital_contribution',
      entityId: created.id,
    });

    res.status(201).json({
      contribution: { ...created, amountTzs: Number(created.amountTzs) },
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to record capital contribution.');
  }
});

// =========================================================================
// 6. TASK MANAGEMENT
// =========================================================================

app.get('/api/tasks', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : undefined;
    const categoryFilter = typeof req.query.category === 'string' ? req.query.category : undefined;
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    const rows = await db.select().from(tasks).orderBy(desc(tasks.lastUpdatedAt));
    let enriched = await enrichTasks(rows);

    if (statusFilter && statusFilter !== 'all') {
      if (statusFilter === 'active') {
        enriched = enriched.filter((t) => t.status !== 'completed');
      } else {
        enriched = enriched.filter((t) => t.status === statusFilter);
      }
    }
    if (categoryFilter && categoryFilter !== 'all') {
      enriched = enriched.filter((t) => t.category === categoryFilter);
    }
    if (search) {
      enriched = enriched.filter(
        (t) =>
          t.title.toLowerCase().includes(search) ||
          t.category.toLowerCase().includes(search) ||
          t.assignedTeam.toLowerCase().includes(search),
      );
    }

    res.json({ tasks: enriched });
  } catch (err) {
    sendServerError(res, err, 'Unable to load tasks.');
  }
});

app.get('/api/tasks/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid task ID.' });
    return;
  }
  try {
    const rows = await db.select().from(tasks).where(eq(tasks.id, id)).limit(1);
    if (rows.length === 0) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    const [enriched] = await enrichTasks(rows);
    const history = await db
      .select({
        id: taskProgressUpdates.id,
        previousQuantity: taskProgressUpdates.previousQuantity,
        newQuantity: taskProgressUpdates.newQuantity,
        previousPercent: taskProgressUpdates.previousPercent,
        newPercent: taskProgressUpdates.newPercent,
        previousStatus: taskProgressUpdates.previousStatus,
        newStatus: taskProgressUpdates.newStatus,
        milestoneNote: taskProgressUpdates.milestoneNote,
        action: taskProgressUpdates.action,
        isBackdated: taskProgressUpdates.isBackdated,
        eventDate: taskProgressUpdates.eventDate,
        backdateReason: taskProgressUpdates.backdateReason,
        createdAt: taskProgressUpdates.createdAt,
        updatedByName: userProfiles.fullName,
      })
      .from(taskProgressUpdates)
      .leftJoin(userProfiles, eq(taskProgressUpdates.updatedBy, userProfiles.userId))
      .where(eq(taskProgressUpdates.taskId, id))
      .orderBy(desc(taskProgressUpdates.createdAt));

    const linkedExpenses = await db
      .select({
        id: expenseRecords.id,
        categoryName: expenseRecords.categoryName,
        amountTzs: expenseRecords.amountTzs,
        description: expenseRecords.description,
        payee: expenseRecords.payee,
        reviewStatus: expenseRecords.reviewStatus,
        entryType: expenseRecords.entryType,
        createdAt: expenseRecords.createdAt,
      })
      .from(expenseRecords)
      .where(eq(expenseRecords.taskId, id))
      .orderBy(desc(expenseRecords.createdAt));

    res.json({
      task: enriched,
      progressHistory: history.map((h) => ({
        ...h,
        previousQuantity: h.previousQuantity !== null ? Number(h.previousQuantity) : null,
        newQuantity: h.newQuantity !== null ? Number(h.newQuantity) : null,
        previousPercent: Number(h.previousPercent),
        newPercent: Number(h.newPercent),
        createdAt: h.createdAt.toISOString(),
      })),
      expenses: linkedExpenses.map((e) => ({
        ...e,
        amountTzs: Number(e.amountTzs),
        createdAt: e.createdAt.toISOString(),
      })),
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to load task details.');
  }
});

app.post('/api/tasks', requireAuth, requireManager, requireManagerUnlocked, async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    title: z.string().trim().max(160).optional(),
    category: z.string().trim().min(2, 'Select or enter a Task Category.').max(100),
    isCustomCategory: z.boolean().optional(),
    description: z.string().trim().max(1000).optional(),
    assignedTeam: z.string().trim().min(2).max(200),
    targetQuantity: z.number().nonnegative().nullable().optional(),
    measurementUnit: z.string().trim().max(40).optional(),
    useMilestoneMode: z.boolean().default(false),
    plannedBudgetTzs: z.number().nonnegative().default(0),
    deadlineDate: dateStrSchema,
    operationalNotes: z.string().trim().max(1000).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid task details.' });
    return;
  }

  // Enforce task-specific mining measurement unit rules when category matches a mining activity
  const miningSpec = getMiningTaskSpec(parsed.data.category);
  const canonicalCategory = miningSpec ? miningSpec.taskType : parsed.data.category;
  const requestedUnit = (parsed.data.measurementUnit ?? '').trim().toUpperCase();
  const hasQty =
    !parsed.data.useMilestoneMode &&
    typeof parsed.data.targetQuantity === 'number' &&
    parsed.data.targetQuantity > 0;

  let resolvedUnit = parsed.data.measurementUnit?.trim() ?? '';
  if (miningSpec) {
    if (miningSpec.requiresUnitChoice) {
      if (hasQty && !miningSpec.allowedUnits.includes(requestedUnit as 'VIROBA' | 'VINDOO')) {
        res.status(400).json({
          error: `For ${miningSpec.taskType}, you must select measurement unit VIROBA or VINDOO.`,
        });
        return;
      }
      resolvedUnit = miningSpec.allowedUnits.includes(requestedUnit as 'VIROBA' | 'VINDOO')
        ? requestedUnit
        : '';
    } else {
      resolvedUnit = miningSpec.defaultUnit;
    }
  } else if (!hasQty) {
    resolvedUnit = '';
  }

  try {
    const u = req.authUser!;
    const deadlineUtc = new Date(`${parsed.data.deadlineDate}T23:59:59+03:00`);
    const nowUtc = new Date();
    const initialStatus = resolveTaskStatus(0, deadlineUtc, nowUtc);
    const budgetTzs = Number(parsed.data.plannedBudgetTzs.toFixed(2));

    const result = await db.transaction(async (tx) => {
      let availableCapitalAfter: number | null = null;
      let budgetAllocationEntryId: number | null = null;

      if (budgetTzs > 0) {
        // Advisory lock serializes concurrent task budget allocations to prevent over-allocation
        await tx.execute(sql`SELECT pg_advisory_xact_lock(982341)`);

        const [capSumRow] = await tx
          .select({ total: sql<string>`COALESCE(SUM(${capitalContributions.amountTzs}), 0)` })
          .from(capitalContributions);
        const totalCapital = Number(capSumRow?.total ?? 0);

        const actualExpRows = await tx
          .select({
            taskId: expenseRecords.taskId,
            amountTzs: expenseRecords.amountTzs,
          })
          .from(expenseRecords)
          .where(sql`${expenseRecords.entryType} <> 'budget_allocation'`);

        let totalActualExpenses = 0;
        const spendByTask = new Map<number, number>();
        for (const row of actualExpRows) {
          const amt = Number(row.amountTzs || 0);
          totalActualExpenses += amt;
          if (row.taskId) {
            spendByTask.set(row.taskId, (spendByTask.get(row.taskId) ?? 0) + amt);
          }
        }

        const existingTasks = await tx
          .select({
            id: tasks.id,
            plannedBudgetTzs: tasks.plannedBudgetTzs,
            progressPercent: tasks.progressPercent,
            deadline: tasks.deadline,
          })
          .from(tasks);

        let remainingActiveBudgetCommitments = 0;
        for (const et of existingTasks) {
          const status = resolveTaskStatus(Number(et.progressPercent || 0), et.deadline, nowUtc);
          if (status !== 'completed') {
            const rem = Number(et.plannedBudgetTzs || 0) - (spendByTask.get(et.id) ?? 0);
            if (rem > 0) remainingActiveBudgetCommitments += rem;
          }
        }

        const availableCapital =
          totalCapital - totalActualExpenses - remainingActiveBudgetCommitments;
        if (budgetTzs > availableCapital + 0.009) {
          const err = new Error(
            `Insufficient available capital for this task budget. Available: ${formatTZS(Math.max(0, availableCapital))}, Requested: ${formatTZS(budgetTzs)}.`,
          ) as Error & { statusCode?: number };
          err.statusCode = 400;
          throw err;
        }
        availableCapitalAfter = Number((availableCapital - budgetTzs).toFixed(2));
      }

      const rawCustomTitle = (parsed.data.title ?? '').trim();
      const resolvedTitle = rawCustomTitle.length > 0 ? rawCustomTitle : canonicalCategory;
      const resolvedDescription =
        parsed.data.description?.trim() ||
        (rawCustomTitle.length > 0 && rawCustomTitle.toUpperCase() !== canonicalCategory.toUpperCase()
          ? rawCustomTitle
          : '');

      const [t] = await tx
        .insert(tasks)
        .values({
          title: resolvedTitle,
          category: canonicalCategory,
          isCustomCategory: miningSpec ? false : Boolean(parsed.data.isCustomCategory),
          description: resolvedDescription,
          targetQuantity: hasQty ? String(parsed.data.targetQuantity) : null,
          measurementUnit: hasQty || miningSpec ? resolvedUnit : '',
          actualCompletedQuantity: '0',
          useMilestoneMode: !hasQty,
          progressPercent: '0',
          plannedBudgetTzs: String(budgetTzs.toFixed(2)),
          deadline: deadlineUtc,
          status: initialStatus,
          operationalNotes: parsed.data.operationalNotes ?? '',
          assignedAt: nowUtc,
          lastUpdatedAt: nowUtc,
          createdBy: u.id,
        })
        .returning();

      await tx.insert(taskAssignments).values({
        taskId: t.id,
        teamOrWorkerName: parsed.data.assignedTeam,
        assignedBy: u.id,
        assignedAt: nowUtc,
      });

      await tx.insert(taskProgressUpdates).values({
        taskId: t.id,
        previousQuantity: hasQty ? '0' : null,
        newQuantity: hasQty ? '0' : null,
        previousPercent: '0',
        newPercent: '0',
        previousStatus: 'pending',
        newStatus: initialStatus,
        milestoneNote: `Task created and assigned to ${parsed.data.assignedTeam}.`,
        action: 'created',
        updatedBy: u.id,
      });

      if (budgetTzs > 0) {
        // Record task cost as an ACTUAL EXPENSE immediately deducted from capital (unique per task)
        const [existingCat] = await tx
          .select({ id: expenseCategories.id })
          .from(expenseCategories)
          .where(eq(expenseCategories.name, SYSTEM_TASK_COST_CATEGORY))
          .limit(1);
        let taskCostCategoryId = existingCat?.id;
        if (!taskCostCategoryId) {
          const [createdCat] = await tx
            .insert(expenseCategories)
            .values({ name: SYSTEM_TASK_COST_CATEGORY, isDefault: true })
            .onConflictDoNothing({ target: expenseCategories.name })
            .returning({ id: expenseCategories.id });
          if (createdCat) {
            taskCostCategoryId = createdCat.id;
          } else {
            const [refetched] = await tx
              .select({ id: expenseCategories.id })
              .from(expenseCategories)
              .where(eq(expenseCategories.name, SYSTEM_TASK_COST_CATEGORY))
              .limit(1);
            taskCostCategoryId = refetched.id;
          }
        }

        const [expRow] = await tx
          .insert(expenseRecords)
          .values({
            categoryId: taskCostCategoryId,
            categoryName: SYSTEM_TASK_COST_CATEGORY,
            amountTzs: String(budgetTzs.toFixed(2)),
            description: canonicalCategory,
            payee: parsed.data.assignedTeam,
            taskId: t.id,
            reviewStatus: 'pending_review',
            entryType: 'expense',
            recordedBy: u.id,
          })
          .returning({ id: expenseRecords.id });
        budgetAllocationEntryId = expRow.id;
      }

      return { task: t, taskCostExpenseId: budgetAllocationEntryId, availableCapitalAfter };
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: budgetTzs > 0 ? 'task_cost_expensed' : 'task_created',
      entityType: 'task',
      entityId: result.task.id,
      summary:
        budgetTzs > 0
          ? `Created task "${result.task.title}" (TASK-${result.task.id}) assigned to ${parsed.data.assignedTeam}. Recorded ${formatTZS(budgetTzs)} as Actual Expense #${result.taskCostExpenseId} and deducted from available capital.`
          : `Created task "${result.task.title}" assigned to ${parsed.data.assignedTeam} (Cost: ${formatTZS(0)}).`,
      metadata: {
        taskId: result.task.id,
        category: canonicalCategory,
        measurementUnit: resolvedUnit,
        plannedBudgetTzs: budgetTzs,
        taskCostExpenseId: result.taskCostExpenseId,
        availableCapitalAfter: result.availableCapitalAfter,
      },
    });

    await notifyRole('admin', {
      title: budgetTzs > 0 ? 'New Task & Actual Expense Recorded' : 'New Task Assigned',
      message:
        budgetTzs > 0
          ? `${u.fullName || u.email} assigned "${result.task.title}" and recorded ${formatTZS(budgetTzs)} as an actual expense deducted from capital.`
          : `${u.fullName || u.email} assigned "${result.task.title}" to ${parsed.data.assignedTeam}.`,
      type: 'task_assigned',
      entityType: 'task',
      entityId: result.task.id,
    });

    const [enriched] = await enrichTasks([result.task]);
    res.status(201).json({
      task: enriched,
      taskCostExpenseId: result.taskCostExpenseId,
      availableCapitalAfter: result.availableCapitalAfter,
    });
  } catch (err) {
    const statusCode =
      err && typeof err === 'object' && 'statusCode' in err
        ? Number((err as { statusCode?: number }).statusCode)
        : 500;
    if (statusCode === 400 && err instanceof Error) {
      res.status(400).json({ error: err.message });
      return;
    }
    if (isUniqueViolation(err)) {
      res.status(409).json({ error: 'Duplicate task cost deduction blocked for this task.' });
      return;
    }
    sendServerError(res, err, 'Unable to create task.');
  }
});

// Edit task cost: deducts or refunds ONLY the difference via an auditable adjustment (never overwrites history)
app.patch('/api/tasks/:id/cost', requireAuth, requireManager, requireManagerUnlocked, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const parsed = z
    .object({
      newCostTzs: z.number().nonnegative('Task cost cannot be negative.'),
      reason: z.string().trim().min(3, 'Enter a brief reason for the cost change.').max(400),
    })
    .safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: parsed.error?.issues[0]?.message || 'Invalid task cost update.' });
    return;
  }

  try {
    const u = req.authUser!;
    const newCost = Number(parsed.data.newCostTzs.toFixed(2));
    const nowUtc = new Date();

    const result = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(982341)`);

      const [existingTask] = await tx.select().from(tasks).where(eq(tasks.id, id)).limit(1);
      if (!existingTask) {
        const err = new Error('Task not found.') as Error & { statusCode?: number };
        err.statusCode = 404;
        throw err;
      }

      const currentCost = Number(existingTask.plannedBudgetTzs || 0);
      const delta = Number((newCost - currentCost).toFixed(2));
      if (Math.abs(delta) < 0.009) {
        const err = new Error('New task cost is identical to the current recorded cost.') as Error & {
          statusCode?: number;
        };
        err.statusCode = 400;
        throw err;
      }

      if (delta > 0) {
        const [capSumRow] = await tx
          .select({ total: sql<string>`COALESCE(SUM(${capitalContributions.amountTzs}), 0)` })
          .from(capitalContributions);
        const totalCapital = Number(capSumRow?.total ?? 0);

        const actualExpRows = await tx
          .select({ taskId: expenseRecords.taskId, amountTzs: expenseRecords.amountTzs })
          .from(expenseRecords)
          .where(sql`${expenseRecords.entryType} <> 'budget_allocation'`);

        let totalActualExpenses = 0;
        const spendByTask = new Map<number, number>();
        for (const row of actualExpRows) {
          const amt = Number(row.amountTzs || 0);
          totalActualExpenses += amt;
          if (row.taskId) spendByTask.set(row.taskId, (spendByTask.get(row.taskId) ?? 0) + amt);
        }

        const allTasksRows = await tx
          .select({
            id: tasks.id,
            plannedBudgetTzs: tasks.plannedBudgetTzs,
            progressPercent: tasks.progressPercent,
            deadline: tasks.deadline,
          })
          .from(tasks);

        let remainingActiveCommitments = 0;
        for (const et of allTasksRows) {
          const st = resolveTaskStatus(Number(et.progressPercent || 0), et.deadline, nowUtc);
          if (st !== 'completed') {
            const rem = Number(et.plannedBudgetTzs || 0) - (spendByTask.get(et.id) ?? 0);
            if (rem > 0) remainingActiveCommitments += rem;
          }
        }

        const availableCapital = totalCapital - totalActualExpenses - remainingActiveCommitments;
        if (delta > availableCapital + 0.009) {
          const err = new Error(
            `Insufficient available capital for the additional cost of ${formatTZS(delta)}. Available: ${formatTZS(Math.max(0, availableCapital))}.`,
          ) as Error & { statusCode?: number };
          err.statusCode = 400;
          throw err;
        }
      }

      const [assignRow] = await tx
        .select({ teamOrWorkerName: taskAssignments.teamOrWorkerName })
        .from(taskAssignments)
        .where(eq(taskAssignments.taskId, id))
        .limit(1);

      const [origTaskCost] = await tx
        .select({ id: expenseRecords.id })
        .from(expenseRecords)
        .where(
          and(
            eq(expenseRecords.taskId, id),
            eq(expenseRecords.categoryName, SYSTEM_TASK_COST_CATEGORY),
            eq(expenseRecords.entryType, 'expense'),
          ),
        )
        .limit(1);

      const [existingCat] = await tx
        .select({ id: expenseCategories.id })
        .from(expenseCategories)
        .where(eq(expenseCategories.name, SYSTEM_TASK_COST_CATEGORY))
        .limit(1);
      let taskCostCategoryId = existingCat?.id;
      if (!taskCostCategoryId) {
        const [createdCat] = await tx
          .insert(expenseCategories)
          .values({ name: SYSTEM_TASK_COST_CATEGORY, isDefault: true })
          .onConflictDoNothing({ target: expenseCategories.name })
          .returning({ id: expenseCategories.id });
        if (createdCat) {
          taskCostCategoryId = createdCat.id;
        } else {
          const [refetched] = await tx
            .select({ id: expenseCategories.id })
            .from(expenseCategories)
            .where(eq(expenseCategories.name, SYSTEM_TASK_COST_CATEGORY))
            .limit(1);
          taskCostCategoryId = refetched.id;
        }
      }

      const [adjRow] = await tx
        .insert(expenseRecords)
        .values({
          categoryId: taskCostCategoryId,
          categoryName: SYSTEM_TASK_COST_CATEGORY,
          amountTzs: String(delta.toFixed(2)),
          description: `${existingTask.title} — Cost ${delta > 0 ? 'increase' : 'refund'}: ${parsed.data.reason}`,
          payee: assignRow?.teamOrWorkerName || 'Assigned Team',
          taskId: id,
          parentExpenseId: origTaskCost?.id ?? null,
          entryType: delta < 0 ? 'reversal' : 'adjustment',
          reviewStatus: 'pending_review',
          recordedBy: u.id,
        })
        .returning({ id: expenseRecords.id });

      const [updatedTask] = await tx
        .update(tasks)
        .set({
          plannedBudgetTzs: String(newCost.toFixed(2)),
          lastUpdatedAt: nowUtc,
        })
        .where(eq(tasks.id, id))
        .returning();

      return { task: updatedTask, adjustmentExpenseId: adjRow.id, delta, previousCost: currentCost };
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'task_cost_adjusted',
      entityType: 'task',
      entityId: id,
      summary: `Adjusted task cost for "${result.task.title}" (TASK-${id}) from ${formatTZS(result.previousCost)} to ${formatTZS(newCost)} (difference: ${formatTZS(result.delta)}, Adjustment #${result.adjustmentExpenseId}).`,
      metadata: {
        previousCost: result.previousCost,
        newCost,
        delta: result.delta,
        adjustmentExpenseId: result.adjustmentExpenseId,
        reason: parsed.data.reason,
      },
    });

    await notifyRole('admin', {
      title: 'Task Cost Adjusted',
      message: `${u.fullName || u.email} adjusted "${result.task.title}" cost by ${formatTZS(result.delta)} (Reason: ${parsed.data.reason}).`,
      type: 'expense_recorded',
      entityType: 'task',
      entityId: id,
    });

    const [enriched] = await enrichTasks([result.task]);
    res.json({
      task: enriched,
      adjustmentExpenseId: result.adjustmentExpenseId,
      deltaTzs: result.delta,
    });
  } catch (err) {
    const statusCode =
      err && typeof err === 'object' && 'statusCode' in err
        ? Number((err as { statusCode?: number }).statusCode)
        : 500;
    if ((statusCode === 400 || statusCode === 404) && err instanceof Error) {
      res.status(statusCode).json({ error: err.message });
      return;
    }
    sendServerError(res, err, 'Unable to adjust task cost.');
  }
});

// Edit task target (and allowed unit for KUSHUSHA MAWE): immediately recalculates progress & syncs Gold Production via single source of truth
app.patch(
  '/api/tasks/:id/target',
  requireAuth,
  requireManager,
  requireManagerUnlocked,
  async (req: AuthRequest, res: Response) => {
    const id = parseId(req.params.id);
    const parsed = z
      .object({
        targetQuantity: z.number().positive('Target quantity must be greater than 0.'),
        measurementUnit: z.string().trim().max(40).optional(),
        reason: z.string().trim().min(3, 'Enter a brief reason for editing the task target.').max(400),
      })
      .safeParse(req.body);
    if (!id || !parsed.success) {
      res.status(400).json({ error: parsed.error?.issues[0]?.message || 'Invalid task target update.' });
      return;
    }

    try {
      const existingRows = await db.select().from(tasks).where(eq(tasks.id, id)).limit(1);
      if (existingRows.length === 0) {
        res.status(404).json({ error: 'Task not found.' });
        return;
      }
      const current = existingRows[0];
      if (current.useMilestoneMode) {
        res.status(400).json({ error: 'Milestone-mode tasks do not have a quantity target to edit.' });
        return;
      }

      const miningSpec = getMiningTaskSpec(current.category);
      const requestedUnit = (parsed.data.measurementUnit ?? '').trim().toUpperCase();
      let resolvedUnit = (current.measurementUnit ?? '').trim();

      if (miningSpec) {
        if (miningSpec.requiresUnitChoice) {
          const candidate = requestedUnit || resolvedUnit.toUpperCase();
          if (!miningSpec.allowedUnits.includes(candidate as 'VIROBA' | 'VINDOO')) {
            res.status(400).json({
              error: `For ${miningSpec.taskType}, measurement unit must be VIROBA or VINDOO.`,
            });
            return;
          }
          resolvedUnit = candidate;
        } else {
          if (requestedUnit && requestedUnit !== miningSpec.defaultUnit) {
            res.status(400).json({
              error: `${miningSpec.taskType} must use measurement unit ${miningSpec.defaultUnit}.`,
            });
            return;
          }
          resolvedUnit = miningSpec.defaultUnit;
        }
      } else if (parsed.data.measurementUnit?.trim()) {
        resolvedUnit = parsed.data.measurementUnit.trim();
      }

      const prevTarget = current.targetQuantity !== null ? Number(current.targetQuantity) : 0;
      const prevUnit = (current.measurementUnit ?? '').trim();
      const newTarget = Number(parsed.data.targetQuantity.toFixed(3));
      if (Math.abs(newTarget - prevTarget) < 0.0005 && resolvedUnit.toUpperCase() === prevUnit.toUpperCase()) {
        res.status(400).json({ error: 'New target and unit match the current values.' });
        return;
      }

      const u = req.authUser!;
      const actualQty = Number(current.actualCompletedQuantity || 0);
      const prevPct = Number(current.progressPercent || 0);
      const prevStatus = resolveTaskStatus(prevPct, current.deadline);
      const newPct = calculateTaskProgress(actualQty, newTarget, false);
      const nowUtc = new Date();
      const newStatus = resolveTaskStatus(newPct, current.deadline, nowUtc);
      const justCompleted = newPct >= 100 && prevPct < 100;

      const updated = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(tasks)
          .set({
            targetQuantity: String(newTarget),
            measurementUnit: resolvedUnit,
            progressPercent: String(newPct.toFixed(2)),
            status: newStatus,
            completedAt: justCompleted ? nowUtc : newPct >= 100 ? current.completedAt ?? nowUtc : null,
            lastUpdatedAt: nowUtc,
          })
          .where(eq(tasks.id, id))
          .returning();

        await tx.insert(taskProgressUpdates).values({
          taskId: id,
          previousQuantity: String(actualQty),
          newQuantity: String(actualQty),
          previousPercent: String(prevPct.toFixed(2)),
          newPercent: String(newPct.toFixed(2)),
          previousStatus: prevStatus,
          newStatus,
          milestoneNote: `Target updated: ${prevTarget} ${prevUnit || ''} → ${newTarget} ${resolvedUnit}. Reason: ${parsed.data.reason}`,
          action: 'target_updated',
          updatedBy: u.id,
        });

        return row;
      });

      await writeAuditLog({
        actorUserId: u.id,
        actorEmail: u.email,
        actorRole: u.role,
        action: 'task_target_updated',
        entityType: 'task',
        entityId: id,
        summary: `Updated target for "${current.title}" (TASK-${id}) from ${prevTarget} ${prevUnit} to ${newTarget} ${resolvedUnit} (Reason: ${parsed.data.reason}).`,
        metadata: {
          taskId: id,
          previousTarget: prevTarget,
          previousUnit: prevUnit,
          newTarget,
          newUnit: resolvedUnit,
          newProgressPercent: newPct,
          reason: parsed.data.reason,
        },
      });

      await notifyRole('admin', {
        title: 'Task Target Updated',
        message: `${u.fullName || u.email} updated "${current.title}" target to ${newTarget} ${resolvedUnit} (now synced with Gold Production).`,
        type: 'task_progress',
        entityType: 'task',
        entityId: id,
      });

      const [enriched] = await enrichTasks([updated]);
      res.json({ task: enriched });
    } catch (err) {
      sendServerError(res, err, 'Unable to update task target.');
    }
  },
);

app.post('/api/tasks/:id/progress', requireAuth, requireManager, requireManagerUnlocked, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const schema = z.object({
    actualCompletedQuantity: z.number().nonnegative().optional(),
    milestonePercent: z.number().min(0).max(100).optional(),
    milestoneNote: z.string().trim().max(600).optional(),
    operationalNotes: z.string().trim().max(1000).optional(),
    eventDate: dateStrSchema.optional(),
    backdateReason: z.string().trim().max(300).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: parsed.error?.issues[0]?.message || 'Invalid progress update.' });
    return;
  }

  const today = todayISOTZ();
  const isBackdated = Boolean(parsed.data.eventDate && parsed.data.eventDate < today);
  if (isBackdated && !parsed.data.backdateReason?.trim()) {
    res.status(400).json({ error: 'A reason is required for backdated progress entries.' });
    return;
  }

  try {
    const existingRows = await db.select().from(tasks).where(eq(tasks.id, id)).limit(1);
    if (existingRows.length === 0) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    const current = existingRows[0];
    const u = req.authUser!;
    const targetQty = current.targetQuantity !== null ? Number(current.targetQuantity) : null;
    const prevQty = Number(current.actualCompletedQuantity || 0);
    const prevPct = Number(current.progressPercent || 0);
    const prevStatus = resolveTaskStatus(prevPct, current.deadline);

    const newQty = current.useMilestoneMode
      ? prevQty
      : parsed.data.actualCompletedQuantity !== undefined
        ? parsed.data.actualCompletedQuantity
        : prevQty;

    const newPct = calculateTaskProgress(
      newQty,
      targetQty,
      current.useMilestoneMode,
      parsed.data.milestonePercent,
    );
    const nowUtc = new Date();
    const newStatus = resolveTaskStatus(newPct, current.deadline, nowUtc);
    const justCompleted = newPct >= 100 && prevPct < 100;

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(tasks)
        .set({
          actualCompletedQuantity: String(newQty),
          progressPercent: String(newPct.toFixed(2)),
          status: newStatus,
          completedAt: justCompleted ? nowUtc : newPct >= 100 ? current.completedAt ?? nowUtc : null,
          operationalNotes:
            parsed.data.operationalNotes !== undefined
              ? parsed.data.operationalNotes
              : current.operationalNotes,
          lastUpdatedAt: nowUtc,
        })
        .where(eq(tasks.id, id))
        .returning();

      await tx.insert(taskProgressUpdates).values({
        taskId: id,
        previousQuantity: current.useMilestoneMode ? null : String(prevQty),
        newQuantity: current.useMilestoneMode ? null : String(newQty),
        previousPercent: String(prevPct.toFixed(2)),
        newPercent: String(newPct.toFixed(2)),
        previousStatus: prevStatus,
        newStatus,
        milestoneNote: parsed.data.milestoneNote ?? '',
        action: justCompleted ? 'completed' : 'progress_update',
        updatedBy: u.id,
        isBackdated,
        eventDate: isBackdated ? parsed.data.eventDate! : null,
        backdateReason: isBackdated ? parsed.data.backdateReason!.trim() : null,
      });

      return row;
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: justCompleted ? 'task_completed' : 'task_progress_updated',
      entityType: 'task',
      entityId: id,
      summary: `${current.title}: progress updated from ${prevPct}% to ${newPct}% (${newStatus}).`,
      isBackdated,
      backdateReason: isBackdated ? parsed.data.backdateReason!.trim() : null,
    });

    const otherRole = u.role === 'admin' ? 'manager' : 'admin';
    await notifyRole(otherRole, {
      title: justCompleted ? '🎉 Task Completed' : 'Task Progress Updated',
      message: `"${current.title}" reached ${newPct}% (${u.fullName || u.email}).`,
      type: justCompleted ? 'task_completed' : 'task_progress',
      entityType: 'task',
      entityId: id,
    });

    const [enriched] = await enrichTasks([updated]);
    res.json({ task: enriched });
  } catch (err) {
    sendServerError(res, err, 'Unable to update task progress.');
  }
});

app.post('/api/tasks/:id/reopen', requireAuth, requireManager, requireManagerUnlocked, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const parsed = z
    .object({
      reason: z.string().trim().min(3).max(400),
      newPercent: z.number().min(0).max(99).optional(),
    })
    .safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: parsed.error?.issues[0]?.message || 'Provide a reason to reopen this task.' });
    return;
  }

  try {
    const existingRows = await db.select().from(tasks).where(eq(tasks.id, id)).limit(1);
    if (existingRows.length === 0) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    const current = existingRows[0];
    const u = req.authUser!;
    const prevPct = Number(current.progressPercent || 0);
    const targetQty = current.targetQuantity !== null ? Number(current.targetQuantity) : null;
    const newPct = parsed.data.newPercent ?? 75;
    const newQty =
      !current.useMilestoneMode && targetQty && targetQty > 0
        ? Number(((newPct / 100) * targetQty).toFixed(3))
        : Number(current.actualCompletedQuantity || 0);
    const nowUtc = new Date();
    const newStatus = resolveTaskStatus(newPct, current.deadline, nowUtc);

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(tasks)
        .set({
          actualCompletedQuantity: String(newQty),
          progressPercent: String(newPct.toFixed(2)),
          status: newStatus,
          reopenedCount: current.reopenedCount + 1,
          lastUpdatedAt: nowUtc,
        })
        .where(eq(tasks.id, id))
        .returning();

      await tx.insert(taskProgressUpdates).values({
        taskId: id,
        previousQuantity: current.useMilestoneMode ? null : current.actualCompletedQuantity,
        newQuantity: current.useMilestoneMode ? null : String(newQty),
        previousPercent: String(prevPct.toFixed(2)),
        newPercent: String(newPct.toFixed(2)),
        previousStatus: 'completed',
        newStatus,
        milestoneNote: `Reopened: ${parsed.data.reason}`,
        action: 'reopened',
        updatedBy: u.id,
      });

      return row;
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'task_reopened',
      entityType: 'task',
      entityId: id,
      summary: `Reopened completed task "${current.title}" (Reason: ${parsed.data.reason}). Previous completion timestamp preserved in history.`,
    });

    const [enriched] = await enrichTasks([updated]);
    res.json({ task: enriched });
  } catch (err) {
    sendServerError(res, err, 'Unable to reopen task.');
  }
});

// =========================================================================
// 7. EXPENSE CATEGORIES, RECORDS, CORRECTIONS & RECEIPTS
// =========================================================================

app.get('/api/expense-categories', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    await ensureDefaultExpenseCategories();
    const rows = await db.select().from(expenseCategories).orderBy(expenseCategories.id);
    res.json({ categories: rows });
  } catch (err) {
    sendServerError(res, err, 'Unable to load expense categories.');
  }
});

app.post('/api/expense-categories', requireAuth, requireManager, requireManagerUnlocked, async (req: AuthRequest, res: Response) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(100) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid category name.' });
    return;
  }
  try {
    const [created] = await db
      .insert(expenseCategories)
      .values({ name: parsed.data.name, isDefault: false, createdBy: req.authUser!.id })
      .returning();
    await writeAuditLog({
      actorUserId: req.authUser!.id,
      actorEmail: req.authUser!.email,
      actorRole: req.authUser!.role,
      action: 'expense_category_created',
      entityType: 'expense_category',
      entityId: created.id,
      summary: `Added custom expense category "${created.name}".`,
    });
    res.status(201).json({ category: created });
  } catch {
    res.status(409).json({ error: 'That expense category already exists.' });
  }
});

app.get('/api/expenses', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const categoryId = req.query.categoryId ? parseId(String(req.query.categoryId)) : null;
    const taskId = req.query.taskId ? parseId(String(req.query.taskId)) : null;
    const reviewStatus = typeof req.query.reviewStatus === 'string' ? req.query.reviewStatus : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const startDate =
      typeof req.query.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.startDate)
        ? req.query.startDate
        : '';
    const endDate =
      typeof req.query.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.endDate)
        ? req.query.endDate
        : '';

    const rows = await db
      .select({
        id: expenseRecords.id,
        categoryId: expenseRecords.categoryId,
        categoryName: expenseRecords.categoryName,
        amountTzs: expenseRecords.amountTzs,
        description: expenseRecords.description,
        payee: expenseRecords.payee,
        taskId: expenseRecords.taskId,
        reviewStatus: expenseRecords.reviewStatus,
        reviewNote: expenseRecords.reviewNote,
        reviewedAt: expenseRecords.reviewedAt,
        parentExpenseId: expenseRecords.parentExpenseId,
        entryType: expenseRecords.entryType,
        isBackdated: expenseRecords.isBackdated,
        eventDate: expenseRecords.eventDate,
        backdateReason: expenseRecords.backdateReason,
        createdAt: expenseRecords.createdAt,
        recordedByName: userProfiles.fullName,
        taskTitle: tasks.title,
        taskCategory: tasks.category,
      })
      .from(expenseRecords)
      .leftJoin(userProfiles, eq(expenseRecords.recordedBy, userProfiles.userId))
      .leftJoin(tasks, eq(expenseRecords.taskId, tasks.id))
      .orderBy(desc(expenseRecords.createdAt));

    const expenseIds = rows.map((r) => r.id);
    const receipts = expenseIds.length
      ? await db
          .select({
            id: expenseReceipts.id,
            expenseId: expenseReceipts.expenseId,
            fileName: expenseReceipts.fileName,
            mimeType: expenseReceipts.mimeType,
            fileSize: expenseReceipts.fileSize,
          })
          .from(expenseReceipts)
          .where(inArray(expenseReceipts.expenseId, expenseIds))
      : [];

    const receiptMap = new Map<number, typeof receipts>();
    for (const r of receipts) {
      const arr = receiptMap.get(r.expenseId) ?? [];
      arr.push(r);
      receiptMap.set(r.expenseId, arr);
    }

    let filtered = rows.map((r) => ({
      ...r,
      amountTzs: Number(r.amountTzs),
      createdAt: r.createdAt.toISOString(),
      reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
      receipts: receiptMap.get(r.id) ?? [],
    }));

    if (categoryId) filtered = filtered.filter((r) => r.categoryId === categoryId);
    if (taskId) filtered = filtered.filter((r) => r.taskId === taskId);
    if (reviewStatus && reviewStatus !== 'all') {
      filtered = filtered.filter((r) => r.reviewStatus === reviewStatus);
    }
    if (search) {
      filtered = filtered.filter(
        (r) =>
          r.description.toLowerCase().includes(search) ||
          r.payee.toLowerCase().includes(search) ||
          r.categoryName.toLowerCase().includes(search) ||
          (r.taskTitle ?? '').toLowerCase().includes(search),
      );
    }
    if (startDate && endDate) {
      const startUtc = new Date(`${startDate}T00:00:00+03:00`);
      const endUtc = new Date(`${endDate}T23:59:59.999+03:00`);
      filtered = filtered.filter((r) => {
        const dt =
          r.eventDate && /^\d{4}-\d{2}-\d{2}$/.test(r.eventDate)
            ? new Date(`${r.eventDate}T12:00:00+03:00`)
            : new Date(r.createdAt);
        return dt >= startUtc && dt <= endUtc;
      });
    }

    res.json({ expenses: filtered });
  } catch (err) {
    sendServerError(res, err, 'Unable to load expense records.');
  }
});

app.post('/api/expenses', requireAuth, requireManager, requireManagerUnlocked, async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    categoryId: z.number().int().positive(),
    amountTzs: z.number().positive('Expense amount must be greater than 0.'),
    description: z.string().trim().min(2).max(500),
    payee: z.string().trim().min(2).max(160),
    taskId: z.number().int().positive().nullable().optional(),
    eventDate: dateStrSchema.optional(),
    backdateReason: z.string().trim().max(300).optional(),
    receipt: z
      .object({
        fileName: z.string().min(1).max(160),
        dataUrl: z.string().min(20),
      })
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid expense details.' });
    return;
  }

  let receiptChecked: { mimeType: string; base64: string; byteLength: number; fileName: string } | null = null;
  if (parsed.data.receipt) {
    const check = validateAttachmentDataUrl(parsed.data.receipt.dataUrl, 'receipt');
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    receiptChecked = {
      ...check,
      fileName: sanitizeFileName(parsed.data.receipt.fileName),
    };
  }

  const today = todayISOTZ();
  const isBackdated = Boolean(parsed.data.eventDate && parsed.data.eventDate < today);
  if (isBackdated && !parsed.data.backdateReason?.trim()) {
    res.status(400).json({ error: 'A reason is required for backdated expense entries.' });
    return;
  }

  try {
    const [cat] = await db
      .select()
      .from(expenseCategories)
      .where(eq(expenseCategories.id, parsed.data.categoryId))
      .limit(1);
    if (!cat) {
      res.status(404).json({ error: 'Expense category not found.' });
      return;
    }
    if (cat.name === SYSTEM_TASK_COST_CATEGORY || cat.name === 'Task Budget Allocation') {
      res.status(400).json({
        error: 'Task Cost is recorded automatically when creating a task or editing its cost.',
      });
      return;
    }
    if (parsed.data.taskId) {
      const [taskExists] = await db
        .select({ id: tasks.id })
        .from(tasks)
        .where(eq(tasks.id, parsed.data.taskId))
        .limit(1);
      if (!taskExists) {
        res.status(404).json({ error: 'Selected task not found.' });
        return;
      }
    }

    const u = req.authUser!;
    const created = await db.transaction(async (tx) => {
      const [exp] = await tx
        .insert(expenseRecords)
        .values({
          categoryId: cat.id,
          categoryName: cat.name,
          amountTzs: String(parsed.data.amountTzs.toFixed(2)),
          description: parsed.data.description,
          payee: parsed.data.payee,
          taskId: parsed.data.taskId ?? null,
          reviewStatus: 'pending_review',
          entryType: 'expense',
          recordedBy: u.id,
          isBackdated,
          eventDate: isBackdated ? parsed.data.eventDate! : null,
          backdateReason: isBackdated ? parsed.data.backdateReason!.trim() : null,
        })
        .returning();

      if (receiptChecked) {
        await tx.insert(expenseReceipts).values({
          expenseId: exp.id,
          fileName: receiptChecked.fileName,
          mimeType: receiptChecked.mimeType,
          fileSize: receiptChecked.byteLength,
          contentBase64: receiptChecked.base64,
          uploadedBy: u.id,
        });
      }
      return exp;
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'expense_recorded',
      entityType: 'expense_record',
      entityId: created.id,
      summary: `Recorded ${formatTZS(parsed.data.amountTzs)} (${cat.name}) paid to ${parsed.data.payee}.`,
      metadata: { categoryName: cat.name, amountTzs: parsed.data.amountTzs, hasReceipt: Boolean(receiptChecked) },
      isBackdated,
      backdateReason: isBackdated ? parsed.data.backdateReason!.trim() : null,
    });

    if (u.role === 'manager') {
      await notifyRole('admin', {
        title: 'New Expense Recorded',
        message: `${u.fullName || u.email} logged ${formatTZS(parsed.data.amountTzs)} for ${cat.name}.`,
        type: 'expense_recorded',
        entityType: 'expense_record',
        entityId: created.id,
      });
    }

    const postFin = await getFinancialSummary();
    res.status(201).json({
      expense: { ...created, amountTzs: Number(created.amountTzs) },
      negativeCashWarning: postFin.cashBalance < 0,
      cashBalance: postFin.cashBalance,
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to record expense.');
  }
});

// Auditable adjustment/correction (never deletes or overwrites original record!)
app.post('/api/expenses/:id/correct', requireAuth, requireManager, requireManagerUnlocked, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const parsed = z
    .object({
      deltaAmountTzs: z.number().refine((v) => v !== 0, 'Adjustment amount cannot be zero.'),
      reason: z.string().trim().min(4).max(500),
    })
    .safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: parsed.error?.issues[0]?.message || 'Invalid correction details.' });
    return;
  }

  try {
    const [orig] = await db
      .select()
      .from(expenseRecords)
      .where(eq(expenseRecords.id, id))
      .limit(1);
    if (!orig) {
      res.status(404).json({ error: 'Original expense not found.' });
      return;
    }
    if (orig.entryType === 'budget_allocation' || orig.categoryName === SYSTEM_TASK_COST_CATEGORY) {
      res.status(400).json({
        error: 'Use Edit Task Cost on the Tasks screen to deduct or refund the difference for a task cost.',
      });
      return;
    }

    const u = req.authUser!;
    const adj = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(expenseRecords)
        .values({
          categoryId: orig.categoryId,
          categoryName: orig.categoryName,
          amountTzs: String(parsed.data.deltaAmountTzs.toFixed(2)),
          description: `Correction to Expense #${orig.id}: ${parsed.data.reason}`,
          payee: orig.payee,
          taskId: orig.taskId,
          reviewStatus: 'pending_review',
          parentExpenseId: orig.id,
          entryType: parsed.data.deltaAmountTzs < 0 ? 'reversal' : 'adjustment',
          recordedBy: u.id,
        })
        .returning();

      await tx
        .update(expenseRecords)
        .set({ reviewStatus: 'corrected' })
        .where(eq(expenseRecords.id, orig.id));

      return row;
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'expense_adjusted',
      entityType: 'expense_record',
      entityId: adj.id,
      summary: `Auditable adjustment (${formatTZS(parsed.data.deltaAmountTzs)}) linked to Expense #${orig.id}: ${parsed.data.reason}`,
    });

    res.status(201).json({ adjustment: { ...adj, amountTzs: Number(adj.amountTzs) } });
  } catch (err) {
    sendServerError(res, err, 'Unable to post expense adjustment.');
  }
});

// Admin reviews/flags/disputes an expense entry
app.post('/api/expenses/:id/review', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const parsed = z
    .object({
      reviewStatus: z.enum(['approved', 'flagged', 'disputed']),
      reviewNote: z.string().trim().max(500).optional(),
    })
    .safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Invalid review action.' });
    return;
  }

  try {
    const u = req.authUser!;
    const [updated] = await db
      .update(expenseRecords)
      .set({
        reviewStatus: parsed.data.reviewStatus,
        reviewNote: parsed.data.reviewNote ?? null,
        reviewedBy: u.id,
        reviewedAt: new Date(),
      })
      .where(eq(expenseRecords.id, id))
      .returning();
    if (!updated) {
      res.status(404).json({ error: 'Expense not found.' });
      return;
    }

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: 'admin',
      action: `expense_${parsed.data.reviewStatus}`,
      entityType: 'expense_record',
      entityId: id,
      summary: `Admin marked Expense #${id} (${formatTZS(updated.amountTzs)}) as ${parsed.data.reviewStatus}.`,
    });

    await createNotification({
      recipientUserId: updated.recordedBy,
      title: `Expense ${parsed.data.reviewStatus.charAt(0).toUpperCase() + parsed.data.reviewStatus.slice(1)}`,
      message: `Expense #${id} (${updated.categoryName}) marked ${parsed.data.reviewStatus}${parsed.data.reviewNote ? `: ${parsed.data.reviewNote}` : '.'}`,
      type: 'expense_review',
      entityType: 'expense_record',
      entityId: id,
    });

    res.json({ expense: { ...updated, amountTzs: Number(updated.amountTzs) } });
  } catch (err) {
    sendServerError(res, err, 'Unable to update expense review status.');
  }
});

app.get('/api/receipts/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid receipt ID.' });
    return;
  }
  try {
    const [receipt] = await db
      .select()
      .from(expenseReceipts)
      .where(eq(expenseReceipts.id, id))
      .limit(1);
    if (!receipt) {
      res.status(404).json({ error: 'Receipt not found.' });
      return;
    }
    const buf = Buffer.from(receipt.contentBase64, 'base64');
    res.setHeader('Content-Type', receipt.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${sanitizeFileName(receipt.fileName)}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(buf);
  } catch (err) {
    sendServerError(res, err, 'Unable to retrieve receipt.');
  }
});

// =========================================================================
// 8. GOLD PRODUCTION MANAGEMENT
// =========================================================================

app.get('/api/gold-production/task-sync', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const sync = await getSynchronizedTaskProduction();
    res.json(sync);
  } catch (err) {
    sendServerError(res, err, 'Unable to load synchronized task production data.');
  }
});

app.get('/api/gold-production', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const rows = await db
      .select({
        id: goldProduction.id,
        oreMinedValue: goldProduction.oreMinedValue,
        oreMinedUnit: goldProduction.oreMinedUnit,
        oreProcessedValue: goldProduction.oreProcessedValue,
        oreProcessedUnit: goldProduction.oreProcessedUnit,
        estimatedGradeGt: goldProduction.estimatedGradeGt,
        labAssayGradeGt: goldProduction.labAssayGradeGt,
        recoveredGoldGrams: goldProduction.recoveredGoldGrams,
        grossDoreWeightGrams: goldProduction.grossDoreWeightGrams,
        finenessPpt: goldProduction.finenessPpt,
        fineGoldGrams: goldProduction.fineGoldGrams,
        targetGoldGrams: goldProduction.targetGoldGrams,
        targetAchievementPercent: goldProduction.targetAchievementPercent,
        taskId: goldProduction.taskId,
        supportingDocName: goldProduction.supportingDocName,
        supportingDocMime: goldProduction.supportingDocMime,
        operationalNotes: goldProduction.operationalNotes,
        productionTimestamp: goldProduction.productionTimestamp,
        isBackdated: goldProduction.isBackdated,
        eventDate: goldProduction.eventDate,
        backdateReason: goldProduction.backdateReason,
        createdAt: goldProduction.createdAt,
        recordedByName: userProfiles.fullName,
        taskTitle: tasks.title,
      })
      .from(goldProduction)
      .leftJoin(userProfiles, eq(goldProduction.recordedBy, userProfiles.userId))
      .leftJoin(tasks, eq(goldProduction.taskId, tasks.id))
      .orderBy(desc(goldProduction.productionTimestamp));

    res.json({
      records: rows.map((r) => ({
        ...r,
        oreMinedValue: Number(r.oreMinedValue),
        oreProcessedValue: Number(r.oreProcessedValue),
        estimatedGradeGt: r.estimatedGradeGt !== null ? Number(r.estimatedGradeGt) : null,
        labAssayGradeGt: r.labAssayGradeGt !== null ? Number(r.labAssayGradeGt) : null,
        recoveredGoldGrams: Number(r.recoveredGoldGrams),
        grossDoreWeightGrams: Number(r.grossDoreWeightGrams),
        finenessPpt: Number(r.finenessPpt),
        fineGoldGrams: Number(r.fineGoldGrams),
        targetGoldGrams: Number(r.targetGoldGrams || 0),
        targetAchievementPercent: Number(r.targetAchievementPercent || 0),
        hasDocument: Boolean(r.supportingDocName),
        productionTimestamp: r.productionTimestamp.toISOString(),
        createdAt: r.createdAt.toISOString(),
      })),
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to load gold production records.');
  }
});

app.post('/api/gold-production', requireAuth, requireManager, requireManagerUnlocked, async (req: AuthRequest, res: Response) => {
  const schema = z.object({
    oreMinedValue: z.number().nonnegative().default(0),
    oreMinedUnit: z.enum(['kg', 'tonnes']).default('tonnes'),
    oreProcessedValue: z.number().nonnegative().default(0),
    oreProcessedUnit: z.enum(['kg', 'tonnes']).default('tonnes'),
    estimatedGradeGt: z.number().nonnegative().nullable().optional(),
    labAssayGradeGt: z.number().nonnegative().nullable().optional(),
    recoveredGoldGrams: z.number().nonnegative().default(0),
    grossDoreWeightGrams: z.number().nonnegative().default(0),
    finenessPpt: z.number().min(0).max(1000).default(0),
    targetGoldGrams: z.number().nonnegative().default(0),
    taskId: z.number().int().positive().nullable().optional(),
    operationalNotes: z.string().trim().max(1000).optional(),
    eventDate: dateStrSchema.optional(),
    backdateReason: z.string().trim().max(300).optional(),
    document: z
      .object({
        fileName: z.string().min(1).max(160),
        dataUrl: z.string().min(20),
      })
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid production entry.' });
    return;
  }

  let docChecked: { mimeType: string; base64: string; fileName: string } | null = null;
  if (parsed.data.document) {
    const check = validateAttachmentDataUrl(parsed.data.document.dataUrl, 'receipt');
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    docChecked = {
      mimeType: check.mimeType,
      base64: check.base64,
      fileName: sanitizeFileName(parsed.data.document.fileName),
    };
  }

  const today = todayISOTZ();
  const isBackdated = Boolean(parsed.data.eventDate && parsed.data.eventDate < today);
  if (isBackdated && !parsed.data.backdateReason?.trim()) {
    res.status(400).json({ error: 'A reason is required for backdated production records.' });
    return;
  }

  try {
    const u = req.authUser!;
    const nowUtc = new Date();
    const fineGoldGrams = calculateFineGoldGrams(
      parsed.data.grossDoreWeightGrams,
      parsed.data.finenessPpt,
    );
    const actualForTarget = fineGoldGrams > 0 ? fineGoldGrams : parsed.data.recoveredGoldGrams;

    let linkedTaskRow: typeof tasks.$inferSelect | null = null;
    if (parsed.data.taskId) {
      const [found] = await db
        .select()
        .from(tasks)
        .where(eq(tasks.id, parsed.data.taskId))
        .limit(1);
      if (!found) {
        res.status(404).json({ error: 'Selected linked task not found.' });
        return;
      }
      linkedTaskRow = found;
    }

    const effectiveTargetGoldGrams =
      parsed.data.targetGoldGrams > 0
        ? parsed.data.targetGoldGrams
        : linkedTaskRow &&
            linkedTaskRow.targetQuantity !== null &&
            (linkedTaskRow.measurementUnit ?? '').toUpperCase() === 'GRAMS'
          ? Number(linkedTaskRow.targetQuantity)
          : 0;

    const targetAchievementPercent = calculateTargetAchievementPercent(
      actualForTarget,
      effectiveTargetGoldGrams,
    );

    const txResult = await db.transaction(async (tx) => {
      const [createdRow] = await tx
        .insert(goldProduction)
        .values({
          oreMinedValue: String(parsed.data.oreMinedValue),
          oreMinedUnit: parsed.data.oreMinedUnit,
          oreProcessedValue: String(parsed.data.oreProcessedValue),
          oreProcessedUnit: parsed.data.oreProcessedUnit,
          estimatedGradeGt:
            parsed.data.estimatedGradeGt !== undefined && parsed.data.estimatedGradeGt !== null
              ? String(parsed.data.estimatedGradeGt)
              : null,
          labAssayGradeGt:
            parsed.data.labAssayGradeGt !== undefined && parsed.data.labAssayGradeGt !== null
              ? String(parsed.data.labAssayGradeGt)
              : null,
          recoveredGoldGrams: String(parsed.data.recoveredGoldGrams),
          grossDoreWeightGrams: String(parsed.data.grossDoreWeightGrams),
          finenessPpt: String(parsed.data.finenessPpt),
          fineGoldGrams: String(fineGoldGrams),
          targetGoldGrams: String(effectiveTargetGoldGrams),
          targetAchievementPercent: String(targetAchievementPercent),
          taskId: parsed.data.taskId ?? null,
          supportingDocName: docChecked?.fileName ?? null,
          supportingDocMime: docChecked?.mimeType ?? null,
          supportingDocBase64: docChecked?.base64 ?? null,
          operationalNotes: parsed.data.operationalNotes ?? '',
          productionTimestamp: nowUtc,
          recordedBy: u.id,
          isBackdated,
          eventDate: isBackdated ? parsed.data.eventDate! : null,
          backdateReason: isBackdated ? parsed.data.backdateReason!.trim() : null,
        })
        .returning();

      let updatedTaskSummary: { id: number; progressPercent: number; actualCompletedQuantity: number; status: string } | null = null;
      if (
        linkedTaskRow &&
        actualForTarget > 0 &&
        !linkedTaskRow.useMilestoneMode &&
        ((linkedTaskRow.measurementUnit ?? '').toUpperCase() === 'GRAMS' ||
          linkedTaskRow.category.toUpperCase() === 'KUKAMATISHA')
      ) {
        const prevQty = Number(linkedTaskRow.actualCompletedQuantity || 0);
        const prevPct = Number(linkedTaskRow.progressPercent || 0);
        const prevStatus = resolveTaskStatus(prevPct, linkedTaskRow.deadline, nowUtc);
        const newQty = Number((prevQty + actualForTarget).toFixed(3));
        const tQty = linkedTaskRow.targetQuantity !== null ? Number(linkedTaskRow.targetQuantity) : null;
        const newPct = tQty && tQty > 0 ? calculateTaskProgress(newQty, tQty, false) : prevPct;
        const newStatus = resolveTaskStatus(newPct, linkedTaskRow.deadline, nowUtc);

        await tx
          .update(tasks)
          .set({
            actualCompletedQuantity: String(newQty),
            progressPercent: String(newPct),
            status: newStatus,
            completedAt: newPct >= 100 ? (linkedTaskRow.completedAt ?? nowUtc) : linkedTaskRow.completedAt,
            lastUpdatedAt: nowUtc,
          })
          .where(eq(tasks.id, linkedTaskRow.id));

        await tx.insert(taskProgressUpdates).values({
          taskId: linkedTaskRow.id,
          previousQuantity: String(prevQty),
          newQuantity: String(newQty),
          previousPercent: String(prevPct),
          newPercent: String(newPct),
          previousStatus: prevStatus,
          newStatus,
          milestoneNote: `Synced automatically from Gold Production batch #${createdRow.id} (+${actualForTarget.toFixed(3)} g).`,
          action: 'progress_update',
          updatedBy: u.id,
          isBackdated,
          eventDate: isBackdated ? parsed.data.eventDate! : null,
          backdateReason: isBackdated ? parsed.data.backdateReason!.trim() : null,
        });

        updatedTaskSummary = {
          id: linkedTaskRow.id,
          progressPercent: newPct,
          actualCompletedQuantity: newQty,
          status: newStatus,
        };
      }

      return { createdRow, updatedTaskSummary };
    });

    const created = txResult.createdRow;

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'gold_production_recorded',
      entityType: 'gold_production',
      entityId: created.id,
      summary: `Gold production logged: ${parsed.data.grossDoreWeightGrams}g doré (${parsed.data.finenessPpt}‰) → ${fineGoldGrams}g fine gold.${txResult.updatedTaskSummary ? ` Task #${txResult.updatedTaskSummary.id} updated to ${txResult.updatedTaskSummary.progressPercent}%.` : ''}`,
      isBackdated,
      backdateReason: isBackdated ? parsed.data.backdateReason!.trim() : null,
    });

    if (u.role === 'manager') {
      await notifyRole('admin', {
        title: 'Gold Production Recorded',
        message: `${u.fullName || u.email} logged ${fineGoldGrams}g fine gold (${parsed.data.grossDoreWeightGrams}g gross doré).`,
        type: 'gold_production',
        entityType: 'gold_production',
        entityId: created.id,
      });
    }

    res.status(201).json({
      record: {
        ...created,
        fineGoldGrams,
        targetGoldGrams: Number(created.targetGoldGrams || 0),
        targetAchievementPercent,
        grossDoreWeightGrams: Number(created.grossDoreWeightGrams),
        finenessPpt: Number(created.finenessPpt),
      },
      updatedTask: txResult.updatedTaskSummary,
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to record gold production.');
  }
});

app.get('/api/mining-activities', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const taskTypeFilter =
      typeof req.query.taskType === 'string' && req.query.taskType !== 'all'
        ? req.query.taskType.trim().toUpperCase()
        : '';
    const [summary, taskProductionSync] = await Promise.all([
      getMiningProductionSummary(),
      getSynchronizedTaskProduction(),
    ]);
    const filteredRecords = taskTypeFilter
      ? summary.records.filter((r) => r.taskType.toUpperCase() === taskTypeFilter)
      : summary.records;
    res.json({
      totals: summary.totals,
      counts: summary.counts,
      records: filteredRecords,
      taskProductionSync,
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to load mining activity records.');
  }
});

app.post(
  '/api/mining-activities',
  requireAuth,
  requireManager,
  requireManagerUnlocked,
  async (req: AuthRequest, res: Response) => {
    const schema = z.object({
      taskType: z.enum(MINING_TASK_TYPES),
      quantity: z.number().positive('Quantity must be greater than 0.'),
      measurementUnit: z.string().trim().optional(),
      description: z.string().trim().max(1000).optional(),
      taskId: z.number().int().positive().nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid mining activity.' });
      return;
    }

    const spec = getMiningTaskSpec(parsed.data.taskType)!;
    const requestedUnit = (parsed.data.measurementUnit ?? '').trim().toUpperCase();
    let finalUnit: 'VIROBA' | 'VINDOO' | 'GRAMS';

    if (spec.requiresUnitChoice) {
      if (!requestedUnit || !spec.allowedUnits.includes(requestedUnit as 'VIROBA' | 'VINDOO')) {
        res.status(400).json({
          error: `For ${spec.taskType}, you must select measurement unit VIROBA or VINDOO before entering quantity.`,
        });
        return;
      }
      finalUnit = requestedUnit as 'VIROBA' | 'VINDOO';
    } else {
      if (requestedUnit && requestedUnit !== spec.defaultUnit) {
        res.status(400).json({
          error: `${spec.taskType} must be recorded in ${spec.defaultUnit}.`,
        });
        return;
      }
      finalUnit = spec.defaultUnit;
    }

    try {
      let linkedTask: typeof tasks.$inferSelect | null = null;
      if (parsed.data.taskId) {
        const [taskRow] = await db
          .select()
          .from(tasks)
          .where(eq(tasks.id, parsed.data.taskId))
          .limit(1);
        if (!taskRow) {
          res.status(404).json({ error: 'Referenced task not found.' });
          return;
        }
        const taskUnit = (taskRow.measurementUnit ?? '').trim().toUpperCase();
        if (taskUnit && !taskRow.useMilestoneMode && taskUnit !== finalUnit) {
          res.status(400).json({
            error: `Measurement unit mismatch: Task #${taskRow.id} ("${taskRow.title}") tracks progress in ${taskUnit}, so you must record this activity in ${taskUnit}.`,
          });
          return;
        }
        linkedTask = taskRow;
      }

      const u = req.authUser!;
      const nowUtc = new Date();
      const txResult = await db.transaction(async (tx) => {
        const [createdRow] = await tx
          .insert(miningActivityRecords)
          .values({
            taskType: spec.taskType,
            quantity: String(parsed.data.quantity),
            measurementUnit: finalUnit,
            description: parsed.data.description ?? '',
            taskId: parsed.data.taskId ?? null,
            recordedBy: u.id,
            recordedAt: nowUtc,
          })
          .returning();

        let updatedTaskSummary: { id: number; progressPercent: number; actualCompletedQuantity: number; status: string } | null = null;
        if (linkedTask && !linkedTask.useMilestoneMode) {
          const prevQty = Number(linkedTask.actualCompletedQuantity || 0);
          const prevPct = Number(linkedTask.progressPercent || 0);
          const prevStatus = resolveTaskStatus(prevPct, linkedTask.deadline, nowUtc);
          const newQty = Number((prevQty + parsed.data.quantity).toFixed(3));
          const targetQty = linkedTask.targetQuantity !== null ? Number(linkedTask.targetQuantity) : null;
          const newPct = targetQty && targetQty > 0 ? calculateTaskProgress(newQty, targetQty, false) : prevPct;
          const newStatus = resolveTaskStatus(newPct, linkedTask.deadline, nowUtc);

          await tx
            .update(tasks)
            .set({
              actualCompletedQuantity: String(newQty),
              progressPercent: String(newPct),
              status: newStatus,
              completedAt: newPct >= 100 ? (linkedTask.completedAt ?? nowUtc) : linkedTask.completedAt,
              lastUpdatedAt: nowUtc,
            })
            .where(eq(tasks.id, linkedTask.id));

          await tx.insert(taskProgressUpdates).values({
            taskId: linkedTask.id,
            previousQuantity: String(prevQty),
            newQuantity: String(newQty),
            previousPercent: String(prevPct),
            newPercent: String(newPct),
            previousStatus: prevStatus,
            newStatus,
            milestoneNote: `Synced automatically from ${spec.taskType} entry #${createdRow.id} (+${parsed.data.quantity} ${finalUnit}).`,
            action: 'progress_update',
            updatedBy: u.id,
            isBackdated: false,
            eventDate: null,
            backdateReason: null,
          });

          updatedTaskSummary = {
            id: linkedTask.id,
            progressPercent: newPct,
            actualCompletedQuantity: newQty,
            status: newStatus,
          };
        }

        return { createdRow, updatedTaskSummary };
      });

      const created = txResult.createdRow;

      await writeAuditLog({
        actorUserId: u.id,
        actorEmail: u.email,
        actorRole: u.role,
        action: 'mining_activity_recorded',
        entityType: 'mining_activity',
        entityId: created.id,
        summary: `${spec.taskType}: recorded ${parsed.data.quantity} ${finalUnit}${txResult.updatedTaskSummary ? ` (Task #${txResult.updatedTaskSummary.id} updated to ${txResult.updatedTaskSummary.progressPercent}%)` : parsed.data.taskId ? ` (Task #${parsed.data.taskId})` : ''}.`,
        metadata: {
          taskType: spec.taskType,
          quantity: parsed.data.quantity,
          measurementUnit: finalUnit,
          taskId: parsed.data.taskId ?? null,
        },
      });

      await notifyRole('admin', {
        title: `Mining Activity: ${spec.taskType}`,
        message: `${u.fullName || u.email} recorded ${parsed.data.quantity} ${finalUnit} for ${spec.taskType}.`,
        type: 'gold_production',
        entityType: 'mining_activity',
        entityId: created.id,
      });

      const [summary, taskProductionSync] = await Promise.all([
        getMiningProductionSummary(),
        getSynchronizedTaskProduction(),
      ]);
      res.status(201).json({
        record: {
          ...created,
          quantity: Number(created.quantity),
          recordedByName: u.fullName || u.email,
          recordedAt: created.recordedAt.toISOString(),
          createdAt: created.createdAt.toISOString(),
        },
        totals: summary.totals,
        counts: summary.counts,
        taskProductionSync,
        updatedTask: txResult.updatedTaskSummary,
      });
    } catch (err) {
      sendServerError(res, err, 'Unable to record mining activity.');
    }
  },
);

app.get('/api/gold-production/:id/document', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid record ID.' });
    return;
  }
  try {
    const [row] = await db
      .select({
        name: goldProduction.supportingDocName,
        mime: goldProduction.supportingDocMime,
        base64: goldProduction.supportingDocBase64,
      })
      .from(goldProduction)
      .where(eq(goldProduction.id, id))
      .limit(1);
    if (!row || !row.base64 || !row.mime) {
      res.status(404).json({ error: 'Supporting document not found.' });
      return;
    }
    res.setHeader('Content-Type', row.mime);
    res.setHeader('Content-Disposition', `inline; filename="${sanitizeFileName(row.name || 'document')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(Buffer.from(row.base64, 'base64'));
  } catch (err) {
    sendServerError(res, err, 'Unable to retrieve supporting document.');
  }
});

// =========================================================================
// 9. AUTOMATED WEEKLY REPORTS, SIGNATURES & APPROVAL WORKFLOW
// =========================================================================

app.post('/api/reports/preview', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = z
    .object({ periodStart: dateStrSchema, periodEnd: dateStrSchema })
    .safeParse(req.body);
  if (!parsed.success || parsed.data.periodStart > parsed.data.periodEnd) {
    res.status(400).json({ error: 'Select a valid reporting period (start date must be on or before end date).' });
    return;
  }

  try {
    const snapshot = await buildWeeklyReportSnapshot(parsed.data.periodStart, parsed.data.periodEnd);
    const existing = await db
      .select({ id: weeklyReports.id, referenceNumber: weeklyReports.referenceNumber, status: weeklyReports.status })
      .from(weeklyReports)
      .where(
        and(
          eq(weeklyReports.periodStart, parsed.data.periodStart),
          eq(weeklyReports.periodEnd, parsed.data.periodEnd),
        ),
      );
    res.json({ snapshot, existingReportsForPeriod: existing });
  } catch (err) {
    sendServerError(res, err, 'Unable to generate report preview.');
  }
});

app.get('/api/reports', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const rows = await db
      .select({
        id: weeklyReports.id,
        referenceNumber: weeklyReports.referenceNumber,
        reportType: weeklyReports.reportType,
        periodStart: weeklyReports.periodStart,
        periodEnd: weeklyReports.periodEnd,
        currentVersion: weeklyReports.currentVersion,
        status: weeklyReports.status,
        isLocked: weeklyReports.isLocked,
        lastSubmittedAt: weeklyReports.lastSubmittedAt,
        approvedAt: weeklyReports.approvedAt,
        createdAt: weeklyReports.createdAt,
        updatedAt: weeklyReports.updatedAt,
        createdByName: userProfiles.fullName,
      })
      .from(weeklyReports)
      .leftJoin(userProfiles, eq(weeklyReports.createdBy, userProfiles.userId))
      .orderBy(desc(weeklyReports.updatedAt));

    res.json({
      reports: rows.map((r) => ({
        ...r,
        lastSubmittedAt: r.lastSubmittedAt ? r.lastSubmittedAt.toISOString() : null,
        approvedAt: r.approvedAt ? r.approvedAt.toISOString() : null,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to load reports.');
  }
});

app.get('/api/reports/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid report ID.' });
    return;
  }
  try {
    const [report] = await db
      .select({
        id: weeklyReports.id,
        referenceNumber: weeklyReports.referenceNumber,
        reportType: weeklyReports.reportType,
        periodStart: weeklyReports.periodStart,
        periodEnd: weeklyReports.periodEnd,
        currentVersion: weeklyReports.currentVersion,
        status: weeklyReports.status,
        isLocked: weeklyReports.isLocked,
        lastSubmittedAt: weeklyReports.lastSubmittedAt,
        approvedAt: weeklyReports.approvedAt,
        createdAt: weeklyReports.createdAt,
        updatedAt: weeklyReports.updatedAt,
        createdBy: weeklyReports.createdBy,
        createdByName: userProfiles.fullName,
      })
      .from(weeklyReports)
      .leftJoin(userProfiles, eq(weeklyReports.createdBy, userProfiles.userId))
      .where(eq(weeklyReports.id, id))
      .limit(1);

    if (!report) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }

    const versions = await db
      .select({
        id: reportVersions.id,
        versionNumber: reportVersions.versionNumber,
        status: reportVersions.status,
        managerComments: reportVersions.managerComments,
        snapshotJson: reportVersions.snapshotJson,
        signatureId: reportVersions.signatureId,
        signerFullName: reportVersions.signerFullName,
        signedAt: reportVersions.signedAt,
        createdAt: reportVersions.createdAt,
        signatureDataUrl: managerSignatures.signatureDataUrl,
      })
      .from(reportVersions)
      .leftJoin(managerSignatures, eq(reportVersions.signatureId, managerSignatures.id))
      .where(eq(reportVersions.reportId, id))
      .orderBy(desc(reportVersions.versionNumber));

    const comments = await db
      .select({
        id: adminComments.id,
        reportVersionId: adminComments.reportVersionId,
        comment: adminComments.comment,
        commentType: adminComments.commentType,
        createdAt: adminComments.createdAt,
        authorName: userProfiles.fullName,
        authorRole: users.role,
      })
      .from(adminComments)
      .leftJoin(userProfiles, eq(adminComments.createdBy, userProfiles.userId))
      .leftJoin(users, eq(adminComments.createdBy, users.id))
      .where(eq(adminComments.reportId, id))
      .orderBy(desc(adminComments.createdAt));

    const approvals = await db
      .select({
        id: reportApprovals.id,
        reportVersionId: reportApprovals.reportVersionId,
        action: reportApprovals.action,
        note: reportApprovals.note,
        createdAt: reportApprovals.createdAt,
        actorName: userProfiles.fullName,
        actorRole: users.role,
      })
      .from(reportApprovals)
      .leftJoin(userProfiles, eq(reportApprovals.actorUserId, userProfiles.userId))
      .leftJoin(users, eq(reportApprovals.actorUserId, users.id))
      .where(eq(reportApprovals.reportId, id))
      .orderBy(desc(reportApprovals.createdAt));

    res.json({ report, versions, comments, approvals });
  } catch (err) {
    sendServerError(res, err, 'Unable to load report details.');
  }
});

// Generate & save Draft Weekly Report (allowed even when Manager is operationally locked!)
app.post('/api/reports', requireAuth, async (req: AuthRequest, res: Response) => {
  const parsed = z
    .object({
      reportType: z.enum(['weekly', 'monthly', 'custom']).default('weekly'),
      periodStart: dateStrSchema,
      periodEnd: dateStrSchema,
      managerComments: z.string().max(4000).optional(),
      reportRequestId: z.number().int().positive().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success || parsed.data.periodStart > parsed.data.periodEnd) {
    res.status(400).json({ error: 'Select a valid reporting period.' });
    return;
  }

  try {
    const duplicate = await db
      .select({ id: weeklyReports.id, referenceNumber: weeklyReports.referenceNumber, status: weeklyReports.status })
      .from(weeklyReports)
      .where(
        and(
          eq(weeklyReports.reportType, parsed.data.reportType),
          eq(weeklyReports.periodStart, parsed.data.periodStart),
          eq(weeklyReports.periodEnd, parsed.data.periodEnd),
        ),
      )
      .limit(1);

    if (duplicate.length > 0) {
      res.status(409).json({
        error: `A report (${duplicate[0].referenceNumber}) already exists for this exact reporting period. Open it to create an authorized revision instead.`,
        existingReportId: duplicate[0].id,
      });
      return;
    }

    const u = req.authUser!;
    const snapshot = await buildWeeklyReportSnapshot(parsed.data.periodStart, parsed.data.periodEnd);
    const rawComments = (parsed.data.managerComments ?? '').trim();
    const managerComments = rawComments.length > 0 ? rawComments : 'Manager Comment: Null';

    const compactDate = parsed.data.periodEnd.replace(/-/g, '');
    const seqSuffix = String(Math.floor(100 + Math.random() * 899));
    const prefix =
      parsed.data.reportType === 'monthly'
        ? 'JBC-MR'
        : parsed.data.reportType === 'custom'
          ? 'JBC-CR'
          : 'JBC-WR';
    const referenceNumber = `${prefix}-${compactDate}-${seqSuffix}`;

    const created = await db.transaction(async (tx) => {
      const [rep] = await tx
        .insert(weeklyReports)
        .values({
          referenceNumber,
          reportType: parsed.data.reportType,
          periodStart: parsed.data.periodStart,
          periodEnd: parsed.data.periodEnd,
          currentVersion: 1,
          status: 'draft',
          isLocked: false,
          createdBy: u.id,
        })
        .returning();

      await tx.insert(reportVersions).values({
        reportId: rep.id,
        versionNumber: 1,
        status: 'draft',
        managerComments,
        snapshotJson: snapshot,
        generatedBy: u.id,
      });

      if (parsed.data.reportRequestId) {
        await tx
          .update(reportRequests)
          .set({ reportId: rep.id, updatedAt: new Date() })
          .where(
            and(
              eq(reportRequests.id, parsed.data.reportRequestId),
              inArray(reportRequests.status, ['pending_submission', 'revision_requested']),
            ),
          );
      }

      return rep;
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'report_draft_created',
      entityType: 'weekly_report',
      entityId: created.id,
      summary: `Generated draft report ${referenceNumber} (${parsed.data.periodStart} to ${parsed.data.periodEnd}).`,
    });

    res.status(201).json({ report: created });
  } catch (err) {
    sendServerError(res, err, 'Unable to generate weekly report.');
  }
});

// Submit / Resubmit Report with Automatic Saved Manager Digital Signature (auto-unlocks Manager when all requests submitted!)
app.post('/api/reports/:id/submit', requireAuth, requireManager, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const parsed = z
    .object({
      managerComments: z.string().max(4000).optional(),
      confirmAttestation: z.boolean(),
      reportRequestId: z.number().int().positive().optional(),
    })
    .safeParse(req.body);
  if (!id || !parsed.success || !parsed.data.confirmAttestation) {
    res.status(400).json({ error: 'Please confirm the report accuracy before applying your signature and submitting.' });
    return;
  }

  try {
    const u = req.authUser!;
    if (!u.activeSignatureId) {
      res.status(400).json({
        error: 'Digital signature setup is required before submitting reports. Configure your signature in Account Settings.',
      });
      return;
    }

    const [rep] = await db.select().from(weeklyReports).where(eq(weeklyReports.id, id)).limit(1);
    if (!rep) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }
    if (rep.isLocked || rep.status === 'approved') {
      res.status(409).json({ error: 'Approved reports are locked. Create a new authorized revision instead.' });
      return;
    }

    const [latestVer] = await db
      .select()
      .from(reportVersions)
      .where(and(eq(reportVersions.reportId, id), eq(reportVersions.versionNumber, rep.currentVersion)))
      .limit(1);

    const nextStatus = rep.status === 'correction_required' || rep.currentVersion > 1 ? 'resubmitted' : 'submitted';
    const rawComments = (parsed.data.managerComments ?? latestVer?.managerComments ?? '').trim();
    const managerComments =
      rawComments.length > 0 && rawComments !== 'Manager Comment: Null'
        ? rawComments
        : 'Manager Comment: Null';

    const signedAt = new Date();
    const freshSnapshot = await buildWeeklyReportSnapshot(rep.periodStart, rep.periodEnd);

    const txOutcome = await db.transaction(async (tx) => {
      if (latestVer && latestVer.status === 'draft') {
        await tx
          .update(reportVersions)
          .set({
            status: nextStatus,
            managerComments,
            snapshotJson: freshSnapshot,
            signatureId: u.activeSignatureId!,
            signerFullName: u.fullName || u.email,
            signedAt,
          })
          .where(eq(reportVersions.id, latestVer.id));

        await tx.insert(reportApprovals).values({
          reportId: id,
          reportVersionId: latestVer.id,
          action: nextStatus,
          actorUserId: u.id,
          note:
            nextStatus === 'resubmitted'
              ? 'Resubmitted with digital signature after corrections.'
              : 'Submitted to Admin with digital signature.',
        });
      } else {
        const nextVerNum = rep.currentVersion + 1;
        const [newVer] = await tx
          .insert(reportVersions)
          .values({
            reportId: id,
            versionNumber: nextVerNum,
            status: nextStatus,
            managerComments,
            snapshotJson: freshSnapshot,
            signatureId: u.activeSignatureId!,
            signerFullName: u.fullName || u.email,
            signedAt,
            generatedBy: u.id,
          })
          .returning();

        await tx
          .update(weeklyReports)
          .set({ currentVersion: nextVerNum })
          .where(eq(weeklyReports.id, id));

        await tx.insert(reportApprovals).values({
          reportId: id,
          reportVersionId: newVer.id,
          action: nextStatus,
          actorUserId: u.id,
          note: 'Resubmitted updated version with digital signature.',
        });
      }

      await tx
        .update(weeklyReports)
        .set({
          status: nextStatus,
          lastSubmittedAt: signedAt,
          updatedAt: signedAt,
        })
        .where(eq(weeklyReports.id, id));

      // Check active report requests before updating so we know if we transitioned from locked -> unlocked
      const activeBefore = await tx
        .select()
        .from(reportRequests)
        .where(inArray(reportRequests.status, ['pending_submission', 'revision_requested']));

      const matchingRequestIds = activeBefore
        .filter(
          (r) =>
            (parsed.data.reportRequestId && r.id === parsed.data.reportRequestId) ||
            r.reportId === id ||
            (r.periodStart === rep.periodStart && r.periodEnd === rep.periodEnd),
        )
        .map((r) => r.id);

      if (matchingRequestIds.length > 0) {
        await tx
          .update(reportRequests)
          .set({
            status: 'submitted_pending_review',
            reportId: id,
            submittedAt: signedAt,
            updatedAt: signedAt,
          })
          .where(inArray(reportRequests.id, matchingRequestIds));
      }

      const activeAfter = await tx
        .select({ id: reportRequests.id })
        .from(reportRequests)
        .where(inArray(reportRequests.status, ['pending_submission', 'revision_requested']));

      const unlockedNow = activeBefore.length > 0 && activeAfter.length === 0;
      if (unlockedNow) {
        await tx.insert(operationalLockEvents).values({
          eventType: 'unlocked',
          reason: `All requested reports submitted (${rep.referenceNumber}). Operational lock automatically released without waiting for Admin approval.`,
          reportRequestId: matchingRequestIds[0] ?? null,
          reportId: id,
          triggeredByUserId: u.id,
          activePendingCount: 0,
        });
      }

      return { matchingRequestIds, remainingActiveCount: activeAfter.length, unlockedNow };
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: nextStatus === 'resubmitted' ? 'report_resubmitted' : 'report_submitted',
      entityType: 'weekly_report',
      entityId: id,
      summary: `${u.fullName || u.email} signed and submitted report ${rep.referenceNumber} (Submitted – Pending Review).${txOutcome.unlockedNow ? ' Operational lock automatically released.' : ''}`,
      metadata: {
        matchedReportRequestIds: txOutcome.matchingRequestIds,
        remainingPendingRequests: txOutcome.remainingActiveCount,
        unlockedNow: txOutcome.unlockedNow,
      },
    });

    await notifyRole('admin', {
      title: nextStatus === 'resubmitted' ? 'Revised Report Submitted – Pending Review' : 'Report Submitted – Pending Review',
      message: `${u.fullName || u.email} signed and submitted ${rep.referenceNumber} (${rep.periodStart} to ${rep.periodEnd}).${txOutcome.unlockedNow ? ' Manager operational lock has been automatically released.' : ''}`,
      type: 'report_submitted',
      entityType: 'weekly_report',
      entityId: id,
    });

    const operationalLock = await getOperationalLockState();

    res.json({
      ok: true,
      status: nextStatus,
      statusLabel: 'Submitted – Pending Review',
      signedAt: signedAt.toISOString(),
      matchedRequestIds: txOutcome.matchingRequestIds,
      remainingPendingRequests: txOutcome.remainingActiveCount,
      unlockedNow: txOutcome.unlockedNow,
      operationalLock,
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to submit report.');
  }
});

// Admin Review: Under Review / Correction Required / Approved (STRICTLY Admin only!)
app.post('/api/reports/:id/review', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const parsed = z
    .object({
      action: z.enum(['under_review', 'correction_required', 'approved']),
      comment: z.string().trim().max(2000).optional(),
    })
    .safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Invalid review request.' });
    return;
  }
  if (parsed.data.action === 'correction_required' && !parsed.data.comment?.trim()) {
    res.status(400).json({ error: 'Provide written feedback explaining the required corrections.' });
    return;
  }

  try {
    const [rep] = await db.select().from(weeklyReports).where(eq(weeklyReports.id, id)).limit(1);
    if (!rep) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }
    const [ver] = await db
      .select()
      .from(reportVersions)
      .where(and(eq(reportVersions.reportId, id), eq(reportVersions.versionNumber, rep.currentVersion)))
      .limit(1);
    if (!ver) {
      res.status(404).json({ error: 'Report version not found.' });
      return;
    }

    const u = req.authUser!;
    const nowUtc = new Date();
    const lockReport = parsed.data.action === 'approved';

    await db.transaction(async (tx) => {
      await tx
        .update(weeklyReports)
        .set({
          status: parsed.data.action,
          isLocked: lockReport,
          approvedAt: lockReport ? nowUtc : rep.approvedAt,
          updatedAt: nowUtc,
        })
        .where(eq(weeklyReports.id, id));

      await tx
        .update(reportVersions)
        .set({ status: parsed.data.action })
        .where(eq(reportVersions.id, ver.id));

      await tx.insert(reportApprovals).values({
        reportId: id,
        reportVersionId: ver.id,
        action: parsed.data.action,
        actorUserId: u.id,
        note: parsed.data.comment?.trim() || '',
      });

      if (parsed.data.comment?.trim()) {
        await tx.insert(adminComments).values({
          reportId: id,
          reportVersionId: ver.id,
          comment: parsed.data.comment.trim(),
          commentType:
            parsed.data.action === 'correction_required'
              ? 'correction_request'
              : parsed.data.action === 'approved'
                ? 'approval_note'
                : 'feedback',
          createdBy: u.id,
        });
      }

      // Sync report requests & operational lock state on revision request or approval
      if (parsed.data.action === 'correction_required') {
        const priorReqs = await tx
          .select({ id: reportRequests.id })
          .from(reportRequests)
          .where(eq(reportRequests.reportId, id))
          .orderBy(desc(reportRequests.requestedAt))
          .limit(1);

        // Close any prior submitted_pending_review requests for this report so stale entries never linger
        await tx
          .update(reportRequests)
          .set({
            status: 'superseded',
            resolvedAt: nowUtc,
            updatedAt: nowUtc,
          })
          .where(
            and(
              eq(reportRequests.reportId, id),
              eq(reportRequests.status, 'submitted_pending_review'),
            ),
          );

        const [revReq] = await tx
          .insert(reportRequests)
          .values({
            requestedBy: u.id,
            reportType: rep.reportType,
            periodStart: rep.periodStart,
            periodEnd: rep.periodEnd,
            instructions: parsed.data.comment?.trim() || 'Admin requested corrections and resubmission.',
            status: 'revision_requested',
            reportId: id,
            parentRequestId: priorReqs[0]?.id ?? null,
          })
          .returning();

        const activeNow = await tx
          .select({ id: reportRequests.id })
          .from(reportRequests)
          .where(inArray(reportRequests.status, ['pending_submission', 'revision_requested']));

        await tx.insert(operationalLockEvents).values({
          eventType: 'relocked',
          reason: `Revision requested on ${rep.referenceNumber}: ${parsed.data.comment?.trim() || 'Correction required'}.`,
          reportRequestId: revReq.id,
          reportId: id,
          triggeredByUserId: u.id,
          activePendingCount: activeNow.length,
        });
      } else if (parsed.data.action === 'approved') {
        await tx
          .update(reportRequests)
          .set({
            status: 'approved',
            resolvedAt: nowUtc,
            updatedAt: nowUtc,
          })
          .where(
            and(
              eq(reportRequests.reportId, id),
              eq(reportRequests.status, 'submitted_pending_review'),
            ),
          );
      }
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: 'admin',
      action: `report_${parsed.data.action}`,
      entityType: 'weekly_report',
      entityId: id,
      summary: `Admin set report ${rep.referenceNumber} v${rep.currentVersion} to ${parsed.data.action}.${parsed.data.action === 'correction_required' ? ' Manager operational lock reactivated.' : ''}`,
    });

    if (parsed.data.action === 'correction_required') {
      await notifyRole('manager', {
        title: 'Revision Requested — Operational Lock Active',
        message: `${rep.referenceNumber}: ${parsed.data.comment?.trim() || 'Correction required.'} Submit the revised report to unlock operations.`,
        type: 'report_correction_required',
        entityType: 'weekly_report',
        entityId: id,
      });
    } else {
      await createNotification({
        recipientUserId: rep.createdBy,
        title:
          parsed.data.action === 'approved'
            ? 'Report Approved'
            : 'Report Under Review',
        message: `${rep.referenceNumber}: ${parsed.data.comment?.trim() || `Status updated to ${parsed.data.action}.`}`,
        type: `report_${parsed.data.action}`,
        entityType: 'weekly_report',
        entityId: id,
      });
    }

    const operationalLock = await getOperationalLockState();
    res.json({ ok: true, status: parsed.data.action, isLocked: lockReport, operationalLock });
  } catch (err) {
    sendServerError(res, err, 'Unable to review report.');
  }
});

// =========================================================================
// 9B. REPORT REQUESTS & MANAGER OPERATIONAL LOCK
// =========================================================================

app.get('/api/operational-lock', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const lockState = await getOperationalLockState();
    const recentEvents = await getRecentLockEvents(25);
    res.json({ ...lockState, recentEvents });
  } catch (err) {
    sendServerError(res, err, 'Unable to load operational lock state.');
  }
});

app.get('/api/report-requests', requireAuth, async (_req: AuthRequest, res: Response) => {
  try {
    const rows = await db
      .select({
        id: reportRequests.id,
        requestedBy: reportRequests.requestedBy,
        requestedByName: userProfiles.fullName,
        reportType: reportRequests.reportType,
        periodStart: reportRequests.periodStart,
        periodEnd: reportRequests.periodEnd,
        instructions: reportRequests.instructions,
        status: reportRequests.status,
        reportId: reportRequests.reportId,
        reportRef: weeklyReports.referenceNumber,
        parentRequestId: reportRequests.parentRequestId,
        requestedAt: reportRequests.requestedAt,
        submittedAt: reportRequests.submittedAt,
        resolvedAt: reportRequests.resolvedAt,
      })
      .from(reportRequests)
      .leftJoin(userProfiles, eq(reportRequests.requestedBy, userProfiles.userId))
      .leftJoin(weeklyReports, eq(reportRequests.reportId, weeklyReports.id))
      .orderBy(desc(reportRequests.requestedAt), desc(reportRequests.id));

    const lockStatus = await getOperationalLockState();
    const lockEvents = await getRecentLockEvents(40);

    res.json({
      requests: rows.map((r) => ({
        ...r,
        instructions: r.instructions ?? '',
        requestedByName: r.requestedByName ?? 'Admin',
        requestedAt: r.requestedAt.toISOString(),
        submittedAt: r.submittedAt ? r.submittedAt.toISOString() : null,
        resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
      })),
      lockStatus,
      lockEvents,
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to load report requests.');
  }
});

app.post('/api/report-requests', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const parsed = z
    .object({
      reportType: z.enum(['weekly', 'monthly', 'custom']).default('weekly'),
      periodStart: dateStrSchema,
      periodEnd: dateStrSchema,
      instructions: z.string().trim().max(2000).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success || parsed.data.periodStart > parsed.data.periodEnd) {
    res.status(400).json({ error: 'Select a valid report type and reporting period.' });
    return;
  }

  try {
    const u = req.authUser!;
    const created = await db.transaction(async (tx) => {
      const [existingReport] = await tx
        .select({ id: weeklyReports.id })
        .from(weeklyReports)
        .where(
          and(
            eq(weeklyReports.periodStart, parsed.data.periodStart),
            eq(weeklyReports.periodEnd, parsed.data.periodEnd),
          ),
        )
        .limit(1);

      const [reqRow] = await tx
        .insert(reportRequests)
        .values({
          requestedBy: u.id,
          reportType: parsed.data.reportType,
          periodStart: parsed.data.periodStart,
          periodEnd: parsed.data.periodEnd,
          instructions: parsed.data.instructions ?? '',
          status: 'pending_submission',
          reportId: existingReport?.id ?? null,
        })
        .returning();

      const activeNow = await tx
        .select({ id: reportRequests.id })
        .from(reportRequests)
        .where(inArray(reportRequests.status, ['pending_submission', 'revision_requested']));

      await tx.insert(operationalLockEvents).values({
        eventType: activeNow.length === 1 ? 'locked' : 'relocked',
        reason: `Admin requested ${parsed.data.reportType} report (${parsed.data.periodStart} to ${parsed.data.periodEnd}).${parsed.data.instructions ? ` Instructions: ${parsed.data.instructions}` : ''}`,
        reportRequestId: reqRow.id,
        reportId: existingReport?.id ?? null,
        triggeredByUserId: u.id,
        activePendingCount: activeNow.length,
      });

      return { request: reqRow, activePendingCount: activeNow.length };
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: 'admin',
      action: 'report_requested',
      entityType: 'report_request',
      entityId: created.request.id,
      summary: `Admin requested ${parsed.data.reportType} report (${parsed.data.periodStart} to ${parsed.data.periodEnd}). Manager operational lock activated (${created.activePendingCount} pending).`,
      metadata: {
        reportType: parsed.data.reportType,
        periodStart: parsed.data.periodStart,
        periodEnd: parsed.data.periodEnd,
        instructions: parsed.data.instructions ?? '',
      },
    });

    await notifyRole('manager', {
      title: 'Report Requested — Operational Lock Active',
      message: `${u.fullName || u.email} requested a ${parsed.data.reportType} report (${parsed.data.periodStart} to ${parsed.data.periodEnd}).${parsed.data.instructions ? ` Instructions: ${parsed.data.instructions}` : ''} New operational entries are locked until you submit the requested report.`,
      type: 'report_requested',
      entityType: 'report_request',
      entityId: created.request.id,
    });

    const lockStatus = await getOperationalLockState();
    res.status(201).json({ request: created.request, lockStatus });
  } catch (err) {
    sendServerError(res, err, 'Unable to submit report request.');
  }
});

app.post('/api/report-requests/:id/request-revision', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const parsed = z
    .object({
      instructions: z.string().trim().min(3, 'Enter revision instructions for the Manager.').max(2000),
    })
    .safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: parsed.error?.issues[0]?.message || 'Invalid revision request.' });
    return;
  }

  try {
    const u = req.authUser!;
    const [orig] = await db
      .select()
      .from(reportRequests)
      .where(eq(reportRequests.id, id))
      .limit(1);
    if (!orig) {
      res.status(404).json({ error: 'Report request not found.' });
      return;
    }

    const nowUtc = new Date();
    const created = await db.transaction(async (tx) => {
      const [revReq] = await tx
        .insert(reportRequests)
        .values({
          requestedBy: u.id,
          reportType: orig.reportType,
          periodStart: orig.periodStart,
          periodEnd: orig.periodEnd,
          instructions: parsed.data.instructions,
          status: 'revision_requested',
          reportId: orig.reportId,
          parentRequestId: orig.id,
        })
        .returning();

      if (orig.reportId) {
        await tx
          .update(weeklyReports)
          .set({ status: 'correction_required', isLocked: false, updatedAt: nowUtc })
          .where(eq(weeklyReports.id, orig.reportId));
      }

      const activeNow = await tx
        .select({ id: reportRequests.id })
        .from(reportRequests)
        .where(inArray(reportRequests.status, ['pending_submission', 'revision_requested']));

      await tx.insert(operationalLockEvents).values({
        eventType: 'relocked',
        reason: `Revision requested for ${orig.reportType} report (${orig.periodStart} to ${orig.periodEnd}): ${parsed.data.instructions}`,
        reportRequestId: revReq.id,
        reportId: orig.reportId,
        triggeredByUserId: u.id,
        activePendingCount: activeNow.length,
      });

      return { request: revReq, activePendingCount: activeNow.length };
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: 'admin',
      action: 'report_revision_requested',
      entityType: 'report_request',
      entityId: created.request.id,
      summary: `Admin requested revision for report request #${orig.id} (${orig.periodStart} to ${orig.periodEnd}). Manager operational lock reactivated.`,
    });

    await notifyRole('manager', {
      title: 'Report Revision Requested — Operational Lock Active',
      message: `Admin requested a revision for ${orig.reportType} report (${orig.periodStart} to ${orig.periodEnd}): ${parsed.data.instructions}`,
      type: 'report_revision_requested',
      entityType: 'report_request',
      entityId: created.request.id,
    });

    const lockStatus = await getOperationalLockState();
    res.status(201).json({ request: created.request, lockStatus });
  } catch (err) {
    sendServerError(res, err, 'Unable to request report revision.');
  }
});

// Create Authorized Revision (preserves all previous versions!)
app.post('/api/reports/:id/revise', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const parsed = z.object({ reason: z.string().trim().min(3).max(500) }).safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Provide a reason for creating a revised version.' });
    return;
  }

  try {
    const [rep] = await db.select().from(weeklyReports).where(eq(weeklyReports.id, id)).limit(1);
    if (!rep) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }

    const u = req.authUser!;
    const snapshot = await buildWeeklyReportSnapshot(rep.periodStart, rep.periodEnd);
    const nextVersion = rep.currentVersion + 1;

    await db.transaction(async (tx) => {
      const [newVer] = await tx
        .insert(reportVersions)
        .values({
          reportId: id,
          versionNumber: nextVersion,
          status: 'draft',
          managerComments: 'Manager Comment: Null',
          snapshotJson: snapshot,
          generatedBy: u.id,
        })
        .returning();

      await tx
        .update(weeklyReports)
        .set({
          currentVersion: nextVersion,
          status: 'draft',
          isLocked: false,
          updatedAt: new Date(),
        })
        .where(eq(weeklyReports.id, id));

      await tx.insert(reportApprovals).values({
        reportId: id,
        reportVersionId: newVer.id,
        action: 'revision_created',
        actorUserId: u.id,
        note: `Authorized revision v${nextVersion}: ${parsed.data.reason}`,
      });
    });

    await writeAuditLog({
      actorUserId: u.id,
      actorEmail: u.email,
      actorRole: u.role,
      action: 'report_revision_created',
      entityType: 'weekly_report',
      entityId: id,
      summary: `Created authorized revision v${nextVersion} for ${rep.referenceNumber}: ${parsed.data.reason}`,
    });

    res.status(201).json({ ok: true, versionNumber: nextVersion });
  } catch (err) {
    sendServerError(res, err, 'Unable to create report revision.');
  }
});

app.post('/api/reports/:id/comments', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  const parsed = z.object({ comment: z.string().trim().min(2).max(2000) }).safeParse(req.body);
  if (!id || !parsed.success) {
    res.status(400).json({ error: 'Enter a comment.' });
    return;
  }

  try {
    const [rep] = await db.select().from(weeklyReports).where(eq(weeklyReports.id, id)).limit(1);
    if (!rep) {
      res.status(404).json({ error: 'Report not found.' });
      return;
    }
    const u = req.authUser!;
    const commentType = u.role === 'admin' ? 'feedback' : 'manager_response';
    const [created] = await db
      .insert(adminComments)
      .values({
        reportId: id,
        comment: parsed.data.comment,
        commentType,
        createdBy: u.id,
      })
      .returning();

    const targetRole = u.role === 'admin' ? 'manager' : 'admin';
    await notifyRole(targetRole, {
      title: `New Comment on ${rep.referenceNumber}`,
      message: `${u.fullName || u.email}: ${parsed.data.comment.slice(0, 140)}`,
      type: 'report_comment',
      entityType: 'weekly_report',
      entityId: id,
    });

    res.status(201).json({ comment: created });
  } catch (err) {
    sendServerError(res, err, 'Unable to post comment.');
  }
});

// =========================================================================
// 10. NOTIFICATIONS & AUDIT LOGS
// =========================================================================

app.get('/api/notifications', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const rows = await db
      .select()
      .from(notifications)
      .where(eq(notifications.recipientUserId, req.authUser!.id))
      .orderBy(desc(notifications.createdAt))
      .limit(100);
    res.json({
      notifications: rows.map((n) => ({ ...n, createdAt: n.createdAt.toISOString() })),
      unreadCount: rows.filter((n) => !n.isRead).length,
    });
  } catch (err) {
    sendServerError(res, err, 'Unable to load notifications.');
  }
});

app.patch('/api/notifications/:id/read', requireAuth, async (req: AuthRequest, res: Response) => {
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: 'Invalid notification ID.' });
    return;
  }
  try {
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(and(eq(notifications.id, id), eq(notifications.recipientUserId, req.authUser!.id)));
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, err, 'Unable to mark notification as read.');
  }
});

app.post('/api/notifications/read-all', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    await db
      .update(notifications)
      .set({ isRead: true })
      .where(eq(notifications.recipientUserId, req.authUser!.id));
    res.json({ ok: true });
  } catch (err) {
    sendServerError(res, err, 'Unable to mark notifications as read.');
  }
});

app.get('/api/audit-logs', requireAuth, requireAdmin, async (req: AuthRequest, res: Response) => {
  try {
    const backdatedOnly = req.query.backdatedOnly === 'true';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';
    const rows = await db
      .select()
      .from(auditLogs)
      .orderBy(desc(auditLogs.createdAt))
      .limit(250);
    let filtered = rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    if (backdatedOnly) filtered = filtered.filter((r) => r.isBackdated);
    if (search) {
      filtered = filtered.filter(
        (r) =>
          r.summary.toLowerCase().includes(search) ||
          r.action.toLowerCase().includes(search) ||
          (r.actorEmail ?? '').toLowerCase().includes(search) ||
          r.entityType.toLowerCase().includes(search),
      );
    }
    res.json({ logs: filtered });
  } catch (err) {
    sendServerError(res, err, 'Unable to load audit logs.');
  }
});

// Unknown API routes return clean JSON 404
app.all('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Global error handler
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('Unhandled server error:', err);
  res.status(500).json({ error: 'Unexpected server error.' });
});

// =========================================================================
// VITE DEV MIDDLEWARE / PRODUCTION STATIC HOST
// =========================================================================

async function startServer() {
  const port = Number(process.env['PORT'] || 3000);
  const isProd = process.env['NODE_ENV'] === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`JBC Miner server running on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start JBC Miner server:', err);
  process.exit(1);
});
