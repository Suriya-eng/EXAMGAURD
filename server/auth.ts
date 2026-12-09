import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { dbGet, dbRun, dbTransaction, hashPassword, verifyPassword } from './db.ts';
import type { AuthUser, UserRole } from './types.ts';

const FALLBACK_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  const configured = process.env.SESSION_SECRET?.trim();
  return configured && configured.length >= 16 ? configured : FALLBACK_SESSION_SECRET;
}

interface TokenPayload {
  sub: number;
  username: string;
  email: string;
  role: UserRole;
  fullName: string;
  jti: string;
  exp: number;
}

export function signAuthToken(user: AuthUser): string {
  const payload: TokenPayload = {
    sub: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    fullName: user.fullName,
    jti: crypto.randomUUID(),
    exp: Date.now() + 1000 * 60 * 60 * 12,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export async function verifyAuthToken(token: string): Promise<(AuthUser & { jti: string }) | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    if (!encoded || !sig) return null;

    const expectedSig = crypto
      .createHmac('sha256', getSessionSecret())
      .update(encoded)
      .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (!payload || typeof payload.exp !== 'number' || payload.exp < Date.now()) {
      return null;
    }

    const revoked = await dbGet<{ jti: string }>('SELECT jti FROM revoked_tokens WHERE jti = ?', payload.jti);
    if (revoked) return null;

    const dbUser = await dbGet<{
      id: number;
      username: string;
      email: string;
      role: UserRole;
      full_name: string;
      is_active: number;
    }>('SELECT id, username, email, role, full_name, is_active FROM users WHERE id = ?', payload.sub);

    if (!dbUser || Number(dbUser.is_active) !== 1) return null;

    return {
      id: Number(dbUser.id),
      username: dbUser.username,
      email: dbUser.email,
      role: dbUser.role,
      fullName: dbUser.full_name,
      jti: payload.jti,
    };
  } catch {
    return null;
  }
}

export async function revokeToken(jti: string): Promise<void> {
  await dbRun('INSERT OR IGNORE INTO revoked_tokens (jti) VALUES (?)', jti);
}

export async function writeAuditLog(params: {
  actorUserId: number | null;
  actorRole: string;
  action: string;
  targetResource: string;
  details: Record<string, unknown>;
  ipAddress?: string;
}): Promise<void> {
  await dbRun(
    `INSERT INTO audit_logs (actor_user_id, actor_role, action, target_resource, details_json, ip_address)
     VALUES (?, ?, ?, ?, ?, ?)`,
    params.actorUserId,
    params.actorRole,
    params.action,
    params.targetResource,
    JSON.stringify(params.details),
    params.ipAddress ?? '127.0.0.1'
  );
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthUser & { jti: string };
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const user = await verifyAuthToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired session token' });
    return;
  }
  req.authUser = user;
  next();
}

export function requireRoles(roles: UserRole[]) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.authUser) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!roles.includes(req.authUser.role)) {
      res.status(403).json({ error: 'Insufficient role permissions for this operation' });
      return;
    }
    next();
  };
}

export async function getAdminClaimStatus(): Promise<{ adminClaimed: boolean; usesEnvPasscode: boolean }> {
  const envPass = process.env.ADMIN_PASSCODE?.trim() ?? '';
  const row = await dbGet<{ cnt: number }>(
    "SELECT COUNT(*) as cnt FROM users WHERE role = 'ADMIN' AND is_active = 1"
  );
  return {
    adminClaimed: Number(row?.cnt ?? 0) > 0,
    usesEnvPasscode: envPass.length > 0,
  };
}

export async function authenticateUser(identifier: string, password: string): Promise<AuthUser | null> {
  const normalized = identifier.trim();
  if (!normalized || !password) return null;

  const envPass = process.env.ADMIN_PASSCODE?.trim();
  const row = await dbGet<{
    id: number;
    username: string;
    email: string;
    password_hash: string;
    role: UserRole;
    full_name: string;
    is_active: number;
  }>(
    `SELECT id, username, email, password_hash, role, full_name, is_active
     FROM users
     WHERE (lower(username) = lower(?) OR lower(email) = lower(?)) AND is_active = 1`,
    normalized,
    normalized
  );

  if (!row) {
    if (
      envPass &&
      envPass.length > 0 &&
      (normalized.toLowerCase() === 'admin' || normalized.toLowerCase() === 'admin@examguard.local')
    ) {
      const a = Buffer.from(password);
      const b = Buffer.from(envPass);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
        const existingAdmin = await dbGet<{ cnt: number }>(
          "SELECT COUNT(*) as cnt FROM users WHERE role = 'ADMIN' AND is_active = 1"
        );
        if (Number(existingAdmin?.cnt ?? 0) === 0) {
          const pwHash = hashPassword(envPass);
          const inserted = await dbRun(
            `INSERT INTO users (username, email, password_hash, role, full_name)
             VALUES ('admin', 'admin@examguard.local', ?, 'ADMIN', 'Platform Administrator')`,
            pwHash
          );
          return {
            id: inserted.lastInsertRowid,
            username: 'admin',
            email: 'admin@examguard.local',
            role: 'ADMIN',
            fullName: 'Platform Administrator',
          };
        }
      }
    }
    return null;
  }

  if (row.role === 'ADMIN' && envPass && envPass.length > 0) {
    const a = Buffer.from(password);
    const b = Buffer.from(envPass);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      return {
        id: Number(row.id),
        username: row.username,
        email: row.email,
        role: row.role,
        fullName: row.full_name,
      };
    }
  }

  if (!verifyPassword(password, row.password_hash)) return null;

  return {
    id: Number(row.id),
    username: row.username,
    email: row.email,
    role: row.role,
    fullName: row.full_name,
  };
}

export async function bootstrapFirstAdmin(params: {
  username: string;
  email: string;
  password: string;
  fullName: string;
}): Promise<{ ok: true; user: AuthUser } | { ok: false; error: string }> {
  const status = await getAdminClaimStatus();
  if (status.usesEnvPasscode) {
    return { ok: false, error: 'Admin passcode is managed via server environment configuration.' };
  }
  if (status.adminClaimed) {
    return { ok: false, error: 'Administrator account has already been initialized.' };
  }

  const cleanUsername = params.username.trim();
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = params.fullName.trim() || 'Platform Administrator';
  if (cleanUsername.length < 3 || !cleanEmail.includes('@') || params.password.length < 8) {
    return { ok: false, error: 'Provide valid username, email, and password (min 8 characters).' };
  }

  try {
    const user = await dbTransaction(async (tx) => {
      const existing = await tx.get<{ cnt: number }>(
        "SELECT COUNT(*) as cnt FROM users WHERE role = 'ADMIN' AND is_active = 1"
      );
      if (Number(existing?.cnt ?? 0) > 0) {
        throw new Error('ALREADY_CLAIMED');
      }

      const pwHash = hashPassword(params.password);
      const res = await tx.run(
        `INSERT INTO users (username, email, password_hash, role, full_name)
         VALUES (?, ?, ?, 'ADMIN', ?)`,
        cleanUsername,
        cleanEmail,
        pwHash,
        cleanName
      );

      const created: AuthUser = {
        id: res.lastInsertRowid,
        username: cleanUsername,
        email: cleanEmail,
        role: 'ADMIN',
        fullName: cleanName,
      };

      await tx.run(
        `INSERT INTO audit_logs (actor_user_id, actor_role, action, target_resource, details_json, ip_address)
         VALUES (?, 'ADMIN', 'BOOTSTRAP_ADMIN', ?, ?, '127.0.0.1')`,
        created.id,
        `user:${created.id}`,
        JSON.stringify({ username: cleanUsername, email: cleanEmail })
      );

      return created;
    });

    return { ok: true, user };
  } catch (err) {
    if (err instanceof Error && err.message === 'ALREADY_CLAIMED') {
      return { ok: false, error: 'Administrator account has already been initialized.' };
    }
    return { ok: false, error: 'Username or email already exists.' };
  }
}

const rateLimitMap = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(maxRequests: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const key = `${req.ip ?? 'local'}:${req.baseUrl}${req.path}`;
    const now = Date.now();
    const current = rateLimitMap.get(key);
    if (!current || current.resetAt <= now) {
      rateLimitMap.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (current.count >= maxRequests) {
      res.status(429).json({ error: 'Rate limit exceeded. Please wait briefly before retrying.' });
      return;
    }
    current.count += 1;
    next();
  };
}
