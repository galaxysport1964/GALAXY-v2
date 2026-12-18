import { Router } from 'express';
import { insertAndGetId, query, queryAll, queryOne } from '../db.ts';
import {
  requireAdmin,
  requireApprovedCashierDevice,
  requireAuth,
  type AuthRequest,
} from '../auth.ts';
import { recordAudit } from '../audit.ts';
import { asyncHandler } from '../http.ts';

export const financeRouter = Router();

function round2Val(v: number): number {
  return Number(v.toFixed(2));
}

function resolveDateRange(range: string, fromParam?: string, toParam?: string): { fromSql: string; toSql: string } {
  const now = new Date();
  const toIsoDate = (d: Date) => d.toISOString().slice(0, 10);

  if (range === 'custom' && fromParam && toParam) {
    return { fromSql: `${fromParam}T00:00:00.000Z`, toSql: `${toParam}T23:59:59.999Z` };
  }
  if (range === 'today') {
    const today = toIsoDate(now);
    return { fromSql: `${today}T00:00:00.000Z`, toSql: `${today}T23:59:59.999Z` };
  }
  if (range === 'week') {
    const start = new Date(now);
    start.setUTCDate(now.getUTCDate() - 6);
    return { fromSql: `${toIsoDate(start)}T00:00:00.000Z`, toSql: `${toIsoDate(now)}T23:59:59.999Z` };
  }
  if (range === 'month') {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    return { fromSql: `${toIsoDate(start)}T00:00:00.000Z`, toSql: `${toIsoDate(now)}T23:59:59.999Z` };
  }
  return { fromSql: '1970-01-01T00:00:00.000Z', toSql: '2999-12-31T23:59:59.999Z' };
}

async function computeOwnerMetrics(ownerId: 'ADMIN_1' | 'ADMIN_2', fromSql: string, toSql: string) {
  const salesAgg = await queryOne(
    `SELECT
      COALESCE(SUM(si.line_total), 0) AS revenue,
      COALESCE(SUM(si.cogs_total), 0) AS cogs,
      COUNT(DISTINCT s.id) AS tx_count,
      COALESCE(SUM(si.quantity), 0) AS units_sold
     FROM sale_items si
     JOIN sales s ON s.id = si.sale_id
     WHERE si.owner_id_snapshot = $1
       AND s.status = 'COMPLETED'
       AND s.created_at BETWEEN $2::timestamptz AND $3::timestamptz`,
    [ownerId, fromSql, toSql]
  );

  const expAgg = await queryOne(
    `SELECT COALESCE(SUM(amount), 0) AS total_expenses
     FROM expenses
     WHERE owner_id = $1
       AND status = 'ACTIVE'
       AND expense_date::date BETWEEN $2::date AND $3::date`,
    [ownerId, fromSql.slice(0, 10), toSql.slice(0, 10)]
  );

  const invAgg = await queryOne(
    `SELECT
      COALESCE(SUM(
        CASE
          WHEN p.unit_type = 'CAN_UNIT' THEN COALESCE(i.unit_quantity, 0) * p.purchase_price
          WHEN p.unit_type = 'DRUM' AND p.buying_price_per_ml > 0 THEN
            ((COALESCE(i.sealed_quantity, 0) * p.bottle_size_ml) + COALESCE(i.remaining_volume_ml, 0)) * p.buying_price_per_ml
          ELSE (COALESCE(i.sealed_quantity, 0) * p.purchase_price) +
               (CASE WHEN p.bottle_size_ml > 0 THEN (COALESCE(i.remaining_volume_ml, 0) * 1.0 / p.bottle_size_ml) * p.purchase_price ELSE 0 END)
        END
      ), 0) AS inventory_value,
      COALESCE(SUM(
        CASE
          WHEN p.unit_type = 'CAN_UNIT' THEN COALESCE(i.unit_quantity, 0) * p.selling_price
          ELSE COALESCE(i.sealed_quantity, 0) * p.selling_price
        END
      ), 0) AS retail_value
     FROM products p
     LEFT JOIN inventories i ON i.product_id = p.id
     WHERE p.owner_id = $1 AND p.is_archived = 0`,
    [ownerId]
  );

  const lowStock = await queryAll(
    `SELECT p.id, p.name, p.unit_type, p.low_stock_threshold,
            COALESCE(i.sealed_quantity, 0) AS sealed_quantity,
            COALESCE(i.opened_bottles_count, 0) AS opened_bottles_count,
            COALESCE(i.remaining_volume_ml, 0) AS remaining_volume_ml,
            COALESCE(i.unit_quantity, 0) AS unit_quantity
     FROM products p
     LEFT JOIN inventories i ON i.product_id = p.id
     WHERE p.owner_id = $1 AND p.is_archived = 0
       AND (
         (p.unit_type = 'CAN_UNIT' AND COALESCE(i.unit_quantity, 0) <= p.low_stock_threshold)
         OR
         (p.unit_type != 'CAN_UNIT' AND COALESCE(i.sealed_quantity, 0) <= p.low_stock_threshold)
       )
     ORDER BY COALESCE(i.sealed_quantity, 0) + COALESCE(i.unit_quantity, 0) ASC`,
    [ownerId]
  );

  const waiterColAgg = await queryOne(
    `SELECT
      COALESCE(SUM(a.allocated_amount), 0) AS waiter_collected,
      COALESCE(SUM(
        CASE WHEN wi.total_amount_due > 0
          THEN (a.allocated_amount / wi.total_amount_due) * wi.cogs_total
          ELSE 0 END
      ), 0) AS waiter_cogs,
      COUNT(DISTINCT c.id) AS waiter_col_count
     FROM waiter_collection_allocations a
     JOIN waiter_collections c ON c.id = a.collection_id
     JOIN waiter_issuance_items wi ON wi.id = a.issuance_item_id
     WHERE a.owner_id = $1
       AND c.status = 'COMPLETED'
       AND c.collected_at BETWEEN $2::timestamptz AND $3::timestamptz`,
    [ownerId, fromSql, toSql]
  );

  const waiterStatusAgg = await queryOne(
    `SELECT
      COALESCE(SUM(CASE WHEN status != 'REVERSED' AND issued_at BETWEEN $1::timestamptz AND $2::timestamptz THEN total_amount_due ELSE 0 END), 0) AS waiter_issued_period,
      COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN (total_amount_due - paid_amount - returned_amount - adjusted_amount) ELSE 0 END), 0) AS waiter_outstanding,
      COALESCE(SUM(CASE WHEN status != 'REVERSED' AND issued_at BETWEEN $3::timestamptz AND $4::timestamptz THEN returned_amount ELSE 0 END), 0) AS waiter_returns,
      COALESCE(SUM(CASE WHEN status != 'REVERSED' AND issued_at BETWEEN $5::timestamptz AND $6::timestamptz THEN adjusted_amount ELSE 0 END), 0) AS waiter_losses
     FROM waiter_issuance_items
     WHERE owner_id_snapshot = $7`,
    [fromSql, toSql, fromSql, toSql, fromSql, toSql, ownerId]
  );

  const posRevenue = Number(salesAgg?.['revenue'] ?? 0);
  const posCogs = Number(salesAgg?.['cogs'] ?? 0);
  const waiterCollectedRevenue = Number(waiterColAgg?.['waiter_collected'] ?? 0);
  const waiterCogs = Number(waiterColAgg?.['waiter_cogs'] ?? 0);
  const revenue = posRevenue + waiterCollectedRevenue;
  const cogs = posCogs + waiterCogs;
  const grossProfit = round2Val(revenue - cogs);
  const expenses = Number(expAgg?.['total_expenses'] ?? 0);
  const netEarnings = round2Val(grossProfit - expenses);

  return {
    ownerId,
    posSalesRevenue: round2Val(posRevenue),
    waiterIssuedValue: round2Val(Number(waiterStatusAgg?.['waiter_issued_period'] ?? 0)),
    waiterCollectedRevenue: round2Val(waiterCollectedRevenue),
    waiterOutstandingBalance: round2Val(Math.max(0, Number(waiterStatusAgg?.['waiter_outstanding'] ?? 0))),
    waiterApprovedReturns: round2Val(Number(waiterStatusAgg?.['waiter_returns'] ?? 0)),
    waiterApprovedLosses: round2Val(Number(waiterStatusAgg?.['waiter_losses'] ?? 0)),
    salesRevenue: round2Val(revenue),
    cogs: round2Val(cogs),
    grossProfit,
    expenses: round2Val(expenses),
    netEarnings,
    transactionCount: Number(salesAgg?.['tx_count'] ?? 0) + Number(waiterColAgg?.['waiter_col_count'] ?? 0),
    unitsSold: Number(salesAgg?.['units_sold'] ?? 0),
    inventoryValue: round2Val(Number(invAgg?.['inventory_value'] ?? 0)),
    retailValue: round2Val(Number(invAgg?.['retail_value'] ?? 0)),
    lowStockItems: lowStock,
  };
}

financeRouter.get(
  '/dashboard',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const scopeParam = typeof req.query['scope'] === 'string' ? req.query['scope'] : req.user!.ownerScope!;
    const range = typeof req.query['range'] === 'string' ? req.query['range'] : 'month';
    const fromParam = typeof req.query['from'] === 'string' ? req.query['from'] : undefined;
    const toParam = typeof req.query['to'] === 'string' ? req.query['to'] : undefined;

    const { fromSql, toSql } = resolveDateRange(range, fromParam, toParam);
    const todayRange = resolveDateRange('today');
    const weekRange = resolveDateRange('week');
    const monthRange = resolveDateRange('month');

    const admin1 = await computeOwnerMetrics('ADMIN_1', fromSql, toSql);
    const admin2 = await computeOwnerMetrics('ADMIN_2', fromSql, toSql);

    const sharedExpAgg = await queryOne(
      `SELECT COALESCE(SUM(amount), 0) AS total_expenses
       FROM expenses
       WHERE owner_id = 'SHARED'
         AND status = 'ACTIVE'
         AND expense_date::date BETWEEN $1::date AND $2::date`,
      [fromSql.slice(0, 10), toSql.slice(0, 10)]
    );
    const sharedExpenses = Number(sharedExpAgg?.['total_expenses'] ?? 0);

    const legacyAgg = await queryOne(
      `SELECT COALESCE(SUM(unallocated_total), 0) AS legacy_total, COUNT(*) AS legacy_count
       FROM sales WHERE status = 'LEGACY_UNALLOCATED' OR unallocated_total > 0`
    );

    const targetScope: 'ADMIN_1' | 'ADMIN_2' | 'COMBINED' =
      scopeParam === 'COMBINED'
        ? 'COMBINED'
        : scopeParam === 'ADMIN_2'
          ? 'ADMIN_2'
          : scopeParam === 'ADMIN_1'
            ? 'ADMIN_1'
            : req.user!.ownerScope!;
    const targetOwner: 'ADMIN_1' | 'ADMIN_2' = targetScope === 'ADMIN_2' ? 'ADMIN_2' : 'ADMIN_1';

    const buildPeriodMetric = async (pFrom: string, pTo: string) => {
      if (targetScope !== 'COMBINED') {
        return computeOwnerMetrics(targetOwner, pFrom, pTo);
      }
      const pA1 = await computeOwnerMetrics('ADMIN_1', pFrom, pTo);
      const pA2 = await computeOwnerMetrics('ADMIN_2', pFrom, pTo);
      const pSharedExpRow = await queryOne(
        `SELECT COALESCE(SUM(amount), 0) AS total_expenses
         FROM expenses
         WHERE owner_id = 'SHARED'
           AND status = 'ACTIVE'
           AND expense_date::date BETWEEN $1::date AND $2::date`,
        [pFrom.slice(0, 10), pTo.slice(0, 10)]
      );
      const pSharedExp = Number(pSharedExpRow?.['total_expenses'] ?? 0);
      const rev = round2Val(pA1.salesRevenue + pA2.salesRevenue);
      const cogsVal = round2Val(pA1.cogs + pA2.cogs);
      const gross = round2Val(rev - cogsVal);
      const expVal = round2Val(pA1.expenses + pA2.expenses + pSharedExp);
      const net = round2Val(gross - expVal);
      return {
        ...pA1,
        salesRevenue: rev,
        cogs: cogsVal,
        grossProfit: gross,
        expenses: expVal,
        netEarnings: net,
        posSalesRevenue: round2Val((pA1.posSalesRevenue ?? 0) + (pA2.posSalesRevenue ?? 0)),
        waiterIssuedValue: round2Val((pA1.waiterIssuedValue ?? 0) + (pA2.waiterIssuedValue ?? 0)),
        waiterCollectedRevenue: round2Val((pA1.waiterCollectedRevenue ?? 0) + (pA2.waiterCollectedRevenue ?? 0)),
        waiterOutstandingBalance: round2Val((pA1.waiterOutstandingBalance ?? 0) + (pA2.waiterOutstandingBalance ?? 0)),
        transactionCount: pA1.transactionCount + pA2.transactionCount,
        unitsSold: pA1.unitsSold + pA2.unitsSold,
        inventoryValue: round2Val(pA1.inventoryValue + pA2.inventoryValue),
        retailValue: round2Val(pA1.retailValue + pA2.retailValue),
        admin1GrossProfit: pA1.grossProfit,
        admin2GrossProfit: pA2.grossProfit,
        admin1NetEarnings: pA1.netEarnings,
        admin2NetEarnings: pA2.netEarnings,
        admin1SalesRevenue: pA1.salesRevenue,
        admin2SalesRevenue: pA2.salesRevenue,
      };
    };

    const todaySummary = await buildPeriodMetric(todayRange.fromSql, todayRange.toSql);
    const weekSummary = await buildPeriodMetric(weekRange.fromSql, weekRange.toSql);
    const monthSummary = await buildPeriodMetric(monthRange.fromSql, monthRange.toSql);

    const effectiveScope = scopeParam === 'COMBINED' ? 'COMBINED' : targetOwner;

    const bestSelling = await queryAll(
      `SELECT
        COALESCE(si.product_id, 0) AS product_id,
        si.product_name_snapshot AS name,
        si.owner_id_snapshot AS owner_id,
        SUM(si.quantity) AS qty_sold,
        SUM(si.line_total) AS revenue,
        SUM(si.line_total - si.cogs_total) AS profit
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.status = 'COMPLETED'
         AND ($1::text = 'COMBINED' OR si.owner_id_snapshot = $2::text)
         AND s.created_at BETWEEN $3::timestamptz AND $4::timestamptz
       GROUP BY COALESCE(si.product_id, 0), si.product_name_snapshot, si.owner_id_snapshot
       ORDER BY revenue DESC
       LIMIT 8`,
      [effectiveScope, targetOwner, fromSql, toSql]
    );

    const slowMoving = await queryAll(
      `SELECT
        p.id, p.name, p.owner_id,
        COALESCE(i.sealed_quantity, 0) + COALESCE(i.unit_quantity, 0) AS stock_left,
        COALESCE(SUM(CASE WHEN s.status = 'COMPLETED' AND s.created_at BETWEEN $1::timestamptz AND $2::timestamptz THEN si.quantity ELSE 0 END), 0) AS qty_sold
       FROM products p
       LEFT JOIN inventories i ON i.product_id = p.id
       LEFT JOIN sale_items si ON si.product_id = p.id
       LEFT JOIN sales s ON s.id = si.sale_id
       WHERE p.is_archived = 0
         AND ($3::text = 'COMBINED' OR p.owner_id = $4::text)
       GROUP BY p.id, p.name, p.owner_id, i.sealed_quantity, i.unit_quantity
       ORDER BY qty_sold ASC, stock_left DESC
       LIMIT 6`,
      [fromSql, toSql, effectiveScope, targetOwner]
    );

    const dailyTrend = await queryAll(
      `SELECT
        TO_CHAR(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
        COALESCE(SUM(CASE WHEN si.owner_id_snapshot = 'ADMIN_1' THEN si.line_total ELSE 0 END), 0) AS admin1_sales,
        COALESCE(SUM(CASE WHEN si.owner_id_snapshot = 'ADMIN_2' THEN si.line_total ELSE 0 END), 0) AS admin2_sales,
        COALESCE(SUM(si.line_total), 0) AS total_sales,
        COALESCE(SUM(si.line_total - si.cogs_total), 0) AS gross_profit
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.status = 'COMPLETED'
         AND s.created_at BETWEEN $1::timestamptz AND $2::timestamptz
       GROUP BY TO_CHAR(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')
       ORDER BY day ASC
       LIMIT 31`,
      [fromSql, toSql]
    );

    const recentTransactions = await queryAll(
      `SELECT s.id, s.receipt_number, s.total_amount, s.admin1_total, s.admin2_total,
              s.payment_method, s.status, s.created_at, pr.full_name AS cashier_name
       FROM sales s
       LEFT JOIN profiles pr ON pr.id = s.cashier_id
       WHERE ($1::text = 'COMBINED' OR ($2::text = 'ADMIN_1' AND s.admin1_total > 0) OR ($3::text = 'ADMIN_2' AND s.admin2_total > 0))
       ORDER BY s.id DESC
       LIMIT 10`,
      [effectiveScope, targetOwner, targetOwner]
    );

    const txCountRow = await queryOne(
      `SELECT COUNT(*) AS cnt FROM sales WHERE status = 'COMPLETED' AND created_at BETWEEN $1::timestamptz AND $2::timestamptz`,
      [fromSql, toSql]
    );

    const combinedRevenue = round2Val(admin1.salesRevenue + admin2.salesRevenue);
    const combinedCogs = round2Val(admin1.cogs + admin2.cogs);
    const combinedGross = round2Val(combinedRevenue - combinedCogs);
    const combinedExpenses = round2Val(admin1.expenses + admin2.expenses + sharedExpenses);
    const combinedNet = round2Val(combinedGross - combinedExpenses);

    res.json({
      range,
      from: fromSql.slice(0, 10),
      to: toSql.slice(0, 10),
      activeOwner: targetOwner,
      periods: {
        today: todaySummary,
        week: weekSummary,
        month: monthSummary,
      },
      admin1,
      admin2,
      sharedExpenses: round2Val(sharedExpenses),
      combined: {
        posSalesRevenue: round2Val(admin1.posSalesRevenue + admin2.posSalesRevenue),
        waiterIssuedValue: round2Val(admin1.waiterIssuedValue + admin2.waiterIssuedValue),
        waiterCollectedRevenue: round2Val(admin1.waiterCollectedRevenue + admin2.waiterCollectedRevenue),
        waiterOutstandingBalance: round2Val(admin1.waiterOutstandingBalance + admin2.waiterOutstandingBalance),
        waiterApprovedReturns: round2Val(admin1.waiterApprovedReturns + admin2.waiterApprovedReturns),
        waiterApprovedLosses: round2Val(admin1.waiterApprovedLosses + admin2.waiterApprovedLosses),
        salesRevenue: combinedRevenue,
        cogs: combinedCogs,
        grossProfit: combinedGross,
        expenses: combinedExpenses,
        netEarnings: combinedNet,
        inventoryValue: round2Val(admin1.inventoryValue + admin2.inventoryValue),
        retailValue: round2Val(admin1.retailValue + admin2.retailValue),
        unitsSold: admin1.unitsSold + admin2.unitsSold,
        transactionCount: Number(txCountRow?.['cnt'] ?? 0),
      },
      legacyUnallocated: {
        total: Number(legacyAgg?.['legacy_total'] ?? 0),
        count: Number(legacyAgg?.['legacy_count'] ?? 0),
      },
      bestSelling,
      slowMoving,
      dailyTrend,
      recentTransactions,
    });
  })
);

financeRouter.get(
  '/expenses',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const ownerFilter = typeof req.query['owner'] === 'string' ? req.query['owner'] : 'ALL';
    const rows = await queryAll(
      `SELECT e.*, pr.full_name AS created_by_name, rev.full_name AS reversed_by_name
       FROM expenses e
       LEFT JOIN profiles pr ON pr.id = e.created_by
       LEFT JOIN profiles rev ON rev.id = e.reversed_by
       WHERE ($1::text = 'ALL' OR e.owner_id = $2::text)
       ORDER BY e.expense_date DESC, e.id DESC
       LIMIT 200`,
      [ownerFilter, ownerFilter]
    );

    res.json({ expenses: rows });
  })
);

financeRouter.post(
  '/expenses',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const body = req.body as {
      ownerId?: 'ADMIN_1' | 'ADMIN_2' | 'SHARED';
      category?: string;
      description?: string;
      amount?: number;
      expenseDate?: string;
      isShared?: boolean;
    };

    const category = body.category?.trim();
    const description = body.description?.trim();
    const amount = Number(body.amount ?? 0);
    const expenseDate = body.expenseDate?.trim() || new Date().toISOString().slice(0, 10);

    if (!category || !description || !Number.isFinite(amount) || amount <= 0) {
      res.status(400).json({ error: 'Category, description, and a positive amount are required.' });
      return;
    }

    const ownerId =
      body.isShared || body.ownerId === 'SHARED'
        ? 'SHARED'
        : body.ownerId === 'ADMIN_2'
          ? 'ADMIN_2'
          : body.ownerId === 'ADMIN_1'
            ? 'ADMIN_1'
            : req.user!.ownerScope!;

    const id = await insertAndGetId(
      `INSERT INTO expenses (owner_id, category, description, amount, expense_date, created_by)
       VALUES ($1, $2, $3, $4, $5::date, $6)`,
      [ownerId, category, description, amount, expenseDate, req.user!.id]
    );

    await recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'EXPENSE_CREATED',
      entityType: 'expenses',
      recordId: id,
      newValue: { ownerId, category, description, amount, expenseDate },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });

    const row = await queryOne(`SELECT * FROM expenses WHERE id = $1`, [id]);
    res.status(201).json({ expense: row });
  })
);

financeRouter.post(
  '/expenses/:id/reverse',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const id = Number(req.params['id']);
    const body = req.body as { reason?: string };
    const reason = body.reason?.trim();

    if (!reason) {
      res.status(400).json({ error: 'Reversal reason is required.' });
      return;
    }

    const existing = await queryOne(`SELECT * FROM expenses WHERE id = $1`, [id]);
    if (!existing) {
      res.status(404).json({ error: 'Expense not found.' });
      return;
    }

    if (String(existing['status']) === 'REVERSED') {
      res.status(400).json({ error: 'Expense is already reversed.' });
      return;
    }

    await query(
      `UPDATE expenses
       SET status = 'REVERSED', reversal_reason = $1, reversed_by = $2, reversed_at = NOW(), updated_at = NOW()
       WHERE id = $3`,
      [reason, req.user!.id, id]
    );

    await recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'EXPENSE_REVERSED',
      entityType: 'expenses',
      recordId: id,
      previousValue: { status: 'ACTIVE', amount: existing['amount'] },
      newValue: { status: 'REVERSED', reason },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });

    const updated = await queryOne(`SELECT * FROM expenses WHERE id = $1`, [id]);
    res.json({ expense: updated });
  })
);

financeRouter.get(
  '/cashup-preview',
  requireAuth,
  asyncHandler(async (req: AuthRequest, res) => {
    const shiftDate =
      typeof req.query['date'] === 'string' && req.query['date'].trim()
        ? req.query['date'].trim()
        : new Date().toISOString().slice(0, 10);

    const cashRow = await queryOne(
      `SELECT COALESCE(SUM(p.amount), 0) AS total_cash
       FROM payments p
       JOIN sales s ON s.id = p.sale_id
       WHERE p.method = 'CASH' AND s.status = 'COMPLETED' AND (s.created_at AT TIME ZONE 'UTC')::date = $1::date`,
      [shiftDate]
    );

    const mpesaRow = await queryOne(
      `SELECT COALESCE(SUM(p.amount), 0) AS total_mpesa
       FROM payments p
       JOIN sales s ON s.id = p.sale_id
       WHERE p.method = 'MPESA' AND s.status = 'COMPLETED' AND (s.created_at AT TIME ZONE 'UTC')::date = $1::date`,
      [shiftDate]
    );

    const waiterCashRow = await queryOne(
      `SELECT COALESCE(SUM(cash_amount), 0) AS total_cash,
              COALESCE(SUM(mpesa_amount), 0) AS total_mpesa
       FROM waiter_collections
       WHERE status = 'COMPLETED' AND (collected_at AT TIME ZONE 'UTC')::date = $1::date`,
      [shiftDate]
    );

    const countRow = await queryOne(
      `SELECT COUNT(*) AS cnt FROM sales WHERE status = 'COMPLETED' AND (created_at AT TIME ZONE 'UTC')::date = $1::date`,
      [shiftDate]
    );

    const posCash = Number(cashRow?.['total_cash'] ?? 0);
    const posMpesa = Number(mpesaRow?.['total_mpesa'] ?? 0);
    const waiterCash = Number(waiterCashRow?.['total_cash'] ?? 0);
    const waiterMpesa = Number(waiterCashRow?.['total_mpesa'] ?? 0);

    res.json({
      shiftDate,
      posCashSales: posCash,
      waiterCashCollected: waiterCash,
      cashSales: round2Val(posCash + waiterCash),
      posMpesaSales: posMpesa,
      waiterMpesaCollected: waiterMpesa,
      expectedMpesa: round2Val(posMpesa + waiterMpesa),
      totalSalesCount: Number(countRow?.['cnt'] ?? 0),
    });
  })
);

financeRouter.get(
  '/cashups',
  requireAuth,
  asyncHandler(async (_req, res) => {
    const rows = await queryAll(
      `SELECT c.*, pr.full_name AS cashier_name, pr.role_code
       FROM cashups c
       JOIN profiles pr ON pr.id = c.cashier_id
       ORDER BY c.id DESC
       LIMIT 60`
    );
    res.json({ cashups: rows });
  })
);

financeRouter.post(
  '/cashups',
  requireAuth,
  requireApprovedCashierDevice,
  asyncHandler(async (req: AuthRequest, res) => {
    const body = req.body as {
      shiftDate?: string;
      openingCash?: number;
      actualCash?: number;
      actualMpesa?: number;
      notes?: string;
    };

    const shiftDate = body.shiftDate?.trim() || new Date().toISOString().slice(0, 10);
    const openingCash = Math.max(0, Number(body.openingCash ?? 0));
    const actualCash = Math.max(0, Number(body.actualCash ?? 0));
    const actualMpesa = Math.max(0, Number(body.actualMpesa ?? 0));

    const posCashRow = await queryOne(
      `SELECT COALESCE(SUM(p.amount), 0) AS total_cash
       FROM payments p JOIN sales s ON s.id = p.sale_id
       WHERE p.method = 'CASH' AND s.status = 'COMPLETED' AND (s.created_at AT TIME ZONE 'UTC')::date = $1::date`,
      [shiftDate]
    );
    const posMpesaRow = await queryOne(
      `SELECT COALESCE(SUM(p.amount), 0) AS total_mpesa
       FROM payments p JOIN sales s ON s.id = p.sale_id
       WHERE p.method = 'MPESA' AND s.status = 'COMPLETED' AND (s.created_at AT TIME ZONE 'UTC')::date = $1::date`,
      [shiftDate]
    );
    const waiterColRow = await queryOne(
      `SELECT COALESCE(SUM(cash_amount), 0) AS w_cash, COALESCE(SUM(mpesa_amount), 0) AS w_mpesa
       FROM waiter_collections WHERE status = 'COMPLETED' AND (collected_at AT TIME ZONE 'UTC')::date = $1::date`,
      [shiftDate]
    );
    const txCountRow = await queryOne(
      `SELECT COUNT(*) AS cnt FROM sales WHERE status = 'COMPLETED' AND (created_at AT TIME ZONE 'UTC')::date = $1::date`,
      [shiftDate]
    );

    const posCash = Number(posCashRow?.['total_cash'] ?? 0);
    const posMpesa = Number(posMpesaRow?.['total_mpesa'] ?? 0);
    const cashSales = posCash + Number(waiterColRow?.['w_cash'] ?? 0);
    const expectedMpesa = round2Val(posMpesa + Number(waiterColRow?.['w_mpesa'] ?? 0));
    const txCount = Number(txCountRow?.['cnt'] ?? 0);

    const expectedCash = round2Val(openingCash + cashSales);
    const cashDiff = round2Val(actualCash - expectedCash);
    const mpesaDiff = round2Val(actualMpesa - expectedMpesa);

    const id = await insertAndGetId(
      `INSERT INTO cashups (
        cashier_id, shift_date, opening_cash, expected_cash, actual_cash,
        expected_mpesa, actual_mpesa, cash_difference, mpesa_difference, total_sales_count, notes, status
      ) VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'CLOSED')`,
      [
        req.user!.id,
        shiftDate,
        openingCash,
        expectedCash,
        actualCash,
        expectedMpesa,
        actualMpesa,
        cashDiff,
        mpesaDiff,
        txCount,
        body.notes?.trim() || null,
      ]
    );

    await recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'CASHUP_SUBMITTED',
      entityType: 'cashups',
      recordId: id,
      newValue: { shiftDate, expectedCash, actualCash, cashDiff, expectedMpesa, actualMpesa, mpesaDiff },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });

    const row = await queryOne(
      `SELECT c.*, pr.full_name AS cashier_name FROM cashups c JOIN profiles pr ON pr.id = c.cashier_id WHERE c.id = $1`,
      [id]
    );
    res.status(201).json({ cashup: row });
  })
);

financeRouter.get(
  '/reports',
  requireAuth,
  requireAdmin,
  asyncHandler(async (req: AuthRequest, res) => {
    const from = typeof req.query['from'] === 'string' && req.query['from'] ? req.query['from'] : '1970-01-01';
    const to = typeof req.query['to'] === 'string' && req.query['to'] ? req.query['to'] : '2999-12-31';
    const owner = typeof req.query['owner'] === 'string' ? req.query['owner'] : 'ALL';
    const paymentMethod = typeof req.query['paymentMethod'] === 'string' ? req.query['paymentMethod'] : 'ALL';
    const cashierId = req.query['cashierId'] ? Number(req.query['cashierId']) : null;
    const categoryId = req.query['categoryId'] ? Number(req.query['categoryId']) : null;

    const fromSql = `${from}T00:00:00.000Z`;
    const toSql = `${to}T23:59:59.999Z`;

    const byProduct = await queryAll(
      `SELECT
        si.product_name_snapshot AS product_name,
        si.owner_id_snapshot AS owner_id,
        COALESCE(c.name, 'Uncategorised') AS category_name,
        SUM(si.quantity) AS units_sold,
        SUM(si.volume_ml_sold) AS volume_ml_sold,
        SUM(si.line_total) AS revenue,
        SUM(si.cogs_total) AS cogs,
        SUM(si.line_total - si.cogs_total) AS gross_profit
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       LEFT JOIN products p ON p.id = si.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE s.status = 'COMPLETED'
         AND s.created_at BETWEEN $1::timestamptz AND $2::timestamptz
         AND ($3::text = 'ALL' OR si.owner_id_snapshot = $4::text)
         AND ($5::text = 'ALL' OR s.payment_method = $6::text)
         AND ($7::int IS NULL OR s.cashier_id = $8::int)
         AND ($9::int IS NULL OR p.category_id = $10::int)
       GROUP BY si.product_name_snapshot, si.owner_id_snapshot, COALESCE(c.name, 'Uncategorised')
       ORDER BY revenue DESC`,
      [fromSql, toSql, owner, owner, paymentMethod, paymentMethod, cashierId, cashierId, categoryId, categoryId]
    );

    const byCategory = await queryAll(
      `SELECT
        COALESCE(c.name, 'Uncategorised') AS category_name,
        SUM(si.quantity) AS units_sold,
        SUM(si.line_total) AS revenue,
        SUM(si.cogs_total) AS cogs,
        SUM(si.line_total - si.cogs_total) AS gross_profit
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       LEFT JOIN products p ON p.id = si.product_id
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE s.status = 'COMPLETED'
         AND s.created_at BETWEEN $1::timestamptz AND $2::timestamptz
         AND ($3::text = 'ALL' OR si.owner_id_snapshot = $4::text)
         AND ($5::text = 'ALL' OR s.payment_method = $6::text)
       GROUP BY COALESCE(c.name, 'Uncategorised')
       ORDER BY revenue DESC`,
      [fromSql, toSql, owner, owner, paymentMethod, paymentMethod]
    );

    const byCashier = await queryAll(
      `SELECT
        pr.id AS cashier_id,
        pr.full_name AS cashier_name,
        pr.role_code,
        COUNT(CASE WHEN s.status = 'COMPLETED' THEN 1 END) AS completed_count,
        COUNT(CASE WHEN s.status IN ('VOIDED', 'REFUNDED') THEN 1 END) AS voided_count,
        COALESCE(SUM(CASE WHEN s.status = 'COMPLETED' THEN s.total_amount ELSE 0 END), 0) AS total_collected,
        COALESCE(SUM(CASE WHEN s.status = 'COMPLETED' AND s.payment_method = 'CASH' THEN s.total_amount ELSE 0 END), 0) AS cash_total,
        COALESCE(SUM(CASE WHEN s.status = 'COMPLETED' AND s.payment_method = 'MPESA' THEN s.total_amount ELSE 0 END), 0) AS mpesa_total
       FROM profiles pr
       LEFT JOIN sales s ON s.cashier_id = pr.id AND s.created_at BETWEEN $1::timestamptz AND $2::timestamptz
       GROUP BY pr.id, pr.full_name, pr.role_code
       ORDER BY total_collected DESC`,
      [fromSql, toSql]
    );

    const byPayment = await queryAll(
      `SELECT
        p.method AS payment_method,
        COUNT(*) AS payment_count,
        COALESCE(SUM(p.amount), 0) AS total_amount
       FROM payments p
       JOIN sales s ON s.id = p.sale_id
       WHERE s.status = 'COMPLETED'
         AND s.created_at BETWEEN $1::timestamptz AND $2::timestamptz
       GROUP BY p.method`,
      [fromSql, toSql]
    );

    const inventoryReport = await queryAll(
      `SELECT
        p.id, p.name, p.sku, p.owner_id, p.unit_type, p.bottle_size_ml,
        p.purchase_price, p.buying_price_per_ml, p.selling_price, p.low_stock_threshold,
        COALESCE(c.name, 'Uncategorised') AS category_name,
        COALESCE(i.sealed_quantity, 0) AS sealed_quantity,
        COALESCE(i.opened_bottles_count, 0) AS opened_bottles_count,
        COALESCE(i.remaining_volume_ml, 0) AS remaining_volume_ml,
        COALESCE(i.unit_quantity, 0) AS unit_quantity
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventories i ON i.product_id = p.id
       WHERE p.is_archived = 0
         AND ($1::text = 'ALL' OR p.owner_id = $2::text)
       ORDER BY p.owner_id ASC, p.name ASC`,
      [owner, owner]
    );

    const waiterReconciliation = await queryAll(
      `SELECT
        w.id AS waiter_id,
        w.waiter_code,
        w.full_name AS waiter_name,
        w.employee_number,
        w.employment_status,
        COALESCE(SUM(CASE WHEN wi.status != 'REVERSED' AND ($1::text = 'ALL' OR wi.owner_id_snapshot = $2::text) AND wi.issued_at BETWEEN $3::timestamptz AND $4::timestamptz THEN wi.total_amount_due ELSE 0 END), 0) AS issued_value,
        COALESCE(SUM(CASE WHEN wi.status != 'REVERSED' AND ($5::text = 'ALL' OR wi.owner_id_snapshot = $6::text) AND wi.issued_at BETWEEN $7::timestamptz AND $8::timestamptz THEN wi.paid_amount ELSE 0 END), 0) AS collected_amount,
        COALESCE(SUM(CASE WHEN wi.status != 'REVERSED' AND ($9::text = 'ALL' OR wi.owner_id_snapshot = $10::text) AND wi.issued_at BETWEEN $11::timestamptz AND $12::timestamptz THEN wi.returned_amount ELSE 0 END), 0) AS returns_value,
        COALESCE(SUM(CASE WHEN wi.status != 'REVERSED' AND ($13::text = 'ALL' OR wi.owner_id_snapshot = $14::text) AND wi.issued_at BETWEEN $15::timestamptz AND $16::timestamptz THEN wi.adjusted_amount ELSE 0 END), 0) AS adjustments_value,
        COALESCE(SUM(CASE WHEN wi.status != 'REVERSED' AND ($17::text = 'ALL' OR wi.owner_id_snapshot = $18::text) THEN (wi.total_amount_due - wi.paid_amount - wi.returned_amount - wi.adjusted_amount) ELSE 0 END), 0) AS outstanding_balance
       FROM waiters w
       LEFT JOIN waiter_issuance_items wi ON wi.waiter_id = w.id
       GROUP BY w.id, w.waiter_code, w.full_name, w.employee_number, w.employment_status
       ORDER BY outstanding_balance DESC, w.full_name ASC`,
      [
        owner, owner, fromSql, toSql,
        owner, owner, fromSql, toSql,
        owner, owner, fromSql, toSql,
        owner, owner, fromSql, toSql,
        owner, owner,
      ]
    );

    res.json({
      filters: { from, to, owner, paymentMethod, cashierId, categoryId },
      byProduct,
      byCategory,
      byCashier,
      byPayment,
      inventoryReport,
      waiterReconciliation,
    });
  })
);
