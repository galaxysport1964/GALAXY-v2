import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const dataDir = process.env['POS_DATA_DIR']
  ? path.resolve(process.env['POS_DATA_DIR'])
  : path.resolve(process.cwd(), '.data');

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'pos-galaxy.sqlite');
export const db = new DatabaseSync(dbPath, { enableForeignKeyConstraints: true });

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA foreign_keys = ON;');

export function initSchema(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE CHECK (code IN ('ADMIN_1', 'ADMIN_2', 'CASHIER')),
      name TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      email TEXT,
      full_name TEXT NOT NULL,
      role_code TEXT NOT NULL REFERENCES roles(code),
      owner_scope TEXT CHECK (owner_scope IN ('ADMIN_1', 'ADMIN_2') OR owner_scope IS NULL),
      password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      must_reset_password INTEGER NOT NULL DEFAULT 0,
      password_version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
      category_id INTEGER REFERENCES categories(id),
      name TEXT NOT NULL,
      sku TEXT,
      unit_type TEXT NOT NULL DEFAULT 'BOTTLE' CHECK (unit_type IN ('BOTTLE', 'CAN_UNIT', 'DRUM')),
      bottle_size_ml INTEGER NOT NULL DEFAULT 750,
      shot_size_ml INTEGER NOT NULL DEFAULT 30,
      is_liquor INTEGER NOT NULL DEFAULT 1,
      allow_shot_sales INTEGER NOT NULL DEFAULT 0,
      purchase_price REAL NOT NULL DEFAULT 0,
      buying_price_per_ml REAL NOT NULL DEFAULT 0,
      selling_price REAL NOT NULL DEFAULT 0,
      shot_selling_price REAL NOT NULL DEFAULT 0,
      low_stock_threshold INTEGER NOT NULL DEFAULT 5,
      image_url TEXT,
      is_archived INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS product_pour_variants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
      label TEXT NOT NULL,
      volume_ml INTEGER NOT NULL CHECK (volume_ml > 0),
      selling_price REAL NOT NULL CHECK (selling_price >= 0),
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS inventories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL UNIQUE REFERENCES products(id) ON DELETE CASCADE,
      owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
      sealed_quantity INTEGER NOT NULL DEFAULT 0,
      opened_bottles_count INTEGER NOT NULL DEFAULT 0,
      remaining_volume_ml INTEGER NOT NULL DEFAULT 0,
      unit_quantity INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS stock_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
      quantity_added INTEGER NOT NULL,
      unit_purchase_cost REAL NOT NULL,
      total_cost REAL NOT NULL,
      supplier_name TEXT,
      reference_note TEXT,
      created_by INTEGER REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bottles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
      batch_id INTEGER REFERENCES stock_batches(id),
      bottle_code TEXT NOT NULL,
      capacity_ml INTEGER NOT NULL,
      remaining_ml INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'SEALED' CHECK (status IN ('SEALED', 'OPENED', 'EMPTY')),
      shots_sold INTEGER NOT NULL DEFAULT 0,
      opened_at TEXT,
      emptied_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      expected_value REAL,
      actual_value REAL,
      reason TEXT,
      reference_id TEXT,
      created_by INTEGER REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS device_authorisations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_token_hash TEXT NOT NULL UNIQUE,
      device_name TEXT NOT NULL,
      device_type TEXT NOT NULL DEFAULT 'Browser',
      pairing_code TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REVOKED')),
      approved_by INTEGER REFERENCES profiles(id),
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT NOT NULL UNIQUE,
      client_tx_id TEXT NOT NULL UNIQUE,
      cashier_id INTEGER REFERENCES profiles(id),
      customer_id INTEGER REFERENCES customers(id),
      device_id INTEGER REFERENCES device_authorisations(id),
      subtotal REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      admin1_total REAL NOT NULL DEFAULT 0,
      admin2_total REAL NOT NULL DEFAULT 0,
      unallocated_total REAL NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'MPESA', 'SPLIT')),
      amount_received REAL NOT NULL DEFAULT 0,
      change_given REAL NOT NULL DEFAULT 0,
      mpesa_reference TEXT,
      status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'VOIDED', 'REFUNDED', 'LEGACY_UNALLOCATED')),
      void_reason TEXT,
      voided_by INTEGER REFERENCES profiles(id),
      voided_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sale_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id),
      product_name_snapshot TEXT NOT NULL,
      owner_id_snapshot TEXT NOT NULL CHECK (owner_id_snapshot IN ('ADMIN_1', 'ADMIN_2', 'LEGACY_UNALLOCATED')),
      sale_mode TEXT NOT NULL CHECK (sale_mode IN ('UNIT', 'SEALED_BOTTLE', 'SHOT')),
      quantity INTEGER NOT NULL,
      volume_ml_sold INTEGER NOT NULL DEFAULT 0,
      unit_selling_price REAL NOT NULL,
      unit_purchase_cost_snapshot REAL NOT NULL DEFAULT 0,
      discount_allocation REAL NOT NULL DEFAULT 0,
      tax_allocation REAL NOT NULL DEFAULT 0,
      line_total REAL NOT NULL,
      cogs_total REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
      method TEXT NOT NULL CHECK (method IN ('CASH', 'MPESA')),
      amount REAL NOT NULL,
      reference TEXT,
      received_by INTEGER REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2', 'SHARED')),
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      amount REAL NOT NULL CHECK (amount > 0),
      expense_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
      reversal_reason TEXT,
      reversed_by INTEGER REFERENCES profiles(id),
      reversed_at TEXT,
      created_by INTEGER REFERENCES profiles(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS cashups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      cashier_id INTEGER NOT NULL REFERENCES profiles(id),
      shift_date TEXT NOT NULL,
      opening_cash REAL NOT NULL DEFAULT 0,
      expected_cash REAL NOT NULL DEFAULT 0,
      actual_cash REAL NOT NULL DEFAULT 0,
      expected_mpesa REAL NOT NULL DEFAULT 0,
      actual_mpesa REAL NOT NULL DEFAULT 0,
      cash_difference REAL NOT NULL DEFAULT 0,
      mpesa_difference REAL NOT NULL DEFAULT 0,
      total_sales_count INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'CLOSED' CHECK (status IN ('OPEN', 'CLOSED')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS suspended_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_label TEXT NOT NULL,
      cashier_id INTEGER NOT NULL REFERENCES profiles(id),
      discount_type TEXT NOT NULL DEFAULT 'NONE' CHECK (discount_type IN ('NONE', 'FIXED', 'PERCENT')),
      discount_value REAL NOT NULL DEFAULT 0,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'SUSPENDED' CHECK (status IN ('SUSPENDED', 'RESUMED', 'CANCELLED')),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS suspended_order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      suspended_order_id INTEGER NOT NULL REFERENCES suspended_orders(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id),
      sale_mode TEXT NOT NULL CHECK (sale_mode IN ('UNIT', 'SEALED_BOTTLE', 'SHOT')),
      pour_variant_id INTEGER,
      quantity INTEGER NOT NULL,
      unit_price REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS business_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      business_name TEXT NOT NULL DEFAULT 'POS-GALAXY Spirits & Lounge',
      currency_code TEXT NOT NULL DEFAULT 'KSh',
      tax_rate_percent REAL NOT NULL DEFAULT 0,
      tax_enabled INTEGER NOT NULL DEFAULT 0,
      receipt_footer TEXT NOT NULL DEFAULT 'Thank you for your business. Drink responsibly.',
      default_shot_ml INTEGER NOT NULL DEFAULT 30,
      waiter_allow_multiple_open_issuances INTEGER NOT NULL DEFAULT 1,
      waiter_max_outstanding_limit REAL NOT NULL DEFAULT 0,
      waiter_allocation_policy TEXT NOT NULL DEFAULT 'OLDEST_FIRST' CHECK (waiter_allocation_policy IN ('OLDEST_FIRST', 'PROPORTIONAL')),
      waiter_overdue_hours INTEGER NOT NULL DEFAULT 24,
      updated_by INTEGER REFERENCES profiles(id),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS waiters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      waiter_code TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      employee_number TEXT NOT NULL UNIQUE,
      phone TEXT,
      employment_status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (employment_status IN ('ACTIVE', 'INACTIVE')),
      registered_by INTEGER REFERENCES profiles(id),
      registered_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS waiter_issuances (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      issuance_ref TEXT NOT NULL UNIQUE,
      client_tx_id TEXT NOT NULL UNIQUE,
      waiter_id INTEGER NOT NULL REFERENCES waiters(id),
      cashier_id INTEGER NOT NULL REFERENCES profiles(id),
      device_id INTEGER REFERENCES device_authorisations(id),
      total_amount REAL NOT NULL DEFAULT 0,
      admin1_total REAL NOT NULL DEFAULT 0,
      admin2_total REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      returned_amount REAL NOT NULL DEFAULT 0,
      adjusted_amount REAL NOT NULL DEFAULT 0,
      admin1_settled REAL NOT NULL DEFAULT 0,
      admin2_settled REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTIAL', 'SETTLED', 'REVERSED')),
      notes TEXT,
      reversed_reason TEXT,
      reversed_by INTEGER REFERENCES profiles(id),
      reversed_at TEXT,
      issued_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS waiter_issuance_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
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
      unit_selling_price_snapshot REAL NOT NULL,
      unit_purchase_cost_snapshot REAL NOT NULL DEFAULT 0,
      total_amount_due REAL NOT NULL,
      cogs_total REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      returned_amount REAL NOT NULL DEFAULT 0,
      adjusted_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'PARTIAL', 'SETTLED', 'REVERSED')),
      issued_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS waiter_collections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      collection_ref TEXT NOT NULL UNIQUE,
      client_tx_id TEXT NOT NULL UNIQUE,
      waiter_id INTEGER NOT NULL REFERENCES waiters(id),
      cashier_id INTEGER NOT NULL REFERENCES profiles(id),
      device_id INTEGER REFERENCES device_authorisations(id),
      amount_received REAL NOT NULL CHECK (amount_received > 0),
      payment_method TEXT NOT NULL CHECK (payment_method IN ('CASH', 'MPESA', 'SPLIT')),
      cash_amount REAL NOT NULL DEFAULT 0,
      mpesa_amount REAL NOT NULL DEFAULT 0,
      mpesa_reference TEXT,
      allocation_policy_used TEXT NOT NULL DEFAULT 'OLDEST_FIRST',
      admin1_allocated REAL NOT NULL DEFAULT 0,
      admin2_allocated REAL NOT NULL DEFAULT 0,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK (status IN ('COMPLETED', 'REVERSED')),
      reversal_reason TEXT,
      reversed_by INTEGER REFERENCES profiles(id),
      reversed_at TEXT,
      collected_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS waiter_collection_allocations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      collection_id INTEGER NOT NULL REFERENCES waiter_collections(id) ON DELETE CASCADE,
      issuance_id INTEGER NOT NULL REFERENCES waiter_issuances(id),
      issuance_item_id INTEGER NOT NULL REFERENCES waiter_issuance_items(id),
      owner_id TEXT NOT NULL CHECK (owner_id IN ('ADMIN_1', 'ADMIN_2')),
      allocated_amount REAL NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS waiter_returns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      return_ref TEXT NOT NULL UNIQUE,
      waiter_id INTEGER NOT NULL REFERENCES waiters(id),
      issuance_id INTEGER NOT NULL REFERENCES waiter_issuances(id),
      issuance_item_id INTEGER NOT NULL REFERENCES waiter_issuance_items(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      owner_id_snapshot TEXT NOT NULL CHECK (owner_id_snapshot IN ('ADMIN_1', 'ADMIN_2')),
      quantity_returned INTEGER NOT NULL CHECK (quantity_returned > 0),
      credit_amount REAL NOT NULL DEFAULT 0,
      condition TEXT NOT NULL CHECK (condition IN ('UNOPENED', 'OPENED', 'DAMAGED', 'CONSUMED')),
      stock_restored INTEGER NOT NULL DEFAULT 0,
      verification_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (verification_status IN ('PENDING', 'APPROVED', 'REJECTED')),
      recorded_by INTEGER NOT NULL REFERENCES profiles(id),
      verified_by INTEGER REFERENCES profiles(id),
      verified_at TEXT,
      notes TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
      reversal_reason TEXT,
      reversed_by INTEGER REFERENCES profiles(id),
      reversed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS waiter_incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      incident_ref TEXT NOT NULL UNIQUE,
      waiter_id INTEGER NOT NULL REFERENCES waiters(id),
      issuance_id INTEGER REFERENCES waiter_issuances(id),
      issuance_item_id INTEGER REFERENCES waiter_issuance_items(id),
      product_id INTEGER NOT NULL REFERENCES products(id),
      owner_id_snapshot TEXT NOT NULL CHECK (owner_id_snapshot IN ('ADMIN_1', 'ADMIN_2')),
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      incident_type TEXT NOT NULL CHECK (incident_type IN ('SPILLED', 'BROKEN', 'LOST', 'DAMAGED', 'COMPLIMENTARY', 'OTHER_APPROVED_ADJUSTMENT')),
      description TEXT NOT NULL,
      requested_adjustment_amount REAL NOT NULL DEFAULT 0,
      approved_adjustment_amount REAL NOT NULL DEFAULT 0,
      approval_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (approval_status IN ('PENDING', 'APPROVED', 'REJECTED')),
      recorded_by INTEGER NOT NULL REFERENCES profiles(id),
      approved_by INTEGER REFERENCES profiles(id),
      approved_at TEXT,
      approval_reason TEXT,
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVERSED')),
      reversal_reason TEXT,
      reversed_by INTEGER REFERENCES profiles(id),
      reversed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_products_owner ON products(owner_id, is_archived);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_products_owner_sku ON products(owner_id, lower(sku)) WHERE sku IS NOT NULL AND sku != '';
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
  `);

  // Safe migrations for pre-existing SQLite databases
  const profileCols = db.prepare(`PRAGMA table_info(profiles)`).all().map((c) => String(c['name']));
  if (!profileCols.includes('password_version')) {
    db.exec(`ALTER TABLE profiles ADD COLUMN password_version INTEGER NOT NULL DEFAULT 1;`);
  }

  const bsCols = db.prepare(`PRAGMA table_info(business_settings)`).all().map((c) => String(c['name']));
  if (!bsCols.includes('waiter_allow_multiple_open_issuances')) {
    db.exec(`ALTER TABLE business_settings ADD COLUMN waiter_allow_multiple_open_issuances INTEGER NOT NULL DEFAULT 1;`);
  }
  if (!bsCols.includes('waiter_max_outstanding_limit')) {
    db.exec(`ALTER TABLE business_settings ADD COLUMN waiter_max_outstanding_limit REAL NOT NULL DEFAULT 0;`);
  }
  if (!bsCols.includes('waiter_allocation_policy')) {
    db.exec(`ALTER TABLE business_settings ADD COLUMN waiter_allocation_policy TEXT NOT NULL DEFAULT 'OLDEST_FIRST';`);
  }
  if (!bsCols.includes('waiter_overdue_hours')) {
    db.exec(`ALTER TABLE business_settings ADD COLUMN waiter_overdue_hours INTEGER NOT NULL DEFAULT 24;`);
  }

  const prodCols = db.prepare(`PRAGMA table_info(products)`).all().map((c) => String(c['name']));
  if (!prodCols.includes('image_url')) {
    db.exec(`ALTER TABLE products ADD COLUMN image_url TEXT;`);
  }
  if (!prodCols.includes('buying_price_per_ml')) {
    db.exec(`ALTER TABLE products ADD COLUMN buying_price_per_ml REAL NOT NULL DEFAULT 0;`);
  }

  const soiCols = db.prepare(`PRAGMA table_info(suspended_order_items)`).all().map((c) => String(c['name']));
  if (!soiCols.includes('pour_variant_id')) {
    db.exec(`ALTER TABLE suspended_order_items ADD COLUMN pour_variant_id INTEGER;`);
  }

  // Backfill product_pour_variants for pre-existing shot-enabled products that do not yet have variant rows
  const shotProductsWithoutVariants = db
    .prepare(
      `SELECT p.id, p.owner_id, p.shot_size_ml, p.shot_selling_price
       FROM products p
       WHERE p.allow_shot_sales = 1
         AND p.shot_size_ml > 0
         AND NOT EXISTS (SELECT 1 FROM product_pour_variants pv WHERE pv.product_id = p.id)`
    )
    .all();
  for (const sp of shotProductsWithoutVariants) {
    const ml = Number(sp['shot_size_ml']);
    const label = ml >= 125 ? `${ml}ml Glass` : ml === 60 ? 'Double Shot' : 'Single Shot';
    db.prepare(
      `INSERT INTO product_pour_variants (product_id, owner_id, label, volume_ml, selling_price, is_active, sort_order)
       VALUES (?, ?, ?, ?, ?, 1, 0)`
    ).run(Number(sp['id']), String(sp['owner_id']), label, ml, Number(sp['shot_selling_price']));
  }

  const smSchema = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'stock_movements'`)
    .get();
  if (smSchema && !String(smSchema['sql'] ?? '').includes('WAITER_ISSUE')) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN IMMEDIATE;
      ALTER TABLE stock_movements RENAME TO stock_movements_old;
      CREATE TABLE stock_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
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
        expected_value REAL,
        actual_value REAL,
        reason TEXT,
        reference_id TEXT,
        created_by INTEGER REFERENCES profiles(id),
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO stock_movements (id, product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, expected_value, actual_value, reason, reference_id, created_by, created_at)
      SELECT id, product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, expected_value, actual_value, reason, reference_id, created_by, created_at FROM stock_movements_old;
      DROP TABLE stock_movements_old;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }

  db.prepare(`INSERT OR IGNORE INTO roles (code, name, description) VALUES (?, ?, ?)`).run(
    'ADMIN_1',
    'Administrator 1',
    'Independent inventory owner, financial dashboard, and system administrator'
  );
  db.prepare(`INSERT OR IGNORE INTO roles (code, name, description) VALUES (?, ?, ?)`).run(
    'ADMIN_2',
    'Administrator 2',
    'Independent inventory owner, financial dashboard, and system administrator'
  );
  db.prepare(`INSERT OR IGNORE INTO roles (code, name, description) VALUES (?, ?, ?)`).run(
    'CASHIER',
    'Cashier',
    'Combined POS operator with sales, suspended order, and cash-up access'
  );

  db.prepare(`INSERT OR IGNORE INTO business_settings (id) VALUES (1)`).run();
}

export function withTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback failure if transaction was already closed
    }
    throw err;
  }
}

export function syncAdminsFromEnv(
  hashPasswordFn: (pw: string) => string,
  verifyPasswordFn: (pw: string, hash: string) => boolean
): void {
  const a1Email = process.env['ADMIN1_EMAIL']?.trim().toLowerCase();
  const a1Pass = process.env['ADMIN1_PASSWORD'];
  const a2Email = process.env['ADMIN2_EMAIL']?.trim().toLowerCase();
  const a2Pass = process.env['ADMIN2_PASSWORD'];

  if (!a1Email || !a1Pass || !a2Email || !a2Pass) return;

  if (a1Email === a2Email) {
    throw new Error('ADMIN1_EMAIL and ADMIN2_EMAIL must be distinct email addresses.');
  }

  const adminSpecs: Array<{
    roleCode: 'ADMIN_1' | 'ADMIN_2';
    ownerScope: 'ADMIN_1' | 'ADMIN_2';
    fullName: string;
    email: string;
    password: string;
  }> = [
    { roleCode: 'ADMIN_1', ownerScope: 'ADMIN_1', fullName: 'Admin 1', email: a1Email, password: a1Pass },
    { roleCode: 'ADMIN_2', ownerScope: 'ADMIN_2', fullName: 'Admin 2', email: a2Email, password: a2Pass },
  ];

  withTransaction(() => {
    for (const spec of adminSpecs) {
      const existing = db
        .prepare(
          `SELECT id, username, email, password_hash, is_active
           FROM profiles
           WHERE role_code = ?`
        )
        .get(spec.roleCode);

      if (!existing) {
        db.prepare(
          `INSERT INTO profiles (username, email, full_name, role_code, owner_scope, password_hash, password_version)
           VALUES (?, ?, ?, ?, ?, ?, 1)`
        ).run(spec.email, spec.email, spec.fullName, spec.roleCode, spec.ownerScope, hashPasswordFn(spec.password));
        continue;
      }

      const existingId = Number(existing['id']);
      const usernameChanged = String(existing['username']).toLowerCase() !== spec.email;
      const emailChanged = String(existing['email'] ?? '').toLowerCase() !== spec.email;
      const inactive = Number(existing['is_active']) !== 1;
      const passwordChanged = !verifyPasswordFn(spec.password, String(existing['password_hash']));

      if (usernameChanged || emailChanged || inactive || passwordChanged) {
        const nextHash = passwordChanged ? hashPasswordFn(spec.password) : String(existing['password_hash']);
        const bumpVersion = passwordChanged || inactive ? 1 : 0;
        db.prepare(
          `UPDATE profiles
           SET username = ?,
               email = ?,
               password_hash = ?,
               is_active = 1,
               password_version = password_version + ?,
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(spec.email, spec.email, nextHash, bumpVersion, existingId);
      }
    }
  });
}

