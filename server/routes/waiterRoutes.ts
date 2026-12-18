import crypto from 'node:crypto';
import { Router } from 'express';
import { db, withTransaction } from '../db.ts';
import {
  requireAdmin,
  requireApprovedCashierDevice,
  requireAuth,
  type AuthRequest,
} from '../auth.ts';
import { recordAudit } from '../audit.ts';

export const waiterRouter = Router();

function round2(n: number): number {
  return Number((Math.round(n * 100) / 100).toFixed(2));
}

function makeRef(prefix: string): string {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const hex = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `${prefix}-${day}-${hex}`;
}

function recomputeIssuanceStatus(issuanceId: number): void {
  const items = db
    .prepare(`SELECT * FROM waiter_issuance_items WHERE issuance_id = ?`)
    .all(issuanceId);

  let totalAmount = 0;
  let admin1Total = 0;
  let admin2Total = 0;
  let paidTotal = 0;
  let returnedTotal = 0;
  let adjustedTotal = 0;
  let admin1Settled = 0;
  let admin2Settled = 0;

  for (const item of items) {
    if (String(item['status']) === 'REVERSED') continue;
    const due = Number(item['total_amount_due']);
    const paid = Number(item['paid_amount']);
    const ret = Number(item['returned_amount']);
    const adj = Number(item['adjusted_amount']);
    const settled = paid + ret + adj;
    const remaining = round2(due - settled);

    const itemStatus = remaining <= 0.005 ? 'SETTLED' : settled > 0.005 ? 'PARTIAL' : 'OPEN';
    db.prepare(`UPDATE waiter_issuance_items SET status = ? WHERE id = ?`).run(itemStatus, Number(item['id']));

    totalAmount += due;
    paidTotal += paid;
    returnedTotal += ret;
    adjustedTotal += adj;
    if (String(item['owner_id_snapshot']) === 'ADMIN_1') {
      admin1Total += due;
      admin1Settled += settled;
    } else {
      admin2Total += due;
      admin2Settled += settled;
    }
  }

  const iss = db.prepare(`SELECT status FROM waiter_issuances WHERE id = ?`).get(issuanceId);
  if (!iss || String(iss['status']) === 'REVERSED') return;

  const totalSettled = paidTotal + returnedTotal + adjustedTotal;
  const remainingTotal = round2(totalAmount - totalSettled);
  const nextStatus = remainingTotal <= 0.005 ? 'SETTLED' : totalSettled > 0.005 ? 'PARTIAL' : 'OPEN';

  db.prepare(
    `UPDATE waiter_issuances
     SET total_amount = ?, admin1_total = ?, admin2_total = ?,
         paid_amount = ?, returned_amount = ?, adjusted_amount = ?,
         admin1_settled = ?, admin2_settled = ?, status = ?
     WHERE id = ?`
  ).run(
    round2(totalAmount),
    round2(admin1Total),
    round2(admin2Total),
    round2(paidTotal),
    round2(returnedTotal),
    round2(adjustedTotal),
    round2(admin1Settled),
    round2(admin2Settled),
    nextStatus,
    issuanceId
  );
}

function getWaiterBalanceSummary(waiterId: number, overdueHours = 24) {
  const agg = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN total_amount ELSE 0 END), 0) AS issued_total,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN paid_amount ELSE 0 END), 0) AS collected_total,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN returned_amount ELSE 0 END), 0) AS returns_total,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN adjusted_amount ELSE 0 END), 0) AS adjustments_total,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN (admin1_total - admin1_settled) ELSE 0 END), 0) AS admin1_outstanding,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN (admin2_total - admin2_settled) ELSE 0 END), 0) AS admin2_outstanding,
        COUNT(CASE WHEN status IN ('OPEN', 'PARTIAL') THEN 1 END) AS open_issuances_count,
        MIN(CASE WHEN status IN ('OPEN', 'PARTIAL') THEN issued_at END) AS oldest_open_issued_at
       FROM waiter_issuances
       WHERE waiter_id = ?`
    )
    .get(waiterId);

  const issuedTotal = round2(Number(agg?.['issued_total'] ?? 0));
  const collectedTotal = round2(Number(agg?.['collected_total'] ?? 0));
  const returnsTotal = round2(Number(agg?.['returns_total'] ?? 0));
  const adjustmentsTotal = round2(Number(agg?.['adjustments_total'] ?? 0));
  const outstandingBalance = round2(Math.max(0, issuedTotal - collectedTotal - returnsTotal - adjustmentsTotal));
  const admin1Outstanding = round2(Math.max(0, Number(agg?.['admin1_outstanding'] ?? 0)));
  const admin2Outstanding = round2(Math.max(0, Number(agg?.['admin2_outstanding'] ?? 0)));
  const oldestOpen = agg?.['oldest_open_issued_at'] ? String(agg['oldest_open_issued_at']) : null;

  let isOverdue = false;
  if (oldestOpen && outstandingBalance > 0.005) {
    const oldestMs = Date.parse(oldestOpen.replace(' ', 'T') + (oldestOpen.includes('Z') ? '' : 'Z'));
    if (!Number.isNaN(oldestMs)) {
      isOverdue = Date.now() - oldestMs > overdueHours * 3600 * 1000;
    }
  }

  return {
    issuedTotal,
    collectedTotal,
    returnsTotal,
    adjustmentsTotal,
    outstandingBalance,
    admin1Outstanding,
    admin2Outstanding,
    openIssuancesCount: Number(agg?.['open_issuances_count'] ?? 0),
    oldestOpenIssuedAt: oldestOpen,
    isOverdue,
  };
}

function getWaiterSettings() {
  const row = db
    .prepare(
      `SELECT waiter_allow_multiple_open_issuances, waiter_max_outstanding_limit,
              waiter_allocation_policy, waiter_overdue_hours
       FROM business_settings WHERE id = 1`
    )
    .get();
  return {
    allowMultipleOpenIssuances: Number(row?.['waiter_allow_multiple_open_issuances'] ?? 1) === 1,
    maxOutstandingLimit: Number(row?.['waiter_max_outstanding_limit'] ?? 0),
    allocationPolicy:
      String(row?.['waiter_allocation_policy'] ?? 'OLDEST_FIRST') === 'PROPORTIONAL'
        ? ('PROPORTIONAL' as const)
        : ('OLDEST_FIRST' as const),
    overdueHours: Math.max(1, Number(row?.['waiter_overdue_hours'] ?? 24)),
  };
}

function restoreStockForReturnItem(params: {
  productId: number;
  ownerId: 'ADMIN_1' | 'ADMIN_2';
  saleMode: string;
  qty: number;
  reference: string;
  reason: string;
  userId: number;
}): void {
  const prod = db.prepare(`SELECT * FROM products WHERE id = ?`).get(params.productId);
  if (!prod) throw new Error('Product no longer exists.');

  if (params.saleMode === 'UNIT') {
    db.prepare(`UPDATE inventories SET unit_quantity = unit_quantity + ?, updated_at = datetime('now') WHERE product_id = ?`).run(
      params.qty,
      params.productId
    );
    db.prepare(
      `INSERT INTO stock_movements (product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
       VALUES (?, ?, 'WAITER_RETURN_RESTORE', ?, 0, ?, ?, ?)`
    ).run(params.productId, params.ownerId, params.qty, params.reason, params.reference, params.userId);
  } else if (params.saleMode === 'SEALED_BOTTLE') {
    const cap = Number(prod['bottle_size_ml']);
    for (let i = 1; i <= params.qty; i++) {
      db.prepare(
        `INSERT INTO bottles (product_id, owner_id, bottle_code, capacity_ml, remaining_ml, status)
         VALUES (?, ?, ?, ?, ?, 'SEALED')`
      ).run(params.productId, params.ownerId, `WRET-${params.reference}-${params.productId}-${i}`, cap, cap);
    }
    db.prepare(
      `UPDATE inventories SET sealed_quantity = sealed_quantity + ?, updated_at = datetime('now') WHERE product_id = ?`
    ).run(params.qty, params.productId);
    db.prepare(
      `INSERT INTO stock_movements (product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
       VALUES (?, ?, 'WAITER_RETURN_RESTORE', ?, ?, ?, ?, ?)`
    ).run(params.productId, params.ownerId, params.qty, params.qty * cap, params.reason, params.reference, params.userId);
  } else {
    throw new Error('Poured shots cannot be restored as unopened stock.');
  }
}

// List registered waiters (employee profiles, NOT auth accounts)
waiterRouter.get('/', requireAuth, (req: AuthRequest, res) => {
  const onlyActive = req.query['activeOnly'] === 'true';
  const settings = getWaiterSettings();

  const rows = db
    .prepare(
      `SELECT w.*, pr.full_name AS registered_by_name
       FROM waiters w
       LEFT JOIN profiles pr ON pr.id = w.registered_by
       WHERE (? = 0 OR w.employment_status = 'ACTIVE')
       ORDER BY CASE WHEN w.employment_status = 'ACTIVE' THEN 0 ELSE 1 END, w.full_name ASC`
    )
    .all(onlyActive ? 1 : 0);

  const waiters = rows.map((w) => ({
    ...w,
    summary: getWaiterBalanceSummary(Number(w['id']), settings.overdueHours),
  }));

  res.json({ waiters, settings });
});

// Admin-only: register a new waiter profile (zero login credentials)
waiterRouter.post('/', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const body = req.body as {
    fullName?: string;
    employeeNumber?: string;
    phone?: string;
    employmentStatus?: 'ACTIVE' | 'INACTIVE';
  };

  const fullName = body.fullName?.trim();
  const employeeNumber = body.employeeNumber?.trim();
  const phone = body.phone?.trim() || null;
  const employmentStatus = body.employmentStatus === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';

  if (!fullName || !employeeNumber) {
    res.status(400).json({ error: 'Full name and employee number are required.' });
    return;
  }

  try {
    const created = withTransaction(() => {
      const nextRow = db.prepare(`SELECT COALESCE(MAX(id), 0) + 1 AS next_id FROM waiters`).get();
      const nextNum = Number(nextRow?.['next_id'] ?? 1);
      const waiterCode = `WTR-${String(nextNum).padStart(3, '0')}`;

      const ins = db
        .prepare(
          `INSERT INTO waiters (waiter_code, full_name, employee_number, phone, employment_status, registered_by)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(waiterCode, fullName, employeeNumber, phone, employmentStatus, req.user!.id);

      const id = Number(ins.lastInsertRowid);
      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'WAITER_REGISTERED',
        entityType: 'waiters',
        recordId: id,
        newValue: { waiterCode, fullName, employeeNumber, phone, employmentStatus },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return db.prepare(`SELECT * FROM waiters WHERE id = ?`).get(id);
    });

    res.status(201).json({ waiter: created });
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'A waiter with that employee number already exists.' });
      return;
    }
    res.status(400).json({ error: 'Failed to register waiter.' });
  }
});

// Admin-only: edit, deactivate, or reactivate a waiter profile
waiterRouter.patch('/:id', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const waiterId = Number(req.params['id']);
  const existing = db.prepare(`SELECT * FROM waiters WHERE id = ?`).get(waiterId);
  if (!existing) {
    res.status(404).json({ error: 'Waiter profile not found.' });
    return;
  }

  const body = req.body as {
    fullName?: string;
    employeeNumber?: string;
    phone?: string | null;
    employmentStatus?: 'ACTIVE' | 'INACTIVE';
  };

  const fullName = body.fullName !== undefined ? body.fullName.trim() : String(existing['full_name']);
  const employeeNumber =
    body.employeeNumber !== undefined ? body.employeeNumber.trim() : String(existing['employee_number']);
  const phone = body.phone !== undefined ? (body.phone?.trim() || null) : (existing['phone'] ? String(existing['phone']) : null);
  const employmentStatus =
    body.employmentStatus === 'ACTIVE' || body.employmentStatus === 'INACTIVE'
      ? body.employmentStatus
      : (String(existing['employment_status']) as 'ACTIVE' | 'INACTIVE');

  if (!fullName || !employeeNumber) {
    res.status(400).json({ error: 'Full name and employee number cannot be empty.' });
    return;
  }

  try {
    db.prepare(
      `UPDATE waiters
       SET full_name = ?, employee_number = ?, phone = ?, employment_status = ?, updated_at = datetime('now')
       WHERE id = ?`
    ).run(fullName, employeeNumber, phone, employmentStatus, waiterId);

    recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'WAITER_UPDATED',
      entityType: 'waiters',
      recordId: waiterId,
      previousValue: {
        fullName: existing['full_name'],
        employeeNumber: existing['employee_number'],
        phone: existing['phone'],
        employmentStatus: existing['employment_status'],
      },
      newValue: { fullName, employeeNumber, phone, employmentStatus },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });

    const updated = db.prepare(`SELECT * FROM waiters WHERE id = ?`).get(waiterId);
    res.json({ waiter: updated });
  } catch {
    res.status(409).json({ error: 'Employee number already belongs to another waiter.' });
  }
});

// Cashier & Admin Accountability Dashboard
waiterRouter.get('/dashboard', requireAuth, (req: AuthRequest, res) => {
  const search = typeof req.query['search'] === 'string' ? req.query['search'].trim().toLowerCase() : '';
  const from = typeof req.query['from'] === 'string' && req.query['from'] ? req.query['from'] : '1970-01-01';
  const to = typeof req.query['to'] === 'string' && req.query['to'] ? req.query['to'] : '2999-12-31';
  const ownerFilter =
    req.query['owner'] === 'ADMIN_1' || req.query['owner'] === 'ADMIN_2' ? req.query['owner'] : 'ALL';

  const fromSql = `${from} 00:00:00`;
  const toSql = `${to} 23:59:59`;
  const settings = getWaiterSettings();

  const waiterRows = db
    .prepare(
      `SELECT w.*, pr.full_name AS registered_by_name
       FROM waiters w
       LEFT JOIN profiles pr ON pr.id = w.registered_by
       ORDER BY CASE WHEN w.employment_status = 'ACTIVE' THEN 0 ELSE 1 END, w.full_name ASC`
    )
    .all();

  const filteredWaiters = waiterRows
    .map((w) => {
      const summary = getWaiterBalanceSummary(Number(w['id']), settings.overdueHours);
      // Period-filtered totals for display if date range applied
      const periodAgg = db
        .prepare(
          `SELECT
            COALESCE(SUM(CASE WHEN i.status != 'REVERSED' AND (? = 'ALL' OR i.owner_id_snapshot = ?) AND datetime(i.issued_at) BETWEEN datetime(?) AND datetime(?) THEN i.total_amount_due ELSE 0 END), 0) AS period_issued,
            COALESCE(SUM(CASE WHEN i.status != 'REVERSED' AND (? = 'ALL' OR i.owner_id_snapshot = ?) THEN i.total_amount_due ELSE 0 END), 0) AS all_owner_issued,
            COALESCE(SUM(CASE WHEN i.status != 'REVERSED' AND (? = 'ALL' OR i.owner_id_snapshot = ?) THEN i.paid_amount ELSE 0 END), 0) AS all_owner_paid,
            COALESCE(SUM(CASE WHEN i.status != 'REVERSED' AND (? = 'ALL' OR i.owner_id_snapshot = ?) THEN i.returned_amount ELSE 0 END), 0) AS all_owner_returned,
            COALESCE(SUM(CASE WHEN i.status != 'REVERSED' AND (? = 'ALL' OR i.owner_id_snapshot = ?) THEN i.adjusted_amount ELSE 0 END), 0) AS all_owner_adjusted
           FROM waiter_issuance_items i
           WHERE i.waiter_id = ?`
        )
        .get(
          ownerFilter, ownerFilter, fromSql, toSql,
          ownerFilter, ownerFilter,
          ownerFilter, ownerFilter,
          ownerFilter, ownerFilter,
          ownerFilter, ownerFilter,
          Number(w['id'])
        );

      const ownerOutstanding = round2(
        Math.max(
          0,
          Number(periodAgg?.['all_owner_issued'] ?? 0) -
            Number(periodAgg?.['all_owner_paid'] ?? 0) -
            Number(periodAgg?.['all_owner_returned'] ?? 0) -
            Number(periodAgg?.['all_owner_adjusted'] ?? 0)
        )
      );

      return {
        ...w,
        summary,
        periodIssued: round2(Number(periodAgg?.['period_issued'] ?? 0)),
        filteredOutstanding: ownerFilter === 'ALL' ? summary.outstandingBalance : ownerOutstanding,
      };
    })
    .filter((w) => {
      if (!search) return true;
      const rec = w as Record<string, unknown>;
      return (
        String(rec['full_name'] ?? '').toLowerCase().includes(search) ||
        String(rec['waiter_code'] ?? '').toLowerCase().includes(search) ||
        String(rec['employee_number'] ?? '').toLowerCase().includes(search) ||
        String(rec['phone'] ?? '').toLowerCase().includes(search)
      );
    });

  // Aggregate metrics across the requested date range & owner filter
  const itemAgg = db
    .prepare(
      `SELECT
        owner_id_snapshot,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' AND datetime(issued_at) BETWEEN datetime(?) AND datetime(?) THEN total_amount_due ELSE 0 END), 0) AS issued_period,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN total_amount_due ELSE 0 END), 0) AS issued_all,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN paid_amount ELSE 0 END), 0) AS paid_all,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN returned_amount ELSE 0 END), 0) AS returned_all,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN adjusted_amount ELSE 0 END), 0) AS adjusted_all
       FROM waiter_issuance_items
       GROUP BY owner_id_snapshot`
    )
    .all(fromSql, toSql);

  const colAgg = db
    .prepare(
      `SELECT
        a.owner_id,
        COALESCE(SUM(a.allocated_amount), 0) AS collected_period
       FROM waiter_collection_allocations a
       JOIN waiter_collections c ON c.id = a.collection_id
       WHERE c.status = 'COMPLETED'
         AND datetime(c.collected_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY a.owner_id`
    )
    .all(fromSql, toSql);

  const retPeriodAgg = db
    .prepare(
      `SELECT
        owner_id_snapshot,
        COALESCE(SUM(CASE WHEN status = 'ACTIVE' AND verification_status = 'APPROVED' AND datetime(created_at) BETWEEN datetime(?) AND datetime(?) THEN credit_amount ELSE 0 END), 0) AS returns_period
       FROM waiter_returns
       GROUP BY owner_id_snapshot`
    )
    .all(fromSql, toSql);

  const adjPeriodAgg = db
    .prepare(
      `SELECT
        owner_id_snapshot,
        COALESCE(SUM(CASE WHEN status = 'ACTIVE' AND approval_status = 'APPROVED' AND datetime(created_at) BETWEEN datetime(?) AND datetime(?) THEN approved_adjustment_amount ELSE 0 END), 0) AS adj_period
       FROM waiter_incidents
       GROUP BY owner_id_snapshot`
    )
    .all(fromSql, toSql);

  const makeOwnerTotals = (owner: 'ADMIN_1' | 'ADMIN_2') => {
    const it = itemAgg.find((r) => String(r['owner_id_snapshot']) === owner);
    const co = colAgg.find((r) => String(r['owner_id']) === owner);
    const re = retPeriodAgg.find((r) => String(r['owner_id_snapshot']) === owner);
    const ad = adjPeriodAgg.find((r) => String(r['owner_id_snapshot']) === owner);

    const issuedAll = Number(it?.['issued_all'] ?? 0);
    const paidAll = Number(it?.['paid_all'] ?? 0);
    const returnedAll = Number(it?.['returned_all'] ?? 0);
    const adjustedAll = Number(it?.['adjusted_all'] ?? 0);

    return {
      issuedPeriod: round2(Number(it?.['issued_period'] ?? 0)),
      collectedPeriod: round2(Number(co?.['collected_period'] ?? 0)),
      returnsPeriod: round2(Number(re?.['returns_period'] ?? 0)),
      adjustmentsPeriod: round2(Number(ad?.['adj_period'] ?? 0)),
      outstandingBalance: round2(Math.max(0, issuedAll - paidAll - returnedAll - adjustedAll)),
    };
  };

  const admin1Totals = makeOwnerTotals('ADMIN_1');
  const admin2Totals = makeOwnerTotals('ADMIN_2');

  const selectedTotals =
    ownerFilter === 'ADMIN_1'
      ? admin1Totals
      : ownerFilter === 'ADMIN_2'
        ? admin2Totals
        : {
            issuedPeriod: round2(admin1Totals.issuedPeriod + admin2Totals.issuedPeriod),
            collectedPeriod: round2(admin1Totals.collectedPeriod + admin2Totals.collectedPeriod),
            returnsPeriod: round2(admin1Totals.returnsPeriod + admin2Totals.returnsPeriod),
            adjustmentsPeriod: round2(admin1Totals.adjustmentsPeriod + admin2Totals.adjustmentsPeriod),
            outstandingBalance: round2(admin1Totals.outstandingBalance + admin2Totals.outstandingBalance),
          };

  const recentIssuances = db
    .prepare(
      `SELECT wi.*, w.full_name AS waiter_name, w.waiter_code, pr.full_name AS cashier_name
       FROM waiter_issuances wi
       JOIN waiters w ON w.id = wi.waiter_id
       LEFT JOIN profiles pr ON pr.id = wi.cashier_id
       WHERE datetime(wi.issued_at) BETWEEN datetime(?) AND datetime(?)
         AND (? = '' OR lower(w.full_name) LIKE '%' || ? || '%' OR lower(w.waiter_code) LIKE '%' || ? || '%')
         AND (? = 'ALL' OR (? = 'ADMIN_1' AND wi.admin1_total > 0) OR (? = 'ADMIN_2' AND wi.admin2_total > 0))
       ORDER BY wi.id DESC
       LIMIT 30`
    )
    .all(fromSql, toSql, search, search, search, ownerFilter, ownerFilter, ownerFilter)
    .map((iss) => ({
      ...iss,
      items: db
        .prepare(
          `SELECT wii.*,
                  COALESCE((SELECT SUM(wr.quantity_returned)
                            FROM waiter_returns wr
                            WHERE wr.issuance_item_id = wii.id
                              AND wr.status = 'ACTIVE'
                              AND wr.verification_status = 'PENDING'), 0) AS pending_return_quantity
           FROM waiter_issuance_items wii
           WHERE wii.issuance_id = ? AND (? = 'ALL' OR wii.owner_id_snapshot = ?)`
        )
        .all(Number(iss['id']), ownerFilter, ownerFilter),
    }));

  const recentCollections = db
    .prepare(
      `SELECT wc.*, w.full_name AS waiter_name, w.waiter_code, pr.full_name AS cashier_name
       FROM waiter_collections wc
       JOIN waiters w ON w.id = wc.waiter_id
       LEFT JOIN profiles pr ON pr.id = wc.cashier_id
       WHERE datetime(wc.collected_at) BETWEEN datetime(?) AND datetime(?)
         AND (? = '' OR lower(w.full_name) LIKE '%' || ? || '%' OR lower(w.waiter_code) LIKE '%' || ? || '%')
         AND (? = 'ALL' OR (? = 'ADMIN_1' AND wc.admin1_allocated > 0) OR (? = 'ADMIN_2' AND wc.admin2_allocated > 0))
       ORDER BY wc.id DESC
       LIMIT 30`
    )
    .all(fromSql, toSql, search, search, search, ownerFilter, ownerFilter, ownerFilter);

  const recentReturns = db
    .prepare(
      `SELECT wr.*, w.full_name AS waiter_name, w.waiter_code, p.name AS product_name,
              rec.full_name AS recorded_by_name, ver.full_name AS verified_by_name
       FROM waiter_returns wr
       JOIN waiters w ON w.id = wr.waiter_id
       JOIN products p ON p.id = wr.product_id
       LEFT JOIN profiles rec ON rec.id = wr.recorded_by
       LEFT JOIN profiles ver ON ver.id = wr.verified_by
       WHERE datetime(wr.created_at) BETWEEN datetime(?) AND datetime(?)
         AND (? = '' OR lower(w.full_name) LIKE '%' || ? || '%' OR lower(w.waiter_code) LIKE '%' || ? || '%')
         AND (? = 'ALL' OR wr.owner_id_snapshot = ?)
       ORDER BY wr.id DESC
       LIMIT 30`
    )
    .all(fromSql, toSql, search, search, search, ownerFilter, ownerFilter);

  const recentIncidents = db
    .prepare(
      `SELECT inc.*, w.full_name AS waiter_name, w.waiter_code, p.name AS product_name,
              rec.full_name AS recorded_by_name, app.full_name AS approved_by_name
       FROM waiter_incidents inc
       JOIN waiters w ON w.id = inc.waiter_id
       JOIN products p ON p.id = inc.product_id
       LEFT JOIN profiles rec ON rec.id = inc.recorded_by
       LEFT JOIN profiles app ON app.id = inc.approved_by
       WHERE datetime(inc.created_at) BETWEEN datetime(?) AND datetime(?)
         AND (? = '' OR lower(w.full_name) LIKE '%' || ? || '%' OR lower(w.waiter_code) LIKE '%' || ? || '%')
         AND (? = 'ALL' OR inc.owner_id_snapshot = ?)
       ORDER BY inc.id DESC
       LIMIT 30`
    )
    .all(fromSql, toSql, search, search, search, ownerFilter, ownerFilter);

  const activeOutstandingAccountsCount = filteredWaiters.filter((w) => w.filteredOutstanding > 0.005).length;
  const overdueWaiters = filteredWaiters.filter((w) => w.summary.isOverdue);

  const pendingReturnsCount = Number(
    db.prepare(`SELECT COUNT(*) AS cnt FROM waiter_returns WHERE status = 'ACTIVE' AND verification_status = 'PENDING'`).get()?.['cnt'] ?? 0
  );
  const pendingIncidentsCount = Number(
    db.prepare(`SELECT COUNT(*) AS cnt FROM waiter_incidents WHERE status = 'ACTIVE' AND approval_status = 'PENDING'`).get()?.['cnt'] ?? 0
  );

  res.json({
    totals: selectedTotals,
    byAdmin: {
      ADMIN_1: admin1Totals,
      ADMIN_2: admin2Totals,
    },
    activeOutstandingAccountsCount,
    overdueCount: overdueWaiters.length,
    overdueWaiters,
    pendingReturnsCount,
    pendingIncidentsCount,
    waiters: filteredWaiters,
    recentIssuances,
    recentCollections,
    recentReturns,
    recentIncidents,
    settings,
  });
});

// Single Waiter Full Account Ledger
waiterRouter.get('/:id/account', requireAuth, (req: AuthRequest, res) => {
  const waiterId = Number(req.params['id']);
  const waiter = db
    .prepare(
      `SELECT w.*, pr.full_name AS registered_by_name
       FROM waiters w
       LEFT JOIN profiles pr ON pr.id = w.registered_by
       WHERE w.id = ?`
    )
    .get(waiterId);

  if (!waiter) {
    res.status(404).json({ error: 'Waiter profile not found.' });
    return;
  }

  const settings = getWaiterSettings();
  const summary = getWaiterBalanceSummary(waiterId, settings.overdueHours);

  const issuances = db
    .prepare(
      `SELECT wi.*, pr.full_name AS cashier_name, rev.full_name AS reversed_by_name
       FROM waiter_issuances wi
       LEFT JOIN profiles pr ON pr.id = wi.cashier_id
       LEFT JOIN profiles rev ON rev.id = wi.reversed_by
       WHERE wi.waiter_id = ?
       ORDER BY wi.id DESC`
    )
    .all(waiterId)
    .map((iss) => ({
      ...iss,
      items: db
        .prepare(
          `SELECT wii.*,
                  COALESCE((SELECT SUM(wr.quantity_returned)
                            FROM waiter_returns wr
                            WHERE wr.issuance_item_id = wii.id
                              AND wr.status = 'ACTIVE'
                              AND wr.verification_status = 'PENDING'), 0) AS pending_return_quantity
           FROM waiter_issuance_items wii
           WHERE wii.issuance_id = ?
           ORDER BY wii.id ASC`
        )
        .all(Number(iss['id'])),
    }));

  const collections = db
    .prepare(
      `SELECT wc.*, pr.full_name AS cashier_name, rev.full_name AS reversed_by_name
       FROM waiter_collections wc
       LEFT JOIN profiles pr ON pr.id = wc.cashier_id
       LEFT JOIN profiles rev ON rev.id = wc.reversed_by
       WHERE wc.waiter_id = ?
       ORDER BY wc.id DESC`
    )
    .all(waiterId)
    .map((col) => ({
      ...col,
      allocations: db
        .prepare(
          `SELECT a.*, wi.issuance_ref, it.product_name_snapshot
           FROM waiter_collection_allocations a
           JOIN waiter_issuances wi ON wi.id = a.issuance_id
           JOIN waiter_issuance_items it ON it.id = a.issuance_item_id
           WHERE a.collection_id = ?`
        )
        .all(Number(col['id'])),
    }));

  const returns = db
    .prepare(
      `SELECT wr.*, wi.issuance_ref, p.name AS product_name,
              rec.full_name AS recorded_by_name, ver.full_name AS verified_by_name
       FROM waiter_returns wr
       JOIN waiter_issuances wi ON wi.id = wr.issuance_id
       JOIN products p ON p.id = wr.product_id
       LEFT JOIN profiles rec ON rec.id = wr.recorded_by
       LEFT JOIN profiles ver ON ver.id = wr.verified_by
       WHERE wr.waiter_id = ?
       ORDER BY wr.id DESC`
    )
    .all(waiterId);

  const incidents = db
    .prepare(
      `SELECT inc.*, wi.issuance_ref, p.name AS product_name,
              rec.full_name AS recorded_by_name, app.full_name AS approved_by_name
       FROM waiter_incidents inc
       LEFT JOIN waiter_issuances wi ON wi.id = inc.issuance_id
       JOIN products p ON p.id = inc.product_id
       LEFT JOIN profiles rec ON rec.id = inc.recorded_by
       LEFT JOIN profiles app ON app.id = inc.approved_by
       WHERE inc.waiter_id = ?
       ORDER BY inc.id DESC`
    )
    .all(waiterId);

  res.json({ waiter, summary, issuances, collections, returns, incidents, settings });
});

// Issue Drinks to Waiter (deducts inventory, creates accountable issuance, NOT a revenue sale)
waiterRouter.post('/issuances', requireAuth, requireApprovedCashierDevice, (req: AuthRequest, res) => {
  const body = req.body as {
    clientTxId?: string;
    waiterId?: number;
    items?: Array<{
      productId: number;
      saleMode: 'UNIT' | 'SEALED_BOTTLE' | 'SHOT';
      pourVariantId?: number | null;
      quantity: number;
    }>;
    notes?: string;
    suspendedOrderId?: number | null;
  };

  const waiterId = Number(body.waiterId);
  if (!Number.isFinite(waiterId) || waiterId <= 0) {
    res.status(400).json({ error: 'Please select a registered waiter.' });
    return;
  }
  if (!body.items || !Array.isArray(body.items) || body.items.length === 0) {
    res.status(400).json({ error: 'Select at least one drink to issue.' });
    return;
  }

  const clientTxId = body.clientTxId?.trim() || crypto.randomUUID();
  const existing = db.prepare(`SELECT * FROM waiter_issuances WHERE client_tx_id = ?`).get(clientTxId);
  if (existing) {
    const items = db
      .prepare(`SELECT * FROM waiter_issuance_items WHERE issuance_id = ?`)
      .all(Number(existing['id']));
    res.json({ issuance: { ...existing, items }, duplicatePrevented: true });
    return;
  }

  try {
    const outcome = withTransaction(() => {
      const waiter = db.prepare(`SELECT * FROM waiters WHERE id = ?`).get(waiterId);
      if (!waiter) throw new Error('Registered waiter not found.');
      if (String(waiter['employment_status']) !== 'ACTIVE') {
        throw new Error(`${String(waiter['full_name'])} is inactive and cannot collect drinks.`);
      }

      const settings = getWaiterSettings();
      const summaryBefore = getWaiterBalanceSummary(waiterId, settings.overdueHours);

      if (!settings.allowMultipleOpenIssuances && summaryBefore.openIssuancesCount > 0) {
        throw new Error(
          `${String(waiter['full_name'])} still has an outstanding balance of ${summaryBefore.outstandingBalance.toFixed(
            2
          )}. Settle it first or enable multiple open issuances in Business Settings.`
        );
      }

      const issuanceRef = makeRef('ISS');
      const preparedLines: Array<{
        productId: number;
        productName: string;
        ownerId: 'ADMIN_1' | 'ADMIN_2';
        saleMode: 'UNIT' | 'SEALED_BOTTLE' | 'SHOT';
        quantity: number;
        volumeMlIssued: number;
        unitPrice: number;
        unitCost: number;
        totalDue: number;
        cogsTotal: number;
      }> = [];

      let grandTotal = 0;
      let admin1Total = 0;
      let admin2Total = 0;

      for (const item of body.items!) {
        const qty = Math.round(Number(item.quantity));
        if (!Number.isFinite(qty) || qty <= 0) {
          throw new Error('All drink quantities must be positive.');
        }

        const product = db
          .prepare(
            `SELECT p.*, COALESCE(i.sealed_quantity, 0) AS sealed_quantity,
                    COALESCE(i.opened_bottles_count, 0) AS opened_bottles_count,
                    COALESCE(i.remaining_volume_ml, 0) AS remaining_volume_ml,
                    COALESCE(i.unit_quantity, 0) AS unit_quantity
             FROM products p
             LEFT JOIN inventories i ON i.product_id = p.id
             WHERE p.id = ?`
          )
          .get(item.productId);

        if (!product || Number(product['is_archived']) === 1) {
          throw new Error('One of the selected products is unavailable or archived.');
        }

        const productName = String(product['name']);
        const ownerId = String(product['owner_id']) as 'ADMIN_1' | 'ADMIN_2';
        const unitType = String(product['unit_type']);
        const bottleSizeMl = Number(product['bottle_size_ml']);
        const shotSizeMl = Number(product['shot_size_ml']);
        const purchasePrice = Number(product['purchase_price']);
        const sellingPrice = Number(product['selling_price']);
        const shotSellingPrice = Number(product['shot_selling_price']);

        if (item.saleMode === 'UNIT') {
          if (unitType !== 'CAN_UNIT') {
            throw new Error(`${productName} must be issued as a sealed bottle or shot.`);
          }
          const available = Number(product['unit_quantity']);
          if (available < qty) {
            throw new Error(`Insufficient stock for ${productName} (${available} available).`);
          }
          db.prepare(
            `UPDATE inventories SET unit_quantity = unit_quantity - ?, updated_at = datetime('now') WHERE product_id = ?`
          ).run(qty, item.productId);
          db.prepare(
            `INSERT INTO stock_movements (product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
             VALUES (?, ?, 'WAITER_ISSUE', ?, 0, ?, ?, ?)`
          ).run(
            item.productId,
            ownerId,
            -qty,
            `Issued to waiter ${String(waiter['full_name'])}`,
            issuanceRef,
            req.user!.id
          );

          const totalDue = round2(sellingPrice * qty);
          const cogsTotal = round2(purchasePrice * qty);
          grandTotal += totalDue;
          if (ownerId === 'ADMIN_1') admin1Total += totalDue;
          else admin2Total += totalDue;

          preparedLines.push({
            productId: item.productId,
            productName,
            ownerId,
            saleMode: 'UNIT',
            quantity: qty,
            volumeMlIssued: 0,
            unitPrice: sellingPrice,
            unitCost: purchasePrice,
            totalDue,
            cogsTotal,
          });
        } else if (item.saleMode === 'SEALED_BOTTLE') {
          if (unitType !== 'BOTTLE' && unitType !== 'DRUM') {
            throw new Error(`${productName} is not configured for sealed bottle issuance.`);
          }
          const sealedAvailable = Number(product['sealed_quantity']);
          if (sealedAvailable < qty) {
            throw new Error(
              `Insufficient sealed bottles for ${productName} (${sealedAvailable} sealed available).`
            );
          }
          const sealedBottles = db
            .prepare(`SELECT id FROM bottles WHERE product_id = ? AND status = 'SEALED' ORDER BY id ASC LIMIT ?`)
            .all(item.productId, qty);
          if (sealedBottles.length < qty) {
            throw new Error(`Insufficient sealed bottles in ledger for ${productName}.`);
          }
          for (const b of sealedBottles) {
            const bId = Number(b['id']);
            db.prepare(
              `UPDATE bottles SET status = 'EMPTY', remaining_ml = 0, emptied_at = datetime('now') WHERE id = ?`
            ).run(bId);
            db.prepare(
              `INSERT INTO stock_movements (product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
               VALUES (?, ?, ?, 'WAITER_ISSUE', -1, ?, ?, ?, ?)`
            ).run(
              item.productId,
              ownerId,
              bId,
              -bottleSizeMl,
              `Sealed bottle issued to waiter ${String(waiter['full_name'])}`,
              issuanceRef,
              req.user!.id
            );
          }
          db.prepare(
            `UPDATE inventories SET sealed_quantity = sealed_quantity - ?, updated_at = datetime('now') WHERE product_id = ?`
          ).run(qty, item.productId);

          const totalDue = round2(sellingPrice * qty);
          const cogsTotal = round2(purchasePrice * qty);
          grandTotal += totalDue;
          if (ownerId === 'ADMIN_1') admin1Total += totalDue;
          else admin2Total += totalDue;

          preparedLines.push({
            productId: item.productId,
            productName,
            ownerId,
            saleMode: 'SEALED_BOTTLE',
            quantity: qty,
            volumeMlIssued: qty * bottleSizeMl,
            unitPrice: sellingPrice,
            unitCost: purchasePrice,
            totalDue,
            cogsTotal,
          });
        } else if (item.saleMode === 'SHOT') {
          let pourVolumeMl = shotSizeMl;
          let pourSellingPrice = shotSellingPrice;
          let pourLabel = `${shotSizeMl}ml Shot`;

          if (item.pourVariantId) {
            const variant = db
              .prepare(
                `SELECT id, label, volume_ml, selling_price
                 FROM product_pour_variants
                 WHERE id = ? AND product_id = ? AND is_active = 1`
              )
              .get(item.pourVariantId, item.productId);
            if (!variant) {
              throw new Error(`Selected pour variant for ${productName} is not active.`);
            }
            pourVolumeMl = Number(variant['volume_ml']);
            pourSellingPrice = Number(variant['selling_price']);
            pourLabel = `${String(variant['label'])} (${pourVolumeMl}ml)`;
          }

          if (Number(product['allow_shot_sales']) !== 1 || pourVolumeMl <= 0 || bottleSizeMl <= 0) {
            throw new Error(`${productName} is not configured for shot or pour issuance.`);
          }
          const mlNeeded = qty * pourVolumeMl;
          const totalAvailableMl =
            Number(product['remaining_volume_ml']) + Number(product['sealed_quantity']) * bottleSizeMl;
          if (totalAvailableMl < mlNeeded) {
            throw new Error(
              `Insufficient liquor volume for ${productName} (requested ${mlNeeded}ml, ${totalAvailableMl}ml available).`
            );
          }

          let remainingToDeduct = mlNeeded;
          let shotsLeftToAllocate = qty;
          const openedBottles = db
            .prepare(`SELECT * FROM bottles WHERE product_id = ? AND status = 'OPENED' ORDER BY id ASC`)
            .all(item.productId);

          for (const b of openedBottles) {
            if (remainingToDeduct <= 0) break;
            const bId = Number(b['id']);
            const rem = Number(b['remaining_ml']);
            if (rem <= 0) continue;
            const take = Math.min(rem, remainingToDeduct);
            const newRem = rem - take;
            const shotsHere = Math.min(shotsLeftToAllocate, Math.max(1, Math.round(take / pourVolumeMl)));
            shotsLeftToAllocate = Math.max(0, shotsLeftToAllocate - shotsHere);
            remainingToDeduct -= take;

            db.prepare(
              `UPDATE bottles
               SET remaining_ml = ?, shots_sold = shots_sold + ?,
                   status = CASE WHEN ? = 0 THEN 'EMPTY' ELSE 'OPENED' END,
                   emptied_at = CASE WHEN ? = 0 THEN datetime('now') ELSE NULL END
               WHERE id = ?`
            ).run(newRem, shotsHere, newRem, newRem, bId);

            db.prepare(
              `INSERT INTO stock_movements (product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
               VALUES (?, ?, ?, 'WAITER_ISSUE', 0, ?, ?, ?, ?)`
            ).run(
              item.productId,
              ownerId,
              bId,
              -take,
              `Pour (${pourLabel}) issued to waiter ${String(waiter['full_name'])}`,
              issuanceRef,
              req.user!.id
            );
          }

          while (remainingToDeduct > 0) {
            const nextSealed = db
              .prepare(`SELECT * FROM bottles WHERE product_id = ? AND status = 'SEALED' ORDER BY id ASC LIMIT 1`)
              .get(item.productId);
            if (!nextSealed) throw new Error(`Unexpected stock shortage opening container for ${productName}.`);
            const bId = Number(nextSealed['id']);
            const cap = Number(nextSealed['capacity_ml']);
            const take = Math.min(cap, remainingToDeduct);
            const newRem = cap - take;
            const shotsHere = Math.max(1, Math.round(take / pourVolumeMl));
            shotsLeftToAllocate = Math.max(0, shotsLeftToAllocate - shotsHere);
            remainingToDeduct -= take;

            db.prepare(
              `UPDATE bottles
               SET status = CASE WHEN ? = 0 THEN 'EMPTY' ELSE 'OPENED' END,
                   remaining_ml = ?, shots_sold = ?, opened_at = datetime('now'),
                   emptied_at = CASE WHEN ? = 0 THEN datetime('now') ELSE NULL END
               WHERE id = ?`
            ).run(newRem, newRem, shotsHere, newRem, bId);

            db.prepare(
              `INSERT INTO stock_movements (product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
               VALUES (?, ?, ?, 'OPEN_BOTTLE', -1, ?, 'Auto-opened sealed container for waiter pour issuance', ?, ?)`
            ).run(item.productId, ownerId, bId, cap, issuanceRef, req.user!.id);

            db.prepare(
              `INSERT INTO stock_movements (product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
               VALUES (?, ?, ?, 'WAITER_ISSUE', 0, ?, ?, ?, ?)`
            ).run(
              item.productId,
              ownerId,
              bId,
              -take,
              `Pour (${pourLabel}) issued to waiter ${String(waiter['full_name'])}`,
              issuanceRef,
              req.user!.id
            );
          }

          const agg = db
            .prepare(
              `SELECT
                SUM(CASE WHEN status = 'SEALED' THEN 1 ELSE 0 END) AS sealed_cnt,
                SUM(CASE WHEN status = 'OPENED' THEN 1 ELSE 0 END) AS opened_cnt,
                COALESCE(SUM(CASE WHEN status = 'OPENED' THEN remaining_ml ELSE 0 END), 0) AS rem_ml
               FROM bottles WHERE product_id = ?`
            )
            .get(item.productId);
          db.prepare(
            `UPDATE inventories
             SET sealed_quantity = ?, opened_bottles_count = ?, remaining_volume_ml = ?, updated_at = datetime('now')
             WHERE product_id = ?`
          ).run(
            Number(agg?.['sealed_cnt'] ?? 0),
            Number(agg?.['opened_cnt'] ?? 0),
            Number(agg?.['rem_ml'] ?? 0),
            item.productId
          );

          const buyingPricePerMl = Number(product['buying_price_per_ml'] ?? 0);
          const shotUnitCost =
            unitType === 'DRUM' && buyingPricePerMl > 0
              ? round2(pourVolumeMl * buyingPricePerMl)
              : round2((pourVolumeMl / bottleSizeMl) * purchasePrice);
          const totalDue = round2(pourSellingPrice * qty);
          const cogsTotal = round2(shotUnitCost * qty);
          grandTotal += totalDue;
          if (ownerId === 'ADMIN_1') admin1Total += totalDue;
          else admin2Total += totalDue;

          preparedLines.push({
            productId: item.productId,
            productName: `${productName} (${pourLabel})`,
            ownerId,
            saleMode: 'SHOT',
            quantity: qty,
            volumeMlIssued: mlNeeded,
            unitPrice: pourSellingPrice,
            unitCost: shotUnitCost,
            totalDue,
            cogsTotal,
          });
        }
      }

      grandTotal = round2(grandTotal);
      admin1Total = round2(admin1Total);
      admin2Total = round2(admin2Total);

      if (
        settings.maxOutstandingLimit > 0 &&
        summaryBefore.outstandingBalance + grandTotal > settings.maxOutstandingLimit + 0.005
      ) {
        throw new Error(
          `Issuance (${grandTotal.toFixed(2)}) would push ${String(waiter['full_name'])}'s balance above the limit of ${settings.maxOutstandingLimit.toFixed(2)}.`
        );
      }

      const issRes = db
        .prepare(
          `INSERT INTO waiter_issuances (
            issuance_ref, client_tx_id, waiter_id, cashier_id, device_id,
            total_amount, admin1_total, admin2_total, status, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)`
        )
        .run(
          issuanceRef,
          clientTxId,
          waiterId,
          req.user!.id,
          req.deviceId ?? null,
          grandTotal,
          admin1Total,
          admin2Total,
          body.notes?.trim() || null
        );
      const issuanceId = Number(issRes.lastInsertRowid);

      for (const line of preparedLines) {
        db.prepare(
          `INSERT INTO waiter_issuance_items (
            issuance_id, waiter_id, cashier_id, product_id, product_name_snapshot,
            owner_id_snapshot, sale_mode, quantity, volume_ml_issued,
            unit_selling_price_snapshot, unit_purchase_cost_snapshot,
            total_amount_due, cogs_total, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`
        ).run(
          issuanceId,
          waiterId,
          req.user!.id,
          line.productId,
          line.productName,
          line.ownerId,
          line.saleMode,
          line.quantity,
          line.volumeMlIssued,
          line.unitPrice,
          line.unitCost,
          line.totalDue,
          line.cogsTotal
        );
      }

      if (body.suspendedOrderId) {
        db.prepare(`UPDATE suspended_orders SET status = 'RESUMED', updated_at = datetime('now') WHERE id = ?`).run(
          body.suspendedOrderId
        );
      }

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'WAITER_DRINKS_ISSUED',
        entityType: 'waiter_issuances',
        recordId: issuanceId,
        newValue: {
          issuanceRef,
          waiterId,
          waiterName: waiter['full_name'],
          totalAmount: grandTotal,
          admin1Total,
          admin2Total,
          itemCount: preparedLines.length,
        },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      const issuanceRow = db.prepare(`SELECT * FROM waiter_issuances WHERE id = ?`).get(issuanceId);
      const itemRows = db
        .prepare(`SELECT * FROM waiter_issuance_items WHERE issuance_id = ? ORDER BY id ASC`)
        .all(issuanceId);

      return { issuance: { ...issuanceRow, items: itemRows } };
    });

    res.status(201).json(outcome);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to issue drinks.' });
  }
});

// Record Money Returned by Waiter (Full, Partial, Instalment; Cash / M-Pesa / Split; Multi-Admin Attribution)
waiterRouter.post('/:id/collections', requireAuth, requireApprovedCashierDevice, (req: AuthRequest, res) => {
  const waiterId = Number(req.params['id']);
  const body = req.body as {
    clientTxId?: string;
    paymentMethod?: 'CASH' | 'MPESA' | 'SPLIT';
    cashAmount?: number;
    mpesaAmount?: number;
    mpesaReference?: string;
    selectedIssuanceIds?: number[];
    selectedIssuanceItemIds?: number[];
    allocationPolicy?: 'OLDEST_FIRST' | 'PROPORTIONAL';
    notes?: string;
  };

  const clientTxId = body.clientTxId?.trim() || crypto.randomUUID();
  const existing = db.prepare(`SELECT * FROM waiter_collections WHERE client_tx_id = ?`).get(clientTxId);
  if (existing) {
    const allocations = db
      .prepare(`SELECT * FROM waiter_collection_allocations WHERE collection_id = ?`)
      .all(Number(existing['id']));
    res.json({ collection: { ...existing, allocations }, duplicatePrevented: true });
    return;
  }

  const paymentMethod = body.paymentMethod ?? 'CASH';
  const cashAmount = Math.max(0, round2(Number(body.cashAmount ?? 0)));
  const mpesaAmount = Math.max(0, round2(Number(body.mpesaAmount ?? 0)));
  let amountReceived = 0;
  let effectiveCash = 0;
  let effectiveMpesa = 0;

  if (paymentMethod === 'CASH') {
    amountReceived = cashAmount;
    effectiveCash = cashAmount;
  } else if (paymentMethod === 'MPESA') {
    amountReceived = mpesaAmount;
    effectiveMpesa = mpesaAmount;
  } else {
    amountReceived = round2(cashAmount + mpesaAmount);
    effectiveCash = cashAmount;
    effectiveMpesa = mpesaAmount;
  }

  if (amountReceived <= 0) {
    res.status(400).json({ error: 'Amount received must be greater than zero.' });
    return;
  }

  try {
    const outcome = withTransaction(() => {
      const waiter = db.prepare(`SELECT * FROM waiters WHERE id = ?`).get(waiterId);
      if (!waiter) throw new Error('Waiter profile not found.');

      const settings = getWaiterSettings();
      const policy =
        body.allocationPolicy === 'PROPORTIONAL' || body.allocationPolicy === 'OLDEST_FIRST'
          ? body.allocationPolicy
          : settings.allocationPolicy;

      const selectedIds = Array.isArray(body.selectedIssuanceIds)
        ? body.selectedIssuanceIds.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
        : [];
      const selectedItemIds = Array.isArray(body.selectedIssuanceItemIds)
        ? body.selectedIssuanceItemIds.map((n) => Number(n)).filter((n) => Number.isFinite(n) && n > 0)
        : [];

      const openIssuances = db
        .prepare(
          `SELECT * FROM waiter_issuances
           WHERE waiter_id = ? AND status IN ('OPEN', 'PARTIAL')
           ORDER BY issued_at ASC, id ASC`
        )
        .all(waiterId)
        .filter((iss) => selectedIds.length === 0 || selectedIds.includes(Number(iss['id'])));

      if (openIssuances.length === 0) {
        throw new Error('No open or partial issuances found for this waiter.');
      }

      const openItemsByIssuance = new Map<
        number,
        Array<{ id: number; issuanceId: number; ownerId: 'ADMIN_1' | 'ADMIN_2'; remaining: number; paidAmount: number }>
      >();
      let totalTargetRemaining = 0;

      for (const iss of openIssuances) {
        const issId = Number(iss['id']);
        const items = db
          .prepare(`SELECT * FROM waiter_issuance_items WHERE issuance_id = ? AND status IN ('OPEN', 'PARTIAL') ORDER BY id ASC`)
          .all(issId)
          .filter((it) => selectedItemIds.length === 0 || selectedItemIds.includes(Number(it['id'])));
        const list: Array<{
          id: number;
          issuanceId: number;
          ownerId: 'ADMIN_1' | 'ADMIN_2';
          remaining: number;
          paidAmount: number;
        }> = [];
        for (const it of items) {
          const rem = round2(
            Number(it['total_amount_due']) -
              Number(it['paid_amount']) -
              Number(it['returned_amount']) -
              Number(it['adjusted_amount'])
          );
          if (rem > 0.005) {
            list.push({
              id: Number(it['id']),
              issuanceId: issId,
              ownerId: String(it['owner_id_snapshot']) as 'ADMIN_1' | 'ADMIN_2',
              remaining: rem,
              paidAmount: Number(it['paid_amount']),
            });
            totalTargetRemaining += rem;
          }
        }
        if (list.length > 0) openItemsByIssuance.set(issId, list);
      }

      if (openItemsByIssuance.size === 0) {
        throw new Error('Selected drink or order is already settled.');
      }

      totalTargetRemaining = round2(totalTargetRemaining);
      if (amountReceived > totalTargetRemaining + 0.01) {
        throw new Error(
          `Amount received (${amountReceived.toFixed(2)}) exceeds the outstanding balance (${totalTargetRemaining.toFixed(2)}).`
        );
      }

      const allocations: Array<{
        issuanceId: number;
        issuanceItemId: number;
        ownerId: 'ADMIN_1' | 'ADMIN_2';
        amount: number;
      }> = [];

      const distributeProportionally = (
        items: Array<{ id: number; issuanceId: number; ownerId: 'ADMIN_1' | 'ADMIN_2'; remaining: number }>,
        budget: number
      ) => {
        const poolTotal = round2(items.reduce((acc, i) => acc + i.remaining, 0));
        if (poolTotal <= 0 || budget <= 0) return;

        let remainingBudget = round2(Math.min(budget, poolTotal));
        items.forEach((it, idx) => {
          if (remainingBudget <= 0) return;
          let share =
            idx === items.length - 1
              ? Math.min(it.remaining, remainingBudget)
              : round2((budget * it.remaining) / poolTotal);
          share = Math.min(it.remaining, Math.min(remainingBudget, share));
          if (share > 0) {
            allocations.push({
              issuanceId: it.issuanceId,
              issuanceItemId: it.id,
              ownerId: it.ownerId,
              amount: share,
            });
            remainingBudget = round2(remainingBudget - share);
          }
        });
      };

      if (policy === 'OLDEST_FIRST') {
        let leftToAllocate = amountReceived;
        for (const iss of openIssuances) {
          if (leftToAllocate <= 0.005) break;
          const issId = Number(iss['id']);
          const issItems = openItemsByIssuance.get(issId) ?? [];
          const issRem = round2(issItems.reduce((acc, i) => acc + i.remaining, 0));
          if (issRem <= 0) continue;
          const applyHere = round2(Math.min(leftToAllocate, issRem));
          // Proportional split across Admin 1 / Admin 2 items within this issuance so neither admin is arbitrarily favoured
          distributeProportionally(issItems, applyHere);
          leftToAllocate = round2(leftToAllocate - applyHere);
        }
      } else {
        const allItems = Array.from(openItemsByIssuance.values()).flat();
        distributeProportionally(allItems, amountReceived);
      }

      let admin1Allocated = 0;
      let admin2Allocated = 0;
      const touchedIssuances = new Set<number>();
      for (const al of allocations) {
        if (al.ownerId === 'ADMIN_1') admin1Allocated += al.amount;
        else admin2Allocated += al.amount;
        touchedIssuances.add(al.issuanceId);
      }
      admin1Allocated = round2(admin1Allocated);
      admin2Allocated = round2(admin2Allocated);

      const collectionRef = makeRef('COL');
      const colIns = db
        .prepare(
          `INSERT INTO waiter_collections (
            collection_ref, client_tx_id, waiter_id, cashier_id, device_id,
            amount_received, payment_method, cash_amount, mpesa_amount, mpesa_reference,
            allocation_policy_used, admin1_allocated, admin2_allocated, notes, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED')`
        )
        .run(
          collectionRef,
          clientTxId,
          waiterId,
          req.user!.id,
          req.deviceId ?? null,
          amountReceived,
          paymentMethod,
          effectiveCash,
          effectiveMpesa,
          body.mpesaReference?.trim() || null,
          policy,
          admin1Allocated,
          admin2Allocated,
          body.notes?.trim() || null
        );
      const collectionId = Number(colIns.lastInsertRowid);

      for (const al of allocations) {
        db.prepare(
          `INSERT INTO waiter_collection_allocations (
            collection_id, issuance_id, issuance_item_id, owner_id, allocated_amount
          ) VALUES (?, ?, ?, ?, ?)`
        ).run(collectionId, al.issuanceId, al.issuanceItemId, al.ownerId, al.amount);

        db.prepare(`UPDATE waiter_issuance_items SET paid_amount = round(paid_amount + ?, 2) WHERE id = ?`).run(
          al.amount,
          al.issuanceItemId
        );
      }

      for (const issId of touchedIssuances) {
        recomputeIssuanceStatus(issId);
      }

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'WAITER_COLLECTION_RECORDED',
        entityType: 'waiter_collections',
        recordId: collectionId,
        newValue: {
          collectionRef,
          waiterId,
          waiterName: waiter['full_name'],
          amountReceived,
          paymentMethod,
          allocationPolicy: policy,
          admin1Allocated,
          admin2Allocated,
          issuanceIds: Array.from(touchedIssuances),
        },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      const collectionRow = db.prepare(`SELECT * FROM waiter_collections WHERE id = ?`).get(collectionId);
      const allocRows = db
        .prepare(`SELECT * FROM waiter_collection_allocations WHERE collection_id = ?`)
        .all(collectionId);
      const updatedSummary = getWaiterBalanceSummary(waiterId, settings.overdueHours);

      return { collection: { ...collectionRow, allocations: allocRows }, summary: updatedSummary };
    });

    res.status(201).json(outcome);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to record collection.' });
  }
});

// Record Returned Drinks (Unopened stock restores to owner inventory ONLY after Admin verification)
waiterRouter.post('/:id/returns', requireAuth, requireApprovedCashierDevice, (req: AuthRequest, res) => {
  const waiterId = Number(req.params['id']);
  const body = req.body as {
    issuanceId?: number;
    issuanceItemId?: number;
    quantityReturned?: number;
    condition?: 'UNOPENED' | 'OPENED' | 'DAMAGED' | 'CONSUMED';
    notes?: string;
  };

  const issuanceId = Number(body.issuanceId);
  const issuanceItemId = Number(body.issuanceItemId);
  const quantityReturned = Math.round(Number(body.quantityReturned ?? 0));
  const condition = body.condition ?? 'UNOPENED';
  const validConditions = ['UNOPENED', 'OPENED', 'DAMAGED', 'CONSUMED'];

  if (!issuanceId || !issuanceItemId || quantityReturned <= 0 || !validConditions.includes(condition)) {
    res.status(400).json({ error: 'Issuance item, positive quantity, and valid condition are required.' });
    return;
  }

  try {
    const isAdmin = req.user!.roleCode === 'ADMIN_1' || req.user!.roleCode === 'ADMIN_2';

    const outcome = withTransaction(() => {
      const item = db
        .prepare(
          `SELECT * FROM waiter_issuance_items WHERE id = ? AND issuance_id = ? AND waiter_id = ?`
        )
        .get(issuanceItemId, issuanceId, waiterId);

      if (!item || String(item['status']) === 'REVERSED') {
        throw new Error('Issuance item not found for this waiter.');
      }

      if (condition === 'UNOPENED' && String(item['sale_mode']) === 'SHOT') {
        throw new Error(
          'Poured shots or glasses cannot be returned as unopened stock. Select Opened, Damaged, or Consumed instead.'
        );
      }

      const pendingRow = db
        .prepare(
          `SELECT COALESCE(SUM(quantity_returned), 0) AS pending_qty
           FROM waiter_returns
           WHERE issuance_item_id = ? AND status = 'ACTIVE' AND verification_status = 'PENDING'`
        )
        .get(issuanceItemId);
      const pendingQty = Number(pendingRow?.['pending_qty'] ?? 0);

      const maxReturnableQty =
        Number(item['quantity']) - Number(item['returned_quantity']) - Number(item['adjusted_quantity']) - pendingQty;
      if (quantityReturned > maxReturnableQty) {
        throw new Error(
          `Cannot return ${quantityReturned}; only ${Math.max(0, maxReturnableQty)} returnable unit(s) remain${
            pendingQty > 0 ? ` (${pendingQty} pending approval)` : ''
          }.`
        );
      }

      const itemRemainingBalance = round2(
        Number(item['total_amount_due']) -
          Number(item['paid_amount']) -
          Number(item['returned_amount']) -
          Number(item['adjusted_amount'])
      );
      const rawReturnVal = round2(quantityReturned * Number(item['unit_selling_price_snapshot']));
      const creditAmount = round2(Math.min(itemRemainingBalance, rawReturnVal));

      const returnRef = makeRef('RET');
      const ownerId = String(item['owner_id_snapshot']) as 'ADMIN_1' | 'ADMIN_2';
      const productId = Number(item['product_id']);
      const saleMode = String(item['sale_mode']);

      // Unopened stock recorded directly by an Admin is immediately verified & restored;
      // Cashier-recorded returns wait for Admin verification before stock re-enters inventory.
      // Opened, damaged, or consumed drinks NEVER restore to saleable stock.
      const immediateAdminVerify = isAdmin && condition === 'UNOPENED';
      const verificationStatus = immediateAdminVerify ? 'APPROVED' : 'PENDING';
      let stockRestored = 0;

      if (immediateAdminVerify) {
        restoreStockForReturnItem({
          productId,
          ownerId,
          saleMode,
          qty: quantityReturned,
          reference: returnRef,
          reason: `Verified unopened waiter return (${returnRef})`,
          userId: req.user!.id,
        });
        stockRestored = 1;

        db.prepare(
          `UPDATE waiter_issuance_items
           SET returned_quantity = returned_quantity + ?, returned_amount = round(returned_amount + ?, 2)
           WHERE id = ?`
        ).run(quantityReturned, creditAmount, issuanceItemId);
        recomputeIssuanceStatus(issuanceId);
      }

      const ins = db
        .prepare(
          `INSERT INTO waiter_returns (
            return_ref, waiter_id, issuance_id, issuance_item_id, product_id, owner_id_snapshot,
            quantity_returned, credit_amount, condition, stock_restored, verification_status,
            recorded_by, verified_by, verified_at, notes, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`
        )
        .run(
          returnRef,
          waiterId,
          issuanceId,
          issuanceItemId,
          productId,
          ownerId,
          quantityReturned,
          creditAmount,
          condition,
          stockRestored,
          verificationStatus,
          req.user!.id,
          immediateAdminVerify ? req.user!.id : null,
          immediateAdminVerify ? new Date().toISOString() : null,
          body.notes?.trim() || null
        );
      const returnId = Number(ins.lastInsertRowid);

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: immediateAdminVerify ? 'WAITER_RETURN_VERIFIED_RESTOCKED' : 'WAITER_RETURN_RECORDED',
        entityType: 'waiter_returns',
        recordId: returnId,
        newValue: {
          returnRef,
          waiterId,
          issuanceId,
          productId,
          ownerId,
          quantityReturned,
          condition,
          stockRestored,
          verificationStatus,
          creditAmount,
        },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return db.prepare(`SELECT * FROM waiter_returns WHERE id = ?`).get(returnId);
    });

    res.status(201).json({ returnRecord: outcome });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to record return.' });
  }
});

// Admin-only: Verify / Approve or Reject Returned Drinks
waiterRouter.post('/returns/:returnId/verify', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const returnId = Number(req.params['returnId']);
  const body = req.body as { approve?: boolean; grantCreditForNonUnopened?: boolean; notes?: string };
  const approve = Boolean(body.approve);

  try {
    const updated = withTransaction(() => {
      const ret = db.prepare(`SELECT * FROM waiter_returns WHERE id = ?`).get(returnId);
      if (!ret) throw new Error('Return record not found.');
      if (String(ret['status']) !== 'ACTIVE' || String(ret['verification_status']) !== 'PENDING') {
        throw new Error('Only pending active returns can be verified.');
      }

      const condition = String(ret['condition']);
      const issuanceItemId = Number(ret['issuance_item_id']);
      const issuanceId = Number(ret['issuance_id']);
      const item = db.prepare(`SELECT * FROM waiter_issuance_items WHERE id = ?`).get(issuanceItemId);
      if (!item) throw new Error('Original issuance item not found.');

      let stockRestored = 0;
      let appliedCredit = 0;

      if (approve) {
        const qtyReturned = Number(ret['quantity_returned']);
        const maxReturnable =
          Number(item['quantity']) - Number(item['returned_quantity']) - Number(item['adjusted_quantity']);
        if (qtyReturned > maxReturnable) {
          throw new Error('Return quantity exceeds remaining unreturned quantity on this issuance.');
        }

        if (condition === 'UNOPENED') {
          restoreStockForReturnItem({
            productId: Number(ret['product_id']),
            ownerId: String(ret['owner_id_snapshot']) as 'ADMIN_1' | 'ADMIN_2',
            saleMode: String(item['sale_mode']),
            qty: qtyReturned,
            reference: String(ret['return_ref']),
            reason: `Admin verified unopened return (${String(ret['return_ref'])})`,
            userId: req.user!.id,
          });
          stockRestored = 1;
          appliedCredit = Number(ret['credit_amount']);
        } else {
          // Opened, damaged, or consumed items NEVER restore to saleable stock
          stockRestored = 0;
          appliedCredit = body.grantCreditForNonUnopened ? Number(ret['credit_amount']) : 0;
        }

        if (appliedCredit > 0) {
          const itemRem = round2(
            Number(item['total_amount_due']) -
              Number(item['paid_amount']) -
              Number(item['returned_amount']) -
              Number(item['adjusted_amount'])
          );
          appliedCredit = round2(Math.min(itemRem, appliedCredit));
          db.prepare(
            `UPDATE waiter_issuance_items
             SET returned_quantity = returned_quantity + ?, returned_amount = round(returned_amount + ?, 2)
             WHERE id = ?`
          ).run(qtyReturned, appliedCredit, issuanceItemId);
          recomputeIssuanceStatus(issuanceId);
        } else if (condition !== 'UNOPENED') {
          db.prepare(
            `UPDATE waiter_issuance_items SET returned_quantity = returned_quantity + ? WHERE id = ?`
          ).run(qtyReturned, issuanceItemId);
        }
      }

      db.prepare(
        `UPDATE waiter_returns
         SET verification_status = ?, stock_restored = ?, credit_amount = ?,
             verified_by = ?, verified_at = datetime('now'),
             notes = COALESCE(?, notes)
         WHERE id = ?`
      ).run(
        approve ? 'APPROVED' : 'REJECTED',
        stockRestored,
        approve ? appliedCredit : 0,
        req.user!.id,
        body.notes?.trim() || null,
        returnId
      );

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: approve ? 'WAITER_RETURN_APPROVED' : 'WAITER_RETURN_REJECTED',
        entityType: 'waiter_returns',
        recordId: returnId,
        newValue: { approve, condition, stockRestored, appliedCredit, notes: body.notes?.trim() || null },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return db.prepare(`SELECT * FROM waiter_returns WHERE id = ?`).get(returnId);
    });

    res.json({ returnRecord: updated });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to verify return.' });
  }
});

// Admin-only: Reverse an Active Drink Return (restores original accountability & reverses stock restoration if needed)
waiterRouter.post('/returns/:returnId/reverse', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const returnId = Number(req.params['returnId']);
  const reason = (req.body as { reason?: string }).reason?.trim();
  if (!reason) {
    res.status(400).json({ error: 'Reversal reason is required.' });
    return;
  }

  try {
    const updated = withTransaction(() => {
      const ret = db.prepare(`SELECT * FROM waiter_returns WHERE id = ?`).get(returnId);
      if (!ret) throw new Error('Return record not found.');
      if (String(ret['status']) === 'REVERSED') throw new Error('Return record is already reversed.');

      const issuanceId = Number(ret['issuance_id']);
      const issuanceItemId = Number(ret['issuance_item_id']);
      const productId = Number(ret['product_id']);
      const ownerId = String(ret['owner_id_snapshot']) as 'ADMIN_1' | 'ADMIN_2';
      const qtyReturned = Number(ret['quantity_returned']);
      const creditAmount = Number(ret['credit_amount']);
      const returnRef = String(ret['return_ref']);

      const item = db.prepare(`SELECT * FROM waiter_issuance_items WHERE id = ?`).get(issuanceItemId);
      if (!item) throw new Error('Original issuance item not found.');

      if (Number(ret['stock_restored']) === 1) {
        const prod = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
        const inv = db.prepare(`SELECT * FROM inventories WHERE product_id = ?`).get(productId);
        const saleMode = String(item['sale_mode']);
        if (!prod || !inv) throw new Error('Product inventory record not found.');

        if (saleMode === 'UNIT') {
          if (Number(inv['unit_quantity']) < qtyReturned) {
            throw new Error(
              `Cannot reverse return stock restoration: only ${inv['unit_quantity']} unit(s) remain in inventory.`
            );
          }
          db.prepare(
            `UPDATE inventories SET unit_quantity = unit_quantity - ?, updated_at = datetime('now') WHERE product_id = ?`
          ).run(qtyReturned, productId);
          db.prepare(
            `INSERT INTO stock_movements (product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
             VALUES (?, ?, 'ADJUSTMENT', ?, 0, ?, ?, ?)`
          ).run(productId, ownerId, -qtyReturned, `Reversed waiter return ${returnRef}: ${reason}`, returnRef, req.user!.id);
        } else if (saleMode === 'SEALED_BOTTLE') {
          if (Number(inv['sealed_quantity']) < qtyReturned) {
            throw new Error(
              `Cannot reverse return stock restoration: only ${inv['sealed_quantity']} sealed bottle(s) remain in inventory.`
            );
          }
          const restoredBottles = db
            .prepare(
              `SELECT id, capacity_ml FROM bottles
               WHERE product_id = ? AND status = 'SEALED'
               ORDER BY CASE WHEN bottle_code LIKE ? THEN 0 ELSE 1 END, id DESC
               LIMIT ?`
            )
            .all(productId, `WRET-${returnRef}-%`, qtyReturned);
          if (restoredBottles.length < qtyReturned) {
            throw new Error('Insufficient sealed bottles in ledger to reverse this return.');
          }
          for (const b of restoredBottles) {
            db.prepare(
              `UPDATE bottles SET status = 'EMPTY', remaining_ml = 0, emptied_at = datetime('now') WHERE id = ?`
            ).run(Number(b['id']));
            db.prepare(
              `INSERT INTO stock_movements (product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
               VALUES (?, ?, ?, 'ADJUSTMENT', -1, ?, ?, ?, ?)`
            ).run(
              productId,
              ownerId,
              Number(b['id']),
              -Number(b['capacity_ml']),
              `Reversed waiter return ${returnRef}: ${reason}`,
              returnRef,
              req.user!.id
            );
          }
          db.prepare(
            `UPDATE inventories SET sealed_quantity = sealed_quantity - ?, updated_at = datetime('now') WHERE product_id = ?`
          ).run(qtyReturned, productId);
        }
      }

      if (String(ret['verification_status']) === 'APPROVED') {
        db.prepare(
          `UPDATE waiter_issuance_items
           SET returned_quantity = max(0, returned_quantity - ?),
               returned_amount = max(0, round(returned_amount - ?, 2))
           WHERE id = ?`
        ).run(qtyReturned, creditAmount, issuanceItemId);
        recomputeIssuanceStatus(issuanceId);
      }

      db.prepare(
        `UPDATE waiter_returns
         SET status = 'REVERSED', reversal_reason = ?, reversed_by = ?, reversed_at = datetime('now')
         WHERE id = ?`
      ).run(reason, req.user!.id, returnId);

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'WAITER_RETURN_REVERSED',
        entityType: 'waiter_returns',
        recordId: returnId,
        previousValue: {
          status: ret['status'],
          verificationStatus: ret['verification_status'],
          stockRestored: ret['stock_restored'],
          creditAmount,
        },
        newValue: { status: 'REVERSED', reason },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return db.prepare(`SELECT * FROM waiter_returns WHERE id = ?`).get(returnId);
    });

    res.json({ returnRecord: updated });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to reverse return.' });
  }
});

// Record Damaged, Lost, Spilled, Broken, or Complimentary Incident (does NOT auto-forgive balance)
waiterRouter.post('/:id/incidents', requireAuth, requireApprovedCashierDevice, (req: AuthRequest, res) => {
  const waiterId = Number(req.params['id']);
  const body = req.body as {
    issuanceId?: number | null;
    issuanceItemId?: number | null;
    productId?: number;
    quantity?: number;
    incidentType?: 'SPILLED' | 'BROKEN' | 'LOST' | 'DAMAGED' | 'COMPLIMENTARY' | 'OTHER_APPROVED_ADJUSTMENT';
    description?: string;
    requestedAdjustmentAmount?: number;
  };

  const productId = Number(body.productId);
  const quantity = Math.round(Number(body.quantity ?? 0));
  const description = body.description?.trim();
  const incidentType = body.incidentType ?? 'SPILLED';
  const validTypes = ['SPILLED', 'BROKEN', 'LOST', 'DAMAGED', 'COMPLIMENTARY', 'OTHER_APPROVED_ADJUSTMENT'];
  const requestedAdjustmentAmount = Math.max(0, round2(Number(body.requestedAdjustmentAmount ?? 0)));

  if (!productId || quantity <= 0 || !description || !validTypes.includes(incidentType)) {
    res.status(400).json({ error: 'Product, positive quantity, incident type, and description are required.' });
    return;
  }

  try {
    const incident = withTransaction(() => {
      const waiter = db.prepare(`SELECT * FROM waiters WHERE id = ?`).get(waiterId);
      if (!waiter) throw new Error('Waiter not found.');

      const prod = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
      if (!prod) throw new Error('Product not found.');

      const ownerId = String(prod['owner_id']) as 'ADMIN_1' | 'ADMIN_2';
      let issuanceId = body.issuanceId ? Number(body.issuanceId) : null;
      let issuanceItemId = body.issuanceItemId ? Number(body.issuanceItemId) : null;

      if (issuanceItemId) {
        const item = db
          .prepare(`SELECT * FROM waiter_issuance_items WHERE id = ? AND waiter_id = ?`)
          .get(issuanceItemId, waiterId);
        if (!item) throw new Error('Linked issuance item not found.');
        issuanceId = Number(item['issuance_id']);
      }

      const incidentRef = makeRef('INC');
      // NEVER auto-forgive outstanding balance: starts as PENDING with approved_adjustment_amount = 0
      const ins = db
        .prepare(
          `INSERT INTO waiter_incidents (
            incident_ref, waiter_id, issuance_id, issuance_item_id, product_id, owner_id_snapshot,
            quantity, incident_type, description, requested_adjustment_amount,
            approved_adjustment_amount, approval_status, recorded_by, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'PENDING', ?, 'ACTIVE')`
        )
        .run(
          incidentRef,
          waiterId,
          issuanceId,
          issuanceItemId,
          productId,
          ownerId,
          quantity,
          incidentType,
          description,
          requestedAdjustmentAmount,
          req.user!.id
        );

      const incidentId = Number(ins.lastInsertRowid);
      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'WAITER_INCIDENT_RECORDED',
        entityType: 'waiter_incidents',
        recordId: incidentId,
        newValue: {
          incidentRef,
          waiterId,
          productId,
          ownerId,
          quantity,
          incidentType,
          description,
          requestedAdjustmentAmount,
          approvalStatus: 'PENDING',
        },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return db.prepare(`SELECT * FROM waiter_incidents WHERE id = ?`).get(incidentId);
    });

    res.status(201).json({ incident });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to log incident.' });
  }
});

// Admin-only: Approve or Reject Financial Adjustment for Waiter Incident
waiterRouter.post('/incidents/:incidentId/review', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const incidentId = Number(req.params['incidentId']);
  const body = req.body as { approve?: boolean; approvedAmount?: number; reason?: string };
  const approve = Boolean(body.approve);
  const reason = body.reason?.trim();

  if (!reason) {
    res.status(400).json({ error: 'An approval or rejection reason is required for the audit trail.' });
    return;
  }

  try {
    const updated = withTransaction(() => {
      const inc = db.prepare(`SELECT * FROM waiter_incidents WHERE id = ?`).get(incidentId);
      if (!inc) throw new Error('Incident not found.');
      if (String(inc['status']) !== 'ACTIVE' || String(inc['approval_status']) !== 'PENDING') {
        throw new Error('Only active pending incidents can be reviewed.');
      }

      const waiterId = Number(inc['waiter_id']);
      let approvedAmt = 0;

      if (approve) {
        const desiredAmt = round2(
          Math.max(0, Number(body.approvedAmount ?? inc['requested_adjustment_amount']))
        );
        if (desiredAmt > 0) {
          if (inc['issuance_item_id']) {
            const itemId = Number(inc['issuance_item_id']);
            const item = db.prepare(`SELECT * FROM waiter_issuance_items WHERE id = ?`).get(itemId);
            if (!item || String(item['status']) === 'REVERSED') {
              throw new Error('Linked issuance item is unavailable.');
            }
            const itemRem = round2(
              Number(item['total_amount_due']) -
                Number(item['paid_amount']) -
                Number(item['returned_amount']) -
                Number(item['adjusted_amount'])
            );
            approvedAmt = round2(Math.min(itemRem, desiredAmt));
            db.prepare(
              `UPDATE waiter_issuance_items
               SET adjusted_amount = round(adjusted_amount + ?, 2),
                   adjusted_quantity = adjusted_quantity + ?
               WHERE id = ?`
            ).run(approvedAmt, Number(inc['quantity']), itemId);
            recomputeIssuanceStatus(Number(item['issuance_id']));
          } else {
            // Apply adjustment across open items matching product or owner oldest-first
            const ownerId = String(inc['owner_id_snapshot']);
            const items = db
              .prepare(
                `SELECT * FROM waiter_issuance_items
                 WHERE waiter_id = ? AND owner_id_snapshot = ? AND status IN ('OPEN', 'PARTIAL')
                 ORDER BY issued_at ASC, id ASC`
              )
              .all(waiterId, ownerId);

            let left = desiredAmt;
            const touched = new Set<number>();
            for (const it of items) {
              if (left <= 0.005) break;
              const rem = round2(
                Number(it['total_amount_due']) -
                  Number(it['paid_amount']) -
                  Number(it['returned_amount']) -
                  Number(it['adjusted_amount'])
              );
              const take = round2(Math.min(rem, left));
              if (take > 0) {
                db.prepare(
                  `UPDATE waiter_issuance_items SET adjusted_amount = round(adjusted_amount + ?, 2) WHERE id = ?`
                ).run(take, Number(it['id']));
                touched.add(Number(it['issuance_id']));
                approvedAmt = round2(approvedAmt + take);
                left = round2(left - take);
              }
            }
            for (const issId of touched) {
              recomputeIssuanceStatus(issId);
            }
          }
        }
      }

      db.prepare(
        `UPDATE waiter_incidents
         SET approval_status = ?, approved_adjustment_amount = ?,
             approved_by = ?, approved_at = datetime('now'), approval_reason = ?
         WHERE id = ?`
      ).run(approve ? 'APPROVED' : 'REJECTED', approvedAmt, req.user!.id, reason, incidentId);

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: approve ? 'WAITER_INCIDENT_APPROVED' : 'WAITER_INCIDENT_REJECTED',
        entityType: 'waiter_incidents',
        recordId: incidentId,
        previousValue: { approvalStatus: 'PENDING' },
        newValue: { approvalStatus: approve ? 'APPROVED' : 'REJECTED', approvedAmt, reason },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return db.prepare(`SELECT * FROM waiter_incidents WHERE id = ?`).get(incidentId);
    });

    res.json({ incident: updated });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to review incident.' });
  }
});

// Reversal Routes (Never silently delete records — use explicit audited reversals)
waiterRouter.post('/issuances/:id/reverse', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const issuanceId = Number(req.params['id']);
  const reason = (req.body as { reason?: string }).reason?.trim();
  if (!reason) {
    res.status(400).json({ error: 'Reversal reason is required.' });
    return;
  }

  try {
    const updated = withTransaction(() => {
      const iss = db.prepare(`SELECT * FROM waiter_issuances WHERE id = ?`).get(issuanceId);
      if (!iss) throw new Error('Issuance not found.');
      if (String(iss['status']) === 'REVERSED') throw new Error('Issuance is already reversed.');
      if (
        Number(iss['paid_amount']) > 0 ||
        Number(iss['returned_amount']) > 0 ||
        Number(iss['adjusted_amount']) > 0
      ) {
        throw new Error('Reverse all collections, returns, or approved adjustments on this issuance first.');
      }

      const items = db.prepare(`SELECT * FROM waiter_issuance_items WHERE issuance_id = ?`).all(issuanceId);
      for (const it of items) {
        const productId = Number(it['product_id']);
        const ownerId = String(it['owner_id_snapshot']) as 'ADMIN_1' | 'ADMIN_2';
        const mode = String(it['sale_mode']);
        const qty = Number(it['quantity']);
        const vol = Number(it['volume_ml_issued']);

        if (mode === 'UNIT') {
          db.prepare(`UPDATE inventories SET unit_quantity = unit_quantity + ?, updated_at = datetime('now') WHERE product_id = ?`).run(
            qty,
            productId
          );
          db.prepare(
            `INSERT INTO stock_movements (product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
             VALUES (?, ?, 'VOID_RESTORE', ?, 0, ?, ?, ?)`
          ).run(productId, ownerId, qty, `Reversed waiter issuance: ${reason}`, String(iss['issuance_ref']), req.user!.id);
        } else if (mode === 'SEALED_BOTTLE') {
          restoreStockForReturnItem({
            productId,
            ownerId,
            saleMode: 'SEALED_BOTTLE',
            qty,
            reference: `REV-${String(iss['issuance_ref'])}`,
            reason: `Reversed waiter issuance: ${reason}`,
            userId: req.user!.id,
          });
        } else if (mode === 'SHOT' && vol > 0) {
          const openBottle = db
            .prepare(`SELECT * FROM bottles WHERE product_id = ? AND status = 'OPENED' ORDER BY id ASC LIMIT 1`)
            .get(productId);
          if (openBottle) {
            const cap = Number(openBottle['capacity_ml']);
            const nextRem = Math.min(cap, Number(openBottle['remaining_ml']) + vol);
            db.prepare(`UPDATE bottles SET remaining_ml = ? WHERE id = ?`).run(nextRem, Number(openBottle['id']));
          }
          const agg = db
            .prepare(
              `SELECT
                SUM(CASE WHEN status = 'SEALED' THEN 1 ELSE 0 END) AS sealed_cnt,
                SUM(CASE WHEN status = 'OPENED' THEN 1 ELSE 0 END) AS opened_cnt,
                COALESCE(SUM(CASE WHEN status = 'OPENED' THEN remaining_ml ELSE 0 END), 0) AS rem_ml
               FROM bottles WHERE product_id = ?`
            )
            .get(productId);
          db.prepare(
            `UPDATE inventories SET sealed_quantity = ?, opened_bottles_count = ?, remaining_volume_ml = ?, updated_at = datetime('now') WHERE product_id = ?`
          ).run(
            Number(agg?.['sealed_cnt'] ?? 0),
            Number(agg?.['opened_cnt'] ?? 0),
            Number(agg?.['rem_ml'] ?? 0),
            productId
          );
          db.prepare(
            `INSERT INTO stock_movements (product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
             VALUES (?, ?, 'VOID_RESTORE', 0, ?, ?, ?, ?)`
          ).run(productId, ownerId, vol, `Reversed waiter issuance: ${reason}`, String(iss['issuance_ref']), req.user!.id);
        }

        db.prepare(`UPDATE waiter_issuance_items SET status = 'REVERSED' WHERE id = ?`).run(Number(it['id']));
      }

      db.prepare(
        `UPDATE waiter_issuances
         SET status = 'REVERSED', reversed_reason = ?, reversed_by = ?, reversed_at = datetime('now')
         WHERE id = ?`
      ).run(reason, req.user!.id, issuanceId);

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'WAITER_ISSUANCE_REVERSED',
        entityType: 'waiter_issuances',
        recordId: issuanceId,
        previousValue: { status: iss['status'], totalAmount: iss['total_amount'] },
        newValue: { status: 'REVERSED', reason },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return db.prepare(`SELECT * FROM waiter_issuances WHERE id = ?`).get(issuanceId);
    });

    res.json({ issuance: updated });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to reverse issuance.' });
  }
});

waiterRouter.post('/collections/:id/reverse', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const collectionId = Number(req.params['id']);
  const reason = (req.body as { reason?: string }).reason?.trim();
  if (!reason) {
    res.status(400).json({ error: 'Reversal reason is required.' });
    return;
  }

  try {
    const updated = withTransaction(() => {
      const col = db.prepare(`SELECT * FROM waiter_collections WHERE id = ?`).get(collectionId);
      if (!col) throw new Error('Collection record not found.');
      if (String(col['status']) === 'REVERSED') throw new Error('Collection is already reversed.');

      const allocs = db
        .prepare(`SELECT * FROM waiter_collection_allocations WHERE collection_id = ?`)
        .all(collectionId);
      const touched = new Set<number>();
      for (const a of allocs) {
        db.prepare(
          `UPDATE waiter_issuance_items SET paid_amount = max(0, round(paid_amount - ?, 2)) WHERE id = ?`
        ).run(Number(a['allocated_amount']), Number(a['issuance_item_id']));
        touched.add(Number(a['issuance_id']));
      }
      for (const issId of touched) {
        recomputeIssuanceStatus(issId);
      }

      db.prepare(
        `UPDATE waiter_collections
         SET status = 'REVERSED', reversal_reason = ?, reversed_by = ?, reversed_at = datetime('now')
         WHERE id = ?`
      ).run(reason, req.user!.id, collectionId);

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'WAITER_COLLECTION_REVERSED',
        entityType: 'waiter_collections',
        recordId: collectionId,
        previousValue: { status: 'COMPLETED', amountReceived: col['amount_received'] },
        newValue: { status: 'REVERSED', reason },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return db.prepare(`SELECT * FROM waiter_collections WHERE id = ?`).get(collectionId);
    });

    res.json({ collection: updated });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to reverse collection.' });
  }
});

waiterRouter.post('/incidents/:id/reverse', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const incidentId = Number(req.params['id']);
  const reason = (req.body as { reason?: string }).reason?.trim();
  if (!reason) {
    res.status(400).json({ error: 'Reversal reason is required.' });
    return;
  }

  try {
    const updated = withTransaction(() => {
      const inc = db.prepare(`SELECT * FROM waiter_incidents WHERE id = ?`).get(incidentId);
      if (!inc) throw new Error('Incident not found.');
      if (String(inc['status']) === 'REVERSED') throw new Error('Incident is already reversed.');

      if (String(inc['approval_status']) === 'APPROVED' && Number(inc['approved_adjustment_amount']) > 0 && inc['issuance_item_id']) {
        const itemId = Number(inc['issuance_item_id']);
        db.prepare(
          `UPDATE waiter_issuance_items
           SET adjusted_amount = max(0, round(adjusted_amount - ?, 2)),
               adjusted_quantity = max(0, adjusted_quantity - ?)
           WHERE id = ?`
        ).run(Number(inc['approved_adjustment_amount']), Number(inc['quantity']), itemId);
        recomputeIssuanceStatus(Number(inc['issuance_id']));
      }

      db.prepare(
        `UPDATE waiter_incidents
         SET status = 'REVERSED', reversal_reason = ?, reversed_by = ?, reversed_at = datetime('now')
         WHERE id = ?`
      ).run(reason, req.user!.id, incidentId);

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'WAITER_INCIDENT_REVERSED',
        entityType: 'waiter_incidents',
        recordId: incidentId,
        previousValue: { status: 'ACTIVE', approvedAmount: inc['approved_adjustment_amount'] },
        newValue: { status: 'REVERSED', reason },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return db.prepare(`SELECT * FROM waiter_incidents WHERE id = ?`).get(incidentId);
    });

    res.json({ incident: updated });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to reverse incident.' });
  }
});
