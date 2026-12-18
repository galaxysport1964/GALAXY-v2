import React, { useEffect, useState } from 'react';
import { Calculator, Clock, Play, Printer, Receipt, RotateCcw, Trash2, X } from 'lucide-react';
import { apiFetch, formatDateTime, formatMoney } from '../lib/api.ts';
import type { AuthUser, CartItem, CashupRecord, SaleRecord, SuspendedOrder } from '../types/pos.ts';
import { OwnerTag } from './OwnerTag.tsx';

interface OrdersAndCashupViewProps {
  user: AuthUser;
  currency: string;
  initialSubTab?: 'SUSPENDED' | 'HISTORY' | 'CASHUP';
  onResumeSuspended: (order: {
    suspendedOrderId: number;
    items: CartItem[];
    discountType: 'NONE' | 'FIXED' | 'PERCENT';
    discountValue: number;
  }) => void;
}

export const OrdersAndCashupView: React.FC<OrdersAndCashupViewProps> = ({
  user,
  currency,
  initialSubTab = 'HISTORY',
  onResumeSuspended,
}) => {
  const isAdmin = user.roleCode === 'ADMIN_1' || user.roleCode === 'ADMIN_2';
  const [subTab, setSubTab] = useState<'SUSPENDED' | 'HISTORY' | 'CASHUP'>(initialSubTab);

  const [suspended, setSuspended] = useState<SuspendedOrder[]>([]);
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [cashups, setCashups] = useState<CashupRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedSale, setSelectedSale] = useState<SaleRecord | null>(null);

  // Void / Refund modal
  const [voidTarget, setVoidTarget] = useState<SaleRecord | null>(null);
  const [voidAction, setVoidAction] = useState<'VOIDED' | 'REFUNDED'>('VOIDED');
  const [voidReason, setVoidReason] = useState('');

  // Cash-up form
  const [shiftDate, setShiftDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [preview, setPreview] = useState<{
    cashSales: number;
    expectedMpesa: number;
    totalSalesCount: number;
    posCashSales?: number;
    waiterCashCollected?: number;
    posMpesaSales?: number;
    waiterMpesaCollected?: number;
  }>({ cashSales: 0, expectedMpesa: 0, totalSalesCount: 0 });
  const [openingCash, setOpeningCash] = useState('0');
  const [actualCash, setActualCash] = useState('');
  const [actualMpesa, setActualMpesa] = useState('');
  const [cashupNotes, setCashupNotes] = useState('');
  const [submittingCashup, setSubmittingCashup] = useState(false);

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const [suspRes, salesRes, cuRes, prevRes] = await Promise.all([
        apiFetch<{ orders: SuspendedOrder[] }>('/api/pos/suspended'),
        apiFetch<{ sales: SaleRecord[] }>('/api/pos/sales?limit=80'),
        apiFetch<{ cashups: CashupRecord[] }>('/api/finance/cashups'),
        apiFetch<{
          cashSales: number;
          expectedMpesa: number;
          totalSalesCount: number;
          posCashSales?: number;
          waiterCashCollected?: number;
          posMpesaSales?: number;
          waiterMpesaCollected?: number;
        }>(`/api/finance/cashup-preview?date=${encodeURIComponent(shiftDate)}`),
      ]);
      setSuspended(suspRes.orders);
      setSales(salesRes.sales);
      setCashups(cuRes.cashups);
      setPreview(prevRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load orders and cash-up data.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [shiftDate]);

  const handleResume = (order: SuspendedOrder) => {
    const items: CartItem[] = order.items.map((it) => ({
      key: it.pour_variant_id ? `${it.product_id}-SHOT-${it.pour_variant_id}` : `${it.product_id}-${it.sale_mode}`,
      productId: it.product_id,
      productName:
        it.sale_mode === 'SHOT' ? `${it.product_name} (${it.shot_size_ml}ml Pour)` : it.product_name,
      ownerId: it.owner_id,
      saleMode: it.sale_mode,
      pourVariantId: it.pour_variant_id ?? null,
      quantity: it.quantity,
      unitPrice: it.unit_price,
      shotSizeMl: it.shot_size_ml,
      bottleSizeMl: 750,
    }));
    onResumeSuspended({
      suspendedOrderId: order.id,
      items,
      discountType: order.discount_type,
      discountValue: order.discount_value,
    });
  };

  const handleCancelSuspended = async (id: number) => {
    try {
      await apiFetch(`/api/pos/suspended/${id}`, { method: 'DELETE' });
      setSuspended((prev) => prev.filter((o) => o.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel order.');
    }
  };

  const handleVoidSale = async () => {
    if (!voidTarget || !voidReason.trim()) return;
    try {
      await apiFetch(`/api/pos/sales/${voidTarget.id}/void`, {
        method: 'POST',
        body: JSON.stringify({ actionType: voidAction, reason: voidReason.trim() }),
      });
      setVoidTarget(null);
      setVoidReason('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not void transaction.');
    }
  };

  const expectedCash = Number((Number(openingCash || 0) + preview.cashSales).toFixed(2));
  const cashDiff = Number((Number(actualCash || 0) - expectedCash).toFixed(2));
  const mpesaDiff = Number((Number(actualMpesa || 0) - preview.expectedMpesa).toFixed(2));

  const handleSubmitCashup = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmittingCashup(true);
    setError(null);
    try {
      await apiFetch('/api/finance/cashups', {
        method: 'POST',
        body: JSON.stringify({
          shiftDate,
          openingCash: Number(openingCash || 0),
          actualCash: Number(actualCash || 0),
          actualMpesa: Number(actualMpesa || 0),
          notes: cashupNotes.trim(),
        }),
      });
      setActualCash('');
      setActualMpesa('');
      setCashupNotes('');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save cash-up.');
    } finally {
      setSubmittingCashup(false);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 pb-24 sm:p-6 lg:pb-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Orders, Receipts &amp; Cash-Up</h1>
          <p className="text-xs text-slate-600">
            Manage suspended orders, inspect receipts, and reconcile shift collections.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-xl bg-slate-200/70 p-1">
          {([
            { id: 'HISTORY', label: 'Transactions' },
            { id: 'SUSPENDED', label: `Suspended (${suspended.length})` },
            { id: 'CASHUP', label: 'Cash-Up' },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                subTab === tab.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}

      {subTab === 'SUSPENDED' && (
        <div className="space-y-3">
          {loading ? (
            <div className="h-32 animate-pulse rounded-2xl border border-slate-200 bg-white" />
          ) : suspended.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
              <Clock className="mx-auto h-9 w-9 text-slate-300" />
              <p className="mt-2 text-sm font-semibold text-slate-800">No suspended orders</p>
              <p className="mt-1 text-xs text-slate-500">
                Suspended orders from any authorised terminal appear here to resume anytime.
              </p>
            </div>
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              {suspended.map((order) => {
                const orderTotal = order.items.reduce((acc, i) => acc + i.unit_price * i.quantity, 0);
                return (
                  <div
                    key={order.id}
                    className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold text-slate-900">{order.order_label}</h3>
                          <p className="text-xs text-slate-500">
                            {order.cashier_name} · {formatDateTime(order.created_at)}
                          </p>
                        </div>
                        <span className="font-mono-num text-sm font-bold text-slate-900">
                          {formatMoney(orderTotal, currency)}
                        </span>
                      </div>

                      <div className="mt-3 space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-600">
                        {order.items.map((it) => (
                          <div key={it.id} className="flex justify-between">
                            <span>
                              {it.quantity} × {it.product_name} ({it.owner_id === 'ADMIN_1' ? 'A1' : 'A2'})
                            </span>
                            <span className="font-mono-num">{formatMoney(it.unit_price * it.quantity, currency)}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="mt-4 flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleResume(order)}
                        className="flex min-h-[42px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Resume in POS</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCancelSuspended(order.id)}
                        className="flex min-h-[42px] items-center justify-center rounded-xl border border-slate-300 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                        aria-label="Cancel suspended order"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {subTab === 'HISTORY' && (
        <div className="space-y-3">
          {loading ? (
            <div className="h-44 animate-pulse rounded-2xl border border-slate-200 bg-white" />
          ) : sales.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
              <Receipt className="mx-auto h-9 w-9 text-slate-300" />
              <p className="mt-2 text-sm font-semibold text-slate-800">No transactions yet</p>
              <p className="mt-1 text-xs text-slate-500">Completed sales will appear here with full A1/A2 attribution.</p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {sales.map((sale) => (
                <div
                  key={sale.id}
                  className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-center"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono-num text-sm font-bold text-slate-900">{sale.receipt_number}</span>
                      <span className="text-xs text-slate-500">
                        {formatDateTime(sale.created_at)} · {sale.cashier_name || 'Staff'} · {sale.payment_method}
                      </span>
                      {sale.status !== 'COMPLETED' && (
                        <span className="rounded-md border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-800">
                          {sale.status}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                      <span>Admin 1: <strong className="font-mono-num">{formatMoney(sale.admin1_total, currency)}</strong></span>
                      <span>Admin 2: <strong className="font-mono-num">{formatMoney(sale.admin2_total, currency)}</strong></span>
                      {sale.unallocated_total > 0 && (
                        <span className="text-rose-700">
                          Unallocated: <strong className="font-mono-num">{formatMoney(sale.unallocated_total, currency)}</strong>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 sm:justify-end">
                    <span className="font-mono-num text-base font-bold text-slate-900">
                      {formatMoney(sale.total_amount, currency)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedSale(sale)}
                      className="min-h-[40px] rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                    >
                      Receipt
                    </button>
                    {isAdmin && sale.status === 'COMPLETED' && (
                      <button
                        type="button"
                        onClick={() => {
                          setVoidTarget(sale);
                          setVoidAction('VOIDED');
                          setVoidReason('');
                        }}
                        className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-rose-200 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        <span>Void</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'CASHUP' && (
        <div className="grid gap-5 lg:grid-cols-[400px_1fr]">
          <form onSubmit={handleSubmitCashup} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-center gap-2">
              <Calculator className="h-4 w-4 text-teal-700" />
              <h2 className="text-sm font-bold text-slate-900">Close Shift / Cash-Up</h2>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">Shift Date</label>
              <input
                type="date"
                value={shiftDate}
                onChange={(e) => setShiftDate(e.target.value)}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>

            <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
              <div className="flex justify-between text-slate-600">
                <span>Completed Sales ({shiftDate})</span>
                <span className="font-mono-num font-semibold text-slate-900">{preview.totalSalesCount}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Cash Sales</span>
                <span className="font-mono-num font-semibold text-slate-900">
                  {formatMoney(preview.cashSales, currency)}
                </span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Expected Cash (Open + POS + Waiter)</span>
                <span className="font-mono-num font-bold text-slate-900">{formatMoney(expectedCash, currency)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Expected M-Pesa (POS + Waiter)</span>
                <span className="font-mono-num font-bold text-slate-900">
                  {formatMoney(preview.expectedMpesa, currency)}
                </span>
              </div>
              {((preview.waiterCashCollected ?? 0) > 0 || (preview.waiterMpesaCollected ?? 0) > 0) && (
                <div className="border-t border-slate-200 pt-1 text-[11px] text-slate-500">
                  Waiter collections included: Cash{' '}
                  <span className="font-mono-num">{formatMoney(preview.waiterCashCollected ?? 0, currency)}</span> · M-Pesa{' '}
                  <span className="font-mono-num">{formatMoney(preview.waiterMpesaCollected ?? 0, currency)}</span>
                </div>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Opening Float Cash ({currency})</label>
                <input
                  type="number"
                  min="0"
                  required
                  value={openingCash}
                  onChange={(e) => setOpeningCash(e.target.value)}
                  className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Actual Counted Cash ({currency})</label>
                <input
                  type="number"
                  min="0"
                  required
                  value={actualCash}
                  onChange={(e) => setActualCash(e.target.value)}
                  placeholder="Enter physical cash counted"
                  className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Actual M-Pesa Total ({currency})</label>
                <input
                  type="number"
                  min="0"
                  required
                  value={actualMpesa}
                  onChange={(e) => setActualMpesa(e.target.value)}
                  placeholder="Enter M-Pesa statement total"
                  className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>

            {(actualCash !== '' || actualMpesa !== '') && (
              <div className="space-y-1 rounded-xl border border-slate-200 p-3 text-xs">
                <div className="flex justify-between">
                  <span>Cash Variance</span>
                  <span className={`font-mono-num font-bold ${cashDiff < 0 ? 'text-rose-700' : 'text-teal-700'}`}>
                    {cashDiff >= 0 ? '+' : ''}
                    {formatMoney(cashDiff, currency)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>M-Pesa Variance</span>
                  <span className={`font-mono-num font-bold ${mpesaDiff < 0 ? 'text-rose-700' : 'text-teal-700'}`}>
                    {mpesaDiff >= 0 ? '+' : ''}
                    {formatMoney(mpesaDiff, currency)}
                  </span>
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700">Shift Notes</label>
              <textarea
                rows={2}
                value={cashupNotes}
                onChange={(e) => setCashupNotes(e.target.value)}
                placeholder="Optional note on variances or handover..."
                className="mt-1 w-full rounded-xl border border-slate-300 p-3 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={submittingCashup}
              className="min-h-[48px] w-full rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-60"
            >
              {submittingCashup ? 'Submitting Cash-Up...' : 'Submit Cash-Up Report'}
            </button>
          </form>

          <div className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900">Previous Cash-Up Reports</h2>
            {cashups.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                No cash-up reports submitted yet.
              </div>
            ) : (
              cashups.map((cu) => (
                <div key={cu.id} className="rounded-2xl border border-slate-200 bg-white p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        Shift {cu.shift_date} · {cu.cashier_name}
                      </p>
                      <p className="text-xs text-slate-500">
                        {cu.total_sales_count} transactions · Submitted {formatDateTime(cu.created_at)}
                      </p>
                    </div>
                    <div className="text-right text-xs">
                      <p className={cu.cash_difference < 0 ? 'font-bold text-rose-700' : 'font-semibold text-teal-700'}>
                        Cash Diff: <span className="font-mono-num">{formatMoney(cu.cash_difference, currency)}</span>
                      </p>
                      <p className={cu.mpesa_difference < 0 ? 'font-bold text-rose-700' : 'font-semibold text-teal-700'}>
                        M-Pesa Diff: <span className="font-mono-num">{formatMoney(cu.mpesa_difference, currency)}</span>
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-2 border-t border-slate-100 pt-2.5 text-xs text-slate-600 sm:grid-cols-4">
                    <div>
                      <span className="block text-[11px] text-slate-400">Opening</span>
                      <span className="font-mono-num font-semibold text-slate-800">{formatMoney(cu.opening_cash, currency)}</span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-400">Expected Cash</span>
                      <span className="font-mono-num font-semibold text-slate-800">{formatMoney(cu.expected_cash, currency)}</span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-400">Actual Cash</span>
                      <span className="font-mono-num font-semibold text-slate-800">{formatMoney(cu.actual_cash, currency)}</span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-400">Actual M-Pesa</span>
                      <span className="font-mono-num font-semibold text-slate-800">{formatMoney(cu.actual_mpesa, currency)}</span>
                    </div>
                  </div>
                  {cu.notes && <p className="mt-2 text-xs text-slate-500">Note: {cu.notes}</p>}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Receipt Inspection Modal */}
      {selectedSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">{selectedSale.receipt_number}</h3>
                <p className="text-xs text-slate-500">
                  {formatDateTime(selectedSale.created_at)} · {selectedSale.payment_method}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedSale(null)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="my-4 space-y-2 border-b border-slate-200 pb-4">
              {(selectedSale.items ?? []).map((it) => (
                <div key={it.id} className="flex items-start justify-between gap-2 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {it.quantity} × {it.product_name_snapshot}
                    </p>
                    <OwnerTag ownerId={it.owner_id_snapshot} />
                  </div>
                  <span className="font-mono-num font-semibold text-slate-900">
                    {formatMoney(it.line_total, currency)}
                  </span>
                </div>
              ))}
            </div>
            <div className="space-y-1 text-xs text-slate-600">
              <div className="flex justify-between font-bold text-slate-900">
                <span>Total</span>
                <span className="font-mono-num">{formatMoney(selectedSale.total_amount, currency)}</span>
              </div>
              <div className="flex justify-between">
                <span>Admin 1 Attribution</span>
                <span className="font-mono-num">{formatMoney(selectedSale.admin1_total, currency)}</span>
              </div>
              <div className="flex justify-between">
                <span>Admin 2 Attribution</span>
                <span className="font-mono-num">{formatMoney(selectedSale.admin2_total, currency)}</span>
              </div>
            </div>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 text-xs font-semibold text-slate-800"
              >
                <Printer className="h-4 w-4" />
                <span>Print</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedSale(null)}
                className="min-h-[44px] flex-1 rounded-xl bg-slate-900 text-xs font-semibold text-white"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Void / Refund Confirmation Modal */}
      {voidTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">Reverse Transaction {voidTarget.receipt_number}</h3>
            <p className="mt-1 text-xs text-slate-600">
              Stock quantities will be restored to Admin 1 &amp; Admin 2 inventories and recorded in the audit trail.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {(['VOIDED', 'REFUNDED'] as const).map((act) => (
                <button
                  key={act}
                  type="button"
                  onClick={() => setVoidAction(act)}
                  className={`min-h-[40px] rounded-xl border text-xs font-semibold ${
                    voidAction === act
                      ? 'border-rose-700 bg-rose-50 text-rose-800'
                      : 'border-slate-200 text-slate-600'
                  }`}
                >
                  {act === 'VOIDED' ? 'Void Sale' : 'Refund Sale'}
                </button>
              ))}
            </div>
            <input
              type="text"
              required
              value={voidReason}
              onChange={(e) => setVoidReason(e.target.value)}
              placeholder="Mandatory reason (e.g. Wrong item entered)"
              className="mt-3 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
            />
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setVoidTarget(null)}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!voidReason.trim()}
                onClick={handleVoidSale}
                className="min-h-[44px] flex-1 rounded-xl bg-rose-700 text-xs font-semibold text-white disabled:opacity-50"
              >
                Confirm {voidAction === 'VOIDED' ? 'Void' : 'Refund'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
