import crypto from 'node:crypto';
import { Router } from 'express';
import { insertAndGetId, isUniqueViolation, query, queryAll, queryOne, withTransaction } from '../db.ts';
import {
  hashDeviceToken,
  hashPassword,
  requireAdmin,
  requireAuth,
  type AuthRequest,
} from '../auth.ts';
import { recordAudit } from '../audit.ts';
import { asyncHandler } from '../http.ts';

export const adminRouter = Router();

// Device registration (public endpoint for a terminal requesting approval)
adminRouter.post(
  '/devices/register',
  asyncHandler(async (req, res) => {
    const body = req.body as { deviceName?: string; deviceType?: string };
    const deviceName = body.deviceName?.trim() || 'POS Terminal';
    const deviceType = body.deviceType?.trim() || 'Web Browser';

    const rawToken = crypto.randomBytes(32).toString('hex');
    const pairingCode = crypto.randomBytes(3).toString('hex').toUpperCase();

    const deviceId = await insertAndGetId(
      `INSERT INTO device_authorisations (device_token_hash, device_name, device_type, pairing_code, status)
       VALUES ($1, $2, $3, $4, 'PENDING')`,
      [hashDeviceToken(rawToken), deviceName, deviceType, pairingCode]
    );

    await recordAudit({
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
  })
);

// Admin can immediately authorise the browser/terminal they are currently signed into
adminRouter.post(
  '/devices/register-self',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const body = req.body as { deviceName?: string; deviceType?: string };
    const deviceName = body.deviceName?.trim() || 'Admin Authorised Terminal';
    const deviceType = body.deviceType?.trim() || 'Web Browser';

    const rawToken = crypto.randomBytes(32).toString('hex');
    const pairingCode = crypto.randomBytes(3).toString('hex').toUpperCase();

    const deviceId = await insertAndGetId(
      `INSERT INTO device_authorisations (
        device_token_hash, device_name, device_type, pairing_code, status, approved_by
      ) VALUES ($1, $2, $3, $4, 'APPROVED', $5)`,
      [hashDeviceToken(rawToken), deviceName, deviceType, pairingCode, req.user!.id]
    );

    await recordAudit({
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
  })
);

adminRouter.get(
  '/devices',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const devices = await queryAll(
      `SELECT d.id, d.device_name, d.device_type, d.pairing_code, d.status,
              d.last_seen_at, d.created_at, d.revoked_at, pr.full_name AS approved_by_name
       FROM device_authorisations d
       LEFT JOIN profiles pr ON pr.id = d.approved_by
       ORDER BY d.id DESC`
    );
    res.json({ devices });
  })
);

adminRouter.post(
  '/devices/:id/approve',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const id = Number(req.params['id']);
    const existing = await queryOne(`SELECT * FROM device_authorisations WHERE id = $1`, [id]);
    if (!existing) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }

    await query(
      `UPDATE device_authorisations SET status = 'APPROVED', approved_by = $1, revoked_at = NULL WHERE id = $2`,
      [req.user!.id, id]
    );

    await recordAudit({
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
  })
);

adminRouter.post(
  '/devices/:id/revoke',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const id = Number(req.params['id']);
    const existing = await queryOne(`SELECT * FROM device_authorisations WHERE id = $1`, [id]);
    if (!existing) {
      res.status(404).json({ error: 'Device not found.' });
      return;
    }

    await query(
      `UPDATE device_authorisations SET status = 'REVOKED', revoked_at = NOW() WHERE id = $1`,
      [id]
    );

    await recordAudit({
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
  })
);

// Employee Management (strictly strips password_hash and enforces Admin 1 <-> Admin 2 separation)
adminRouter.get(
  '/employees',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const employees = await queryAll(
      `SELECT id, username, email, full_name, role_code, owner_scope, is_active, created_at, updated_at
       FROM profiles
       ORDER BY CASE role_code WHEN 'ADMIN_1' THEN 1 WHEN 'ADMIN_2' THEN 2 ELSE 3 END, id ASC`
    );
    res.json({ employees });
  })
);

adminRouter.post(
  '/employees',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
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
      const id = await insertAndGetId(
        `INSERT INTO profiles (username, email, full_name, role_code, owner_scope, password_hash, password_version)
         VALUES ($1, $2, $3, 'CASHIER', NULL, $4, 1)`,
        [username, body.email?.trim() || null, fullName, hashPassword(password)]
      );

      await recordAudit({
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

      const created = await queryOne(
        `SELECT id, username, email, full_name, role_code, owner_scope, is_active, created_at FROM profiles WHERE id = $1`,
        [id]
      );
      res.status(201).json({ employee: created });
    } catch (err) {
      if (isUniqueViolation(err)) {
        res.status(409).json({ error: 'Username already exists.' });
        return;
      }
      throw err;
    }
  })
);

adminRouter.patch(
  '/employees/:id',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const targetId = Number(req.params['id']);
    const target = await queryOne(`SELECT * FROM profiles WHERE id = $1`, [targetId]);
    if (!target) {
      res.status(404).json({ error: 'Employee not found.' });
      return;
    }

    const targetRole = String(target['role_code']);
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
    const newPasswordHash = body.newPassword ? hashPassword(body.newPassword) : String(target['password_hash']);
    const bumpVersion = body.newPassword || isActive !== Number(target['is_active']) ? 1 : 0;

    await query(
      `UPDATE profiles
       SET is_active = $1,
           full_name = $2,
           password_hash = $3,
           password_version = password_version + $4,
           updated_at = NOW()
       WHERE id = $5`,
      [isActive, fullName, newPasswordHash, bumpVersion, targetId]
    );

    await recordAudit({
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

    const updated = await queryOne(
      `SELECT id, username, email, full_name, role_code, owner_scope, is_active, created_at FROM profiles WHERE id = $1`,
      [targetId]
    );
    res.json({ employee: updated });
  })
);

adminRouter.get(
  '/audit-logs',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const limit = Math.min(300, Math.max(20, Number(req.query['limit'] ?? 100)));
    const rows = await queryAll(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT $1`, [limit]);
    res.json({ logs: rows });
  })
);

adminRouter.get(
  '/settings',
  requireAuth,
  requireAdmin,
  asyncHandler(async (_req, res) => {
    const settings = await queryOne(`SELECT * FROM business_settings WHERE id = 1`);
    res.json({ settings });
  })
);

adminRouter.put(
  '/settings',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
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

    const existing = await queryOne(`SELECT * FROM business_settings WHERE id = 1`);
    const businessName = body.businessName?.trim() || String(existing?.['business_name'] ?? 'GALAXY INN');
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
    const maxLimit = Math.max(0, Number(body.waiterMaxOutstandingLimit ?? existing?.['waiter_max_outstanding_limit'] ?? 0));
    const allocPolicy =
      body.waiterAllocationPolicy === 'PROPORTIONAL' || body.waiterAllocationPolicy === 'OLDEST_FIRST'
        ? body.waiterAllocationPolicy
        : String(existing?.['waiter_allocation_policy'] ?? 'OLDEST_FIRST');
    const overdueHours = Math.max(
      1,
      Math.round(Number(body.waiterOverdueHours ?? existing?.['waiter_overdue_hours'] ?? 24))
    );

    await query(
      `UPDATE business_settings
       SET business_name = $1, currency_code = $2, tax_rate_percent = $3, tax_enabled = $4,
           receipt_footer = $5, default_shot_ml = $6,
           waiter_allow_multiple_open_issuances = $7, waiter_max_outstanding_limit = $8,
           waiter_allocation_policy = $9, waiter_overdue_hours = $10,
           updated_by = $11, updated_at = NOW()
       WHERE id = 1`,
      [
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
        req.user!.id,
      ]
    );

    await recordAudit({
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

    const updated = await queryOne(`SELECT * FROM business_settings WHERE id = 1`);
    res.json({ settings: updated });
  })
);

// Explicit Legacy Data Migration: imports historical JSON without overwriting or guessing ownership
adminRouter.post(
  '/migration/import',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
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
    await withTransaction(async () => {
      for (const s of body.legacySales!) {
        const receipt = s.receiptNumber?.trim() || `LEG-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
        const clientTxId = `legacy-${receipt}`;
        const exists = await queryOne(`SELECT id FROM sales WHERE client_tx_id = $1`, [clientTxId]);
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
        const saleId = await insertAndGetId(
          `INSERT INTO sales (
            receipt_number, client_tx_id, cashier_id, subtotal, discount_amount, tax_amount,
            total_amount, admin1_total, admin2_total, unallocated_total,
            payment_method, amount_received, change_given, status, created_at
          ) VALUES ($1, $2, $3, $4, 0, 0, $5, $6, $7, $8, $9, $10, 0, $11, $12)`,
          [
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
            s.createdAt || new Date().toISOString(),
          ]
        );

        if (items.length > 0) {
          for (const it of items) {
            const ownerSnap =
              it.ownerId === 'ADMIN_1' || it.ownerId === 'ADMIN_2' ? it.ownerId : 'LEGACY_UNALLOCATED';
            const qty = Math.max(1, Math.round(Number(it.quantity ?? 1)));
            const price = Math.max(0, Number(it.price ?? 0));
            await query(
              `INSERT INTO sale_items (
                sale_id, product_id, product_name_snapshot, owner_id_snapshot,
                sale_mode, quantity, volume_ml_sold, unit_selling_price,
                unit_purchase_cost_snapshot, line_total, cogs_total
              ) VALUES ($1, NULL, $2, $3, 'UNIT', $4, 0, $5, 0, $6, 0)`,
              [saleId, it.name?.trim() || 'Legacy Item', ownerSnap, qty, price, qty * price]
            );
          }
        } else {
          await query(
            `INSERT INTO sale_items (
              sale_id, product_id, product_name_snapshot, owner_id_snapshot,
              sale_mode, quantity, volume_ml_sold, unit_selling_price,
              unit_purchase_cost_snapshot, line_total, cogs_total
            ) VALUES ($1, NULL, 'Legacy Unallocated Sale', 'LEGACY_UNALLOCATED', 'UNIT', 1, 0, $2, 0, $3, 0)`,
            [saleId, total, total]
          );
        }

        imported += 1;
      }

      await recordAudit({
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
  })
);
