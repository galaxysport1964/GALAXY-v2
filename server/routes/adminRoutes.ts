import crypto from 'node:crypto';
import { Router } from 'express';
import { db, withTransaction } from '../db.ts';
import {
  hashDeviceToken,
  hashPassword,
  requireAdmin,
  requireAuth,
  type AuthRequest,
} from '../auth.ts';
import { recordAudit } from '../audit.ts';

export const adminRouter = Router();

// Device registration (public endpoint for a terminal requesting approval)
adminRouter.post('/devices/register', (req, res) => {
  const body = req.body as { deviceName?: string; deviceType?: string };
  const deviceName = body.deviceName?.trim() || 'POS Terminal';
  const deviceType = body.deviceType?.trim() || 'Web Browser';

  const rawToken = crypto.randomBytes(32).toString('hex');
  const pairingCode = crypto.randomBytes(3).toString('hex').toUpperCase();

  const ins = db
    .prepare(
      `INSERT INTO device_authorisations (device_token_hash, device_name, device_type, pairing_code, status)
       VALUES (?, ?, ?, ?, 'PENDING')`
    )
    .run(hashDeviceToken(rawToken), deviceName, deviceType, pairingCode);

  const deviceId = Number(ins.lastInsertRowid);
  recordAudit({
    action: 'DEVICE_REGISTERED_PENDING',
    entityType: 'device_authorisations',
    recordId: deviceId,
    newValue: { deviceName, deviceType, pairingCode },
    ipAddress: req.ip ?? null,
    deviceId,
  });

  res.status(201).json({
    deviceToken: rawToken,
    device: {
      id: deviceId,
      deviceName,
      deviceType,
      pairingCode,
      status: 'PENDING',
    },
  });
});

// Admin can immediately authorise the browser/terminal they are currently signed into
adminRouter.post('/devices/register-self', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const body = req.body as { deviceName?: string; deviceType?: string };
  const deviceName = body.deviceName?.trim() || 'Admin Authorised Terminal';
  const deviceType = body.deviceType?.trim() || 'Web Browser';

  const rawToken = crypto.randomBytes(32).toString('hex');
  const pairingCode = crypto.randomBytes(3).toString('hex').toUpperCase();

  const ins = db
    .prepare(
      `INSERT INTO device_authorisations (
        device_token_hash, device_name, device_type, pairing_code, status, approved_by
      ) VALUES (?, ?, ?, ?, 'APPROVED', ?)`
    )
    .run(hashDeviceToken(rawToken), deviceName, deviceType, pairingCode, req.user!.id);

  const deviceId = Number(ins.lastInsertRowid);
  recordAudit({
    userId: req.user!.id,
    usernameSnapshot: req.user!.username,
    roleSnapshot: req.user!.roleCode,
    action: 'DEVICE_SELF_APPROVED',
    entityType: 'device_authorisations',
    recordId: deviceId,
    newValue: { deviceName, deviceType, pairingCode },
    ipAddress: req.ip ?? null,
    deviceId,
  });

  res.status(201).json({
    deviceToken: rawToken,
    device: {
      id: deviceId,
      deviceName,
      deviceType,
      pairingCode,
      status: 'APPROVED',
    },
  });
});

adminRouter.get('/devices', requireAuth, requireAdmin, (_req, res) => {
  const devices = db
    .prepare(
      `SELECT d.id, d.device_name, d.device_type, d.pairing_code, d.status,
              d.last_seen_at, d.created_at, d.revoked_at, pr.full_name AS approved_by_name
       FROM device_authorisations d
       LEFT JOIN profiles pr ON pr.id = d.approved_by
       ORDER BY d.id DESC`
    )
    .all();
  res.json({ devices });
});

adminRouter.post('/devices/:id/approve', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const id = Number(req.params['id']);
  const existing = db.prepare(`SELECT * FROM device_authorisations WHERE id = ?`).get(id);
  if (!existing) {
    res.status(404).json({ error: 'Device not found.' });
    return;
  }

  db.prepare(
    `UPDATE device_authorisations SET status = 'APPROVED', approved_by = ?, revoked_at = NULL WHERE id = ?`
  ).run(req.user!.id, id);

  recordAudit({
    userId: req.user!.id,
    usernameSnapshot: req.user!.username,
    roleSnapshot: req.user!.roleCode,
    action: 'DEVICE_APPROVED',
    entityType: 'device_authorisations',
    recordId: id,
    previousValue: { status: existing['status'] },
    newValue: { status: 'APPROVED' },
    ipAddress: req.ip ?? null,
    deviceId: req.deviceId ?? null,
  });

  res.json({ ok: true });
});

adminRouter.post('/devices/:id/revoke', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const id = Number(req.params['id']);
  const existing = db.prepare(`SELECT * FROM device_authorisations WHERE id = ?`).get(id);
  if (!existing) {
    res.status(404).json({ error: 'Device not found.' });
    return;
  }

  db.prepare(
    `UPDATE device_authorisations SET status = 'REVOKED', revoked_at = datetime('now') WHERE id = ?`
  ).run(id);

  recordAudit({
    userId: req.user!.id,
    usernameSnapshot: req.user!.username,
    roleSnapshot: req.user!.roleCode,
    action: 'DEVICE_REVOKED',
    entityType: 'device_authorisations',
    recordId: id,
    previousValue: { status: existing['status'] },
    newValue: { status: 'REVOKED' },
    ipAddress: req.ip ?? null,
    deviceId: req.deviceId ?? null,
  });

  res.json({ ok: true });
});

// Employee Management (strictly strips password_hash and enforces Admin 1 <-> Admin 2 separation)
adminRouter.get('/employees', requireAuth, requireAdmin, (_req, res) => {
  const employees = db
    .prepare(
      `SELECT id, username, email, full_name, role_code, owner_scope, is_active, created_at, updated_at
       FROM profiles
       ORDER BY CASE role_code WHEN 'ADMIN_1' THEN 1 WHEN 'ADMIN_2' THEN 2 ELSE 3 END, id ASC`
    )
    .all();
  res.json({ employees });
});

adminRouter.post('/employees', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const body = req.body as {
    username?: string;
    email?: string;
    fullName?: string;
    password?: string;
  };
  const username = body.username?.trim().toLowerCase();
  const fullName = body.fullName?.trim();
  const password = body.password ?? '';

  if (!username || !fullName || password.length < 6) {
    res.status(400).json({ error: 'Username, full name, and a password (min 6 chars) are required.' });
    return;
  }

  try {
    const ins = db
      .prepare(
        `INSERT INTO profiles (username, email, full_name, role_code, owner_scope, password_hash)
         VALUES (?, ?, ?, 'CASHIER', NULL, ?)`
      )
      .run(username, body.email?.trim() || null, fullName, hashPassword(password));
    const id = Number(ins.lastInsertRowid);

    recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'EMPLOYEE_CREATED',
      entityType: 'profiles',
      recordId: id,
      newValue: { username, fullName, roleCode: 'CASHIER' },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });

    const created = db
      .prepare(`SELECT id, username, email, full_name, role_code, owner_scope, is_active, created_at FROM profiles WHERE id = ?`)
      .get(id);
    res.status(201).json({ employee: created });
  } catch {
    res.status(409).json({ error: 'Username already exists.' });
  }
});

adminRouter.patch('/employees/:id', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const targetId = Number(req.params['id']);
  const target = db.prepare(`SELECT * FROM profiles WHERE id = ?`).get(targetId);
  if (!target) {
    res.status(404).json({ error: 'Employee not found.' });
    return;
  }

  const targetRole = String(target['role_code']);
  // Admin 1 cannot modify Admin 2, and Admin 2 cannot modify Admin 1
  if ((targetRole === 'ADMIN_1' || targetRole === 'ADMIN_2') && targetId !== req.user!.id) {
    res.status(403).json({ error: 'You cannot modify or disable the other administrator account.' });
    return;
  }

  const body = req.body as { isActive?: boolean; fullName?: string; newPassword?: string };
  if (body.isActive === false && targetId === req.user!.id) {
    res.status(400).json({ error: 'You cannot deactivate your own account.' });
    return;
  }
  if (body.newPassword !== undefined && body.newPassword.length < 6) {
    res.status(400).json({ error: 'New password must be at least 6 characters.' });
    return;
  }

  const isActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : Number(target['is_active']);
  const fullName = body.fullName?.trim() || String(target['full_name']);
  const newPasswordHash = body.newPassword
    ? hashPassword(body.newPassword)
    : String(target['password_hash']);

  const bumpVersion = body.newPassword || isActive !== Number(target['is_active']) ? 1 : 0;
  db.prepare(
    `UPDATE profiles
     SET is_active = ?, full_name = ?, password_hash = ?, password_version = password_version + ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(isActive, fullName, newPasswordHash, bumpVersion, targetId);

  recordAudit({
    userId: req.user!.id,
    usernameSnapshot: req.user!.username,
    roleSnapshot: req.user!.roleCode,
    action: 'EMPLOYEE_UPDATED',
    entityType: 'profiles',
    recordId: targetId,
    previousValue: { isActive: target['is_active'], fullName: target['full_name'] },
    newValue: { isActive, fullName, passwordReset: Boolean(body.newPassword) },
    ipAddress: req.ip ?? null,
    deviceId: req.deviceId ?? null,
  });

  const updated = db
    .prepare(`SELECT id, username, email, full_name, role_code, owner_scope, is_active, created_at FROM profiles WHERE id = ?`)
    .get(targetId);
  res.json({ employee: updated });
});

adminRouter.get('/audit-logs', requireAuth, requireAdmin, (req, res) => {
  const limit = Math.min(300, Math.max(20, Number(req.query['limit'] ?? 100)));
  const rows = db
    .prepare(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT ?`)
    .all(limit);
  res.json({ logs: rows });
});

adminRouter.get('/settings', requireAuth, requireAdmin, (_req, res) => {
  const settings = db.prepare(`SELECT * FROM business_settings WHERE id = 1`).get();
  res.json({ settings });
});

adminRouter.put('/settings', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const body = req.body as {
    businessName?: string;
    currencyCode?: string;
    taxRatePercent?: number;
    taxEnabled?: boolean;
    receiptFooter?: string;
    defaultShotMl?: number;
    waiterAllowMultipleOpenIssuances?: boolean;
    waiterMaxOutstandingLimit?: number;
    waiterAllocationPolicy?: 'OLDEST_FIRST' | 'PROPORTIONAL';
    waiterOverdueHours?: number;
  };

  const existing = db.prepare(`SELECT * FROM business_settings WHERE id = 1`).get();
  const businessName = body.businessName?.trim() || String(existing?.['business_name'] ?? 'POS-GALAXY');
  const currencyCode = body.currencyCode?.trim() || String(existing?.['currency_code'] ?? 'KSh');
  const taxRatePercent = Math.max(0, Math.min(50, Number(body.taxRatePercent ?? existing?.['tax_rate_percent'] ?? 0)));
  const taxEnabled = body.taxEnabled !== undefined ? (body.taxEnabled ? 1 : 0) : Number(existing?.['tax_enabled'] ?? 0);
  const receiptFooter = body.receiptFooter?.trim() || String(existing?.['receipt_footer'] ?? '');
  const defaultShotMl = Math.max(10, Math.round(Number(body.defaultShotMl ?? existing?.['default_shot_ml'] ?? 30)));
  const allowMulti =
    body.waiterAllowMultipleOpenIssuances !== undefined
      ? body.waiterAllowMultipleOpenIssuances
        ? 1
        : 0
      : Number(existing?.['waiter_allow_multiple_open_issuances'] ?? 1);
  const maxLimit = Math.max(
    0,
    Number(body.waiterMaxOutstandingLimit ?? existing?.['waiter_max_outstanding_limit'] ?? 0)
  );
  const allocPolicy =
    body.waiterAllocationPolicy === 'PROPORTIONAL' || body.waiterAllocationPolicy === 'OLDEST_FIRST'
      ? body.waiterAllocationPolicy
      : String(existing?.['waiter_allocation_policy'] ?? 'OLDEST_FIRST');
  const overdueHours = Math.max(
    1,
    Math.round(Number(body.waiterOverdueHours ?? existing?.['waiter_overdue_hours'] ?? 24))
  );

  db.prepare(
    `UPDATE business_settings
     SET business_name = ?, currency_code = ?, tax_rate_percent = ?, tax_enabled = ?,
         receipt_footer = ?, default_shot_ml = ?,
         waiter_allow_multiple_open_issuances = ?, waiter_max_outstanding_limit = ?,
         waiter_allocation_policy = ?, waiter_overdue_hours = ?,
         updated_by = ?, updated_at = datetime('now')
     WHERE id = 1`
  ).run(
    businessName,
    currencyCode,
    taxRatePercent,
    taxEnabled,
    receiptFooter,
    defaultShotMl,
    allowMulti,
    maxLimit,
    allocPolicy,
    overdueHours,
    req.user!.id
  );

  recordAudit({
    userId: req.user!.id,
    usernameSnapshot: req.user!.username,
    roleSnapshot: req.user!.roleCode,
    action: 'SETTINGS_UPDATED',
    entityType: 'business_settings',
    recordId: 1,
    previousValue: existing,
    newValue: {
      businessName,
      currencyCode,
      taxRatePercent,
      taxEnabled,
      defaultShotMl,
      allowMulti,
      maxLimit,
      allocPolicy,
      overdueHours,
    },
    ipAddress: req.ip ?? null,
    deviceId: req.deviceId ?? null,
  });

  const updated = db.prepare(`SELECT * FROM business_settings WHERE id = 1`).get();
  res.json({ settings: updated });
});

// Explicit Legacy Data Migration: imports historical JSON without overwriting or guessing ownership
adminRouter.post('/migration/import', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const body = req.body as {
    legacySales?: Array<{
      receiptNumber?: string;
      totalAmount?: number;
      paymentMethod?: 'CASH' | 'MPESA';
      createdAt?: string;
      items?: Array<{ name?: string; quantity?: number; price?: number; ownerId?: string }>;
    }>;
  };

  if (!body.legacySales || !Array.isArray(body.legacySales) || body.legacySales.length === 0) {
    res.status(400).json({ error: 'Provide legacySales array to migrate.' });
    return;
  }

  let imported = 0;
  withTransaction(() => {
    for (const s of body.legacySales!) {
      const receipt = s.receiptNumber?.trim() || `LEG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const clientTxId = `legacy-${receipt}`;
      const exists = db.prepare(`SELECT id FROM sales WHERE client_tx_id = ?`).get(clientTxId);
      if (exists) continue;

      const total = Math.max(0, Number(s.totalAmount ?? 0));
      let a1 = 0;
      let a2 = 0;
      let unalloc = 0;

      const items = s.items ?? [];
      if (items.length === 0) {
        unalloc = total;
      } else {
        for (const it of items) {
          const lt = Math.max(0, Number(it.price ?? 0) * Number(it.quantity ?? 1));
          if (it.ownerId === 'ADMIN_1') a1 += lt;
          else if (it.ownerId === 'ADMIN_2') a2 += lt;
          else unalloc += lt;
        }
      }

      const status = unalloc > 0 ? 'LEGACY_UNALLOCATED' : 'COMPLETED';
      const saleRes = db
        .prepare(
          `INSERT INTO sales (
            receipt_number, client_tx_id, cashier_id, subtotal, discount_amount, tax_amount,
            total_amount, admin1_total, admin2_total, unallocated_total,
            payment_method, amount_received, change_given, status, created_at
          ) VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(
          receipt,
          clientTxId,
          req.user!.id,
          total,
          total,
          a1,
          a2,
          unalloc,
          s.paymentMethod === 'MPESA' ? 'MPESA' : 'CASH',
          total,
          status,
          s.createdAt || new Date().toISOString()
        );
      const saleId = Number(saleRes.lastInsertRowid);

      if (items.length > 0) {
        for (const it of items) {
          const ownerSnap =
            it.ownerId === 'ADMIN_1' || it.ownerId === 'ADMIN_2' ? it.ownerId : 'LEGACY_UNALLOCATED';
          const qty = Math.max(1, Math.round(Number(it.quantity ?? 1)));
          const price = Math.max(0, Number(it.price ?? 0));
          db.prepare(
            `INSERT INTO sale_items (
              sale_id, product_id, product_name_snapshot, owner_id_snapshot,
              sale_mode, quantity, volume_ml_sold, unit_selling_price,
              unit_purchase_cost_snapshot, line_total, cogs_total
            ) VALUES (?, NULL, ?, ?, 'UNIT', ?, 0, ?, 0, ?, 0)`
          ).run(saleId, it.name?.trim() || 'Legacy Item', ownerSnap, qty, price, qty * price);
        }
      } else {
        db.prepare(
          `INSERT INTO sale_items (
            sale_id, product_id, product_name_snapshot, owner_id_snapshot,
            sale_mode, quantity, volume_ml_sold, unit_selling_price,
            unit_purchase_cost_snapshot, line_total, cogs_total
          ) VALUES (?, NULL, 'Legacy Unallocated Sale', 'LEGACY_UNALLOCATED', 'UNIT', 1, 0, ?, 0, ?, 0)`
        ).run(saleId, total, total);
      }

      imported += 1;
    }

    recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'LEGACY_MIGRATION_IMPORTED',
      entityType: 'sales',
      newValue: { importedCount: imported },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });
  });

  res.json({ imported });
});
