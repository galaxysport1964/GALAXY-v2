import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Minus,
  PauseCircle,
  Plus,
  Printer,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  UserCheck,
  Wine,
  X,
} from 'lucide-react';
import {
  apiFetch,
  formatDateTime,
  formatMoney,
  getOfflineQueue,
  saveOfflineQueue,
} from '../lib/api.ts';
import { useOnlineStatus } from '../hooks/usePWAInstall.ts';
import type {
  BusinessSettings,
  CartItem,
  CatalogProduct,
  Category,
  OfflineSaleQueueItem,
  PourVariant,
  SaleMode,
  SaleRecord,
  WaiterIssuanceRecord,
  WaiterProfile,
} from '../types/pos.ts';

interface PosTerminalProps {
  currency: string;
  resumedCart?: {
    suspendedOrderId: number;
    items: CartItem[];
    discountType: 'NONE' | 'FIXED' | 'PERCENT';
    discountValue: number;
  } | null;
  onClearResumed: () => void;
}

export const PosTerminal: React.FC<PosTerminalProps> = ({
  currency,
  resumedCart,
  onClearResumed,
}) => {
  const isOnline = useOnlineStatus();
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [waiters, setWaiters] = useState<WaiterProfile[]>([]);
  const [settings, setSettings] = useState<BusinessSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('ALL');

  // Cart & Fulfillment Mode ('SALE' = complete POS payment, 'WAITER' = issue drinks to waiter)
  const [cart, setCart] = useState<CartItem[]>([]);
  const [fulfillmentMode, setFulfillmentMode] = useState<'SALE' | 'WAITER'>('SALE');
  const [selectedWaiterId, setSelectedWaiterId] = useState<string>('');
  const [waiterIssueNotes, setWaiterIssueNotes] = useState<string>('');
  const [suspendedOrderId, setSuspendedOrderId] = useState<number | null>(null);
  const [discountType, setDiscountType] = useState<'NONE' | 'FIXED' | 'PERCENT'>('NONE');
  const [discountValue, setDiscountValue] = useState<string>('');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'MPESA' | 'SPLIT'>('CASH');
  const [cashAmount, setCashAmount] = useState<string>('');
  const [mpesaAmount, setMpesaAmount] = useState<string>('');
  const [mpesaReference, setMpesaReference] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  // Mobile bottom sheet cart
  const [mobileCartOpen, setMobileCartOpen] = useState(false);

  // Suspend order modal
  const [suspendModalOpen, setSuspendModalOpen] = useState(false);
  const [suspendLabel, setSuspendLabel] = useState('');

  // Completed Receipt / Issuance Slips
  const [receiptSale, setReceiptSale] = useState<SaleRecord | null>(null);
  const [issuedReceipt, setIssuedReceipt] = useState<{
    issuance: WaiterIssuanceRecord;
    waiterName: string;
    waiterCode: string;
  } | null>(null);

  // Offline Queue
  const [offlineQueue, setOfflineQueue] = useState<OfflineSaleQueueItem[]>(() =>
    getOfflineQueue<OfflineSaleQueueItem>()
  );
  const [syncingQueue, setSyncingQueue] = useState(false);

  const loadCatalog = async () => {
    setLoading(true);
    setError(null);
    try {
      const [catRes, catListRes, waiterRes] = await Promise.all([
        apiFetch<{ products: CatalogProduct[]; settings: BusinessSettings }>('/api/pos/catalog'),
        apiFetch<{ categories: Category[] }>('/api/inventory/categories'),
        apiFetch<{ waiters: WaiterProfile[] }>('/api/waiters?activeOnly=true').catch(() => ({ waiters: [] })),
      ]);
      setProducts(catRes.products);
      setSettings(catRes.settings);
      setCategories(catListRes.categories);
      setWaiters(waiterRes.waiters);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load product catalog.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCatalog();
  }, []);

  useEffect(() => {
    if (resumedCart) {
      setCart(resumedCart.items);
      setSuspendedOrderId(resumedCart.suspendedOrderId);
      setDiscountType(resumedCart.discountType);
      setDiscountValue(resumedCart.discountValue > 0 ? String(resumedCart.discountValue) : '');
      setMobileCartOpen(true);
      onClearResumed();
    }
  }, [resumedCart, onClearResumed]);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2800);
  };

  const syncOfflineTransactions = async () => {
    if (!isOnline || offlineQueue.length === 0 || syncingQueue) return;
    setSyncingQueue(true);
    const remaining: OfflineSaleQueueItem[] = [];
    let syncedCount = 0;

    for (const queued of offlineQueue) {
      try {
        await apiFetch('/api/pos/checkout', {
          method: 'POST',
          body: JSON.stringify(queued.payload),
        });
        syncedCount += 1;
      } catch {
        remaining.push(queued);
      }
    }

    saveOfflineQueue(remaining);
    setOfflineQueue(remaining);
    setSyncingQueue(false);
    if (syncedCount > 0) {
      showToast(`Synchronized ${syncedCount} queued sale${syncedCount > 1 ? 's' : ''}.`);
      void loadCatalog();
    }
  };

  useEffect(() => {
    if (isOnline && offlineQueue.length > 0) {
      void syncOfflineTransactions();
    }
  }, [isOnline]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategory !== 'ALL' && String(p.category_id ?? '') !== selectedCategory) return false;
      if (q && !p.name.toLowerCase().includes(q) && !(p.sku ?? '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [products, search, selectedCategory]);

  const addToCart = (product: CatalogProduct, saleMode: SaleMode, pourVariant?: PourVariant) => {
    const unitPrice =
      saleMode === 'SHOT'
        ? (pourVariant ? pourVariant.selling_price : product.shot_selling_price)
        : product.selling_price;
    const pourVariantId = saleMode === 'SHOT' && pourVariant ? pourVariant.id : null;
    const pourMl = saleMode === 'SHOT' ? (pourVariant ? pourVariant.volume_ml : product.shot_size_ml) : 0;
    const key = pourVariantId ? `${product.id}-SHOT-${pourVariantId}` : `${product.id}-${saleMode}`;
    const displayName =
      saleMode === 'SHOT'
        ? pourVariant
          ? `${product.name} (${pourVariant.label} ${pourVariant.volume_ml}ml)`
          : `${product.name} (${product.shot_size_ml}ml Shot)`
        : product.name;

    setCart((prev) => {
      const existing = prev.find((c) => c.key === key);
      if (existing) {
        return prev.map((c) => (c.key === key ? { ...c, quantity: c.quantity + 1 } : c));
      }
      return [
        ...prev,
        {
          key,
          productId: product.id,
          productName: displayName,
          ownerId: product.owner_id,
          saleMode,
          pourVariantId,
          quantity: 1,
          unitPrice,
          shotSizeMl: pourMl,
          bottleSizeMl: product.bottle_size_ml,
        },
      ];
    });
    showToast(`Added ${displayName}`);
  };

  const updateCartQty = (key: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => (item.key === key ? { ...item, quantity: item.quantity + delta } : item))
        .filter((item) => item.quantity > 0)
    );
  };

  const totals = useMemo(() => {
    const subtotal = cart.reduce((acc, item) => acc + item.unitPrice * item.quantity, 0);
    const effectiveDiscountType = fulfillmentMode === 'WAITER' ? 'NONE' : discountType;
    const dVal = Math.max(0, Number(discountValue || 0));
    let discountAmount = 0;
    if (effectiveDiscountType === 'PERCENT') {
      discountAmount = Math.min(subtotal, (subtotal * Math.min(100, dVal)) / 100);
    } else if (effectiveDiscountType === 'FIXED') {
      discountAmount = Math.min(subtotal, dVal);
    }
    const net = Math.max(0, subtotal - discountAmount);
    const taxRate =
      fulfillmentMode === 'SALE' && settings?.tax_enabled ? (settings.tax_rate_percent || 0) / 100 : 0;
    const taxAmount = Number((net * taxRate).toFixed(2));
    const total = Number((net + taxAmount).toFixed(2));
    const totalQty = cart.reduce((acc, i) => acc + i.quantity, 0);
    return {
      subtotal: Number(subtotal.toFixed(2)),
      discountAmount: Number(discountAmount.toFixed(2)),
      taxAmount,
      total,
      totalQty,
    };
  }, [cart, discountType, discountValue, settings, fulfillmentMode]);

  const parsedCash = Number(cashAmount || 0);
  const parsedMpesa =
    paymentMethod === 'MPESA' ? (mpesaAmount ? Number(mpesaAmount) : totals.total) : Number(mpesaAmount || 0);
  const amountReceived =
    paymentMethod === 'CASH'
      ? parsedCash
      : paymentMethod === 'MPESA'
        ? parsedMpesa
        : parsedCash + parsedMpesa;
  const changeDue = Math.max(0, Number((amountReceived - totals.total).toFixed(2)));
  const splitRemaining = Math.max(0, Number((totals.total - parsedCash - parsedMpesa).toFixed(2)));

  const handleCheckout = async () => {
    if (cart.length === 0) return;
    setError(null);

    if (fulfillmentMode === 'WAITER') {
      const wId = Number(selectedWaiterId);
      if (!wId) {
        setError('Please select a registered waiter to issue these drinks.');
        return;
      }
      if (!isOnline) {
        setError('Issuing drinks to a waiter requires an active server connection.');
        return;
      }
      setSubmitting(true);
      try {
        const res = await apiFetch<{ issuance: WaiterIssuanceRecord }>('/api/waiters/issuances', {
          method: 'POST',
          body: JSON.stringify({
            clientTxId: crypto.randomUUID(),
            waiterId: wId,
            items: cart.map((c) => ({
              productId: c.productId,
              saleMode: c.saleMode,
              pourVariantId: c.pourVariantId ?? null,
              quantity: c.quantity,
            })),
            notes: waiterIssueNotes.trim() || undefined,
            suspendedOrderId,
          }),
        });
        const w = waiters.find((x) => x.id === wId);
        setIssuedReceipt({
          issuance: res.issuance,
          waiterName: w?.full_name ?? 'Waiter',
          waiterCode: w?.waiter_code ?? '',
        });
        setCart([]);
        setWaiterIssueNotes('');
        setSelectedWaiterId('');
        setDiscountType('NONE');
        setDiscountValue('');
        setSuspendedOrderId(null);
        setMobileCartOpen(false);
        await loadCatalog();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to issue drinks to waiter.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (paymentMethod === 'CASH' && parsedCash < totals.total) {
      setError(`Cash received must be at least ${formatMoney(totals.total, currency)}.`);
      return;
    }
    if (paymentMethod === 'SPLIT' && parsedCash + parsedMpesa < totals.total) {
      setError(`Combined Cash + M-Pesa must equal at least ${formatMoney(totals.total, currency)}.`);
      return;
    }

    const clientTxId = crypto.randomUUID();
    const payload = {
      clientTxId,
      items: cart.map((c) => ({
        productId: c.productId,
        saleMode: c.saleMode,
        pourVariantId: c.pourVariantId ?? null,
        quantity: c.quantity,
      })),
      discountType,
      discountValue: Number(discountValue || 0),
      paymentMethod,
      cashAmount: paymentMethod === 'MPESA' ? 0 : parsedCash,
      mpesaAmount: paymentMethod === 'CASH' ? 0 : parsedMpesa,
      mpesaReference: mpesaReference.trim(),
      suspendedOrderId,
    };

    if (!isOnline) {
      const queued: OfflineSaleQueueItem = {
        clientTxId,
        createdAt: new Date().toISOString(),
        totalAmount: totals.total,
        payload,
      };
      const updatedQueue = [...offlineQueue, queued];
      saveOfflineQueue(updatedQueue);
      setOfflineQueue(updatedQueue);
      setCart([]);
      setCashAmount('');
      setMpesaAmount('');
      setMpesaReference('');
      setDiscountType('NONE');
      setDiscountValue('');
      setSuspendedOrderId(null);
      setMobileCartOpen(false);
      showToast('Offline: Sale placed in sync queue (pending server confirmation).');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiFetch<{ sale: SaleRecord; items: SaleRecord['items'] }>('/api/pos/checkout', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setReceiptSale({ ...res.sale, items: res.items });
      setCart([]);
      setCashAmount('');
      setMpesaAmount('');
      setMpesaReference('');
      setDiscountType('NONE');
      setDiscountValue('');
      setSuspendedOrderId(null);
      setMobileCartOpen(false);
      await loadCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Checkout failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSuspendOrder = async () => {
    if (cart.length === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiFetch('/api/pos/suspended', {
        method: 'POST',
        body: JSON.stringify({
          orderLabel: suspendLabel.trim() || `Order ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`,
          discountType,
          discountValue: Number(discountValue || 0),
          items: cart.map((c) => ({
            productId: c.productId,
            saleMode: c.saleMode,
            pourVariantId: c.pourVariantId ?? null,
            quantity: c.quantity,
            unitPrice: c.unitPrice,
          })),
        }),
      });
      setCart([]);
      setSuspendLabel('');
      setSuspendModalOpen(false);
      setMobileCartOpen(false);
      setDiscountType('NONE');
      setDiscountValue('');
      showToast('Order suspended and saved across authorised devices.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to suspend order.');
    } finally {
      setSubmitting(false);
    }
  };

  const renderCartPanel = () => (
    <div className="flex h-full flex-col bg-white">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <div>
          <h2 className="text-base font-bold text-slate-900">Current Order</h2>
          <p className="text-xs text-slate-500">
            {totals.totalQty} item{totals.totalQty === 1 ? '' : 's'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {cart.length > 0 && (
            <button
              type="button"
              onClick={() => setSuspendModalOpen(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <PauseCircle className="h-3.5 w-3.5" />
              <span>Suspend</span>
            </button>
          )}
          {mobileCartOpen && (
            <button
              type="button"
              onClick={() => setMobileCartOpen(false)}
              className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 lg:hidden"
              aria-label="Close cart"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>
      </div>

      {/* Cart Items */}
      <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3">
        {cart.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center">
            <ShoppingBag className="h-10 w-10 text-slate-300" />
            <p className="mt-3 text-sm font-semibold text-slate-700">Cart is empty</p>
            <p className="mt-1 max-w-[220px] text-xs text-slate-500">
              Tap drinks from the catalogue to start an order.
            </p>
          </div>
        ) : (
          cart.map((item) => (
            <div
              key={item.key}
              className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="truncate text-sm font-semibold text-slate-900">{item.productName}</p>
                </div>
                <div className="mt-1 flex items-center gap-2 text-xs text-slate-600">
                  <span className="font-mono-num">{formatMoney(item.unitPrice, currency)}</span>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => updateCartQty(item.key, -1)}
                  className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                  aria-label={`Decrease ${item.productName}`}
                >
                  {item.quantity === 1 ? <Trash2 className="h-4 w-4 text-rose-600" /> : <Minus className="h-4 w-4" />}
                </button>
                <span className="font-mono-num w-7 text-center text-sm font-bold text-slate-900">
                  {item.quantity}
                </span>
                <button
                  type="button"
                  onClick={() => updateCartQty(item.key, 1)}
                  className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
                  aria-label={`Increase ${item.productName}`}
                >
                  <Plus className="h-4 w-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Fulfillment, Discount & Payment */}
      {cart.length > 0 && (
        <div className="space-y-3 border-t border-slate-200 bg-slate-50/70 px-4 py-3">
          {error && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              {error}
            </div>
          )}

          {/* Fulfillment Switch: Complete Sale vs Issue to Waiter */}
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-200/80 p-1">
            <button
              type="button"
              onClick={() => {
                setFulfillmentMode('SALE');
                setError(null);
              }}
              className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold transition-colors ${
                fulfillmentMode === 'SALE' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Complete Sale
            </button>
            <button
              type="button"
              onClick={() => {
                setFulfillmentMode('WAITER');
                setError(null);
              }}
              className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold transition-colors ${
                fulfillmentMode === 'WAITER' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Issue to Waiter
            </button>
          </div>

          {fulfillmentMode === 'SALE' && (
            <div className="grid grid-cols-[1fr_110px] gap-2">
              <select
                aria-label="Discount type"
                value={discountType}
                onChange={(e) => setDiscountType(e.target.value as 'NONE' | 'FIXED' | 'PERCENT')}
                className="min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700"
              >
                <option value="NONE">No Discount</option>
                <option value="FIXED">Fixed Discount ({currency})</option>
                <option value="PERCENT">Percent Discount (%)</option>
              </select>
              <input
                type="number"
                min="0"
                disabled={discountType === 'NONE'}
                value={discountValue}
                onChange={(e) => setDiscountValue(e.target.value)}
                placeholder={discountType === 'PERCENT' ? '%' : 'Amount'}
                className="font-mono-num min-h-[40px] rounded-lg border border-slate-300 bg-white px-2.5 text-xs disabled:bg-slate-100"
              />
            </div>
          )}

          {/* Totals & Owner Attribution */}
          <div className="space-y-1 text-xs text-slate-600">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span className="font-mono-num">{formatMoney(totals.subtotal, currency)}</span>
            </div>
            {totals.discountAmount > 0 && (
              <div className="flex justify-between text-teal-700">
                <span>Discount</span>
                <span className="font-mono-num">- {formatMoney(totals.discountAmount, currency)}</span>
              </div>
            )}
            {totals.taxAmount > 0 && (
              <div className="flex justify-between">
                <span>Tax ({settings?.tax_rate_percent}%)</span>
                <span className="font-mono-num">{formatMoney(totals.taxAmount, currency)}</span>
              </div>
            )}
            <div className="flex justify-between border-t border-slate-200 pt-1.5 text-sm font-bold text-slate-900">
              <span>{fulfillmentMode === 'WAITER' ? 'Issuance Value' : 'Total Due'}</span>
              <span className="font-mono-num">{formatMoney(totals.total, currency)}</span>
            </div>
          </div>

          {fulfillmentMode === 'WAITER' ? (
            <div className="space-y-2.5">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Select Registered Waiter</label>
                {waiters.length === 0 ? (
                  <p className="mt-1 rounded-xl border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900">
                    No active waiters registered yet. Ask an Administrator to register waiters in the Waiters tab.
                  </p>
                ) : (
                  <select
                    aria-label="Select waiter"
                    value={selectedWaiterId}
                    onChange={(e) => setSelectedWaiterId(e.target.value)}
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800"
                  >
                    <option value="">Choose waiter...</option>
                    {waiters.map((w) => (
                      <option key={w.id} value={String(w.id)}>
                        {w.full_name} ({w.waiter_code}) — Bal {formatMoney(w.summary.outstandingBalance, currency)}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <input
                type="text"
                value={waiterIssueNotes}
                onChange={(e) => setWaiterIssueNotes(e.target.value)}
                placeholder="Optional note (e.g. Table 5 / Lounge)"
                className="min-h-[40px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
              />
              <button
                type="button"
                disabled={submitting || !selectedWaiterId}
                onClick={handleCheckout}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-slate-800 disabled:opacity-50"
              >
                <UserCheck className="h-4 w-4" />
                <span>
                  {submitting
                    ? 'Issuing to Waiter...'
                    : `Issue to Waiter · ${formatMoney(totals.total, currency)}`}
                </span>
              </button>
            </div>
          ) : (
            <>
              {/* Payment Method Selector: Cash, M-Pesa, or Both */}
              <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-slate-200/70 p-1">
                {([
                  { id: 'CASH', label: 'Cash' },
                  { id: 'MPESA', label: 'M-Pesa' },
                  { id: 'SPLIT', label: 'Both (Cash+M-Pesa)' },
                ] as const).map((method) => (
                  <button
                    key={method.id}
                    type="button"
                    onClick={() => setPaymentMethod(method.id)}
                    className={`min-h-[38px] rounded-lg px-1.5 text-[11px] font-semibold transition-colors ${
                      paymentMethod === method.id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {method.label}
                  </button>
                ))}
              </div>

              {(paymentMethod === 'CASH' || paymentMethod === 'SPLIT') && (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      min="0"
                      value={cashAmount}
                      onChange={(e) => setCashAmount(e.target.value)}
                      placeholder={paymentMethod === 'SPLIT' ? `Cash part (${currency})` : `Cash received (${currency})`}
                      className="font-mono-num min-h-[44px] flex-1 rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (paymentMethod === 'SPLIT') {
                          const rest = Math.max(0, Number((totals.total - parsedCash).toFixed(2)));
                          setMpesaAmount(String(rest));
                        } else {
                          setCashAmount(String(totals.total));
                        }
                      }}
                      className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                    >
                      {paymentMethod === 'SPLIT' ? 'Rest M-Pesa' : 'Exact'}
                    </button>
                  </div>
                  {paymentMethod === 'SPLIT' && splitRemaining > 0 && (
                    <p className="font-mono-num text-[11px] text-amber-800">
                      Remaining to allocate: {formatMoney(splitRemaining, currency)}
                    </p>
                  )}
                  {amountReceived >= totals.total && (
                    <div className="flex justify-between text-xs font-semibold text-teal-800">
                      <span>Change to Give</span>
                      <span className="font-mono-num">{formatMoney(changeDue, currency)}</span>
                    </div>
                  )}
                </div>
              )}

              {(paymentMethod === 'MPESA' || paymentMethod === 'SPLIT') && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {paymentMethod === 'SPLIT' && (
                    <input
                      type="number"
                      min="0"
                      value={mpesaAmount}
                      onChange={(e) => setMpesaAmount(e.target.value)}
                      placeholder="M-Pesa part"
                      className="font-mono-num min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm"
                    />
                  )}
                  <input
                    type="text"
                    value={mpesaReference}
                    onChange={(e) => setMpesaReference(e.target.value)}
                    placeholder="M-Pesa Code (optional)"
                    className={`min-h-[42px] rounded-xl border border-slate-300 bg-white px-3 text-sm uppercase ${
                      paymentMethod === 'MPESA' ? 'sm:col-span-2' : ''
                    }`}
                  />
                </div>
              )}

              <button
                type="button"
                disabled={submitting}
                onClick={handleCheckout}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-3 text-sm font-bold text-white transition-colors hover:bg-teal-800 disabled:opacity-60"
              >
                <CreditCard className="h-4 w-4" />
                <span>
                  {submitting
                    ? 'Processing Sale...'
                    : isOnline
                      ? `Complete Sale · ${formatMoney(totals.total, currency)}`
                      : `Queue Sale Offline · ${formatMoney(totals.total, currency)}`}
                </span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex h-full flex-col lg:grid lg:grid-cols-[1fr_390px] xl:grid-cols-[1fr_430px]">
      {/* Left: Combined Catalog */}
      <div className="flex flex-col overflow-hidden pb-24 lg:pb-0">
        {/* Search & Filter Toolbar */}
        <div className="space-y-3 border-b border-slate-200 bg-white px-4 py-3 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search drinks, bottles, SKU..."
                className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-slate-50 pr-3 pl-10 text-sm text-slate-900 focus:border-teal-700 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          {/* Categories horizontal bar */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setSelectedCategory('ALL')}
              className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                selectedCategory === 'ALL'
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              All Categories
            </button>
            {categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedCategory(String(cat.id))}
                className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  selectedCategory === String(cat.id)
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {cat.name}
              </button>
            ))}
          </div>

          {offlineQueue.length > 0 && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <span>
                <strong>{offlineQueue.length}</strong> offline transaction{offlineQueue.length > 1 ? 's' : ''} pending server sync
              </span>
              <button
                type="button"
                disabled={!isOnline || syncingQueue}
                onClick={() => void syncOfflineTransactions()}
                className="inline-flex items-center gap-1 rounded-lg bg-amber-900 px-2.5 py-1 text-xs font-semibold text-white disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${syncingQueue ? 'animate-spin' : ''}`} />
                <span>Sync Now</span>
              </button>
            </div>
          )}
        </div>

        {/* Product Grid */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {loading ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <div key={n} className="h-36 animate-pulse rounded-2xl border border-slate-200 bg-white" />
              ))}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
              <Wine className="mx-auto h-10 w-10 text-slate-300" />
              <p className="mt-3 text-sm font-semibold text-slate-800">No matching products found</p>
              <p className="mt-1 text-xs text-slate-500">Try clearing your search or category filters.</p>
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {filteredProducts.map((product) => {
                const isBottle = product.unit_type === 'BOTTLE' || product.unit_type === 'DRUM';
                const isDrum = product.unit_type === 'DRUM';
                const stockCount = isBottle ? product.sealed_quantity : product.unit_quantity;
                const totalMlAvailable =
                  product.remaining_volume_ml + product.sealed_quantity * product.bottle_size_ml;
                const outOfWholeStock = stockCount <= 0;
                const variants = product.pour_variants ?? [];

                return (
                  <div
                    key={product.id}
                    className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4"
                  >
                    <div className="flex items-start gap-3">
                      <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                        {product.image_url ? (
                          <img
                            src={product.image_url}
                            alt={product.name}
                            className="h-full w-full object-cover"
                            loading="lazy"
                          />
                        ) : (
                          <Wine className="h-6 w-6 text-slate-300" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-bold text-slate-900 leading-snug">{product.name}</h3>
                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                          <span>{product.category_name || 'Beverage'}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-num">
                            {isDrum
                              ? `${totalMlAvailable.toLocaleString()}ml total`
                              : isBottle
                                ? `${stockCount} sealed`
                                : `${stockCount} in stock`}
                          </span>
                          {isBottle && product.opened_bottles_count > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-num text-teal-700">
                                {product.opened_bottles_count} open ({product.remaining_volume_ml}ml)
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="mt-4 flex flex-wrap items-center gap-2">
                      {(!isDrum || product.selling_price > 0) && (
                        <button
                          type="button"
                          disabled={outOfWholeStock}
                          onClick={() => addToCart(product, isBottle ? 'SEALED_BOTTLE' : 'UNIT')}
                          className="flex min-h-[44px] flex-1 items-center justify-between gap-2 rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"
                        >
                          <span>{isDrum ? 'Drum' : isBottle ? 'Bottle' : 'Add'}</span>
                          <span className="font-mono-num">{formatMoney(product.selling_price, currency)}</span>
                        </button>
                      )}

                      {product.allow_shot_sales === 1 &&
                        (variants.length > 0 ? (
                          variants.map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              disabled={totalMlAvailable < v.volume_ml || v.selling_price <= 0}
                              onClick={() => addToCart(product, 'SHOT', v)}
                              className="flex min-h-[44px] min-w-[130px] flex-1 items-center justify-between gap-2 rounded-xl border border-teal-700 bg-teal-50 px-3 py-2 text-xs font-semibold text-teal-900 transition-colors hover:bg-teal-100 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                            >
                              <span className="truncate">
                                {v.label} ({v.volume_ml}ml)
                              </span>
                              <span className="font-mono-num">{formatMoney(v.selling_price, currency)}</span>
                            </button>
                          ))
                        ) : product.shot_selling_price > 0 ? (
                          <button
                            type="button"
                            disabled={product.shot_size_ml <= 0 || totalMlAvailable < product.shot_size_ml}
                            onClick={() => addToCart(product, 'SHOT')}
                            className="flex min-h-[44px] flex-1 items-center justify-between gap-2 rounded-xl border border-teal-700 bg-teal-50 px-3 py-2 text-xs font-semibold text-teal-900 transition-colors hover:bg-teal-100 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100 disabled:text-slate-400"
                          >
                            <span>{product.shot_size_ml}ml Shot</span>
                            <span className="font-mono-num">{formatMoney(product.shot_selling_price, currency)}</span>
                          </button>
                        ) : null)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right: Desktop Live Cart */}
      <aside className="hidden border-l border-slate-200 bg-white lg:block lg:h-[calc(100vh-56px)]">
        {renderCartPanel()}
      </aside>

      {/* Mobile Sticky Bottom Cart Trigger (respecting <= 15% mobile sticky cap above Bottom Nav) */}
      {cart.length > 0 && !mobileCartOpen && (
        <div className="fixed right-3 bottom-[72px] left-3 z-30 lg:hidden">
          <button
            type="button"
            onClick={() => setMobileCartOpen(true)}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl bg-teal-700 px-4 py-3 text-sm font-bold text-white shadow-lg"
          >
            <span className="flex items-center gap-2">
              <ShoppingBag className="h-4 w-4" />
              <span>
                View Cart ({totals.totalQty} item{totals.totalQty > 1 ? 's' : ''})
              </span>
            </span>
            <span className="font-mono-num">{formatMoney(totals.total, currency)}</span>
          </button>
        </div>
      )}

      {/* Mobile Cart Bottom Sheet Drawer */}
      {mobileCartOpen && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end bg-slate-950/60 backdrop-blur-xs lg:hidden">
          <div className="max-h-[90vh] w-full overflow-hidden rounded-t-3xl bg-white shadow-2xl">
            <div className="mx-auto my-2 h-1.5 w-10 rounded-full bg-slate-300" />
            <div className="h-[82vh]">{renderCartPanel()}</div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className="fixed top-16 right-4 z-50 flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white shadow-lg"
        >
          <CheckCircle2 className="h-4 w-4 text-teal-400" />
          <span>{toast}</span>
        </div>
      )}

      {/* Suspend Order Modal */}
      {suspendModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
            <h3 className="text-base font-bold text-slate-900">Suspend Order</h3>
            <p className="mt-1 text-xs text-slate-600">
              Save this order so it can be resumed on any authorised terminal.
            </p>
            <input
              type="text"
              value={suspendLabel}
              onChange={(e) => setSuspendLabel(e.target.value)}
              placeholder="e.g. Table 4, Bar Seat 2, VIP Booth"
              className="mt-3 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm focus:border-teal-700 focus:outline-none"
            />
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                onClick={() => setSuspendModalOpen(false)}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleSuspendOrder}
                className="min-h-[44px] flex-1 rounded-xl bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Save Order
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Receipt Modal */}
      {receiptSale && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs font-semibold text-teal-700">Sale Completed</p>
                <h3 className="mt-0.5 text-lg font-bold text-slate-900">
                  {settings?.business_name || 'POS-GALAXY'}
                </h3>
                <p className="font-mono-num text-xs text-slate-500">
                  {receiptSale.receipt_number} · {formatDateTime(receiptSale.created_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReceiptSale(null)}
                className="no-print flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Close receipt"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="my-4 space-y-2 border-b border-slate-200 pb-4">
              {(receiptSale.items ?? []).map((item) => (
                <div key={item.id} className="flex items-start justify-between gap-2 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {item.quantity} × {item.product_name_snapshot}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {formatMoney(item.unit_selling_price, currency)} each
                    </p>
                  </div>
                  <span className="font-mono-num font-semibold text-slate-900">
                    {formatMoney(item.line_total, currency)}
                  </span>
                </div>
              ))}
            </div>

            <div className="space-y-1 text-xs text-slate-600">
              <div className="flex justify-between">
                <span>Subtotal</span>
                <span className="font-mono-num">{formatMoney(receiptSale.subtotal, currency)}</span>
              </div>
              {receiptSale.discount_amount > 0 && (
                <div className="flex justify-between text-teal-700">
                  <span>Discount</span>
                  <span className="font-mono-num">- {formatMoney(receiptSale.discount_amount, currency)}</span>
                </div>
              )}
              {receiptSale.tax_amount > 0 && (
                <div className="flex justify-between">
                  <span>Tax</span>
                  <span className="font-mono-num">{formatMoney(receiptSale.tax_amount, currency)}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-slate-200 pt-2 text-sm font-bold text-slate-900">
                <span>Total Paid ({receiptSale.payment_method})</span>
                <span className="font-mono-num">{formatMoney(receiptSale.total_amount, currency)}</span>
              </div>
              <div className="flex justify-between">
                <span>Amount Received</span>
                <span className="font-mono-num">{formatMoney(receiptSale.amount_received, currency)}</span>
              </div>
              {receiptSale.change_given > 0 && (
                <div className="flex justify-between font-semibold text-teal-700">
                  <span>Change Given</span>
                  <span className="font-mono-num">{formatMoney(receiptSale.change_given, currency)}</span>
                </div>
              )}
            </div>

            <p className="mt-4 text-center text-xs text-slate-500">
              {settings?.receipt_footer || 'Thank you for your business.'}
            </p>

            <div className="no-print mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => window.print()}
                className="flex min-h-[44px] flex-1 items-center justify-center gap-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-50"
              >
                <Printer className="h-4 w-4" />
                <span>Print Receipt</span>
              </button>
              <button
                type="button"
                onClick={() => setReceiptSale(null)}
                className="min-h-[44px] flex-1 rounded-xl bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800"
              >
                New Sale
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Issued to Waiter Slip Modal */}
      {issuedReceipt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <p className="text-xs font-semibold text-amber-800">Issued to Waiter Account</p>
                <h3 className="mt-0.5 text-lg font-bold text-slate-900">
                  {issuedReceipt.waiterName} ({issuedReceipt.waiterCode})
                </h3>
                <p className="font-mono-num text-xs text-slate-500">
                  {issuedReceipt.issuance.issuance_ref} · {formatDateTime(issuedReceipt.issuance.issued_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIssuedReceipt(null)}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Close issuance slip"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="my-4 space-y-2 border-b border-slate-200 pb-4">
              {(issuedReceipt.issuance.items ?? []).map((it) => (
                <div key={it.id} className="flex items-start justify-between gap-2 text-xs">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {it.quantity} × {it.product_name_snapshot}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {formatMoney(it.unit_selling_price_snapshot, currency)} each
                    </p>
                  </div>
                  <span className="font-mono-num font-semibold text-slate-900">
                    {formatMoney(it.total_amount_due, currency)}
                  </span>
                </div>
              ))}
            </div>

            <div className="space-y-1 text-xs text-slate-600">
              <div className="flex justify-between text-sm font-bold text-slate-900">
                <span>Added to Waiter Balance</span>
                <span className="font-mono-num">{formatMoney(issuedReceipt.issuance.total_amount, currency)}</span>
              </div>
              <p className="mt-2 rounded-xl bg-amber-50 p-2.5 text-[11px] text-amber-900">
                Stock deducted immediately. Revenue will be recorded once this waiter returns cash or M-Pesa in Waiters &amp; Drinks.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setIssuedReceipt(null)}
              className="mt-5 min-h-[44px] w-full rounded-xl bg-slate-900 text-xs font-semibold text-white hover:bg-slate-800"
            >
              Done · Next Order
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
