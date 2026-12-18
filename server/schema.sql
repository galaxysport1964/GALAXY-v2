-- GALAXY INN PostgreSQL Schema (Supabase / PostgreSQL 14+)
-- Run directly in Supabase SQL Editor, or let the server execute it automatically on first request.

CREATE TABLE IF NOT EXISTS roles (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE CHECK (code IN ('ADMIN_1', 'ADMIN_2', 'CASHIER')),
  name TEXT NOT NULL,
  description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  email TEXT,
  full_name TEXT NOT NULL,
  role_code TEXT NOT NULL REFERENCES roles(code),
  owner_scope TEXT CHECK (owner_scope IN ('ADMIN_1', 'ADMIN_2') OR owner_scope IS NULL),
  password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  must_reset_password INTEGER NOT NULL DEFAULT 0,
  password_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
  id SERIAL PRIMARY KEY,
  owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
  category_id INTEGER REFERENCES categories(id),
  name TEXT NOT NULL,
  sku TEXT,
  unit_type TEXT NOT NULL DEFAULT 'BOTTLE' CHECK (unit_type IN ('BOTTLE', 'CAN_UNIT', 'DRUM')),
  bottle_size_ml INTEGER NOT NULL DEFAULT 750,
  shot_size_ml INTEGER NOT NULL DEFAULT 30,
  is_liquor INTEGER NOT NULL DEFAULT 1,
  allow_shot_sales INTEGER NOT NULL DEFAULT 0,
  purchase_price DOUBLE PRECISION NOT NULL DEFAULT 0,
  buying_price_per_ml DOUBLE PRECISION NOT NULL DEFAULT 0,
  selling_price DOUBLE PRECISION NOT NULL DEFAULT 0,
  shot_selling_price DOUBLE PRECISION NOT NULL DEFAULT 0,
  low_stock_threshold INTEGER NOT NULL DEFAULT 5,
  image_url TEXT,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS product_pour_variants (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
  label TEXT NOT NULL,
  volume_ml INTEGER NOT NULL CHECK (volume_ml > 0),
  selling_price DOUBLE PRECISION NOT NULL CHECK (selling_price >= 0),
  is_active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inventories (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL UNIQUE REFERENCES products(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
  sealed_quantity INTEGER NOT NULL DEFAULT 0,
  opened_bottles_count INTEGER NOT NULL DEFAULT 0,
  remaining_volume_ml INTEGER NOT NULL DEFAULT 0,
  unit_quantity INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_batches (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
  quantity_added INTEGER NOT NULL,
  unit_purchase_cost DOUBLE PRECISION NOT NULL,
  total_cost DOUBLE PRECISION NOT NULL,
  supplier_name TEXT,
  reference_note TEXT,
  created_by INTEGER REFERENCES profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bottles (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
  batch_id INTEGER REFERENCES stock_batches(id),
  bottle_code TEXT NOT NULL,
  capacity_ml INTEGER NOT NULL,
  remaining_ml INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'SEALED' CHECK (status IN ('SEALED', 'OPENED', 'EMPTY')),
  shots_sold INTEGER NOT NULL DEFAULT 0,
  opened_at TIMESTAMPTZ,
  emptied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id SERIAL PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
  bottle_id INTEGER REFERENCES bottles(id),
  movement_type TEXT NOT NULL CHECK (movement_type IN (
    'PURCHASE', 'SALE_UNIT', 'SALE_BOTTLE', 'OPEN_BOTTLE', 'SALE_SHOT',
    'ADJUSTMENT', 'RECONCILIATION', 'VOID_RESTORE', 'REFUND_RESTORE',
    'WAITER_ISSUE', 'WAITER_RETURN_RESTORE'
  )),
  quantity_delta INTEGER NOT NULL DEFAULT 0,
  volume_delta_ml INTEGER NOT NULL DEFAULT 0,
  expected_value DOUBLE PRECISION,
  actual_value DOUBLE PRECISION,
  reason TEXT,
  reference_id TEXT,
  created_by INTEGER REFERENCES profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS device_authorisations (
  id SERIAL PRIMARY KEY,
  device_token_hash TEXT NOT NULL UNIQUE,
  device_name TEXT NOT NULL,
  device_type TEXT NOT NULL DEFAULT 'Browser',
  pairing_code TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REVOKED')),
  approved_by INTEGER REFERENCES profiles(id),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS customers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sales (
  id SERIAL PRIMARY KEY,
  receipt_number TEXT NOT NULL UNIQUE,
  client_tx_id TEXT NOT NULL UNIQUE,
  cashier_id INTEGER REFERENCES profiles(id),
  customer_id INTEGER REFERENCES customers(id),
  device_id INTEGER REFERENCES device_authorisations(id),
  subtotal DOUBLE PRECISION NOT NULL DEFAULT 0,
  discount_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  tax_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  admin1_total DOUBLE PRECISION NOT NULL DEFAULT 0,
  admin2_total DOUBLE PRECISION NOT NULL DEFAULT 0,
  unallocated_total DOUBLE PRECISION NOT NULL DEFAULT 0,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'MPESA', 'SPLIT')),
  amount_received DOUBLE PRECISION NOT NULL DEFAULT 0,
  change_given DOUBLE PRECISION NOT NULL DEFAULT 0,
  mpesa_reference TEXT,
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'VOIDED', 'REFUNDED', 'LEGACY_UNALLOCATED')),
  void_reason TEXT,
  voided_by INTEGER REFERENCES profiles(id),
  voided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sale_items (
  id SERIAL PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  product_id INTEGER REFERENCES products(id),
  product_name_snapshot TEXT NOT NULL,
  owner_id_snapshot TEXT NOT NULL CHECK (owner_id_snapshot IN ('ADMIN_1', 'ADMIN_2', 'LEGACY_UNALLOCATED')),
  sale_mode TEXT NOT NULL CHECK (sale_mode IN ('UNIT', 'SEALED_BOTTLE', 'SHOT')),
  quantity INTEGER NOT NULL,
  volume_ml_sold INTEGER NOT NULL DEFAULT 0,
  unit_selling_price DOUBLE PRECISION NOT NULL,
  unit_purchase_cost_snapshot DOUBLE PRECISION NOT NULL DEFAULT 0,
  discount_allocation DOUBLE PRECISION NOT NULL DEFAULT 0,
  tax_allocation DOUBLE PRECISION NOT NULL DEFAULT 0,
  line_total DOUBLE PRECISION NOT NULL,
  cogs_total DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  method TEXT NOT NULL CHECK (method IN ('CASH', 'MPESA')),
  amount DOUBLE PRECISION NOT NULL,
  reference TEXT,
  received_by INTEGER REFERENCES profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS expenses (
  id SERIAL PRIMARY KEY,
  owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2', 'SHARED')),
  category TEXT NOT NULL,
  description TEXT NOT NULL,
  amount DOUBLE PRECISION NOT NULL CHECK (amount > 0),
  expense_date DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
  reversal_reason TEXT,
  reversed_by INTEGER REFERENCES profiles(id),
  reversed_at TIMESTAMPTZ,
  created_by INTEGER REFERENCES profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cashups (
  id SERIAL PRIMARY KEY,
  cashier_id INTEGER NOT NULL REFERENCES profiles(id),
  shift_date DATE NOT NULL,
  opening_cash DOUBLE PRECISION NOT NULL DEFAULT 0,
  expected_cash DOUBLE PRECISION NOT NULL DEFAULT 0,
  actual_cash DOUBLE PRECISION NOT NULL DEFAULT 0,
  expected_mpesa DOUBLE PRECISION NOT NULL DEFAULT 0,
  actual_mpesa DOUBLE PRECISION NOT NULL DEFAULT 0,
  cash_difference DOUBLE PRECISION NOT NULL DEFAULT 0,
  mpesa_difference DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_sales_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'CLOSED' CHECK (status IN ('OPEN', 'CLOSED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS suspended_orders (
  id SERIAL PRIMARY KEY,
  order_label TEXT NOT NULL,
  cashier_id INTEGER NOT NULL REFERENCES profiles(id),
  discount_type TEXT NOT NULL DEFAULT 'NONE' CHECK (discount_type IN ('NONE', 'FIXED', 'PERCENT')),
  discount_value DOUBLE PRECISION NOT NULL DEFAULT 0,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'SUSPENDED' CHECK (status IN ('SUSPENDED', 'RESUMED', 'CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS suspended_order_items (
  id SERIAL PRIMARY KEY,
  suspended_order_id INTEGER NOT NULL REFERENCES suspended_orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  sale_mode TEXT NOT NULL CHECK (sale_mode IN ('UNIT', 'SEALED_BOTTLE', 'SHOT')),
  pour_variant_id INTEGER,
  quantity INTEGER NOT NULL,
  unit_price DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id SERIAL PRIMARY KEY,
  user_id INTEGER REFERENCES profiles(id),
  username_snapshot TEXT,
  role_snapshot TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  record_id TEXT,
  previous_value TEXT,
  new_value TEXT,
  ip_address TEXT,
  device_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS business_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  business_name TEXT NOT NULL DEFAULT 'GALAXY INN',
  currency_code TEXT NOT NULL DEFAULT 'KSh',
  tax_rate_percent DOUBLE PRECISION NOT NULL DEFAULT 0,
  tax_enabled INTEGER NOT NULL DEFAULT 0,
  receipt_footer TEXT NOT NULL DEFAULT 'Thank you for your business. Drink responsibly.',
  default_shot_ml INTEGER NOT NULL DEFAULT 30,
  waiter_allow_multiple_open_issuances INTEGER NOT NULL DEFAULT 1,
  waiter_max_outstanding_limit DOUBLE PRECISION NOT NULL DEFAULT 0,
  waiter_allocation_policy TEXT NOT NULL DEFAULT 'OLDEST_FIRST' CHECK (waiter_allocation_policy IN ('OLDEST_FIRST', 'PROPORTIONAL')),
  waiter_overdue_hours INTEGER NOT NULL DEFAULT 24,
  updated_by INTEGER REFERENCES profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS waiters (
  id SERIAL PRIMARY KEY,
  waiter_code TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  employee_number TEXT NOT NULL UNIQUE,
  phone TEXT,
  employment_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (employment_status IN ('ACTIVE', 'INACTIVE')),
  registered_by INTEGER REFERENCES profiles(id),
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS waiter_issuances (
  id SERIAL PRIMARY KEY,
  issuance_ref TEXT NOT NULL UNIQUE,
  client_tx_id TEXT NOT NULL UNIQUE,
  waiter_id INTEGER NOT NULL REFERENCES waiters(id),
  cashier_id INTEGER NOT NULL REFERENCES profiles(id),
  device_id INTEGER REFERENCES device_authorisations(id),
  total_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  admin1_total DOUBLE PRECISION NOT NULL DEFAULT 0,
  admin2_total DOUBLE PRECISION NOT NULL DEFAULT 0,
  paid_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  returned_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  adjusted_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  admin1_settled DOUBLE PRECISION NOT NULL DEFAULT 0,
  admin2_settled DOUBLE PRECISION NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTIAL', 'SETTLED', 'REVERSED')),
  notes TEXT,
  reversed_reason TEXT,
  reversed_by INTEGER REFERENCES profiles(id),
  reversed_at TIMESTAMPTZ,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS waiter_issuance_items (
  id SERIAL PRIMARY KEY,
  issuance_id INTEGER NOT NULL REFERENCES waiter_issuances(id) ON DELETE CASCADE,
  waiter_id INTEGER NOT NULL REFERENCES waiters(id),
  cashier_id INTEGER NOT NULL REFERENCES profiles(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  product_name_snapshot TEXT NOT NULL,
  owner_id_snapshot TEXT NOT NULL CHECK (owner_id_snapshot IN ('ADMIN_1', 'ADMIN_2')),
  sale_mode TEXT NOT NULL CHECK (sale_mode IN ('UNIT', 'SEALED_BOTTLE', 'SHOT')),
  quantity INTEGER NOT NULL,
  returned_quantity INTEGER NOT NULL DEFAULT 0,
  adjusted_quantity INTEGER NOT NULL DEFAULT 0,
  volume_ml_issued INTEGER NOT NULL DEFAULT 0,
  unit_selling_price_snapshot DOUBLE PRECISION NOT NULL,
  unit_purchase_cost_snapshot DOUBLE PRECISION NOT NULL DEFAULT 0,
  total_amount_due DOUBLE PRECISION NOT NULL,
  cogs_total DOUBLE PRECISION NOT NULL DEFAULT 0,
  paid_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  returned_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  adjusted_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTIAL', 'SETTLED', 'REVERSED')),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS waiter_collections (
  id SERIAL PRIMARY KEY,
  collection_ref TEXT NOT NULL UNIQUE,
  client_tx_id TEXT NOT NULL UNIQUE,
  waiter_id INTEGER NOT NULL REFERENCES waiters(id),
  cashier_id INTEGER NOT NULL REFERENCES profiles(id),
  device_id INTEGER REFERENCES device_authorisations(id),
  amount_received DOUBLE PRECISION NOT NULL CHECK (amount_received > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'MPESA', 'SPLIT')),
  cash_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  mpesa_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  mpesa_reference TEXT,
  allocation_policy_used TEXT NOT NULL DEFAULT 'OLDEST_FIRST',
  admin1_allocated DOUBLE PRECISION NOT NULL DEFAULT 0,
  admin2_allocated DOUBLE PRECISION NOT NULL DEFAULT 0,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'REVERSED')),
  reversal_reason TEXT,
  reversed_by INTEGER REFERENCES profiles(id),
  reversed_at TIMESTAMPTZ,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS waiter_collection_allocations (
  id SERIAL PRIMARY KEY,
  collection_id INTEGER NOT NULL REFERENCES waiter_collections(id) ON DELETE CASCADE,
  issuance_id INTEGER NOT NULL REFERENCES waiter_issuances(id),
  issuance_item_id INTEGER NOT NULL REFERENCES waiter_issuance_items(id),
  owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
  allocated_amount DOUBLE PRECISION NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS waiter_returns (
  id SERIAL PRIMARY KEY,
  return_ref TEXT NOT NULL UNIQUE,
  waiter_id INTEGER NOT NULL REFERENCES waiters(id),
  issuance_id INTEGER NOT NULL REFERENCES waiter_issuances(id),
  issuance_item_id INTEGER NOT NULL REFERENCES waiter_issuance_items(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  owner_id_snapshot TEXT NOT NULL CHECK (owner_id_snapshot IN ('ADMIN_1', 'ADMIN_2')),
  quantity_returned INTEGER NOT NULL CHECK (quantity_returned > 0),
  credit_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  condition TEXT NOT NULL CHECK (condition IN ('UNOPENED', 'OPENED', 'DAMAGED', 'CONSUMED')),
  stock_restored INTEGER NOT NULL DEFAULT 0,
  verification_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (verification_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  recorded_by INTEGER NOT NULL REFERENCES profiles(id),
  verified_by INTEGER REFERENCES profiles(id),
  verified_at TIMESTAMPTZ,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
  reversal_reason TEXT,
  reversed_by INTEGER REFERENCES profiles(id),
  reversed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS waiter_incidents (
  id SERIAL PRIMARY KEY,
  incident_ref TEXT NOT NULL UNIQUE,
  waiter_id INTEGER NOT NULL REFERENCES waiters(id),
  issuance_id INTEGER REFERENCES waiter_issuances(id),
  issuance_item_id INTEGER REFERENCES waiter_issuance_items(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  owner_id_snapshot TEXT NOT NULL CHECK (owner_id_snapshot IN ('ADMIN_1', 'ADMIN_2')),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  incident_type TEXT NOT NULL CHECK (incident_type IN ('SPILLED', 'BROKEN', 'LOST', 'DAMAGED', 'COMPLIMENTARY', 'OTHER_APPROVED_ADJUSTMENT')),
  description TEXT NOT NULL,
  requested_adjustment_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  approved_adjustment_amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  approval_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
  recorded_by INTEGER NOT NULL REFERENCES profiles(id),
  approved_by INTEGER REFERENCES profiles(id),
  approved_at TIMESTAMPTZ,
  approval_reason TEXT,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
  reversal_reason TEXT,
  reversed_by INTEGER REFERENCES profiles(id),
  reversed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_owner ON products(owner_id, is_archived);
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_owner_sku ON products(owner_id, LOWER(sku)) WHERE sku IS NOT NULL AND sku <> '';
CREATE INDEX IF NOT EXISTS idx_pour_variants_product ON product_pour_variants(product_id, is_active, sort_order);
CREATE INDEX IF NOT EXISTS idx_bottles_product_status ON bottles(product_id, status);
CREATE INDEX IF NOT EXISTS idx_sales_created_at ON sales(created_at, status);
CREATE INDEX IF NOT EXISTS idx_sale_items_owner ON sale_items(owner_id_snapshot, sale_id);
CREATE INDEX IF NOT EXISTS idx_expenses_owner_date ON expenses(owner_id, expense_date, status);
CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_waiter_issuances_waiter ON waiter_issuances(waiter_id, status, issued_at);
CREATE INDEX IF NOT EXISTS idx_waiter_issuance_items_owner ON waiter_issuance_items(owner_id_snapshot, issuance_id);
CREATE INDEX IF NOT EXISTS idx_waiter_collections_waiter ON waiter_collections(waiter_id, collected_at);
CREATE INDEX IF NOT EXISTS idx_waiter_returns_waiter ON waiter_returns(waiter_id, verification_status);
CREATE INDEX IF NOT EXISTS idx_waiter_incidents_waiter ON waiter_incidents(waiter_id, approval_status);

INSERT INTO roles (code, name, description) VALUES
  ('ADMIN_1', 'Administrator 1', 'Independent inventory owner, financial dashboard, and system administrator'),
  ('ADMIN_2', 'Administrator 2', 'Independent inventory owner, financial dashboard, and system administrator'),
  ('CASHIER', 'Cashier', 'Combined POS operator with sales, suspended order, and cash-up access')
ON CONFLICT (code) DO NOTHING;

INSERT INTO business_settings (id, business_name) VALUES (1, 'GALAXY INN')
ON CONFLICT (id) DO NOTHING;

INSERT INTO categories (name, sort_order) VALUES
  ('Whisky & Bourbon', 1),
  ('Vodka & Gin', 2),
  ('Beers & Ciders', 3),
  ('Rum & Brandy', 4),
  ('Wines', 5),
  ('Mixers & Soft Drinks', 6)
ON CONFLICT (name) DO NOTHING;
