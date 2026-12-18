import crypto from 'node:crypto';
import { Router } from 'express';
import { db, withTransaction } from '../db.ts';
import {
  hashDeviceToken,
  hashPassword,
  requireAuth,
  signSessionToken,
  verifyPassword,
  type AuthRequest,
  type AuthUser,
  type OwnerId,
  type RoleCode,
} from '../auth.ts';
import { recordAudit } from '../audit.ts';
import { seedStarterCatalog } from '../seed.ts';

export const authRouter = Router();

function getDeviceStatusFromHeader(deviceHeader: string | string[] | undefined) {
  if (typeof deviceHeader !== 'string' || !deviceHeader.trim()) {
    return { status: 'UNREGISTERED' as const, deviceId: null, deviceName: null, pairingCode: null };
  }
  const tokenHash = hashDeviceToken(deviceHeader.trim());
  const row = db
    .prepare(`SELECT id, device_name, pairing_code, status FROM device_authorisations WHERE device_token_hash = ?`)
    .get(tokenHash);
  if (!row) {
    return { status: 'UNREGISTERED' as const, deviceId: null, deviceName: null, pairingCode: null };
  }
  return {
    status: String(row['status']) as 'PENDING' | 'APPROVED' | 'REVOKED',
    deviceId: Number(row['id']),
    deviceName: String(row['device_name']),
    pairingCode: String(row['pairing_code']),
  };
}

authRouter.get('/bootstrap-status', (req, res) => {
  const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM profiles`).get();
  const initialized = Number(countRow?.['cnt'] ?? 0) > 0;
  const device = getDeviceStatusFromHeader(req.headers['x-device-token']);
  const settings = db
    .prepare(`SELECT business_name, currency_code, tax_rate_percent, tax_enabled, default_shot_ml FROM business_settings WHERE id = 1`)
    .get();
  res.json({
    initialized,
    device,
    businessName: settings ? String(settings['business_name']) : 'POS-GALAXY',
  });
});

function isBootstrapAuthorized(reqHeader: string | string[] | undefined): boolean {
  // Never allow web bootstrap when environment-based administrator credentials are configured
  if (process.env['ADMIN1_PASSWORD'] || process.env['ADMIN2_PASSWORD']) {
    return false;
  }

  const configuredToken = process.env['BOOTSTRAP_TOKEN']?.trim();
  if (configuredToken) {
    if (typeof reqHeader !== 'string' || !reqHeader.trim()) return false;
    const providedBuf = Buffer.from(reqHeader.trim());
    const expectedBuf = Buffer.from(configuredToken);
    return providedBuf.length === expectedBuf.length && crypto.timingSafeEqual(providedBuf, expectedBuf);
  }

  return process.env['ALLOW_FIRST_RUN_BOOTSTRAP'] === 'true';
}

authRouter.post('/bootstrap', (req, res) => {
  if (!isBootstrapAuthorized(req.headers['x-bootstrap-token'])) {
    res.status(403).json({
      error: 'First-time setup endpoint is disabled. Configure administrators via environment variables.',
    });
    return;
  }

  const body = req.body as {
    businessName?: string;
    admin1?: { fullName?: string; username?: string; email?: string; password?: string };
    admin2?: { fullName?: string; username?: string; email?: string; password?: string };
    cashier?: { fullName?: string; username?: string; email?: string; password?: string };
    deviceName?: string;
    deviceType?: string;
    includeStarterCatalog?: boolean;
  };

  if (
    !body.admin1?.username?.trim() ||
    !body.admin1?.password ||
    body.admin1.password.length < 6 ||
    !body.admin2?.username?.trim() ||
    !body.admin2?.password ||
    body.admin2.password.length < 6
  ) {
    res.status(400).json({
      error: 'Admin 1 and Admin 2 each require a username and a password of at least 6 characters.',
    });
    return;
  }

  const hasCashier = Boolean(body.cashier?.username?.trim());
  if (hasCashier && (!body.cashier?.password || body.cashier.password.length < 6)) {
    res.status(400).json({ error: 'Cashier password must be at least 6 characters when provided.' });
    return;
  }

  const u1 = body.admin1.username.trim().toLowerCase();
  const u2 = body.admin2.username.trim().toLowerCase();
  const u3 = hasCashier ? body.cashier!.username!.trim().toLowerCase() : null;
  const usernames = u3 ? [u1, u2, u3] : [u1, u2];
  if (new Set(usernames).size !== usernames.length) {
    res.status(400).json({ error: 'Each account must have a unique username.' });
    return;
  }

  try {
    const result = withTransaction(() => {
      const countRow = db.prepare(`SELECT COUNT(*) AS cnt FROM profiles`).get();
      if (Number(countRow?.['cnt'] ?? 0) > 0) {
        return { conflict: true as const };
      }

      if (body.businessName?.trim()) {
        db.prepare(`UPDATE business_settings SET business_name = ?, updated_at = datetime('now') WHERE id = 1`).run(
          body.businessName.trim()
        );
      }

      const r1 = db
        .prepare(
          `INSERT INTO profiles (username, email, full_name, role_code, owner_scope, password_hash)
           VALUES (?, ?, ?, 'ADMIN_1', 'ADMIN_1', ?)`
        )
        .run(
          u1,
          body.admin1!.email?.trim() || null,
          body.admin1!.fullName?.trim() || 'Admin 1',
          hashPassword(body.admin1!.password!)
        );
      const admin1Id = Number(r1.lastInsertRowid);

      const r2 = db
        .prepare(
          `INSERT INTO profiles (username, email, full_name, role_code, owner_scope, password_hash)
           VALUES (?, ?, ?, 'ADMIN_2', 'ADMIN_2', ?)`
        )
        .run(
          u2,
          body.admin2!.email?.trim() || null,
          body.admin2!.fullName?.trim() || 'Admin 2',
          hashPassword(body.admin2!.password!)
        );
      const admin2Id = Number(r2.lastInsertRowid);

      let cashierId: number | null = null;
      if (u3 && body.cashier?.password) {
        const r3 = db
          .prepare(
            `INSERT INTO profiles (username, email, full_name, role_code, owner_scope, password_hash)
             VALUES (?, ?, ?, 'CASHIER', NULL, ?)`
          )
          .run(
            u3,
            body.cashier.email?.trim() || null,
            body.cashier.fullName?.trim() || 'Main Cashier',
            hashPassword(body.cashier.password)
          );
        cashierId = Number(r3.lastInsertRowid);
      }

      const rawDeviceToken = crypto.randomBytes(32).toString('hex');
      const pairingCode = crypto.randomBytes(3).toString('hex').toUpperCase();
      const devRes = db
        .prepare(
          `INSERT INTO device_authorisations (
            device_token_hash, device_name, device_type, pairing_code, status, approved_by
          ) VALUES (?, ?, ?, ?, 'APPROVED', ?)`
        )
        .run(
          hashDeviceToken(rawDeviceToken),
          body.deviceName?.trim() || 'Primary POS Terminal',
          body.deviceType?.trim() || 'Browser',
          pairingCode,
          admin1Id
        );
      const deviceId = Number(devRes.lastInsertRowid);

      if (body.includeStarterCatalog !== false) {
        seedStarterCatalog(admin1Id, admin2Id);
      }

      recordAudit({
        userId: admin1Id,
        usernameSnapshot: u1,
        roleSnapshot: 'ADMIN_1',
        action: 'SYSTEM_BOOTSTRAP',
        entityType: 'profiles',
        recordId: [admin1Id, admin2Id, cashierId].filter(Boolean).join(','),
        newValue: { admin1: u1, admin2: u2, cashier: u3, starterCatalog: body.includeStarterCatalog !== false },
        ipAddress: req.ip ?? null,
        deviceId,
      });

      const user: AuthUser = {
        id: admin1Id,
        username: u1,
        email: body.admin1!.email?.trim() || null,
        fullName: body.admin1!.fullName?.trim() || 'Admin 1',
        roleCode: 'ADMIN_1',
        ownerScope: 'ADMIN_1',
      };
      const session = signSessionToken(user);

      return {
        conflict: false as const,
        user,
        session,
        deviceToken: rawDeviceToken,
        device: { id: deviceId, status: 'APPROVED', pairingCode, deviceName: body.deviceName?.trim() || 'Primary POS Terminal' },
      };
    });

    if (result.conflict) {
      res.status(409).json({ error: 'System is already initialized. Please sign in.' });
      return;
    }

    res.status(201).json({
      token: result.session.token,
      expiresAt: result.session.expiresAt,
      user: result.user,
      deviceToken: result.deviceToken,
      device: result.device,
    });
  } catch (error) {
    console.error('Bootstrap error:', error);
    res.status(500).json({ error: 'Failed to initialize system accounts.' });
  }
});

authRouter.post('/login', (req, res) => {
  const body = req.body as { username?: string; password?: string };
  const identifier = body.username?.trim().toLowerCase();
  const password = body.password ?? '';

  if (!identifier || !password) {
    res.status(400).json({ error: 'Username and password are required.' });
    return;
  }

  const row = db
    .prepare(
      `SELECT id, username, email, full_name, role_code, owner_scope, password_hash, is_active, password_version
       FROM profiles
       WHERE lower(username) = ? OR lower(coalesce(email, '')) = ?`
    )
    .get(identifier, identifier);

  if (!row) {
    recordAudit({
      usernameSnapshot: identifier,
      action: 'LOGIN_FAILED',
      entityType: 'auth',
      newValue: { reason: 'User not found' },
      ipAddress: req.ip ?? null,
    });
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  if (Number(row['is_active']) !== 1) {
    recordAudit({
      userId: Number(row['id']),
      usernameSnapshot: String(row['username']),
      roleSnapshot: String(row['role_code']),
      action: 'LOGIN_BLOCKED',
      entityType: 'auth',
      newValue: { reason: 'Account inactive' },
      ipAddress: req.ip ?? null,
    });
    res.status(403).json({ error: 'This account has been deactivated by an administrator.' });
    return;
  }

  const valid = verifyPassword(password, String(row['password_hash']));
  if (!valid) {
    recordAudit({
      userId: Number(row['id']),
      usernameSnapshot: String(row['username']),
      roleSnapshot: String(row['role_code']),
      action: 'LOGIN_FAILED',
      entityType: 'auth',
      newValue: { reason: 'Incorrect password' },
      ipAddress: req.ip ?? null,
    });
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  const user: AuthUser = {
    id: Number(row['id']),
    username: String(row['username']),
    email: row['email'] ? String(row['email']) : null,
    fullName: String(row['full_name']),
    roleCode: String(row['role_code']) as RoleCode,
    ownerScope: row['owner_scope'] ? (String(row['owner_scope']) as OwnerId) : null,
    passwordVersion: Number(row['password_version'] ?? 1),
  };

  const device = getDeviceStatusFromHeader(req.headers['x-device-token']);
  if (user.roleCode === 'CASHIER' && device.status !== 'APPROVED') {
    recordAudit({
      userId: user.id,
      usernameSnapshot: user.username,
      roleSnapshot: user.roleCode,
      action: 'LOGIN_DEVICE_UNAPPROVED',
      entityType: 'device_authorisations',
      recordId: device.deviceId,
      newValue: { deviceStatus: device.status },
      ipAddress: req.ip ?? null,
    });
    res.status(403).json({
      error:
        device.status === 'PENDING'
          ? `Device "${device.deviceName}" (Code: ${device.pairingCode}) is waiting for Administrator approval.`
          : device.status === 'REVOKED'
            ? 'This device has been revoked by an administrator.'
            : 'This device must be registered and approved by an administrator before a cashier can sign in.',
      code: 'DEVICE_NOT_APPROVED',
      device,
    });
    return;
  }

  const session = signSessionToken(user);
  recordAudit({
    userId: user.id,
    usernameSnapshot: user.username,
    roleSnapshot: user.roleCode,
    action: 'LOGIN_SUCCESS',
    entityType: 'auth',
    recordId: user.id,
    ipAddress: req.ip ?? null,
    deviceId: device.deviceId,
  });

  res.json({
    token: session.token,
    expiresAt: session.expiresAt,
    user,
    device,
  });
});

authRouter.get('/me', requireAuth, (req: AuthRequest, res) => {
  const device = getDeviceStatusFromHeader(req.headers['x-device-token']);
  const settings = db
    .prepare(
      `SELECT business_name, currency_code, tax_rate_percent, tax_enabled, receipt_footer, default_shot_ml,
              waiter_allow_multiple_open_issuances, waiter_max_outstanding_limit,
              waiter_allocation_policy, waiter_overdue_hours
       FROM business_settings WHERE id = 1`
    )
    .get();
  res.json({
    user: req.user,
    device,
    settings,
  });
});

authRouter.post('/change-password', requireAuth, (req: AuthRequest, res) => {
  const body = req.body as { currentPassword?: string; newPassword?: string };
  if (!body.currentPassword || !body.newPassword || body.newPassword.length < 6) {
    res.status(400).json({ error: 'Current password and a new password (min 6 chars) are required.' });
    return;
  }
  const row = db.prepare(`SELECT password_hash FROM profiles WHERE id = ?`).get(req.user!.id);
  if (!row || !verifyPassword(body.currentPassword, String(row['password_hash']))) {
    res.status(400).json({ error: 'Current password is incorrect.' });
    return;
  }

  db.prepare(
    `UPDATE profiles
     SET password_hash = ?, password_version = password_version + 1, updated_at = datetime('now')
     WHERE id = ?`
  ).run(hashPassword(body.newPassword), req.user!.id);
  recordAudit({
    userId: req.user!.id,
    usernameSnapshot: req.user!.username,
    roleSnapshot: req.user!.roleCode,
    action: 'PASSWORD_CHANGED',
    entityType: 'profiles',
    recordId: req.user!.id,
    ipAddress: req.ip ?? null,
    deviceId: req.deviceId ?? null,
  });

  res.json({ ok: true });
});

authRouter.post('/logout', requireAuth, (req: AuthRequest, res) => {
  recordAudit({
    userId: req.user!.id,
    usernameSnapshot: req.user!.username,
    roleSnapshot: req.user!.roleCode,
    action: 'LOGOUT',
    entityType: 'auth',
    recordId: req.user!.id,
    ipAddress: req.ip ?? null,
    deviceId: req.deviceId ?? null,
  });
  res.json({ ok: true });
});
