export type RoleCode = 'ADMIN_1' | 'ADMIN_2' | 'CASHIER';
export type OwnerId = 'ADMIN_1' | 'ADMIN_2';

export interface AuthUser {
  id: number;
  username: string;
  email: string | null;
  fullName: string;
  roleCode: RoleCode;
  ownerScope: OwnerId | null;
}

export interface DeviceInfo {
  status: 'UNREGISTERED' | 'PENDING' | 'APPROVED' | 'REVOKED';
  deviceId: number | null;
  deviceName: string | null;
  pairingCode: string | null;
}

export interface BusinessSettings {
  business_name: string;
  currency_code: string;
  tax_rate_percent: number;
  tax_enabled: number;
  receipt_footer: string;
  default_shot_ml: number;
  waiter_allow_multiple_open_issuances?: number;
  waiter_max_outstanding_limit?: number;
  waiter_allocation_policy?: 'OLDEST_FIRST' | 'PROPORTIONAL';
  waiter_overdue_hours?: number;
}

export interface Category {
  id: number;
  name: string;
  sort_order: number;
}

export interface PourVariant {
  id: number;
  product_id: number;
  owner_id?: OwnerId;
  label: string;
  volume_ml: number;
  selling_price: number;
  is_active: number;
  sort_order: number;
}

export interface CatalogProduct {
  id: number;
  owner_id: OwnerId;
  category_id: number | null;
  category_name: string | null;
  name: string;
  sku: string | null;
  unit_type: 'BOTTLE' | 'CAN_UNIT' | 'DRUM';
  bottle_size_ml: number;
  shot_size_ml: number;
  is_liquor: number;
  allow_shot_sales: number;
  selling_price: number;
  shot_selling_price: number;
  low_stock_threshold: number;
  image_url?: string | null;
  sealed_quantity: number;
  opened_bottles_count: number;
  remaining_volume_ml: number;
  unit_quantity: number;
  pour_variants?: PourVariant[];
}

export interface AdminProduct extends CatalogProduct {
  purchase_price: number;
  buying_price_per_ml: number;
  is_archived: number;
}

export interface StockMovementRecord {
  id: number;
  product_id: number;
  product_name: string;
  sku: string | null;
  unit_type: 'BOTTLE' | 'CAN_UNIT' | 'DRUM';
  owner_id: OwnerId;
  bottle_id: number | null;
  bottle_code: string | null;
  movement_type: string;
  quantity_delta: number;
  volume_delta_ml: number;
  expected_value: number | null;
  actual_value: number | null;
  reason: string | null;
  reference_id: string | null;
  supplier_name: string | null;
  batch_total_cost: number | null;
  batch_note: string | null;
  actor_name: string | null;
  created_at: string;
}

export interface BottleRecord {
  id: number;
  product_id: number;
  owner_id: OwnerId;
  bottle_code: string;
  capacity_ml: number;
  remaining_ml: number;
  status: 'SEALED' | 'OPENED' | 'EMPTY';
  shots_sold: number;
  opened_at: string | null;
  emptied_at: string | null;
  created_at: string;
}

export type SaleMode = 'UNIT' | 'SEALED_BOTTLE' | 'SHOT';

export interface CartItem {
  key: string;
  productId: number;
  productName: string;
  ownerId: OwnerId;
  saleMode: SaleMode;
  pourVariantId?: number | null;
  quantity: number;
  unitPrice: number;
  shotSizeMl: number;
  bottleSizeMl: number;
}

export interface SaleItemRecord {
  id: number;
  product_id: number | null;
  product_name_snapshot: string;
  owner_id_snapshot: OwnerId | 'LEGACY_UNALLOCATED';
  sale_mode: SaleMode;
  quantity: number;
  volume_ml_sold: number;
  unit_selling_price: number;
  discount_allocation: number;
  tax_allocation: number;
  line_total: number;
  cogs_total?: number;
}

export interface SaleRecord {
  id: number;
  receipt_number: string;
  client_tx_id: string;
  cashier_id: number;
  cashier_name?: string;
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  total_amount: number;
  admin1_total: number;
  admin2_total: number;
  unallocated_total: number;
  payment_method: 'CASH' | 'MPESA' | 'SPLIT';
  amount_received: number;
  change_given: number;
  mpesa_reference: string | null;
  status: 'COMPLETED' | 'VOIDED' | 'REFUNDED' | 'LEGACY_UNALLOCATED';
  void_reason: string | null;
  created_at: string;
  items?: SaleItemRecord[];
}

export interface SuspendedOrder {
  id: number;
  order_label: string;
  cashier_name: string;
  discount_type: 'NONE' | 'FIXED' | 'PERCENT';
  discount_value: number;
  notes: string | null;
  created_at: string;
  items: Array<{
    id: number;
    product_id: number;
    product_name: string;
    owner_id: OwnerId;
    sale_mode: SaleMode;
    pour_variant_id?: number | null;
    quantity: number;
    unit_price: number;
    shot_size_ml: number;
  }>;
}

export interface OwnerMetrics {
  ownerId: OwnerId;
  posSalesRevenue?: number;
  waiterIssuedValue?: number;
  waiterCollectedRevenue?: number;
  waiterOutstandingBalance?: number;
  waiterApprovedReturns?: number;
  waiterApprovedLosses?: number;
  salesRevenue: number;
  cogs: number;
  grossProfit: number;
  expenses: number;
  netEarnings: number;
  transactionCount: number;
  unitsSold: number;
  inventoryValue: number;
  retailValue: number;
  lowStockItems: Array<{
    id: number;
    name: string;
    unit_type: string;
    low_stock_threshold: number;
    sealed_quantity: number;
    opened_bottles_count: number;
    remaining_volume_ml: number;
    unit_quantity: number;
  }>;
}

export interface PeriodOwnerMetrics extends OwnerMetrics {
  admin1GrossProfit?: number;
  admin2GrossProfit?: number;
  admin1NetEarnings?: number;
  admin2NetEarnings?: number;
  admin1SalesRevenue?: number;
  admin2SalesRevenue?: number;
}

export interface DashboardData {
  range: string;
  from: string;
  to: string;
  activeOwner: OwnerId;
  periods: {
    today: PeriodOwnerMetrics;
    week: PeriodOwnerMetrics;
    month: PeriodOwnerMetrics;
  };
  admin1: OwnerMetrics;
  admin2: OwnerMetrics;
  sharedExpenses: number;
  combined: {
    posSalesRevenue?: number;
    waiterIssuedValue?: number;
    waiterCollectedRevenue?: number;
    waiterOutstandingBalance?: number;
    waiterApprovedReturns?: number;
    waiterApprovedLosses?: number;
    salesRevenue: number;
    cogs: number;
    grossProfit: number;
    expenses: number;
    netEarnings: number;
    inventoryValue: number;
    retailValue?: number;
    unitsSold?: number;
    transactionCount: number;
  };
  legacyUnallocated: {
    total: number;
    count: number;
  };
  bestSelling: Array<{
    product_id: number;
    name: string;
    owner_id: string;
    qty_sold: number;
    revenue: number;
    profit: number;
  }>;
  slowMoving: Array<{
    id: number;
    name: string;
    owner_id: string;
    stock_left: number;
    qty_sold: number;
  }>;
  dailyTrend: Array<{
    day: string;
    admin1_sales: number;
    admin2_sales: number;
    total_sales: number;
    gross_profit: number;
  }>;
  recentTransactions: SaleRecord[];
}

export interface ExpenseRecord {
  id: number;
  owner_id: OwnerId | 'SHARED';
  category: string;
  description: string;
  amount: number;
  expense_date: string;
  status: 'ACTIVE' | 'REVERSED';
  reversal_reason: string | null;
  created_by_name?: string;
  reversed_by_name?: string;
  created_at: string;
}

export interface CashupRecord {
  id: number;
  cashier_id: number;
  cashier_name: string;
  shift_date: string;
  opening_cash: number;
  expected_cash: number;
  actual_cash: number;
  expected_mpesa: number;
  actual_mpesa: number;
  cash_difference: number;
  mpesa_difference: number;
  total_sales_count: number;
  notes: string | null;
  created_at: string;
}

export interface EmployeeRecord {
  id: number;
  username: string;
  email: string | null;
  full_name: string;
  role_code: RoleCode;
  owner_scope: OwnerId | null;
  is_active: number;
  created_at: string;
}

export interface DeviceRecord {
  id: number;
  device_name: string;
  device_type: string;
  pairing_code: string;
  status: 'PENDING' | 'APPROVED' | 'REVOKED';
  approved_by_name: string | null;
  last_seen_at: string;
  created_at: string;
}

export interface AuditLogRecord {
  id: number;
  user_id: number | null;
  username_snapshot: string | null;
  role_snapshot: string | null;
  action: string;
  entity_type: string;
  record_id: string | null;
  previous_value: string | null;
  new_value: string | null;
  created_at: string;
}

export interface OfflineSaleQueueItem {
  clientTxId: string;
  createdAt: string;
  totalAmount: number;
  payload: {
    clientTxId: string;
    items: Array<{ productId: number; saleMode: SaleMode; pourVariantId?: number | null; quantity: number }>;
    discountType: 'NONE' | 'FIXED' | 'PERCENT';
    discountValue: number;
    paymentMethod: 'CASH' | 'MPESA' | 'SPLIT';
    cashAmount: number;
    mpesaAmount: number;
    mpesaReference: string;
  };
}

export interface WaiterBalanceSummary {
  issuedTotal: number;
  collectedTotal: number;
  returnsTotal: number;
  adjustmentsTotal: number;
  outstandingBalance: number;
  admin1Outstanding: number;
  admin2Outstanding: number;
  openIssuancesCount: number;
  oldestOpenIssuedAt: string | null;
  isOverdue: boolean;
}

export interface WaiterProfile {
  id: number;
  waiter_code: string;
  full_name: string;
  employee_number: string;
  phone: string | null;
  employment_status: 'ACTIVE' | 'INACTIVE';
  registered_by_name?: string | null;
  registered_at: string;
  summary: WaiterBalanceSummary;
  periodIssued?: number;
  filteredOutstanding?: number;
}

export interface WaiterIssuanceItem {
  id: number;
  issuance_id: number;
  waiter_id: number;
  cashier_id: number;
  product_id: number;
  product_name_snapshot: string;
  owner_id_snapshot: OwnerId;
  sale_mode: SaleMode;
  quantity: number;
  returned_quantity: number;
  pending_return_quantity?: number;
  adjusted_quantity: number;
  volume_ml_issued: number;
  unit_selling_price_snapshot: number;
  total_amount_due: number;
  paid_amount: number;
  returned_amount: number;
  adjusted_amount: number;
  status: 'OPEN' | 'PARTIAL' | 'SETTLED' | 'REVERSED';
  issued_at: string;
}

export interface WaiterIssuanceRecord {
  id: number;
  issuance_ref: string;
  waiter_id: number;
  waiter_name?: string;
  waiter_code?: string;
  cashier_id: number;
  cashier_name?: string;
  total_amount: number;
  admin1_total: number;
  admin2_total: number;
  paid_amount: number;
  returned_amount: number;
  adjusted_amount: number;
  admin1_settled: number;
  admin2_settled: number;
  status: 'OPEN' | 'PARTIAL' | 'SETTLED' | 'REVERSED';
  notes: string | null;
  reversed_reason: string | null;
  reversed_by_name?: string | null;
  issued_at: string;
  items: WaiterIssuanceItem[];
}

export interface WaiterCollectionRecord {
  id: number;
  collection_ref: string;
  waiter_id: number;
  waiter_name?: string;
  waiter_code?: string;
  cashier_id: number;
  cashier_name?: string;
  amount_received: number;
  payment_method: 'CASH' | 'MPESA' | 'SPLIT';
  cash_amount: number;
  mpesa_amount: number;
  mpesa_reference: string | null;
  allocation_policy_used: 'OLDEST_FIRST' | 'PROPORTIONAL';
  admin1_allocated: number;
  admin2_allocated: number;
  notes: string | null;
  status: 'COMPLETED' | 'REVERSED';
  reversal_reason: string | null;
  collected_at: string;
  allocations?: Array<{
    id: number;
    issuance_id: number;
    issuance_ref: string;
    product_name_snapshot: string;
    owner_id: OwnerId;
    allocated_amount: number;
  }>;
}

export interface WaiterReturnRecord {
  id: number;
  return_ref: string;
  waiter_id: number;
  waiter_name?: string;
  waiter_code?: string;
  issuance_id: number;
  issuance_ref?: string;
  issuance_item_id: number;
  product_id: number;
  product_name?: string;
  owner_id_snapshot: OwnerId;
  quantity_returned: number;
  credit_amount: number;
  condition: 'UNOPENED' | 'OPENED' | 'DAMAGED' | 'CONSUMED';
  stock_restored: number;
  verification_status: 'PENDING' | 'APPROVED' | 'REJECTED';
  recorded_by_name?: string | null;
  verified_by_name?: string | null;
  verified_at: string | null;
  notes: string | null;
  status: 'ACTIVE' | 'REVERSED';
  created_at: string;
}

export type IncidentType =
  | 'SPILLED'
  | 'BROKEN'
  | 'LOST'
  | 'DAMAGED'
  | 'COMPLIMENTARY'
  | 'OTHER_APPROVED_ADJUSTMENT';

export interface WaiterIncidentRecord {
  id: number;
  incident_ref: string;
  waiter_id: number;
  waiter_name?: string;
  waiter_code?: string;
  issuance_id: number | null;
  issuance_ref?: string | null;
  issuance_item_id: number | null;
  product_id: number;
  product_name?: string;
  owner_id_snapshot: OwnerId;
  quantity: number;
  incident_type: IncidentType;
  description: string;
  requested_adjustment_amount: number;
  approved_adjustment_amount: number;
  approval_status: 'PENDING' | 'APPROVED' | 'REJECTED';
  recorded_by_name?: string | null;
  approved_by_name?: string | null;
  approved_at: string | null;
  approval_reason: string | null;
  status: 'ACTIVE' | 'REVERSED';
  created_at: string;
}

export interface WaiterSettings {
  allowMultipleOpenIssuances: boolean;
  maxOutstandingLimit: number;
  allocationPolicy: 'OLDEST_FIRST' | 'PROPORTIONAL';
  overdueHours: number;
}

export interface WaiterDashboardPayload {
  totals: {
    issuedPeriod: number;
    collectedPeriod: number;
    returnsPeriod: number;
    adjustmentsPeriod: number;
    outstandingBalance: number;
  };
  byAdmin: {
    ADMIN_1: {
      issuedPeriod: number;
      collectedPeriod: number;
      returnsPeriod: number;
      adjustmentsPeriod: number;
      outstandingBalance: number;
    };
    ADMIN_2: {
      issuedPeriod: number;
      collectedPeriod: number;
      returnsPeriod: number;
      adjustmentsPeriod: number;
      outstandingBalance: number;
    };
  };
  activeOutstandingAccountsCount: number;
  overdueCount: number;
  overdueWaiters: WaiterProfile[];
  pendingReturnsCount: number;
  pendingIncidentsCount: number;
  waiters: WaiterProfile[];
  recentIssuances: WaiterIssuanceRecord[];
  recentCollections: WaiterCollectionRecord[];
  recentReturns: WaiterReturnRecord[];
  recentIncidents: WaiterIncidentRecord[];
  settings: WaiterSettings;
}

export interface WaiterAccountPayload {
  waiter: WaiterProfile;
  summary: WaiterBalanceSummary;
  issuances: WaiterIssuanceRecord[];
  collections: WaiterCollectionRecord[];
  returns: WaiterReturnRecord[];
  incidents: WaiterIncidentRecord[];
  settings: WaiterSettings;
}
