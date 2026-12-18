import crypto from 'node:crypto';
import { Router } from 'express';
import { db, withTransaction } from '../db.ts';
import {
  requireAdmin,
  requireApprovedCashierDevice,
  requireAuth,
  type AuthRequest,
} from '../auth.ts';
import { recordAudit } from '../audit.ts';

export const posRouter = Router();

// Combined POS catalog across BOTH inventories; intentionally strips purchase_price/costs for security
posRouter.get('/catalog', requireAuth, (_req: AuthRequest, res) => {
  const products = db
    .prepare(
      `SELECT
        p.id, p.owner_id, p.category_id, p.name, p.sku, p.unit_type,
        p.bottle_size_ml, p.shot_size_ml, p.is_liquor, p.allow_shot_sales,
        p.selling_price, p.shot_selling_price, p.low_stock_threshold, p.image_url,
        c.name AS category_name,
        COALESCE(i.sealed_quantity, 0) AS sealed_quantity,
        COALESCE(i.opened_bottles_count, 0) AS opened_bottles_count,
        COALESCE(i.remaining_volume_ml, 0) AS remaining_volume_ml,
        COALESCE(i.unit_quantity, 0) AS unit_quantity
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN inventories i ON i.product_id = p.id
       WHERE p.is_archived = 0
       ORDER BY p.name ASC`
    )
    .all();

  const variants = db
    .prepare(
      `SELECT id, product_id, label, volume_ml, selling_price, is_active, sort_order
       FROM product_pour_variants
       WHERE is_active = 1
       ORDER BY sort_order ASC, id ASC`
    )
    .all();

  const variantMap = new Map<number, Array<Record<string, unknown>>>();
  for (const v of variants) {
    const pid = Number(v['product_id']);
    const list = variantMap.get(pid) ?? [];
    list.push(v);
    variantMap.set(pid, list);
  }

  const enrichedProducts = products.map((p) => ({
    ...p,
    pour_variants: variantMap.get(Number(p['id'])) ?? [],
  }));

  const settings = db
    .prepare(`SELECT business_name, currency_code, tax_rate_percent, tax_enabled, receipt_footer FROM business_settings WHERE id = 1`)
    .get();

  res.json({ products: enrichedProducts, settings });
});

interface CheckoutItemInput {
  productId: number;
  saleMode: 'UNIT' | 'SEALED_BOTTLE' | 'SHOT';
  pourVariantId?: number | null;
  quantity: number;
}

posRouter.post('/checkout', requireAuth, requireApprovedCashierDevice, (req: AuthRequest, res) => {
  const body = req.body as {
    clientTxId?: string;
    items?: CheckoutItemInput[];
    discountType?: 'NONE' | 'FIXED' | 'PERCENT';
    discountValue?: number;
    paymentMethod?: 'CASH' | 'MPESA' | 'SPLIT';
    cashAmount?: number;
    mpesaAmount?: number;
    mpesaReference?: string;
    suspendedOrderId?: number | null;
  };

  if (!body.items || !Array.isArray(body.items) || body.items.length === 0) {
    res.status(400).json({ error: 'Cart cannot be empty.' });
    return;
  }

  const clientTxId = body.clientTxId?.trim() || crypto.randomUUID();

  // Idempotency check: prevent duplicate sales on retries or offline queue sync
  const existingSale = db.prepare(`SELECT * FROM sales WHERE client_tx_id = ?`).get(clientTxId);
  if (existingSale) {
    const items = db
      .prepare(
        `SELECT id, product_id, product_name_snapshot, owner_id_snapshot, sale_mode, quantity, volume_ml_sold, unit_selling_price, discount_allocation, tax_allocation, line_total
         FROM sale_items WHERE sale_id = ?`
      )
      .all(Number(existingSale['id']));
    res.json({ sale: existingSale, items, duplicatePrevented: true });
    return;
  }

  try {
    const outcome = withTransaction(() => {
      const settings = db
        .prepare(`SELECT tax_rate_percent, tax_enabled FROM business_settings WHERE id = 1`)
        .get();
      const taxEnabled = Number(settings?.['tax_enabled'] ?? 0) === 1;
      const taxRate = taxEnabled ? Number(settings?.['tax_rate_percent'] ?? 0) / 100 : 0;

      const preparedLines: Array<{
        productId: number;
        productName: string;
        ownerId: 'ADMIN_1' | 'ADMIN_2';
        saleMode: 'UNIT' | 'SEALED_BOTTLE' | 'SHOT';
        quantity: number;
        volumeMlSold: number;
        unitPrice: number;
        unitCost: number;
        rawLineTotal: number;
        cogsTotal: number;
      }> = [];

      let rawSubtotal = 0;

      for (const item of body.items!) {
        const qty = Math.round(Number(item.quantity));
        if (!Number.isFinite(qty) || qty <= 0) {
          throw new Error('All item quantities must be positive.');
        }

        const product = db
          .prepare(
            `SELECT p.*, COALESCE(i.sealed_quantity, 0) AS sealed_quantity,
                    COALESCE(i.opened_bottles_count, 0) AS opened_bottles_count,
                    COALESCE(i.remaining_volume_ml, 0) AS remaining_volume_ml,
                    COALESCE(i.unit_quantity, 0) AS unit_quantity
             FROM products p
             LEFT JOIN inventories i ON i.product_id = p.id
             WHERE p.id = ?`
          )
          .get(item.productId);

        if (!product || Number(product['is_archived']) === 1) {
          throw new Error('One of the selected products is unavailable or archived.');
        }

        const productName = String(product['name']);
        const ownerId = String(product['owner_id']) as 'ADMIN_1' | 'ADMIN_2';
        const unitType = String(product['unit_type']);
        const bottleSizeMl = Number(product['bottle_size_ml']);
        const shotSizeMl = Number(product['shot_size_ml']);
        const purchasePrice = Number(product['purchase_price']);
        const sellingPrice = Number(product['selling_price']);
        const shotSellingPrice = Number(product['shot_selling_price']);

        if (item.saleMode === 'UNIT') {
          if (unitType !== 'CAN_UNIT') {
            throw new Error(`${productName} must be sold as a sealed bottle or shot.`);
          }
          const available = Number(product['unit_quantity']);
          if (available < qty) {
            throw new Error(`Insufficient stock for ${productName} (${available} available).`);
          }
          db.prepare(`UPDATE inventories SET unit_quantity = unit_quantity - ?, updated_at = datetime('now') WHERE product_id = ?`).run(
            qty,
            item.productId
          );
          db.prepare(
            `INSERT INTO stock_movements (product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
             VALUES (?, ?, 'SALE_UNIT', ?, 0, 'POS Sale', ?, ?)`
          ).run(item.productId, ownerId, -qty, clientTxId, req.user!.id);

          const rawLineTotal = Number((sellingPrice * qty).toFixed(2));
          const cogsTotal = Number((purchasePrice * qty).toFixed(2));
          rawSubtotal += rawLineTotal;
          preparedLines.push({
            productId: item.productId,
            productName,
            ownerId,
            saleMode: 'UNIT',
            quantity: qty,
            volumeMlSold: 0,
            unitPrice: sellingPrice,
            unitCost: purchasePrice,
            rawLineTotal,
            cogsTotal,
          });
        } else if (item.saleMode === 'SEALED_BOTTLE') {
          if (unitType !== 'BOTTLE' && unitType !== 'DRUM') {
            throw new Error(`${productName} is not configured for sealed bottle sales.`);
          }
          const sealedAvailable = Number(product['sealed_quantity']);
          if (sealedAvailable < qty) {
            throw new Error(
              `Insufficient sealed bottles for ${productName} (${sealedAvailable} sealed available; opened bottles cannot be sold as sealed).`
            );
          }
          // Mark exact qty of SEALED bottles as EMPTY (sold whole)
          const sealedBottles = db
            .prepare(`SELECT id FROM bottles WHERE product_id = ? AND status = 'SEALED' ORDER BY id ASC LIMIT ?`)
            .all(item.productId, qty);
          if (sealedBottles.length < qty) {
            throw new Error(`Insufficient sealed bottles in ledger for ${productName}.`);
          }
          for (const b of sealedBottles) {
            const bId = Number(b['id']);
            db.prepare(`UPDATE bottles SET status = 'EMPTY', remaining_ml = 0, emptied_at = datetime('now') WHERE id = ?`).run(bId);
            db.prepare(
              `INSERT INTO stock_movements (product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
               VALUES (?, ?, ?, 'SALE_BOTTLE', -1, ?, 'POS Sealed Bottle Sale', ?, ?)`
            ).run(item.productId, ownerId, bId, -bottleSizeMl, clientTxId, req.user!.id);
          }
          db.prepare(
            `UPDATE inventories SET sealed_quantity = sealed_quantity - ?, updated_at = datetime('now') WHERE product_id = ?`
          ).run(qty, item.productId);

          const rawLineTotal = Number((sellingPrice * qty).toFixed(2));
          const cogsTotal = Number((purchasePrice * qty).toFixed(2));
          rawSubtotal += rawLineTotal;
          preparedLines.push({
            productId: item.productId,
            productName,
            ownerId,
            saleMode: 'SEALED_BOTTLE',
            quantity: qty,
            volumeMlSold: qty * bottleSizeMl,
            unitPrice: sellingPrice,
            unitCost: purchasePrice,
            rawLineTotal,
            cogsTotal,
          });
        } else if (item.saleMode === 'SHOT') {
          let pourVolumeMl = shotSizeMl;
          let pourSellingPrice = shotSellingPrice;
          let pourLabel = `${shotSizeMl}ml Shot`;

          if (item.pourVariantId) {
            const variant = db
              .prepare(
                `SELECT id, label, volume_ml, selling_price
                 FROM product_pour_variants
                 WHERE id = ? AND product_id = ? AND is_active = 1`
              )
              .get(item.pourVariantId, item.productId);
            if (!variant) {
              throw new Error(`Selected pour variant for ${productName} is no longer available.`);
            }
            pourVolumeMl = Number(variant['volume_ml']);
            pourSellingPrice = Number(variant['selling_price']);
            pourLabel = `${String(variant['label'])} (${pourVolumeMl}ml)`;
          }

          if (Number(product['allow_shot_sales']) !== 1 || pourVolumeMl <= 0 || bottleSizeMl <= 0) {
            throw new Error(`${productName} is not configured for shot or pour sales.`);
          }
          const mlNeeded = qty * pourVolumeMl;
          const totalAvailableMl =
            Number(product['remaining_volume_ml']) + Number(product['sealed_quantity']) * bottleSizeMl;
          if (totalAvailableMl < mlNeeded) {
            throw new Error(
              `Insufficient liquor volume for ${productName} (requested ${mlNeeded}ml, ${totalAvailableMl}ml available).`
            );
          }

          let remainingToDeduct = mlNeeded;
          let shotsLeftToAllocate = qty;

          // 1. Deduct from OPENED bottles/drums FIFO
          const openedBottles = db
            .prepare(`SELECT * FROM bottles WHERE product_id = ? AND status = 'OPENED' ORDER BY id ASC`)
            .all(item.productId);

          for (const b of openedBottles) {
            if (remainingToDeduct <= 0) break;
            const bId = Number(b['id']);
            const rem = Number(b['remaining_ml']);
            if (rem <= 0) continue;

            const take = Math.min(rem, remainingToDeduct);
            const newRem = rem - take;
            const shotsHere = Math.min(shotsLeftToAllocate, Math.max(1, Math.round(take / pourVolumeMl)));
            shotsLeftToAllocate = Math.max(0, shotsLeftToAllocate - shotsHere);
            remainingToDeduct -= take;

            db.prepare(
              `UPDATE bottles
               SET remaining_ml = ?,
                   shots_sold = shots_sold + ?,
                   status = CASE WHEN ? = 0 THEN 'EMPTY' ELSE 'OPENED' END,
                   emptied_at = CASE WHEN ? = 0 THEN datetime('now') ELSE NULL END
               WHERE id = ?`
            ).run(newRem, shotsHere, newRem, newRem, bId);

            db.prepare(
              `INSERT INTO stock_movements (product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
               VALUES (?, ?, ?, 'SALE_SHOT', 0, ?, ?, ?, ?)`
            ).run(item.productId, ownerId, bId, -take, `POS Pour (${pourLabel})`, clientTxId, req.user!.id);
          }

          // 2. Automatically open SEALED bottles/drums if more volume is needed
          while (remainingToDeduct > 0) {
            const nextSealed = db
              .prepare(`SELECT * FROM bottles WHERE product_id = ? AND status = 'SEALED' ORDER BY id ASC LIMIT 1`)
              .get(item.productId);
            if (!nextSealed) {
              throw new Error(`Unexpected stock shortage opening sealed container for ${productName}.`);
            }
            const bId = Number(nextSealed['id']);
            const cap = Number(nextSealed['capacity_ml']);
            const take = Math.min(cap, remainingToDeduct);
            const newRem = cap - take;
            const shotsHere = Math.max(1, Math.round(take / pourVolumeMl));
            shotsLeftToAllocate = Math.max(0, shotsLeftToAllocate - shotsHere);
            remainingToDeduct -= take;

            db.prepare(
              `UPDATE bottles
               SET status = CASE WHEN ? = 0 THEN 'EMPTY' ELSE 'OPENED' END,
                   remaining_ml = ?,
                   shots_sold = ?,
                   opened_at = datetime('now'),
                   emptied_at = CASE WHEN ? = 0 THEN datetime('now') ELSE NULL END
               WHERE id = ?`
            ).run(newRem, newRem, shotsHere, newRem, bId);

            db.prepare(
              `INSERT INTO stock_movements (product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
               VALUES (?, ?, ?, 'OPEN_BOTTLE', -1, ?, 'Auto-opened sealed container during POS pour sale', ?, ?)`
            ).run(item.productId, ownerId, bId, cap, clientTxId, req.user!.id);

            db.prepare(
              `INSERT INTO stock_movements (product_id, owner_id, bottle_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
               VALUES (?, ?, ?, 'SALE_SHOT', 0, ?, ?, ?, ?)`
            ).run(item.productId, ownerId, bId, -take, `POS Pour (${pourLabel})`, clientTxId, req.user!.id);
          }

          // Recompute aggregate counts for inventory accuracy
          const agg = db
            .prepare(
              `SELECT
                SUM(CASE WHEN status = 'SEALED' THEN 1 ELSE 0 END) AS sealed_cnt,
                SUM(CASE WHEN status = 'OPENED' THEN 1 ELSE 0 END) AS opened_cnt,
                COALESCE(SUM(CASE WHEN status = 'OPENED' THEN remaining_ml ELSE 0 END), 0) AS rem_ml
               FROM bottles WHERE product_id = ?`
            )
            .get(item.productId);

          db.prepare(
            `UPDATE inventories
             SET sealed_quantity = ?, opened_bottles_count = ?, remaining_volume_ml = ?, updated_at = datetime('now')
             WHERE product_id = ?`
          ).run(
            Number(agg?.['sealed_cnt'] ?? 0),
            Number(agg?.['opened_cnt'] ?? 0),
            Number(agg?.['rem_ml'] ?? 0),
            item.productId
          );

          const buyingPricePerMl = Number(product['buying_price_per_ml'] ?? 0);
          const shotUnitCost =
            unitType === 'DRUM' && buyingPricePerMl > 0
              ? Number((pourVolumeMl * buyingPricePerMl).toFixed(2))
              : Number(((pourVolumeMl / bottleSizeMl) * purchasePrice).toFixed(2));
          const rawLineTotal = Number((pourSellingPrice * qty).toFixed(2));
          const cogsTotal = Number((shotUnitCost * qty).toFixed(2));
          rawSubtotal += rawLineTotal;
          preparedLines.push({
            productId: item.productId,
            productName: `${productName} (${pourLabel})`,
            ownerId,
            saleMode: 'SHOT',
            quantity: qty,
            volumeMlSold: mlNeeded,
            unitPrice: pourSellingPrice,
            unitCost: shotUnitCost,
            rawLineTotal,
            cogsTotal,
          });
        }
      }

      // Compute discount, tax, totals, and per-owner attribution
      let discountAmount = 0;
      const dVal = Math.max(0, Number(body.discountValue ?? 0));
      if (body.discountType === 'PERCENT') {
        discountAmount = Math.min(rawSubtotal, Number(((rawSubtotal * Math.min(100, dVal)) / 100).toFixed(2)));
      } else if (body.discountType === 'FIXED') {
        discountAmount = Math.min(rawSubtotal, Number(dVal.toFixed(2)));
      }

      const netSubtotal = Number((rawSubtotal - discountAmount).toFixed(2));
      const taxAmount = Number((netSubtotal * taxRate).toFixed(2));
      const totalAmount = Number((netSubtotal + taxAmount).toFixed(2));

      const paymentMethod = body.paymentMethod ?? 'CASH';
      const cashAmount = Math.max(0, Number(body.cashAmount ?? 0));
      const mpesaAmount = Math.max(0, Number(body.mpesaAmount ?? 0));

      let amountReceived = 0;
      let changeGiven = 0;

      if (paymentMethod === 'CASH') {
        amountReceived = cashAmount;
        if (amountReceived < totalAmount) {
          throw new Error(`Cash received (${amountReceived}) is less than total (${totalAmount}).`);
        }
        changeGiven = Number((amountReceived - totalAmount).toFixed(2));
      } else if (paymentMethod === 'MPESA') {
        amountReceived = mpesaAmount > 0 ? mpesaAmount : totalAmount;
        if (amountReceived < totalAmount) {
          throw new Error(`M-Pesa amount (${amountReceived}) is less than total (${totalAmount}).`);
        }
        changeGiven = 0;
      } else {
        amountReceived = Number((cashAmount + mpesaAmount).toFixed(2));
        if (amountReceived < totalAmount) {
          throw new Error(`Combined payment (${amountReceived}) is less than total (${totalAmount}).`);
        }
        changeGiven = Number((amountReceived - totalAmount).toFixed(2));
      }

      let admin1Total = 0;
      let admin2Total = 0;
      const finalLines = preparedLines.map((line, index) => {
        const share = rawSubtotal > 0 ? line.rawLineTotal / rawSubtotal : 0;
        const discAlloc =
          index === preparedLines.length - 1
            ? Number(
                (
                  discountAmount -
                  preparedLines
                    .slice(0, index)
                    .reduce((acc, l) => acc + Number(((discountAmount * l.rawLineTotal) / (rawSubtotal || 1)).toFixed(2)), 0)
                ).toFixed(2)
              )
            : Number((discountAmount * share).toFixed(2));
        const lineNet = Number((line.rawLineTotal - discAlloc).toFixed(2));
        const taxAlloc = Number((lineNet * taxRate).toFixed(2));
        const lineTotal = Number((lineNet + taxAlloc).toFixed(2));

        if (line.ownerId === 'ADMIN_1') admin1Total += lineTotal;
        else admin2Total += lineTotal;

        return { ...line, discAlloc, taxAlloc, lineTotal };
      });

      admin1Total = Number(admin1Total.toFixed(2));
      admin2Total = Number(admin2Total.toFixed(2));

      const receiptNumber = `PG-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto
        .randomBytes(2)
        .toString('hex')
        .toUpperCase()}`;

      const saleRes = db
        .prepare(
          `INSERT INTO sales (
            receipt_number, client_tx_id, cashier_id, device_id,
            subtotal, discount_amount, tax_amount, total_amount,
            admin1_total, admin2_total, unallocated_total,
            payment_method, amount_received, change_given, mpesa_reference, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'COMPLETED')`
        )
        .run(
          receiptNumber,
          clientTxId,
          req.user!.id,
          req.deviceId ?? null,
          rawSubtotal,
          discountAmount,
          taxAmount,
          totalAmount,
          admin1Total,
          admin2Total,
          paymentMethod,
          amountReceived,
          changeGiven,
          body.mpesaReference?.trim() || null
        );
      const saleId = Number(saleRes.lastInsertRowid);

      for (const fl of finalLines) {
        db.prepare(
          `INSERT INTO sale_items (
            sale_id, product_id, product_name_snapshot, owner_id_snapshot,
            sale_mode, quantity, volume_ml_sold, unit_selling_price,
            unit_purchase_cost_snapshot, discount_allocation, tax_allocation,
            line_total, cogs_total
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          saleId,
          fl.productId,
          fl.productName,
          fl.ownerId,
          fl.saleMode,
          fl.quantity,
          fl.volumeMlSold,
          fl.unitPrice,
          fl.unitCost,
          fl.discAlloc,
          fl.taxAlloc,
          fl.lineTotal,
          fl.cogsTotal
        );
      }

      if (paymentMethod === 'CASH') {
        db.prepare(`INSERT INTO payments (sale_id, method, amount, received_by) VALUES (?, 'CASH', ?, ?)`).run(
          saleId,
          totalAmount,
          req.user!.id
        );
      } else if (paymentMethod === 'MPESA') {
        db.prepare(
          `INSERT INTO payments (sale_id, method, amount, reference, received_by) VALUES (?, 'MPESA', ?, ?, ?)`
        ).run(saleId, totalAmount, body.mpesaReference?.trim() || null, req.user!.id);
      } else {
        const effectiveCash = Math.max(0, Number((cashAmount - changeGiven).toFixed(2)));
        if (effectiveCash > 0) {
          db.prepare(`INSERT INTO payments (sale_id, method, amount, received_by) VALUES (?, 'CASH', ?, ?)`).run(
            saleId,
            effectiveCash,
            req.user!.id
          );
        }
        if (mpesaAmount > 0) {
          db.prepare(
            `INSERT INTO payments (sale_id, method, amount, reference, received_by) VALUES (?, 'MPESA', ?, ?, ?)`
          ).run(saleId, mpesaAmount, body.mpesaReference?.trim() || null, req.user!.id);
        }
      }

      if (body.suspendedOrderId) {
        db.prepare(`UPDATE suspended_orders SET status = 'RESUMED', updated_at = datetime('now') WHERE id = ?`).run(
          body.suspendedOrderId
        );
      }

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: 'SALE_COMPLETED',
        entityType: 'sales',
        recordId: saleId,
        newValue: {
          receiptNumber,
          totalAmount,
          admin1Total,
          admin2Total,
          paymentMethod,
          itemCount: finalLines.length,
        },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      const saleRow = db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
      const itemRows = db
        .prepare(
          `SELECT id, product_id, product_name_snapshot, owner_id_snapshot, sale_mode, quantity, volume_ml_sold, unit_selling_price, discount_allocation, tax_allocation, line_total
           FROM sale_items WHERE sale_id = ?`
        )
        .all(saleId);

      return { sale: saleRow, items: itemRows };
    });

    res.status(201).json(outcome);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Checkout failed.';
    res.status(400).json({ error: message });
  }
});

posRouter.get('/sales', requireAuth, (req: AuthRequest, res) => {
  const limit = Math.min(200, Math.max(10, Number(req.query['limit'] ?? 60)));
  const ownerFilter = typeof req.query['owner'] === 'string' ? req.query['owner'] : null;

  const sales = db
    .prepare(
      `SELECT s.*, pr.full_name AS cashier_name
       FROM sales s
       LEFT JOIN profiles pr ON pr.id = s.cashier_id
       ORDER BY s.id DESC
       LIMIT ?`
    )
    .all(limit);

  // Strip internal COGS fields when queried by a cashier
  const isAdmin = req.user!.roleCode === 'ADMIN_1' || req.user!.roleCode === 'ADMIN_2';

  const enriched = sales.map((s) => {
    const items = db
      .prepare(
        isAdmin
          ? `SELECT * FROM sale_items WHERE sale_id = ?`
          : `SELECT id, sale_id, product_id, product_name_snapshot, owner_id_snapshot, sale_mode, quantity, volume_ml_sold, unit_selling_price, discount_allocation, tax_allocation, line_total FROM sale_items WHERE sale_id = ?`
      )
      .all(Number(s['id']));
    return { ...s, items };
  });

  const filtered = ownerFilter
    ? enriched.filter((s) => s.items.some((it) => String(it['owner_id_snapshot']) === ownerFilter))
    : enriched;

  res.json({ sales: filtered });
});

posRouter.post('/sales/:id/void', requireAuth, requireAdmin, (req: AuthRequest, res) => {
  const saleId = Number(req.params['id']);
  const body = req.body as { actionType?: 'VOIDED' | 'REFUNDED'; reason?: string };
  const actionType = body.actionType === 'REFUNDED' ? 'REFUNDED' : 'VOIDED';
  const reason = body.reason?.trim();

  if (!reason) {
    res.status(400).json({ error: 'A void/refund reason is required.' });
    return;
  }

  try {
    const updatedSale = withTransaction(() => {
      const sale = db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
      if (!sale) throw new Error('Transaction not found.');
      if (String(sale['status']) !== 'COMPLETED') {
        throw new Error('Only completed transactions can be voided or refunded.');
      }

      const items = db.prepare(`SELECT * FROM sale_items WHERE sale_id = ?`).all(saleId);
      for (const it of items) {
        const productId = it['product_id'] ? Number(it['product_id']) : null;
        if (!productId) continue;
        const prod = db.prepare(`SELECT * FROM products WHERE id = ?`).get(productId);
        if (!prod) continue;
        const ownerId = String(it['owner_id_snapshot']);
        if (ownerId !== 'ADMIN_1' && ownerId !== 'ADMIN_2') continue;

        const saleMode = String(it['sale_mode']);
        const qty = Number(it['quantity']);
        const volSold = Number(it['volume_ml_sold']);
        const movementType = actionType === 'REFUNDED' ? 'REFUND_RESTORE' : 'VOID_RESTORE';

        if (saleMode === 'UNIT') {
          db.prepare(`UPDATE inventories SET unit_quantity = unit_quantity + ?, updated_at = datetime('now') WHERE product_id = ?`).run(
            qty,
            productId
          );
          db.prepare(
            `INSERT INTO stock_movements (product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
             VALUES (?, ?, ?, ?, 0, ?, ?, ?)`
          ).run(productId, ownerId, movementType, qty, reason, String(saleId), req.user!.id);
        } else if (saleMode === 'SEALED_BOTTLE') {
          const cap = Number(prod['bottle_size_ml']);
          for (let i = 1; i <= qty; i++) {
            db.prepare(
              `INSERT INTO bottles (product_id, owner_id, bottle_code, capacity_ml, remaining_ml, status)
               VALUES (?, ?, ?, ?, ?, 'SEALED')`
            ).run(productId, ownerId, `REST-${saleId}-${productId}-${i}`, cap, cap);
          }
          db.prepare(
            `UPDATE inventories SET sealed_quantity = sealed_quantity + ?, updated_at = datetime('now') WHERE product_id = ?`
          ).run(qty, productId);
          db.prepare(
            `INSERT INTO stock_movements (product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(productId, ownerId, movementType, qty, qty * cap, reason, String(saleId), req.user!.id);
        } else if (saleMode === 'SHOT' && volSold > 0) {
          let toRestore = volSold;
          const openedList = db
            .prepare(`SELECT * FROM bottles WHERE product_id = ? AND status = 'OPENED' ORDER BY id ASC`)
            .all(productId);
          for (const ob of openedList) {
            if (toRestore <= 0) break;
            const cap = Number(ob['capacity_ml']);
            const rem = Number(ob['remaining_ml']);
            const room = Math.max(0, cap - rem);
            if (room <= 0) continue;
            const addHere = Math.min(room, toRestore);
            db.prepare(`UPDATE bottles SET remaining_ml = ? WHERE id = ?`).run(rem + addHere, Number(ob['id']));
            toRestore -= addHere;
          }
          if (toRestore > 0) {
            const cap = Math.max(Number(prod['bottle_size_ml']), toRestore);
            db.prepare(
              `INSERT INTO bottles (product_id, owner_id, bottle_code, capacity_ml, remaining_ml, status, opened_at)
               VALUES (?, ?, ?, ?, ?, 'OPENED', datetime('now'))`
            ).run(productId, ownerId, `REST-OPEN-${saleId}-${productId}`, cap, toRestore);
          }
          const agg = db
            .prepare(
              `SELECT
                SUM(CASE WHEN status = 'SEALED' THEN 1 ELSE 0 END) AS sealed_cnt,
                SUM(CASE WHEN status = 'OPENED' THEN 1 ELSE 0 END) AS opened_cnt,
                COALESCE(SUM(CASE WHEN status = 'OPENED' THEN remaining_ml ELSE 0 END), 0) AS rem_ml
               FROM bottles WHERE product_id = ?`
            )
            .get(productId);
          db.prepare(
            `UPDATE inventories SET sealed_quantity = ?, opened_bottles_count = ?, remaining_volume_ml = ?, updated_at = datetime('now') WHERE product_id = ?`
          ).run(
            Number(agg?.['sealed_cnt'] ?? 0),
            Number(agg?.['opened_cnt'] ?? 0),
            Number(agg?.['rem_ml'] ?? 0),
            productId
          );
          db.prepare(
            `INSERT INTO stock_movements (product_id, owner_id, movement_type, quantity_delta, volume_delta_ml, reason, reference_id, created_by)
             VALUES (?, ?, ?, 0, ?, ?, ?, ?)`
          ).run(productId, ownerId, movementType, volSold, reason, String(saleId), req.user!.id);
        }
      }

      db.prepare(
        `UPDATE sales SET status = ?, void_reason = ?, voided_by = ?, voided_at = datetime('now') WHERE id = ?`
      ).run(actionType, reason, req.user!.id, saleId);

      recordAudit({
        userId: req.user!.id,
        usernameSnapshot: req.user!.username,
        roleSnapshot: req.user!.roleCode,
        action: actionType === 'REFUNDED' ? 'SALE_REFUNDED' : 'SALE_VOIDED',
        entityType: 'sales',
        recordId: saleId,
        previousValue: { status: sale['status'], totalAmount: sale['total_amount'] },
        newValue: { status: actionType, reason },
        ipAddress: req.ip ?? null,
        deviceId: req.deviceId ?? null,
      });

      return db.prepare(`SELECT * FROM sales WHERE id = ?`).get(saleId);
    });

    res.json({ sale: updatedSale });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : 'Failed to void sale.' });
  }
});

// Suspended orders (centralised across authorised devices)
posRouter.get('/suspended', requireAuth, (_req, res) => {
  const orders = db
    .prepare(
      `SELECT so.*, pr.full_name AS cashier_name
       FROM suspended_orders so
       JOIN profiles pr ON pr.id = so.cashier_id
       WHERE so.status = 'SUSPENDED'
       ORDER BY so.id DESC`
    )
    .all();

  const enriched = orders.map((o) => {
    const items = db
      .prepare(
        `SELECT soi.*, p.name AS product_name, p.owner_id, p.selling_price, p.shot_selling_price, p.shot_size_ml
         FROM suspended_order_items soi
         JOIN products p ON p.id = soi.product_id
         WHERE soi.suspended_order_id = ?`
      )
      .all(Number(o['id']));
    return { ...o, items };
  });

  res.json({ orders: enriched });
});

posRouter.post('/suspended', requireAuth, requireApprovedCashierDevice, (req: AuthRequest, res) => {
  const body = req.body as {
    orderLabel?: string;
    discountType?: 'NONE' | 'FIXED' | 'PERCENT';
    discountValue?: number;
    notes?: string;
    items?: Array<{
      productId: number;
      saleMode: 'UNIT' | 'SEALED_BOTTLE' | 'SHOT';
      pourVariantId?: number | null;
      quantity: number;
      unitPrice: number;
    }>;
  };

  if (!body.items || body.items.length === 0) {
    res.status(400).json({ error: 'Cannot suspend an empty order.' });
    return;
  }

  const label = body.orderLabel?.trim() || `Table / Tab ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

  const orderId = withTransaction(() => {
    const resOrder = db
      .prepare(
        `INSERT INTO suspended_orders (order_label, cashier_id, discount_type, discount_value, notes, status)
         VALUES (?, ?, ?, ?, ?, 'SUSPENDED')`
      )
      .run(label, req.user!.id, body.discountType ?? 'NONE', Number(body.discountValue ?? 0), body.notes?.trim() || null);
    const id = Number(resOrder.lastInsertRowid);

    for (const item of body.items!) {
      db.prepare(
        `INSERT INTO suspended_order_items (suspended_order_id, product_id, sale_mode, pour_variant_id, quantity, unit_price)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        item.productId,
        item.saleMode,
        item.pourVariantId ?? null,
        Math.max(1, Math.round(item.quantity)),
        Number(item.unitPrice)
      );
    }

    recordAudit({
      userId: req.user!.id,
      usernameSnapshot: req.user!.username,
      roleSnapshot: req.user!.roleCode,
      action: 'ORDER_SUSPENDED',
      entityType: 'suspended_orders',
      recordId: id,
      newValue: { orderLabel: label, itemCount: body.items!.length },
      ipAddress: req.ip ?? null,
      deviceId: req.deviceId ?? null,
    });

    return id;
  });

  res.status(201).json({ orderId, orderLabel: label });
});

posRouter.delete('/suspended/:id', requireAuth, (req: AuthRequest, res) => {
  const id = Number(req.params['id']);
  db.prepare(`UPDATE suspended_orders SET status = 'CANCELLED', updated_at = datetime('now') WHERE id = ?`).run(id);
  recordAudit({
    userId: req.user!.id,
    usernameSnapshot: req.user!.username,
    roleSnapshot: req.user!.roleCode,
    action: 'SUSPENDED_ORDER_CANCELLED',
    entityType: 'suspended_orders',
    recordId: id,
    ipAddress: req.ip ?? null,
    deviceId: req.deviceId ?? null,
  });
  res.json({ ok: true });
});
