import crypto from 'node:crypto';
import { Router } from 'express';
import { insertAndGetId, query, queryOne, withTransaction } from '../db.ts';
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
import { asyncHandler } from '../http.ts';
import { seedStarterCatalog } from '../seed.ts';

export const authRouter = Router();

function safeCompareSecret(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function hasEnvAdminCredentials(): boolean {
  return Boolean(
    process.env['ADMIN1_EMAIL']?.trim() &&
      process.env['ADMIN1_PASSWORD'] &&
      process.env['ADMIN2_EMAIL']?.trim() &&
      process.env['ADMIN2_PASSWORD']
  );
}

async function getDeviceStatusFromHeader(deviceHeader: string | string[] | undefined) {
  if (typeof deviceHeader !== 'string' || !deviceHeader.trim()) {
    return { status: 'UNREGISTERED' as const, deviceId: null, deviceName: null, pairingCode: null };
  }
  const tokenHash = hashDeviceToken(deviceHeader.trim());
  const row = await queryOne(
    `SELECT id, device_name, pairing_code, status FROM device_authorisations WHERE device_token_hash = $1`,
    [tokenHash]
  );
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

authRouter.get(
  '/bootstrap-status',
  asyncHandler(async (req, res) => {
    const countRow = await queryOne(`SELECT COUNT(*) AS cnt FROM profiles`);
    const initialized = Number(countRow?.['cnt'] ?? 0) > 0;
    const device = await getDeviceStatusFromHeader(req.headers['x-device-token']);
    const settings = await queryOne(
      `SELECT business_name, currency_code, tax_rate_percent, tax_enabled, default_shot_ml
       FROM business_settings WHERE id = 1`
    );
    res.json({
      initialized,
      device,
      businessName: settings ? String(settings['business_name']) : 'GALAXY INN',
    });
  })
);

authRouter.post(
  '/bootstrap',
  asyncHandler(async (req, res) => {
    if (hasEnvAdminCredentials()) {
      res.status(403).json({
        error: 'First-time setup is disabled when administrator credentials are managed via environment variables.',
      });
      return;
    }

    const bootstrapToken = process.env['BOOTSTRAP_TOKEN']?.trim();
    const allowOpenBootstrap = process.env['ALLOW_FIRST_RUN_BOOTSTRAP'] === 'true';

    if (bootstrapToken) {
      const provided = typeof req.headers['x-bootstrap-token'] === 'string' ? req.headers['x-bootstrap-token'].trim() : '';
      if (!provided || !safeCompareSecret(provided, bootstrapToken)) {
        res.status(403).json({ error: 'Valid setup token required to initialize accounts.' });
        return;
      }
    } else if (!allowOpenBootstrap) {
      res.status(403).json({
        error:
          'First-time setup endpoint is disabled. Provision administrators via environment variables or configure BOOTSTRAP_TOKEN.',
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

    const result = await withTransaction(async () => {
      const countRow = await queryOne(`SELECT COUNT(*) AS cnt FROM profiles`);
      if (Number(countRow?.['cnt'] ?? 0) > 0) {
        return { conflict: true as const };
      }

      if (body.businessName?.trim()) {
        await query(`UPDATE business_settings SET business_name = $1, updated_at = NOW() WHERE id = 1`, [
          body.businessName.trim(),
        ]);
      }

      const admin1Id = await insertAndGetId(
        `INSERT INTO profiles (username, email, full_name, role_code, owner_scope, password_hash, password_version)
         VALUES ($1, $2, $3, 'ADMIN_1', 'ADMIN_1', $4, 1)`,
        [
          u1,
          body.admin1!.email?.trim() || null,
          body.admin1!.fullName?.trim() || 'Admin 1',
          hashPassword(body.admin1!.password!),
        ]
      );

      const admin2Id = await insertAndGetId(
        `INSERT INTO profiles (username, email, full_name, role_code, owner_scope, password_hash, password_version)
         VALUES ($1, $2, $3, 'ADMIN_2', 'ADMIN_2', $4, 1)`,
        [
          u2,
          body.admin2!.email?.trim() || null,
          body.admin2!.fullName?.trim() || 'Admin 2',
          hashPassword(body.admin2!.password!),
        ]
      );

      let cashierId: number | null = null;
      if (u3 && body.cashier?.password) {
        cashierId = await insertAndGetId(
          `INSERT INTO profiles (username, email, full_name, role_code, owner_scope, password_hash, password_version)
           VALUES ($1, $2, $3, 'CASHIER', NULL, $4, 1)`,
          [
            u3,
            body.cashier.email?.trim() || null,
            body.cashier.fullName?.trim() || 'Main Cashier',
            hashPassword(body.cashier.password),
          ]
        );
      }

      const rawDeviceToken = crypto.randomBytes(32).toString('hex');
      const pairingCode = crypto.randomBytes(3).toString('hex').toUpperCase();
      const deviceId = await insertAndGetId(
        `INSERT INTO device_authorisations (
          device_token_hash, device_name, device_type, pairing_code, status, approved_by
        ) VALUES ($1, $2, $3, $4, 'APPROVED', $5)`,
        [
          hashDeviceToken(rawDeviceToken),
          body.deviceName?.trim() || 'Primary POS Terminal',
          body.deviceType?.trim() || 'Browser',
          pairingCode,
          admin1Id,
        ]
      );

      if (body.includeStarterCatalog === true) {
        await seedStarterCatalog(admin1Id, admin2Id);
      }

      await recordAudit({
        userId: admin1Id,
        usernameSnapshot: u1,
        roleSnapshot: 'ADMIN_1',
        action: 'SYSTEM_BOOTSTRAP',
        entityType: 'profiles',
        recordId: [admin1Id, admin2Id, cashierId].filter(Boolean).join(','),
        newValue: { admin1: u1, admin2: u2, cashier: u3, starterCatalog: body.includeStarterCatalog === true },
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
        passwordVersion: 1,
      };
      const session = signSessionToken(user);

      return {
        conflict: false as const,
        user,
        session,
        deviceToken: rawDeviceToken,
        device: {
          id: deviceId,
          status: 'APPROVED',
          pairingCode,
          deviceName: body.deviceName?.trim() || 'Primary POS Terminal',
        },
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
  })
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const body = req.body as { username?: string; password?: string };
    const identifier = body.username?.trim().toLowerCase();
    const password = body.password ?? '';

    if (!identifier || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }

    const row = await queryOne(
      `SELECT id, username, email, full_name, role_code, owner_scope, password_hash, is_active, password_version
       FROM profiles
       WHERE lower(username) = $1 OR lower(COALESCE(email, '')) = $2`,
      [identifier, identifier]
    );

    if (!row) {
      await recordAudit({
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
      await recordAudit({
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
      await recordAudit({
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

    const device = await getDeviceStatusFromHeader(req.headers['x-device-token']);
    if (user.roleCode === 'CASHIER' && device.status !== 'APPROVED') {
      await recordAudit({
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
    await recordAudit({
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
  })
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req: AuthRequest, res) => {
    const device = await getDeviceStatusFromHeader(req.headers['x-device-token']);
    const settings = await queryOne(
      `SELECT business_name, currency_code, tax_rate_percent, tax_enabled, receipt_footer, default_shot_ml,
              waiter_allow_multiple_open_issuances, waiter_max_outstanding_limit,
              waiter_allocation_policy, waiter_overdue_hours
       FROM business_settings WHERE id = 1`
    );
    res.json({
      user: req.user,
      device,
      settings,
    });
  })
);

authRouter.post(
  '/change-password',
  requireAuth,
  asyncHandler(async (req: AuthRequest, res) => {
    const body = req.body as { currentPassword?: string; newPassword?: string };
    if (!body.currentPassword || !body.newPassword || body.newPassword.length < 6) {
      res.status(400).json({ error: 'Current password and a new password (min 6 chars) are required.' });
      return;
    }
    const row = await queryOne(`SELECT password_hash FROM profiles WHERE id = $1`, [req.user!.id]);
    if (!row || !verifyPassword(body.currentPassword, String(row['password_hash']))) {
      res.status(400).json({ error: 'Current password is incorrect.' });
      return;
    }

    await query(
      `UPDATE profiles
       SET password_hash = $1,
           password_version = password_version + 1,
           updated_at = NOW()
       WHERE id = $2`,
      [hashPassword(body.newPassword), req.user!.id]
    );
    await recordAudit({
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
  })
);

authRouter.post(
  '/logout',
  requireAuth,
  asyncHandler(async (req: AuthRequest, res) => {
    await recordAudit({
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
  })
);
