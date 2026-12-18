import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Download,
  Edit3,
  FileSpreadsheet,
  GlassWater,
  History,
  ImagePlus,
  PackagePlus,
  Plus,
  Scale,
  Search,
  Trash2,
  Upload,
  Wine,
  X,
} from 'lucide-react';
import { apiFetch, formatDateTime, formatMoney } from '../lib/api.ts';
import { uploadDrinkImageFile } from '../lib/imageUpload.ts';
import type { AdminProduct, AuthUser, BottleRecord, Category, OwnerId, StockMovementRecord } from '../types/pos.ts';
import { OwnerTag } from './OwnerTag.tsx';

interface InventoryManagerViewProps {
  user: AuthUser;
  currency: string;
}

interface EditablePourVariant {
  key: string;
  label: string;
  volumeMl: string;
  sellingPrice: string;
}

interface CsvPreviewRow {
  sku: string;
  name: string;
  category: string;
  unit_type: string;
  bottle_size_ml: string;
  buying_price: string;
  buying_price_per_ml: string;
  selling_price: string;
  initial_qty: string;
  initial_ml: string;
  low_stock_threshold: string;
  pour_variants: string;
}

function parseCsvClient(text: string): CsvPreviewRow[] {
  const rows: string[][] = [];
  let current: string[] = [];
  let field = '';
  let inQuotes = false;
  const clean = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]!;
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      current.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      current.push(field.trim());
      if (current.some((c) => c !== '')) rows.push(current);
      current = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      current.push(field.trim());
      if (current.some((c) => c !== '')) rows.push(current);
      current = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || current.length > 0) {
    current.push(field.trim());
    if (current.some((c) => c !== '')) rows.push(current);
  }
  if (rows.length < 2) return [];

  const headers = rows[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  return rows.slice(1).map((cols) => {
    const get = (...keys: string[]) => {
      for (const k of keys) {
        const idx = headers.indexOf(k);
        if (idx >= 0 && cols[idx] !== undefined) return cols[idx]!.trim();
      }
      return '';
    };
    return {
      sku: get('sku'),
      name: get('name', 'product_name'),
      category: get('category', 'category_name'),
      unit_type: get('unit_type', 'unittype', 'type') || 'BOTTLE',
      bottle_size_ml: get('bottle_size_ml', 'bottlesizeml', 'drum_capacity_ml', 'capacity_ml'),
      buying_price: get('buying_price', 'purchase_price', 'purchaseprice'),
      buying_price_per_ml: get('buying_price_per_ml', 'buyingpriceperml', 'cost_per_ml'),
      selling_price: get('selling_price', 'sellingprice'),
      initial_qty: get('initial_qty', 'initial_quantity', 'initialquantity', 'stock'),
      initial_ml: get('initial_ml', 'initial_drum_ml', 'current_ml'),
      low_stock_threshold: get('low_stock_threshold', 'lowstockthreshold', 'threshold') || '5',
      pour_variants: get('pour_variants', 'pourvariants'),
    };
  });
}

export const InventoryManagerView: React.FC<InventoryManagerViewProps> = ({ user, currency }) => {
  const myOwner: OwnerId = user.ownerScope ?? 'ADMIN_1';
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ownerFilter, setOwnerFilter] = useState<'ALL' | OwnerId>('ALL');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [onlyLowStock, setOnlyLowStock] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  // Add/Edit Product Modal
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<AdminProduct | null>(null);
  const [pOwnerId, setPOwnerId] = useState<OwnerId>(myOwner);
  const [pName, setPName] = useState('');
  const [pSku, setPSku] = useState('');
  const [pCategoryId, setPCategoryId] = useState<string>('');
  const [newCategoryName, setNewCategoryName] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const [pUnitType, setPUnitType] = useState<'BOTTLE' | 'CAN_UNIT' | 'DRUM'>('BOTTLE');
  const [pBottleSizeMl, setPBottleSizeMl] = useState('750');
  const [pAllowShots, setPAllowShots] = useState(true);
  const [pPourVariants, setPPourVariants] = useState<EditablePourVariant[]>([]);
  const [pPurchasePrice, setPPurchasePrice] = useState('');
  const [pBuyingPricePerMl, setPBuyingPricePerMl] = useState('');
  const [pSellingPrice, setPSellingPrice] = useState('');
  const [pLowThreshold, setPLowThreshold] = useState('5');
  const [pInitialQty, setPInitialQty] = useState('0');
  const [pInitialDrumMl, setPInitialDrumMl] = useState('0');
  const [pInitialSupplier, setPInitialSupplier] = useState('');
  const [pInitialNote, setPInitialNote] = useState('');
  const [pImageUrl, setPImageUrl] = useState<string>('');
  const [uploadingImage, setUploadingImage] = useState(false);
  const [savingProduct, setSavingProduct] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);

  // Separate Load Stock Modal
  const [stockModalProduct, setStockModalProduct] = useState<AdminProduct | null>(null);
  const [drumLoadMode, setDrumLoadMode] = useState<'ML' | 'SEALED'>('ML');
  const [loadQty, setLoadQty] = useState('6');
  const [loadVolumeMl, setLoadVolumeMl] = useState('5000');
  const [loadCost, setLoadCost] = useState('');
  const [loadCostPerMl, setLoadCostPerMl] = useState('');
  const [loadSupplier, setLoadSupplier] = useState('');
  const [loadNote, setLoadNote] = useState('');
  const [loadImageUrl, setLoadImageUrl] = useState<string>('');
  const [uploadingLoadImage, setUploadingLoadImage] = useState(false);
  const [savingLoad, setSavingLoad] = useState(false);

  // Bottle Tracker & Reconciliation Modal
  const [bottleProduct, setBottleProduct] = useState<AdminProduct | null>(null);
  const [bottles, setBottles] = useState<BottleRecord[]>([]);
  const [reconcileTarget, setReconcileTarget] = useState<'UNIT_OR_SEALED' | 'OPENED_BOTTLE_ML'>('UNIT_OR_SEALED');
  const [reconcileBottleId, setReconcileBottleId] = useState<number | null>(null);
  const [reconcileActual, setReconcileActual] = useState('');
  const [reconcileReason, setReconcileReason] = useState('');

  // Stock Movements History Modal
  const [movementsOpen, setMovementsOpen] = useState(false);
  const [movementsFilterProduct, setMovementsFilterProduct] = useState<AdminProduct | null>(null);
  const [movements, setMovements] = useState<StockMovementRecord[]>([]);
  const [loadingMovements, setLoadingMovements] = useState(false);

  // CSV Import Modal
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [csvOwnerId, setCsvOwnerId] = useState<OwnerId>(myOwner);
  const [csvText, setCsvText] = useState('');
  const [importingCsv, setImportingCsv] = useState(false);
  const [csvResult, setCsvResult] = useState<{
    createdCount: number;
    updatedCount: number;
    errors: Array<{ row: number; sku?: string; name?: string; error: string }>;
  } | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [prodRes, catRes] = await Promise.all([
        apiFetch<{ products: AdminProduct[] }>(`/api/inventory/products?archived=${showArchived}`),
        apiFetch<{ categories: Category[] }>('/api/inventory/categories'),
      ]);
      setProducts(prodRes.products);
      setCategories(catRes.categories);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load inventory.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
  }, [showArchived]);

  const ownerSkuSet = useMemo(() => {
    const set = new Set<string>();
    products.forEach((p) => {
      if (p.owner_id === csvOwnerId && p.sku) set.add(p.sku.trim().toLowerCase());
    });
    return set;
  }, [products, csvOwnerId]);

  const ownerScopedProducts = useMemo(
    () => products.filter((p) => ownerFilter === 'ALL' || p.owner_id === ownerFilter),
    [products, ownerFilter]
  );

  const lowStockCount = useMemo(
    () =>
      ownerScopedProducts.filter((p) => {
        if (p.is_archived) return false;
        if (p.unit_type === 'CAN_UNIT') return p.unit_quantity <= p.low_stock_threshold;
        if (p.unit_type === 'DRUM') {
          return p.sealed_quantity <= p.low_stock_threshold && p.remaining_volume_ml <= p.low_stock_threshold * 500;
        }
        return p.sealed_quantity <= p.low_stock_threshold;
      }).length,
    [ownerScopedProducts]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ownerScopedProducts.filter((p) => {
      if (categoryFilter !== 'ALL' && String(p.category_id ?? '') !== categoryFilter) return false;
      if (onlyLowStock) {
        const isLow =
          p.unit_type === 'CAN_UNIT'
            ? p.unit_quantity <= p.low_stock_threshold
            : p.unit_type === 'DRUM'
              ? p.sealed_quantity <= p.low_stock_threshold && p.remaining_volume_ml <= p.low_stock_threshold * 500
              : p.sealed_quantity <= p.low_stock_threshold;
        if (!isLow) return false;
      }
      if (q && !p.name.toLowerCase().includes(q) && !(p.sku ?? '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [ownerScopedProducts, search, categoryFilter, onlyLowStock]);

  const openCreateModal = () => {
    setEditingProduct(null);
    setConfirmDeleteId(null);
    setPOwnerId(ownerFilter === 'ALL' ? myOwner : ownerFilter);
    setPName('');
    setPSku('');
    setPCategoryId(categories[0] ? String(categories[0].id) : '');
    setPUnitType('BOTTLE');
    setPBottleSizeMl('750');
    setPAllowShots(true);
    setPPourVariants([{ key: 'v-0', label: 'Single Shot', volumeMl: '30', sellingPrice: '' }]);
    setPPurchasePrice('');
    setPBuyingPricePerMl('');
    setPSellingPrice('');
    setPLowThreshold('5');
    setPInitialQty('0');
    setPInitialDrumMl('0');
    setPInitialSupplier('');
    setPInitialNote('');
    setPImageUrl('');
    setProductModalOpen(true);
  };

  const openEditModal = (prod: AdminProduct) => {
    setEditingProduct(prod);
    setConfirmDeleteId(null);
    setPOwnerId(prod.owner_id);
    setPName(prod.name);
    setPSku(prod.sku ?? '');
    setPCategoryId(prod.category_id ? String(prod.category_id) : '');
    setPUnitType(prod.unit_type);
    setPBottleSizeMl(String(prod.bottle_size_ml));
    setPAllowShots(prod.allow_shot_sales === 1);
    const existingVars = prod.pour_variants ?? [];
    if (existingVars.length > 0) {
      setPPourVariants(
        existingVars.map((v, idx) => ({
          key: `v-${v.id}-${idx}`,
          label: v.label,
          volumeMl: String(v.volume_ml),
          sellingPrice: String(v.selling_price),
        }))
      );
    } else if (prod.allow_shot_sales === 1 && prod.shot_size_ml > 0) {
      setPPourVariants([
        {
          key: 'v-fallback',
          label: prod.shot_size_ml >= 125 ? `${prod.shot_size_ml}ml Glass` : 'Single Shot',
          volumeMl: String(prod.shot_size_ml),
          sellingPrice: String(prod.shot_selling_price || ''),
        },
      ]);
    } else {
      setPPourVariants([{ key: 'v-0', label: 'Single Shot', volumeMl: '30', sellingPrice: '' }]);
    }
    setPPurchasePrice(String(prod.purchase_price));
    setPBuyingPricePerMl(prod.buying_price_per_ml ? String(prod.buying_price_per_ml) : '');
    setPSellingPrice(String(prod.selling_price));
    setPLowThreshold(String(prod.low_stock_threshold));
    setPImageUrl(prod.image_url ?? '');
    setProductModalOpen(true);
  };

  const handleUnitTypeChange = (nextType: 'BOTTLE' | 'CAN_UNIT' | 'DRUM') => {
    setPUnitType(nextType);
    if (nextType === 'DRUM') {
      setPBottleSizeMl('5000');
      setPAllowShots(true);
      if (pPourVariants.length === 0) {
        setPPourVariants([{ key: `v-${Date.now()}`, label: 'Single Tot', volumeMl: '30', sellingPrice: '' }]);
      }
    } else if (nextType === 'BOTTLE') {
      setPBottleSizeMl('750');
      setPAllowShots(true);
    } else {
      setPBottleSizeMl('330');
      setPAllowShots(false);
    }
  };

  const addPourVariantRow = (label = '', volumeMl = '', sellingPrice = '') => {
    setPPourVariants((prev) => [
      ...prev,
      { key: `v-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, label, volumeMl, sellingPrice },
    ]);
  };

  const updatePourVariantRow = (key: string, field: keyof EditablePourVariant, value: string) => {
    setPPourVariants((prev) => prev.map((v) => (v.key === key ? { ...v, [field]: value } : v)));
  };

  const removePourVariantRow = (key: string) => {
    setPPourVariants((prev) => prev.filter((v) => v.key !== key));
  };

  const handleQuickAddCategory = async () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed) return;
    try {
      const res = await apiFetch<{ category: Category }>('/api/inventory/categories', {
        method: 'POST',
        body: JSON.stringify({ name: trimmed }),
      });
      setCategories((prev) => [...prev, res.category]);
      setPCategoryId(String(res.category.id));
      setNewCategoryName('');
      setAddingCategory(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create category.');
    }
  };

  const handleProductFileSelect = async (e: React.ChangeEvent<HTMLInputElement>, target: 'product' | 'load') => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setError(null);
    if (target === 'product') setUploadingImage(true);
    else setUploadingLoadImage(true);
    try {
      const url = await uploadDrinkImageFile(file);
      if (target === 'product') setPImageUrl(url);
      else setLoadImageUrl(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload drink image.');
    } finally {
      if (target === 'product') setUploadingImage(false);
      else setUploadingLoadImage(false);
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProduct(true);
    setError(null);
    setNotice(null);
    try {
      const allowShots = pAllowShots && pUnitType !== 'CAN_UNIT';
      const pourVariantsPayload = allowShots
        ? pPourVariants
            .filter((v) => Number(v.volumeMl) > 0)
            .map((v) => ({
              label: v.label.trim() || `${v.volumeMl}ml Pour`,
              volumeMl: Math.round(Number(v.volumeMl)),
              sellingPrice: Number(v.sellingPrice || 0),
            }))
        : [];

      const bottleSizeNum = Math.max(1, Math.round(Number(pBottleSizeMl || (pUnitType === 'DRUM' ? 5000 : 750))));
      const buyingPerMlNum = pUnitType === 'DRUM' ? Math.max(0, Number(pBuyingPricePerMl || 0)) : 0;
      const purchaseNum =
        pUnitType === 'DRUM' && pPurchasePrice === '' && buyingPerMlNum > 0
          ? Number((buyingPerMlNum * bottleSizeNum).toFixed(2))
          : Number(pPurchasePrice || 0);

      const basePayload = {
        ownerId: pOwnerId,
        name: pName.trim(),
        sku: pSku.trim(),
        categoryId: pCategoryId ? Number(pCategoryId) : null,
        bottleSizeMl: bottleSizeNum,
        allowShotSales: allowShots,
        pourVariants: pourVariantsPayload,
        shotSizeMl: pourVariantsPayload[0]?.volumeMl ?? 30,
        shotSellingPrice: pourVariantsPayload[0]?.sellingPrice ?? 0,
        purchasePrice: purchaseNum,
        buyingPricePerMl: buyingPerMlNum,
        sellingPrice: Number(pSellingPrice || 0),
        lowStockThreshold: Number(pLowThreshold || 5),
        imageUrl: pImageUrl.trim() || null,
      };

      if (editingProduct) {
        await apiFetch(`/api/inventory/products/${editingProduct.id}`, {
          method: 'PUT',
          body: JSON.stringify(basePayload),
        });
        setNotice(`Updated "${basePayload.name}" (${pOwnerId === 'ADMIN_1' ? 'Admin 1' : 'Admin 2'}) without altering existing stock counts.`);
      } else {
        await apiFetch('/api/inventory/products', {
          method: 'POST',
          body: JSON.stringify({
            ...basePayload,
            unitType: pUnitType,
            initialQuantity: Number(pInitialQty || 0),
            initialDrumMl: pUnitType === 'DRUM' ? Number(pInitialDrumMl || 0) : 0,
            supplierName: pInitialSupplier.trim() || undefined,
            referenceNote: pInitialNote.trim() || undefined,
          }),
        });
        setNotice(
          `Registered "${basePayload.name}" under ${pOwnerId === 'ADMIN_1' ? 'Admin 1' : 'Admin 2'} and created its inventory ledger.`
        );
      }
      setProductModalOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save product.');
    } finally {
      setSavingProduct(false);
    }
  };

  const handleDeleteProduct = async (prod: AdminProduct) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/inventory/products/${prod.id}`, { method: 'DELETE' });
      setProductModalOpen(false);
      setConfirmDeleteId(null);
      setNotice(`Permanently deleted "${prod.name}".`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cannot delete product.');
    }
  };

  const openLoadStockModal = (prod: AdminProduct) => {
    setStockModalProduct(prod);
    setDrumLoadMode(prod.unit_type === 'DRUM' ? 'ML' : 'SEALED');
    setLoadQty(prod.unit_type === 'DRUM' ? '1' : '6');
    setLoadVolumeMl(String(prod.bottle_size_ml || 5000));
    setLoadCost(String(prod.purchase_price || ''));
    setLoadCostPerMl(
      prod.buying_price_per_ml
        ? String(prod.buying_price_per_ml)
        : prod.bottle_size_ml > 0 && prod.purchase_price > 0
          ? String(Number((prod.purchase_price / prod.bottle_size_ml).toFixed(4)))
          : ''
    );
    setLoadSupplier('');
    setLoadNote('');
    setLoadImageUrl(prod.image_url ?? '');
  };

  const handleLoadStock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!stockModalProduct) return;
    setSavingLoad(true);
    setError(null);
    setNotice(null);
    try {
      const isDrumMl = stockModalProduct.unit_type === 'DRUM' && drumLoadMode === 'ML';
      await apiFetch(`/api/inventory/products/${stockModalProduct.id}/load-stock`, {
        method: 'POST',
        body: JSON.stringify({
          quantity: isDrumMl ? 0 : Number(loadQty),
          volumeMlAdded: isDrumMl ? Number(loadVolumeMl) : 0,
          unitPurchaseCost: !isDrumMl && loadCost !== '' ? Number(loadCost) : undefined,
          buyingPricePerMl: isDrumMl && loadCostPerMl !== '' ? Number(loadCostPerMl) : undefined,
          supplierName: loadSupplier.trim(),
          referenceNote: loadNote.trim(),
          imageUrl: loadImageUrl.trim() !== (stockModalProduct.image_url ?? '') ? loadImageUrl.trim() || null : undefined,
        }),
      });
      setNotice(`Stock movement recorded for "${stockModalProduct.name}".`);
      setStockModalProduct(null);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load stock.');
    } finally {
      setSavingLoad(false);
    }
  };

  const openMovementsModal = async (prod: AdminProduct | null) => {
    setMovementsFilterProduct(prod);
    setMovementsOpen(true);
    setLoadingMovements(true);
    try {
      const url = prod
        ? `/api/inventory/movements?productId=${prod.id}`
        : `/api/inventory/movements?owner=${ownerFilter}`;
      const res = await apiFetch<{ movements: StockMovementRecord[] }>(url);
      setMovements(res.movements);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load stock movements.');
    } finally {
      setLoadingMovements(false);
    }
  };

  const openBottleTracker = async (prod: AdminProduct) => {
    setBottleProduct(prod);
    setReconcileTarget('UNIT_OR_SEALED');
    setReconcileBottleId(null);
    setReconcileActual(String(prod.unit_type === 'CAN_UNIT' ? prod.unit_quantity : prod.sealed_quantity));
    setReconcileReason('');
    if (prod.unit_type !== 'CAN_UNIT') {
      try {
        const res = await apiFetch<{ bottles: BottleRecord[] }>(`/api/inventory/products/${prod.id}/bottles`);
        setBottles(res.bottles);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load container ledger.');
      }
    } else {
      setBottles([]);
    }
  };

  const handleOpenOneBottle = async () => {
    if (!bottleProduct) return;
    try {
      await apiFetch(`/api/inventory/products/${bottleProduct.id}/open-bottle`, { method: 'POST' });
      await loadData();
      const res = await apiFetch<{ bottles: BottleRecord[] }>(`/api/inventory/products/${bottleProduct.id}/bottles`);
      setBottles(res.bottles);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open container.');
    }
  };

  const handleReconcile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bottleProduct) return;
    try {
      await apiFetch(`/api/inventory/products/${bottleProduct.id}/reconcile`, {
        method: 'POST',
        body: JSON.stringify({
          targetType: reconcileTarget,
          bottleId: reconcileBottleId,
          actualValue: Number(reconcileActual),
          reason: reconcileReason.trim(),
        }),
      });
      setReconcileReason('');
      setNotice(`Physical reconciliation logged for "${bottleProduct.name}".`);
      await loadData();
      if (bottleProduct.unit_type !== 'CAN_UNIT') {
        const res = await apiFetch<{ bottles: BottleRecord[] }>(`/api/inventory/products/${bottleProduct.id}/bottles`);
        setBottles(res.bottles);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reconciliation failed.');
    }
  };

  const toggleArchive = async (prod: AdminProduct) => {
    try {
      await apiFetch(`/api/inventory/products/${prod.id}`, {
        method: 'PUT',
        body: JSON.stringify({ isArchived: prod.is_archived === 0 }),
      });
      setNotice(`${prod.is_archived ? 'Restored' : 'Archived'} "${prod.name}".`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update product archive status.');
    }
  };

  const csvPreviewRows = useMemo(() => (csvText.trim() ? parseCsvClient(csvText) : []), [csvText]);

  const handleDownloadCsvTemplate = () => {
    const prefix = csvOwnerId === 'ADMIN_1' ? 'A1' : 'A2';
    const sample = [
      'sku,name,category,unit_type,bottle_size_ml,buying_price,buying_price_per_ml,selling_price,initial_qty,initial_ml,low_stock_threshold,pour_variants',
      `${prefix}-GLEN-750,Glenfiddich 12Yr 750ml,Whisky & Bourbon,BOTTLE,750,4200,0,6200,6,0,3,"Single Shot:30:400|Double Shot:60:750"`,
      `${prefix}-KEG-20L,Craft Cider Draught Keg 20L,Beers & Ciders,DRUM,20000,12000,0.6,18000,1,8000,1,"Pint:500:450|Half Pint:250:250"`,
      `${prefix}-SAV-330,Savanna Dry Cider 330ml,Beers & Ciders,CAN_UNIT,330,210,0,350,24,0,10,`,
    ].join('\n');
    const blob = new Blob([sample], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pos-galaxy-${csvOwnerId.toLowerCase()}-template.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCsvFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
        setCsvResult(null);
      }
    };
    reader.readAsText(file);
  };

  const handleRunCsvImport = async () => {
    if (csvPreviewRows.length === 0) return;
    setImportingCsv(true);
    setError(null);
    try {
      const res = await apiFetch<{
        createdCount: number;
        updatedCount: number;
        errors: Array<{ row: number; sku?: string; name?: string; error: string }>;
      }>('/api/inventory/import-csv', {
        method: 'POST',
        body: JSON.stringify({ ownerId: csvOwnerId, rows: csvPreviewRows }),
      });
      setCsvResult(res);
      setNotice(`CSV Import complete: ${res.createdCount} created, ${res.updatedCount} updated by SKU.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV import failed.');
    } finally {
      setImportingCsv(false);
    }
  };

  const stockValuation = useMemo(() => {
    let admin1 = 0;
    let admin2 = 0;
    for (const p of products) {
      if (p.is_archived) continue;
      let val = 0;
      if (p.unit_type === 'CAN_UNIT') {
        val = p.unit_quantity * p.purchase_price;
      } else if (p.unit_type === 'DRUM' && p.buying_price_per_ml > 0) {
        val = (p.sealed_quantity * p.bottle_size_ml + p.remaining_volume_ml) * p.buying_price_per_ml;
      } else {
        const openedVal =
          p.bottle_size_ml > 0 ? (p.remaining_volume_ml / p.bottle_size_ml) * p.purchase_price : 0;
        val = p.sealed_quantity * p.purchase_price + openedVal;
      }
      if (p.owner_id === 'ADMIN_1') admin1 += val;
      else admin2 += val;
    }
    return {
      admin1,
      admin2,
      total: ownerFilter === 'ADMIN_1' ? admin1 : ownerFilter === 'ADMIN_2' ? admin2 : admin1 + admin2,
    };
  }, [products, ownerFilter]);

  return (
    <div className="mx-auto max-w-7xl space-y-5 p-4 pb-24 sm:p-6 lg:pb-8">
      {/* Header & Primary Actions */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold text-slate-900">
              {ownerFilter === 'ALL'
                ? 'Combined Inventory (Admin 1 & Admin 2)'
                : ownerFilter === 'ADMIN_1'
                  ? 'Admin 1 Inventory'
                  : 'Admin 2 Inventory'}
            </h1>
            {ownerFilter !== 'ALL' && <OwnerTag ownerId={ownerFilter} />}
          </div>
          <p className="mt-1 text-xs text-slate-600">
            Stock Cost Valuation:{' '}
            <strong className="font-mono-num text-slate-900">{formatMoney(stockValuation.total, currency)}</strong>
            {ownerFilter === 'ALL' && (
              <>
                {' '}
                · Admin 1: <strong className="font-mono-num text-indigo-800">{formatMoney(stockValuation.admin1, currency)}</strong>
                {' · '}
                Admin 2: <strong className="font-mono-num text-amber-900">{formatMoney(stockValuation.admin2, currency)}</strong>
              </>
            )}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
          <button
            type="button"
            onClick={() => void openMovementsModal(null)}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <History className="h-4 w-4" />
            <span>Stock History</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setCsvOwnerId(ownerFilter === 'ALL' ? myOwner : ownerFilter);
              setCsvText('');
              setCsvResult(null);
              setCsvModalOpen(true);
            }}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>Import CSV</span>
          </button>
          <button
            type="button"
            onClick={openCreateModal}
            className="col-span-2 inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-teal-700 px-4 py-2.5 text-xs font-semibold text-white hover:bg-teal-800 whitespace-nowrap sm:col-span-1"
          >
            <Plus className="h-4 w-4" />
            <span>Add Drink / Product</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-3 text-sm text-teal-900">
          {notice}
        </div>
      )}

      {/* Search & Filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1 rounded-xl bg-slate-200/70 p-1">
          {([
            { id: 'ALL', label: 'All Stock' },
            { id: 'ADMIN_1', label: 'Admin 1' },
            { id: 'ADMIN_2', label: 'Admin 2' },
          ] as const).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setOwnerFilter(tab.id)}
              className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                ownerFilter === tab.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative min-w-[210px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by drink name or SKU..."
            className="min-h-[44px] w-full rounded-xl border border-slate-300 bg-white pr-3 pl-10 text-sm"
          />
        </div>
        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
        >
          <option value="ALL">All Categories</option>
          {categories.map((c) => (
            <option key={c.id} value={String(c.id)}>
              {c.name}
            </option>
          ))}
        </select>
        {lowStockCount > 0 && (
          <button
            type="button"
            onClick={() => setOnlyLowStock((prev) => !prev)}
            className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-colors ${
              onlyLowStock
                ? 'border-rose-700 bg-rose-700 text-white'
                : 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100'
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>Low Stock ({lowStockCount})</span>
          </button>
        )}
        <label className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(e) => setShowArchived(e.target.checked)}
            className="h-4 w-4"
          />
          <span>Show Archived</span>
        </label>
      </div>

      {/* Responsive Product Cards */}
      {loading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-44 animate-pulse rounded-2xl border border-slate-200 bg-white" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
          <Wine className="mx-auto h-10 w-10 text-slate-300" />
          <p className="mt-2 text-sm font-semibold text-slate-800">No products in this view</p>
          <p className="mt-1 text-xs text-slate-500">Add a product manually or import via CSV to begin.</p>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((prod) => {
            const isBottleOrDrum = prod.unit_type !== 'CAN_UNIT';
            const isDrum = prod.unit_type === 'DRUM';
            const count = isBottleOrDrum ? prod.sealed_quantity : prod.unit_quantity;
            const isLow = isDrum
              ? prod.sealed_quantity <= prod.low_stock_threshold &&
                prod.remaining_volume_ml <= prod.low_stock_threshold * 500
              : count <= prod.low_stock_threshold;
            const totalDrumMl = prod.sealed_quantity * prod.bottle_size_ml + prod.remaining_volume_ml;
            const variants = prod.pour_variants ?? [];

            return (
              <div
                key={prod.id}
                className={`flex flex-col justify-between rounded-2xl border bg-white p-4 ${
                  prod.is_archived ? 'border-slate-300 bg-slate-50/60 opacity-85' : 'border-slate-200'
                }`}
              >
                <div>
                  <div className="flex items-start gap-3">
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                      {prod.image_url ? (
                        <img src={prod.image_url} alt={prod.name} className="h-full w-full object-cover" loading="lazy" />
                      ) : (
                        <Wine className="h-6 w-6 text-slate-300" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-bold text-slate-900 leading-snug">{prod.name}</h3>
                          <p className="mt-0.5 text-xs text-slate-500">
                            <span className="font-mono-num font-semibold text-slate-700">{prod.sku || 'NO-SKU'}</span> ·{' '}
                            {prod.category_name || 'Uncategorised'} ·{' '}
                            {prod.unit_type === 'CAN_UNIT'
                              ? `${prod.bottle_size_ml}ml Unit`
                              : `${prod.bottle_size_ml}ml ${isDrum ? 'Drum' : 'Bottle'}`}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1">
                          <OwnerTag ownerId={prod.owner_id} />
                          {prod.is_archived === 1 ? (
                            <span className="text-[11px] font-bold uppercase text-slate-500">Archived</span>
                          ) : isLow ? (
                            <span className="text-[11px] font-bold uppercase text-rose-700">Low Stock</span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 text-xs">
                    <div>
                      <span className="block text-[11px] text-slate-500">
                        {isDrum ? 'Cost/ml · Drum Sell' : 'Buy / Sell Price'}
                      </span>
                      <span className="font-mono-num font-semibold text-slate-900">
                        {isDrum
                          ? `${formatMoney(prod.buying_price_per_ml || 0, currency)}/ml · ${
                              prod.selling_price > 0 ? formatMoney(prod.selling_price, currency) : 'Pour only'
                            }`
                          : `${formatMoney(prod.purchase_price, currency)} / ${formatMoney(prod.selling_price, currency)}`}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[11px] text-slate-500">
                        {isDrum ? 'Total Drum Volume' : isBottleOrDrum ? 'Sealed / Open' : 'Units Left'}
                      </span>
                      <span className="font-mono-num font-bold text-slate-900">
                        {isDrum
                          ? `${totalDrumMl.toLocaleString()}ml (${prod.sealed_quantity} sealed · ${prod.remaining_volume_ml}ml open)`
                          : isBottleOrDrum
                            ? `${prod.sealed_quantity} sealed · ${prod.opened_bottles_count} open (${prod.remaining_volume_ml}ml)`
                            : `${prod.unit_quantity}`}
                      </span>
                    </div>
                    {prod.allow_shot_sales === 1 && (
                      <div className="col-span-2 border-t border-slate-200 pt-1.5 text-[11px] text-teal-800">
                        {variants.length > 0 ? (
                          <div className="flex flex-wrap gap-x-3 gap-y-1">
                            {variants.map((v) => (
                              <span key={v.id}>
                                {v.label} ({v.volume_ml}ml):{' '}
                                <strong className="font-mono-num">{formatMoney(v.selling_price, currency)}</strong>
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span>
                            Pours enabled: {prod.shot_size_ml}ml at{' '}
                            <strong className="font-mono-num">{formatMoney(prod.shot_selling_price, currency)}</strong>
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => openLoadStockModal(prod)}
                    className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
                  >
                    <PackagePlus className="h-3.5 w-3.5" />
                    <span>Load Stock</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void openBottleTracker(prod)}
                    className="flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 whitespace-nowrap"
                  >
                    {isBottleOrDrum ? <GlassWater className="h-3.5 w-3.5" /> : <Scale className="h-3.5 w-3.5" />}
                    <span>{isDrum ? 'Drums & ml' : isBottleOrDrum ? 'Bottles & Count' : 'Reconcile'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void openMovementsModal(prod)}
                    className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50"
                    aria-label={`Movements for ${prod.name}`}
                  >
                    <History className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditModal(prod)}
                    className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 text-slate-700 hover:bg-slate-50"
                    aria-label={`Edit ${prod.name}`}
                  >
                    <Edit3 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Mobile-First Create / Edit Product Modal */}
      {productModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 sm:items-center sm:p-4">
          <div className="max-h-[94vh] w-full overflow-y-auto rounded-t-3xl border border-slate-200 bg-white p-5 shadow-xl sm:max-w-2xl sm:rounded-2xl sm:p-6">
            <div className="sticky top-0 z-10 -mx-5 -mt-5 mb-4 flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3.5 sm:-mx-6 sm:-mt-6 sm:px-6">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900">
                    {editingProduct ? 'Edit Product Details' : 'Register New Product'}
                  </h2>
                  <OwnerTag ownerId={pOwnerId} />
                </div>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  Stock &amp; profit attributed to{' '}
                  <strong className="text-slate-900">{pOwnerId === 'ADMIN_1' ? 'Admin 1' : 'Admin 2'}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProductModalOpen(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
                aria-label="Close product form"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {editingProduct && (
              <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950">
                Stock protection active: editing product details will <strong>not</strong> alter your current stock
                counts (
                <span className="font-mono-num">
                  {editingProduct.unit_type === 'CAN_UNIT'
                    ? `${editingProduct.unit_quantity} units`
                    : `${editingProduct.sealed_quantity} sealed · ${editingProduct.remaining_volume_ml}ml open`}
                </span>
                ). Use <strong>Load Stock</strong> or <strong>Reconcile</strong> for stock changes.
              </div>
            )}

            <form onSubmit={handleSaveProduct} className="space-y-5">
              {/* Section 1: Product Identity, Admin Owner & Type */}
              <div className="space-y-3">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  1. Product Owner, Identity &amp; SKU
                </h3>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <label className="block text-xs font-semibold text-slate-700">
                    Distinguish Product Under (Admin Owner) *
                  </label>
                  <div className="mt-1.5 grid grid-cols-2 gap-2">
                    {(['ADMIN_1', 'ADMIN_2'] as const).map((own) => (
                      <button
                        key={own}
                        type="button"
                        onClick={() => setPOwnerId(own)}
                        className={`flex min-h-[44px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                          pOwnerId === own
                            ? own === 'ADMIN_1'
                              ? 'border-indigo-600 bg-indigo-50 text-indigo-900 shadow-xs'
                              : 'border-amber-600 bg-amber-50 text-amber-950 shadow-xs'
                            : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        <OwnerTag ownerId={own} />
                        <span>{own === 'ADMIN_1' ? 'Admin 1 Stock' : 'Admin 2 Stock'}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Product Name *</label>
                    <input
                      type="text"
                      required
                      value={pName}
                      onChange={(e) => setPName(e.target.value)}
                      placeholder="e.g. Jameson Irish Whiskey 750ml"
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      SKU Code <span className="font-normal text-slate-400">(optional — auto if blank)</span>
                    </label>
                    <input
                      type="text"
                      value={pSku}
                      onChange={(e) => setPSku(e.target.value)}
                      placeholder={pOwnerId === 'ADMIN_1' ? 'e.g. A1-JAM-750' : 'e.g. A2-SMI-750'}
                      className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm uppercase"
                    />
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-semibold text-slate-700">Category</label>
                      <button
                        type="button"
                        onClick={() => setAddingCategory((v) => !v)}
                        className="text-[11px] font-semibold text-teal-700 hover:underline"
                      >
                        {addingCategory ? 'Cancel' : '+ New Category'}
                      </button>
                    </div>
                    {addingCategory ? (
                      <div className="mt-1 flex gap-2">
                        <input
                          type="text"
                          value={newCategoryName}
                          onChange={(e) => setNewCategoryName(e.target.value)}
                          placeholder="Category name"
                          className="min-h-[44px] flex-1 rounded-xl border border-slate-300 px-3 text-sm"
                        />
                        <button
                          type="button"
                          onClick={() => void handleQuickAddCategory()}
                          className="min-h-[44px] rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white"
                        >
                          Add
                        </button>
                      </div>
                    ) : (
                      <select
                        value={pCategoryId}
                        onChange={(e) => setPCategoryId(e.target.value)}
                        className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                      >
                        <option value="">Uncategorised</option>
                        {categories.map((c) => (
                          <option key={c.id} value={String(c.id)}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Product / Container Type</label>
                    <select
                      disabled={Boolean(editingProduct)}
                      value={pUnitType}
                      onChange={(e) => handleUnitTypeChange(e.target.value as 'BOTTLE' | 'CAN_UNIT' | 'DRUM')}
                      className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm disabled:bg-slate-100"
                    >
                      <option value="BOTTLE">Bottle (Tracked Sealed &amp; Opened)</option>
                      <option value="DRUM">Drum / Keg (Tracked Millilitres &amp; Cost/ml)</option>
                      <option value="CAN_UNIT">Can / Single Unit (Beer, Soda)</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Section 2: Drink Image */}
              <div className="space-y-2.5 border-t border-slate-200 pt-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">2. Drink Image</h3>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                    {pImageUrl ? (
                      <img src={pImageUrl} alt="Drink preview" className="h-full w-full object-cover" />
                    ) : (
                      <Wine className="h-7 w-7 text-slate-300" />
                    )}
                  </div>
                  <div className="min-w-[200px] flex-1 space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800">
                        <ImagePlus className="h-4 w-4" />
                        <span>{uploadingImage ? 'Uploading...' : 'Upload Photo'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          disabled={uploadingImage}
                          onChange={(e) => void handleProductFileSelect(e, 'product')}
                          className="sr-only"
                        />
                      </label>
                      {pImageUrl && (
                        <button
                          type="button"
                          onClick={() => setPImageUrl('')}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-rose-200 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Remove</span>
                        </button>
                      )}
                    </div>
                    <input
                      type="url"
                      value={pImageUrl}
                      onChange={(e) => setPImageUrl(e.target.value)}
                      placeholder="Or paste an image URL (https://...)"
                      className="min-h-[40px] w-full rounded-xl border border-slate-300 px-3 text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Section 3: Conditional Type Fields & Pricing */}
              <div className="space-y-3 border-t border-slate-200 pt-4">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  3.{' '}
                  {pUnitType === 'DRUM'
                    ? 'Drum Capacity, Cost/ml & Initial Volume'
                    : pUnitType === 'BOTTLE'
                      ? 'Bottle Size, Pricing & Opening Stock'
                      : 'Unit Pricing & Opening Stock'}
                </h3>

                {pUnitType === 'DRUM' ? (
                  <div className="space-y-3">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">Drum Capacity (ml)</label>
                        <select
                          value={['5000', '10000', '20000', '30000', '50000'].includes(pBottleSizeMl) ? pBottleSizeMl : 'custom'}
                          onChange={(e) => {
                            if (e.target.value !== 'custom') setPBottleSizeMl(e.target.value);
                          }}
                          className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                        >
                          <option value="5000">5,000 ml (5 Litres)</option>
                          <option value="10000">10,000 ml (10 Litres)</option>
                          <option value="20000">20,000 ml (20 Litres)</option>
                          <option value="30000">30,000 ml (30L Keg)</option>
                          <option value="50000">50,000 ml (50L Keg)</option>
                          <option value="custom">Custom Capacity</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">Exact Drum Capacity (ml)</label>
                        <input
                          type="number"
                          min="100"
                          required
                          value={pBottleSizeMl}
                          onChange={(e) => setPBottleSizeMl(e.target.value)}
                          className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                        />
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Buying Price / ml ({currency}) *
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          value={pBuyingPricePerMl}
                          onChange={(e) => {
                            const perMl = e.target.value;
                            setPBuyingPricePerMl(perMl);
                            const cap = Number(pBottleSizeMl || 0);
                            if (perMl !== '' && cap > 0) {
                              setPPurchasePrice(String(Number((Number(perMl) * cap).toFixed(2))));
                            }
                          }}
                          placeholder="e.g. 1.50"
                          className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">
                          Whole Drum Selling ({currency})
                        </label>
                        <input
                          type="number"
                          min="0"
                          value={pSellingPrice}
                          onChange={(e) => setPSellingPrice(e.target.value)}
                          placeholder="0 if pour-only"
                          className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">Low-Stock Alert (Sealed)</label>
                        <input
                          type="number"
                          min="0"
                          required
                          value={pLowThreshold}
                          onChange={(e) => setPLowThreshold(e.target.value)}
                          className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                        />
                      </div>
                    </div>

                    {!editingProduct && (
                      <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">
                            Initial Open Drum Volume (ml)
                          </label>
                          <input
                            type="number"
                            min="0"
                            value={pInitialDrumMl}
                            onChange={(e) => setPInitialDrumMl(e.target.value)}
                            placeholder="e.g. 3500"
                            className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">
                            Initial Sealed Drums Qty
                          </label>
                          <input
                            type="number"
                            min="0"
                            value={pInitialQty}
                            onChange={(e) => setPInitialQty(e.target.value)}
                            className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {pUnitType === 'BOTTLE' && (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">Bottle Size (ml)</label>
                          <select
                            value={['375', '500', '750', '1000', '1500'].includes(pBottleSizeMl) ? pBottleSizeMl : 'custom'}
                            onChange={(e) => {
                              if (e.target.value !== 'custom') setPBottleSizeMl(e.target.value);
                            }}
                            className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                          >
                            <option value="375">375 ml</option>
                            <option value="500">500 ml</option>
                            <option value="750">750 ml (Standard)</option>
                            <option value="1000">1,000 ml (1 Litre)</option>
                            <option value="1500">1,500 ml (Magnum)</option>
                            <option value="custom">Custom ml</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">Exact Volume (ml)</label>
                          <input
                            type="number"
                            min="50"
                            required
                            value={pBottleSizeMl}
                            onChange={(e) => setPBottleSizeMl(e.target.value)}
                            className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                          />
                        </div>
                      </div>
                    )}

                    <div className="grid gap-3 sm:grid-cols-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">Buying Price ({currency}) *</label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          required
                          value={pPurchasePrice}
                          onChange={(e) => setPPurchasePrice(e.target.value)}
                          className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">Selling Price ({currency})</label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={pSellingPrice}
                          onChange={(e) => setPSellingPrice(e.target.value)}
                          className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700">Low-Stock Threshold</label>
                        <input
                          type="number"
                          min="0"
                          required
                          value={pLowThreshold}
                          onChange={(e) => setPLowThreshold(e.target.value)}
                          className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                        />
                      </div>
                    </div>

                    {!editingProduct && (
                      <div className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:grid-cols-3">
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">
                            Initial Opening Stock Qty
                          </label>
                          <input
                            type="number"
                            min="0"
                            value={pInitialQty}
                            onChange={(e) => setPInitialQty(e.target.value)}
                            className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">Supplier (Optional)</label>
                          <input
                            type="text"
                            value={pInitialSupplier}
                            onChange={(e) => setPInitialSupplier(e.target.value)}
                            placeholder="e.g. Distributor"
                            className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-700">Reference Note</label>
                          <input
                            type="text"
                            value={pInitialNote}
                            onChange={(e) => setPInitialNote(e.target.value)}
                            placeholder="Opening stock ref"
                            className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-3 text-sm"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Section 4: Configurable Pour Variants (Bottle & Drum) */}
              {pUnitType !== 'CAN_UNIT' && (
                <div className="space-y-3 border-t border-slate-200 pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      4. Pour Variants (Shots, Tots, Glasses)
                    </h3>
                    <label className="flex min-h-[36px] cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
                      <input
                        type="checkbox"
                        checked={pAllowShots}
                        onChange={(e) => setPAllowShots(e.target.checked)}
                        className="h-4 w-4"
                      />
                      <span>Enable pour sales</span>
                    </label>
                  </div>

                  {pAllowShots && (
                    <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          { label: 'Single Shot', ml: '30' },
                          { label: 'Double Shot', ml: '60' },
                          { label: 'Wine Glass', ml: '150' },
                          { label: 'Half Pint', ml: '250' },
                        ].map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => addPourVariantRow(preset.label, preset.ml, '')}
                            className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            + {preset.label} ({preset.ml}ml)
                          </button>
                        ))}
                      </div>

                      {pPourVariants.map((variant, idx) => (
                        <div
                          key={variant.key}
                          className="grid grid-cols-1 gap-2 rounded-xl border border-slate-200 bg-white p-2.5 sm:grid-cols-[1fr_110px_130px_44px] sm:items-end"
                        >
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600">
                              Variant {idx + 1} Label
                            </label>
                            <input
                              type="text"
                              required
                              value={variant.label}
                              onChange={(e) => updatePourVariantRow(variant.key, 'label', e.target.value)}
                              placeholder="e.g. Single Shot"
                              className="mt-0.5 min-h-[42px] w-full rounded-lg border border-slate-300 px-2.5 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600">Volume (ml)</label>
                            <input
                              type="number"
                              min="1"
                              required
                              value={variant.volumeMl}
                              onChange={(e) => updatePourVariantRow(variant.key, 'volumeMl', e.target.value)}
                              className="font-mono-num mt-0.5 min-h-[42px] w-full rounded-lg border border-slate-300 px-2.5 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600">
                              Sell Price ({currency})
                            </label>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              required
                              value={variant.sellingPrice}
                              onChange={(e) => updatePourVariantRow(variant.key, 'sellingPrice', e.target.value)}
                              className="font-mono-num mt-0.5 min-h-[42px] w-full rounded-lg border border-slate-300 px-2.5 text-xs"
                            />
                          </div>
                          <button
                            type="button"
                            disabled={pPourVariants.length <= 1}
                            onClick={() => removePourVariantRow(variant.key)}
                            aria-label={`Remove pour variant ${idx + 1}`}
                            className="flex h-[42px] w-full items-center justify-center rounded-lg border border-rose-200 text-rose-700 hover:bg-rose-50 disabled:opacity-40 sm:w-[42px]"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      ))}

                      <button
                        type="button"
                        onClick={() => addPourVariantRow('', '30', '')}
                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-teal-700 bg-white px-3 text-xs font-semibold text-teal-800 hover:bg-teal-50"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add Custom Pour Variant</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Footer: Archive, Delete & Save */}
              <div className="flex flex-col gap-2 border-t border-slate-200 pt-4 sm:flex-row sm:items-center sm:justify-between">
                {editingProduct && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void toggleArchive(editingProduct);
                        setProductModalOpen(false);
                      }}
                      className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Archive className="h-3.5 w-3.5" />
                      <span>{editingProduct.is_archived ? 'Restore' : 'Archive'}</span>
                    </button>

                    {confirmDeleteId === editingProduct.id ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleDeleteProduct(editingProduct)}
                          className="min-h-[44px] rounded-xl bg-rose-700 px-3 text-xs font-semibold text-white hover:bg-rose-800"
                        >
                          Confirm Delete
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="min-h-[44px] rounded-xl border border-slate-300 px-2.5 text-xs font-semibold text-slate-600"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(editingProduct.id)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-rose-200 px-3 text-xs font-semibold text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                )}

                <div className="flex gap-2 sm:ml-auto">
                  <button
                    type="button"
                    onClick={() => setProductModalOpen(false)}
                    className="min-h-[44px] flex-1 rounded-xl border border-slate-300 px-4 text-xs font-semibold text-slate-700 sm:flex-none"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={savingProduct}
                    className="min-h-[44px] flex-1 rounded-xl bg-teal-700 px-5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60 sm:flex-none"
                  >
                    {savingProduct ? 'Saving...' : editingProduct ? 'Save Changes' : 'Register Product'}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Separate Auditable Stock Loading Modal */}
      {stockModalProduct && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 sm:items-center sm:p-4">
          <div className="w-full rounded-t-3xl border border-slate-200 bg-white p-5 shadow-xl sm:max-w-md sm:rounded-2xl sm:p-6">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900">Load Stock: {stockModalProduct.name}</h2>
                  <OwnerTag ownerId={stockModalProduct.owner_id} />
                </div>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  New stock labeled under{' '}
                  <strong className="text-slate-900">
                    {stockModalProduct.owner_id === 'ADMIN_1' ? 'Admin 1' : 'Admin 2'}
                  </strong>{' '}
                  as an auditable stock movement.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setStockModalProduct(null)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleLoadStock} className="mt-4 space-y-3">
              {stockModalProduct.unit_type === 'DRUM' && (
                <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setDrumLoadMode('ML')}
                    className={`min-h-[40px] rounded-lg text-xs font-semibold ${
                      drumLoadMode === 'ML' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Add Volume (ml)
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrumLoadMode('SEALED')}
                    className={`min-h-[40px] rounded-lg text-xs font-semibold ${
                      drumLoadMode === 'SEALED' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                    }`}
                  >
                    Add Sealed Drums
                  </button>
                </div>
              )}

              {stockModalProduct.unit_type === 'DRUM' && drumLoadMode === 'ML' ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Volume Received (ml)</label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={loadVolumeMl}
                      onChange={(e) => setLoadVolumeMl(e.target.value)}
                      className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Cost / ml ({currency})</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      value={loadCostPerMl}
                      onChange={(e) => setLoadCostPerMl(e.target.value)}
                      className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">
                      {stockModalProduct.unit_type === 'DRUM' ? 'Sealed Drums Added' : 'Quantity Received'}
                    </label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={loadQty}
                      onChange={(e) => setLoadQty(e.target.value)}
                      className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700">Unit Cost ({currency})</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      value={loadCost}
                      onChange={(e) => setLoadCost(e.target.value)}
                      className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700">Supplier Name</label>
                <input
                  type="text"
                  value={loadSupplier}
                  onChange={(e) => setLoadSupplier(e.target.value)}
                  placeholder="e.g. East African Breweries / Distributor"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700">Reference / Delivery Note</label>
                <input
                  type="text"
                  value={loadNote}
                  onChange={(e) => setLoadNote(e.target.value)}
                  placeholder="Invoice # or supporting notes"
                  className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                />
              </div>

              <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                <span className="block text-xs font-semibold text-slate-700">Drink Photo (Optional Update)</span>
                <div className="flex items-center gap-3">
                  <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-slate-200 bg-white">
                    {loadImageUrl ? (
                      <img src={loadImageUrl} alt={stockModalProduct.name} className="h-full w-full object-cover" />
                    ) : (
                      <Wine className="h-5 w-5 text-slate-300" />
                    )}
                  </div>
                  <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-100">
                    <ImagePlus className="h-4 w-4" />
                    <span>{uploadingLoadImage ? 'Uploading...' : loadImageUrl ? 'Change Photo' : 'Upload Drink Photo'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      disabled={uploadingLoadImage}
                      onChange={(e) => void handleProductFileSelect(e, 'load')}
                      className="sr-only"
                    />
                  </label>
                </div>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setStockModalProduct(null)}
                  className="min-h-[44px] flex-1 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingLoad}
                  className="min-h-[44px] flex-1 rounded-xl bg-teal-700 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                >
                  {savingLoad ? 'Recording...' : 'Record Stock Purchase'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CSV Product Import Modal */}
      {csvModalOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 sm:items-center sm:p-4">
          <div className="max-h-[92vh] w-full overflow-y-auto rounded-t-3xl border border-slate-200 bg-white p-5 shadow-xl sm:max-w-3xl sm:rounded-2xl sm:p-6">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-bold text-slate-900">
                    CSV Product Import ({csvOwnerId === 'ADMIN_1' ? 'Admin 1' : 'Admin 2'})
                  </h2>
                  <OwnerTag ownerId={csvOwnerId} />
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  Matches existing SKUs under the selected Admin (updates details without overwriting stock) and
                  registers new SKUs automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCsvModalOpen(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <label className="block text-xs font-semibold text-slate-700">Import Products Under</label>
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  {(['ADMIN_1', 'ADMIN_2'] as const).map((own) => (
                    <button
                      key={own}
                      type="button"
                      onClick={() => setCsvOwnerId(own)}
                      className={`flex min-h-[40px] items-center justify-center gap-2 rounded-xl border px-3 text-xs font-semibold transition-colors ${
                        csvOwnerId === own
                          ? own === 'ADMIN_1'
                            ? 'border-indigo-600 bg-indigo-50 text-indigo-900 shadow-xs'
                            : 'border-amber-600 bg-amber-50 text-amber-950 shadow-xs'
                          : 'border-slate-300 bg-white text-slate-600'
                      }`}
                    >
                      <OwnerTag ownerId={own} />
                      <span>{own === 'ADMIN_1' ? 'Admin 1' : 'Admin 2'}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleDownloadCsvTemplate}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <Download className="h-4 w-4" />
                  <span>Download CSV Template</span>
                </button>
                <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 text-xs font-semibold text-white hover:bg-slate-800">
                  <Upload className="h-4 w-4" />
                  <span>Choose .csv File</span>
                  <input type="file" accept=".csv,text/csv" onChange={handleCsvFileUpload} className="sr-only" />
                </label>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700">Or Paste CSV Rows</label>
                <textarea
                  rows={5}
                  value={csvText}
                  onChange={(e) => {
                    setCsvText(e.target.value);
                    setCsvResult(null);
                  }}
                  placeholder="sku,name,category,unit_type,bottle_size_ml,buying_price,buying_price_per_ml,selling_price,initial_qty,initial_ml,low_stock_threshold,pour_variants"
                  className="font-mono-num mt-1 w-full rounded-xl border border-slate-300 p-3 text-xs"
                />
              </div>

              {csvPreviewRows.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-bold text-slate-700">
                    Preview ({csvPreviewRows.length} row{csvPreviewRows.length > 1 ? 's' : ''})
                  </p>
                  <div className="max-h-52 overflow-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 text-[11px] font-bold text-slate-600">
                        <tr>
                          <th className="px-3 py-2">Action</th>
                          <th className="px-3 py-2">SKU</th>
                          <th className="px-3 py-2">Name</th>
                          <th className="px-3 py-2">Type</th>
                          <th className="px-3 py-2">Sell / Pours</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {csvPreviewRows.map((r, i) => {
                          const matched = r.sku && ownerSkuSet.has(r.sku.toLowerCase());
                          return (
                            <tr key={i}>
                              <td className="px-3 py-2 font-semibold">
                                {matched ? (
                                  <span className="text-indigo-700">Update Meta</span>
                                ) : (
                                  <span className="text-teal-700">Create New</span>
                                )}
                              </td>
                              <td className="font-mono-num px-3 py-2">{r.sku || '(auto)'}</td>
                              <td className="px-3 py-2 font-medium text-slate-900">{r.name}</td>
                              <td className="px-3 py-2">{r.unit_type}</td>
                              <td className="font-mono-num px-3 py-2">
                                {r.selling_price || '0'} {r.pour_variants ? `· ${r.pour_variants}` : ''}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {csvResult && (
                <div className="rounded-xl border border-teal-200 bg-teal-50 p-3 text-xs text-teal-900">
                  <p className="font-bold">
                    Imported {csvResult.createdCount} new product(s) and updated {csvResult.updatedCount} existing SKU(s).
                  </p>
                  {csvResult.errors.length > 0 && (
                    <ul className="mt-2 list-disc pl-5 text-rose-700">
                      {csvResult.errors.map((err, idx) => (
                        <li key={idx}>
                          Row {err.row} ({err.sku || err.name || 'unknown'}): {err.error}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
                <button
                  type="button"
                  onClick={() => setCsvModalOpen(false)}
                  className="min-h-[44px] rounded-xl border border-slate-300 px-4 text-xs font-semibold text-slate-700"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={csvPreviewRows.length === 0 || importingCsv}
                  onClick={() => void handleRunCsvImport()}
                  className="min-h-[44px] rounded-xl bg-teal-700 px-5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                >
                  {importingCsv ? 'Importing...' : `Import ${csvPreviewRows.length} Product(s)`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Traceable Stock Movements History Modal */}
      {movementsOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 sm:items-center sm:p-4">
          <div className="max-h-[90vh] w-full overflow-y-auto rounded-t-3xl border border-slate-200 bg-white p-5 shadow-xl sm:max-w-3xl sm:rounded-2xl sm:p-6">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {movementsFilterProduct
                    ? `Stock Movements: ${movementsFilterProduct.name}`
                    : ownerFilter === 'ALL'
                      ? 'All Stock Movements (Admin 1 & Admin 2)'
                      : `${ownerFilter === 'ADMIN_1' ? 'Admin 1' : 'Admin 2'} Stock Movements`}
                </h2>
                <p className="text-xs text-slate-500">
                  Every stock purchase, bottle opening, pour sale, waiter issuance, and reconciliation.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMovementsOpen(false)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4">
              {loadingMovements ? (
                <p className="py-8 text-center text-xs text-slate-500">Loading movements...</p>
              ) : movements.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">No stock movements recorded yet.</p>
              ) : (
                <div className="divide-y divide-slate-100">
                  {movements.map((m) => (
                    <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-bold text-slate-900">
                            {m.product_name}{' '}
                            <span className="font-mono-num font-normal text-slate-500">({m.sku || m.product_id})</span>
                          </p>
                          <OwnerTag ownerId={m.owner_id} />
                        </div>
                        <p className="text-slate-600">
                          <span className="font-semibold">{m.movement_type}</span>
                          {m.supplier_name ? ` · Supplier: ${m.supplier_name}` : ''}
                          {m.reason ? ` · ${m.reason}` : ''}
                        </p>
                        <p className="text-[11px] text-slate-400">
                          By {m.actor_name || 'System'} · {formatDateTime(m.created_at)}
                        </p>
                      </div>
                      <div className="text-right font-mono-num">
                        {m.quantity_delta !== 0 && (
                          <p className={`font-bold ${m.quantity_delta > 0 ? 'text-teal-700' : 'text-rose-700'}`}>
                            {m.quantity_delta > 0 ? `+${m.quantity_delta}` : m.quantity_delta} qty
                          </p>
                        )}
                        {m.volume_delta_ml !== 0 && (
                          <p className={`font-semibold ${m.volume_delta_ml > 0 ? 'text-teal-700' : 'text-rose-700'}`}>
                            {m.volume_delta_ml > 0 ? `+${m.volume_delta_ml}` : m.volume_delta_ml} ml
                          </p>
                        )}
                        {m.batch_total_cost !== null && m.batch_total_cost > 0 && (
                          <p className="text-[11px] text-slate-500">{formatMoney(m.batch_total_cost, currency)}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bottle / Drum Ledger & Physical Reconciliation Modal */}
      {bottleProduct && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/60 sm:items-center sm:p-4">
          <div className="max-h-[90vh] w-full overflow-y-auto rounded-t-3xl border border-slate-200 bg-white p-5 shadow-xl sm:max-w-2xl sm:rounded-2xl sm:p-6">
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  {bottleProduct.name} — Container Ledger &amp; Reconciliation
                </h2>
                <p className="text-xs text-slate-500">
                  Track sealed vs opened containers, remaining ml, and reconcile physical counts.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBottleProduct(null)}
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {bottleProduct.unit_type !== 'CAN_UNIT' && (
              <div className="mt-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    Containers ({bottles.filter((b) => b.status !== 'EMPTY').length} active)
                  </h3>
                  <button
                    type="button"
                    onClick={handleOpenOneBottle}
                    className="min-h-[40px] rounded-xl bg-slate-900 px-3 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    Open 1 Sealed {bottleProduct.unit_type === 'DRUM' ? 'Drum' : 'Bottle'}
                  </button>
                </div>

                <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                  {bottles.slice(0, 30).map((b) => (
                    <div
                      key={b.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                    >
                      <div>
                        <span className="font-mono-num font-bold text-slate-900">{b.bottle_code}</span>
                        <span className="ml-2 text-slate-500">
                          {b.status} · {b.shots_sold} pours sold
                          {b.opened_at ? ` · Opened ${formatDateTime(b.opened_at)}` : ''}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono-num font-semibold text-slate-800">
                          {b.remaining_ml} / {b.capacity_ml} ml
                        </span>
                        {b.status === 'OPENED' && (
                          <button
                            type="button"
                            onClick={() => {
                              setReconcileTarget('OPENED_BOTTLE_ML');
                              setReconcileBottleId(b.id);
                              setReconcileActual(String(b.remaining_ml));
                            }}
                            className="min-h-[34px] rounded-lg border border-teal-700 bg-white px-2.5 text-[11px] font-semibold text-teal-800"
                          >
                            Count ml
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <form onSubmit={handleReconcile} className="mt-5 space-y-3 border-t border-slate-200 pt-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Stock Reconciliation (
                {reconcileTarget === 'OPENED_BOTTLE_ML' ? 'Opened Container Volume (ml)' : 'Sealed / Unit Count'})
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700">
                    Actual Physical Count {reconcileTarget === 'OPENED_BOTTLE_ML' ? '(ml)' : '(qty)'}
                  </label>
                  <input
                    type="number"
                    min="0"
                    required
                    value={reconcileActual}
                    onChange={(e) => setReconcileActual(e.target.value)}
                    className="font-mono-num mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700">Adjustment Reason (Required)</label>
                  <input
                    type="text"
                    required
                    value={reconcileReason}
                    onChange={(e) => setReconcileReason(e.target.value)}
                    placeholder="e.g. End-of-night dipstick count / breakage"
                    className="mt-1 min-h-[44px] w-full rounded-xl border border-slate-300 px-3 text-sm"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2">
                {reconcileTarget === 'OPENED_BOTTLE_ML' && (
                  <button
                    type="button"
                    onClick={() => {
                      setReconcileTarget('UNIT_OR_SEALED');
                      setReconcileBottleId(null);
                    }}
                    className="min-h-[44px] rounded-xl border border-slate-300 px-3 text-xs font-semibold text-slate-700"
                  >
                    Switch to Sealed Count
                  </button>
                )}
                <button
                  type="submit"
                  className="min-h-[44px] rounded-xl bg-teal-700 px-4 text-xs font-semibold text-white hover:bg-teal-800"
                >
                  Save Reconciliation
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
