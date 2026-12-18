import { Router } from 'express';
import { db } from '../db.ts';
import {
  requireAdmin,
  requireApprovedCashierDevice,
  requireAuth,
  type AuthRequest,
} from '../auth.ts';
import { recordAudit } from '../audit.ts';

export const financeRouter = Router();

function resolveDateRange(range: string, fromParam?: string, toParam?: string): { fromSql: string; toSql: string } {
  const now = new Date();
  const toIsoDate = (d: Date) => d.toISOString().slice(0, 10);

  if (range === 'custom' && fromParam && toParam) {
    return { fromSql: `${fromParam} 00:00:00`, toSql: `${toParam} 23:59:59` };
  }
  if (range === 'today') {
    const today = toIsoDate(now);
    return { fromSql: `${today} 00:00:00`, toSql: `${today} 23:59:59` };
  }
  if (range === 'week') {
    const start = new Date(now);
    start.setDate(now.getDate() - 6);
    return { fromSql: `${toIsoDate(start)} 00:00:00`, toSql: `${toIsoDate(now)} 23:59:59` };
  }
  if (range === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return { fromSql: `${toIsoDate(start)} 00:00:00`, toSql: `${toIsoDate(now)} 23:59:59` };
  }
  return { fromSql: '1970-01-01 00:00:00', toSql: '2999-12-31 23:59:59' };
}

function computeOwnerMetrics(ownerId: 'ADMIN_1' | 'ADMIN_2', fromSql: string, toSql: string) {
  const salesAgg = db
    .prepare(
      `SELECT
        COALESCE(SUM(si.line_total), 0) AS revenue,
        COALESCE(SUM(si.cogs_total), 0) AS cogs,
        COUNT(DISTINCT s.id) AS tx_count,
        COALESCE(SUM(si.quantity), 0) AS units_sold
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE si.owner_id_snapshot = ?
         AND s.status = 'COMPLETED'
         AND datetime(s.created_at) BETWEEN datetime(?) AND datetime(?)`
    )
    .get(ownerId, fromSql, toSql);

  const expAgg = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total_expenses
       FROM expenses
       WHERE owner_id = ?
         AND status = 'ACTIVE'
         AND date(expense_date) BETWEEN date(?) AND date(?)`
    )
    .get(ownerId, fromSql.slice(0, 10), toSql.slice(0, 10));

  const invAgg = db
    .prepare(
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
       WHERE p.owner_id = ? AND p.is_archived = 0`
    )
    .get(ownerId);

  const lowStock = db
    .prepare(
      `SELECT p.id, p.name, p.unit_type, p.low_stock_threshold,
              COALESCE(i.sealed_quantity, 0) AS sealed_quantity,
              COALESCE(i.opened_bottles_count, 0) AS opened_bottles_count,
              COALESCE(i.remaining_volume_ml, 0) AS remaining_volume_ml,
              COALESCE(i.unit_quantity, 0) AS unit_quantity
       FROM products p
       LEFT JOIN inventories i ON i.product_id = p.id
       WHERE p.owner_id = ? AND p.is_archived = 0
         AND (
           (p.unit_type = 'CAN_UNIT' AND COALESCE(i.unit_quantity, 0) <= p.low_stock_threshold)
           OR
           (p.unit_type != 'CAN_UNIT' AND COALESCE(i.sealed_quantity, 0) <= p.low_stock_threshold)
         )
       ORDER BY COALESCE(i.sealed_quantity, 0) + COALESCE(i.unit_quantity, 0) ASC`
    )
    .all(ownerId);

  const waiterColAgg = db
    .prepare(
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
       WHERE a.owner_id = ?
         AND c.status = 'COMPLETED'
         AND datetime(c.collected_at) BETWEEN datetime(?) AND datetime(?)`
    )
    .get(ownerId, fromSql, toSql);

  const waiterStatusAgg = db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN status != 'REVERSED' AND datetime(issued_at) BETWEEN datetime(?) AND datetime(?) THEN total_amount_due ELSE 0 END), 0) AS waiter_issued_period,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' THEN (total_amount_due - paid_amount - returned_amount - adjusted_amount) ELSE 0 END), 0) AS waiter_outstanding,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' AND datetime(issued_at) BETWEEN datetime(?) AND datetime(?) THEN returned_amount ELSE 0 END), 0) AS waiter_returns,
        COALESCE(SUM(CASE WHEN status != 'REVERSED' AND datetime(issued_at) BETWEEN datetime(?) AND datetime(?) THEN adjusted_amount ELSE 0 END), 0) AS waiter_losses
       FROM waiter_issuance_items
       WHERE owner_id_snapshot = ?`
    )
    .get(fromSql, toSql, fromSql, toSql, fromSql, toSql, ownerId);

  const posRevenue = Number(salesAgg?.['revenue'] ?? 0);
  const posCogs = Number(salesAgg?.['cogs'] ?? 0);
  const waiterCollectedRevenue = Number(waiterColAgg?.['waiter_collected'] ?? 0);
  const waiterCogs = Number(waiterColAgg?.['waiter_cogs'] ?? 0);
  const revenue = posRevenue + waiterCollectedRevenue;
  const cogs = posCogs + waiterCogs;
  const grossProfit = Number((revenue - cogs).toFixed(2));
  const expenses = Number(expAgg?.['total_expenses'] ?? 0);
  const netEarnings = Number((grossProfit - expenses).toFixed(2));

  return {
    ownerId,
    posSalesRevenue: Number(posRevenue.toFixed(2)),
    waiterIssuedValue: Number(Number(waiterStatusAgg?.['waiter_issued_period'] ?? 0).toFixed(2)),
    waiterCollectedRevenue: Number(waiterCollectedRevenue.toFixed(2)),
    waiterOutstandingBalance: Number(Math.max(0, Number(waiterStatusAgg?.['waiter_outstanding'] ?? 0)).toFixed(2)),
    waiterApprovedReturns: Number(Number(waiterStatusAgg?.['waiter_returns'] ?? 0).toFixed(2)),
    waiterApprovedLosses: Number(Number(waiterStatusAgg?.['waiter_losses'] ?? 0).toFixed(2)),
    salesRevenue: Number(revenue.toFixed(2)),
    cogs: Number(cogs.toFixed(2)),
    grossProfit,
    expenses: Number(expenses.toFixed(2)),
    netEarnings,
    transactionCount: Number(salesAgg?.['tx_count'] ?? 0) + Number(waiterColAgg?.['waiter_col_count'] ?? 0),
    unitsSold: Number(salesAgg?.['units_sold'] ?? 0),
    inventoryValue: Number(Number(invAgg?.['inventory_value'] ?? 0).toFixed(2)),
    retailValue: Number(Number(invAgg?.['retail_value'] ?? 0).toFixed(2)),
    lowStockItems: lowStock,
  };
}

financeRouter.get('/dashboard', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const scopeParam = typeof req.query['scope'] === 'string' ? req.query['scope'] : req.user!.ownerScope!;
  const range = typeof req.query['range'] === 'string' ? req.query['range'] : 'month';
  const fromParam = typeof req.query['from'] === 'string' ? req.query['from'] : undefined;
  const toParam = typeof req.query['to'] === 'string' ? req.query['to'] : undefined;

  const { fromSql, toSql } = resolveDateRange(range, fromParam, toParam);
  const todayRange = resolveDateRange('today');
  const weekRange = resolveDateRange('week');
  const monthRange = resolveDateRange('month');

  const admin1 = computeOwnerMetrics('ADMIN_1', fromSql, toSql);
  const admin2 = computeOwnerMetrics('ADMIN_2', fromSql, toSql);

  const sharedExpAgg = db
    .prepare(
      `SELECT COALESCE(SUM(amount), 0) AS total_expenses
       FROM expenses
       WHERE owner_id = 'SHARED'
         AND status = 'ACTIVE'
         AND date(expense_date) BETWEEN date(?) AND date(?)`
    )
    .get(fromSql.slice(0, 10), toSql.slice(0, 10));
  const sharedExpenses = Number(sharedExpAgg?.['total_expenses'] ?? 0);

  const legacyAgg = db
    .prepare(
      `SELECT COALESCE(SUM(unallocated_total), 0) AS legacy_total, COUNT(*) AS legacy_count
       FROM sales WHERE status = 'LEGACY_UNALLOCATED' OR unallocated_total > 0`
    )
    .get();

  const targetScope: 'ADMIN_1' | 'ADMIN_2' | 'COMBINED' =
    scopeParam === 'COMBINED'
      ? 'COMBINED'
      : scopeParam === 'ADMIN_2'
        ? 'ADMIN_2'
        : scopeParam === 'ADMIN_1'
          ? 'ADMIN_1'
          : req.user!.ownerScope!;
  const targetOwner: 'ADMIN_1' | 'ADMIN_2' = targetScope === 'ADMIN_2' ? 'ADMIN_2' : 'ADMIN_1';

  const buildPeriodMetric = (pFrom: string, pTo: string) => {
    if (targetScope !== 'COMBINED') {
      return computeOwnerMetrics(targetOwner, pFrom, pTo);
    }
    const pA1 = computeOwnerMetrics('ADMIN_1', pFrom, pTo);
    const pA2 = computeOwnerMetrics('ADMIN_2', pFrom, pTo);
    const pSharedExpRow = db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS total_expenses
         FROM expenses
         WHERE owner_id = 'SHARED'
           AND status = 'ACTIVE'
           AND date(expense_date) BETWEEN date(?) AND date(?)`
      )
      .get(pFrom.slice(0, 10), pTo.slice(0, 10));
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

  function round2Val(v: number): number {
    return Number(v.toFixed(2));
  }

  const todaySummary = buildPeriodMetric(todayRange.fromSql, todayRange.toSql);
  const weekSummary = buildPeriodMetric(weekRange.fromSql, weekRange.toSql);
  const monthSummary = buildPeriodMetric(monthRange.fromSql, monthRange.toSql);

  const bestSelling = db
    .prepare(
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
         AND (? = 'COMBINED' OR si.owner_id_snapshot = ?)
         AND datetime(s.created_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY si.product_name_snapshot, si.owner_id_snapshot
       ORDER BY revenue DESC
       LIMIT 8`
    )
    .all(scopeParam === 'COMBINED' ? 'COMBINED' : targetOwner, targetOwner, fromSql, toSql);

  const slowMoving = db
    .prepare(
      `SELECT
        p.id, p.name, p.owner_id,
        COALESCE(i.sealed_quantity, 0) + COALESCE(i.unit_quantity, 0) AS stock_left,
        COALESCE(SUM(CASE WHEN s.status = 'COMPLETED' AND datetime(s.created_at) BETWEEN datetime(?) AND datetime(?) THEN si.quantity ELSE 0 END), 0) AS qty_sold
       FROM products p
       LEFT JOIN inventories i ON i.product_id = p.id
       LEFT JOIN sale_items si ON si.product_id = p.id
       LEFT JOIN sales s ON s.id = si.sale_id
       WHERE p.is_archived = 0
         AND (? = 'COMBINED' OR p.owner_id = ?)
       GROUP BY p.id
       ORDER BY qty_sold ASC, stock_left DESC
       LIMIT 6`
    )
    .all(fromSql, toSql, scopeParam === 'COMBINED' ? 'COMBINED' : targetOwner, targetOwner);

  const dailyTrend = db
    .prepare(
      `SELECT
        substr(s.created_at, 1, 10) AS day,
        COALESCE(SUM(CASE WHEN si.owner_id_snapshot = 'ADMIN_1' THEN si.line_total ELSE 0 END), 0) AS admin1_sales,
        COALESCE(SUM(CASE WHEN si.owner_id_snapshot = 'ADMIN_2' THEN si.line_total ELSE 0 END), 0) AS admin2_sales,
        COALESCE(SUM(si.line_total), 0) AS total_sales,
        COALESCE(SUM(si.line_total - si.cogs_total), 0) AS gross_profit
       FROM sale_items si
       JOIN sales s ON s.id = si.sale_id
       WHERE s.status = 'COMPLETED'
         AND datetime(s.created_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY substr(s.created_at, 1, 10)
       ORDER BY day ASC
       LIMIT 31`
    )
    .all(fromSql, toSql);

  const recentTransactions = db
    .prepare(
      `SELECT s.id, s.receipt_number, s.total_amount, s.admin1_total, s.admin2_total,
              s.payment_method, s.status, s.created_at, pr.full_name AS cashier_name
       FROM sales s
       LEFT JOIN profiles pr ON pr.id = s.cashier_id
       WHERE (? = 'COMBINED' OR (? = 'ADMIN_1' AND s.admin1_total > 0) OR (? = 'ADMIN_2' AND s.admin2_total > 0))
       ORDER BY s.id DESC
       LIMIT 10`
    )
    .all(
      scopeParam === 'COMBINED' ? 'COMBINED' : targetOwner,
      targetOwner,
      targetOwner
    );

  const combinedRevenue = Number((admin1.salesRevenue + admin2.salesRevenue).toFixed(2));
  const combinedCogs = Number((admin1.cogs + admin2.cogs).toFixed(2));
  const combinedGross = Number((combinedRevenue - combinedCogs).toFixed(2));
  const combinedExpenses = Number((admin1.expenses + admin2.expenses + sharedExpenses).toFixed(2));
  const combinedNet = Number((combinedGross - combinedExpenses).toFixed(2));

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
    sharedExpenses: Number(sharedExpenses.toFixed(2)),
    combined: {
      posSalesRevenue: Number((admin1.posSalesRevenue + admin2.posSalesRevenue).toFixed(2)),
      waiterIssuedValue: Number((admin1.waiterIssuedValue + admin2.waiterIssuedValue).toFixed(2)),
      waiterCollectedRevenue: Number((admin1.waiterCollectedRevenue + admin2.waiterCollectedRevenue).toFixed(2)),
      waiterOutstandingBalance: Number((admin1.waiterOutstandingBalance + admin2.waiterOutstandingBalance).toFixed(2)),
      waiterApprovedReturns: Number((admin1.waiterApprovedReturns + admin2.waiterApprovedReturns).toFixed(2)),
      waiterApprovedLosses: Number((admin1.waiterApprovedLosses + admin2.waiterApprovedLosses).toFixed(2)),
      salesRevenue: combinedRevenue,
      cogs: combinedCogs,
      grossProfit: combinedGross,
      expenses: combinedExpenses,
      netEarnings: combinedNet,
      inventoryValue: Number((admin1.inventoryValue + admin2.inventoryValue).toFixed(2)),
      retailValue: Number((admin1.retailValue + admin2.retailValue).toFixed(2)),
      unitsSold: admin1.unitsSold + admin2.unitsSold,
      transactionCount: Number(
        db
          .prepare(
            `SELECT COUNT(*) AS cnt FROM sales WHERE status = 'COMPLETED' AND datetime(created_at) BETWEEN datetime(?) AND datetime(?)`
          )
          .get(fromSql, toSql)?.['cnt'] ?? 0
      ),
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
});

financeRouter.get('/expenses', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const ownerFilter = typeof req.query['owner'] === 'string' ? req.query['owner'] : 'ALL';
  const rows = db
    .prepare(
      `SELECT e.*, pr.full_name AS created_by_name, rev.full_name AS reversed_by_name
       FROM expenses e
       LEFT JOIN profiles pr ON pr.id = e.created_by
       LEFT JOIN profiles rev ON rev.id = e.reversed_by
       WHERE (? = 'ALL' OR e.owner_id = ?)
       ORDER BY e.expense_date DESC, e.id DESC
       LIMIT 200`
    )
    .all(ownerFilter, ownerFilter);

  res.json({ expenses: rows });
});

financeRouter.post('/expenses', requireAuth, requireAdmin, (req: AuthRequest, res) => {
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

  // Attribute expense to selected Admin 1, Admin 2, or SHARED business overhead
  const ownerId =
    body.isShared || body.ownerId === 'SHARED'
      ? 'SHARED'
      : body.ownerId === 'ADMIN_2'
        ? 'ADMIN_2'
        : body.ownerId === 'ADMIN_1'
          ? 'ADMIN_1'
          : req.user!.ownerScope!;

  const ins = db
    .prepare(
      `INSERT INTO expenses (owner_id, category, description, amount, expense_date, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(ownerId, category, description, amount, expenseDate, req.user!.id);

  const id = Number(ins.lastInsertRowid);
  recordAudit({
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

  const row = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(id);
  res.status(201).json({ expense: row });
});

financeRouter.post('/expenses/:id/reverse', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const id = Number(req.params['id']);
  const body = req.body as { reason?: string };
  const reason = body.reason?.trim();

  if (!reason) {
    res.status(400).json({ error: 'Reversal reason is required.' });
    return;
  }

  const existing = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(id);
  if (!existing) {
    res.status(404).json({ error: 'Expense not found.' });
    return;
  }

  if (String(existing['status']) === 'REVERSED') {
    res.status(400).json({ error: 'Expense is already reversed.' });
    return;
  }

  db.prepare(
    `UPDATE expenses
     SET status = 'REVERSED', reversal_reason = ?, reversed_by = ?, reversed_at = datetime('now'), updated_at = datetime('now')
     WHERE id = ?`
  ).run(reason, req.user!.id, id);

  recordAudit({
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

  const updated = db.prepare(`SELECT * FROM expenses WHERE id = ?`).get(id);
  res.json({ expense: updated });
});

financeRouter.get('/cashup-preview', requireAuth, (req: AuthRequest, res) => {
  const shiftDate =
    typeof req.query['date'] === 'string' && req.query['date'].trim()
      ? req.query['date'].trim()
      : new Date().toISOString().slice(0, 10);

  const cashRow = db
    .prepare(
      `SELECT COALESCE(SUM(p.amount), 0) AS total_cash
       FROM payments p
       JOIN sales s ON s.id = p.sale_id
       WHERE p.method = 'CASH' AND s.status = 'COMPLETED' AND date(s.created_at) = date(?)`
    )
    .get(shiftDate);

  const mpesaRow = db
    .prepare(
      `SELECT COALESCE(SUM(p.amount), 0) AS total_mpesa
       FROM payments p
       JOIN sales s ON s.id = p.sale_id
       WHERE p.method = 'MPESA' AND s.status = 'COMPLETED' AND date(s.created_at) = date(?)`
    )
    .get(shiftDate);

  const waiterCashRow = db
    .prepare(
      `SELECT COALESCE(SUM(cash_amount), 0) AS total_cash,
              COALESCE(SUM(mpesa_amount), 0) AS total_mpesa
       FROM waiter_collections
       WHERE status = 'COMPLETED' AND date(collected_at) = date(?)`
    )
    .get(shiftDate);

  const countRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM sales WHERE status = 'COMPLETED' AND date(created_at) = date(?)`)
    .get(shiftDate);

  const posCash = Number(cashRow?.['total_cash'] ?? 0);
  const posMpesa = Number(mpesaRow?.['total_mpesa'] ?? 0);
  const waiterCash = Number(waiterCashRow?.['total_cash'] ?? 0);
  const waiterMpesa = Number(waiterCashRow?.['total_mpesa'] ?? 0);

  res.json({
    shiftDate,
    posCashSales: posCash,
    waiterCashCollected: waiterCash,
    cashSales: Number((posCash + waiterCash).toFixed(2)),
    posMpesaSales: posMpesa,
    waiterMpesaCollected: waiterMpesa,
    expectedMpesa: Number((posMpesa + waiterMpesa).toFixed(2)),
    totalSalesCount: Number(countRow?.['cnt'] ?? 0),
  });
});

financeRouter.get('/cashups', requireAuth, (_req, res) => {
  const rows = db
    .prepare(
      `SELECT c.*, pr.full_name AS cashier_name, pr.role_code
       FROM cashups c
       JOIN profiles pr ON pr.id = c.cashier_id
       ORDER BY c.id DESC
       LIMIT 60`
    )
    .all();
  res.json({ cashups: rows });
});

financeRouter.post('/cashups', requireAuth, requireApprovedCashierDevice, (req: AuthRequest, res) => {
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

  const posCash = Number(
    db
      .prepare(
        `SELECT COALESCE(SUM(p.amount), 0) AS total_cash
         FROM payments p JOIN sales s ON s.id = p.sale_id
         WHERE p.method = 'CASH' AND s.status = 'COMPLETED' AND date(s.created_at) = date(?)`
      )
      .get(shiftDate)?.['total_cash'] ?? 0
  );
  const posMpesa = Number(
    db
      .prepare(
        `SELECT COALESCE(SUM(p.amount), 0) AS total_mpesa
         FROM payments p JOIN sales s ON s.id = p.sale_id
         WHERE p.method = 'MPESA' AND s.status = 'COMPLETED' AND date(s.created_at) = date(?)`
      )
      .get(shiftDate)?.['total_mpesa'] ?? 0
  );
  const waiterColRow = db
    .prepare(
      `SELECT COALESCE(SUM(cash_amount), 0) AS w_cash, COALESCE(SUM(mpesa_amount), 0) AS w_mpesa
       FROM waiter_collections WHERE status = 'COMPLETED' AND date(collected_at) = date(?)`
    )
    .get(shiftDate);

  const cashSales = posCash + Number(waiterColRow?.['w_cash'] ?? 0);
  const expectedMpesa = Number((posMpesa + Number(waiterColRow?.['w_mpesa'] ?? 0)).toFixed(2));
  const txCount = Number(
    db
      .prepare(`SELECT COUNT(*) AS cnt FROM sales WHERE status = 'COMPLETED' AND date(created_at) = date(?)`)
      .get(shiftDate)?.['cnt'] ?? 0
  );

  const expectedCash = Number((openingCash + cashSales).toFixed(2));
  const cashDiff = Number((actualCash - expectedCash).toFixed(2));
  const mpesaDiff = Number((actualMpesa - expectedMpesa).toFixed(2));

  const ins = db
    .prepare(
      `INSERT INTO cashups (
        cashier_id, shift_date, opening_cash, expected_cash, actual_cash,
        expected_mpesa, actual_mpesa, cash_difference, mpesa_difference, total_sales_count, notes, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CLOSED')`
    )
    .run(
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
      body.notes?.trim() || null
    );

  const id = Number(ins.lastInsertRowid);
  recordAudit({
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

  const row = db
    .prepare(`SELECT c.*, pr.full_name AS cashier_name FROM cashups c JOIN profiles pr ON pr.id = c.cashier_id WHERE c.id = ?`)
    .get(id);
  res.status(201).json({ cashup: row });
});

financeRouter.get('/reports', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const from = typeof req.query['from'] === 'string' && req.query['from'] ? req.query['from'] : '1970-01-01';
  const to = typeof req.query['to'] === 'string' && req.query['to'] ? req.query['to'] : '2999-12-31';
  const owner = typeof req.query['owner'] === 'string' ? req.query['owner'] : 'ALL';
  const paymentMethod = typeof req.query['paymentMethod'] === 'string' ? req.query['paymentMethod'] : 'ALL';
  const cashierId = req.query['cashierId'] ? Number(req.query['cashierId']) : null;
  const categoryId = req.query['categoryId'] ? Number(req.query['categoryId']) : null;

  const fromSql = `${from} 00:00:00`;
  const toSql = `${to} 23:59:59`;

  const byProduct = db
    .prepare(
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
         AND datetime(s.created_at) BETWEEN datetime(?) AND datetime(?)
         AND (? = 'ALL' OR si.owner_id_snapshot = ?)
         AND (? = 'ALL' OR s.payment_method = ?)
         AND (? IS NULL OR s.cashier_id = ?)
         AND (? IS NULL OR p.category_id = ?)
       GROUP BY si.product_name_snapshot, si.owner_id_snapshot
       ORDER BY revenue DESC`
    )
    .all(fromSql, toSql, owner, owner, paymentMethod, paymentMethod, cashierId, cashierId, categoryId, categoryId);

  const byCategory = db
    .prepare(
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
         AND datetime(s.created_at) BETWEEN datetime(?) AND datetime(?)
         AND (? = 'ALL' OR si.owner_id_snapshot = ?)
         AND (? = 'ALL' OR s.payment_method = ?)
       GROUP BY COALESCE(c.name, 'Uncategorised')
       ORDER BY revenue DESC`
    )
    .all(fromSql, toSql, owner, owner, paymentMethod, paymentMethod);

  const byCashier = db
    .prepare(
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
       LEFT JOIN sales s ON s.cashier_id = pr.id AND datetime(s.created_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY pr.id
       ORDER BY total_collected DESC`
    )
    .all(fromSql, toSql);

  const byPayment = db
    .prepare(
      `SELECT
        p.method AS payment_method,
        COUNT(*) AS payment_count,
        COALESCE(SUM(p.amount), 0) AS total_amount
       FROM payments p
       JOIN sales s ON s.id = p.sale_id
       WHERE s.status = 'COMPLETED'
         AND datetime(s.created_at) BETWEEN datetime(?) AND datetime(?)
       GROUP BY p.method`
    )
    .all(fromSql, toSql);

  const inventoryReport = db
    .prepare(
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
         AND (? = 'ALL' OR p.owner_id = ?)
       ORDER BY p.owner_id ASC, p.name ASC`
    )
    .all(owner, owner);

  const waiterReconciliation = db
    .prepare(
      `SELECT
        w.id AS waiter_id,
        w.waiter_code,
        w.full_name AS waiter_name,
        w.employee_number,
        w.employment_status,
        COALESCE(SUM(CASE WHEN wi.status != 'REVERSED' AND (? = 'ALL' OR wi.owner_id_snapshot = ?) AND datetime(wi.issued_at) BETWEEN datetime(?) AND datetime(?) THEN wi.total_amount_due ELSE 0 END), 0) AS issued_value,
        COALESCE(SUM(CASE WHEN wi.status != 'REVERSED' AND (? = 'ALL' OR wi.owner_id_snapshot = ?) AND datetime(wi.issued_at) BETWEEN datetime(?) AND datetime(?) THEN wi.paid_amount ELSE 0 END), 0) AS collected_amount,
        COALESCE(SUM(CASE WHEN wi.status != 'REVERSED' AND (? = 'ALL' OR wi.owner_id_snapshot = ?) AND datetime(wi.issued_at) BETWEEN datetime(?) AND datetime(?) THEN wi.returned_amount ELSE 0 END), 0) AS returns_value,
        COALESCE(SUM(CASE WHEN wi.status != 'REVERSED' AND (? = 'ALL' OR wi.owner_id_snapshot = ?) AND datetime(wi.issued_at) BETWEEN datetime(?) AND datetime(?) THEN wi.adjusted_amount ELSE 0 END), 0) AS adjustments_value,
        COALESCE(SUM(CASE WHEN wi.status != 'REVERSED' AND (? = 'ALL' OR wi.owner_id_snapshot = ?) THEN (wi.total_amount_due - wi.paid_amount - wi.returned_amount - wi.adjusted_amount) ELSE 0 END), 0) AS outstanding_balance
       FROM waiters w
       LEFT JOIN waiter_issuance_items wi ON wi.waiter_id = w.id
       GROUP BY w.id
       ORDER BY outstanding_balance DESC, w.full_name ASC`
    )
    .all(
      owner, owner, fromSql, toSql,
      owner, owner, fromSql, toSql,
      owner, owner, fromSql, toSql,
      owner, owner, fromSql, toSql,
      owner, owner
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
});
