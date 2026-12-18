import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-galaxy-test-'));
process.env['POS_DATA_DIR'] = tempDir;

const { initSchema, db, syncAdminsFromEnv } = await import('../server/db.ts');
const { hashPassword, verifyPassword, SESSION_TTL_MS } = await import('../server/auth.ts');
const { authRouter } = await import('../server/routes/authRoutes.ts');
const { inventoryRouter } = await import('../server/routes/inventoryRoutes.ts');
const { posRouter } = await import('../server/routes/posRoutes.ts');
const { financeRouter } = await import('../server/routes/financeRoutes.ts');
const { adminRouter } = await import('../server/routes/adminRoutes.ts');
const { waiterRouter } = await import('../server/routes/waiterRoutes.ts');

initSchema();

const app = express();
app.use(express.json());
app.use('/api/auth', authRouter);
app.use('/api/inventory', inventoryRouter);
app.use('/api/pos', posRouter);
app.use('/api/finance', financeRouter);
app.use('/api/admin', adminRouter);
app.use('/api/waiters', waiterRouter);

const server = app.listen(0, '127.0.0.1');
await new Promise<void>((resolve) => server.once('listening', resolve));
const addr = server.address();
assert(addr && typeof addr === 'object');
const baseUrl = `http://127.0.0.1:${addr.port}`;

async function reqJson<T>(url: string, opts: RequestInit = {}): Promise<{ status: number; data: T }> {
  const res = await fetch(`${baseUrl}${url}`, opts);
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

try {
  // 1. First-time setup security: /api/auth/bootstrap must be disabled by default even on an empty DB
  delete process.env['ALLOW_FIRST_RUN_BOOTSTRAP'];
  delete process.env['BOOTSTRAP_TOKEN'];
  delete process.env['ADMIN1_PASSWORD'];
  delete process.env['ADMIN2_PASSWORD'];

  const lockedBoot = await reqJson('/api/auth/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      admin1: { fullName: 'Blocked', username: 'blocked1', password: 'PasswordA1!' },
      admin2: { fullName: 'Blocked', username: 'blocked2', password: 'PasswordA2!' },
    }),
  });
  assert.equal(lockedBoot.status, 403);

  // Wrong bootstrap token is rejected
  process.env['BOOTSTRAP_TOKEN'] = 'test-bootstrap-secret-token-value';
  const badTokenBoot = await reqJson('/api/auth/bootstrap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Bootstrap-Token': 'wrong-token' },
    body: JSON.stringify({
      admin1: { fullName: 'Blocked', username: 'blocked1', password: 'PasswordA1!' },
      admin2: { fullName: 'Blocked', username: 'blocked2', password: 'PasswordA2!' },
    }),
  });
  assert.equal(badTokenBoot.status, 403);

  // Bootstrap Admin 1, Admin 2, and Cashier with valid bootstrap token
  const bootStart = Date.now();
  const boot = await reqJson<{
    token: string;
    expiresAt: number;
    deviceToken: string;
    user: { id: number; roleCode: string };
  }>('/api/auth/bootstrap', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Bootstrap-Token': 'test-bootstrap-secret-token-value',
    },
    body: JSON.stringify({
      businessName: 'Galaxy Test Lounge',
      admin1: { fullName: 'Admin One', username: 'admin1', password: 'PasswordA1!' },
      admin2: { fullName: 'Admin Two', username: 'admin2', password: 'PasswordA2!' },
      cashier: { fullName: 'Cashier One', username: 'cashier1', password: 'PasswordC1!' },
      deviceName: 'Test Terminal',
      includeStarterCatalog: true,
    }),
  });
  assert.equal(boot.status, 201);
  assert.equal(boot.data.user.roleCode, 'ADMIN_1');
  // Session TTL must be 3 hours
  assert.equal(SESSION_TTL_MS, 1000 * 60 * 60 * 3);
  const ttlDelta = boot.data.expiresAt - bootStart;
  assert(ttlDelta > SESSION_TTL_MS - 10_000 && ttlDelta <= SESSION_TTL_MS + 10_000, `Unexpected TTL delta: ${ttlDelta}`);
  const admin1Token = boot.data.token;
  const approvedDeviceToken = boot.data.deviceToken;

  // Second bootstrap must fail with 409 even with valid token
  const bootAgain = await reqJson('/api/auth/bootstrap', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Bootstrap-Token': 'test-bootstrap-secret-token-value',
    },
    body: JSON.stringify({
      admin1: { username: 'x', password: 'Password1!' },
      admin2: { username: 'y', password: 'Password2!' },
      cashier: { username: 'z', password: 'Password3!' },
    }),
  });
  assert.equal(bootAgain.status, 409);

  // 2. Individual Logins & Invalid Credential Rejection
  const badLogin = await reqJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin2', password: 'WrongPassword' }),
  });
  assert.equal(badLogin.status, 401);

  const a2Login = await reqJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin2', password: 'PasswordA2!' }),
  });
  assert.equal(a2Login.status, 200);
  const admin2Token = a2Login.data.token;

  // Cashier without approved device token is blocked
  const cashierUnapproved = await reqJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'cashier1', password: 'PasswordC1!' }),
  });
  assert.equal(cashierUnapproved.status, 403);

  // Cashier with approved device token succeeds
  const cashierLogin = await reqJson<{ token: string }>('/api/auth/login', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Device-Token': approvedDeviceToken,
    },
    body: JSON.stringify({ username: 'cashier1', password: 'PasswordC1!' }),
  });
  assert.equal(cashierLogin.status, 200);
  const cashierToken = cashierLogin.data.token;

  // 3. Equal Admin Inventory Access, Owner Filtering & RBAC checks
  const allInvA1 = await reqJson<{ products: Array<{ id: number; name: string; owner_id: string; unit_quantity: number }> }>(
    '/api/inventory/products',
    { headers: { Authorization: `Bearer ${admin1Token}` } }
  );
  assert.equal(allInvA1.status, 200);
  assert(allInvA1.data.products.some((p) => p.owner_id === 'ADMIN_1'));
  assert(allInvA1.data.products.some((p) => p.owner_id === 'ADMIN_2'));

  const a1Products = await reqJson<{ products: Array<{ id: number; name: string; owner_id: string; unit_quantity: number }> }>(
    '/api/inventory/products?owner=ADMIN_1',
    { headers: { Authorization: `Bearer ${admin1Token}` } }
  );
  assert.equal(a1Products.status, 200);
  assert(a1Products.data.products.every((p) => p.owner_id === 'ADMIN_1'));

  const a2Products = await reqJson<{ products: Array<{ id: number; name: string; owner_id: string; unit_quantity: number }> }>(
    '/api/inventory/products?owner=ADMIN_2',
    { headers: { Authorization: `Bearer ${admin2Token}` } }
  );
  assert.equal(a2Products.status, 200);
  assert(a2Products.data.products.every((p) => p.owner_id === 'ADMIN_2'));

  const jameson = a1Products.data.products.find((p) => p.name.includes('Jameson'))!;
  const guinness = a1Products.data.products.find((p) => p.name.includes('Guinness'))!;
  const heineken = a2Products.data.products.find((p) => p.name.includes('Heineken'))!;
  assert(jameson && guinness && heineken);

  // Equal access: Admin 2 CAN edit Admin 1's product while preserving its ADMIN_1 ownership
  const crossEdit = await reqJson<{ product: { owner_id: string; low_stock_threshold: number } }>(
    `/api/inventory/products/${jameson.id}`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${admin2Token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ lowStockThreshold: 3 }),
    }
  );
  assert.equal(crossEdit.status, 200);
  assert.equal(crossEdit.data.product.owner_id, 'ADMIN_1');
  assert.equal(crossEdit.data.product.low_stock_threshold, 3);

  // Cashier cannot access admin inventory or expenses or purchase prices
  const cashierInvForbidden = await reqJson('/api/inventory/products', {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(cashierInvForbidden.status, 403);

  const catalog = await reqJson<{ products: Array<Record<string, unknown>> }>('/api/pos/catalog', {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(catalog.status, 200);
  assert(!('purchase_price' in catalog.data.products[0]!));

  // 4. Combined Multi-Admin Checkout + Liquor Shot Volume Tracking
  // 2 Guinness (A1 @ 300 = 600) + 3 Heineken (A2 @ 350 = 1050) + 2 Jameson 30ml Shots (A1 @ 250 = 500) = 2150
  const txId = 'test-tx-001';
  const checkout = await reqJson<{
    sale: { id: number; total_amount: number; admin1_total: number; admin2_total: number; change_given: number };
  }>('/api/pos/checkout', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: txId,
      items: [
        { productId: guinness.id, saleMode: 'UNIT', quantity: 2 },
        { productId: heineken.id, saleMode: 'UNIT', quantity: 3 },
        { productId: jameson.id, saleMode: 'SHOT', quantity: 2 },
      ],
      paymentMethod: 'CASH',
      cashAmount: 2500,
    }),
  });
  assert.equal(checkout.status, 201);
  assert.equal(checkout.data.sale.total_amount, 2150);
  assert.equal(checkout.data.sale.admin1_total, 1100);
  assert.equal(checkout.data.sale.admin2_total, 1050);
  assert.equal(checkout.data.sale.change_given, 350);

  // Duplicate submission with same clientTxId must NOT double-deduct stock
  const dupCheckout = await reqJson<{ duplicatePrevented: boolean }>('/api/pos/checkout', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: txId,
      items: [{ productId: guinness.id, saleMode: 'UNIT', quantity: 2 }],
      paymentMethod: 'CASH',
      cashAmount: 600,
    }),
  });
  assert.equal(dupCheckout.data.duplicatePrevented, true);

  // Verify opened Jameson bottle lost exactly 60ml (750 - 60 = 690ml)
  const bottles = await reqJson<{ bottles: Array<{ status: string; remaining_ml: number; shots_sold: number }> }>(
    `/api/inventory/products/${jameson.id}/bottles`,
    { headers: { Authorization: `Bearer ${admin1Token}` } }
  );
  const opened = bottles.data.bottles.find((b) => b.status === 'OPENED')!;
  assert.equal(opened.remaining_ml, 690);
  assert.equal(opened.shots_sold, 2);

  // 5. Financial P&L check & Expense isolation
  const exp = await reqJson('/api/finance/expenses', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${admin1Token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      category: 'Utilities & Power',
      description: 'Ice delivery',
      amount: 200,
      expenseDate: new Date().toISOString().slice(0, 10),
    }),
  });
  assert.equal(exp.status, 201);

  const dash = await reqJson<{
    admin1: { salesRevenue: number; expenses: number; netEarnings: number; grossProfit: number };
    admin2: { salesRevenue: number; expenses: number; netEarnings: number };
    combined: { salesRevenue: number };
  }>('/api/finance/dashboard?scope=COMBINED&range=all', {
    headers: { Authorization: `Bearer ${admin1Token}` },
  });
  assert.equal(dash.data.admin1.salesRevenue, 1100);
  assert.equal(dash.data.admin2.salesRevenue, 1050);
  assert.equal(dash.data.combined.salesRevenue, 2150);
  assert.equal(dash.data.admin1.expenses, 200);
  assert.equal(dash.data.admin1.netEarnings, Number((dash.data.admin1.grossProfit - 200).toFixed(2)));

  // 6. Voiding sale restores opened bottle ml & stock units
  const voidRes = await reqJson(`/api/pos/sales/${checkout.data.sale.id}/void`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${admin1Token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ actionType: 'VOIDED', reason: 'Test void verification' }),
  });
  assert.equal(voidRes.status, 200);

  const bottlesAfterVoid = await reqJson<{ bottles: Array<{ status: string; remaining_ml: number }> }>(
    `/api/inventory/products/${jameson.id}/bottles`,
    { headers: { Authorization: `Bearer ${admin1Token}` } }
  );
  const openedAfterVoid = bottlesAfterVoid.data.bottles.find((b) => b.status === 'OPENED')!;
  assert.equal(openedAfterVoid.remaining_ml, 750);

  // =========================================================================
  // 7. WAITER MANAGEMENT & DRINK ISSUANCE ACCOUNTABILITY MODULE TESTS (1-16)
  // =========================================================================

  // 7a. Register Waiters: Admin can register; Cashier gets 403; Waiter CANNOT log in
  const cashierWaiterCreate = await reqJson('/api/waiters', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fullName: 'Unauthorized Attempt', employeeNumber: 'EMP-999' }),
  });
  assert.equal(cashierWaiterCreate.status, 403);

  const regWaiter = await reqJson<{ waiter: { id: number; waiter_code: string; employment_status: string } }>(
    '/api/waiters',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${admin1Token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fullName: 'Peter Omondi', employeeNumber: 'EMP-W01', phone: '0700111222' }),
    }
  );
  assert.equal(regWaiter.status, 201);
  const waiterId = regWaiter.data.waiter.id;

  // Confirm waiter cannot log into POS-GALAXY
  const waiterLoginAttempt = await reqJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Token': approvedDeviceToken },
    body: JSON.stringify({ username: 'EMP-W01', password: '' }),
  });
  assert.equal(waiterLoginAttempt.status, 400);

  const waiterLoginAttempt2 = await reqJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Device-Token': approvedDeviceToken },
    body: JSON.stringify({ username: regWaiter.data.waiter.waiter_code, password: 'any' }),
  });
  assert.equal(waiterLoginAttempt2.status, 401);

  // Deactivate waiter -> blocked from issuance; reactivate -> allowed
  const deact = await reqJson(`/api/waiters/${waiterId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${admin1Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ employmentStatus: 'INACTIVE' }),
  });
  assert.equal(deact.status, 200);

  const blockedIss = await reqJson('/api/waiters/issuances', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ waiterId, items: [{ productId: guinness.id, saleMode: 'UNIT', quantity: 1 }] }),
  });
  assert.equal(blockedIss.status, 400);

  const react = await reqJson(`/api/waiters/${waiterId}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${admin1Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ employmentStatus: 'ACTIVE' }),
  });
  assert.equal(react.status, 200);

  // 7b. Issue mixed Admin 1 (Guinness 3x300 = 900) + Admin 2 (Heineken 2x350 = 700) = 1,600
  const guinnessStartQty = guinness.unit_quantity;
  const heinekenStartQty = heineken.unit_quantity;

  const issTx1 = 'waiter-iss-001';
  const iss1 = await reqJson<{
    issuance: {
      id: number;
      total_amount: number;
      admin1_total: number;
      admin2_total: number;
      items: Array<{ id: number; product_id: number; owner_id_snapshot: string }>;
    };
  }>('/api/waiters/issuances', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: issTx1,
      waiterId,
      items: [
        { productId: guinness.id, saleMode: 'UNIT', quantity: 3 },
        { productId: heineken.id, saleMode: 'UNIT', quantity: 2 },
      ],
      notes: 'Table 4 shift start',
    }),
  });
  assert.equal(iss1.status, 201);
  assert.equal(iss1.data.issuance.total_amount, 1600);
  assert.equal(iss1.data.issuance.admin1_total, 900);
  assert.equal(iss1.data.issuance.admin2_total, 700);

  // Duplicate issuance protection
  const dupIss = await reqJson<{ duplicatePrevented: boolean }>('/api/waiters/issuances', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: issTx1,
      waiterId,
      items: [{ productId: guinness.id, saleMode: 'UNIT', quantity: 3 }],
    }),
  });
  assert.equal(dupIss.data.duplicatePrevented, true);

  // Verify stock deducted immediately on issuance, while confirmed revenue is STILL 0 (first sale was voided)
  const a1InvAfterIss = await reqJson<{ products: Array<{ id: number; unit_quantity: number }> }>(
    '/api/inventory/products',
    { headers: { Authorization: `Bearer ${admin1Token}` } }
  );
  const guinnessAfterIss = a1InvAfterIss.data.products.find((p) => p.id === guinness.id)!;
  assert.equal(guinnessAfterIss.unit_quantity, guinnessStartQty - 3);

  const finBeforePay = await reqJson<{
    admin1: { salesRevenue: number; waiterIssuedValue: number; waiterCollectedRevenue: number; waiterOutstandingBalance: number };
    admin2: { salesRevenue: number; waiterIssuedValue: number; waiterCollectedRevenue: number; waiterOutstandingBalance: number };
    combined: { salesRevenue: number; waiterIssuedValue: number; waiterCollectedRevenue: number; waiterOutstandingBalance: number };
  }>('/api/finance/dashboard?scope=COMBINED&range=all', {
    headers: { Authorization: `Bearer ${admin1Token}` },
  });
  assert.equal(finBeforePay.data.combined.salesRevenue, 0);
  assert.equal(finBeforePay.data.combined.waiterIssuedValue, 1600);
  assert.equal(finBeforePay.data.combined.waiterOutstandingBalance, 1600);

  // 7c. Partial payment of 1,000 -> proportional multi-admin allocation (562.50 to Admin 1, 437.50 to Admin 2)
  const colTx1 = 'waiter-col-001';
  const col1 = await reqJson<{
    collection: { id: number; amount_received: number; admin1_allocated: number; admin2_allocated: number };
    summary: { outstandingBalance: number; admin1Outstanding: number; admin2Outstanding: number };
  }>(`/api/waiters/${waiterId}/collections`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: colTx1,
      paymentMethod: 'CASH',
      cashAmount: 1000,
    }),
  });
  assert.equal(col1.status, 201);
  assert.equal(col1.data.collection.amount_received, 1000);
  assert.equal(col1.data.collection.admin1_allocated, 562.5);
  assert.equal(col1.data.collection.admin2_allocated, 437.5);
  assert.equal(col1.data.summary.outstandingBalance, 600);
  assert.equal(col1.data.summary.admin1Outstanding, 337.5);
  assert.equal(col1.data.summary.admin2Outstanding, 262.5);

  // Prevent duplicate collection submission
  const dupCol = await reqJson<{ duplicatePrevented: boolean }>(`/api/waiters/${waiterId}/collections`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: colTx1,
      paymentMethod: 'CASH',
      cashAmount: 1000,
    }),
  });
  assert.equal(dupCol.data.duplicatePrevented, true);

  // Verify no double counting: Confirmed Revenue = 1,000 (NEVER 1,600 + 1,000 = 2,600)
  const finAfterPay = await reqJson<{
    admin1: { salesRevenue: number; waiterCollectedRevenue: number };
    admin2: { salesRevenue: number; waiterCollectedRevenue: number };
    combined: { salesRevenue: number; waiterCollectedRevenue: number; waiterOutstandingBalance: number };
  }>('/api/finance/dashboard?scope=COMBINED&range=all', {
    headers: { Authorization: `Bearer ${admin1Token}` },
  });
  assert.equal(finAfterPay.data.admin1.salesRevenue, 562.5);
  assert.equal(finAfterPay.data.admin2.salesRevenue, 437.5);
  assert.equal(finAfterPay.data.combined.salesRevenue, 1000);
  assert.equal(finAfterPay.data.combined.waiterCollectedRevenue, 1000);
  assert.equal(finAfterPay.data.combined.waiterOutstandingBalance, 600);

  // Cash-Up preview includes waiter Cash collected cleanly
  const cashupPrev = await reqJson<{
    cashSales: number;
    waiterCashCollected: number;
    posCashSales: number;
  }>('/api/finance/cashup-preview', {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(cashupPrev.status, 200);
  assert.equal(cashupPrev.data.waiterCashCollected, 1000);
  assert.equal(cashupPrev.data.cashSales, 1000);

  // 7d. Multiple open issuances allowed simultaneously
  const iss2 = await reqJson<{
    issuance: { id: number; total_amount: number; items: Array<{ id: number; product_id: number }> };
  }>('/api/waiters/issuances', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: 'waiter-iss-002',
      waiterId,
      items: [
        { productId: guinness.id, saleMode: 'UNIT', quantity: 2 }, // 600
        { productId: heineken.id, saleMode: 'UNIT', quantity: 1 }, // 350
      ],
    }),
  });
  assert.equal(iss2.status, 201);
  assert.equal(iss2.data.issuance.total_amount, 950);

  const accMulti = await reqJson<{ summary: { issuedTotal: number; collectedTotal: number; outstandingBalance: number; openIssuancesCount: number } }>(
    `/api/waiters/${waiterId}/account`,
    { headers: { Authorization: `Bearer ${cashierToken}` } }
  );
  assert.equal(accMulti.data.summary.openIssuancesCount, 2);
  assert.equal(accMulti.data.summary.issuedTotal, 2550);
  assert.equal(accMulti.data.summary.outstandingBalance, 1550);

  // 7e. Returned Drinks:
  // Cashier logs UNOPENED return (1x Guinness from iss2 = 300) -> PENDING until Admin verifies
  const guinnessItemIss2 = iss2.data.issuance.items.find((i) => i.product_id === guinness.id)!;
  const heinekenItemIss2 = iss2.data.issuance.items.find((i) => i.product_id === heineken.id)!;

  const retUnopened = await reqJson<{
    returnRecord: { id: number; verification_status: string; stock_restored: number };
  }>(`/api/waiters/${waiterId}/returns`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      issuanceId: iss2.data.issuance.id,
      issuanceItemId: guinnessItemIss2.id,
      quantityReturned: 1,
      condition: 'UNOPENED',
      notes: 'Customer changed order',
    }),
  });
  assert.equal(retUnopened.status, 201);
  assert.equal(retUnopened.data.returnRecord.verification_status, 'PENDING');
  assert.equal(retUnopened.data.returnRecord.stock_restored, 0);

  // Admin verifies UNOPENED return -> stock restored to Admin 1 & balance reduced by 300
  const verUnopened = await reqJson<{ returnRecord: { verification_status: string; stock_restored: number; credit_amount: number } }>(
    `/api/waiters/returns/${retUnopened.data.returnRecord.id}/verify`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ approve: true }),
    }
  );
  assert.equal(verUnopened.status, 200);
  assert.equal(verUnopened.data.returnRecord.stock_restored, 1);
  assert.equal(verUnopened.data.returnRecord.credit_amount, 300);

  const a1InvAfterRet = await reqJson<{ products: Array<{ id: number; unit_quantity: number }> }>(
    '/api/inventory/products',
    { headers: { Authorization: `Bearer ${admin1Token}` } }
  );
  const guinnessAfterRet = a1InvAfterRet.data.products.find((p) => p.id === guinness.id)!;
  // Started at guinnessStartQty, issued 3 + 2 (-5), returned 1 unopened -> guinnessStartQty - 4
  assert.equal(guinnessAfterRet.unit_quantity, guinnessStartQty - 4);

  // Cashier logs OPENED Heineken return -> Admin acknowledges -> NEVER restores saleable stock
  const retOpened = await reqJson<{ returnRecord: { id: number } }>(`/api/waiters/${waiterId}/returns`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      issuanceId: iss2.data.issuance.id,
      issuanceItemId: heinekenItemIss2.id,
      quantityReturned: 1,
      condition: 'OPENED',
    }),
  });
  const verOpened = await reqJson<{ returnRecord: { stock_restored: number } }>(
    `/api/waiters/returns/${retOpened.data.returnRecord.id}/verify`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin2Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ approve: true, grantCreditForNonUnopened: false }),
    }
  );
  assert.equal(verOpened.data.returnRecord.stock_restored, 0);
  const a2InvAfterOpened = await reqJson<{ products: Array<{ id: number; unit_quantity: number }> }>(
    '/api/inventory/products',
    { headers: { Authorization: `Bearer ${admin2Token}` } }
  );
  assert.equal(a2InvAfterOpened.data.products.find((p) => p.id === heineken.id)!.unit_quantity, heinekenStartQty - 3);

  // 7f. Damaged / Spilled / Lost Incident: does NOT auto-forgive balance until Admin approves with reason
  const incLog = await reqJson<{ incident: { id: number; approval_status: string; approved_adjustment_amount: number } }>(
    `/api/waiters/${waiterId}/incidents`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cashierToken}`,
        'X-Device-Token': approvedDeviceToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        issuanceId: iss2.data.issuance.id,
        issuanceItemId: guinnessItemIss2.id,
        productId: guinness.id,
        quantity: 1,
        incidentType: 'SPILLED',
        description: 'Tray slipped near terrace steps',
        requestedAdjustmentAmount: 300,
      }),
    }
  );
  assert.equal(incLog.status, 201);
  assert.equal(incLog.data.incident.approval_status, 'PENDING');
  assert.equal(incLog.data.incident.approved_adjustment_amount, 0);

  // Balance unchanged before admin approval (1550 - 300 return = 1250)
  const accBeforeInc = await reqJson<{ summary: { outstandingBalance: number; adjustmentsTotal: number } }>(
    `/api/waiters/${waiterId}/account`,
    { headers: { Authorization: `Bearer ${cashierToken}` } }
  );
  assert.equal(accBeforeInc.data.summary.outstandingBalance, 1250);
  assert.equal(accBeforeInc.data.summary.adjustmentsTotal, 0);

  // Admin approves 300 adjustment with reason -> balance becomes 950
  const incReview = await reqJson<{ incident: { approval_status: string; approved_adjustment_amount: number } }>(
    `/api/waiters/incidents/${incLog.data.incident.id}/review`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ approve: true, approvedAmount: 300, reason: 'Verified terrace spillage' }),
    }
  );
  assert.equal(incReview.status, 200);
  assert.equal(incReview.data.incident.approval_status, 'APPROVED');
  assert.equal(incReview.data.incident.approved_adjustment_amount, 300);

  const accAfterInc = await reqJson<{
    summary: { issuedTotal: number; collectedTotal: number; returnsTotal: number; adjustmentsTotal: number; outstandingBalance: number };
  }>(`/api/waiters/${waiterId}/account`, { headers: { Authorization: `Bearer ${cashierToken}` } });
  // Formula: Issued (2550) - Collected (1000) - Returns (300) - Adjustments (300) = 950
  assert.equal(accAfterInc.data.summary.issuedTotal, 2550);
  assert.equal(accAfterInc.data.summary.collectedTotal, 1000);
  assert.equal(accAfterInc.data.summary.returnsTotal, 300);
  assert.equal(accAfterInc.data.summary.adjustmentsTotal, 300);
  assert.equal(accAfterInc.data.summary.outstandingBalance, 950);

  // 7g. Auditability: Reversing a collection restores outstanding balance instead of deleting record
  const revCol = await reqJson<{ collection: { status: string } }>(
    `/api/waiters/collections/${col1.data.collection.id}/reverse`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Wrong cashier amount entry' }),
    }
  );
  assert.equal(revCol.status, 200);
  assert.equal(revCol.data.collection.status, 'REVERSED');

  const accAfterRev = await reqJson<{ summary: { collectedTotal: number; outstandingBalance: number } }>(
    `/api/waiters/${waiterId}/account`,
    { headers: { Authorization: `Bearer ${admin1Token}` } }
  );
  assert.equal(accAfterRev.data.summary.collectedTotal, 0);
  assert.equal(accAfterRev.data.summary.outstandingBalance, 1950);

  // 7h. Dashboard & Reports reconciliation check
  const waiterDash = await reqJson<{
    totals: { issuedPeriod: number; outstandingBalance: number };
    activeOutstandingAccountsCount: number;
  }>('/api/waiters/dashboard', {
    headers: { Authorization: `Bearer ${admin1Token}` },
  });
  assert.equal(waiterDash.status, 200);
  assert.equal(waiterDash.data.totals.issuedPeriod, 2550);
  assert.equal(waiterDash.data.totals.outstandingBalance, 1950);
  assert.equal(waiterDash.data.activeOutstandingAccountsCount, 1);

  // =========================================================================
  // 8. DRINK IMAGES & SPLIT (BOTH CASH + M-PESA) PAYMENT VERIFICATION
  // =========================================================================
  const tinyPngBase64 =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  // Cashier cannot upload product images
  const cashierUploadForbidden = await reqJson('/api/inventory/upload-image', {
    method: 'POST',
    headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataUrl: tinyPngBase64 }),
  });
  assert.equal(cashierUploadForbidden.status, 403);

  // Admin uploads drink photo and creates a new product with it
  const imgUpload = await reqJson<{ imageUrl: string }>('/api/inventory/upload-image', {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin1Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataUrl: tinyPngBase64 }),
  });
  assert.equal(imgUpload.status, 201);
  assert(imgUpload.data.imageUrl.startsWith('/api/uploads/products/'));

  const newDrinkWithImg = await reqJson<{ product: { id: number; image_url: string } }>('/api/inventory/products', {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin1Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Tusker Malt Photo Test',
      unitType: 'CAN_UNIT',
      purchasePrice: 200,
      sellingPrice: 350,
      initialQuantity: 5,
      imageUrl: imgUpload.data.imageUrl,
    }),
  });
  assert.equal(newDrinkWithImg.status, 201);
  assert.equal(newDrinkWithImg.data.product.image_url, imgUpload.data.imageUrl);

  // Verify cashier catalog exposes image_url
  const catWithImg = await reqJson<{ products: Array<{ id: number; image_url: string | null }> }>('/api/pos/catalog', {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  const foundDrink = catWithImg.data.products.find((p) => p.id === newDrinkWithImg.data.product.id)!;
  assert.equal(foundDrink.image_url, imgUpload.data.imageUrl);

  // Verify Both (Cash + M-Pesa) split sale checkout
  const splitSale = await reqJson<{ sale: { total_amount: number; payment_method: string } }>('/api/pos/checkout', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: 'split-both-001',
      items: [{ productId: newDrinkWithImg.data.product.id, saleMode: 'UNIT', quantity: 2 }],
      paymentMethod: 'SPLIT',
      cashAmount: 300,
      mpesaAmount: 400,
      mpesaReference: 'MP123456',
    }),
  });
  assert.equal(splitSale.status, 201);
  assert.equal(splitSale.data.sale.total_amount, 700);
  assert.equal(splitSale.data.sale.payment_method, 'SPLIT');

  // =========================================================================
  // 9. PRESERVED & UPGRADED PRODUCT MANAGEMENT (DRUMS, VARIANTS, CSV, DELETE)
  // =========================================================================

  // 9a. Create DRUM product with editable SKU, buyingPricePerMl, initialDrumMl, and multiple pour variants
  const drumCreate = await reqJson<{
    product: {
      id: number;
      sku: string;
      owner_id: string;
      unit_type: string;
      bottle_size_ml: number;
      buying_price_per_ml: number;
      purchase_price: number;
      remaining_volume_ml: number;
      sealed_quantity: number;
      pour_variants: Array<{ id: number; label: string; volume_ml: number; selling_price: number }>;
    };
  }>('/api/inventory/products', {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin2Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Craft Lager Draught Keg 20L',
      sku: 'A2-DRUM-20L',
      unitType: 'DRUM',
      bottleSizeMl: 20000,
      buyingPricePerMl: 0.5,
      sellingPrice: 0,
      lowStockThreshold: 1,
      initialQuantity: 1,
      initialDrumMl: 4000,
      allowShotSales: true,
      pourVariants: [
        { label: 'Half Pint', volumeMl: 250, sellingPrice: 200 },
        { label: 'Full Pint', volumeMl: 500, sellingPrice: 380 },
      ],
      supplierName: 'Brewery Direct',
    }),
  });
  assert.equal(drumCreate.status, 201);
  assert.equal(drumCreate.data.product.sku, 'A2-DRUM-20L');
  assert.equal(drumCreate.data.product.owner_id, 'ADMIN_2');
  assert.equal(drumCreate.data.product.buying_price_per_ml, 0.5);
  assert.equal(drumCreate.data.product.purchase_price, 10000);
  assert.equal(drumCreate.data.product.sealed_quantity, 1);
  assert.equal(drumCreate.data.product.remaining_volume_ml, 4000);
  assert.equal(drumCreate.data.product.pour_variants.length, 2);

  const pintVariant = drumCreate.data.product.pour_variants.find((v) => v.label === 'Full Pint')!;
  assert(pintVariant);

  // 9b. Duplicate SKU within SAME admin rejected with 409, while DIFFERENT admin can use same SKU independently
  const dupSkuSameAdmin = await reqJson('/api/inventory/products', {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin2Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Duplicate SKU Attempt',
      sku: 'A2-DRUM-20L',
      unitType: 'CAN_UNIT',
      purchasePrice: 100,
      sellingPrice: 200,
    }),
  });
  assert.equal(dupSkuSameAdmin.status, 409);

  // 9c. POS Sale using a specific pour variant (2 x Full Pint 500ml = 1000ml deducted, 760 revenue, 500 COGS)
  const pintSale = await reqJson<{ sale: { total_amount: number; admin2_total: number } }>('/api/pos/checkout', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: 'drum-pint-sale-001',
      items: [
        {
          productId: drumCreate.data.product.id,
          saleMode: 'SHOT',
          pourVariantId: pintVariant.id,
          quantity: 2,
        },
      ],
      paymentMethod: 'CASH',
      cashAmount: 1000,
    }),
  });
  assert.equal(pintSale.status, 201);
  assert.equal(pintSale.data.sale.total_amount, 760);
  assert.equal(pintSale.data.sale.admin2_total, 760);

  // Verify remaining_volume_ml reduced from 4000 -> 3000ml
  const a2InvAfterPint = await reqJson<{
    products: Array<{ id: number; remaining_volume_ml: number; sealed_quantity: number }>;
  }>('/api/inventory/products', { headers: { Authorization: `Bearer ${admin2Token}` } });
  const drumAfterPint = a2InvAfterPint.data.products.find((p) => p.id === drumCreate.data.product.id)!;
  assert.equal(drumAfterPint.remaining_volume_ml, 3000);

  // 9d. Edit Product metadata MUST NOT overwrite stock quantities
  const editDrum = await reqJson<{
    product: { name: string; remaining_volume_ml: number; sealed_quantity: number };
  }>(`/api/inventory/products/${drumCreate.data.product.id}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${admin2Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'Craft Lager Draught Keg 20L Updated',
      initialDrumMl: 99999,
      initialQuantity: 99,
      sellingPrice: 15000,
    }),
  });
  assert.equal(editDrum.status, 200);
  assert.equal(editDrum.data.product.name, 'Craft Lager Draught Keg 20L Updated');
  assert.equal(editDrum.data.product.remaining_volume_ml, 3000);
  assert.equal(editDrum.data.product.sealed_quantity, 1);

  // 9e. Auditable Stock Loading for Drum volume (ml) + Movements trace
  const loadDrumMl = await reqJson<{ product: { remaining_volume_ml: number } }>(
    `/api/inventory/products/${drumCreate.data.product.id}/load-stock`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin2Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        volumeMlAdded: 2000,
        buyingPricePerMl: 0.55,
        supplierName: 'Brewery Refill Truck',
        referenceNote: 'INV-DRUM-882',
      }),
    }
  );
  assert.equal(loadDrumMl.status, 200);
  assert.equal(loadDrumMl.data.product.remaining_volume_ml, 5000);

  const drumMovements = await reqJson<{
    movements: Array<{ movement_type: string; volume_delta_ml: number; supplier_name: string | null }>;
  }>(`/api/inventory/movements?productId=${drumCreate.data.product.id}`, {
    headers: { Authorization: `Bearer ${admin2Token}` },
  });
  assert.equal(drumMovements.status, 200);
  assert(drumMovements.data.movements.some((m) => m.movement_type === 'PURCHASE' && m.volume_delta_ml === 2000));

  // 9f. Owner-Scoped CSV Import & SKU Matching (never overwrites existing stock, never touches other admin)
  const csvImportRes = await reqJson<{ createdCount: number; updatedCount: number; errors: unknown[] }>(
    '/api/inventory/import-csv',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin2Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        csvText: [
          'sku,name,category,unit_type,bottle_size_ml,buying_price,buying_price_per_ml,selling_price,initial_qty,initial_ml,low_stock_threshold,pour_variants',
          'A2-DRUM-20L,Craft Lager Draught Keg 20L CSV Rename,Beers & Ciders,DRUM,20000,11000,0.55,15500,999,999,2,"Half Pint:250:220|Full Pint:500:400"',
          'A2-NEW-CSV,Glenmorangie Original 750ml,Whisky & Bourbon,BOTTLE,750,4100,0,6000,4,0,2,"Single:30:350|Double:60:650"',
        ].join('\n'),
      }),
    }
  );
  assert.equal(csvImportRes.status, 200);
  assert.equal(csvImportRes.data.createdCount, 1);
  assert.equal(csvImportRes.data.updatedCount, 1);
  assert.equal(csvImportRes.data.errors.length, 0);

  const a2InvAfterCsv = await reqJson<{
    products: Array<{ id: number; sku: string; name: string; remaining_volume_ml: number; unit_quantity: number; sealed_quantity: number }>;
  }>('/api/inventory/products', { headers: { Authorization: `Bearer ${admin2Token}` } });
  const matchedDrum = a2InvAfterCsv.data.products.find((p) => p.sku === 'A2-DRUM-20L')!;
  const createdCsvBottle = a2InvAfterCsv.data.products.find((p) => p.sku === 'A2-NEW-CSV')!;
  assert.equal(matchedDrum.name, 'Craft Lager Draught Keg 20L CSV Rename');
  assert.equal(matchedDrum.remaining_volume_ml, 5000); // CSV update NEVER overwrote existing stock!
  assert.equal(createdCsvBottle.sealed_quantity, 4);

  // 9g. Safe Delete: product WITH sale history blocked (409); unused product deleted cleanly (200)
  const blockedDelete = await reqJson(`/api/inventory/products/${drumCreate.data.product.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${admin2Token}` },
  });
  assert.equal(blockedDelete.status, 409);

  const safeDelete = await reqJson<{ deleted: boolean }>(`/api/inventory/products/${createdCsvBottle.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${admin2Token}` },
  });
  assert.equal(safeDelete.status, 200);
  assert.equal(safeDelete.data.deleted, true);

  // =========================================================================
  // 10. EQUAL ADMIN ACCESS, PRODUCT OWNER DISTINCTION & DASHBOARD PROFIT SPLIT
  // =========================================================================

  // 10a. Admin 1 can create a product explicitly assigned to Admin 2 (and vice versa)
  const a1CreatesForA2 = await reqJson<{ product: { id: number; owner_id: string } }>('/api/inventory/products', {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin1Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ownerId: 'ADMIN_2',
      name: 'Absolut Vodka 750ml (Admin 2)',
      unitType: 'CAN_UNIT',
      purchasePrice: 1800,
      sellingPrice: 2800,
      initialQuantity: 4,
    }),
  });
  assert.equal(a1CreatesForA2.status, 201);
  assert.equal(a1CreatesForA2.data.product.owner_id, 'ADMIN_2');

  const a2CreatesForA1 = await reqJson<{ product: { id: number; owner_id: string } }>('/api/inventory/products', {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin2Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ownerId: 'ADMIN_1',
      name: 'Tanqueray Gin 750ml (Admin 1)',
      unitType: 'CAN_UNIT',
      purchasePrice: 2000,
      sellingPrice: 3200,
      initialQuantity: 3,
    }),
  });
  assert.equal(a2CreatesForA1.status, 201);
  assert.equal(a2CreatesForA1.data.product.owner_id, 'ADMIN_1');

  // 10b. Admin 2 can create an expense for Admin 1 and reverse an expense created by Admin 1
  const crossExpCreate = await reqJson<{ expense: { id: number; owner_id: string } }>('/api/finance/expenses', {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin2Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ownerId: 'ADMIN_1',
      category: 'Supplies & Packaging',
      description: 'Bar glassware',
      amount: 150,
      expenseDate: new Date().toISOString().slice(0, 10),
    }),
  });
  assert.equal(crossExpCreate.status, 201);
  assert.equal(crossExpCreate.data.expense.owner_id, 'ADMIN_1');

  const crossExpReverse = await reqJson<{ expense: { status: string } }>(
    `/api/finance/expenses/${crossExpCreate.data.expense.id}/reverse`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin1Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'Entered twice by mistake' }),
    }
  );
  assert.equal(crossExpReverse.status, 200);
  assert.equal(crossExpReverse.data.expense.status, 'REVERSED');

  // 10c. Admin 2 has equal access to Combined & Admin 1 dashboard profits, retail value, and period splits
  const a2DashCombined = await reqJson<{
    periods: {
      today: {
        salesRevenue: number;
        grossProfit: number;
        netEarnings: number;
        admin1GrossProfit?: number;
        admin2GrossProfit?: number;
        admin1NetEarnings?: number;
        admin2NetEarnings?: number;
      };
    };
    admin1: { salesRevenue: number; grossProfit: number; netEarnings: number; retailValue: number; unitsSold: number };
    admin2: { salesRevenue: number; grossProfit: number; netEarnings: number; retailValue: number; unitsSold: number };
    combined: { salesRevenue: number; grossProfit: number; netEarnings: number; retailValue: number; unitsSold: number };
  }>('/api/finance/dashboard?scope=COMBINED&range=all', {
    headers: { Authorization: `Bearer ${admin2Token}` },
  });
  assert.equal(a2DashCombined.status, 200);
  assert.equal(
    a2DashCombined.data.combined.grossProfit,
    Number((a2DashCombined.data.admin1.grossProfit + a2DashCombined.data.admin2.grossProfit).toFixed(2))
  );
  assert(a2DashCombined.data.admin1.retailValue > 0);
  assert(a2DashCombined.data.admin2.retailValue > 0);
  assert.equal(typeof a2DashCombined.data.periods.today.admin1GrossProfit, 'number');
  assert.equal(typeof a2DashCombined.data.periods.today.admin2GrossProfit, 'number');
  assert.equal(typeof a2DashCombined.data.periods.today.admin1NetEarnings, 'number');
  assert.equal(typeof a2DashCombined.data.periods.today.admin2NetEarnings, 'number');

  // =========================================================================
  // 11. ONE-AT-A-TIME WAITER ORDER/DRINK PAYMENTS & RETURN DRINKS FIXES
  // =========================================================================

  // 11a. Register a dedicated waiter for isolated per-drink payment & return verification
  const w2Res = await reqJson<{ waiter: { id: number } }>('/api/waiters', {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin1Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Brian Kiprop',
      employeeNumber: 'EMP-W02',
      phone: '0712000002',
    }),
  });
  assert.equal(w2Res.status, 201);
  const waiter2Id = w2Res.data.waiter.id;

  // Create two separate orders for Waiter 2:
  // Order A: 2x Guinness (Admin 1 @ 300 = 600) + 1x Heineken (Admin 2 @ 350 = 350) = 950
  // Order B: 2x Half Pint Drum Shot (Admin 2 @ 200 = 400)
  const w2OrdA = await reqJson<{
    issuance: {
      id: number;
      total_amount: number;
      status: string;
      items: Array<{ id: number; product_id: number; unit_selling_price: number; line_total: number }>;
    };
  }>('/api/waiters/issuances', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: 'w2-ord-a',
      waiterId: waiter2Id,
      items: [
        { productId: guinness.id, saleMode: 'UNIT', quantity: 2 },
        { productId: heineken.id, saleMode: 'UNIT', quantity: 1 },
      ],
    }),
  });
  assert.equal(w2OrdA.status, 201);

  const currentDrum = (
    await reqJson<{
      products: Array<{
        id: number;
        pour_variants: Array<{ id: number; volume_ml: number; selling_price: number }>;
      }>;
    }>('/api/inventory/products', { headers: { Authorization: `Bearer ${admin2Token}` } })
  ).data.products.find((p) => p.id === drumCreate.data.product.id)!;
  const halfPintVariant = currentDrum.pour_variants.find((v) => v.volume_ml === 250)!;
  const ordBExpectedTotal = halfPintVariant.selling_price * 2;

  const w2OrdB = await reqJson<{
    issuance: {
      id: number;
      total_amount: number;
      items: Array<{ id: number; product_id: number; sale_mode: string; unit_selling_price: number }>;
    };
  }>('/api/waiters/issuances', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: 'w2-ord-b',
      waiterId: waiter2Id,
      items: [
        {
          productId: drumCreate.data.product.id,
          saleMode: 'SHOT',
          pourVariantId: halfPintVariant.id,
          quantity: 2,
        },
      ],
    }),
  });
  assert.equal(w2OrdB.status, 201);

  const w2GuinnessItem = w2OrdA.data.issuance.items.find((i) => i.product_id === guinness.id)!;
  const w2HeinekenItem = w2OrdA.data.issuance.items.find((i) => i.product_id === heineken.id)!;
  const w2ShotItem = w2OrdB.data.issuance.items[0];

  // 11b. Pay strictly ONE drink (1x Guinness = 300) using selectedIssuanceItemIds
  const payOneDrink = await reqJson<{
    collection: { amount_received: number; admin1_allocated: number; admin2_allocated: number };
    summary: { outstandingBalance: number };
  }>(`/api/waiters/${waiter2Id}/collections`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: 'w2-pay-single-drink-1',
      paymentMethod: 'CASH',
      cashAmount: 300,
      selectedIssuanceIds: [w2OrdA.data.issuance.id],
      selectedIssuanceItemIds: [w2GuinnessItem.id],
    }),
  });
  assert.equal(payOneDrink.status, 201);
  assert.equal(payOneDrink.data.collection.amount_received, 300);
  assert.equal(payOneDrink.data.collection.admin1_allocated, 300);
  assert.equal(payOneDrink.data.collection.admin2_allocated, 0);
  assert.equal(payOneDrink.data.summary.outstandingBalance, 650 + ordBExpectedTotal);

  // Verify ONLY w2GuinnessItem got paid_amount = 300; Heineken and Order B remain untouched (paid_amount = 0)
  const w2Acc1 = await reqJson<{
    issuances: Array<{
      id: number;
      status: string;
      paid_amount: number;
      items: Array<{ id: number; paid_amount: number; pending_return_quantity?: number }>;
    }>;
  }>(`/api/waiters/${waiter2Id}/account`, {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  const accOrdA1 = w2Acc1.data.issuances.find((i) => i.id === w2OrdA.data.issuance.id)!;
  const accOrdB1 = w2Acc1.data.issuances.find((i) => i.id === w2OrdB.data.issuance.id)!;
  assert.equal(accOrdA1.status, 'PARTIAL');
  assert.equal(accOrdA1.paid_amount, 300);
  assert.equal(accOrdA1.items.find((i) => i.id === w2GuinnessItem.id)!.paid_amount, 300);
  assert.equal(accOrdA1.items.find((i) => i.id === w2HeinekenItem.id)!.paid_amount, 0);
  assert.equal(accOrdB1.paid_amount, 0);

  // Settle ONLY Order B (via M-Pesa) using selectedIssuanceIds -> Order B becomes SETTLED while Order A remains PARTIAL
  const payOrderB = await reqJson<{
    collection: { admin1_allocated: number; admin2_allocated: number };
  }>(`/api/waiters/${waiter2Id}/collections`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: 'w2-pay-order-b',
      paymentMethod: 'MPESA',
      mpesaAmount: ordBExpectedTotal,
      mpesaReceiptRef: 'QWE987XYZ',
      selectedIssuanceIds: [w2OrdB.data.issuance.id],
    }),
  });
  assert.equal(payOrderB.status, 201);
  assert.equal(payOrderB.data.collection.admin1_allocated, 0);
  assert.equal(payOrderB.data.collection.admin2_allocated, ordBExpectedTotal);

  // Attempting to pay Order B again must be rejected cleanly (400)
  const repayOrderB = await reqJson(`/api/waiters/${waiter2Id}/collections`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientTxId: 'w2-repay-order-b',
      paymentMethod: 'CASH',
      cashAmount: 100,
      selectedIssuanceIds: [w2OrdB.data.issuance.id],
    }),
  });
  assert.equal(repayOrderB.status, 400);

  // 11c. Return Drinks fixes:
  // - UNOPENED return on a SHOT item must be rejected (400)
  const invalidShotReturn = await reqJson(`/api/waiters/${waiter2Id}/returns`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      issuanceId: w2OrdB.data.issuance.id,
      issuanceItemId: w2ShotItem.id,
      quantityReturned: 1,
      condition: 'UNOPENED',
    }),
  });
  assert.equal(invalidShotReturn.status, 400);

  // - Pending UNOPENED return (1x Heineken) tracks pending_return_quantity and blocks duplicate exceeding remaining qty
  const heinekenBeforeReturn = (
    await reqJson<{ products: Array<{ id: number; unit_quantity: number }> }>('/api/inventory/products', {
      headers: { Authorization: `Bearer ${admin2Token}` },
    })
  ).data.products.find((p) => p.id === heineken.id)!.unit_quantity;

  const w2PendingRet = await reqJson<{
    returnRecord: { id: number; verification_status: string };
  }>(`/api/waiters/${waiter2Id}/returns`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      issuanceId: w2OrdA.data.issuance.id,
      issuanceItemId: w2HeinekenItem.id,
      quantityReturned: 1,
      condition: 'UNOPENED',
      notes: 'Table cancelled',
    }),
  });
  assert.equal(w2PendingRet.status, 201);

  const w2AccPending = await reqJson<{
    issuances: Array<{ id: number; items: Array<{ id: number; pending_return_quantity?: number }> }>;
  }>(`/api/waiters/${waiter2Id}/account`, {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(
    w2AccPending.data.issuances
      .find((i) => i.id === w2OrdA.data.issuance.id)!
      .items.find((i) => i.id === w2HeinekenItem.id)!.pending_return_quantity,
    1
  );

  const dupReturnAttempt = await reqJson(`/api/waiters/${waiter2Id}/returns`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cashierToken}`,
      'X-Device-Token': approvedDeviceToken,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      issuanceId: w2OrdA.data.issuance.id,
      issuanceItemId: w2HeinekenItem.id,
      quantityReturned: 1,
      condition: 'UNOPENED',
    }),
  });
  assert.equal(dupReturnAttempt.status, 400);

  // Admin approves return -> stock +1, waiter balance reduced by 350 (650 -> 300)
  const w2ApproveRet = await reqJson<{ returnRecord: { stock_restored: number; credit_amount: number } }>(
    `/api/waiters/returns/${w2PendingRet.data.returnRecord.id}/verify`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin2Token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ approve: true }),
    }
  );
  assert.equal(w2ApproveRet.status, 200);
  assert.equal(w2ApproveRet.data.returnRecord.stock_restored, 1);
  assert.equal(w2ApproveRet.data.returnRecord.credit_amount, 350);

  const heinekenAfterApprove = (
    await reqJson<{ products: Array<{ id: number; unit_quantity: number }> }>('/api/inventory/products', {
      headers: { Authorization: `Bearer ${admin2Token}` },
    })
  ).data.products.find((p) => p.id === heineken.id)!.unit_quantity;
  assert.equal(heinekenAfterApprove, heinekenBeforeReturn + 1);

  // Admin reverses that return -> status REVERSED, stock deducted back, waiter balance returns to 650
  const w2ReverseRet = await reqJson<{
    returnRecord: { status: string };
  }>(`/api/waiters/returns/${w2PendingRet.data.returnRecord.id}/reverse`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin2Token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ reason: 'Bottle was actually broken in crate' }),
  });
  assert.equal(w2ReverseRet.status, 200);
  assert.equal(w2ReverseRet.data.returnRecord.status, 'REVERSED');

  const w2AccAfterReverse = await reqJson<{
    summary: { outstandingBalance: number; returnsTotal: number };
  }>(`/api/waiters/${waiter2Id}/account`, {
    headers: { Authorization: `Bearer ${cashierToken}` },
  });
  assert.equal(w2AccAfterReverse.data.summary.returnsTotal, 0);
  assert.equal(w2AccAfterReverse.data.summary.outstandingBalance, 650);

  const heinekenAfterReverse = (
    await reqJson<{ products: Array<{ id: number; unit_quantity: number }> }>('/api/inventory/products', {
      headers: { Authorization: `Bearer ${admin2Token}` },
    })
  ).data.products.find((p) => p.id === heineken.id)!.unit_quantity;
  assert.equal(heinekenAfterReverse, heinekenBeforeReturn);

  // 12. Security Hardening: Env-based Admin Credential Sync & Session Revocation
  process.env['ADMIN1_EMAIL'] = 'admin1-rotated@example.com';
  process.env['ADMIN1_PASSWORD'] = 'RotatedPasswordA1!';
  process.env['ADMIN2_EMAIL'] = 'admin2@example.com';
  process.env['ADMIN2_PASSWORD'] = 'PasswordA2!';
  syncAdminsFromEnv(hashPassword, verifyPassword);

  // Bootstrap must also stay blocked (403) when env admin passwords are set
  const bootBlockedByEnv = await reqJson('/api/auth/bootstrap', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Bootstrap-Token': 'test-bootstrap-secret-token-value',
    },
    body: JSON.stringify({
      admin1: { username: 'x', password: 'Password1!' },
      admin2: { username: 'y', password: 'Password2!' },
    }),
  });
  assert.equal(bootBlockedByEnv.status, 403);

  // Old Admin 1 token must be revoked because password_version incremented
  const revokedRes = await reqJson('/api/auth/me', {
    headers: { Authorization: `Bearer ${admin1Token}` },
  });
  assert.equal(revokedRes.status, 401);

  // Old Admin 1 password must fail
  const oldPassRes = await reqJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin1-rotated@example.com', password: 'PasswordA1!' }),
  });
  assert.equal(oldPassRes.status, 401);

  // Rotated Admin 1 email & password must succeed
  const newPassRes = await reqJson<{ token: string; user: { roleCode: string; email: string } }>('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin1-rotated@example.com', password: 'RotatedPasswordA1!' }),
  });
  assert.equal(newPassRes.status, 200);
  assert.equal(newPassRes.data.user.roleCode, 'ADMIN_1');
  assert.equal(newPassRes.data.user.email, 'admin1-rotated@example.com');

  console.log('ALL POS-GALAXY E2E TESTS PASSED');
} finally {
  server.close();
  db.close();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
