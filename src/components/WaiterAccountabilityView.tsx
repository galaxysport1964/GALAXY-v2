import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  UserPlus,
  Users,
  Wallet,
  Wine,
  X,
} from 'lucide-react';
import { apiFetch, formatDateTime, formatMoney } from '../lib/api.ts';
import type {
  AuthUser,
  CatalogProduct,
  Category,
  IncidentType,
  OwnerId,
  PourVariant,
  SaleMode,
  WaiterAccountPayload,
  WaiterDashboardPayload,
  WaiterIssuanceItem,
  WaiterIssuanceRecord,
  WaiterProfile,
} from '../types/pos.ts';
import { OwnerTag } from './OwnerTag.tsx';

interface WaiterAccountabilityViewProps {
  user: AuthUser;
  currency: string;
}

interface IssueLine {
  key: string;
  productId: number;
  productName: string;
  ownerId: OwnerId;
  saleMode: SaleMode;
  pourVariantId?: number | null;
  quantity: number;
  unitPrice: number;
}

const INCIDENT_TYPE_LABELS: Record<IncidentType, string> = {
  SPILLED: 'Spilled',
  BROKEN: 'Broken',
  LOST: 'Lost',
  DAMAGED: 'Damaged',
  COMPLIMENTARY: 'Complimentary',
  OTHER_APPROVED_ADJUSTMENT: 'Other Approved Adjustment',
};

export const WaiterAccountabilityView: React.FC<WaiterAccountabilityViewProps> = ({ user, currency }) => {
  const isAdmin = user.roleCode === 'ADMIN_1' || user.roleCode === 'ADMIN_2';

  const [subView, setSubView] = useState<'OVERVIEW' | 'ISSUE' | 'ACCOUNT' | 'RETURNS' | 'APPROVALS' | 'REGISTER'>('OVERVIEW');
  const [dashboard, setDashboard] = useState<WaiterDashboardPayload | null>(null);
  const [catalog, setCatalog] = useState<CatalogProduct[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Filters
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [ownerFilter, setOwnerFilter] = useState<'ALL' | 'ADMIN_1' | 'ADMIN_2'>('ALL');
  const [activityTab, setActivityTab] = useState<'ISSUANCES' | 'COLLECTIONS' | 'RETURNS' | 'INCIDENTS'>('ISSUANCES');

  // Issue drinks state
  const [issueWaiterId, setIssueWaiterId] = useState<number | null>(null);
  const [issueWaiterQuery, setIssueWaiterQuery] = useState('');
  const [productQuery, setProductQuery] = useState('');
  const [productCategory, setProductCategory] = useState<string>('ALL');
  const [issueCart, setIssueCart] = useState<IssueLine[]>([]);
  const [issueNotes, setIssueNotes] = useState('');
  const [issueClientTxId, setIssueClientTxId] = useState(() => crypto.randomUUID());
  const [issuing, setIssuing] = useState(false);
  const [mobileIssueCartOpen, setMobileIssueCartOpen] = useState(false);

  // Selected Waiter Account state
  const [selectedWaiterId, setSelectedWaiterId] = useState<number | null>(null);
  const [account, setAccount] = useState<WaiterAccountPayload | null>(null);
  const [accountLoading, setAccountLoading] = useState(false);

  // Dedicated Return Drinks tab state
  const [returnPickerWaiterId, setReturnPickerWaiterId] = useState<number | null>(null);
  const [returnPickerAccount, setReturnPickerAccount] = useState<WaiterAccountPayload | null>(null);
  const [returnPickerLoading, setReturnPickerLoading] = useState(false);
  const [returnsFilter, setReturnsFilter] = useState<'ALL' | 'PENDING' | 'APPROVED' | 'OTHER'>('ALL');

  // Collection form state (defaults to paying one order at a time)
  const [collectionScope, setCollectionScope] = useState<'SINGLE' | 'ALL'>('SINGLE');
  const [collectMode, setCollectMode] = useState<'FULL' | 'PARTIAL'>('FULL');
  const [paymentMethod, setPaymentMethod] = useState<'CASH' | 'MPESA' | 'SPLIT'>('CASH');
  const [cashInput, setCashInput] = useState('');
  const [mpesaInput, setMpesaInput] = useState('');
  const [mpesaRef, setMpesaRef] = useState('');
  const [selectedIssuanceIds, setSelectedIssuanceIds] = useState<number[]>([]);
  const [allocationPolicy, setAllocationPolicy] = useState<'OLDEST_FIRST' | 'PROPORTIONAL'>('OLDEST_FIRST');
  const [collectNotes, setCollectNotes] = useState('');
  const [collectClientTxId, setCollectClientTxId] = useState(() => crypto.randomUUID());
  const [collecting, setCollecting] = useState(false);

  // Quick One-Order / One-Drink Payment modal state
  const [payTarget, setPayTarget] = useState<{
    waiterId: number;
    waiterName: string;
    issuance: WaiterIssuanceRecord;
    item?: WaiterIssuanceItem;
    remaining: number;
  } | null>(null);
  const [payMethod, setPayMethod] = useState<'CASH' | 'MPESA' | 'SPLIT'>('CASH');
  const [payCashInput, setPayCashInput] = useState('');
  const [payMpesaInput, setPayMpesaInput] = useState('');
  const [payMpesaRef, setPayMpesaRef] = useState('');
  const [payNotes, setPayNotes] = useState('');
  const [payClientTxId, setPayClientTxId] = useState(() => crypto.randomUUID());
  const [paySubmitting, setPaySubmitting] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  // Return modal state
  const [returnTarget, setReturnTarget] = useState<{
    issuance: WaiterIssuanceRecord;
    item: WaiterIssuanceItem;
  } | null>(null);
  const [returnQty, setReturnQty] = useState('1');
  const [returnCondition, setReturnCondition] = useState<'UNOPENED' | 'OPENED' | 'DAMAGED' | 'CONSUMED'>('UNOPENED');
  const [returnSubmitting, setReturnSubmitting] = useState(false);
  const [returnError, setReturnError] = useState<string | null>(null);

  // Incident modal state
  const [incidentTarget, setIncidentTarget] = useState<{
    issuance: WaiterIssuanceRecord | null;
    item: WaiterIssuanceItem | null;
    waiterId: number;
  } | null>(null);
  const [incProductId, setIncProductId] = useState('');
  const [incQty, setIncQty] = useState('1');
  const [incType, setIncType] = useState<IncidentType>('SPILLED');
  const [incDesc, setIncDesc] = useState('');
  const [incReqAmount, setIncReqAmount] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);

  // Admin Incident Review / Reversal modal state
  const [reviewIncidentId, setReviewIncidentId] = useState<number | null>(null);
  const [reviewApprove, setReviewApprove] = useState(true);
  const [reviewAmount, setReviewAmount] = useState('');
  const [reviewReason, setReviewReason] = useState('');

  const [reverseModal, setReverseModal] = useState<{
    type: 'issuance' | 'collection' | 'incident' | 'return';
    id: number;
    label: string;
  } | null>(null);
  const [reverseReason, setReverseReason] = useState('');

  // Waiter Registration / Edit (Admin-only)
  const [regName, setRegName] = useState('');
  const [regEmpNo, setRegEmpNo] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [editWaiter, setEditWaiter] = useState<WaiterProfile | null>(null);

  const loadDashboardAndCatalog = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      if (isAdmin && ownerFilter !== 'ALL') params.set('owner', ownerFilter);

      const [dashRes, catRes, catListRes] = await Promise.all([
        apiFetch<WaiterDashboardPayload>(`/api/waiters/dashboard?${params.toString()}`),
        apiFetch<{ products: CatalogProduct[] }>('/api/pos/catalog'),
        apiFetch<{ categories: Category[] }>('/api/inventory/categories'),
      ]);
      setDashboard(dashRes);
      setCatalog(catRes.products);
      setCategories(catListRes.categories);
      if (dashRes.settings?.allocationPolicy) {
        setAllocationPolicy(dashRes.settings.allocationPolicy);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load waiter accountability module.');
    } finally {
      setLoading(false);
    }
  };

  const loadWaiterAccount = async (waiterId: number) => {
    setAccountLoading(true);
    setError(null);
    try {
      const res = await apiFetch<WaiterAccountPayload>(`/api/waiters/${waiterId}/account`);
      setAccount(res);
      setAllocationPolicy(res.settings.allocationPolicy);
      const openOrdered = res.issuances
        .filter((i) => i.status === 'OPEN' || i.status === 'PARTIAL')
        .sort((a, b) => a.id - b.id);
      if (openOrdered.length > 0) {
        const firstOpen = openOrdered[0]!;
        const firstRem = Number(
          Math.max(
            0,
            firstOpen.total_amount - firstOpen.paid_amount - firstOpen.returned_amount - firstOpen.adjusted_amount
          ).toFixed(2)
        );
        setCollectionScope('SINGLE');
        setSelectedIssuanceIds([firstOpen.id]);
        setCashInput(firstRem > 0 ? String(firstRem) : '');
      } else {
        setCollectionScope('SINGLE');
        setSelectedIssuanceIds([]);
        setCashInput('');
      }
      setMpesaInput('');
      setCollectMode('FULL');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load waiter account.');
    } finally {
      setAccountLoading(false);
    }
  };

  const loadReturnPickerAccount = async (waiterId: number) => {
    setReturnPickerLoading(true);
    setError(null);
    try {
      const res = await apiFetch<WaiterAccountPayload>(`/api/waiters/${waiterId}/account`);
      setReturnPickerAccount(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load waiter returnable drinks.');
    } finally {
      setReturnPickerLoading(false);
    }
  };

  useEffect(() => {
    void loadDashboardAndCatalog();
  }, [search, fromDate, toDate, ownerFilter]);

  const openWaiterAccount = (waiterId: number) => {
    setSelectedWaiterId(waiterId);
    setSubView('ACCOUNT');
    setNotice(null);
    void loadWaiterAccount(waiterId);
  };

  const startIssuanceForWaiter = (waiterId: number) => {
    setIssueWaiterId(waiterId);
    setSubView('ISSUE');
    setNotice(null);
  };

  // Issue cart helpers
  const addIssueProduct = (p: CatalogProduct, saleMode: SaleMode, pourVariant?: PourVariant) => {
    const unitPrice =
      saleMode === 'SHOT' ? (pourVariant ? pourVariant.selling_price : p.shot_selling_price) : p.selling_price;
    const pourVariantId = saleMode === 'SHOT' && pourVariant ? pourVariant.id : null;
    const label =
      saleMode === 'SHOT'
        ? pourVariant
          ? `${p.name} (${pourVariant.label} ${pourVariant.volume_ml}ml)`
          : `${p.name} (${p.shot_size_ml}ml Shot)`
        : p.name;
    const key = pourVariantId ? `${p.id}-SHOT-${pourVariantId}` : `${p.id}-${saleMode}`;

    setIssueCart((prev) => {
      const idx = prev.findIndex((x) => x.key === key);
      if (idx >= 0) {
        const next = [...prev];
        next[idx] = { ...next[idx]!, quantity: next[idx]!.quantity + 1 };
        return next;
      }
      return [
        ...prev,
        {
          key,
          productId: p.id,
          productName: label,
          ownerId: p.owner_id,
          saleMode,
          pourVariantId,
          quantity: 1,
          unitPrice,
        },
      ];
    });
  };

  const updateIssueQty = (key: string, delta: number) => {
    setIssueCart((prev) =>
      prev
        .map((line) => (line.key === key ? { ...line, quantity: line.quantity + delta } : line))
        .filter((line) => line.quantity > 0)
    );
  };

  const issueTotals = useMemo(() => {
    let total = 0;
    let admin1 = 0;
    let admin2 = 0;
    for (const l of issueCart) {
      const lt = l.unitPrice * l.quantity;
      total += lt;
      if (l.ownerId === 'ADMIN_1') admin1 += lt;
      else admin2 += lt;
    }
    return {
      total: Number(total.toFixed(2)),
      admin1: Number(admin1.toFixed(2)),
      admin2: Number(admin2.toFixed(2)),
      count: issueCart.reduce((acc, l) => acc + l.quantity, 0),
    };
  }, [issueCart]);

  const handleConfirmIssuance = async () => {
    if (!issueWaiterId || issueCart.length === 0) return;
    setIssuing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ issuance: WaiterIssuanceRecord }>('/api/waiters/issuances', {
        method: 'POST',
        body: JSON.stringify({
          clientTxId: issueClientTxId,
          waiterId: issueWaiterId,
          items: issueCart.map((l) => ({
            productId: l.productId,
            saleMode: l.saleMode,
            pourVariantId: l.pourVariantId ?? null,
            quantity: l.quantity,
          })),
          notes: issueNotes.trim() || undefined,
        }),
      });
      setIssueCart([]);
      setIssueNotes('');
      setIssueClientTxId(crypto.randomUUID());
      setMobileIssueCartOpen(false);
      setNotice(
        `Issued ${res.issuance.issuance_ref} (${formatMoney(res.issuance.total_amount, currency)}). Stock updated & added to waiter balance.`
      );
      await loadDashboardAndCatalog();
      openWaiterAccount(issueWaiterId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to issue drinks.');
    } finally {
      setIssuing(false);
    }
  };

  // Collection live preview between Admin 1 & Admin 2
  const targetOpenIssuances = useMemo(() => {
    if (!account) return [];
    const open = account.issuances.filter((i) => i.status === 'OPEN' || i.status === 'PARTIAL');
    if (collectionScope === 'ALL') return open;
    if (selectedIssuanceIds.length === 0) return [];
    return open.filter((i) => selectedIssuanceIds.includes(i.id));
  }, [account, selectedIssuanceIds, collectionScope]);

  const targetRemainingTotal = useMemo(() => {
    return Number(
      targetOpenIssuances
        .reduce((acc, i) => acc + Math.max(0, i.total_amount - i.paid_amount - i.returned_amount - i.adjusted_amount), 0)
        .toFixed(2)
    );
  }, [targetOpenIssuances]);

  useEffect(() => {
    if (collectMode === 'FULL' && account) {
      const fullVal = targetRemainingTotal > 0 ? String(targetRemainingTotal) : '';
      if (paymentMethod === 'CASH') {
        setCashInput(fullVal);
        setMpesaInput('');
      } else if (paymentMethod === 'MPESA') {
        setMpesaInput(fullVal);
        setCashInput('');
      }
    }
  }, [collectMode, paymentMethod, targetRemainingTotal, account]);

  const collectionAmount = useMemo(() => {
    const c = Math.max(0, Number(cashInput || 0));
    const m = Math.max(0, Number(mpesaInput || 0));
    if (paymentMethod === 'CASH') return c;
    if (paymentMethod === 'MPESA') return m;
    return Number((c + m).toFixed(2));
  }, [cashInput, mpesaInput, paymentMethod]);

  const allocationPreview = useMemo(() => {
    let a1 = 0;
    let a2 = 0;
    let budget = Math.min(collectionAmount, targetRemainingTotal);
    if (budget <= 0 || targetOpenIssuances.length === 0) return { admin1: 0, admin2: 0 };

    if (allocationPolicy === 'OLDEST_FIRST') {
      const ordered = [...targetOpenIssuances].sort((x, y) => x.id - y.id);
      for (const iss of ordered) {
        if (budget <= 0.005) break;
        const a1Rem = Math.max(0, iss.admin1_total - iss.admin1_settled);
        const a2Rem = Math.max(0, iss.admin2_total - iss.admin2_settled);
        const issRem = a1Rem + a2Rem;
        if (issRem <= 0) continue;
        const apply = Math.min(budget, issRem);
        const a1Share = Number(((apply * a1Rem) / issRem).toFixed(2));
        const a2Share = Number((apply - a1Share).toFixed(2));
        a1 += a1Share;
        a2 += a2Share;
        budget = Number((budget - apply).toFixed(2));
      }
    } else {
      const a1RemTotal = targetOpenIssuances.reduce((acc, i) => acc + Math.max(0, i.admin1_total - i.admin1_settled), 0);
      const a2RemTotal = targetOpenIssuances.reduce((acc, i) => acc + Math.max(0, i.admin2_total - i.admin2_settled), 0);
      const totalPool = a1RemTotal + a2RemTotal;
      if (totalPool > 0) {
        a1 = Number(((budget * a1RemTotal) / totalPool).toFixed(2));
        a2 = Number((budget - a1).toFixed(2));
      }
    }
    return { admin1: Number(a1.toFixed(2)), admin2: Number(a2.toFixed(2)) };
  }, [collectionAmount, targetRemainingTotal, targetOpenIssuances, allocationPolicy]);

  const openReturnModal = (issuance: WaiterIssuanceRecord, item: WaiterIssuanceItem) => {
    setReturnError(null);
    setReturnTarget({ issuance, item });
    setReturnQty('1');
    setReturnCondition(item.sale_mode === 'SHOT' ? 'OPENED' : 'UNOPENED');
  };

  const openPayTargetModal = (params: {
    waiterId: number;
    waiterName: string;
    issuance: WaiterIssuanceRecord;
    item?: WaiterIssuanceItem;
  }) => {
    const rem = params.item
      ? Number(
          Math.max(
            0,
            params.item.total_amount_due -
              params.item.paid_amount -
              params.item.returned_amount -
              params.item.adjusted_amount
          ).toFixed(2)
        )
      : Number(
          Math.max(
            0,
            params.issuance.total_amount -
              params.issuance.paid_amount -
              params.issuance.returned_amount -
              params.issuance.adjusted_amount
          ).toFixed(2)
        );
    // If paying an individual item with multiple units handed out, default to 1 drink at a time!
    const defaultAmt = params.item
      ? Number(Math.min(rem, params.item.unit_selling_price_snapshot).toFixed(2))
      : rem;

    setPayError(null);
    setPayTarget({ ...params, remaining: rem });
    setPayMethod('CASH');
    setPayCashInput(defaultAmt > 0 ? String(defaultAmt) : '');
    setPayMpesaInput('');
    setPayMpesaRef('');
    setPayNotes('');
    setPayClientTxId(crypto.randomUUID());
  };

  const payTargetTotal = useMemo(() => {
    const c = Math.max(0, Number(payCashInput || 0));
    const m = Math.max(0, Number(payMpesaInput || 0));
    if (payMethod === 'CASH') return c;
    if (payMethod === 'MPESA') return m;
    return Number((c + m).toFixed(2));
  }, [payCashInput, payMpesaInput, payMethod]);

  const handleConfirmPayTarget = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payTarget) return;
    setPaySubmitting(true);
    setPayError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        collection: { collection_ref: string; amount_received: number; admin1_allocated: number; admin2_allocated: number };
      }>(`/api/waiters/${payTarget.waiterId}/collections`, {
        method: 'POST',
        body: JSON.stringify({
          clientTxId: payClientTxId,
          paymentMethod: payMethod,
          cashAmount: payMethod === 'MPESA' ? 0 : Number(payCashInput || 0),
          mpesaAmount: payMethod === 'CASH' ? 0 : Number(payMpesaInput || 0),
          mpesaReference: payMpesaRef.trim() || undefined,
          selectedIssuanceIds: [payTarget.issuance.id],
          selectedIssuanceItemIds: payTarget.item ? [payTarget.item.id] : undefined,
          allocationPolicy: 'PROPORTIONAL',
          notes:
            payNotes.trim() ||
            (payTarget.item
              ? `Payment for ${payTarget.item.product_name_snapshot} (${payTarget.issuance.issuance_ref})`
              : `Payment for order ${payTarget.issuance.issuance_ref}`),
        }),
      });
      const paidForLabel = payTarget.item ? payTarget.item.product_name_snapshot : payTarget.issuance.issuance_ref;
      setPayTarget(null);
      setPayClientTxId(crypto.randomUUID());
      setNotice(
        `Paid ${formatMoney(res.collection.amount_received, currency)} for ${paidForLabel} (${res.collection.collection_ref}).`
      );
      if (selectedWaiterId) await loadWaiterAccount(selectedWaiterId);
      if (returnPickerWaiterId) await loadReturnPickerAccount(returnPickerWaiterId);
      await loadDashboardAndCatalog();
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'Failed to record payment.');
    } finally {
      setPaySubmitting(false);
    }
  };

  const handleRecordCollection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedWaiterId) return;
    if (collectionScope === 'SINGLE' && selectedIssuanceIds.length === 0) {
      setError('Select an order to pay, or switch to All Open Orders.');
      return;
    }
    setCollecting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{
        collection: { collection_ref: string; amount_received: number; admin1_allocated: number; admin2_allocated: number };
      }>(`/api/waiters/${selectedWaiterId}/collections`, {
        method: 'POST',
        body: JSON.stringify({
          clientTxId: collectClientTxId,
          paymentMethod,
          cashAmount: paymentMethod === 'MPESA' ? 0 : Number(cashInput || 0),
          mpesaAmount: paymentMethod === 'CASH' ? 0 : Number(mpesaInput || 0),
          mpesaReference: mpesaRef.trim() || undefined,
          selectedIssuanceIds:
            collectionScope === 'SINGLE' && selectedIssuanceIds.length > 0 ? selectedIssuanceIds : undefined,
          allocationPolicy,
          notes: collectNotes.trim() || undefined,
        }),
      });
      setCollectClientTxId(crypto.randomUUID());
      setCashInput('');
      setMpesaInput('');
      setMpesaRef('');
      setCollectNotes('');
      setNotice(
        `Recorded ${res.collection.collection_ref}: ${formatMoney(res.collection.amount_received, currency)} (Admin 1: ${formatMoney(
          res.collection.admin1_allocated,
          currency
        )} · Admin 2: ${formatMoney(res.collection.admin2_allocated, currency)}).`
      );
      await Promise.all([loadWaiterAccount(selectedWaiterId), loadDashboardAndCatalog()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to record collection.');
    } finally {
      setCollecting(false);
    }
  };

  const handleSubmitReturn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!returnTarget) return;
    setReturnSubmitting(true);
    setReturnError(null);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ returnRecord: { return_ref: string; verification_status: string; stock_restored: number } }>(
        `/api/waiters/${returnTarget.issuance.waiter_id}/returns`,
        {
          method: 'POST',
          body: JSON.stringify({
            issuanceId: returnTarget.issuance.id,
            issuanceItemId: returnTarget.item.id,
            quantityReturned: Number(returnQty),
            condition: returnCondition,
          }),
        }
      );
      const waiterIdForRefresh = returnTarget.issuance.waiter_id;
      setReturnTarget(null);
      setReturnQty('1');
      setNotice(
        res.returnRecord.stock_restored === 1
          ? `Return ${res.returnRecord.return_ref} verified & unopened stock restored to inventory.`
          : `Return ${res.returnRecord.return_ref} recorded (${res.returnRecord.verification_status}).`
      );
      if (selectedWaiterId) await loadWaiterAccount(selectedWaiterId);
      if (returnPickerWaiterId === waiterIdForRefresh || returnPickerWaiterId) {
        await loadReturnPickerAccount(returnPickerWaiterId ?? waiterIdForRefresh);
      }
      await loadDashboardAndCatalog();
    } catch (err) {
      setReturnError(err instanceof Error ? err.message : 'Could not record drink return.');
    } finally {
      setReturnSubmitting(false);
    }
  };

  const handleVerifyReturn = async (returnId: number, approve: boolean, grantCreditForNonUnopened = false) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/waiters/returns/${returnId}/verify`, {
        method: 'POST',
        body: JSON.stringify({ approve, grantCreditForNonUnopened }),
      });
      setNotice(
        approve
          ? grantCreditForNonUnopened
            ? 'Return approved and waiter balance credited (not restocked).'
            : 'Return verified and processed.'
          : 'Return rejected; waiter remains accountable.'
      );
      if (selectedWaiterId) await loadWaiterAccount(selectedWaiterId);
      if (returnPickerWaiterId) await loadReturnPickerAccount(returnPickerWaiterId);
      await loadDashboardAndCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify return.');
    }
  };

  const handleSubmitIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!incidentTarget) return;
    setModalError(null);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ incident: { incident_ref: string } }>(
        `/api/waiters/${incidentTarget.waiterId}/incidents`,
        {
          method: 'POST',
          body: JSON.stringify({
            issuanceId: incidentTarget.issuance?.id ?? null,
            issuanceItemId: incidentTarget.item?.id ?? null,
            productId: incidentTarget.item?.product_id ?? Number(incProductId),
            quantity: Number(incQty),
            incidentType: incType,
            description: incDesc.trim(),
            requestedAdjustmentAmount: Number(incReqAmount || 0),
          }),
        }
      );
      setIncidentTarget(null);
      setIncDesc('');
      setIncReqAmount('');
      setNotice(
        `Incident ${res.incident.incident_ref} logged as PENDING. Waiter balance will not be reduced until an Administrator approves the adjustment.`
      );
      if (selectedWaiterId) await loadWaiterAccount(selectedWaiterId);
      await loadDashboardAndCatalog();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Could not record incident.');
    }
  };

  const handleReviewIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewIncidentId) return;
    setModalError(null);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/waiters/incidents/${reviewIncidentId}/review`, {
        method: 'POST',
        body: JSON.stringify({
          approve: reviewApprove,
          approvedAmount: reviewApprove ? Number(reviewAmount || 0) : 0,
          reason: reviewReason.trim(),
        }),
      });
      setReviewIncidentId(null);
      setReviewReason('');
      setNotice(reviewApprove ? 'Financial adjustment approved and applied.' : 'Adjustment rejected; waiter remains accountable.');
      if (selectedWaiterId) await loadWaiterAccount(selectedWaiterId);
      await loadDashboardAndCatalog();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to review incident.');
    }
  };

  const handleReverseRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseModal || !reverseReason.trim()) return;
    setModalError(null);
    setError(null);
    setNotice(null);
    try {
      const path =
        reverseModal.type === 'issuance'
          ? `/api/waiters/issuances/${reverseModal.id}/reverse`
          : reverseModal.type === 'collection'
            ? `/api/waiters/collections/${reverseModal.id}/reverse`
            : reverseModal.type === 'return'
              ? `/api/waiters/returns/${reverseModal.id}/reverse`
              : `/api/waiters/incidents/${reverseModal.id}/reverse`;
      await apiFetch(path, {
        method: 'POST',
        body: JSON.stringify({ reason: reverseReason.trim() }),
      });
      setReverseModal(null);
      setReverseReason('');
      setNotice('Reversal recorded in audit trail.');
      if (selectedWaiterId) await loadWaiterAccount(selectedWaiterId);
      if (returnPickerWaiterId) await loadReturnPickerAccount(returnPickerWaiterId);
      await loadDashboardAndCatalog();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Could not reverse record.');
    }
  };

  const handleRegisterOrUpdateWaiter = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      if (editWaiter) {
        await apiFetch(`/api/waiters/${editWaiter.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            fullName: regName,
            employeeNumber: regEmpNo,
            phone: regPhone.trim() || null,
          }),
        });
        setNotice(`Updated waiter profile for ${regName}.`);
        setEditWaiter(null);
      } else {
        await apiFetch('/api/waiters', {
          method: 'POST',
          body: JSON.stringify({
            fullName: regName,
            employeeNumber: regEmpNo,
            phone: regPhone.trim() || undefined,
          }),
        });
        setNotice(`Registered waiter ${regName} (employee profile only, no login access).`);
      }
      setRegName('');
      setRegEmpNo('');
      setRegPhone('');
      await loadDashboardAndCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save waiter profile.');
    }
  };

  const toggleWaiterStatus = async (w: WaiterProfile) => {
    setError(null);
    try {
      await apiFetch(`/api/waiters/${w.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          employmentStatus: w.employment_status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
        }),
      });
      await loadDashboardAndCatalog();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update waiter status.');
    }
  };

  const filteredProducts = useMemo(() => {
    const q = productQuery.trim().toLowerCase();
    return catalog.filter((p) => {
      if (productCategory !== 'ALL' && (p.category_name || 'Uncategorised') !== productCategory) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || (p.sku ?? '').toLowerCase().includes(q);
    });
  }, [catalog, productQuery, productCategory]);

  const activeWaiters = useMemo(
    () => (dashboard?.waiters ?? []).filter((w) => w.employment_status === 'ACTIVE'),
    [dashboard]
  );

  const selectedIssueWaiter = activeWaiters.find((w) => w.id === issueWaiterId) ?? null;

  const pendingApprovalsCount = (dashboard?.pendingReturnsCount ?? 0) + (dashboard?.pendingIncidentsCount ?? 0);

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 pb-24 sm:p-6 lg:pb-8">
      {/* Header + Sub-Navigation */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Waiter Accountability &amp; Drink Issuance</h1>
          <p className="text-xs text-slate-600">
            Track drinks issued to waiters, money returned, inventory returns, and multi-admin revenue allocation.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadDashboardAndCatalog()}
          className="inline-flex min-h-[40px] items-center gap-1.5 self-start rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Navigation Tabs */}
      <div className="flex items-center gap-1 overflow-x-auto rounded-xl bg-slate-200/70 p-1">
        <button
          type="button"
          onClick={() => setSubView('OVERVIEW')}
          className={`min-h-[40px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            subView === 'OVERVIEW' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          Waiter Balances
        </button>
        <button
          type="button"
          onClick={() => setSubView('ISSUE')}
          className={`min-h-[40px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            subView === 'ISSUE' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          Issue Drinks
        </button>
        <button
          type="button"
          onClick={() => setSubView('RETURNS')}
          className={`min-h-[40px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
            subView === 'RETURNS' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
          }`}
        >
          Return Drinks{(dashboard?.pendingReturnsCount ?? 0) > 0 ? ` (${dashboard?.pendingReturnsCount})` : ''}
        </button>
        {selectedWaiterId && (
          <button
            type="button"
            onClick={() => setSubView('ACCOUNT')}
            className={`min-h-[40px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              subView === 'ACCOUNT' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
            }`}
          >
            {account?.waiter.full_name ?? 'Waiter Account'}
          </button>
        )}
        {isAdmin && (
          <>
            <button
              type="button"
              onClick={() => setSubView('APPROVALS')}
              className={`min-h-[40px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                subView === 'APPROVALS' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Approvals ({pendingApprovalsCount})
            </button>
            <button
              type="button"
              onClick={() => setSubView('REGISTER')}
              className={`min-h-[40px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                subView === 'REGISTER' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
              }`}
            >
              Register Waiters
            </button>
          </>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-800">
          {notice}
        </div>
      )}

      {/* VIEW 1: OVERVIEW & BALANCES */}
      {subView === 'OVERVIEW' && (
        <div className="space-y-5">
          {/* Search & Date / Admin Filters */}
          <div className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search waiter name, ID, employee #..."
                className="min-h-[44px] w-full rounded-xl border border-slate-300 pr-3 pl-9 text-xs"
              />
            </div>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              aria-label="From date"
              className="min-h-[44px] rounded-xl border border-slate-300 px-3 text-xs"
            />
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              aria-label="To date"
              className="min-h-[44px] rounded-xl border border-slate-300 px-3 text-xs"
            />
            {isAdmin ? (
              <select
                value={ownerFilter}
                onChange={(e) => setOwnerFilter(e.target.value as 'ALL' | 'ADMIN_1' | 'ADMIN_2')}
                className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
              >
                <option value="ALL">Combined (Admin 1 &amp; Admin 2)</option>
                <option value="ADMIN_1">Admin 1 Inventory Only</option>
                <option value="ADMIN_2">Admin 2 Inventory Only</option>
              </select>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setFromDate('');
                  setToDate('');
                }}
                className="min-h-[44px] rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Clear Filters
              </button>
            )}
          </div>

          {loading || !dashboard ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-24 animate-pulse rounded-2xl border border-slate-200 bg-white" />
              ))}
            </div>
          ) : (
            <>
              {/* Summary KPIs */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Drinks Issued (Value)</p>
                  <p className="font-mono-num mt-1 text-xl font-bold text-slate-900">
                    {formatMoney(dashboard.totals.issuedPeriod, currency)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">Accountable stock handed out</p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Money Collected</p>
                  <p className="font-mono-num mt-1 text-xl font-bold text-teal-700">
                    {formatMoney(dashboard.totals.collectedPeriod, currency)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">Confirmed revenue received</p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Total Outstanding</p>
                  <p className="font-mono-num mt-1 text-xl font-bold text-rose-700">
                    {formatMoney(dashboard.totals.outstandingBalance, currency)}
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500">
                    {dashboard.activeOutstandingAccountsCount} active accounts · {dashboard.overdueCount} overdue
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Admin 1 Outstanding</p>
                  <p className="font-mono-num mt-1 text-lg font-bold text-indigo-800">
                    {formatMoney(dashboard.byAdmin.ADMIN_1.outstandingBalance, currency)}
                  </p>
                  <p className="font-mono-num mt-0.5 text-[11px] text-slate-500">
                    Collected: {formatMoney(dashboard.byAdmin.ADMIN_1.collectedPeriod, currency)}
                  </p>
                </div>
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <p className="text-xs text-slate-500">Admin 2 Outstanding</p>
                  <p className="font-mono-num mt-1 text-lg font-bold text-amber-900">
                    {formatMoney(dashboard.byAdmin.ADMIN_2.outstandingBalance, currency)}
                  </p>
                  <p className="font-mono-num mt-0.5 text-[11px] text-slate-500">
                    Collected: {formatMoney(dashboard.byAdmin.ADMIN_2.collectedPeriod, currency)}
                  </p>
                </div>
              </div>

              {/* Overdue Alert Strip */}
              {dashboard.overdueCount > 0 && (
                <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950">
                  <div className="flex items-center gap-2 font-bold">
                    <AlertTriangle className="h-4 w-4 text-amber-700" />
                    <span>
                      {dashboard.overdueCount} waiter(s) have balances older than {dashboard.settings.overdueHours} hours
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {dashboard.overdueWaiters.map((ow) => (
                      <button
                        key={ow.id}
                        type="button"
                        onClick={() => openWaiterAccount(ow.id)}
                        className="min-h-[38px] rounded-xl border border-amber-300 bg-white px-3 text-xs font-semibold text-amber-950 hover:bg-amber-100"
                      >
                        {ow.full_name} · <span className="font-mono-num">{formatMoney(ow.summary.outstandingBalance, currency)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Waiter Account Cards */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold text-slate-900">
                    Waiter Accounts ({dashboard.waiters.length})
                  </h2>
                  {isAdmin && dashboard.waiters.length === 0 && (
                    <button
                      type="button"
                      onClick={() => setSubView('REGISTER')}
                      className="min-h-[40px] rounded-xl bg-teal-700 px-3.5 text-xs font-semibold text-white hover:bg-teal-800"
                    >
                      Register First Waiter
                    </button>
                  )}
                </div>

                {dashboard.waiters.length === 0 ? (
                  <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                    <Users className="mx-auto mb-2 h-8 w-8 text-slate-300" />
                    No waiters registered yet. {isAdmin ? 'Use Register Waiters to add staff.' : 'Ask an Administrator to register waiters.'}
                  </div>
                ) : (
                  <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {dashboard.waiters.map((w) => {
                      const bal = ownerFilter === 'ALL' ? w.summary.outstandingBalance : (w.filteredOutstanding ?? w.summary.outstandingBalance);
                      return (
                        <div key={w.id} className="flex flex-col justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
                          <div className="space-y-1.5">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <p className="text-sm font-bold text-slate-900">{w.full_name}</p>
                                <p className="text-xs text-slate-500">
                                  <span className="font-mono-num">{w.waiter_code}</span> · Emp #{w.employee_number}
                                  {w.phone ? ` · ${w.phone}` : ''}
                                </p>
                              </div>
                              <span
                                className={`text-xs font-bold ${
                                  w.employment_status === 'ACTIVE' ? 'text-teal-700' : 'text-slate-400'
                                }`}
                              >
                                {w.employment_status}
                              </span>
                            </div>

                            <div className="border-t border-slate-100 pt-2.5">
                              <div className="flex items-baseline justify-between">
                                <span className="text-xs text-slate-500">Outstanding Balance</span>
                                <span
                                  className={`font-mono-num text-lg font-bold ${
                                    bal > 0 ? 'text-rose-700' : 'text-teal-700'
                                  }`}
                                >
                                  {formatMoney(bal, currency)}
                                </span>
                              </div>
                              <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                                <span>
                                  A1 <strong className="font-mono-num text-indigo-800">{formatMoney(w.summary.admin1Outstanding, currency)}</strong> · A2{' '}
                                  <strong className="font-mono-num text-amber-900">{formatMoney(w.summary.admin2Outstanding, currency)}</strong>
                                </span>
                                <span>{w.summary.openIssuancesCount} open</span>
                              </div>
                              {w.summary.isOverdue && (
                                <p className="mt-1 text-[11px] font-semibold text-amber-800">
                                  Overdue balance since {formatDateTime(w.summary.oldestOpenIssuedAt!)}
                                </p>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-3 gap-2 pt-1">
                            <button
                              type="button"
                              disabled={w.employment_status !== 'ACTIVE'}
                              onClick={() => startIssuanceForWaiter(w.id)}
                              className="min-h-[44px] rounded-xl bg-slate-900 px-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
                            >
                              Issue Drinks
                            </button>
                            <button
                              type="button"
                              onClick={() => openWaiterAccount(w.id)}
                              className="min-h-[44px] rounded-xl bg-teal-700 px-2 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap"
                            >
                              {bal > 0 ? 'Collect' : 'Reconcile'}
                            </button>
                            <button
                              type="button"
                              onClick={() => openWaiterAccount(w.id)}
                              className="min-h-[44px] rounded-xl border border-slate-300 px-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                            >
                              Ledger
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Recent Activity Feed */}
              <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-sm font-bold text-slate-900">Recent Waiter Accountability Activity</h2>
                  <div className="flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-100 p-1">
                    {([
                      { id: 'ISSUANCES', label: `Issuances (${dashboard.recentIssuances.length})` },
                      { id: 'COLLECTIONS', label: `Collections (${dashboard.recentCollections.length})` },
                      { id: 'RETURNS', label: `Returns (${dashboard.recentReturns.length})` },
                      { id: 'INCIDENTS', label: `Adjustments/Loss (${dashboard.recentIncidents.length})` },
                    ] as const).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setActivityTab(t.id)}
                        className={`min-h-[34px] rounded-md px-2.5 text-xs font-semibold whitespace-nowrap ${
                          activityTab === t.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>

                {activityTab === 'ISSUANCES' && (
                  <div className="divide-y divide-slate-100">
                    {dashboard.recentIssuances.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-500">No drink issuances in this range.</p>
                    ) : (
                      dashboard.recentIssuances.map((iss) => {
                        const rem = Math.max(0, iss.total_amount - iss.paid_amount - iss.returned_amount - iss.adjusted_amount);
                        return (
                          <div key={iss.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                            <div>
                              <p className="font-bold text-slate-900">
                                <span className="font-mono-num">{iss.issuance_ref}</span> · {iss.waiter_name}
                              </p>
                              <p className="text-slate-500">
                                Cashier: {iss.cashier_name} · {formatDateTime(iss.issued_at)} · Status: <strong>{iss.status}</strong>
                              </p>
                            </div>
                            <div className="text-right">
                              <p className="font-mono-num font-bold text-slate-900">
                                Issued {formatMoney(iss.total_amount, currency)}
                              </p>
                              <p className="font-mono-num text-[11px] text-slate-500">
                                Paid {formatMoney(iss.paid_amount, currency)} · Balance{' '}
                                <strong className={rem > 0 ? 'text-rose-700' : 'text-teal-700'}>
                                  {formatMoney(rem, currency)}
                                </strong>
                              </p>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {activityTab === 'COLLECTIONS' && (
                  <div className="divide-y divide-slate-100">
                    {dashboard.recentCollections.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-500">No collections recorded yet.</p>
                    ) : (
                      dashboard.recentCollections.map((col) => (
                        <div key={col.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                          <div>
                            <p className="font-bold text-slate-900">
                              <span className="font-mono-num">{col.collection_ref}</span> · {col.waiter_name}
                            </p>
                            <p className="text-slate-500">
                              {col.payment_method}
                              {col.mpesa_reference ? ` (${col.mpesa_reference})` : ''} · Cashier: {col.cashier_name} ·{' '}
                              {formatDateTime(col.collected_at)} · {col.status}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="font-mono-num font-bold text-teal-700">
                              {formatMoney(col.amount_received, currency)}
                            </p>
                            <p className="font-mono-num text-[11px] text-slate-500">
                              A1 {formatMoney(col.admin1_allocated, currency)} · A2 {formatMoney(col.admin2_allocated, currency)}
                            </p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {activityTab === 'RETURNS' && (
                  <div className="divide-y divide-slate-100">
                    {dashboard.recentReturns.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-500">No drink returns recorded yet.</p>
                    ) : (
                      dashboard.recentReturns.map((r) => (
                        <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-slate-900">
                                {r.waiter_name} · {r.quantity_returned}x {r.product_name}
                              </span>
                              <OwnerTag ownerId={r.owner_id_snapshot} />
                            </div>
                            <p className="text-slate-500">
                              {r.condition} · {r.verification_status} · {r.stock_restored ? 'Restored to stock' : 'Not restocked'} ·{' '}
                              {formatDateTime(r.created_at)}
                            </p>
                          </div>
                          <span className="font-mono-num font-bold text-slate-900">
                            {formatMoney(r.credit_amount, currency)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {activityTab === 'INCIDENTS' && (
                  <div className="divide-y divide-slate-100">
                    {dashboard.recentIncidents.length === 0 ? (
                      <p className="py-6 text-center text-xs text-slate-500">No damaged/lost/adjustment incidents recorded.</p>
                    ) : (
                      dashboard.recentIncidents.map((inc) => (
                        <div key={inc.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-slate-900">
                                {inc.waiter_name} · {INCIDENT_TYPE_LABELS[inc.incident_type]} ({inc.quantity}x {inc.product_name})
                              </span>
                              <OwnerTag ownerId={inc.owner_id_snapshot} />
                            </div>
                            <p className="text-slate-500">
                              {inc.description} · Status: <strong>{inc.approval_status}</strong>
                              {inc.approved_by_name ? ` by ${inc.approved_by_name}` : ''}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="font-mono-num font-bold text-slate-900">
                              Approved: {formatMoney(inc.approved_adjustment_amount, currency)}
                            </p>
                            <p className="font-mono-num text-[11px] text-slate-500">
                              Requested: {formatMoney(inc.requested_adjustment_amount, currency)}
                            </p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* VIEW 2: ISSUE DRINKS TO WAITER */}
      {subView === 'ISSUE' && (
        <div className="grid gap-5 lg:grid-cols-[1fr_360px]">
          <div className="space-y-4">
            {/* Step 1: Large Touch Waiter Selector */}
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900">1. Select Registered Waiter</h2>
                <input
                  type="search"
                  value={issueWaiterQuery}
                  onChange={(e) => setIssueWaiterQuery(e.target.value)}
                  placeholder="Find waiter..."
                  className="min-h-[38px] rounded-lg border border-slate-300 px-3 text-xs"
                />
              </div>

              {activeWaiters.length === 0 ? (
                <p className="text-xs text-slate-500">No active waiters available. Ask an Admin to register waiters first.</p>
              ) : (
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {activeWaiters
                    .filter((w) => {
                      const q = issueWaiterQuery.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        w.full_name.toLowerCase().includes(q) ||
                        w.waiter_code.toLowerCase().includes(q) ||
                        w.employee_number.toLowerCase().includes(q)
                      );
                    })
                    .map((w) => {
                      const active = issueWaiterId === w.id;
                      return (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => setIssueWaiterId(w.id)}
                          className={`flex min-h-[56px] flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition-colors ${
                            active
                              ? 'border-teal-700 bg-teal-700 text-white'
                              : 'border-slate-200 bg-slate-50 text-slate-900 hover:bg-slate-100'
                          }`}
                        >
                          <span className="w-full truncate text-xs font-bold">{w.full_name}</span>
                          <span className={`font-mono-num text-[11px] ${active ? 'text-teal-100' : 'text-slate-500'}`}>
                            {w.waiter_code} · Bal {formatMoney(w.summary.outstandingBalance, currency)}
                          </span>
                        </button>
                      );
                    })}
                </div>
              )}
            </div>

            {/* Step 2: Combined Product Catalogue */}
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold text-slate-900">2. Select Drinks from Combined Inventory</h2>
                <span className="text-[11px] text-slate-500">Admin 1 &amp; Admin 2 ownership auto-tracked</span>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={productQuery}
                    onChange={(e) => setProductQuery(e.target.value)}
                    placeholder="Search drinks by name or SKU..."
                    className="min-h-[44px] w-full rounded-xl border border-slate-300 pr-3 pl-9 text-xs"
                  />
                </div>
                <select
                  value={productCategory}
                  onChange={(e) => setProductCategory(e.target.value)}
                  className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
                >
                  <option value="ALL">All Categories</option>
                  {categories.map((c) => (
                    <option key={c.id} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                {filteredProducts.map((p) => {
                  const isUnit = p.unit_type === 'CAN_UNIT';
                  const avail = isUnit ? p.unit_quantity : p.sealed_quantity;
                  const canShot = !isUnit && p.allow_shot_sales === 1;
                  const totalMl = p.remaining_volume_ml + p.sealed_quantity * p.bottle_size_ml;
                  return (
                    <div key={p.id} className="flex flex-col justify-between gap-2.5 rounded-xl border border-slate-200 p-3">
                      <div className="flex items-start gap-2.5">
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                          {p.image_url ? (
                            <img src={p.image_url} alt={p.name} className="h-full w-full object-cover" loading="lazy" />
                          ) : (
                            <Wine className="h-5 w-5 text-slate-300" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-sm font-bold text-slate-900">{p.name}</p>
                            <OwnerTag ownerId={p.owner_id} />
                          </div>
                          <p className="mt-0.5 text-[11px] text-slate-500">
                            {p.category_name || 'Drink'} ·{' '}
                            {isUnit
                              ? `${avail} units in stock`
                              : `${avail} sealed · ${p.opened_bottles_count} opened (${p.remaining_volume_ml}ml)`}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        {p.selling_price > 0 && (
                          <button
                            type="button"
                            disabled={avail <= 0}
                            onClick={() => addIssueProduct(p, isUnit ? 'UNIT' : 'SEALED_BOTTLE')}
                            className="flex min-h-[44px] flex-1 items-center justify-between rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-40"
                          >
                            <span>+ {isUnit ? 'Unit' : p.unit_type === 'DRUM' ? 'Drum' : 'Bottle'}</span>
                            <span className="font-mono-num">{formatMoney(p.selling_price, currency)}</span>
                          </button>
                        )}
                        {canShot &&
                          ((p.pour_variants ?? []).length > 0 ? (
                            (p.pour_variants ?? []).map((v) => (
                              <button
                                key={v.id}
                                type="button"
                                disabled={totalMl < v.volume_ml || v.selling_price <= 0}
                                onClick={() => addIssueProduct(p, 'SHOT', v)}
                                className="flex min-h-[44px] min-w-[125px] flex-1 items-center justify-between gap-2 rounded-xl bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-40"
                              >
                                <span className="truncate">
                                  + {v.label} ({v.volume_ml}ml)
                                </span>
                                <span className="font-mono-num">{formatMoney(v.selling_price, currency)}</span>
                              </button>
                            ))
                          ) : p.shot_selling_price > 0 ? (
                            <button
                              type="button"
                              disabled={totalMl < p.shot_size_ml}
                              onClick={() => addIssueProduct(p, 'SHOT')}
                              className="flex min-h-[44px] flex-1 items-center justify-between rounded-xl bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-40"
                            >
                              <span>+ Shot</span>
                              <span className="font-mono-num">{formatMoney(p.shot_selling_price, currency)}</span>
                            </button>
                          ) : null)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Desktop Issuance Summary Panel */}
          <div className="hidden lg:block">
            <div className="sticky top-20 space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
              <h2 className="text-sm font-bold text-slate-900">Issuance Slip</h2>
              <p className="text-xs text-slate-600">
                Waiter:{' '}
                <strong className="text-slate-900">
                  {selectedIssueWaiter ? `${selectedIssueWaiter.full_name} (${selectedIssueWaiter.waiter_code})` : 'None selected'}
                </strong>
              </p>

              {issueCart.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-400">Tap drinks on the left to add them to this issuance.</p>
              ) : (
                <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {issueCart.map((line) => (
                    <div key={line.key} className="flex items-center justify-between gap-2 rounded-xl border border-slate-100 bg-slate-50 p-2.5 text-xs">
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900">{line.productName}</p>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <OwnerTag ownerId={line.ownerId} />
                          <span className="font-mono-num text-slate-500">{formatMoney(line.unitPrice, currency)}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => updateIssueQty(line.key, -1)}
                          className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white"
                          aria-label="Decrease quantity"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="font-mono-num w-6 text-center font-bold">{line.quantity}</span>
                        <button
                          type="button"
                          onClick={() => updateIssueQty(line.key, 1)}
                          className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white"
                          aria-label="Increase quantity"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <input
                type="text"
                value={issueNotes}
                onChange={(e) => setIssueNotes(e.target.value)}
                placeholder="Optional note (e.g. Table 4 / VIP)"
                className="min-h-[40px] w-full rounded-xl border border-slate-300 px-3 text-xs"
              />

              <div className="space-y-1 border-t border-slate-200 pt-3 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Admin 1 Attribution</span>
                  <span className="font-mono-num font-semibold text-indigo-800">{formatMoney(issueTotals.admin1, currency)}</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Admin 2 Attribution</span>
                  <span className="font-mono-num font-semibold text-amber-900">{formatMoney(issueTotals.admin2, currency)}</span>
                </div>
                <div className="flex justify-between pt-1 text-sm font-bold text-slate-900">
                  <span>Total Issuance Value</span>
                  <span className="font-mono-num">{formatMoney(issueTotals.total, currency)}</span>
                </div>
              </div>

              <button
                type="button"
                disabled={issuing || !issueWaiterId || issueCart.length === 0}
                onClick={handleConfirmIssuance}
                className="min-h-[48px] w-full rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
              >
                {issuing ? 'Recording Issuance...' : 'Confirm Drink Issuance'}
              </button>
            </div>
          </div>

          {/* Mobile Sticky Issuance Bar */}
          {issueCart.length > 0 && (
            <div className="fixed right-0 bottom-16 left-0 z-30 border-t border-slate-200 bg-white p-3 shadow-lg lg:hidden">
              <button
                type="button"
                onClick={() => setMobileIssueCartOpen(true)}
                className="flex min-h-[48px] w-full items-center justify-between rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white"
              >
                <span>
                  {selectedIssueWaiter ? selectedIssueWaiter.full_name : 'Select Waiter'} · {issueTotals.count} item(s)
                </span>
                <span className="font-mono-num text-sm font-bold">{formatMoney(issueTotals.total, currency)} · Review</span>
              </button>
            </div>
          )}

          {mobileIssueCartOpen && (
            <div className="fixed inset-0 z-50 flex flex-col justify-end bg-slate-950/60 backdrop-blur-xs lg:hidden">
              <div className="max-h-[85vh] space-y-4 overflow-y-auto rounded-t-3xl bg-white p-5">
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-bold text-slate-900">Confirm Issuance</h3>
                  <button
                    type="button"
                    onClick={() => setMobileIssueCartOpen(false)}
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <p className="text-xs text-slate-600">
                  Waiter: <strong>{selectedIssueWaiter?.full_name ?? 'None selected'}</strong>
                </p>
                <div className="space-y-2">
                  {issueCart.map((line) => (
                    <div key={line.key} className="flex items-center justify-between rounded-xl border border-slate-200 p-3 text-xs">
                      <div>
                        <p className="font-bold text-slate-900">{line.productName}</p>
                        <div className="mt-0.5 flex items-center gap-1.5">
                          <OwnerTag ownerId={line.ownerId} />
                          <span className="font-mono-num">{formatMoney(line.unitPrice * line.quantity, currency)}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => updateIssueQty(line.key, -1)}
                          className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300"
                        >
                          <Minus className="h-4 w-4" />
                        </button>
                        <span className="font-mono-num w-6 text-center font-bold">{line.quantity}</span>
                        <button
                          type="button"
                          onClick={() => updateIssueQty(line.key, 1)}
                          className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-300"
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="space-y-1 border-t border-slate-200 pt-3 text-xs">
                  <div className="flex justify-between">
                    <span>Admin 1 Share</span>
                    <span className="font-mono-num font-semibold text-indigo-800">{formatMoney(issueTotals.admin1, currency)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>Admin 2 Share</span>
                    <span className="font-mono-num font-semibold text-amber-900">{formatMoney(issueTotals.admin2, currency)}</span>
                  </div>
                  <div className="flex justify-between text-sm font-bold text-slate-900">
                    <span>Total Issuance Due</span>
                    <span className="font-mono-num">{formatMoney(issueTotals.total, currency)}</span>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={issuing || !issueWaiterId || issueCart.length === 0}
                  onClick={handleConfirmIssuance}
                  className="min-h-[48px] w-full rounded-xl bg-teal-700 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {issuing ? 'Recording Issuance...' : 'Confirm Drink Issuance'}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* VIEW 3: SINGLE WAITER ACCOUNT & RECONCILIATION */}
      {subView === 'ACCOUNT' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setSubView('OVERVIEW')}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>All Waiters</span>
            </button>

            {account && (
              <div className="flex flex-wrap gap-2">
                {account.waiter.employment_status === 'ACTIVE' && (
                  <button
                    type="button"
                    onClick={() => startIssuanceForWaiter(account.waiter.id)}
                    className="min-h-[40px] rounded-xl bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    + Issue More Drinks
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setIncidentTarget({ issuance: null, item: null, waiterId: account.waiter.id });
                    setIncProductId(catalog[0] ? String(catalog[0].id) : '');
                    setIncQty('1');
                    setIncType('SPILLED');
                    setIncDesc('');
                    setIncReqAmount('');
                  }}
                  className="min-h-[40px] rounded-xl border border-amber-300 bg-amber-50 px-3.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Log Incident / Damage
                </button>
              </div>
            )}
          </div>

          {accountLoading || !account ? (
            <div className="h-48 animate-pulse rounded-2xl border border-slate-200 bg-white" />
          ) : (
            <>
              {/* Waiter Account Balance Formula Card */}
              <div className="rounded-2xl border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-slate-900">{account.waiter.full_name}</h2>
                    <p className="text-xs text-slate-500">
                      <span className="font-mono-num">{account.waiter.waiter_code}</span> · Employee #{account.waiter.employee_number}
                      {account.waiter.phone ? ` · ${account.waiter.phone}` : ''} · {account.waiter.employment_status}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xs font-medium text-slate-500">Outstanding Balance</p>
                    <p
                      className={`font-mono-num text-2xl font-bold ${
                        account.summary.outstandingBalance > 0 ? 'text-rose-700' : 'text-teal-700'
                      }`}
                    >
                      {formatMoney(account.summary.outstandingBalance, currency)}
                    </p>
                  </div>
                </div>

                <div className="mt-4 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-3 lg:grid-cols-6">
                  <div>
                    <p className="text-[11px] text-slate-500">Total Issued</p>
                    <p className="font-mono-num text-sm font-bold text-slate-900">
                      {formatMoney(account.summary.issuedTotal, currency)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Money Returned</p>
                    <p className="font-mono-num text-sm font-bold text-teal-700">
                      − {formatMoney(account.summary.collectedTotal, currency)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Approved Returns</p>
                    <p className="font-mono-num text-sm font-bold text-slate-800">
                      − {formatMoney(account.summary.returnsTotal, currency)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Approved Adjustments</p>
                    <p className="font-mono-num text-sm font-bold text-amber-800">
                      − {formatMoney(account.summary.adjustmentsTotal, currency)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Owed to Admin 1</p>
                    <p className="font-mono-num text-sm font-bold text-indigo-800">
                      {formatMoney(account.summary.admin1Outstanding, currency)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-slate-500">Owed to Admin 2</p>
                    <p className="font-mono-num text-sm font-bold text-amber-900">
                      {formatMoney(account.summary.admin2Outstanding, currency)}
                    </p>
                  </div>
                </div>
              </div>

              {/* Money Collection Form + Outstanding Issuances */}
              <div className="grid gap-5 lg:grid-cols-[400px_1fr]">
                {/* Collect Money Form */}
                <form onSubmit={handleRecordCollection} className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Wallet className="h-4 w-4 text-teal-700" />
                      <h3 className="text-sm font-bold text-slate-900">Collect Order Payment</h3>
                    </div>
                  </div>

                  {account.summary.outstandingBalance <= 0.005 ? (
                    <p className="rounded-xl bg-teal-50 p-3 text-xs text-teal-800">
                      All issuances for this waiter are settled.
                    </p>
                  ) : (
                    <>
                      {/* Pay One Order at a Time vs All Open Orders */}
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">Payment Scope</label>
                        <div className="mt-1 grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                          <button
                            type="button"
                            onClick={() => {
                              setCollectionScope('SINGLE');
                              const openList = account.issuances
                                .filter((i) => i.status === 'OPEN' || i.status === 'PARTIAL')
                                .sort((a, b) => a.id - b.id);
                              if (selectedIssuanceIds.length === 0 && openList.length > 0) {
                                setSelectedIssuanceIds([openList[0]!.id]);
                              }
                            }}
                            className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold ${
                              collectionScope === 'SINGLE' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                            }`}
                          >
                            One Order at a Time
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCollectionScope('ALL');
                              setSelectedIssuanceIds([]);
                            }}
                            className={`min-h-[38px] rounded-lg px-2 text-xs font-semibold ${
                              collectionScope === 'ALL' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                            }`}
                          >
                            All Open Orders
                          </button>
                        </div>
                      </div>

                      {collectionScope === 'SINGLE' && (
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">Select Order to Pay</label>
                          <select
                            value={selectedIssuanceIds[0] ? String(selectedIssuanceIds[0]) : ''}
                            onChange={(e) => {
                              const id = Number(e.target.value);
                              setSelectedIssuanceIds(id > 0 ? [id] : []);
                              setCollectMode('FULL');
                            }}
                            className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800"
                          >
                            {account.issuances
                              .filter((i) => i.status === 'OPEN' || i.status === 'PARTIAL')
                              .map((iss) => {
                                const rem = Math.max(
                                  0,
                                  iss.total_amount - iss.paid_amount - iss.returned_amount - iss.adjusted_amount
                                );
                                return (
                                  <option key={iss.id} value={String(iss.id)}>
                                    {iss.issuance_ref} · Bal {formatMoney(rem, currency)} ({iss.items.length} drink
                                    {iss.items.length === 1 ? '' : 's'})
                                  </option>
                                );
                              })}
                          </select>
                          <p className="mt-1 text-[11px] text-slate-500">
                            Or tap <strong>Pay This Order</strong> / <strong>Pay 1 Drink</strong> on any row on the right.
                          </p>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-1">
                        <button
                          type="button"
                          onClick={() => setCollectMode('FULL')}
                          className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                            collectMode === 'FULL' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                          }`}
                        >
                          {collectionScope === 'SINGLE' ? 'Full Order' : 'Full All Orders'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCollectMode('PARTIAL');
                            setCashInput('');
                            setMpesaInput('');
                          }}
                          className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                            collectMode === 'PARTIAL' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                          }`}
                        >
                          Partial / 1 Drink
                        </button>
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700">Payment Method</label>
                        <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                          {(['CASH', 'MPESA', 'SPLIT'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              onClick={() => setPaymentMethod(m)}
                              className={`min-h-[42px] rounded-xl border px-1.5 text-[11px] font-semibold ${
                                paymentMethod === m
                                  ? 'border-teal-700 bg-teal-700 text-white'
                                  : 'border-slate-300 bg-white text-slate-700'
                              }`}
                            >
                              {m === 'MPESA' ? 'M-Pesa' : m === 'CASH' ? 'Cash' : 'Both (Cash+M-Pesa)'}
                            </button>
                          ))}
                        </div>
                      </div>

                      {paymentMethod !== 'MPESA' && (
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">Cash Received</label>
                          <div className="mt-1 flex gap-2">
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              required={paymentMethod === 'CASH'}
                              value={cashInput}
                              onChange={(e) => {
                                setCollectMode('PARTIAL');
                                setCashInput(e.target.value);
                              }}
                              placeholder="0.00"
                              className="font-mono-num min-h-[44px] flex-1 rounded-xl border border-slate-300 px-3 text-sm"
                            />
                            {paymentMethod === 'SPLIT' && (
                              <button
                                type="button"
                                onClick={() => {
                                  const rest = Math.max(0, Number((targetRemainingTotal - Number(cashInput || 0)).toFixed(2)));
                                  setCollectMode('PARTIAL');
                                  setMpesaInput(String(rest));
                                }}
                                className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              >
                                Rest M-Pesa
                              </button>
                            )}
                          </div>
                        </div>
                      )}

                      {paymentMethod !== 'CASH' && (
                        <>
                          <div>
                            <label className="block text-xs font-semibold text-slate-700">M-Pesa Amount</label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              required={paymentMethod === 'MPESA'}
                              value={mpesaInput}
                              onChange={(e) => {
                                setCollectMode('PARTIAL');
                                setMpesaInput(e.target.value);
                              }}
                              placeholder="0.00"
                              className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold text-slate-700">M-Pesa Reference</label>
                            <input
                              type="text"
                              value={mpesaRef}
                              onChange={(e) => setMpesaRef(e.target.value)}
                              placeholder="e.g. QK84T92X10"
                              className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm uppercase"
                            />
                          </div>
                        </>
                      )}

                      <div>
                        <label className="block text-xs font-semibold text-slate-700">Allocation Policy</label>
                        <select
                          value={allocationPolicy}
                          onChange={(e) => setAllocationPolicy(e.target.value as 'OLDEST_FIRST' | 'PROPORTIONAL')}
                          className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
                        >
                          <option value="OLDEST_FIRST">Oldest Outstanding Issuance First</option>
                          <option value="PROPORTIONAL">Proportional Across Selected Balances</option>
                        </select>
                        <p className="mt-1 text-[11px] text-slate-500">
                          {selectedIssuanceIds.length > 0
                            ? `Applying to ${selectedIssuanceIds.length} selected issuance(s).`
                            : 'Applying across all open issuances (or check specific issuances on the right).'}
                        </p>
                      </div>

                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                        <p className="font-bold text-slate-800">Admin Allocation Preview</p>
                        <div className="flex justify-between">
                          <span>Admin 1 Credit</span>
                          <span className="font-mono-num font-bold text-indigo-800">
                            {formatMoney(allocationPreview.admin1, currency)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span>Admin 2 Credit</span>
                          <span className="font-mono-num font-bold text-amber-900">
                            {formatMoney(allocationPreview.admin2, currency)}
                          </span>
                        </div>
                      </div>

                      <input
                        type="text"
                        value={collectNotes}
                        onChange={(e) => setCollectNotes(e.target.value)}
                        placeholder="Optional collection notes"
                        className="min-h-[40px] w-full rounded-xl border border-slate-300 px-3 text-xs"
                      />

                      <button
                        type="submit"
                        disabled={collecting || collectionAmount <= 0}
                        className="min-h-[48px] w-full rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                      >
                        {collecting
                          ? 'Confirming Collection...'
                          : `Confirm Collection (${formatMoney(collectionAmount, currency)})`}
                      </button>
                    </>
                  )}
                </form>

                {/* Independent Issuances List */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">
                      Handed-Out Orders ({account.issuances.length})
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      Pay one order or one drink at a time as cash comes in
                    </span>
                  </div>

                  {account.issuances.length === 0 ? (
                    <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                      No drinks issued to this waiter yet.
                    </div>
                  ) : (
                    account.issuances.map((iss) => {
                      const rem = Math.max(0, iss.total_amount - iss.paid_amount - iss.returned_amount - iss.adjusted_amount);
                      const isOpen = iss.status === 'OPEN' || iss.status === 'PARTIAL';
                      const isChecked = collectionScope === 'SINGLE' && selectedIssuanceIds.includes(iss.id);

                      return (
                        <div
                          key={iss.id}
                          className={`space-y-3 rounded-2xl border bg-white p-4 ${
                            isChecked ? 'border-teal-600 ring-1 ring-teal-600/20' : 'border-slate-200'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="flex items-start gap-2.5">
                              {isOpen && (
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={() => {
                                    setCollectionScope('SINGLE');
                                    setSelectedIssuanceIds((prev) =>
                                      prev.includes(iss.id) ? prev.filter((x) => x !== iss.id) : [...prev, iss.id]
                                    );
                                  }}
                                  className="mt-1 h-4 w-4"
                                  aria-label={`Select order ${iss.issuance_ref}`}
                                />
                              )}
                              <div>
                                <p className="text-sm font-bold text-slate-900">
                                  <span className="font-mono-num">{iss.issuance_ref}</span> · {iss.status}
                                </p>
                                <p className="text-xs text-slate-500">
                                  Issued {formatDateTime(iss.issued_at)} by {iss.cashier_name}
                                  {iss.notes ? ` · "${iss.notes}"` : ''}
                                </p>
                              </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-2.5">
                              <div className="text-right">
                                <p className="font-mono-num text-sm font-bold text-slate-900">
                                  Due: {formatMoney(iss.total_amount, currency)}
                                </p>
                                <p className="font-mono-num text-xs text-slate-600">
                                  Remaining:{' '}
                                  <strong className={rem > 0 ? 'text-rose-700' : 'text-teal-700'}>
                                    {formatMoney(rem, currency)}
                                  </strong>
                                </p>
                              </div>
                              {isOpen && rem > 0.005 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openPayTargetModal({
                                      waiterId: account.waiter.id,
                                      waiterName: account.waiter.full_name,
                                      issuance: iss,
                                    })
                                  }
                                  className="min-h-[38px] rounded-xl bg-teal-700 px-3 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap"
                                >
                                  Pay This Order
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Items */}
                          <div className="divide-y divide-slate-100 rounded-xl border border-slate-100 bg-slate-50/70 px-3">
                            {iss.items.map((it) => {
                              const itemRem = Math.max(
                                0,
                                it.total_amount_due - it.paid_amount - it.returned_amount - it.adjusted_amount
                              );
                              const pendingRetQty = it.pending_return_quantity ?? 0;
                              const canReturnQty = Math.max(
                                0,
                                it.quantity - it.returned_quantity - pendingRetQty - it.adjusted_quantity
                              );
                              const oneUnitAmt = Number(
                                Math.min(itemRem, it.unit_selling_price_snapshot).toFixed(2)
                              );
                              return (
                                <div key={it.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                                  <div>
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="font-semibold text-slate-900">
                                        {it.quantity}x {it.product_name_snapshot}
                                      </span>
                                      <OwnerTag ownerId={it.owner_id_snapshot} />
                                      {pendingRetQty > 0 && (
                                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                                          {pendingRetQty} return pending
                                        </span>
                                      )}
                                    </div>
                                    <p className="font-mono-num text-[11px] text-slate-500">
                                      @ {formatMoney(it.unit_selling_price_snapshot, currency)} ={' '}
                                      {formatMoney(it.total_amount_due, currency)} · Paid {formatMoney(it.paid_amount, currency)}
                                      {it.returned_amount > 0 ? ` · Ret ${formatMoney(it.returned_amount, currency)}` : ''}
                                      {it.adjusted_amount > 0 ? ` · Adj ${formatMoney(it.adjusted_amount, currency)}` : ''}
                                      {itemRem > 0.005 ? ` · Rem ${formatMoney(itemRem, currency)}` : ' · Settled'}
                                    </p>
                                  </div>

                                  {iss.status !== 'REVERSED' && itemRem > 0.005 && (
                                    <div className="flex flex-wrap gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          openPayTargetModal({
                                            waiterId: account.waiter.id,
                                            waiterName: account.waiter.full_name,
                                            issuance: iss,
                                            item: it,
                                          })
                                        }
                                        className="min-h-[36px] rounded-lg bg-teal-700 px-2.5 text-[11px] font-semibold text-white hover:bg-teal-800 whitespace-nowrap"
                                      >
                                        {itemRem > oneUnitAmt + 0.005
                                          ? `Pay 1 (${formatMoney(oneUnitAmt, currency)})`
                                          : `Pay (${formatMoney(itemRem, currency)})`}
                                      </button>
                                      {canReturnQty > 0 && (
                                        <button
                                          type="button"
                                          onClick={() => openReturnModal(iss, it)}
                                          className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                                        >
                                          Return
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setModalError(null);
                                          setIncidentTarget({ issuance: iss, item: it, waiterId: iss.waiter_id });
                                          setIncProductId(String(it.product_id));
                                          setIncQty('1');
                                          setIncType('SPILLED');
                                          setIncDesc('');
                                          setIncReqAmount(String(it.unit_selling_price_snapshot));
                                        }}
                                        className="min-h-[36px] rounded-lg border border-amber-300 bg-white px-2.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-50"
                                      >
                                        Incident
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>

                          {isAdmin &&
                            iss.status === 'OPEN' &&
                            iss.paid_amount === 0 &&
                            iss.returned_amount === 0 &&
                            iss.adjusted_amount === 0 && (
                              <div className="flex justify-end">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setModalError(null);
                                    setReverseModal({ type: 'issuance', id: iss.id, label: iss.issuance_ref });
                                  }}
                                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-rose-200 px-2.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  <span>Reverse Issuance</span>
                                </button>
                              </div>
                            )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Account Collections, Returns & Incidents History */}
              <div className="grid gap-5 lg:grid-cols-3">
                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <h3 className="mb-3 text-sm font-bold text-slate-900">Money Collections ({account.collections.length})</h3>
                  <div className="divide-y divide-slate-100 text-xs">
                    {account.collections.length === 0 ? (
                      <p className="py-4 text-slate-500">No payments collected yet.</p>
                    ) : (
                      account.collections.map((c) => (
                        <div key={c.id} className="space-y-1 py-2.5">
                          <div className="flex justify-between font-bold">
                            <span className="font-mono-num text-slate-900">{c.collection_ref}</span>
                            <span className={c.status === 'REVERSED' ? 'line-through text-slate-400 font-mono-num' : 'text-teal-700 font-mono-num'}>
                              {formatMoney(c.amount_received, currency)}
                            </span>
                          </div>
                          <p className="text-slate-500">
                            {c.payment_method} · A1 {formatMoney(c.admin1_allocated, currency)} / A2{' '}
                            {formatMoney(c.admin2_allocated, currency)}
                          </p>
                          <p className="text-[11px] text-slate-400">
                            By {c.cashier_name} · {formatDateTime(c.collected_at)}
                          </p>
                          {isAdmin && c.status === 'COMPLETED' && (
                            <button
                              type="button"
                              onClick={() =>
                                setReverseModal({ type: 'collection', id: c.id, label: c.collection_ref })
                              }
                              className="text-[11px] font-semibold text-rose-700 hover:underline"
                            >
                              Reverse Collection
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <h3 className="mb-3 text-sm font-bold text-slate-900">Returned Drinks ({account.returns.length})</h3>
                  <div className="divide-y divide-slate-100 text-xs">
                    {account.returns.length === 0 ? (
                      <p className="py-4 text-slate-500">No returned drinks recorded.</p>
                    ) : (
                      account.returns.map((r) => (
                        <div key={r.id} className="space-y-1 py-2.5">
                          <div className="flex items-center justify-between gap-2 font-bold">
                            <span className={r.status === 'REVERSED' ? 'line-through text-slate-400' : 'text-slate-900'}>
                              {r.quantity_returned}x {r.product_name}
                            </span>
                            <OwnerTag ownerId={r.owner_id_snapshot} />
                          </div>
                          <p className="font-mono-num text-[11px] text-slate-500">
                            {r.return_ref} · Credit {formatMoney(r.credit_amount, currency)}
                          </p>
                          <p className="text-slate-500">
                            {r.condition} · {r.status === 'REVERSED' ? 'REVERSED' : r.verification_status} ·{' '}
                            {r.stock_restored ? 'Stock Restored' : 'No Stock Restored'}
                          </p>
                          {r.notes && <p className="text-[11px] text-slate-500">&ldquo;{r.notes}&rdquo;</p>}
                          <p className="text-[11px] text-slate-400">
                            Logged by {r.recorded_by_name} · {formatDateTime(r.created_at)}
                          </p>
                          {isAdmin && r.verification_status === 'PENDING' && r.status === 'ACTIVE' && (
                            <div className="flex flex-wrap gap-1.5 pt-1">
                              <button
                                type="button"
                                onClick={() => void handleVerifyReturn(r.id, true, false)}
                                className="min-h-[32px] rounded-lg bg-teal-700 px-2.5 text-[11px] font-semibold text-white"
                              >
                                {r.condition === 'UNOPENED' ? 'Verify & Restock' : 'Acknowledge'}
                              </button>
                              {r.condition !== 'UNOPENED' && (
                                <button
                                  type="button"
                                  onClick={() => void handleVerifyReturn(r.id, true, true)}
                                  className="min-h-[32px] rounded-lg border border-teal-300 bg-teal-50 px-2.5 text-[11px] font-semibold text-teal-800"
                                >
                                  Approve + Credit
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleVerifyReturn(r.id, false)}
                                className="min-h-[32px] rounded-lg border border-rose-200 px-2.5 text-[11px] font-semibold text-rose-700"
                              >
                                Reject
                              </button>
                            </div>
                          )}
                          {isAdmin && r.status === 'ACTIVE' && (
                            <button
                              type="button"
                              onClick={() => {
                                setModalError(null);
                                setReverseModal({ type: 'return', id: r.id, label: r.return_ref });
                              }}
                              className="text-[11px] font-semibold text-rose-700 hover:underline"
                            >
                              Reverse Return
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-2xl border border-slate-200 bg-white p-4">
                  <h3 className="mb-3 text-sm font-bold text-slate-900">Incidents &amp; Adjustments ({account.incidents.length})</h3>
                  <div className="divide-y divide-slate-100 text-xs">
                    {account.incidents.length === 0 ? (
                      <p className="py-4 text-slate-500">No damaged/lost/spilled incidents.</p>
                    ) : (
                      account.incidents.map((inc) => (
                        <div key={inc.id} className="space-y-1 py-2.5">
                          <div className="flex items-center justify-between gap-2 font-bold">
                            <span>
                              {INCIDENT_TYPE_LABELS[inc.incident_type]} · {inc.quantity}x {inc.product_name}
                            </span>
                            <OwnerTag ownerId={inc.owner_id_snapshot} />
                          </div>
                          <p className="text-slate-600">{inc.description}</p>
                          <p className="text-slate-500">
                            Status: <strong>{inc.approval_status}</strong> · Approved{' '}
                            <span className="font-mono-num">{formatMoney(inc.approved_adjustment_amount, currency)}</span>
                          </p>
                          {isAdmin && inc.approval_status === 'PENDING' && inc.status === 'ACTIVE' && (
                            <div className="flex gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewIncidentId(inc.id);
                                  setReviewApprove(true);
                                  setReviewAmount(String(inc.requested_adjustment_amount));
                                  setReviewReason('');
                                }}
                                className="min-h-[32px] rounded-lg bg-teal-700 px-2.5 text-[11px] font-semibold text-white"
                              >
                                Approve Adj.
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setReviewIncidentId(inc.id);
                                  setReviewApprove(false);
                                  setReviewAmount('0');
                                  setReviewReason('');
                                }}
                                className="min-h-[32px] rounded-lg border border-rose-200 px-2.5 text-[11px] font-semibold text-rose-700"
                              >
                                Reject
                              </button>
                            </div>
                          )}
                          {isAdmin && inc.approval_status === 'APPROVED' && inc.status === 'ACTIVE' && (
                            <button
                              type="button"
                              onClick={() =>
                                setReverseModal({ type: 'incident', id: inc.id, label: inc.incident_ref })
                              }
                              className="text-[11px] font-semibold text-rose-700 hover:underline"
                            >
                              Reverse Adjustment
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* VIEW 3B: DEDICATED RETURN DRINKS SECTION */}
      {subView === 'RETURNS' && (
        <div className="grid gap-5 lg:grid-cols-[420px_1fr]">
          {/* Left: Record Return from Waiter's Handed-Out Drinks */}
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Record a Returned Drink</h2>
              <p className="text-xs text-slate-500">
                Select the waiter who brought back a drink, then choose the handed-out drink order below.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700">Select Waiter</label>
              <select
                value={returnPickerWaiterId ? String(returnPickerWaiterId) : ''}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  setReturnPickerWaiterId(id > 0 ? id : null);
                  if (id > 0) {
                    void loadReturnPickerAccount(id);
                  } else {
                    setReturnPickerAccount(null);
                  }
                }}
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800"
              >
                <option value="">-- Choose a waiter --</option>
                {(dashboard?.waiters ?? []).map((w) => (
                  <option key={w.id} value={String(w.id)}>
                    {w.full_name} ({w.waiter_code}) · {w.summary.openIssuancesCount} open order(s)
                  </option>
                ))}
              </select>
            </div>

            {returnPickerLoading ? (
              <div className="h-32 animate-pulse rounded-xl bg-slate-100" />
            ) : !returnPickerWaiterId ? (
              <div className="rounded-xl border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                Choose a waiter above to see their handed-out drinks eligible for return.
              </div>
            ) : !returnPickerAccount ? null : (
              (() => {
                const returnableEntries = returnPickerAccount.issuances.flatMap((iss) =>
                  iss.status === 'REVERSED'
                    ? []
                    : iss.items
                        .map((it) => {
                          const itemRem = Math.max(
                            0,
                            it.total_amount_due - it.paid_amount - it.returned_amount - it.adjusted_amount
                          );
                          const pendingQty = it.pending_return_quantity ?? 0;
                          const canReturnQty = Math.max(
                            0,
                            it.quantity - it.returned_quantity - pendingQty - it.adjusted_quantity
                          );
                          return { iss, it, itemRem, pendingQty, canReturnQty };
                        })
                        .filter((entry) => entry.itemRem > 0.005 && entry.canReturnQty > 0)
                );

                if (returnableEntries.length === 0) {
                  return (
                    <div className="rounded-xl bg-slate-50 p-5 text-center text-xs text-slate-500">
                      {returnPickerAccount.waiter.full_name} has no unpaid returnable drinks right now.
                    </div>
                  );
                }

                return (
                  <div className="space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
                    {returnableEntries.map(({ iss, it, itemRem, canReturnQty }) => (
                      <div key={it.id} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-xs space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-bold text-slate-900">
                              {it.quantity}x {it.product_name_snapshot}
                            </p>
                            <p className="font-mono-num text-[11px] text-slate-500">
                              {iss.issuance_ref} · {formatDateTime(iss.issued_at)}
                            </p>
                          </div>
                          <OwnerTag ownerId={it.owner_id_snapshot} />
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] text-slate-600">
                            Returnable: <strong>{canReturnQty}</strong> · Rem{' '}
                            <strong className="font-mono-num">{formatMoney(itemRem, currency)}</strong>
                          </span>
                          <button
                            type="button"
                            onClick={() => openReturnModal(iss, it)}
                            className="min-h-[36px] rounded-lg bg-slate-900 px-3 text-[11px] font-semibold text-white hover:bg-slate-800"
                          >
                            Return Drink
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()
            )}
          </div>

          {/* Right: Returned Drinks Log & Verification Queue */}
          <div className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Returned Drinks History &amp; Verification</h2>
                <p className="text-xs text-slate-500">
                  Unopened returns restore owner stock after verification; opened or damaged returns require admin confirmation.
                </p>
              </div>
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                {(
                  [
                    { id: 'ALL', label: 'All' },
                    { id: 'PENDING', label: 'Pending' },
                    { id: 'APPROVED', label: 'Approved' },
                    { id: 'OTHER', label: 'Rejected/Reversed' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setReturnsFilter(f.id)}
                    className={`min-h-[32px] rounded-md px-2.5 text-[11px] font-semibold ${
                      returnsFilter === f.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {(() => {
              const allReturns = dashboard?.recentReturns ?? [];
              const filtered = allReturns.filter((r) => {
                if (returnsFilter === 'PENDING') return r.status === 'ACTIVE' && r.verification_status === 'PENDING';
                if (returnsFilter === 'APPROVED') return r.status === 'ACTIVE' && r.verification_status === 'APPROVED';
                if (returnsFilter === 'OTHER') return r.status === 'REVERSED' || r.verification_status === 'REJECTED';
                return true;
              });

              if (filtered.length === 0) {
                return (
                  <p className="py-10 text-center text-xs text-slate-500">
                    No returned drinks match this filter.
                  </p>
                );
              }

              return (
                <div className="divide-y divide-slate-100">
                  {filtered.map((r) => (
                    <div key={r.id} className="space-y-2 py-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-num text-[11px] font-bold text-slate-500">{r.return_ref}</span>
                          <span
                            className={`font-bold ${
                              r.status === 'REVERSED' ? 'line-through text-slate-400' : 'text-slate-900'
                            }`}
                          >
                            {r.waiter_name} · {r.quantity_returned}x {r.product_name}
                          </span>
                          <OwnerTag ownerId={r.owner_id_snapshot} />
                        </div>
                        <span className="font-mono-num font-bold text-slate-900">
                          Credit {formatMoney(r.credit_amount, currency)}
                        </span>
                      </div>

                      <p className="text-slate-600">
                        Condition: <strong>{r.condition}</strong> · Status:{' '}
                        <strong>{r.status === 'REVERSED' ? 'REVERSED' : r.verification_status}</strong> ·{' '}
                        {r.stock_restored ? 'Restored to stock' : 'Not restocked'} · Logged by {r.recorded_by_name} ·{' '}
                        {formatDateTime(r.created_at)}
                        {r.verified_by_name ? ` · Verified by ${r.verified_by_name}` : ''}
                      </p>
                      {r.notes && <p className="text-[11px] text-slate-500">Note: &ldquo;{r.notes}&rdquo;</p>}

                      {isAdmin && r.status === 'ACTIVE' && (
                        <div className="flex flex-wrap gap-2 pt-0.5">
                          {r.verification_status === 'PENDING' && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleVerifyReturn(r.id, true, false)}
                                className="min-h-[34px] rounded-lg bg-teal-700 px-3 text-[11px] font-semibold text-white"
                              >
                                {r.condition === 'UNOPENED'
                                  ? 'Verify & Restock to Owner Inventory'
                                  : 'Acknowledge (Keep Balance)'}
                              </button>
                              {r.condition !== 'UNOPENED' && (
                                <button
                                  type="button"
                                  onClick={() => void handleVerifyReturn(r.id, true, true)}
                                  className="min-h-[34px] rounded-lg border border-teal-300 bg-teal-50 px-3 text-[11px] font-semibold text-teal-800"
                                >
                                  Approve + Credit Balance
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleVerifyReturn(r.id, false)}
                                className="min-h-[34px] rounded-lg border border-rose-200 px-3 text-[11px] font-semibold text-rose-700"
                              >
                                Reject
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setModalError(null);
                              setReverseModal({ type: 'return', id: r.id, label: r.return_ref });
                            }}
                            className="min-h-[34px] rounded-lg border border-rose-200 px-3 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                          >
                            Reverse Return
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* VIEW 4: ADMIN APPROVALS QUEUE */}
      {subView === 'APPROVALS' && isAdmin && dashboard && (
        <div className="grid gap-5 lg:grid-cols-2">
          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-bold text-slate-900">Pending Returned Drinks Verification</h2>
            {dashboard.recentReturns.filter((r) => r.verification_status === 'PENDING' && r.status === 'ACTIVE').length ===
            0 ? (
              <p className="py-6 text-center text-xs text-slate-500">No returned drinks awaiting verification.</p>
            ) : (
              dashboard.recentReturns
                .filter((r) => r.verification_status === 'PENDING' && r.status === 'ACTIVE')
                .map((r) => (
                  <div key={r.id} className="space-y-2 rounded-xl border border-slate-200 p-3.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900">
                        {r.waiter_name} · {r.quantity_returned}x {r.product_name}
                      </span>
                      <OwnerTag ownerId={r.owner_id_snapshot} />
                    </div>
                    <p className="text-slate-600">
                      Condition: <strong>{r.condition}</strong> · Credit value:{' '}
                      <span className="font-mono-num">{formatMoney(r.credit_amount, currency)}</span> · Recorded by{' '}
                      {r.recorded_by_name}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleVerifyReturn(r.id, true, false)}
                        className="min-h-[38px] rounded-xl bg-teal-700 px-3 text-xs font-semibold text-white"
                      >
                        {r.condition === 'UNOPENED'
                          ? 'Verify & Restock to Owner Inventory'
                          : 'Acknowledge (Keep Balance)'}
                      </button>
                      {r.condition !== 'UNOPENED' && (
                        <button
                          type="button"
                          onClick={() => void handleVerifyReturn(r.id, true, true)}
                          className="min-h-[38px] rounded-xl border border-teal-300 bg-teal-50 px-3 text-xs font-semibold text-teal-800"
                        >
                          Approve + Credit Balance
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleVerifyReturn(r.id, false)}
                        className="min-h-[38px] rounded-xl border border-rose-200 px-3 text-xs font-semibold text-rose-700"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                ))
            )}
          </div>

          <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5">
            <h2 className="text-sm font-bold text-slate-900">Pending Damaged / Lost / Adjustment Approvals</h2>
            {dashboard.recentIncidents.filter((i) => i.approval_status === 'PENDING' && i.status === 'ACTIVE').length ===
            0 ? (
              <p className="py-6 text-center text-xs text-slate-500">No pending incident adjustments.</p>
            ) : (
              dashboard.recentIncidents
                .filter((i) => i.approval_status === 'PENDING' && i.status === 'ACTIVE')
                .map((inc) => (
                  <div key={inc.id} className="space-y-2 rounded-xl border border-slate-200 p-3.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-slate-900">
                        {inc.waiter_name} · {INCIDENT_TYPE_LABELS[inc.incident_type]} ({inc.quantity}x {inc.product_name})
                      </span>
                      <OwnerTag ownerId={inc.owner_id_snapshot} />
                    </div>
                    <p className="text-slate-600">{inc.description}</p>
                    <p className="text-slate-500">
                      Requested adjustment:{' '}
                      <strong className="font-mono-num">{formatMoney(inc.requested_adjustment_amount, currency)}</strong> · Logged by{' '}
                      {inc.recorded_by_name}
                    </p>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setReviewIncidentId(inc.id);
                          setReviewApprove(true);
                          setReviewAmount(String(inc.requested_adjustment_amount));
                          setReviewReason('');
                        }}
                        className="min-h-[38px] rounded-xl bg-teal-700 px-3 text-xs font-semibold text-white"
                      >
                        Approve Adjustment
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReviewIncidentId(inc.id);
                          setReviewApprove(false);
                          setReviewAmount('0');
                          setReviewReason('');
                        }}
                        className="min-h-[38px] rounded-xl border border-rose-200 px-3 text-xs font-semibold text-rose-700"
                      >
                        Reject (Keep Balance)
                      </button>
                    </div>
                  </div>
                ))
            )}
          </div>
        </div>
      )}

      {/* VIEW 5: REGISTER & MANAGE WAITERS (ADMIN ONLY) */}
      {subView === 'REGISTER' && isAdmin && (
        <div className="grid gap-5 lg:grid-cols-[360px_1fr]">
          <form onSubmit={handleRegisterOrUpdateWaiter} className="space-y-3.5 rounded-2xl border border-slate-200 bg-white p-5">
            <div className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-teal-700" />
              <h2 className="text-sm font-bold text-slate-900">
                {editWaiter ? `Edit Waiter (${editWaiter.waiter_code})` : 'Register New Waiter'}
              </h2>
            </div>
            <p className="text-xs text-slate-500">
              Waiters are registered employee records for drink accountability and do NOT receive POS-GALAXY login credentials.
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Full Name</label>
              <input
                type="text"
                required
                value={regName}
                onChange={(e) => setRegName(e.target.value)}
                placeholder="e.g. John Kamau"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Employee Number</label>
              <input
                type="text"
                required
                value={regEmpNo}
                onChange={(e) => setRegEmpNo(e.target.value)}
                placeholder="e.g. EMP-104"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Phone Number (Optional)</label>
              <input
                type="tel"
                value={regPhone}
                onChange={(e) => setRegPhone(e.target.value)}
                placeholder="e.g. 0712 345 678"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div className="flex gap-2">
              {editWaiter && (
                <button
                  type="button"
                  onClick={() => {
                    setEditWaiter(null);
                    setRegName('');
                    setRegEmpNo('');
                    setRegPhone('');
                  }}
                  className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
              )}
              <button
                type="submit"
                className="min-h-[46px] flex-1 rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800"
              >
                {editWaiter ? 'Save Changes' : 'Register Waiter'}
              </button>
            </div>
          </form>

          <div className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900">
              Registered Waiters ({dashboard?.waiters.length ?? 0})
            </h2>
            {(dashboard?.waiters ?? []).map((w) => (
              <div key={w.id} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    {w.full_name} <span className="font-mono-num text-xs font-normal text-slate-500">({w.waiter_code})</span>
                  </p>
                  <p className="text-xs text-slate-500">
                    Emp #{w.employee_number}
                    {w.phone ? ` · ${w.phone}` : ''} · {w.employment_status} · Registered {formatDateTime(w.registered_at)}
                  </p>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditWaiter(w);
                      setRegName(w.full_name);
                      setRegEmpNo(w.employee_number);
                      setRegPhone(w.phone ?? '');
                    }}
                    className="min-h-[38px] rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void toggleWaiterStatus(w)}
                    className={`min-h-[38px] rounded-xl border px-3 text-xs font-semibold ${
                      w.employment_status === 'ACTIVE'
                        ? 'border-rose-200 text-rose-700 hover:bg-rose-50'
                        : 'border-teal-200 text-teal-800 hover:bg-teal-50'
                    }`}
                  >
                    {w.employment_status === 'ACTIVE' ? 'Deactivate' : 'Reactivate'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* MODAL: PAY SINGLE ORDER OR SINGLE HANDED-OUT DRINK */}
      {payTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleConfirmPayTarget} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {payTarget.item ? 'Pay Handed-Out Drink' : 'Pay Single Order'}
                </h2>
                <p className="text-xs text-slate-600">
                  {payTarget.waiterName} · <span className="font-mono-num">{payTarget.issuance.issuance_ref}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 text-slate-500"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-slate-900">
                  {payTarget.item
                    ? `${payTarget.item.quantity}x ${payTarget.item.product_name_snapshot}`
                    : `Full Order (${payTarget.issuance.items.length} item${payTarget.issuance.items.length === 1 ? '' : 's'})`}
                </span>
                {payTarget.item && <OwnerTag ownerId={payTarget.item.owner_id_snapshot} />}
              </div>
              <p className="font-mono-num text-slate-600">
                Remaining due on this {payTarget.item ? 'drink' : 'order'}:{' '}
                <strong className="text-slate-900">{formatMoney(payTarget.remaining, currency)}</strong>
              </p>
            </div>

            {payError && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {payError}
              </div>
            )}

            {/* Quick presets for 1 drink vs full item/order */}
            {payTarget.item && payTarget.remaining > payTarget.item.unit_selling_price_snapshot + 0.005 && (
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const one = String(
                      Number(Math.min(payTarget.remaining, payTarget.item!.unit_selling_price_snapshot).toFixed(2))
                    );
                    if (payMethod === 'MPESA') {
                      setPayMpesaInput(one);
                      setPayCashInput('');
                    } else {
                      setPayCashInput(one);
                      if (payMethod === 'CASH') setPayMpesaInput('');
                    }
                  }}
                  className="min-h-[38px] rounded-xl border border-teal-300 bg-teal-50 px-2 text-xs font-semibold text-teal-800"
                >
                  1 Drink ({formatMoney(payTarget.item.unit_selling_price_snapshot, currency)})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const all = String(payTarget.remaining);
                    if (payMethod === 'MPESA') {
                      setPayMpesaInput(all);
                      setPayCashInput('');
                    } else {
                      setPayCashInput(all);
                      if (payMethod === 'CASH') setPayMpesaInput('');
                    }
                  }}
                  className="min-h-[38px] rounded-xl border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-700"
                >
                  Full Line ({formatMoney(payTarget.remaining, currency)})
                </button>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700">Payment Method</label>
              <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                {(['CASH', 'MPESA', 'SPLIT'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      const prevAmt = payTargetTotal > 0 ? payTargetTotal : payTarget.remaining;
                      setPayMethod(m);
                      if (m === 'CASH') {
                        setPayCashInput(String(prevAmt));
                        setPayMpesaInput('');
                      } else if (m === 'MPESA') {
                        setPayMpesaInput(String(prevAmt));
                        setPayCashInput('');
                      }
                    }}
                    className={`min-h-[40px] rounded-xl border px-1.5 text-[11px] font-semibold ${
                      payMethod === m
                        ? 'border-teal-700 bg-teal-700 text-white'
                        : 'border-slate-300 bg-white text-slate-700'
                    }`}
                  >
                    {m === 'MPESA' ? 'M-Pesa' : m === 'CASH' ? 'Cash' : 'Both (Cash+M-Pesa)'}
                  </button>
                ))}
              </div>
            </div>

            {payMethod !== 'MPESA' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700">Cash Received</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  max={payTarget.remaining}
                  required={payMethod === 'CASH'}
                  value={payCashInput}
                  onChange={(e) => setPayCashInput(e.target.value)}
                  className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            )}

            {payMethod !== 'CASH' && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">M-Pesa Amount</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    max={payTarget.remaining}
                    required={payMethod === 'MPESA'}
                    value={payMpesaInput}
                    onChange={(e) => setPayMpesaInput(e.target.value)}
                    className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">M-Pesa Reference</label>
                  <input
                    type="text"
                    value={payMpesaRef}
                    onChange={(e) => setPayMpesaRef(e.target.value)}
                    placeholder="e.g. QK84T92X10"
                    className="mt-1 min-h-[42px] w-full rounded-xl border border-slate-300 px-3 text-xs uppercase"
                  />
                </div>
              </>
            )}

            <input
              type="text"
              value={payNotes}
              onChange={(e) => setPayNotes(e.target.value)}
              placeholder="Optional note"
              className="min-h-[40px] w-full rounded-xl border border-slate-300 px-3 text-xs"
            />

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={paySubmitting || payTargetTotal <= 0}
                className="min-h-[44px] flex-1 rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
              >
                {paySubmitting ? 'Saving...' : `Confirm ${formatMoney(payTargetTotal, currency)}`}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: RETURNED DRINKS */}
      {returnTarget && (() => {
        const maxReturnQty = Math.max(
          1,
          returnTarget.item.quantity -
            returnTarget.item.returned_quantity -
            (returnTarget.item.pending_return_quantity ?? 0) -
            returnTarget.item.adjusted_quantity
        );
        const isShot = returnTarget.item.sale_mode === 'SHOT';
        const parsedQty = Math.min(maxReturnQty, Math.max(1, Math.round(Number(returnQty || 1))));
        const itemRem = Math.max(
          0,
          returnTarget.item.total_amount_due -
            returnTarget.item.paid_amount -
            returnTarget.item.returned_amount -
            returnTarget.item.adjusted_amount
        );
        const creditPreview = Number(
          Math.min(itemRem, parsedQty * returnTarget.item.unit_selling_price_snapshot).toFixed(2)
        );
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
            <form onSubmit={handleSubmitReturn} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-2xl">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900">Record Returned Drinks</h2>
                  <p className="text-xs text-slate-600">
                    {returnTarget.item.product_name_snapshot} (<span className="font-mono-num">{returnTarget.issuance.issuance_ref}</span>)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setReturnTarget(null)}
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 text-slate-500"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {returnError && (
                <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                  {returnError}
                </div>
              )}

              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold text-slate-700">Quantity Returned</label>
                  <span className="text-[11px] text-slate-500">Max returnable: {maxReturnQty}</span>
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setReturnQty(String(Math.max(1, parsedQty - 1)))}
                    className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white"
                    aria-label="Decrease return quantity"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <input
                    type="number"
                    min="1"
                    max={maxReturnQty}
                    required
                    value={returnQty}
                    onChange={(e) => setReturnQty(e.target.value)}
                    className="font-mono-num min-h-[44px] flex-1 rounded-xl border border-slate-300 px-3 text-center text-sm font-bold"
                  />
                  <button
                    type="button"
                    onClick={() => setReturnQty(String(Math.min(maxReturnQty, parsedQty + 1)))}
                    className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white"
                    aria-label="Increase return quantity"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Drink Condition</label>
                <select
                  value={returnCondition}
                  onChange={(e) => setReturnCondition(e.target.value as 'UNOPENED' | 'OPENED' | 'DAMAGED' | 'CONSUMED')}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                >
                  <option value="UNOPENED" disabled={isShot}>
                    {isShot
                      ? 'Unopened (N/A for poured shots/glasses)'
                      : 'Unopened (Restores to inventory)'}
                  </option>
                  <option value="OPENED">Opened (Will NOT return to saleable stock)</option>
                  <option value="DAMAGED">Damaged (Will NOT return to saleable stock)</option>
                  <option value="CONSUMED">Consumed (Will NOT return to saleable stock)</option>
                </select>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-600">Return Value (Credit)</span>
                  <span className="font-mono-num font-bold text-slate-900">{formatMoney(creditPreview, currency)}</span>
                </div>
                <p className="text-[11px] text-slate-500">
                  {returnCondition === 'UNOPENED'
                    ? isAdmin
                      ? 'Will immediately restore unopened stock to owner inventory and reduce waiter balance.'
                      : 'Will queue for Admin verification before stock re-enters inventory.'
                    : 'Opened/damaged returns require Admin confirmation before any credit is applied.'}
                </p>
              </div>

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setReturnTarget(null)}
                  className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={returnSubmitting}
                  className="min-h-[44px] flex-1 rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {returnSubmitting ? 'Recording...' : 'Record Return'}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* MODAL: LOG INCIDENT */}
      {incidentTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleSubmitIncident} className="w-full max-w-md space-y-3.5 rounded-2xl bg-white p-6 shadow-2xl">
            <h2 className="text-base font-bold text-slate-900">Record Damaged, Lost or Spilled Drink</h2>
            <p className="text-xs text-slate-600">
              Logging an incident does not automatically reduce the waiter&apos;s balance. An Administrator must approve any financial adjustment.
            </p>
            {modalError && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {modalError}
              </div>
            )}
            {!incidentTarget.item && (
              <div>
                <label className="block text-xs font-semibold text-slate-700">Product</label>
                <select
                  required
                  value={incProductId}
                  onChange={(e) => setIncProductId(e.target.value)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
                >
                  {catalog.map((p) => (
                    <option key={p.id} value={String(p.id)}>
                      {p.name} ({p.owner_id === 'ADMIN_1' ? 'A1' : 'A2'})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700">Incident Type</label>
                <select
                  value={incType}
                  onChange={(e) => setIncType(e.target.value as IncidentType)}
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-xs"
                >
                  {(Object.keys(INCIDENT_TYPE_LABELS) as IncidentType[]).map((k) => (
                    <option key={k} value={k}>
                      {INCIDENT_TYPE_LABELS[k]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Quantity</label>
                <input
                  type="number"
                  min="1"
                  required
                  value={incQty}
                  onChange={(e) => setIncQty(e.target.value)}
                  className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Requested Adjustment ({currency})</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={incReqAmount}
                onChange={(e) => setIncReqAmount(e.target.value)}
                placeholder="0.00"
                className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700">Description / Cause</label>
              <textarea
                rows={2}
                required
                value={incDesc}
                onChange={(e) => setIncDesc(e.target.value)}
                placeholder="Describe what happened..."
                className="mt-1 w-full rounded-xl border border-slate-300 p-3 text-xs"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setIncidentTarget(null)}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] flex-1 rounded-xl bg-amber-700 text-xs font-semibold text-white"
              >
                Submit Incident
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: ADMIN APPROVE/REJECT INCIDENT */}
      {reviewIncidentId !== null && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleReviewIncident} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-2xl">
            <h2 className="text-base font-bold text-slate-900">
              {reviewApprove ? 'Approve Financial Adjustment' : 'Reject Financial Adjustment'}
            </h2>
            {modalError && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {modalError}
              </div>
            )}
            {reviewApprove && (
              <div>
                <label className="block text-xs font-semibold text-slate-700">Approved Adjustment Amount ({currency})</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  value={reviewAmount}
                  onChange={(e) => setReviewAmount(e.target.value)}
                  className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700">Authorisation Reason (Required)</label>
              <input
                type="text"
                required
                value={reviewReason}
                onChange={(e) => setReviewReason(e.target.value)}
                placeholder="Reason for audit trail"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setReviewIncidentId(null)}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className={`min-h-[44px] flex-1 rounded-xl text-xs font-semibold text-white ${
                  reviewApprove ? 'bg-teal-700' : 'bg-rose-700'
                }`}
              >
                {reviewApprove ? 'Approve Adjustment' : 'Reject'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: ADMIN REVERSE RECORD */}
      {reverseModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <form onSubmit={handleReverseRecord} className="w-full max-w-md space-y-4 rounded-2xl bg-white p-6 shadow-2xl">
            <h2 className="text-base font-bold text-slate-900">Reverse {reverseModal.label}</h2>
            <p className="text-xs text-slate-600">
              Historical records are never deleted. Reversal creates a full audit entry and restores balances/stock accurately.
            </p>
            {modalError && (
              <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                {modalError}
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700">Reversal Reason</label>
              <input
                type="text"
                required
                autoFocus
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="Why is this entry being reversed?"
                className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setReverseModal(null)}
                className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[44px] flex-1 rounded-xl bg-rose-700 text-xs font-semibold text-white"
              >
                Confirm Reversal
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
