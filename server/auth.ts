import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { query, queryOne } from './db.ts';

export type RoleCode = 'ADMIN_1' | 'ADMIN_2' | 'CASHIER';
export type OwnerId = 'ADMIN_1' | 'ADMIN_2';

export interface AuthUser {
  id: number;
  username: string;
  email: string | null;
  fullName: string;
  roleCode: RoleCode;
  ownerScope: OwnerId | null;
  passwordVersion?: number;
}

export interface AuthRequest extends Request {
  user?: AuthUser;
  deviceId?: number | null;
}

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
let warnedMissingSecret = false;

function getSessionSecret(): string {
  const configured = process.env['SESSION_SECRET']?.trim();
  if (configured) {
    if ((process.env['NODE_ENV'] === 'production' || process.env['REQUIRE_SESSION_SECRET'] === 'true') && configured.length < 32) {
      throw new Error('SESSION_SECRET must be at least 32 characters long in production.');
    }
    return configured;
  }
  if (process.env['VERCEL'] || process.env['REQUIRE_SESSION_SECRET'] === 'true') {
    throw new Error('SESSION_SECRET environment variable is required in this deployment environment.');
  }
  if (!warnedMissingSecret && process.env['NODE_ENV'] === 'production') {
    warnedMissingSecret = true;
    console.warn('[GALAXY INN] SESSION_SECRET is not set. Using an in-memory secret; sessions will reset on restart.');
  }
  return EPHEMERAL_FALLBACK_SECRET;
}

export const SESSION_TTL_MS = 1000 * 60 * 60 * 3; // 3 hours

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hashDeviceToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function signSessionToken(user: AuthUser): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({
      uid: user.id,
      role: user.roleCode,
      pv: user.passwordVersion ?? 1,
      exp: expiresAt,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expiresAt };
}

export function verifySessionToken(token: string): { uid: number; role: RoleCode; pv: number; exp: number } | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid: number;
      role: RoleCode;
      pv?: number;
      exp: number;
    };
    if (!parsed.uid || !parsed.exp || typeof parsed.pv !== 'number' || Date.now() > parsed.exp) {
      return null;
    }
    return { uid: parsed.uid, role: parsed.role, pv: parsed.pv, exp: parsed.exp };
  } catch {
    return null;
  }
}

export async function getAuthUserById(userId: number): Promise<AuthUser | null> {
  const row = await queryOne(
    `SELECT id, username, email, full_name, role_code, owner_scope, is_active, password_version
     FROM profiles WHERE id = $1`,
    [userId]
  );
  if (!row || Number(row['is_active']) !== 1) return null;
  return {
    id: Number(row['id']),
    username: String(row['username']),
    email: row['email'] ? String(row['email']) : null,
    fullName: String(row['full_name']),
    roleCode: String(row['role_code']) as RoleCode,
    ownerScope: row['owner_scope'] ? (String(row['owner_scope']) as OwnerId) : null,
    passwordVersion: Number(row['password_version'] ?? 1),
  };
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  void (async () => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    const decoded = verifySessionToken(token);
    if (!decoded) {
      res.status(401).json({ error: 'Session expired or invalid. Please log in again.' });
      return;
    }
    const user = await getAuthUserById(decoded.uid);
    if (!user) {
      res.status(401).json({ error: 'Account is disabled or not found.' });
      return;
    }
    if (decoded.pv !== (user.passwordVersion ?? 1)) {
      res.status(401).json({ error: 'Session invalidated after account security update. Please log in again.' });
      return;
    }
    req.user = user;

    const deviceHeader = req.headers['x-device-token'];
    if (typeof deviceHeader === 'string' && deviceHeader.trim().length > 0) {
      const tokenHash = hashDeviceToken(deviceHeader.trim());
      const devRow = await queryOne(
        `SELECT id, status FROM device_authorisations WHERE device_token_hash = $1`,
        [tokenHash]
      );
      if (devRow && String(devRow['status']) === 'APPROVED') {
        req.deviceId = Number(devRow['id']);
        await query(`UPDATE device_authorisations SET last_seen_at = NOW() WHERE id = $1`, [req.deviceId]);
      } else if (devRow && String(devRow['status']) === 'REVOKED' && user.roleCode === 'CASHIER') {
        res.status(403).json({ error: 'This device has been revoked by an administrator.' });
        return;
      } else {
        req.deviceId = null;
      }
    } else {
      req.deviceId = null;
    }

    next();
  })().catch(next);
}

export function requireAdmin(req: AuthRequest, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required.' });
    return;
  }
  if (req.user.roleCode !== 'ADMIN_1' && req.user.roleCode !== 'ADMIN_2') {
    res.status(403).json({ error: 'Administrator privileges required.' });
    return;
  }
  next();
}

export function requireApprovedCashierDevice(req: AuthRequest, res: Response, next: NextFunction): void {
  void (async () => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (req.user.roleCode === 'ADMIN_1' || req.user.roleCode === 'ADMIN_2') {
      next();
      return;
    }
    const deviceHeader = req.headers['x-device-token'];
    if (typeof deviceHeader !== 'string' || !deviceHeader.trim()) {
      res.status(403).json({ error: 'Device authorisation required for cashier terminal operations.' });
      return;
    }
    const tokenHash = hashDeviceToken(deviceHeader.trim());
    const devRow = await queryOne(
      `SELECT id, status FROM device_authorisations WHERE device_token_hash = $1`,
      [tokenHash]
    );
    if (!devRow || String(devRow['status']) !== 'APPROVED') {
      res.status(403).json({ error: 'This terminal must be approved by an administrator before processing sales.' });
      return;
    }
    req.deviceId = Number(devRow['id']);
    next();
  })().catch(next);
}
