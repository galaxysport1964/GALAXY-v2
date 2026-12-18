import React, { useMemo, useState, useEffect } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Layers,
  Package,
  Receipt,
  RefreshCw,
  TrendingUp,
  Users,
} from 'lucide-react';
import { apiFetch, formatDateTime, formatMoney } from '../lib/api.ts';
import type { AuthUser, DashboardData, OwnerMetrics } from '../types/pos.ts';
import { OwnerTag } from './OwnerTag.tsx';

interface AdminDashboardViewProps {
  user: AuthUser;
  currency: string;
}

type DashboardViewMode = 'COMBINED' | 'ADMIN_1' | 'ADMIN_2';
type ChartMetricMode = 'REVENUE' | 'PROFIT';
type ProductRankTab = 'TOP' | 'SLOW';

function formatMarginPct(grossProfit: number, revenue: number): string {
  if (revenue <= 0) return '0.0%';
  return `${((grossProfit / revenue) * 100).toFixed(1)}%`;
}

function formatShortDay(isoDay: string): string {
  if (!isoDay) return '';
  const parts = isoDay.split('-');
  if (parts.length !== 3) return isoDay;
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const mIdx = Number(parts[1]) - 1;
  return `${parts[2]} ${monthNames[mIdx] ?? parts[1]}`;
}

export const AdminDashboardView: React.FC<AdminDashboardViewProps> = ({ currency }) => {
  const [viewMode, setViewMode] = useState<DashboardViewMode>('COMBINED');
  const [range, setRange] = useState<'today' | 'week' | 'month' | 'all' | 'custom'>('month');
  const [customFrom, setCustomFrom] = useState(() => new Date().toISOString().slice(0, 10));
  const [customTo, setCustomTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [chartMetric, setChartMetric] = useState<ChartMetricMode>('REVENUE');
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [productRankTab, setProductRankTab] = useState<ProductRankTab>('TOP');
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = async (isManualRefresh = false) => {
    if (isManualRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const params = new URLSearchParams({ scope: viewMode, range });
      if (range === 'custom') {
        params.set('from', customFrom);
        params.set('to', customTo);
      }
      const res = await apiFetch<DashboardData>(`/api/finance/dashboard?${params.toString()}`);
      setData(res);
      setSelectedDay(res.dailyTrend.length > 0 ? res.dailyTrend[res.dailyTrend.length - 1].day : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    void loadDashboard(false);
  }, [viewMode, range, customFrom, customTo]);

  const activeAdminData: OwnerMetrics | null =
    !data || viewMode === 'COMBINED' ? null : viewMode === 'ADMIN_1' ? data.admin1 : data.admin2;

  const headline = useMemo(() => {
    if (!data) return null;
    if (viewMode === 'COMBINED') {
      return {
        label: 'Combined Business (Admin 1 & 2)',
        salesRevenue: data.combined.salesRevenue,
        posSalesRevenue: data.combined.posSalesRevenue ?? data.combined.salesRevenue,
        waiterCollectedRevenue: data.combined.waiterCollectedRevenue ?? 0,
        waiterIssuedValue: data.combined.waiterIssuedValue ?? 0,
        waiterOutstandingBalance: data.combined.waiterOutstandingBalance ?? 0,
        cogs: data.combined.cogs,
        grossProfit: data.combined.grossProfit,
        expenses: data.combined.expenses,
        netEarnings: data.combined.netEarnings,
        inventoryValue: data.combined.inventoryValue,
        retailValue: data.combined.retailValue ?? 0,
        unitsSold: data.combined.unitsSold ?? 0,
        transactionCount: data.combined.transactionCount,
      };
    }
    const m = activeAdminData!;
    return {
      label: viewMode === 'ADMIN_1' ? 'Admin 1 Portfolio' : 'Admin 2 Portfolio',
      salesRevenue: m.salesRevenue,
      posSalesRevenue: m.posSalesRevenue ?? m.salesRevenue,
      waiterCollectedRevenue: m.waiterCollectedRevenue ?? 0,
      waiterIssuedValue: m.waiterIssuedValue ?? 0,
      waiterOutstandingBalance: m.waiterOutstandingBalance ?? 0,
      cogs: m.cogs,
      grossProfit: m.grossProfit,
      expenses: m.expenses,
      netEarnings: m.netEarnings,
      inventoryValue: m.inventoryValue,
      retailValue: m.retailValue,
      unitsSold: m.unitsSold,
      transactionCount: m.transactionCount,
    };
  }, [data, viewMode, activeAdminData]);

  const visibleTrend = useMemo(() => {
    if (!data) return [];
    return data.dailyTrend.slice(-12);
  }, [data]);

  const maxChartValue = useMemo(() => {
    if (visibleTrend.length === 0) return 1;
    const vals = visibleTrend.map((d) => {
      if (chartMetric === 'PROFIT') return Math.max(0, d.gross_profit);
      if (viewMode === 'ADMIN_1') return d.admin1_sales;
      if (viewMode === 'ADMIN_2') return d.admin2_sales;
      return d.total_sales;
    });
    return Math.max(1, ...vals);
  }, [visibleTrend, chartMetric, viewMode]);

  const activeDaySummary = useMemo(() => {
    if (visibleTrend.length === 0) return null;
    return visibleTrend.find((d) => d.day === selectedDay) ?? visibleTrend[visibleTrend.length - 1];
  }, [visibleTrend, selectedDay]);

  const lowStockList = useMemo(() => {
    if (!data) return [];
    if (viewMode === 'COMBINED') {
      return [
        ...data.admin1.lowStockItems.map((x) => ({ ...x, owner: 'ADMIN_1' as const })),
        ...data.admin2.lowStockItems.map((x) => ({ ...x, owner: 'ADMIN_2' as const })),
      ].sort((a, b) => {
        const aLeft = a.unit_type === 'CAN_UNIT' ? a.unit_quantity : a.sealed_quantity;
        const bLeft = b.unit_type === 'CAN_UNIT' ? b.unit_quantity : b.sealed_quantity;
        return aLeft - bLeft;
      });
    }
    return (activeAdminData?.lowStockItems ?? []).map((x) => ({
      ...x,
      owner: viewMode,
    }));
  }, [data, viewMode, activeAdminData]);

  const filteredBestSelling = useMemo(() => {
    if (!data) return [];
    if (viewMode === 'COMBINED') return data.bestSelling;
    return data.bestSelling.filter((p) => p.owner_id === viewMode);
  }, [data, viewMode]);

  const filteredSlowMoving = useMemo(() => {
    if (!data) return [];
    if (viewMode === 'COMBINED') return data.slowMoving;
    return data.slowMoving.filter((p) => p.owner_id === viewMode);
  }, [data, viewMode]);

  const renderAdminDetailCard = (metrics: OwnerMetrics, label: string) => {
    const margin = formatMarginPct(metrics.grossProfit, metrics.salesRevenue);
    const totalSalesShare =
      data && data.combined.salesRevenue > 0
        ? Math.round((metrics.salesRevenue / data.combined.salesRevenue) * 100)
        : 0;

    return (
      <section className="rounded-xl border border-slate-200 bg-white">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <OwnerTag ownerId={metrics.ownerId} />
            <div>
              <h2 className="font-display text-sm font-bold text-slate-900">{label} Financial Summary</h2>
              <p className="text-xs text-slate-500">
                <span className="font-mono-num">{totalSalesShare}%</span> share of combined revenue ·{' '}
                <span className="font-mono-num">{metrics.transactionCount}</span> transactions
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setViewMode(metrics.ownerId)}
            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <span>Isolate {label}</span>
            <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Highlight Profit Row — separated by hairline dividers, zero nested boxes */}
        <div className="grid grid-cols-2 divide-x divide-slate-100 border-b border-slate-100">
          <div className="px-5 py-4">
            <p className="text-xs text-slate-500">Gross Profit ({margin})</p>
            <p className="font-mono-num mt-1 text-xl font-bold text-teal-700">
              {formatMoney(metrics.grossProfit, currency)}
            </p>
          </div>
          <div className="px-5 py-4">
            <p className="text-xs text-slate-500">Net Profit (After Expenses)</p>
            <p
              className={`font-mono-num mt-1 text-xl font-bold ${
                metrics.netEarnings >= 0 ? 'text-slate-900' : 'text-rose-700'
              }`}
            >
              {formatMoney(metrics.netEarnings, currency)}
            </p>
          </div>
        </div>

        {/* Dense Structured Ledger Grid */}
        <div className="grid grid-cols-2 gap-x-5 gap-y-4 px-5 py-4 text-xs sm:grid-cols-3">
          <div>
            <p className="text-slate-500">Total Revenue</p>
            <p className="font-mono-num mt-0.5 text-sm font-semibold text-slate-900">
              {formatMoney(metrics.salesRevenue, currency)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">POS Counter</p>
            <p className="font-mono-num mt-0.5 text-sm font-semibold text-slate-800">
              {formatMoney(metrics.posSalesRevenue ?? metrics.salesRevenue, currency)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Waiter Collected</p>
            <p className="font-mono-num mt-0.5 text-sm font-semibold text-teal-700">
              {formatMoney(metrics.waiterCollectedRevenue ?? 0, currency)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">COGS</p>
            <p className="font-mono-num mt-0.5 text-sm font-semibold text-slate-800">
              {formatMoney(metrics.cogs, currency)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Expenses</p>
            <p className="font-mono-num mt-0.5 text-sm font-semibold text-amber-800">
              {formatMoney(metrics.expenses, currency)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Waiter Outstanding</p>
            <p
              className={`font-mono-num mt-0.5 text-sm font-semibold ${
                (metrics.waiterOutstandingBalance ?? 0) > 0 ? 'text-rose-700' : 'text-slate-700'
              }`}
            >
              {formatMoney(metrics.waiterOutstandingBalance ?? 0, currency)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Stock Cost Value</p>
            <p className="font-mono-num mt-0.5 text-sm font-semibold text-slate-900">
              {formatMoney(metrics.inventoryValue, currency)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Stock Retail Value</p>
            <p className="font-mono-num mt-0.5 text-sm font-semibold text-slate-900">
              {formatMoney(metrics.retailValue, currency)}
            </p>
          </div>
          <div>
            <p className="text-slate-500">Units Sold</p>
            <p className="font-mono-num mt-0.5 text-sm font-semibold text-slate-900">{metrics.unitsSold} units</p>
          </div>
        </div>
      </section>
    );
  };

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 p-4 pb-24 sm:p-6 lg:pb-10">
      {/* Executive Header & Scope Controls */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-5 lg:flex-row lg:items-end lg:justify-between">
        <div className="space-y-1">
          <p className="text-xs font-medium text-slate-500">
            Financial Overview · {data ? `${data.from} to ${data.to}` : 'Loading period'}
          </p>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 sm:text-[26px]">
            {viewMode === 'COMBINED'
              ? 'Executive Financial Dashboard'
              : `${viewMode === 'ADMIN_1' ? 'Admin 1' : 'Admin 2'} Financial Dashboard`}
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Owner Scope Switcher */}
          <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
            {(
              [
                { id: 'COMBINED', label: 'All (Admin 1 & 2)' },
                { id: 'ADMIN_1', label: 'Admin 1' },
                { id: 'ADMIN_2', label: 'Admin 2' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setViewMode(tab.id)}
                className={`min-h-[36px] rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadDashboard(true)}
            disabled={refreshing}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Period Filter Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex flex-wrap items-center gap-1.5">
          {(['today', 'week', 'month', 'all', 'custom'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => setRange(r)}
              className={`min-h-[40px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                range === r
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              {r === 'today'
                ? 'Today'
                : r === 'week'
                  ? 'Last 7 Days'
                  : r === 'month'
                    ? 'This Month'
                    : r === 'all'
                      ? 'All Time'
                      : 'Custom Range'}
            </button>
          ))}
        </div>

        {range === 'custom' && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={customFrom}
              onChange={(e) => setCustomFrom(e.target.value)}
              aria-label="From date"
              className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800"
            />
            <span className="text-xs text-slate-500">to</span>
            <input
              type="date"
              value={customTo}
              onChange={(e) => setCustomTo(e.target.value)}
              aria-label="To date"
              className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800"
            />
          </div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void loadDashboard(true)}
            className="min-h-[36px] rounded-lg border border-rose-300 bg-white px-3 text-xs font-semibold text-rose-800 hover:bg-rose-100"
          >
            Try Again
          </button>
        </div>
      )}

      {loading || !data || !headline ? (
        <div className="space-y-5">
          <div className="grid gap-5 lg:grid-cols-12">
            <div className="h-56 animate-pulse rounded-xl border border-slate-200 bg-white lg:col-span-5" />
            <div className="grid gap-4 sm:grid-cols-3 lg:col-span-7">
              {[1, 2, 3].map((n) => (
                <div key={n} className="h-56 animate-pulse rounded-xl border border-slate-200 bg-white" />
              ))}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-24 animate-pulse rounded-xl border border-slate-200 bg-white" />
            ))}
          </div>
        </div>
      ) : (
        <>
          {/* Focal Anchor Split: Hero Net Earnings Panel (5 cols) + Today/7D/Month Horizon Strip (7 cols) */}
          <div className="grid items-stretch gap-5 lg:grid-cols-12">
            {/* Hero Executive Card */}
            <section className="flex flex-col justify-between rounded-xl bg-slate-900 p-5 text-white sm:p-6 lg:col-span-5">
              <div>
                <div className="flex items-center justify-between gap-2 text-xs text-slate-300">
                  <span>{headline.label}</span>
                  <span className="font-mono-num">
                    {formatMarginPct(headline.grossProfit, headline.salesRevenue)} gross margin
                  </span>
                </div>

                <div className="mt-4">
                  <p className="text-xs font-medium text-slate-400">Net Earnings (After Expenses)</p>
                  <div className="mt-1 flex items-baseline gap-2.5">
                    <span
                      className={`font-mono-num text-3xl font-bold tracking-tight sm:text-4xl ${
                        headline.netEarnings >= 0 ? 'text-white' : 'text-rose-400'
                      }`}
                    >
                      {formatMoney(headline.netEarnings, currency)}
                    </span>
                    {headline.netEarnings >= 0 ? (
                      <ArrowUpRight className="h-5 w-5 shrink-0 text-emerald-400" />
                    ) : (
                      <ArrowDownRight className="h-5 w-5 shrink-0 text-rose-400" />
                    )}
                  </div>
                </div>
              </div>

              {/* Revenue Split Progress Strip */}
              <div className="mt-6 space-y-3 border-t border-slate-800 pt-4">
                {viewMode === 'COMBINED' ? (
                  <>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400">Revenue Contribution Split</span>
                      <span className="font-mono-num font-semibold text-white">
                        {formatMoney(headline.salesRevenue, currency)}
                      </span>
                    </div>
                    <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                      {headline.salesRevenue > 0 ? (
                        <>
                          <div
                            style={{
                              width: `${Math.round((data.admin1.salesRevenue / headline.salesRevenue) * 100)}%`,
                            }}
                            className="bg-indigo-400 transition-all"
                            title={`Admin 1: ${formatMoney(data.admin1.salesRevenue, currency)}`}
                          />
                          <div
                            style={{
                              width: `${Math.round((data.admin2.salesRevenue / headline.salesRevenue) * 100)}%`,
                            }}
                            className="bg-amber-400 transition-all"
                            title={`Admin 2: ${formatMoney(data.admin2.salesRevenue, currency)}`}
                          />
                        </>
                      ) : (
                        <div className="w-full bg-slate-700" />
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                      <span>
                        Admin 1:{' '}
                        <strong className="font-mono-num text-indigo-300">
                          {formatMoney(data.admin1.salesRevenue, currency)}
                        </strong>
                      </span>
                      <span>
                        Admin 2:{' '}
                        <strong className="font-mono-num text-amber-300">
                          {formatMoney(data.admin2.salesRevenue, currency)}
                        </strong>
                      </span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400">Channel Mix (POS vs Waiters)</span>
                      <span className="font-mono-num font-semibold text-white">
                        {formatMoney(headline.salesRevenue, currency)}
                      </span>
                    </div>
                    <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                      {headline.salesRevenue > 0 ? (
                        <>
                          <div
                            style={{
                              width: `${Math.round((headline.posSalesRevenue / headline.salesRevenue) * 100)}%`,
                            }}
                            className="bg-teal-400 transition-all"
                          />
                          <div
                            style={{
                              width: `${Math.round((headline.waiterCollectedRevenue / headline.salesRevenue) * 100)}%`,
                            }}
                            className="bg-sky-400 transition-all"
                          />
                        </>
                      ) : (
                        <div className="w-full bg-slate-700" />
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                      <span>
                        POS Counter:{' '}
                        <strong className="font-mono-num text-teal-300">
                          {formatMoney(headline.posSalesRevenue, currency)}
                        </strong>
                      </span>
                      <span>
                        Waiter Cash-In:{' '}
                        <strong className="font-mono-num text-sky-300">
                          {formatMoney(headline.waiterCollectedRevenue, currency)}
                        </strong>
                      </span>
                    </div>
                  </>
                )}
              </div>
            </section>

            {/* 3 Time-Horizon Cards (Today / 7 Days / This Month) */}
            <div className="grid gap-4 sm:grid-cols-3 lg:col-span-7">
              {(
                [
                  { id: 'today' as const, title: 'Today', sub: 'Current shift day', period: data.periods.today },
                  { id: 'week' as const, title: '7 Days', sub: 'Rolling weekly view', period: data.periods.week },
                  { id: 'month' as const, title: 'This Month', sub: 'Month to date', period: data.periods.month },
                ] as const
              ).map(({ id, title, sub, period }) => {
                const isSelectedRange = range === id;
                const a1Profit = period.admin1GrossProfit ?? 0;
                const a2Profit = period.admin2GrossProfit ?? 0;
                const totalProfitAbs = Math.max(1, Math.abs(a1Profit) + Math.abs(a2Profit));
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setRange(id)}
                    className={`flex flex-col justify-between rounded-xl border bg-white p-4 text-left transition-colors ${
                      isSelectedRange
                        ? 'border-slate-900 ring-1 ring-slate-900'
                        : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display text-sm font-bold text-slate-900">{title}</span>
                        <span className="font-mono-num text-xs text-slate-500">
                          {period.transactionCount} txns
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500">{sub}</p>

                      <p className="font-mono-num mt-3 text-xl font-bold text-slate-900">
                        {formatMoney(period.salesRevenue, currency)}
                      </p>
                    </div>

                    <div className="mt-4 space-y-2 border-t border-slate-100 pt-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Gross Profit</span>
                        <span className="font-mono-num font-semibold text-teal-700">
                          {formatMoney(period.grossProfit, currency)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Net Earnings</span>
                        <span
                          className={`font-mono-num font-semibold ${
                            period.netEarnings >= 0 ? 'text-slate-900' : 'text-rose-700'
                          }`}
                        >
                          {formatMoney(period.netEarnings, currency)}
                        </span>
                      </div>

                      {viewMode === 'COMBINED' && period.admin1GrossProfit !== undefined && (
                        <div className="pt-1.5">
                          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                            <div
                              style={{ width: `${Math.round((Math.max(0, a1Profit) / totalProfitAbs) * 100)}%` }}
                              className="bg-indigo-600"
                            />
                            <div
                              style={{ width: `${Math.round((Math.max(0, a2Profit) / totalProfitAbs) * 100)}%` }}
                              className="bg-amber-500"
                            />
                          </div>
                          <div className="mt-1.5 flex items-center justify-between text-[11px]">
                            <span className="font-mono-num text-indigo-800">A1 {formatMoney(a1Profit, currency)}</span>
                            <span className="font-mono-num text-amber-900">A2 {formatMoney(a2Profit, currency)}</span>
                          </div>
                        </div>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Balanced 6-Metric Financial Strip */}
          <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Total Revenue</span>
                <Receipt className="h-3.5 w-3.5 text-slate-400" />
              </div>
              <p className="font-mono-num mt-1.5 text-lg font-bold text-slate-900">
                {formatMoney(headline.salesRevenue, currency)}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                <span className="font-mono-num">{headline.transactionCount}</span> txns ·{' '}
                <span className="font-mono-num">{headline.unitsSold}</span> units
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Gross Profit</span>
                <TrendingUp className="h-3.5 w-3.5 text-teal-600" />
              </div>
              <p className="font-mono-num mt-1.5 text-lg font-bold text-teal-700">
                {formatMoney(headline.grossProfit, currency)}
              </p>
              <p className="mt-0.5 text-xs text-teal-700">
                <span className="font-mono-num">{formatMarginPct(headline.grossProfit, headline.salesRevenue)}</span>{' '}
                margin
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Cost of Goods (COGS)</span>
                <Layers className="h-3.5 w-3.5 text-slate-400" />
              </div>
              <p className="font-mono-num mt-1.5 text-lg font-bold text-slate-900">
                {formatMoney(headline.cogs, currency)}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">Product cost sold</p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Operating Expenses</span>
                <BarChart3 className="h-3.5 w-3.5 text-amber-600" />
              </div>
              <p className="font-mono-num mt-1.5 text-lg font-bold text-amber-800">
                {formatMoney(headline.expenses, currency)}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                {viewMode === 'COMBINED'
                  ? `Includes ${formatMoney(data.sharedExpenses, currency)} shared`
                  : 'Owner-allocated'}
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Stock Cost Value</span>
                <Package className="h-3.5 w-3.5 text-slate-400" />
              </div>
              <p className="font-mono-num mt-1.5 text-lg font-bold text-slate-900">
                {formatMoney(headline.inventoryValue, currency)}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Retail <span className="font-mono-num">{formatMoney(headline.retailValue, currency)}</span>
              </p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>Waiter Outstanding</span>
                <Users className="h-3.5 w-3.5 text-rose-600" />
              </div>
              <p
                className={`font-mono-num mt-1.5 text-lg font-bold ${
                  headline.waiterOutstandingBalance > 0 ? 'text-rose-700' : 'text-slate-900'
                }`}
              >
                {formatMoney(headline.waiterOutstandingBalance, currency)}
              </p>
              <p className="mt-0.5 text-xs text-slate-500">
                Collected <span className="font-mono-num">{formatMoney(headline.waiterCollectedRevenue, currency)}</span>
              </p>
            </div>
          </div>

          {/* Charts Row: Interactive Daily Column Chart (7 cols) + Revenue & Valuation Breakdown (5 cols) */}
          <div className="grid items-stretch gap-5 lg:grid-cols-12">
            {/* Interactive Daily Performance Chart */}
            <section className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-sm font-bold text-slate-900">
                    Daily Performance Trend
                  </h2>
                  <p className="text-xs text-slate-500">
                    {chartMetric === 'REVENUE'
                      ? viewMode === 'COMBINED'
                        ? 'Stacked daily sales across Admin 1 and Admin 2'
                        : `Daily sales revenue for ${viewMode === 'ADMIN_1' ? 'Admin 1' : 'Admin 2'}`
                      : 'Combined daily gross profit earned'}
                  </p>
                </div>

                <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setChartMetric('REVENUE')}
                    className={`min-h-[32px] rounded-md px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                      chartMetric === 'REVENUE'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Sales Split
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartMetric('PROFIT')}
                    className={`min-h-[32px] rounded-md px-2.5 text-xs font-semibold transition-colors whitespace-nowrap ${
                      chartMetric === 'PROFIT'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Gross Profit
                  </button>
                </div>
              </div>

              {visibleTrend.length === 0 ? (
                <div className="flex h-56 items-center justify-center text-xs text-slate-500">
                  Complete sales in this period to inspect daily revenue and profit trends.
                </div>
              ) : (
                <>
                  {/* Legend & Selected Day Detail Strip */}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-slate-50 px-3.5 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-4 text-slate-600">
                      {chartMetric === 'REVENUE' ? (
                        <>
                          {(viewMode === 'COMBINED' || viewMode === 'ADMIN_1') && (
                            <span className="flex items-center gap-1.5">
                              <span className="h-2.5 w-2.5 rounded-xs bg-indigo-600" /> Admin 1
                            </span>
                          )}
                          {(viewMode === 'COMBINED' || viewMode === 'ADMIN_2') && (
                            <span className="flex items-center gap-1.5">
                              <span className="h-2.5 w-2.5 rounded-xs bg-amber-500" /> Admin 2
                            </span>
                          )}
                        </>
                      ) : (
                        <span className="flex items-center gap-1.5">
                          <span className="h-2.5 w-2.5 rounded-xs bg-teal-600" /> Combined Gross Profit
                        </span>
                      )}
                    </div>

                    {activeDaySummary && (
                      <div className="flex flex-wrap items-center gap-3 text-slate-700">
                        <span className="font-mono-num font-semibold text-slate-900">
                          {formatShortDay(activeDaySummary.day)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Sales{' '}
                          <strong className="font-mono-num text-slate-900">
                            {formatMoney(
                              viewMode === 'ADMIN_1'
                                ? activeDaySummary.admin1_sales
                                : viewMode === 'ADMIN_2'
                                  ? activeDaySummary.admin2_sales
                                  : activeDaySummary.total_sales,
                              currency
                            )}
                          </strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          Profit{' '}
                          <strong className="font-mono-num text-teal-700">
                            {formatMoney(activeDaySummary.gross_profit, currency)}
                          </strong>
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Responsive Column Bar Chart */}
                  <div className="mt-4 overflow-x-auto pb-1">
                    <div
                      className="grid min-w-[420px] items-end gap-2 pt-2"
                      style={{
                        gridTemplateColumns: `repeat(${visibleTrend.length}, minmax(28px, 1fr))`,
                      }}
                    >
                      {visibleTrend.map((row) => {
                        const isSelected = activeDaySummary?.day === row.day;
                        const targetVal =
                          chartMetric === 'PROFIT'
                            ? Math.max(0, row.gross_profit)
                            : viewMode === 'ADMIN_1'
                              ? row.admin1_sales
                              : viewMode === 'ADMIN_2'
                                ? row.admin2_sales
                                : row.total_sales;
                        const totalHeightPct = Math.max(4, Math.round((targetVal / maxChartValue) * 100));
                        const a1InnerPct =
                          chartMetric === 'REVENUE' && viewMode === 'COMBINED' && row.total_sales > 0
                            ? Math.round((row.admin1_sales / row.total_sales) * 100)
                            : viewMode === 'ADMIN_1'
                              ? 100
                              : 0;
                        const a2InnerPct =
                          chartMetric === 'REVENUE' && viewMode === 'COMBINED' && row.total_sales > 0
                            ? 100 - a1InnerPct
                            : viewMode === 'ADMIN_2'
                              ? 100
                              : 0;

                        return (
                          <button
                            key={row.day}
                            type="button"
                            onClick={() => setSelectedDay(row.day)}
                            onMouseEnter={() => setSelectedDay(row.day)}
                            className={`group flex flex-col items-center gap-1.5 rounded-lg px-1 py-1.5 transition-colors ${
                              isSelected ? 'bg-slate-100' : 'hover:bg-slate-50'
                            }`}
                          >
                            <div className="flex h-40 w-full max-w-[34px] flex-col justify-end overflow-hidden rounded-md bg-slate-100">
                              {chartMetric === 'PROFIT' ? (
                                <div
                                  style={{ height: `${totalHeightPct}%` }}
                                  className="w-full rounded-t-sm bg-teal-600 transition-all"
                                />
                              ) : (
                                <div
                                  style={{ height: `${totalHeightPct}%` }}
                                  className="flex w-full flex-col justify-end overflow-hidden rounded-t-sm"
                                >
                                  {a2InnerPct > 0 && (
                                    <div style={{ height: `${a2InnerPct}%` }} className="w-full bg-amber-500" />
                                  )}
                                  {a1InnerPct > 0 && (
                                    <div style={{ height: `${a1InnerPct}%` }} className="w-full bg-indigo-600" />
                                  )}
                                </div>
                              )}
                            </div>
                            <span className="font-mono-num text-[10px] font-medium text-slate-600 whitespace-nowrap">
                              {formatShortDay(row.day)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </section>

            {/* Channel Mix, Waiter Accountability & Inventory Buffer Panel */}
            <section className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5 lg:col-span-5">
              <div>
                <h2 className="font-display text-sm font-bold text-slate-900">
                  Channel Mix &amp; Stock Buffer
                </h2>
                <p className="text-xs text-slate-500">
                  POS counter vs waiter collections, plus unsold inventory margin
                </p>

                {/* SVG Donut Ring + Breakdown */}
                {(() => {
                  const posVal = headline.posSalesRevenue;
                  const waiterVal = headline.waiterCollectedRevenue;
                  const totalRev = Math.max(0, posVal + waiterVal);
                  const posPct = totalRev > 0 ? Math.round((posVal / totalRev) * 100) : 0;
                  const waiterPct = totalRev > 0 ? 100 - posPct : 0;
                  const radius = 38;
                  const circumference = 2 * Math.PI * radius;
                  const posStroke = totalRev > 0 ? (posVal / totalRev) * circumference : 0;

                  return (
                    <div className="mt-4 flex flex-wrap items-center gap-5 border-b border-slate-100 pb-5">
                      <div className="relative h-24 w-24 shrink-0">
                        <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90">
                          <circle
                            cx="50"
                            cy="50"
                            r={radius}
                            fill="none"
                            stroke="#E2E8F0"
                            strokeWidth="12"
                          />
                          {totalRev > 0 && (
                            <>
                              <circle
                                cx="50"
                                cy="50"
                                r={radius}
                                fill="none"
                                stroke="#0EA5E9"
                                strokeWidth="12"
                                strokeDasharray={`${circumference} ${circumference}`}
                              />
                              <circle
                                cx="50"
                                cy="50"
                                r={radius}
                                fill="none"
                                stroke="#0F766E"
                                strokeWidth="12"
                                strokeDasharray={`${posStroke} ${circumference}`}
                              />
                            </>
                          )}
                        </svg>
                        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                          <span className="font-mono-num text-sm font-bold text-slate-900">{posPct}%</span>
                          <span className="text-[10px] text-slate-500">POS</span>
                        </div>
                      </div>

                      <div className="min-w-0 flex-1 space-y-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-2 text-slate-600">
                            <span className="h-2.5 w-2.5 rounded-xs bg-teal-700" />
                            <span>POS Counter ({posPct}%)</span>
                          </span>
                          <span className="font-mono-num font-bold text-slate-900">
                            {formatMoney(posVal, currency)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex items-center gap-2 text-slate-600">
                            <span className="h-2.5 w-2.5 rounded-xs bg-sky-500" />
                            <span>Waiter Collected ({waiterPct}%)</span>
                          </span>
                          <span className="font-mono-num font-bold text-slate-900">
                            {formatMoney(waiterVal, currency)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2">
                          <span className="text-slate-500">Waiter Issued (Period)</span>
                          <span className="font-mono-num font-semibold text-slate-800">
                            {formatMoney(headline.waiterIssuedValue, currency)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Inventory Valuation & Potential Markup */}
              <div className="mt-4 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">Inventory Cost Value</span>
                  <span className="font-mono-num font-semibold text-slate-900">
                    {formatMoney(headline.inventoryValue, currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-600">Projected Retail Value</span>
                  <span className="font-mono-num font-semibold text-slate-900">
                    {formatMoney(headline.retailValue, currency)}
                  </span>
                </div>
                <div className="flex items-center justify-between border-t border-slate-100 pt-2.5">
                  <span className="font-medium text-slate-700">Estimated Stock Profit Buffer</span>
                  <span className="font-mono-num font-bold text-teal-700">
                    {formatMoney(Math.max(0, headline.retailValue - headline.inventoryValue), currency)}
                  </span>
                </div>
              </div>
            </section>
          </div>

          {/* Combined Mode: Side-by-Side Admin 1 & Admin 2 Detail + Full Ledger Matrix; Single-Admin Mode: Waiter & Stock Ledger */}
          {viewMode === 'COMBINED' ? (
            <>
              <div className="grid gap-5 lg:grid-cols-2">
                {renderAdminDetailCard(data.admin1, 'Admin 1')}
                {renderAdminDetailCard(data.admin2, 'Admin 2')}
              </div>

              <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-4">
                  <div>
                    <h2 className="font-display text-sm font-bold text-slate-900">
                      Admin 1 vs Admin 2 Financial Comparison Matrix
                    </h2>
                    <p className="text-xs text-slate-500">
                      Period {data.from} to {data.to} · Shared business expenses:{' '}
                      <span className="font-mono-num">{formatMoney(data.sharedExpenses, currency)}</span>
                    </p>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-5 py-3">Financial Metric</th>
                        <th className="px-5 py-3 text-right text-indigo-800">Admin 1</th>
                        <th className="px-5 py-3 text-right text-amber-900">Admin 2</th>
                        <th className="px-5 py-3 text-right text-slate-900">Combined</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs sm:text-sm">
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-5 py-2.5 font-medium text-slate-800">Total Sales Revenue</td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-indigo-800">
                          {formatMoney(data.admin1.salesRevenue, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-amber-900">
                          {formatMoney(data.admin2.salesRevenue, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-bold text-slate-900">
                          {formatMoney(data.combined.salesRevenue, currency)}
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-5 py-2.5 font-medium text-slate-800">POS Counter Sales</td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-slate-700">
                          {formatMoney(data.admin1.posSalesRevenue ?? data.admin1.salesRevenue, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-slate-700">
                          {formatMoney(data.admin2.posSalesRevenue ?? data.admin2.salesRevenue, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-slate-900">
                          {formatMoney(data.combined.posSalesRevenue ?? data.combined.salesRevenue, currency)}
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-5 py-2.5 font-medium text-slate-800">Waiter Collected Revenue</td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-teal-700">
                          {formatMoney(data.admin1.waiterCollectedRevenue ?? 0, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-teal-700">
                          {formatMoney(data.admin2.waiterCollectedRevenue ?? 0, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-teal-800">
                          {formatMoney(data.combined.waiterCollectedRevenue ?? 0, currency)}
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-5 py-2.5 font-medium text-slate-800">Cost of Goods Sold (COGS)</td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-slate-700">
                          {formatMoney(data.admin1.cogs, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-slate-700">
                          {formatMoney(data.admin2.cogs, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-slate-900">
                          {formatMoney(data.combined.cogs, currency)}
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-5 py-2.5 font-medium text-slate-800">Gross Profit</td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-teal-700">
                          {formatMoney(data.admin1.grossProfit, currency)}{' '}
                          <span className="text-[11px] font-normal text-slate-500">
                            ({formatMarginPct(data.admin1.grossProfit, data.admin1.salesRevenue)})
                          </span>
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-teal-700">
                          {formatMoney(data.admin2.grossProfit, currency)}{' '}
                          <span className="text-[11px] font-normal text-slate-500">
                            ({formatMarginPct(data.admin2.grossProfit, data.admin2.salesRevenue)})
                          </span>
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-bold text-teal-800">
                          {formatMoney(data.combined.grossProfit, currency)}{' '}
                          <span className="text-[11px] font-normal text-slate-500">
                            ({formatMarginPct(data.combined.grossProfit, data.combined.salesRevenue)})
                          </span>
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-5 py-2.5 font-medium text-slate-800">Allocated Expenses</td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-slate-700">
                          {formatMoney(data.admin1.expenses, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-slate-700">
                          {formatMoney(data.admin2.expenses, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-slate-900">
                          {formatMoney(data.combined.expenses, currency)}
                        </td>
                      </tr>
                      <tr className="bg-slate-50/90">
                        <td className="px-5 py-3 font-bold text-slate-900">Net Profit (Earnings)</td>
                        <td className="font-mono-num px-5 py-3 text-right font-bold text-slate-900">
                          {formatMoney(data.admin1.netEarnings, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-3 text-right font-bold text-slate-900">
                          {formatMoney(data.admin2.netEarnings, currency)}
                        </td>
                        <td
                          className={`font-mono-num px-5 py-3 text-right font-bold ${
                            data.combined.netEarnings >= 0 ? 'text-teal-800' : 'text-rose-700'
                          }`}
                        >
                          {formatMoney(data.combined.netEarnings, currency)}
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-5 py-2.5 font-medium text-slate-800">Stock Cost / Retail Value</td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-slate-700">
                          {formatMoney(data.admin1.inventoryValue, currency)} /{' '}
                          {formatMoney(data.admin1.retailValue, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-slate-700">
                          {formatMoney(data.admin2.inventoryValue, currency)} /{' '}
                          {formatMoney(data.admin2.retailValue, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-slate-900">
                          {formatMoney(data.combined.inventoryValue, currency)} /{' '}
                          {formatMoney(data.combined.retailValue ?? 0, currency)}
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-5 py-2.5 font-medium text-slate-800">Waiter Outstanding Balances</td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-rose-700">
                          {formatMoney(data.admin1.waiterOutstandingBalance ?? 0, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-rose-700">
                          {formatMoney(data.admin2.waiterOutstandingBalance ?? 0, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-bold text-rose-700">
                          {formatMoney(data.combined.waiterOutstandingBalance ?? 0, currency)}
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/70">
                        <td className="px-5 py-2.5 font-medium text-slate-800">Waiter Approved Returns / Losses</td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-slate-700">
                          {formatMoney(data.admin1.waiterApprovedReturns ?? 0, currency)} /{' '}
                          {formatMoney(data.admin1.waiterApprovedLosses ?? 0, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right text-slate-700">
                          {formatMoney(data.admin2.waiterApprovedReturns ?? 0, currency)} /{' '}
                          {formatMoney(data.admin2.waiterApprovedLosses ?? 0, currency)}
                        </td>
                        <td className="font-mono-num px-5 py-2.5 text-right font-semibold text-slate-900">
                          {formatMoney(data.combined.waiterApprovedReturns ?? 0, currency)} /{' '}
                          {formatMoney(data.combined.waiterApprovedLosses ?? 0, currency)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </section>

              {data.legacyUnallocated.count > 0 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                  <strong>Legacy Unallocated Records:</strong> {data.legacyUnallocated.count} migrated sale(s) totaling{' '}
                  <span className="font-mono-num font-bold">{formatMoney(data.legacyUnallocated.total, currency)}</span>{' '}
                  remain tracked separately until assigned to Admin 1 or Admin 2.
                </div>
              )}
            </>
          ) : (
            activeAdminData && (
              <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
                  <div className="flex items-center gap-2.5">
                    <OwnerTag ownerId={activeAdminData.ownerId} />
                    <h2 className="font-display text-sm font-bold text-slate-900">
                      Waiter Drink Accountability Ledger
                    </h2>
                  </div>
                  <span className="text-xs text-slate-500">
                    Revenue = POS Counter + Waiter Cash-In
                  </span>
                </div>
                <div className="grid grid-cols-2 divide-y divide-slate-100 sm:grid-cols-3 sm:divide-x sm:divide-y-0 lg:grid-cols-6">
                  <div className="px-5 py-4">
                    <p className="text-xs text-slate-500">POS Counter Sales</p>
                    <p className="font-mono-num mt-1 text-sm font-bold text-slate-900">
                      {formatMoney(activeAdminData.posSalesRevenue ?? activeAdminData.salesRevenue, currency)}
                    </p>
                  </div>
                  <div className="px-5 py-4">
                    <p className="text-xs text-slate-500">Waiter Collected</p>
                    <p className="font-mono-num mt-1 text-sm font-bold text-teal-700">
                      {formatMoney(activeAdminData.waiterCollectedRevenue ?? 0, currency)}
                    </p>
                  </div>
                  <div className="px-5 py-4">
                    <p className="text-xs text-slate-500">Issued (Period)</p>
                    <p className="font-mono-num mt-1 text-sm font-bold text-slate-800">
                      {formatMoney(activeAdminData.waiterIssuedValue ?? 0, currency)}
                    </p>
                  </div>
                  <div className="px-5 py-4">
                    <p className="text-xs text-slate-500">Waiter Outstanding</p>
                    <p className="font-mono-num mt-1 text-sm font-bold text-rose-700">
                      {formatMoney(activeAdminData.waiterOutstandingBalance ?? 0, currency)}
                    </p>
                  </div>
                  <div className="px-5 py-4">
                    <p className="text-xs text-slate-500">Approved Returns</p>
                    <p className="font-mono-num mt-1 text-sm font-bold text-slate-700">
                      {formatMoney(activeAdminData.waiterApprovedReturns ?? 0, currency)}
                    </p>
                  </div>
                  <div className="px-5 py-4">
                    <p className="text-xs text-slate-500">Approved Losses</p>
                    <p className="font-mono-num mt-1 text-sm font-bold text-amber-800">
                      {formatMoney(activeAdminData.waiterApprovedLosses ?? 0, currency)}
                    </p>
                  </div>
                </div>
              </section>
            )
          )}

          {/* Actionable Operations Row: Low-Stock Alerts, Product Performance, Recent Receipts */}
          <div className="grid gap-5 lg:grid-cols-3">
            {/* Low-Stock Alerts */}
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-amber-700" />
                  <h2 className="font-display text-sm font-bold text-slate-900">Low-Stock Alerts</h2>
                </div>
                <span className="font-mono-num text-xs font-semibold text-slate-500">
                  {lowStockList.length} item{lowStockList.length === 1 ? '' : 's'}
                </span>
              </div>

              {lowStockList.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  All monitored inventory is above its low-stock threshold.
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {lowStockList.slice(0, 7).map((item) => {
                    const left = item.unit_type === 'CAN_UNIT' ? item.unit_quantity : item.sealed_quantity;
                    const denom = Math.max(1, item.low_stock_threshold * 2);
                    const pct = Math.min(100, Math.round((left / denom) * 100));
                    return (
                      <div key={`${item.owner}-${item.id}`} className="py-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-slate-900">{item.name}</p>
                            <div className="mt-0.5 flex items-center gap-2 text-slate-500">
                              <OwnerTag ownerId={item.owner} />
                              <span>Min {item.low_stock_threshold}</span>
                            </div>
                          </div>
                          <span className="font-mono-num font-bold text-rose-700 whitespace-nowrap">
                            {left} left
                          </span>
                        </div>
                        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            style={{ width: `${pct}%` }}
                            className={`h-full ${left <= 0 ? 'bg-rose-600' : 'bg-amber-500'}`}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Top Selling vs Slow Moving Products */}
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-sm font-bold text-slate-900">Product Velocity</h2>
                <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 p-0.5">
                  <button
                    type="button"
                    onClick={() => setProductRankTab('TOP')}
                    className={`min-h-[30px] rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      productRankTab === 'TOP' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Best Sellers
                  </button>
                  <button
                    type="button"
                    onClick={() => setProductRankTab('SLOW')}
                    className={`min-h-[30px] rounded-md px-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                      productRankTab === 'SLOW' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Slow Moving
                  </button>
                </div>
              </div>

              {productRankTab === 'TOP' ? (
                filteredBestSelling.length === 0 ? (
                  <p className="py-10 text-center text-xs text-slate-500">
                    No product sales recorded in this date range.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {filteredBestSelling.slice(0, 7).map((prod, idx) => (
                      <div
                        key={`${prod.owner_id}-${prod.name}-${idx}`}
                        className="flex items-center justify-between gap-3 py-2.5 text-xs"
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span className="font-mono-num w-5 shrink-0 pt-0.5 text-[11px] font-semibold text-slate-400">
                            {String(idx + 1).padStart(2, '0')}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-slate-900">{prod.name}</p>
                            <div className="mt-0.5 flex items-center gap-2 text-slate-500">
                              {(prod.owner_id === 'ADMIN_1' || prod.owner_id === 'ADMIN_2') && (
                                <OwnerTag ownerId={prod.owner_id} />
                              )}
                              <span className="font-mono-num">{prod.qty_sold} sold</span>
                            </div>
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="font-mono-num font-bold text-slate-900">
                            {formatMoney(prod.revenue, currency)}
                          </p>
                          <p className="font-mono-num text-[11px] text-teal-700">
                            +{formatMoney(prod.profit, currency)}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : filteredSlowMoving.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-500">No slow-moving items flagged.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {filteredSlowMoving.slice(0, 7).map((prod) => (
                    <div
                      key={`${prod.owner_id}-${prod.id}`}
                      className="flex items-center justify-between gap-3 py-2.5 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">{prod.name}</p>
                        <div className="mt-0.5 flex items-center gap-2 text-slate-500">
                          {(prod.owner_id === 'ADMIN_1' || prod.owner_id === 'ADMIN_2') && (
                            <OwnerTag ownerId={prod.owner_id} />
                          )}
                          <span>Stock left: {prod.stock_left}</span>
                        </div>
                      </div>
                      <span className="font-mono-num shrink-0 font-semibold text-slate-600">
                        {prod.qty_sold} sold
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Recent Transactions */}
            <section className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="mb-3 flex items-center justify-between gap-2">
                <h2 className="font-display text-sm font-bold text-slate-900">Recent POS Receipts</h2>
                <span className="font-mono-num text-xs text-slate-500">
                  Latest {Math.min(7, data.recentTransactions.length)}
                </span>
              </div>

              {data.recentTransactions.length === 0 ? (
                <p className="py-10 text-center text-xs text-slate-500">No POS receipts recorded yet.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {data.recentTransactions.slice(0, 7).map((tx) => (
                    <div key={tx.id} className="flex items-center justify-between gap-3 py-2.5 text-xs">
                      <div className="min-w-0">
                        <p className="font-mono-num truncate font-bold text-slate-900">{tx.receipt_number}</p>
                        <p className="mt-0.5 text-slate-500">
                          {formatDateTime(tx.created_at)} · {tx.payment_method}
                        </p>
                        {viewMode === 'COMBINED' && (tx.admin1_total > 0 || tx.admin2_total > 0) && (
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            A1:{' '}
                            <span className="font-mono-num text-indigo-800">
                              {formatMoney(tx.admin1_total, currency)}
                            </span>
                            {' · '}
                            A2:{' '}
                            <span className="font-mono-num text-amber-900">
                              {formatMoney(tx.admin2_total, currency)}
                            </span>
                          </p>
                        )}
                      </div>
                      <div className="shrink-0 text-right">
                        <p className="font-mono-num font-bold text-slate-900">
                          {formatMoney(
                            viewMode === 'COMBINED'
                              ? tx.total_amount
                              : viewMode === 'ADMIN_1'
                                ? tx.admin1_total
                                : tx.admin2_total,
                            currency
                          )}
                        </p>
                        <p
                          className={`text-[11px] font-medium ${
                            tx.status === 'COMPLETED' ? 'text-teal-700' : 'text-rose-700'
                          }`}
                        >
                          {tx.status}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
};
