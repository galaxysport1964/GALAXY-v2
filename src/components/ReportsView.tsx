import React, { useEffect, useState } from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import { apiFetch, downloadCsv, formatMoney } from '../lib/api.ts';
import type { Category, EmployeeRecord } from '../types/pos.ts';
import { OwnerTag } from './OwnerTag.tsx';

interface ReportsViewProps {
  currency: string;
}

interface ReportPayload {
  byProduct: Array<{
    product_name: string;
    owner_id: string;
    category_name: string;
    units_sold: number;
    volume_ml_sold: number;
    revenue: number;
    cogs: number;
    gross_profit: number;
  }>;
  byCategory: Array<{
    category_name: string;
    units_sold: number;
    revenue: number;
    cogs: number;
    gross_profit: number;
  }>;
  byCashier: Array<{
    cashier_id: number;
    cashier_name: string;
    role_code: string;
    completed_count: number;
    voided_count: number;
    total_collected: number;
    cash_total: number;
    mpesa_total: number;
  }>;
  byPayment: Array<{
    payment_method: string;
    payment_count: number;
    total_amount: number;
  }>;
  inventoryReport: Array<{
    id: number;
    name: string;
    sku: string;
    owner_id: string;
    unit_type: string;
    bottle_size_ml: number;
    purchase_price: number;
    selling_price: number;
    low_stock_threshold: number;
    category_name: string;
    sealed_quantity: number;
    opened_bottles_count: number;
    remaining_volume_ml: number;
    unit_quantity: number;
  }>;
  waiterReconciliation?: Array<{
    waiter_id: number;
    waiter_code: string;
    waiter_name: string;
    employee_number: string;
    employment_status: string;
    issued_value: number;
    collected_amount: number;
    returns_value: number;
    adjustments_value: number;
    outstanding_balance: number;
  }>;
}

export const ReportsView: React.FC<ReportsViewProps> = ({ currency }) => {
  const [from, setFrom] = useState(() => {
    const d = new Date();
    d.setDate(1);
    return d.toISOString().slice(0, 10);
  });
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [owner, setOwner] = useState('ALL');
  const [paymentMethod, setPaymentMethod] = useState('ALL');
  const [categoryId, setCategoryId] = useState('');
  const [cashierId, setCashierId] = useState('');
  const [activeTab, setActiveTab] = useState<'PRODUCT' | 'CATEGORY' | 'CASHIER' | 'INVENTORY' | 'WAITERS'>('PRODUCT');

  const [categories, setCategories] = useState<Category[]>([]);
  const [staff, setStaff] = useState<EmployeeRecord[]>([]);
  const [report, setReport] = useState<ReportPayload | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void (async () => {
      try {
        const [cRes, sRes] = await Promise.all([
          apiFetch<{ categories: Category[] }>('/api/inventory/categories'),
          apiFetch<{ employees: EmployeeRecord[] }>('/api/admin/employees'),
        ]);
        setCategories(cRes.categories);
        setStaff(sRes.employees);
      } catch {
        // Ignore dropdown preload errors
      }
    })();
  }, []);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      try {
        const params = new URLSearchParams({ from, to, owner, paymentMethod });
        if (categoryId) params.set('categoryId', categoryId);
        if (cashierId) params.set('cashierId', cashierId);
        const res = await apiFetch<ReportPayload>(`/api/finance/reports?${params.toString()}`);
        setReport(res);
      } finally {
        setLoading(false);
      }
    })();
  }, [from, to, owner, paymentMethod, categoryId, cashierId]);

  const handleExportCsv = () => {
    if (!report) return;
    if (activeTab === 'PRODUCT') {
      downloadCsv(
        `pos-galaxy-sales-by-product-${from}-to-${to}.csv`,
        ['Product', 'Owner', 'Category', 'Qty Sold', 'Volume (ml)', 'Revenue', 'COGS', 'Gross Profit'],
        report.byProduct.map((r) => [
          r.product_name,
          r.owner_id,
          r.category_name,
          r.units_sold,
          r.volume_ml_sold,
          r.revenue,
          r.cogs,
          r.gross_profit,
        ])
      );
    } else if (activeTab === 'CATEGORY') {
      downloadCsv(
        `pos-galaxy-sales-by-category-${from}-to-${to}.csv`,
        ['Category', 'Units Sold', 'Revenue', 'COGS', 'Gross Profit'],
        report.byCategory.map((r) => [r.category_name, r.units_sold, r.revenue, r.cogs, r.gross_profit])
      );
    } else if (activeTab === 'CASHIER') {
      downloadCsv(
        `pos-galaxy-cashier-report-${from}-to-${to}.csv`,
        ['Staff', 'Role', 'Completed Tx', 'Voided Tx', 'Cash', 'M-Pesa', 'Total Collected'],
        report.byCashier.map((r) => [
          r.cashier_name,
          r.role_code,
          r.completed_count,
          r.voided_count,
          r.cash_total,
          r.mpesa_total,
          r.total_collected,
        ])
      );
    } else if (activeTab === 'INVENTORY') {
      downloadCsv(
        `pos-galaxy-inventory-valuation-${to}.csv`,
        ['Product', 'SKU', 'Owner', 'Category', 'Sealed/Units', 'Opened Bottles', 'Remaining ml', 'Cost Price', 'Sell Price'],
        report.inventoryReport.map((r) => [
          r.name,
          r.sku,
          r.owner_id,
          r.category_name,
          r.unit_type === 'CAN_UNIT' ? r.unit_quantity : r.sealed_quantity,
          r.opened_bottles_count,
          r.remaining_volume_ml,
          r.purchase_price,
          r.selling_price,
        ])
      );
    } else {
      downloadCsv(
        `pos-galaxy-waiter-reconciliation-${from}-to-${to}.csv`,
        ['Waiter ID', 'Waiter Name', 'Employee #', 'Status', 'Issued Value', 'Collected', 'Returns', 'Adjustments', 'Outstanding Balance'],
        (report.waiterReconciliation ?? []).map((w) => [
          w.waiter_code,
          w.waiter_name,
          w.employee_number,
          w.employment_status,
          w.issued_value,
          w.collected_amount,
          w.returns_value,
          w.adjustments_value,
          w.outstanding_balance,
        ])
      );
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 pb-24 sm:p-6 lg:pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Reports &amp; Analytics</h1>
          <p className="text-xs text-slate-600">
            Filter sales, inventory valuation, liquor volumes, and cashier collections with CSV export.
          </p>
        </div>

        <button
          type="button"
          onClick={handleExportCsv}
          className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-slate-900 px-4 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
        >
          <Download className="h-4 w-4" />
          <span>Download CSV</span>
        </button>
      </div>

      {/* Filters */}
      <div className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-6">
        <div>
          <label className="block text-[11px] font-semibold text-slate-600">From Date</label>
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="mt-1 min-h-[40px] w-full rounded-lg border border-slate-300 px-2.5 text-xs"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600">To Date</label>
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="mt-1 min-h-[40px] w-full rounded-lg border border-slate-300 px-2.5 text-xs"
          />
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600">Owner</label>
          <select
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            className="mt-1 min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
          >
            <option value="ALL">All Owners</option>
            <option value="ADMIN_1">Admin 1</option>
            <option value="ADMIN_2">Admin 2</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600">Payment</label>
          <select
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value)}
            className="mt-1 min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
          >
            <option value="ALL">All Methods</option>
            <option value="CASH">Cash</option>
            <option value="MPESA">M-Pesa</option>
            <option value="SPLIT">Split</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600">Category</label>
          <select
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            className="mt-1 min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
          >
            <option value="">All Categories</option>
            {categories.map((c) => (
              <option key={c.id} value={String(c.id)}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-semibold text-slate-600">Staff / Cashier</label>
          <select
            value={cashierId}
            onChange={(e) => setCashierId(e.target.value)}
            className="mt-1 min-h-[40px] w-full rounded-lg border border-slate-300 bg-white px-2.5 text-xs"
          >
            <option value="">All Staff</option>
            {staff.map((s) => (
              <option key={s.id} value={String(s.id)}>
                {s.full_name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Payment Breakdown Strip */}
      {report && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {report.byPayment.map((pm) => (
            <div key={pm.payment_method} className="rounded-2xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-medium text-slate-500">{pm.payment_method} Collections</p>
              <p className="font-mono-num mt-1 text-lg font-bold text-slate-900">
                {formatMoney(pm.total_amount, currency)}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">{pm.payment_count} payments</p>
            </div>
          ))}
        </div>
      )}

      {/* Report Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto rounded-xl bg-slate-200/70 p-1">
        {([
          { id: 'PRODUCT', label: 'Sales by Product' },
          { id: 'CATEGORY', label: 'Sales by Category' },
          { id: 'CASHIER', label: 'Cashier & Staff' },
          { id: 'INVENTORY', label: 'Inventory & Liquor' },
          { id: 'WAITERS', label: 'Waiter Accountability' },
        ] as const).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveTab(t.id)}
            className={`min-h-[38px] flex-1 rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
              activeTab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading || !report ? (
        <div className="h-44 animate-pulse rounded-2xl border border-slate-200 bg-white" />
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {activeTab === 'PRODUCT' && (
            <div className="divide-y divide-slate-100">
              {report.byProduct.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">
                  <FileSpreadsheet className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                  No product sales match these filters.
                </div>
              ) : (
                report.byProduct.map((row, idx) => (
                  <div key={`${row.product_name}-${row.owner_id}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 p-4 text-xs">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">{row.product_name}</span>
                        <OwnerTag ownerId={row.owner_id} />
                      </div>
                      <p className="mt-0.5 text-slate-500">
                        {row.category_name} · {row.units_sold} sold
                        {row.volume_ml_sold > 0 ? ` · ${row.volume_ml_sold}ml poured` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-mono-num text-sm font-bold text-slate-900">{formatMoney(row.revenue, currency)}</p>
                      <p className="font-mono-num text-teal-700">
                        COGS {formatMoney(row.cogs, currency)} · Profit {formatMoney(row.gross_profit, currency)}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'CATEGORY' && (
            <div className="divide-y divide-slate-100">
              {report.byCategory.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">No category sales match these filters.</div>
              ) : (
                report.byCategory.map((row) => (
                  <div key={row.category_name} className="flex flex-wrap items-center justify-between gap-2 p-4 text-xs">
                    <div>
                      <p className="text-sm font-bold text-slate-900">{row.category_name}</p>
                      <p className="text-slate-500">{row.units_sold} units sold</p>
                    </div>
                    <div className="text-right">
                      <p className="font-mono-num text-sm font-bold text-slate-900">{formatMoney(row.revenue, currency)}</p>
                      <p className="font-mono-num text-teal-700">Gross Profit {formatMoney(row.gross_profit, currency)}</p>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {activeTab === 'CASHIER' && (
            <div className="divide-y divide-slate-100">
              {report.byCashier.map((row) => (
                <div key={row.cashier_id} className="flex flex-wrap items-center justify-between gap-2 p-4 text-xs">
                  <div>
                    <p className="text-sm font-bold text-slate-900">{row.cashier_name}</p>
                    <p className="text-slate-500">
                      {row.role_code} · {row.completed_count} completed · {row.voided_count} voided/refunded
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="font-mono-num text-sm font-bold text-slate-900">
                      {formatMoney(row.total_collected, currency)}
                    </p>
                    <p className="font-mono-num text-slate-500">
                      Cash {formatMoney(row.cash_total, currency)} · M-Pesa {formatMoney(row.mpesa_total, currency)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'INVENTORY' && (
            <div className="divide-y divide-slate-100">
              {report.inventoryReport.map((row) => {
                const isBottle = row.unit_type !== 'CAN_UNIT';
                const qty = isBottle ? row.sealed_quantity : row.unit_quantity;
                const stockCostVal = isBottle
                  ? qty * row.purchase_price +
                    (row.bottle_size_ml > 0 ? (row.remaining_volume_ml / row.bottle_size_ml) * row.purchase_price : 0)
                  : qty * row.purchase_price;
                return (
                  <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 p-4 text-xs">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-bold text-slate-900">{row.name}</span>
                        <OwnerTag ownerId={row.owner_id} />
                      </div>
                      <p className="mt-0.5 text-slate-500">
                        {row.category_name} ·{' '}
                        {isBottle
                          ? `${row.sealed_quantity} sealed · ${row.opened_bottles_count} opened (${row.remaining_volume_ml}ml)`
                          : `${row.unit_quantity} units`}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-mono-num text-sm font-bold text-slate-900">
                        Cost Value {formatMoney(stockCostVal, currency)}
                      </p>
                      <p className="font-mono-num text-slate-500">
                        Sell Price {formatMoney(row.selling_price, currency)}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {activeTab === 'WAITERS' && (
            <div className="divide-y divide-slate-100">
              {(report.waiterReconciliation ?? []).length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-500">No waiter records found.</div>
              ) : (
                (report.waiterReconciliation ?? []).map((w) => (
                  <div key={w.waiter_id} className="flex flex-wrap items-center justify-between gap-2 p-4 text-xs">
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        {w.waiter_name} <span className="font-mono-num text-xs font-normal text-slate-500">({w.waiter_code})</span>
                      </p>
                      <p className="font-mono-num mt-0.5 text-slate-500">
                        Issued {formatMoney(w.issued_value, currency)} · Collected {formatMoney(w.collected_amount, currency)} ·
                        Returns {formatMoney(w.returns_value, currency)} · Adj {formatMoney(w.adjustments_value, currency)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-[11px] text-slate-500">Outstanding</p>
                      <p className={`font-mono-num text-sm font-bold ${w.outstanding_balance > 0 ? 'text-rose-700' : 'text-teal-700'}`}>
                        {formatMoney(w.outstanding_balance, currency)}
                      </p>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
